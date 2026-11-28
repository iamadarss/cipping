"""
Offline Semantic Topic Segmentation & Clipper for UpClip Studio.
Performs 100% offline video clipping using local sentence embeddings (sentence-transformers),
calculating rolling cosine similarity, detecting topic boundaries, and snapping cuts
to natural sentence endings and silence gaps (> 0.35s).
"""

from __future__ import annotations

import logging
import math
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

import numpy as np

from services.model_manager import model_manager, EMBEDDING_CATALOG
from services.transcript_parser import TranscriptParser

logger = logging.getLogger(__name__)

# Loaded model cache to avoid re-initializing weights on every clip request
_MODEL_CACHE: Dict[str, Any] = {}
_CACHE_LOCK = threading.Lock() if "threading" in globals() else None


def _cosine_similarity(vec_a: np.ndarray, vec_b: np.ndarray) -> float:
    """Compute cosine similarity between two 1D or 2D numpy vectors."""
    norm_a = np.linalg.norm(vec_a)
    norm_b = np.linalg.norm(vec_b)
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return float(np.dot(vec_a, vec_b) / (norm_a * norm_b))


def _extract_title(clip_text: str, index: int = 1) -> str:
    """
    Generate an engaging, natural clip title from the opening hook sentence
    or highest-information clause in the segment.
    """
    if not clip_text:
        return f"Viral Highlight {index}"

    # Split into sentences or clauses
    sentences = re.split(r"[.!?|।\n]+", clip_text)
    meaningful = [s.strip() for s in sentences if len(s.strip().split()) >= 3]

    if meaningful:
        first = meaningful[0]
        # Clean leading fillers
        cleaned = re.sub(
            r"^(so|and|but|actually|basically|you know|to|well|dekho|toh|aur|lekin)\s+",
            "",
            first,
            flags=re.IGNORECASE,
        ).strip()
        words = cleaned.split()
        if 3 <= len(words) <= 12:
            return " ".join(words).strip()
        elif len(words) > 12:
            return " ".join(words[:10]).strip() + "..."

    # Fallback to first 8 words
    words = clip_text.split()
    return " ".join(words[:8]).strip() if words else f"Viral Highlight {index}"


def _compute_offline_viral_score(
    duration: float,
    internal_coherence: float,
    word_count: int,
    has_strong_hook: bool,
) -> int:
    """
    Calculate explainable virality score (0-100) based on:
    - Duration sweet spot (optimal Shorts/Reels retention is 50-85s)
    - Semantic topic coherence (internal vector alignment)
    - Speech tempo & density (words per second)
    - Opening hook sharpness
    """
    score = 65.0  # baseline

    # 1. Duration optimality (sweet spot: 50s - 90s)
    if 50.0 <= duration <= 90.0:
        score += 15.0
    elif 40.0 <= duration < 50.0 or 90.0 < duration <= 110.0:
        score += 8.0
    else:
        score += 2.0

    # 2. Topic coherence (internal similarity 0.0 - 1.0)
    coherence_boost = min(max(internal_coherence * 15.0, 0.0), 15.0)
    score += coherence_boost

    # 3. Speech density (words per second: 2.0 to 3.5 wps is engaging)
    wps = word_count / max(duration, 1.0)
    if 2.2 <= wps <= 3.8:
        score += 8.0
    elif 1.5 <= wps < 2.2:
        score += 4.0

    # 4. Opening hook
    if has_strong_hook:
        score += 5.0

    return min(max(int(round(score)), 55), 98)


