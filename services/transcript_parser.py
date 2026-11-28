"""
Universal Transcript Parser for UpClip Studio.

Normalizes transcripts from any source (.srt, .vtt, .json, Whisper dictionaries, or text)
into a unified schema:
    [
        {"start": float, "end": float, "text": str},
        ...
    ]
"""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path
from typing import Any, Dict, List, Union

logger = logging.getLogger(__name__)


def _timestamp_to_seconds(ts_str: str) -> float:
    """
    Parse a timestamp string in SRT (00:01:23,456) or VTT (00:01:23.456 / 01:23.456) format to seconds.
    """
    ts_str = ts_str.strip().replace(",", ".")
    parts = ts_str.split(":")
    try:
        if len(parts) == 3:
            hours = float(parts[0])
            minutes = float(parts[1])
            seconds = float(parts[2])
            return hours * 3600.0 + minutes * 60.0 + seconds
        elif len(parts) == 2:
            minutes = float(parts[0])
            seconds = float(parts[1])
            return minutes * 60.0 + seconds
        elif len(parts) == 1:
            return float(parts[0])
    except Exception:
        pass
    return 0.0


def _clean_text(raw_text: str) -> str:
    """Remove HTML/formatting tags and normalize whitespace."""
    if not raw_text:
        return ""
    # Strip HTML tags like <b>, <i>, <font>, etc.
    cleaned = re.sub(r"<[^>]+>", "", raw_text)
    # Strip ASS/SSA tags like {\an8}
    cleaned = re.sub(r"\{[^}]+\}", "", cleaned)
    # Collapse multiple whitespaces
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


