"""
Services package for UpClip Studio.
Provides transcript parsing, online AI clipping (Gemini), and local offline clipping models.
"""

from services.transcript_parser import TranscriptParser, parse_transcript
from services.gemini_clipper import GeminiClipper
from services.embedding_clipper import EmbeddingClipper, embedding_clipper
from services.model_manager import ModelManager, model_manager

__all__ = [
    "TranscriptParser",
    "parse_transcript",
    "GeminiClipper",
    "EmbeddingClipper",
    "embedding_clipper",
    "ModelManager",
    "model_manager",
]