class EmbeddingClipper:
    """
    100% Offline Semantic Clipper.
    Segments video transcripts into viral standalone clips using local SentenceTransformers.
    """

    def __init__(self, model_id: Optional[str] = None):
        self.requested_model_id = model_id

    def _load_model(self, model_id: str):
        """Load sentence-transformers model from local disk or fallback."""
        global _MODEL_CACHE
        if model_id in _MODEL_CACHE:
            return _MODEL_CACHE[model_id]

        from sentence_transformers import SentenceTransformer

        model_path = model_manager.get_model_path(model_id)
        if model_path.exists() and model_manager.is_model_installed(model_id):
            logger.info("Loading offline embedding model from disk: %s", model_path)
            model = SentenceTransformer(str(model_path))
        else:
            # Check local cache first without blocking on network download
            meta = EMBEDDING_CATALOG.get(model_id, {})
            repo_id = meta.get("repo_id", model_id)
            try:
                model = SentenceTransformer(repo_id, local_files_only=True)
            except Exception:
                raise RuntimeError(
                    f"Model '{model_id}' is not installed locally in models/embeddings. "
                    "Download it from Settings -> Offline Clipping Models."
                )

        _MODEL_CACHE[model_id] = model
        return model

    def clip(
        self,
        transcript_source: Union[str, Path, dict, list],
        model_id: Optional[str] = None,
        target_clips: Optional[int] = None,
        min_duration: float = 45.0,
        max_duration: float = 120.0,
        silence_gap_threshold: float = 0.35,
    ) -> Dict[str, Any]:
        """
        Analyze transcript and return standalone viral clips with dynamic durations.
        """
        segments = TranscriptParser.parse(transcript_source)
        if not segments:
            return {"total_clips": 0, "clips": [], "error": "Transcript is empty or invalid"}

        total_video_duration = segments[-1]["end"] - segments[0]["start"]

        # If entire video is already within single clip target duration
        if total_video_duration <= max_duration:
            clip_text = " ".join(s["text"] for s in segments)
            return {
                "total_clips": 1,
                "clips": [
                    {
                        "title": _extract_title(clip_text, 1),
                        "viral_score": 92,
                        "start_time": round(segments[0]["start"], 2),
                        "end_time": round(segments[-1]["end"], 2),
                        "duration_sec": round(total_video_duration, 2),
                    }
                ],
                "model_used": "direct_single_clip",
            }

        # Resolve model
        active_id = model_id or self.requested_model_id or model_manager.get_active_model_id()
        try:
            model = self._load_model(active_id)
        except Exception as load_err:
            logger.warning("Could not load embedding model %s (%s). Falling back to heuristic segmentation.", active_id, load_err)
            return self._fallback_segmentation(segments, min_duration, max_duration, silence_gap_threshold)

        # 1. Group very small word-level segments into thought chunks (e.g. 6-12 words or 2-4s)
        chunks: List[Dict[str, Any]] = []
        cur_words: List[str] = []
        c_start = segments[0]["start"]
        c_end = segments[0]["end"]

        for i, s in enumerate(segments):
            cur_words.append(s["text"])
            c_end = s["end"]

            is_sentence_end = bool(re.search(r"[.!?|।]$", s["text"]))
            has_silence = False
            if i < len(segments) - 1:
                next_start = segments[i + 1]["start"]
                if (next_start - s["end"]) >= silence_gap_threshold:
                    has_silence = True

            dur = c_end - c_start
            if (dur >= 3.0 and (is_sentence_end or has_silence)) or dur >= 6.0 or i == len(segments) - 1:
                chunk_text = " ".join(cur_words).strip()
                if chunk_text:
                    chunks.append({
                        "start": c_start,
                        "end": c_end,
                        "duration": dur,
                        "text": chunk_text,
                        "is_sentence_end": is_sentence_end,
                        "has_silence_after": has_silence,
                    })
                cur_words = []
                if i < len(segments) - 1:
                    c_start = segments[i + 1]["start"]

        if not chunks:
            return {"total_clips": 0, "clips": [], "error": "No viable chunks extracted"}

        # 2. Encode all chunks into embeddings
        texts = [c["text"] for c in chunks]
        embeddings = model.encode(texts, convert_to_numpy=True, normalize_embeddings=True)

        # 3. Compute rolling cosine similarities between adjacent chunks
        similarities = []
        for i in range(len(embeddings) - 1):
            sim = _cosine_similarity(embeddings[i], embeddings[i + 1])
            similarities.append(sim)

        # Calculate dynamic threshold for topic boundary split
        if similarities:
            sim_mean = float(np.mean(similarities))
            sim_std = float(np.std(similarities))
            split_threshold = max(sim_mean - 0.7 * sim_std, 0.40)
        else:
            split_threshold = 0.50

        # 4. Formulate clips respecting [min_duration, max_duration] and natural boundaries
        clips: List[Dict[str, Any]] = []
        clip_chunks: List[int] = []
        clip_start_idx = 0

        for idx, chunk in enumerate(chunks):
            clip_chunks.append(idx)
            cur_clip_dur = chunk["end"] - chunks[clip_chunks[0]]["start"]

            # Check boundary conditions
            is_boundary = False
            if idx < len(chunks) - 1:
                sim = similarities[idx]
                has_natural_break = chunk["is_sentence_end"] or chunk["has_silence_after"]

                # A. Exceeded target duration and reached a natural break
                if cur_clip_dur >= min_duration and has_natural_break and sim < split_threshold:
                    is_boundary = True
                # B. Approaching max duration ceiling -> must split at closest natural break
                elif cur_clip_dur >= (max_duration - 10.0) and has_natural_break:
                    is_boundary = True
                # C. Hard cap reached
                elif cur_clip_dur >= max_duration:
                    is_boundary = True
            else:
                # Last chunk
                is_boundary = True

            if is_boundary and cur_clip_dur >= min_duration * 0.75:
                # Finalize clip
                c_start_time = round(chunks[clip_chunks[0]]["start"], 2)
                c_end_time = round(chunk["end"], 2)
                c_dur = round(c_end_time - c_start_time, 2)
                c_full_text = " ".join(chunks[k]["text"] for k in clip_chunks).strip()

                # Calculate internal coherence
                clip_embs = embeddings[clip_chunks]
                clip_centroid = np.mean(clip_embs, axis=0)
                sims_to_centroid = [
                    _cosine_similarity(e, clip_centroid) for e in clip_embs
                ]
                avg_coherence = float(np.mean(sims_to_centroid)) if sims_to_centroid else 0.80

                # Hook test: does first chunk have high engagement or strong statement
                first_chunk_text = chunks[clip_chunks[0]]["text"]
                has_hook = bool(re.search(r"^(how|why|what|the secret|never|always|3 ways|top|this is|agar|kya|kyun|yeh)", first_chunk_text, flags=re.IGNORECASE))

                viral_score = _compute_offline_viral_score(
                    c_dur, avg_coherence, len(c_full_text.split()), has_hook
                )
                title = _extract_title(c_full_text, len(clips) + 1)

                clips.append({
                    "title": title,
                    "viral_score": viral_score,
                    "start_time": c_start_time,
                    "end_time": c_end_time,
                    "duration_sec": c_dur,
                })

                # Reset for next clip
                clip_chunks = []

        # If leftover tail is too short (< min_duration) and we have prior clips, merge with last
        if clip_chunks and clips:
            tail_end = round(chunks[clip_chunks[-1]]["end"], 2)
            extra_dur = tail_end - clips[-1]["end_time"]
            if clips[-1]["duration_sec"] + extra_dur <= max_duration:
                clips[-1]["end_time"] = tail_end
                clips[-1]["duration_sec"] = round(clips[-1]["end_time"] - clips[-1]["start_time"], 2)

        # Sort descending by viral score
        clips.sort(key=lambda x: x["viral_score"], reverse=True)

        # If target_clips requested, slice top N
        if target_clips and target_clips > 0 and len(clips) > target_clips:
            clips = clips[:target_clips]

        return {
            "total_clips": len(clips),
            "clips": clips,
            "model_used": active_id,
        }

    def _fallback_segmentation(
        self,
        segments: List[Dict[str, Any]],
        min_duration: float,
        max_duration: float,
        silence_gap: float,
    ) -> Dict[str, Any]:
        """Heuristic sentence-boundary fallback when no embedding model weights are loaded."""
        clips = []
        cur_segs = []
        c_start = segments[0]["start"]

        for i, s in enumerate(segments):
            cur_segs.append(s)
            dur = s["end"] - c_start
            is_end = bool(re.search(r"[.!?|।]$", s["text"])) or (
                i < len(segments) - 1 and (segments[i + 1]["start"] - s["end"]) >= silence_gap
            )

            if (dur >= min_duration and is_end) or dur >= max_duration or i == len(segments) - 1:
                c_end = s["end"]
                full_txt = " ".join(x["text"] for x in cur_segs).strip()
                clips.append({
                    "title": _extract_title(full_txt, len(clips) + 1),
                    "viral_score": 80 if len(clips) == 0 else 75,
                    "start_time": round(c_start, 2),
                    "end_time": round(c_end, 2),
                    "duration_sec": round(c_end - c_start, 2),
                })
                cur_segs = []
                if i < len(segments) - 1:
                    c_start = segments[i + 1]["start"]

        return {
            "total_clips": len(clips),
            "clips": clips,
            "model_used": "offline_heuristic_fallback",
        }


# Global singleton instance
embedding_clipper = EmbeddingClipper()
