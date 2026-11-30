"""
Local Embedding Models Manager for UpClip Studio.
Manages downloading, tracking, setting active, and deleting offline embedding models
stored locally in models/embeddings/ for offline semantic topic segmentation.
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import config
from core.settings_manager import settings_manager

logger = logging.getLogger(__name__)

# Base storage directory for offline embedding models
EMBEDDINGS_DIR = config.ROOT_DIR / "models" / "embeddings"
EMBEDDINGS_DIR.mkdir(parents=True, exist_ok=True)

# 4 Curated Sentence-Transformer Models (ordered by size ascending)
EMBEDDING_CATALOG: Dict[str, Dict[str, Any]] = {
    "all-MiniLM-L6-v2": {
        "id": "all-MiniLM-L6-v2",
        "name": "All-MiniLM-L6-v2",
        "repo_id": "sentence-transformers/all-MiniLM-L6-v2",
        "size_str": "~90 MB",
        "size_bytes": 90 * 1024 * 1024,
        "description": "Ultra-Fast, English",
        "languages": "English",
        "accuracy": "Standard / Balanced",
        "speed": "Ultra-Fast",
        "recommended_for": "Ultra-fast English transcription and clipping",
    },
    "bge-small-en-v1.5": {
        "id": "bge-small-en-v1.5",
        "name": "BGE-Small-EN-v1.5",
        "repo_id": "BAAI/bge-small-en-v1.5",
        "size_str": "~130 MB",
        "size_bytes": 130 * 1024 * 1024,
        "description": "High Accuracy English",
        "languages": "English",
        "accuracy": "High Precision",
        "speed": "Fast",
        "recommended_for": "High-accuracy English semantic topic segmentation",
    },
    "paraphrase-multilingual-MiniLM-L12-v2": {
        "id": "paraphrase-multilingual-MiniLM-L12-v2",
        "name": "Paraphrase Multilingual MiniLM-L12-v2",
        "repo_id": "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2",
        "size_str": "~470 MB",
        "size_bytes": 470 * 1024 * 1024,
        "description": "Best for Hindi, Hinglish & English",
        "languages": "Hindi, Hinglish, English + 50 languages",
        "accuracy": "High (Multilingual)",
        "speed": "Fast",
        "recommended_for": "Best for multi-lingual content (Hindi, Hinglish & English)",
    },
    "multilingual-e5-small": {
        "id": "multilingual-e5-small",
        "name": "Multilingual-E5-Small",
        "repo_id": "intfloat/multilingual-e5-small",
        "size_str": "~470 MB",
        "size_bytes": 470 * 1024 * 1024,
        "description": "High Accuracy Multilingual",
        "languages": "100+ Languages",
        "accuracy": "Very High",
        "speed": "Balanced",
        "recommended_for": "Deep semantic nuance across multiple global languages",
    },
}


class ModelManager:
    """
    Manages local embedding model lifecycle: catalog lookup, background downloading
    with progress tracking, active selection, and disk cleanup.
    """

    def __init__(self, storage_dir: Optional[Path] = None):
        self.storage_dir = Path(storage_dir or EMBEDDINGS_DIR)
        self.storage_dir.mkdir(parents=True, exist_ok=True)
        self._download_jobs: Dict[str, Dict[str, Any]] = {}
        self._cancel_events: Dict[str, threading.Event] = {}
        self._loading_model_id: Optional[str] = None
        self._loaded_model_id: Optional[str] = None
        self._lock = threading.Lock()

    def get_dependency_status(self) -> Dict[str, Any]:
        """Verify sentence_transformers availability in the active project interpreter."""
        try:
            import sentence_transformers  # noqa: F401
            return {"ok": True, "version": getattr(sentence_transformers, "__version__", "installed"), "error": None}
        except Exception as e:
            return {
                "ok": False,
                "version": None,
                "error": f"Missing dependency 'sentence-transformers' in project Python environment ({e}).",
            }

    def get_model_path(self, model_id: str) -> Path:
        """Return local directory path for a model."""
        return self.storage_dir / model_id

    def verify_model_integrity(self, model_id: str) -> tuple[bool, Optional[str]]:
        """Check that config and non-empty weight files exist on disk without incomplete weights."""
        target_dir = self.get_model_path(model_id)
        if not target_dir.exists() or not target_dir.is_dir():
            return False, "Model directory does not exist."
        if not (target_dir / "config.json").exists():
            return False, "Missing config.json."
        weight_candidates = [target_dir / wf for wf in ("model.safetensors", "pytorch_model.bin") if (target_dir / wf).exists()]
        if not weight_candidates:
            return False, "Missing model weight file (model.safetensors or pytorch_model.bin)."
        if all(w.stat().st_size < 1024 * 1024 for w in weight_candidates):
            return False, "Model weight file is incomplete or corrupt."
        return True, None

    def is_model_installed(self, model_id: str) -> bool:
        """Check if complete, verified model files exist on disk."""
        ok, _ = self.verify_model_integrity(model_id)
        return ok

    def get_selected_model_id(self) -> str:
        """Get currently selected (saved) embedding model ID if installed on disk."""
        saved = settings_manager.get("models.activeEmbeddingModel")
        if saved and saved in EMBEDDING_CATALOG and self.is_model_installed(saved):
            return saved

        for m_id in EMBEDDING_CATALOG.keys():
            if self.is_model_installed(m_id):
                return m_id

        return ""

    def get_active_model_id(self) -> str:
        """Get backend-loaded model ID if loaded, otherwise selected installed model ID."""
        loaded = self.get_loaded_model_id()
        if loaded and self.is_model_installed(loaded):
            return loaded
        return self.get_selected_model_id()

    def set_loading_state(self, model_id: Optional[str]) -> None:
        with self._lock:
            self._loading_model_id = model_id

    def set_loaded_model(self, model_id: Optional[str]) -> None:
        with self._lock:
            self._loading_model_id = None
            self._loaded_model_id = model_id

    def get_loaded_model_id(self) -> Optional[str]:
        with self._lock:
            return self._loaded_model_id

    def set_active_model(self, model_id: str) -> Dict[str, Any]:
        """Select, verify, load, and test the active model for offline clipping."""
        if model_id not in EMBEDDING_CATALOG:
            return {"success": False, "message": f"Unsupported model ID: {model_id}"}

        dep = self.get_dependency_status()
        if not dep["ok"]:
            return {"success": False, "message": f"Dependency Missing: {dep['error']}"}

        ok, err = self.verify_model_integrity(model_id)
        if not ok:
            return {
                "success": False,
                "message": f"Model Not Downloaded / Integrity Check Failed ({model_id}): {err}",
            }

        load_res = self.load_model(model_id)
        if not load_res.get("success"):
            return load_res

        settings_manager.update_settings({"models": {"activeEmbeddingModel": model_id}})
        logger.info("Active offline embedding model verified and loaded: %s", model_id)
        return {
            "success": True,
            "active_model_id": model_id,
            "loaded_model_id": model_id,
            "model_path": str(self.get_model_path(model_id)),
            "message": f"Model Ready: '{model_id}' loaded and verified.",
        }

    def list_models(self) -> List[Dict[str, Any]]:
        """Return all catalog models with verified disk status, lifecycle state, selected/loaded flags, and size."""
        selected_id = self.get_selected_model_id()
        dep = self.get_dependency_status()
        dep_ok = dep["ok"]
        result = []

        for m_id, meta in EMBEDDING_CATALOG.items():
            installed, integrity_err = self.verify_model_integrity(m_id)
            target_dir = self.get_model_path(m_id)

            with self._lock:
                job = dict(self._download_jobs[m_id]) if m_id in self._download_jobs else None
                loading_id = self._loading_model_id
                loaded_id = self._loaded_model_id

            job_status = job.get("status") if job else None
            disk_size_str = meta["size_str"]
            is_loaded = (m_id == loaded_id and installed and dep_ok)
            is_selected = (m_id == selected_id and installed)

            if job_status in ("downloading", "installing"):
                status = job_status
            elif job_status == "error" and not installed:
                status = "failed"
            elif installed:
                if loading_id == m_id:
                    status = "loading"
                elif not dep_ok:
                    status = "not_ready"
                else:
                    status = "ready"
                try:
                    total_bytes = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file() and ".incomplete" not in f.name)
                    if total_bytes > 0:
                        disk_size_str = f"{total_bytes / (1024 * 1024):.1f} MB"
                except Exception:
                    pass
            else:
                status = "not_downloaded"

            result.append({
                "id": m_id,
                "name": meta["name"],
                "repo_id": meta["repo_id"],
                "size_str": disk_size_str,
                "estimated_bytes": meta["size_bytes"],
                "description": meta["description"],
                "languages": meta["languages"],
                "accuracy": meta["accuracy"],
                "speed": meta["speed"],
                "recommended_for": meta["recommended_for"],
                "status": status,
                "installed": installed,
                "is_selected": is_selected,
                "is_loaded": is_loaded,
                "is_active": is_loaded,
                "integrity_error": None if installed else integrity_err,
                "download_job": job,
            })

        return result

    def get_download_job(self, model_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            return self._download_jobs.get(model_id)

    def get_all_jobs(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            return dict(self._download_jobs)

    def download_model(self, model_id: str) -> Dict[str, Any]:
        """Start background download of a model."""
        if model_id not in EMBEDDING_CATALOG:
            return {"success": False, "message": f"Unknown model ID: {model_id}"}

        if self.is_model_installed(model_id):
            return {"success": True, "message": "Model is already downloaded and ready."}

        with self._lock:
            existing = self._download_jobs.get(model_id)
            if existing and existing.get("status") in ("downloading", "installing"):
                return {"success": True, "message": "Download is already in progress.", "job": existing}

            cancel_ev = threading.Event()
            self._cancel_events[model_id] = cancel_ev
            meta = EMBEDDING_CATALOG[model_id]
            job = {
                "model_id": model_id,
                "status": "downloading",
                "progress_pct": 1,
                "downloaded_bytes": 0,
                "total_bytes": meta["size_bytes"],
                "speed_mbps": 0.0,
                "start_time": time.time(),
                "error": None,
            }
            self._download_jobs[model_id] = job

        t = threading.Thread(target=self._run_download, args=(model_id,), daemon=True)
        t.start()

        return {"success": True, "message": f"Download started for {model_id}", "job": job}

    def cancel_download(self, model_id: str) -> Dict[str, Any]:
        """Cancel an active model download."""
        with self._lock:
            ev = self._cancel_events.get(model_id)
            if ev:
                ev.set()
            job = self._download_jobs.get(model_id)
            if job and job.get("status") in ("downloading", "installing"):
                job["status"] = "cancelled"
                job["error"] = "Download cancelled by user."
                return {"success": True, "message": f"Download cancelled for {model_id}"}
        return {"success": False, "message": "No active download found for this model."}

    def load_model(self, model_id: str) -> Dict[str, Any]:
        """Verify integrity, check dependency, load model into RAM, and run an embedding sanity test."""
        if model_id not in EMBEDDING_CATALOG:
            return {"success": False, "message": f"Unknown model ID: {model_id}"}
        try:
            from services.embedding_clipper import EmbeddingClipper
            clipper = EmbeddingClipper(model_id=model_id)
            model = clipper._load_model(model_id)
            vec = model.encode(["UpClip Studio embedding verification test."], convert_to_numpy=True)
            if vec is None or len(vec) == 0:
                raise RuntimeError("Embedding inference test returned empty vector.")
            return {
                "success": True,
                "loaded_model_id": model_id,
                "embedding_dim": int(vec.shape[-1]),
                "model_path": str(self.get_model_path(model_id)),
                "message": f"Model Ready: '{model_id}' loaded and verified (dim={vec.shape[-1]}).",
            }
        except Exception as e:
            return {"success": False, "message": f"Model Loading Failed: {e}"}

    def _run_download(self, model_id: str):
        meta = EMBEDDING_CATALOG[model_id]
        target_dir = self.get_model_path(model_id)
        target_dir.mkdir(parents=True, exist_ok=True)

        start_time = time.time()
        stop_monitoring = threading.Event()
        cancel_ev = self._cancel_events.get(model_id)

        def _monitor():
            while not stop_monitoring.is_set():
                time.sleep(0.75)
                if cancel_ev and cancel_ev.is_set():
                    break
                try:
                    cur_bytes = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file())
                    elapsed = max(time.time() - start_time, 0.5)
                    speed = round((cur_bytes / (1024 * 1024)) / elapsed, 2)
                    pct = min(int((cur_bytes / max(1, meta["size_bytes"])) * 95), 95)
                    pct = max(pct, 1)

                    with self._lock:
                        if model_id in self._download_jobs and self._download_jobs[model_id]["status"] == "downloading":
                            self._download_jobs[model_id]["downloaded_bytes"] = cur_bytes
                            self._download_jobs[model_id]["progress_pct"] = pct
                            self._download_jobs[model_id]["speed_mbps"] = speed
                except Exception:
                    pass

        mon_thread = threading.Thread(target=_monitor, daemon=True)
        mon_thread.start()

        try:
            from huggingface_hub import snapshot_download

            logger.info("Downloading embedding model %s from HuggingFace...", meta["repo_id"])
            snapshot_download(
                repo_id=meta["repo_id"],
                local_dir=str(target_dir),
                ignore_patterns=["onnx/*", "openvino/*", "*.onnx", "*.msgpack", "*.h5", "*.ot"],
            )

            stop_monitoring.set()
            mon_thread.join(timeout=2.0)

            if cancel_ev and cancel_ev.is_set():
                return

            with self._lock:
                self._download_jobs[model_id]["status"] = "installing"
                self._download_jobs[model_id]["progress_pct"] = 97

            ok, err = self.verify_model_integrity(model_id)
            if not ok:
                raise RuntimeError(f"Downloaded files failed verification: {err}")

            total_size = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file() and ".incomplete" not in f.name)
            with self._lock:
                self._download_jobs[model_id] = {
                    "model_id": model_id,
                    "status": "completed",
                    "progress_pct": 100,
                    "downloaded_bytes": total_size,
                    "total_bytes": total_size,
                    "speed_mbps": 0.0,
                    "error": None,
                }
            logger.info("Embedding model %s download and verification complete! (%d bytes)", model_id, total_size)

            saved = settings_manager.get("models.activeEmbeddingModel")
            if not saved:
                self.set_active_model(model_id)

        except Exception as e:
            stop_monitoring.set()
            logger.error("Download error for embedding model %s: %s", model_id, e)
            with self._lock:
                self._download_jobs[model_id] = {
                    "model_id": model_id,
                    "status": "error",
                    "progress_pct": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": meta["size_bytes"],
                    "speed_mbps": 0.0,
                    "error": str(e),
                }

    def delete_model(self, model_id: str) -> Dict[str, Any]:
        """Delete local model directory to free disk space."""
        if model_id not in EMBEDDING_CATALOG:
            return {"success": False, "message": f"Unknown model ID: {model_id}"}

        target_dir = self.get_model_path(model_id)
        if not target_dir.exists():
            return {"success": False, "message": "Model files are not downloaded."}

        try:
            shutil.rmtree(target_dir, ignore_errors=True)
            with self._lock:
                self._download_jobs.pop(model_id, None)

            # If this was active model, reset active model
            current_active = settings_manager.get("models.activeEmbeddingModel")
            if current_active == model_id:
                # Find another installed model or clear
                remaining = [m for m in EMBEDDING_CATALOG.keys() if self.is_model_installed(m)]
                new_active = remaining[0] if remaining else ""
                settings_manager.update_settings({"models": {"activeEmbeddingModel": new_active}})

            logger.info("Deleted embedding model: %s", model_id)
            return {"success": True, "message": f"Model {model_id} deleted successfully."}
        except Exception as e:
            logger.error("Failed to delete model %s: %s", model_id, e)
            return {"success": False, "message": f"Failed to delete model files: {e}"}


# Global singleton instance
model_manager = ModelManager()
