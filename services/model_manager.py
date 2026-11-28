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
        self._lock = threading.Lock()

    def get_model_path(self, model_id: str) -> Path:
        """Return local directory path for a model."""
        return self.storage_dir / model_id

    def is_model_installed(self, model_id: str) -> bool:
        """Check if model files exist on disk."""
        target_dir = self.get_model_path(model_id)
        if not target_dir.exists() or not target_dir.is_dir():
            return False

        # Model is considered installed only when both config and actual weights exist
        has_config = (target_dir / "config.json").exists()
        has_weight = any((target_dir / wf).exists() for wf in ("model.safetensors", "pytorch_model.bin"))
        return has_config and has_weight

    def get_active_model_id(self) -> str:
        """Get currently selected active embedding model ID."""
        saved = settings_manager.get("models.activeEmbeddingModel")
        if saved and saved in EMBEDDING_CATALOG and self.is_model_installed(saved):
            return saved

        # If saved model not installed, check if any installed model exists
        for m_id in EMBEDDING_CATALOG.keys():
            if self.is_model_installed(m_id):
                return m_id

        # Default fallback recommendation
        return "paraphrase-multilingual-MiniLM-L12-v2"

    def set_active_model(self, model_id: str) -> Dict[str, Any]:
        """Set the active model for offline clipping."""
        if model_id not in EMBEDDING_CATALOG:
            return {"success": False, "message": f"Unsupported model ID: {model_id}"}

        if not self.is_model_installed(model_id):
            return {
                "success": False,
                "message": f"Model {model_id} is not downloaded yet. Please download it first.",
            }

        settings_manager.update_settings({"models": {"activeEmbeddingModel": model_id}})
        logger.info("Active offline embedding model set to: %s", model_id)
        return {
            "success": True,
            "active_model_id": model_id,
            "message": f"Active embedding model set to {model_id}",
        }

    def list_models(self) -> List[Dict[str, Any]]:
        """Return all catalog models with disk status, active flag, and size."""
        active_id = self.get_active_model_id()
        result = []

        for m_id, meta in EMBEDDING_CATALOG.items():
            installed = self.is_model_installed(m_id)
            target_dir = self.get_model_path(m_id)

            with self._lock:
                job = self._download_jobs.get(m_id)

            is_downloading = job is not None and job.get("status") == "downloading"

            disk_size_str = meta["size_str"]
            if installed:
                status = "installed"
                # Compute actual disk usage
                try:
                    total_bytes = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file())
                    disk_size_str = f"{total_bytes / (1024 * 1024):.1f} MB"
                except Exception:
                    pass
            elif is_downloading:
                status = "downloading"
            else:
                status = "available"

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
                "is_active": (m_id == active_id and installed),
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
            if existing and existing.get("status") == "downloading":
                return {"success": True, "message": "Download is already in progress.", "job": existing}

            meta = EMBEDDING_CATALOG[model_id]
            job = {
                "model_id": model_id,
                "status": "downloading",
                "progress_pct": 5,
                "downloaded_bytes": 0,
                "total_bytes": meta["size_bytes"],
                "speed_mbps": 0.0,
                "start_time": time.time(),
                "error": None,
            }
            self._download_jobs[model_id] = job

        # Launch background worker
        t = threading.Thread(target=self._run_download, args=(model_id,), daemon=True)
        t.start()

        return {"success": True, "message": f"Download started for {model_id}", "job": job}

    def _run_download(self, model_id: str):
        meta = EMBEDDING_CATALOG[model_id]
        target_dir = self.get_model_path(model_id)
        target_dir.mkdir(parents=True, exist_ok=True)

        start_time = time.time()
        stop_monitoring = threading.Event()

        # Monitoring thread to update written file size periodically
        def _monitor():
            while not stop_monitoring.is_set():
                time.sleep(1.0)
                try:
                    cur_bytes = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file())
                    elapsed = max(time.time() - start_time, 0.5)
                    speed = round((cur_bytes / (1024 * 1024)) / elapsed, 2)
                    pct = min(int((cur_bytes / meta["size_bytes"]) * 95), 95)
                    pct = max(pct, 5)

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

            total_size = sum(f.stat().st_size for f in target_dir.rglob("*") if f.is_file())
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
            logger.info("Embedding model %s download complete! (%d bytes)", model_id, total_size)

            # Auto-set as active if no active model currently configured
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