class TranscriptParser:
    """
    Universal Parser for subtitle and transcript data.
    Supports SRT, WebVTT, JSON files, Whisper outputs, and raw Python collections.
    """

    @classmethod
    def parse_srt(cls, text: str) -> List[Dict[str, Any]]:
        """Parse raw SRT subtitle content into normalized segments."""
        segments: List[Dict[str, Any]] = []
        # Standard SRT block regex: index, time range, text
        pattern = re.compile(
            r"(?:\d+\s*\r?\n)?(\d{1,2}:\d{2}:\d{2}[,\.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,\.]\d{1,3})[^\r\n]*\r?\n(.*?)(?=\r?\n\r?\n|\Z)",
            re.DOTALL,
        )

        for match in pattern.finditer(text):
            start_str, end_str, body = match.groups()
            start_sec = round(_timestamp_to_seconds(start_str), 3)
            end_sec = round(_timestamp_to_seconds(end_str), 3)
            content = _clean_text(body)
            if content and end_sec > start_sec:
                segments.append({
                    "start": start_sec,
                    "end": end_sec,
                    "text": content,
                })
        return segments

    @classmethod
    def parse_vtt(cls, text: str) -> List[Dict[str, Any]]:
        """Parse raw WebVTT subtitle content into normalized segments."""
        segments: List[Dict[str, Any]] = []
        # WebVTT cue pattern (hours optional: (?:(\d{1,2}):)?(\d{2}):(\d{2}\.\d{3}))
        pattern = re.compile(
            r"((?:\d{1,2}:)?\d{2}:\d{2}\.\d{1,3})\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}\.\d{1,3})[^\r\n]*\r?\n(.*?)(?=\r?\n\r?\n|\Z)",
            re.DOTALL,
        )

        # Skip WEBVTT header line if present
        for match in pattern.finditer(text):
            start_str, end_str, body = match.groups()
            start_sec = round(_timestamp_to_seconds(start_str), 3)
            end_sec = round(_timestamp_to_seconds(end_str), 3)
            content = _clean_text(body)
            if content and end_sec > start_sec:
                segments.append({
                    "start": start_sec,
                    "end": end_sec,
                    "text": content,
                })
        return segments

    @classmethod
    def parse_json(cls, data: Union[str, dict, list]) -> List[Dict[str, Any]]:
        """
        Parse JSON content or dictionary (Whisper output, YouTube captions, custom JSON).
        """
        if isinstance(data, str):
            try:
                parsed = json.loads(data)
            except Exception as e:
                logger.error("Failed to parse JSON string: %s", e)
                return []
        else:
            parsed = data

        raw_list: List[Any] = []
        if isinstance(parsed, dict):
            # Extract common segments container keys
            for key in ["segments", "captions", "transcript", "items", "words"]:
                if key in parsed and isinstance(parsed[key], list):
                    raw_list = parsed[key]
                    break
            if not raw_list and "text" in parsed:
                # Flat single text object
                return [{
                    "start": float(parsed.get("start", 0.0)),
                    "end": float(parsed.get("end", 0.0)),
                    "text": _clean_text(parsed["text"]),
                }]
        elif isinstance(parsed, list):
            raw_list = parsed

        segments: List[Dict[str, Any]] = []
        for item in raw_list:
            if isinstance(item, dict):
                start = float(item.get("start") or item.get("startTime") or 0.0)
                end = float(item.get("end") or item.get("endTime") or (start + 1.0))
                text = _clean_text(str(item.get("text") or item.get("content") or item.get("word") or ""))
                if text and end > start:
                    segments.append({
                        "start": round(start, 3),
                        "end": round(end, 3),
                        "text": text,
                    })
            elif isinstance(item, (list, tuple)) and len(item) >= 3:
                # Format: [start, end, text] or [word, start, end]
                try:
                    if isinstance(item[0], (int, float)) and isinstance(item[1], (int, float)):
                        s, e, t = float(item[0]), float(item[1]), str(item[2])
                    else:
                        t, s, e = str(item[0]), float(item[1]), float(item[2])
                    cleaned = _clean_text(t)
                    if cleaned and e > s:
                        segments.append({
                            "start": round(s, 3),
                            "end": round(e, 3),
                            "text": cleaned,
                        })
                except Exception:
                    continue

        return segments

    @classmethod
    def parse(cls, source: Union[str, Path, dict, list]) -> List[Dict[str, Any]]:
        """
        Universal entry point. Detects source format (file path, raw SRT, VTT, JSON, dict)
        and returns normalized list of segments.
        """
        if source is None:
            return []

        # If already a list of correctly formatted segment dicts
        if isinstance(source, list):
            if source and isinstance(source[0], dict) and "start" in source[0] and "text" in source[0]:
                normalized = []
                for s in source:
                    txt = _clean_text(str(s.get("text", "")))
                    st = round(float(s.get("start", 0.0)), 3)
                    et = round(float(s.get("end", st + 1.0)), 3)
                    if txt and et > st:
                        normalized.append({"start": st, "end": et, "text": txt})
                normalized.sort(key=lambda x: x["start"])
                return normalized
            return cls.parse_json(source)

        if isinstance(source, dict):
            return cls.parse_json(source)

        # Check if source is a file path
        path_obj = None
        if isinstance(source, Path):
            path_obj = source
        elif isinstance(source, str):
            p = Path(source)
            if p.exists() and p.is_file():
                path_obj = p

        if path_obj:
            suffix = path_obj.suffix.lower()
            try:
                content = path_obj.read_text(encoding="utf-8", errors="replace")
            except Exception as e:
                logger.error("Failed to read transcript file %s: %s", path_obj, e)
                return []

            if suffix == ".srt":
                segments = cls.parse_srt(content)
            elif suffix == ".vtt":
                segments = cls.parse_vtt(content)
            elif suffix == ".json":
                segments = cls.parse_json(content)
            else:
                # Auto-detect content format
                if "-->" in content:
                    segments = cls.parse_vtt(content) if "WEBVTT" in content else cls.parse_srt(content)
                elif content.strip().startswith("{") or content.strip().startswith("["):
                    segments = cls.parse_json(content)
                else:
                    segments = []
            segments.sort(key=lambda x: x["start"])
            return segments

        # Source is a raw string
        if isinstance(source, str):
            trimmed = source.strip()
            if trimmed.startswith("{") or trimmed.startswith("["):
                segments = cls.parse_json(trimmed)
            elif "-->" in trimmed:
                segments = cls.parse_vtt(trimmed) if "WEBVTT" in trimmed else cls.parse_srt(trimmed)
            else:
                segments = []
            segments.sort(key=lambda x: x["start"])
            return segments

        return []

    @classmethod
    def format_for_ai(cls, segments: List[Dict[str, Any]], max_chars: int = 120000) -> str:
        """
        Format normalized segments into a clean, human-readable transcript with timestamps
        for sending to Google AI Studio API:
            [00:14 - 00:22] Text here...
        """
        if not segments:
            return ""

        lines = []
        for seg in segments:
            st = float(seg.get("start", 0.0))
            et = float(seg.get("end", st + 1.0))
            text = seg.get("text", "").strip()
            if not text:
                continue

            st_min, st_sec = int(st // 60), st % 60
            et_min, et_sec = int(et // 60), et % 60
            lines.append(f"[{st_min:02d}:{st_sec:05.2f} -> {et_min:02d}:{et_sec:05.2f}] {text}")

        formatted = "\n".join(lines)
        if len(formatted) > max_chars:
            formatted = formatted[:max_chars] + "\n...[Transcript truncated due to length]..."
        return formatted


def parse_transcript(source: Union[str, Path, dict, list]) -> List[Dict[str, Any]]:
    """Convenience functional wrapper."""
    return TranscriptParser.parse(source)
