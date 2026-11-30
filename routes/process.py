"""Process route - runs the full AI pipeline with live status tracking."""

import json
import os
import threading
import time
import logging
from pathlib import Path

import config
from flask import Blueprint, request, jsonify, current_app

from utils.ffmpeg_utils import check_ffmpeg
from utils.video_utils import VideoLoader
from utils.clip_generator import ClipGenerator

from ai.whisper_engine import WhisperEngine
from ai.subtitle_builder import SubtitleBuilder
from ai.subtitle_renderer import SubtitleRenderer
from ai.animated_caption_renderer import AnimatedCaptionRenderer
from ai.translation import translate_transcript
from core.settings_manager import settings_manager

logger = logging.getLogger(__name__)

process_bp = Blueprint("process", __name__, url_prefix="/process")

# In-memory job store
JOBS = {}
JOB_COUNTER = 0
JOB_LOCK = threading.Lock()


class PipelineJob:
    """Track the status and progress of a pipeline run."""

    def __init__(self, job_id, filename, settings=None):
        self.job_id = job_id
        self.filename = filename
        self.settings = settings or {}
        self.status = "queued"          # queued | running | done | error
        self.step = ""
        self.steps_completed = 0
        self.total_steps = 8
        self.logs = []
        self.error = None
        self.result = None
        self.finished = False
        self.clips_meta = []
        self.caption_style = None
        self.project_id = None
        self.caption_files = []

    def add_log(self, message):
        self.logs.append(message)

    def set_step(self, index, name, message=""):
        self.step = name
        self.steps_completed = index
        if message:
            self.add_log(message)

    def to_dict(self):
        return {
            "job_id": self.job_id,
            "filename": self.filename,
            "status": self.status,
            "step": self.step,
            "steps_completed": self.steps_completed,
            "total_steps": self.total_steps,
            "logs": self.logs,
            "error": self.error,
            "result": self.result,
            "finished": self.finished,
            "clips_meta": self.clips_meta,
            "caption_style": self.caption_style,
            "project_id": self.project_id,
            "caption_files": self.caption_files,
        }


def _sanitize_subtitle_color(color):
    """Convert a hex color like #FFFFFF or FFFFFF to ASS &H format."""
    color = (color or "").strip().lstrip("#")
    if len(color) != 6:
        return None
    try:
        r, g, b = color[0:2], color[2:4], color[4:6]
        return f"&H{b}{g}{r}&"
    except Exception:
        return None


def _build_style_options(settings):
    """Build a style dict for the subtitle renderer from user settings."""
    sub = settings.get("subtitle", {}) or {}

    style = {}

    # Position -> ASS alignment
    position = sub.get("position", "bottom")
    alignment_map = {
        "bottom": 2,
        "top": 8,
        "middle": 5,
    }
    style["alignment"] = alignment_map.get(position, 2)

    font = sub.get("font")
    if font:
        style["font"] = font

    try:
        size = int(sub.get("size", 22))
        style["font_size"] = size
    except (TypeError, ValueError):
        pass

    color = _sanitize_subtitle_color(sub.get("color"))
    if color:
        style["primary_color"] = color

    try:
        outline = int(sub.get("outline", 2))
        style["outline"] = outline
    except (TypeError, ValueError):
        pass

    try:
        shadow = int(sub.get("shadow", 1))
        style["shadow"] = shadow
    except (TypeError, ValueError):
        pass

    return style or None


def run_pipeline_job(job, app=None):
    """Execute the full AI pipeline and update the job status."""
    ctx = None
    if app:
        try:
            ctx = app.app_context()
            ctx.push()
        except Exception:
            ctx = None

    settings = job.settings
    try:
        job.status = "running"
        job.add_log("Pipeline started.")

        project_id = settings.get("project_id")
        if not project_id:
            from core.project_state import project_state
            video = config.INPUT_DIR / job.filename
            if video.exists():
                from utils.video_utils import VideoLoader
                try:
                    loader = VideoLoader(video)
                    _ = loader.metadata()
                    loader.close()
                except Exception:
                    pass
                proj = project_state.create_project(job.filename, f"/download/input/{job.filename}")
                project_id = proj.project_id
            else:
                project_id = f"proj_{job.job_id}"
        job.project_id = project_id

        # Load settings & Engine toggles
        language = settings.get("language", "auto")
        raw_aspect = settings.get("aspect") or settings.get("aspect_ratio") or settings.get("aspectRatio") or "9:16"
        aspect_key = str(raw_aspect).strip().replace("/", ":")
        if aspect_key not in config.ASPECT_OPTIONS:
            aspect_key = "9:16"

        clipping_mode = settings.get("clipping_mode", config.CLIPPING_AI)
        clip_duration = settings.get("clip_duration")
        clip_count = settings.get("clip_count")
        naming = settings.get("naming", getattr(config, "DEFAULT_NAMING", config.NAME_CONTENT))
        naming_prefix = settings.get("naming_prefix")
        naming_format = settings.get("naming_format")
        subtitle_enabled = settings.get("subtitle_enabled", True)
        subtitle_translate = settings.get("subtitle_language", language)
        quality = settings.get("quality", config.DEFAULT_QUALITY)
        caption_enabled = settings.get("caption_enabled", config.CAPTION_ENABLED)

        # Whisper AI & Custom Subtitle Mutual Exclusion (Backend Enforcement)
        whisper_enabled = bool(settings.get("whisper_enabled", True))
        whisper_model = settings.get("whisper_model") or getattr(config, "WHISPER_MODEL", "base")
        use_uploaded_subtitles = bool(settings.get("use_uploaded_subtitles", False))
        uploaded_sub_filename = (settings.get("uploaded_subtitle_file") or settings.get("uploaded_transcript_file")) if use_uploaded_subtitles else None
        if use_uploaded_subtitles:
            whisper_enabled = False
        elif whisper_enabled:
            use_uploaded_subtitles = False
            uploaded_sub_filename = None

        ai_output_format = str(settings.get("ai_output_format") or "standard").lower().strip()
        naming_mode = str(settings.get("naming_mode") or "offline").lower().strip()
        if naming_mode not in ("offline", "online"):
            naming_mode = "offline"

        min_clip_dur = float(settings.get("min_clip_duration") or getattr(config, "MIN_CLIP_DURATION", 60.0))
        max_clip_dur = float(settings.get("max_clip_duration") or getattr(config, "MAX_CLIP_DURATION", 120.0))

        smart_reframe_enabled = settings.get("smart_reframe_enabled", True)
        reframe_mode = settings.get("reframe_mode", "smart")

        audio_energy_enabled = settings.get("audio_energy_enabled", True)
        motion_detection_enabled = settings.get("motion_detection_enabled", True)
        emotion_detection_enabled = settings.get("emotion_detection_enabled", True)
        keyword_extraction_enabled = settings.get("keyword_extraction_enabled", True)
        audio_normalization_enabled = settings.get("audio_normalization_enabled", True)

        user_specified_size = settings.get("caption_size")
        try:
            user_specified_size = int(user_specified_size) if user_specified_size is not None and user_specified_size != "" else None
        except (TypeError, ValueError):
            user_specified_size = None

        caption_style_data = settings.get("caption_style")
        if caption_style_data:
            from core.project_state import CaptionStyleConfig
            resolved_style_size = (
                user_specified_size
                or caption_style_data.get("font_size")
                or caption_style_data.get("fontSize")
                or config.CAPTION_FONT_SIZE
            )
            try:
                resolved_style_size = int(resolved_style_size)
            except (TypeError, ValueError):
                resolved_style_size = config.CAPTION_FONT_SIZE

            job.caption_style = CaptionStyleConfig(
                id=caption_style_data.get("id", "custom"),
                name=caption_style_data.get("name", "Custom"),
                font_family=caption_style_data.get("font_family") or caption_style_data.get("fontFamily", "Arial Black"),
                font_size=resolved_style_size,
                font_weight=int(caption_style_data.get("font_weight") or caption_style_data.get("fontWeight", 800)),
                text_color=caption_style_data.get("text_color") or caption_style_data.get("textColor", "#FFFFFF"),
                active_word_color=caption_style_data.get("active_word_color") or caption_style_data.get("activeWordColor", "#fbbf24"),
                background_color=caption_style_data.get("background_color") or caption_style_data.get("backgroundColor") or caption_style_data.get("bgColor", "#000000"),
                background_opacity=float(caption_style_data.get("background_opacity") or caption_style_data.get("backgroundOpacity", 0.0)),
                outline_color=caption_style_data.get("outline_color") or caption_style_data.get("outlineColor", "#000000"),
                outline_width=int(caption_style_data.get("outline_width") or caption_style_data.get("outlineWidth", 3)),
                shadow_color=caption_style_data.get("shadow_color") or caption_style_data.get("shadowColor", "#000000"),
                shadow_blur=int(caption_style_data.get("shadow_blur") or caption_style_data.get("shadowBlur", 4)),
                shadow_offset_y=int(caption_style_data.get("shadow_offset_y") or caption_style_data.get("shadowOffsetY", 2)),
                position=caption_style_data.get("position", "bottom"),
                animation=caption_style_data.get("animation", "pop"),
                letter_spacing=int(caption_style_data.get("letter_spacing") or caption_style_data.get("letterSpacing", 0)),
                line_height=float(caption_style_data.get("line_height") or caption_style_data.get("lineHeight", 1.2)),
                max_lines=int(caption_style_data.get("max_lines") or caption_style_data.get("maxLines", 2)),
            )
            from core.project_state import project_state
            project_state.set_caption_style(project_id, job.caption_style)

        # Animated caption style options
        user_words_per_chunk = int(settings.get("caption_words_per_chunk") or settings.get("words_per_chunk") or 4)
        caption_opts = {
            "animation": settings.get("caption_animation", config.CAPTION_ANIMATION),
            "position": settings.get("caption_position", config.CAPTION_POSITION),
            "font": settings.get("caption_font", config.CAPTION_FONT),
            "size": user_specified_size or config.CAPTION_FONT_SIZE,
            "color": settings.get("caption_color", config.CAPTION_COLOR),
            "background": settings.get("caption_background", config.CAPTION_BACKGROUND),
            "outline": settings.get("caption_outline", config.CAPTION_OUTLINE),
            "margin_v": settings.get("caption_margin_v", config.CAPTION_MARGIN_V),
            "min_word_ms": settings.get("caption_min_word_ms", config.CAPTION_MIN_WORD_MS),
            "words_per_chunk": user_words_per_chunk,
            "highlight_color": settings.get("caption_highlight_color", "#FFDD00"),
        }
        # Resolve canonical template / preset from CaptionPresetRegistry
        tmpl_id = (
            settings.get("template")
            or settings.get("template_id")
            or settings.get("preset_id")
            or settings.get("caption_template")
            or settings_manager.get("general.preferredTemplate")
            or settings_manager.get("captions.preferredTemplate")
            or "clean_creator"
        )
        if tmpl_id:
            try:
                from ai.caption_presets import get_preset, CaptionPresetRegistry
                preset_obj = get_preset(tmpl_id)
                if preset_obj:
                    p_dict = preset_obj.to_dict()
                    caption_opts.update(p_dict)
                    caption_opts["id"] = preset_obj.id
                    caption_opts["preset_id"] = preset_obj.id
            except Exception:
                pass

        # Merge custom Caption Studio preset style if supplied (supporting both camelCase & snake_case)
        custom_cs_style = settings.get("custom_caption_style") or {}
        if custom_cs_style:
            f_fam = custom_cs_style.get("font_family") or custom_cs_style.get("fontFamily")
            if f_fam: caption_opts["font"] = f_fam
            f_sz = custom_cs_style.get("font_size") or custom_cs_style.get("fontSize")
            if f_sz: caption_opts["size"] = int(f_sz)
            t_col = custom_cs_style.get("text_color") or custom_cs_style.get("textColor")
            if t_col: caption_opts["color"] = t_col
            h_col = custom_cs_style.get("active_word_color") or custom_cs_style.get("activeWordColor")
            if h_col: caption_opts["highlight_color"] = h_col
            o_wid = custom_cs_style.get("outline_width") if custom_cs_style.get("outline_width") is not None else custom_cs_style.get("strokeWidth")
            if o_wid is not None: caption_opts["outline"] = int(o_wid)
            s_blr = custom_cs_style.get("shadow_blur") if custom_cs_style.get("shadow_blur") is not None else custom_cs_style.get("shadowBlur")
            if s_blr is not None: caption_opts["shadow"] = int(s_blr)
            anim = custom_cs_style.get("animation")
            if anim: caption_opts["animation"] = anim
            pos = custom_cs_style.get("position")
            if not pos and custom_cs_style.get("posYPercent"):
                try:
                    py = float(custom_cs_style["posYPercent"])
                    pos = "top" if py < 40 else ("bottom" if py > 70 else "middle")
                except Exception:
                    pass
            if pos: caption_opts["position"] = pos
        if job.caption_style:
            caption_opts["font"] = job.caption_style.font_family or caption_opts["font"]
            if user_specified_size:
                caption_opts["size"] = user_specified_size
                job.caption_style.font_size = user_specified_size
            elif job.caption_style.font_size:
                caption_opts["size"] = job.caption_style.font_size
            caption_opts["color"] = job.caption_style.text_color or caption_opts["color"]
            caption_opts["background"] = job.caption_style.background_color or caption_opts["background"]
            caption_opts["outline"] = job.caption_style.outline_width if job.caption_style.outline_width is not None else caption_opts["outline"]
            if hasattr(job.caption_style, "position") and job.caption_style.position:
                caption_opts["position"] = job.caption_style.position
            if hasattr(job.caption_style, "animation") and job.caption_style.animation:
                caption_opts["animation"] = job.caption_style.animation
        caption_template = settings.get("caption_template")
        hook_title_enabled = settings.get("hook_title_enabled", True)
        contextual_emoji_enabled = settings.get("contextual_emoji_enabled", True)

        caption_opts["emoji"] = bool(contextual_emoji_enabled)

        # 1. FFmpeg check
        job.set_step(1, "Checking FFmpeg")
        status, version = check_ffmpeg()
        if not status:
            raise RuntimeError(f"FFmpeg not installed: {version}")
        job.add_log(f"FFmpeg OK - {version}")

        video = config.INPUT_DIR / job.filename
        if not video.exists():
            raise RuntimeError(f"Video not found: {video}")

        # 2. Load video + metadata + thumbnail
        job.set_step(2, "Loading video & metadata")
        loader = VideoLoader(video)
        info = loader.metadata()
        job.add_log(f"Video: {info['width']}x{info['height']}, "
                    f"{info['duration']}s, {info['fps']} fps")

        thumb = config.THUMBNAIL_DIR / f"{Path(job.filename).stem}_thumb.jpg"
        loader.thumbnail(thumb)
        loader.close()
        job.add_log(f"Thumbnail saved: {thumb.name}")

        # 3. Speech-to-text / Subtitle source resolution
        job.set_step(3, "Resolving speech transcript and subtitles")
        transcript = []
        stem = Path(job.filename).stem

        # Priority 1: User uploaded custom subtitle / transcript file
        if uploaded_sub_filename:
            job.add_log(f"Loading user-uploaded subtitle: {uploaded_sub_filename}")
            from services.transcript_parser import TranscriptParser
            sub_path = config.SUBTITLE_DIR / uploaded_sub_filename
            if not sub_path.exists():
                sub_path = config.TRANSCRIPT_DIR / uploaded_sub_filename
            if not sub_path.exists():
                sub_path = Path(uploaded_sub_filename)

            if sub_path.exists():
                try:
                    transcript = TranscriptParser.parse(sub_path)
                    job.add_log(f"Custom subtitles: loaded {len(transcript)} segments from '{sub_path.name}'. (Whisper bypassed)")
                except Exception as sub_err:
                    job.add_log(f"Failed to parse uploaded subtitle '{uploaded_sub_filename}': {sub_err}")
            else:
                job.add_log(f"Uploaded subtitle file '{uploaded_sub_filename}' not found.")

        # Priority 1.5: Co-located subtitle (.srt / .vtt / .json) next to video if custom subtitles requested
        if not transcript and use_uploaded_subtitles:
            from services.transcript_parser import TranscriptParser
            for ext in (".srt", ".vtt", ".json"):
                cand = video.parent / f"{stem}{ext}"
                if cand.exists() and cand.stat().st_mtime >= video.stat().st_mtime:
                    try:
                        cand_segs = TranscriptParser.parse(cand)
                        if cand_segs:
                            transcript = cand_segs
                            job.add_log(f"Auto-detected co-located subtitle: loaded {len(transcript)} segments from '{cand.name}'. (Whisper bypassed)")
                            break
                    except Exception as auto_sub_err:
                        print(f"[PROCESS] Auto-sub note: {auto_sub_err}")

        # Priority 2: Whisper transcription if enabled and not already provided (Unified with Caption Studio)
        if not transcript and whisper_enabled:
            job.add_log(f"Transcribing video audio using Whisper ({whisper_model})...")
            try:
                from ai.whisper_engine import WhisperEngine
                from utils.hinglish_transliterator import convert_text_to_target_language

                lang_code = (language or "auto").lower().strip()
                is_hinglish = lang_code in ("hinglish", "hi-latn")
                whisper_lang = "hi" if (is_hinglish or lang_code in ("hindi", "hi")) else (
                    "en" if lang_code in ("english", "en") else (None if lang_code in ("auto", "") else lang_code)
                )

                whisper_cache_dir = Path.home() / ".cache" / "whisper"
                model_file = whisper_cache_dir / f"{whisper_model}.pt"
                if not model_file.exists():
                    raise FileNotFoundError(f"Model not installed. Download this model from Settings → AI Models before using it.")

                whisper = WhisperEngine(whisper_model)
                transcript_file = config.TRANSCRIPT_DIR / f"{stem}_{whisper_model}.json"
                raw_transcript = whisper.transcribe_cached(
                    video,
                    transcript_file,
                    language=whisper_lang,
                )

                # Process transcript through unified language converter (matching Caption Studio)
                target_for_conversion = "hi" if lang_code in ("hi", "hindi") else (
                    "en" if lang_code in ("en", "english") else "hinglish"
                )
                transcript = []
                for seg in (raw_transcript or []):
                    s_txt = str(seg.get("text", "") or "").strip()
                    if s_txt:
                        clean_txt = convert_text_to_target_language(s_txt, target_for_conversion)
                        transcript.append({
                            "start": float(seg.get("start", 0)),
                            "end": float(seg.get("end", 0)),
                            "text": clean_txt
                        })

                job.add_log(f"Whisper transcript: {len(transcript)} segments generated with model '{whisper_model}' (Unified Caption Studio engine).")
            except Exception as wh_err:
                job.add_log(f"Whisper speech-to-text notice: {wh_err}")
                print(f"[PROCESS] Whisper error: {wh_err}")
        elif not transcript:
            job.add_log("Speech transcription bypassed (no subtitles provided & Whisper disabled).")

        # Subtitle generation (with optional translation)
        subtitle = SubtitleBuilder()
        subtitle_transcript = []

        if transcript:
            if subtitle_translate and subtitle_translate != "auto" and subtitle_translate != language:
                subtitle_transcript = translate_transcript(transcript, subtitle_translate)
            else:
                subtitle_transcript = list(transcript)

            srt_file = config.SUBTITLE_DIR / f"{stem}.srt"
            vtt_file = config.SUBTITLE_DIR / f"{stem}.vtt"
            subtitle.save_all(subtitle_transcript, srt_file, vtt_file)
            job.add_log(f"SRT + VTT subtitle files created ({len(subtitle_transcript)} lines).")

            # Associate SRT/VTT with project
            from core.project_state import project_state
            project_state.add_caption_file(project_id, srt_file.name, "srt", f"/download/subtitle/{srt_file.name}")
            project_state.add_caption_file(project_id, vtt_file.name, "vtt", f"/download/subtitle/{vtt_file.name}")

            job.caption_files = [
                {"filename": srt_file.name, "media_type": "srt", "url": f"/download/subtitle/{srt_file.name}"},
                {"filename": vtt_file.name, "media_type": "vtt", "url": f"/download/subtitle/{vtt_file.name}"},
            ]
        else:
            job.add_log("No transcript available; subtitle generation bypassed.")

        from ai.transcript import TranscriptManager
        transcript_mgr = TranscriptManager(subtitle_transcript or transcript or [])

        # 4. Prepare base timeline segments (AI clipping handles actual cut decisions)
        job.set_step(4, "Preparing timeline segments")
        total_dur = float(info.get("duration", 60.0) or 60.0)
        d = clip_duration or config.CLIP_DURATION
        scenes = []
        s = 0.0
        while s < total_dur:
            e = min(s + d, total_dur)
            scenes.append({"start": float(s), "end": float(e), "duration": float(e - s)})
            s = e
        merged_scenes = scenes
        job.set_step(5, "Timeline segments ready")

        # ---- Clip count validation for COUNT mode ----
        if clipping_mode == config.CLIPPING_COUNT:
            available = len(merged_scenes)
            requested = clip_count or 0
            if requested > available:
                job.clip_count_conflict = {
                    "requested": requested,
                    "available": available,
                }
                job.add_log(
                    f"You requested {requested} clips, but only {available} "
                    f"good clips are available. Continuing with {available}."
                )
                clip_count = available

        # 6. Generate clips (with Framing & Content Naming)
        job.set_step(6, "Generating clips and framing")
        generator = ClipGenerator(video)
        for old in config.CLIPS_DIR.glob("*.mp4"):
            old.unlink(missing_ok=True)

        expected_segments = []

        # AI Clipping Mode: Offline (Default, Local Embedding Model) vs Online (Configured API Provider)
        clipping_engine = str(settings.get("clipping_engine") or "offline").lower().strip()
        raw_source_transcript = subtitle_transcript or transcript or []

        if raw_source_transcript:
            from services.transcript_parser import TranscriptParser
            parsed_transcript = TranscriptParser.parse(raw_source_transcript)
            if parsed_transcript:
                target_count = clip_count if clipping_mode == config.CLIPPING_COUNT else None
                min_dur = float(min_clip_dur or 45.0)
                max_dur = float(max_clip_dur or 120.0)
                clipper_result = None

                if clipping_engine == "online":
                    from services.gemini_clipper import GeminiClipper, LLM_PROVIDERS

                    provider = (settings.get("api_provider") or settings_manager.get("api.provider") or "gemini").lower().strip()
                    if provider not in LLM_PROVIDERS:
                        provider = "gemini"
                    keys_map = settings_manager.get("api.keys") or {}
                    entry = keys_map.get(provider) or {} if isinstance(keys_map, dict) else {}
                    api_key = (
                        settings.get("gemini_api_key")
                        or entry.get("key")
                        or (settings_manager.get("api.geminiApiKey") if provider == "gemini" else "")
                        or (os.environ.get("GEMINI_API_KEY", "") if provider == "gemini" else "")
                    ).strip()

                    if not api_key:
                        raise RuntimeError(
                            f"Online Clipping failed: No API key configured for '{LLM_PROVIDERS[provider]['name']}'. "
                            "Please configure and test your API key in Settings → API."
                        )

                    job.add_log(f"Selected Clipping Mode: Online ({LLM_PROVIDERS[provider]['name']})")
                    job.add_log("Sending transcript to online AI provider for clipping...")
                    g_clipper = GeminiClipper(
                        api_key=api_key,
                        provider=provider,
                        base_url=entry.get("base_url", ""),
                        model=entry.get("model", ""),
                    )
                    res = g_clipper.analyze_and_clip(
                        parsed_transcript,
                        min_duration=min_dur,
                        max_duration=max_dur,
                        target_clip_count=target_count,
                        language_hint=language,
                        output_format=ai_output_format,
                    )
                    if res.get("error"):
                        raise RuntimeError(f"Online Clipping failed ({LLM_PROVIDERS[provider]['name']}): {res['error']}")
                    if not res.get("clips"):
                        raise RuntimeError(
                            f"Online Clipping failed ({LLM_PROVIDERS[provider]['name']}): AI provider returned 0 valid clips."
                        )
                    clipper_result = res
                    job.add_log(f"Online AI identified {len(res['clips'])} clips using {res.get('model_used', provider)} (Format: {ai_output_format}).")
                    tok = res.get("token_usage") or {}
                    est_t = tok.get("estimated") or {}
                    act_t = tok.get("actual") or {}
                    if est_t:
                        job.add_log(
                            f"  • Estimated Tokens — Input: {est_t.get('estimated_input_tokens', 0)}, "
                            f"Output: {est_t.get('estimated_output_tokens', 0)}, Total: {est_t.get('estimated_total_tokens', 0)}"
                        )
                    if act_t:
                        job.add_log(
                            f"  • Actual API Tokens — Input: {act_t.get('actual_input_tokens', 0)}, "
                            f"Output: {act_t.get('actual_output_tokens', 0)}, Total: {act_t.get('actual_total_tokens', 0)}"
                        )
                    for idx, c in enumerate(res["clips"], start=1):
                        lbl = c.get("title") or f"Clip {idx}"
                        job.add_log(f"  • AI Clip {idx}: \"{lbl}\" ({c.get('start_time')}s → {c.get('end_time')}s, {c.get('duration_sec')}s)")
                else:
                    from services.embedding_clipper import EmbeddingClipper
                    selected_emb = (settings.get("embedding_model_id") or "").strip() or None
                    job.add_log(f"Selected Clipping Mode: Offline (Semantic Topic Segmentation, model={selected_emb or 'active-default'})")
                    emb_clipper = EmbeddingClipper(model_id=selected_emb)
                    clipper_result = emb_clipper.clip(
                        parsed_transcript,
                        model_id=selected_emb,
                        min_duration=min_dur,
                        max_duration=max_dur,
                        target_clips=target_count,
                    )
                    if clipper_result.get("error"):
                        raise RuntimeError(f"Offline Semantic Clipping failed: {clipper_result['error']}")
                    job.add_log(
                        f"Offline Embedding Clipper loaded '{clipper_result.get('actual_model_loaded')}' "
                        f"from {clipper_result.get('model_path', 'local cache')} "
                        f"and produced {len(clipper_result.get('clips', []))} semantic clips."
                    )

                if clipper_result and clipper_result.get("clips"):
                    expected_segments = [
                        {
                            "start": float(c["start_time"]),
                            "end": float(c["end_time"]),
                            "title": str(c.get("title") or f"Clip {idx}"),
                            "hook_title": str(c.get("title") or f"Clip {idx}"),
                            "description": str(c.get("description") or ""),
                            "duration_sec": float(c.get("duration_sec", c["end_time"] - c["start_time"])),
                        }
                        for idx, c in enumerate(clipper_result["clips"], start=1)
                    ]
                    merged_scenes = [
                        {
                            "start": s["start"],
                            "end": s["end"],
                            "title": s["title"] if (naming_mode == "online" or clipping_engine == "offline") else None,
                        }
                        for s in expected_segments
                    ]
                    job.token_usage = clipper_result.get("token_usage")
        elif clipping_engine == "online":
            raise RuntimeError("Online Clipping failed: No speech transcript available to send to the AI provider.")

        if not expected_segments:
            if clipping_mode == config.CLIPPING_DURATION:
                total_dur_int = int(total_dur)
                start = 0
                idx = 1
                while start < total_dur_int:
                    end = min(start + (clip_duration or config.CLIP_DURATION), total_dur_int)
                    expected_segments.append({
                        "start": start,
                        "end": end,
                    })
                    start = end
                    idx += 1
            elif clipping_mode == config.CLIPPING_COUNT:
                n = len(merged_scenes) if merged_scenes else len(scenes)
                count = clip_count or 1
                step = max(n / count, 1)
                for i in range(count):
                    idx = min(int(i * step), n - 1)
                    scene = (merged_scenes or scenes)[idx]
                    expected_segments.append({
                        "start": scene["start"],
                        "end": scene["end"],
                    })
            else:
                for idx, scene in enumerate(merged_scenes or scenes, start=1):
                    expected_segments.append({
                        "start": scene["start"],
                        "end": scene["end"],
                    })

        # Smart reframing / Face tracking analysis if enabled
        reframe_x = None
        if smart_reframe_enabled and aspect_key in ("9:16", "1:1", "4:5"):
            try:
                from ai.smart_reframe import SmartReframer
                reframer = SmartReframer()
                reframe_res = reframer.compute_reframe(video, mode=reframe_mode, target_aspect=aspect_key)
                if reframe_res.get("recommendedX") is not None:
                    reframe_x = reframe_res.get("recommendedX")
                if reframe_res.get("keyframes"):
                    job.add_log(f"Smart Face Tracking: {len(reframe_res['keyframes'])} subject center keyframes detected.")
            except Exception as re_err:
                print(f"[PROCESS] Reframe note: {re_err}")

        clips = generator.generate_clips(
            merged_scenes,
            mode=clipping_mode,
            clip_duration=clip_duration,
            clip_count=clip_count,
            aspect_key=aspect_key,
            naming=naming,
            transcript=subtitle_transcript or transcript,
            fps=config.FPS,
            quality=quality,
            reframe_x=reframe_x,
            prefix=naming_prefix,
            format_str=naming_format,
            audio_normalization=audio_normalization_enabled,
        )
        clip_files = [Path(c).name for c in clips]
        job.add_log(f"Clips generated: {len(clips)} (Framed to {aspect_key})")
        job.add_log(f"Audio Normalization (EBU R128): {'Enabled' if audio_normalization_enabled else 'Disabled'}")

        # Map clip files to segments
        clip_segment_map = {}
        for i, cf in enumerate(clip_files):
            if i < len(expected_segments):
                clip_segment_map[cf] = expected_segments[i]
            else:
                clip_segment_map[cf] = {"start": 0.0, "end": 60.0}

        # Register clips in project state
        for clip_path in clips:
            project_state.add_clip(project_id, Path(clip_path).name, f"/download/clip/{Path(clip_path).name}")

        # 7. AI Multi-Modal Analysis & Keyword Extraction
        job.set_step(7, "Analyzing audio energy, motion, emotions & keywords")
        keyword_extractor = None
        if keyword_extraction_enabled:
            try:
                from ai.keyword_extractor import KeywordExtractor
                keyword_extractor = KeywordExtractor()
            except Exception as kw_err:
                logger.warning("Keyword extractor initialization error: %s", kw_err)

        energy_curve = []
        if audio_energy_enabled:
            try:
                from ai.audio_energy import AudioEnergyDetector
                ae_res = AudioEnergyDetector().analyze(video)
                energy_curve = ae_res.get("energy_curve") or []
            except Exception as ae_err:
                logger.warning("AudioEnergyDetector error: %s", ae_err)

        motion_curve = []
        if motion_detection_enabled:
            try:
                from ai.motion_detector import MotionDetector
                md_res = MotionDetector().analyze(video)
                motion_curve = md_res.get("motion_curve") or []
            except Exception as md_err:
                logger.warning("MotionDetector error: %s", md_err)

        candidate_items = []
        for name in clip_files:
            seg = clip_segment_map.get(name) or {"start": 0.0, "end": 60.0}
            clip_start = float(seg.get("start", 0.0))
            clip_end = float(seg.get("end", clip_start + 60.0))
            clip_dur = round(clip_end - clip_start, 2)

            sliced_segs = transcript_mgr.slice(clip_start, clip_end, relative_timestamps=True)
            clip_text = " ".join(s.get("text", "") for s in sliced_segs).strip()

            hashtags = []
            if keyword_extractor and clip_text:
                try:
                    kw_list = keyword_extractor.extract_keywords(clip_text, top_n=5)
                    hashtags = [f"#{kw['word'].capitalize()}" for kw in kw_list[:4]]
                    if hashtags:
                        hashtags.extend(["#Shorts", "#Viral"])
                except Exception as kw_run_err:
                    logger.warning("Keyword extraction failed for clip: %s", kw_run_err)

            clip_energy = 50.0
            if audio_energy_enabled and energy_curve:
                win_vals = [e["energy"] for e in energy_curve if e["end"] >= clip_start and e["start"] <= clip_end]
                if win_vals:
                    clip_energy = round(sum(win_vals) / len(win_vals), 1)

            clip_motion = 50.0
            if motion_detection_enabled and motion_curve:
                m_vals = [m["motion"] for m in motion_curve if clip_start <= m["time"] <= clip_end]
                if m_vals:
                    clip_motion = round(sum(m_vals) / len(m_vals), 1)

            c_item = {
                "name": name,
                "url": f"/download/clip/{name}",
                "start": clip_start,
                "end": clip_end,
                "duration": clip_dur,
                "text": clip_text,
                "title": seg.get("title") or seg.get("hook_title") or name,
                "hook_title": seg.get("hook_title") or seg.get("title") or name,
                "hashtags": hashtags,
                "audio_energy": clip_energy,
                "motion_score": clip_motion,
                "face_score": 80.0 if smart_reframe_enabled else 70.0,
            }

            if emotion_detection_enabled and clip_text:
                try:
                    from ai.emotion_detector import EmotionDetector
                    emo_det = EmotionDetector()
                    emo_info = emo_det.detect_in_text(clip_text, audio_energy=clip_energy)
                    if emo_info and emo_info.get("emotion") != "neutral":
                        c_item["emotion"] = emo_info.get("emotion")
                        c_item["emotion_category"] = emo_info.get("category")
                        c_item["emotion_label"] = emo_info.get("label") or emo_info.get("emotion")
                        c_item["emotion_emoji"] = emo_info.get("emoji")
                        c_item["emotion_intensity"] = emo_info.get("intensity")
                except Exception as emo_err:
                    logger.warning("Emotion detection note: %s", emo_err)

            candidate_items.append(c_item)

        job.clips_meta = candidate_items
        job.add_log(f"Clip selection complete: {len(candidate_items)} clips ready.")

        # 8. Apply animated captions & render final clips
        job.set_step(8, "Rendering final clips with kinetic captions")
        captioned_clips = []
        if (caption_enabled or subtitle_enabled) and subtitle_transcript:
            job.add_log("Rendering kinetic captions into each clip...")
            caption_renderer = AnimatedCaptionRenderer()
            caption_dir = config.CLIPS_DIR / "captions"
            caption_dir.mkdir(parents=True, exist_ok=True)
            for stale in caption_dir.glob("*.mp4"):
                stale.unlink(missing_ok=True)

            effective_opts = dict(caption_opts)
            if not caption_enabled and subtitle_enabled:
                effective_opts["animation"] = "none"

            # Resolve Level 1 (Project Default) and Level 2 (Clip Overrides)
            project_default_tpl = caption_template
            clip_overrides = {}
            if job.project_id:
                try:
                    from models.project import Project
                    from extensions import db
                    proj_obj = db.session.get(Project, int(job.project_id))
                    if proj_obj and proj_obj.editor_state:
                        p_state = json.loads(proj_obj.editor_state)
                        if not project_default_tpl and p_state.get("default_template"):
                            project_default_tpl = p_state["default_template"].get("id")
                        clip_overrides = p_state.get("clip_templates", {})
                except Exception as e:
                    logger.debug(f"Could not load project template overrides: {e}")

            export_container = (
                (job.settings.get("format") or job.settings.get("container") or settings_manager.get("general.defaultExportFormat", "mp4"))
            ).lower().lstrip(".")
            if export_container not in ("mp4", "mkv", "mov"):
                export_container = "mp4"

            for clip_path in clips:
                clip_name = Path(clip_path).name
                clip_stem = Path(clip_path).stem
                temp_output = clip_path.with_name(f"{clip_stem}_rendered.{export_container}")
                seg = clip_segment_map.get(clip_name) or {"start": 0.0, "end": 60.0}
                c_start = float(seg.get("start", 0.0))
                c_end = float(seg.get("end", c_start + 60.0))

                # Slice transcript specifically for this clip with relative timestamps starting at 0.0s!
                clip_sub_segments = transcript_mgr.slice(c_start, c_end, relative_timestamps=True)

                cur_opts = dict(effective_opts)
                if hook_title_enabled:
                    hook_t = seg.get("hook_title") or seg.get("title")
                    if hook_t:
                        cur_opts["hook_title"] = hook_t
                if seg.get("point_labels"):
                    cur_opts["point_labels"] = seg.get("point_labels")

                # Resolve clip-specific template override (Level 2) or fallback to project default (Level 1)
                active_clip_tpl = (
                    clip_overrides.get(clip_name, {}).get("template_id")
                    or clip_overrides.get(clip_stem, {}).get("template_id")
                    or project_default_tpl
                )

                try:
                    rendered = caption_renderer.render(
                        input_video=clip_path,
                        transcript=clip_sub_segments,
                        output_video=temp_output,
                        opts=cur_opts,
                        template=active_clip_tpl,
                    )
                    if rendered and rendered.exists():
                        rendered.replace(clip_path)
                        captioned_clips.append(clip_path)
                except Exception as e:
                    job.add_log(f"Caption render failed for {clip_stem}: {e}")

            if not captioned_clips:
                captioned_clips = list(clips)

            # Apply Watermark Logo & Outro Subscribe CTA to generated clips if configured
            watermark_settings = settings.get("watermark")
            outro_settings = settings.get("outro_cta")
            if (watermark_settings and watermark_settings.get("enabled")) or \
               (outro_settings and outro_settings.get("enabled")):
                try:
                    from ai.viral_enhancer import viral_enhancer
                    job.add_log("Applying branding & outro CTA card to generated clips...")
                    for c_path in captioned_clips:
                        enhanced_c = c_path.with_name(f"{c_path.stem}_enh.{export_container}")
                        e_res = viral_enhancer.composite_enhancements(
                            input_video=c_path,
                            output_video=enhanced_c,
                            watermark=watermark_settings,
                            outro_cta=outro_settings
                        )
                        if e_res and enhanced_c.exists():
                            enhanced_c.replace(c_path)
                except Exception as e_clip_err:
                    logger.warning("Clip enhancements notice: %s", e_clip_err)

            job.add_log(f"Captions/subtitles rendered for {len(captioned_clips)} clips.")
        else:
            captioned_clips = list(clips)

        final_clip_files = [Path(c).name for c in captioned_clips]

        # Per-clip SRT/VTT: create clip-specific subtitle files with adjusted timestamps
        clip_subtitle_map = {}
        if subtitle_transcript:
            for clip_path in captioned_clips:
                clip_name = Path(clip_path).name
                clip_stem = Path(clip_path).stem
                clip_srt = config.SUBTITLE_DIR / f"{clip_stem}.srt"
                clip_vtt = config.SUBTITLE_DIR / f"{clip_stem}.vtt"
                seg = clip_segment_map.get(clip_name)
                try:
                    _write_clip_subtitles(
                        subtitle_transcript, clip_srt, clip_vtt,
                        seg["start"] if seg else 0,
                        seg["end"] if seg else None,
                    )
                    clip_subtitle_map[clip_stem] = {
                        "srt": f"/download/subtitle/{clip_srt.name}",
                        "vtt": f"/download/subtitle/{clip_vtt.name}",
                    }
                except Exception:
                    pass

        job.result = {
            "filename": job.filename,
            "project_id": project_id,
            "metadata": info,
            "scenes": len(scenes),
            "merged_clips": len(merged_scenes),
            "clips": final_clip_files,
            "clips_meta": job.clips_meta,
            "transcript": transcript,
            "subtitle_transcript": subtitle_transcript,
            "srt": f"/download/subtitle/{stem}.srt" if transcript else None,
            "vtt": f"/download/subtitle/{stem}.vtt" if transcript else None,
            "transcript_file": f"/download/transcript/{stem}.json" if transcript else None,
            "final_video": None,
            "caption_video": None,
            "caption_clips": [],
            "thumbnail": f"/download/thumbnail/{stem}_thumb.jpg",
            "quality": quality,
            "caption_enabled": caption_enabled,
            "whisper_enabled": whisper_enabled,
            "whisper_model": whisper_model,
            "uploaded_subtitle_file": uploaded_sub_filename,
            "ai_output_format": ai_output_format,
            "token_usage": getattr(job, "token_usage", None),
            "clip_count_conflict": getattr(job, "clip_count_conflict", None),
            "source_video": job.filename,
            "caption_style": _style_to_dict(job.caption_style) if job.caption_style else None,
            "clip_subtitle_map": clip_subtitle_map,
        }

        job.status = "done"
        job.finished = True
        job.add_log("Pipeline completed successfully.")

        # Persist generated clips to database Project and record recent project
        try:
            from models.project import Project
            from extensions import db
            from core.project_manager import project_manager

            db_proj = None
            if project_id and str(project_id).isdigit():
                db_proj = db.session.get(Project, int(project_id))
            if not db_proj and job.filename:
                db_proj = Project.query.filter_by(source_path=job.filename).first()

            clips_data = [
                {
                    "filename": c,
                    "url": f"/download/clip/{c}",
                    "label": c,
                    "media_type": "clip"
                }
                for c in final_clip_files
            ]

            thumb_url = f"/download/thumbnail/{stem}_thumb.jpg"
            if not db_proj:
                db_proj = Project(
                    name=Path(job.filename).stem,
                    source_path=job.filename,
                    thumbnail_path=thumb_url,
                    duration=float(info.get("duration", 0.0) or 0.0),
                    status="done"
                )
                db.session.add(db_proj)
                db.session.flush()

            existing_editor_state = {}
            if db_proj.editor_state:
                try:
                    existing_editor_state = json.loads(db_proj.editor_state)
                except Exception:
                    existing_editor_state = {}
            existing_editor_state["origin"] = "clip_studio"
            existing_editor_state["clips"] = clips_data
            existing_editor_state["aspect"] = aspect_key
            db_proj.editor_state = json.dumps(existing_editor_state)
            db_proj.status = "done"
            db_proj.thumbnail_path = thumb_url
            db.session.commit()

            # Record in recent projects
            project_manager.record_recent_project(
                project_id=db_proj.id,
                name=db_proj.name,
                source_path=db_proj.source_path or "",
                thumbnail_path=db_proj.thumbnail_path or ""
            )

            job.project_id = db_proj.id
            if job.result:
                job.result["project_id"] = db_proj.id
        except Exception as pe:
            print(f"[PROCESS] Error persisting project clips to DB: {pe}")

    except Exception as e:
        job.status = "error"
        job.finished = True
        job.error = str(e)
        job.add_log(f"ERROR: {e}")
    finally:
        if ctx:
            try:
                ctx.pop()
            except Exception:
                pass


@process_bp.route("/ffmpeg", methods=["GET"])
def ffmpeg_status():
    """Return whether FFmpeg is available."""
    status, version = check_ffmpeg()
    return jsonify({"success": True, "installed": status, "version": version})


@process_bp.route("/start", methods=["POST"])
def start():
    """Start a new pipeline job for a given video filename."""
    global JOB_COUNTER

    data = request.get_json(silent=True) or {}
    filename = data.get("filename", "")
    settings = data.get("settings", {})

    if not filename:
        return jsonify({"success": False, "error": "No filename provided"}), 400

    whisper_model = settings.get("whisper_model", getattr(config, "WHISPER_MODEL", "base"))
    whisper_cache_dir = Path.home() / ".cache" / "whisper"
    model_file = whisper_cache_dir / f"{whisper_model}.pt"
    if not model_file.exists():
        return jsonify({
            "success": False,
            "error": "Model not installed. Download this model from Settings → AI Models before using it.",
            "model": whisper_model,
            "settings_url": "/settings?tab=models"
        }), 400

    video = config.INPUT_DIR / filename
    if not video.exists():
        return jsonify({"success": False, "error": f"Video not found: {filename}"}), 404

    with JOB_LOCK:
        JOB_COUNTER += 1
        job_id = f"job_{JOB_COUNTER}"
        job = PipelineJob(job_id, filename, settings)
        JOBS[job_id] = job

    # Run in background thread
    app_obj = current_app._get_current_object()
    thread = threading.Thread(
        target=run_pipeline_job,
        args=(job, app_obj),
        daemon=True
    )
    thread.start()

    return jsonify({"success": True, "job_id": job_id})


@process_bp.route("/status/<job_id>", methods=["GET"])
def status(job_id):
    """Return the current status of a pipeline job."""
    job = JOBS.get(job_id)
    if not job:
        return jsonify({"success": False, "error": "Job not found"}), 404
    data = job.to_dict()
    data["success"] = True
    return jsonify(data)


# ======================================================
# Clip Review endpoints
# ======================================================

@process_bp.route("/clips/<job_id>", methods=["GET"])
def clips_list(job_id):
    """Return metadata for all generated clips of a job."""
    job = JOBS.get(job_id)
    if not job:
        return jsonify({"success": False, "error": "Job not found"}), 404
    return jsonify({"success": True, "clips": job.clips_meta})


@process_bp.route("/clip/delete", methods=["POST"])
def clip_delete():
    """Delete a generated clip file."""
    data = request.get_json(silent=True) or {}
    filename = Path(data.get("filename", "")).name
    if not filename:
        return jsonify({"success": False, "error": "No filename"}), 400

    clip_path = config.CLIPS_DIR / filename
    if not clip_path.exists():
        return jsonify({"success": False, "error": "Clip not found"}), 404

    try:
        clip_path.unlink()
        return jsonify({"success": True, "deleted": filename})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@process_bp.route("/clip/rename", methods=["POST"])
def clip_rename():
    """Rename a generated clip file."""
    data = request.get_json(silent=True) or {}
    old_name = Path(data.get("old_name", "")).name
    new_name = Path(data.get("new_name", "")).name

    if not old_name or not new_name:
        return jsonify({"success": False, "error": "old_name and new_name required"}), 400

    old_path = config.CLIPS_DIR / old_name
    new_path = config.CLIPS_DIR / new_name

    if not old_path.exists():
        return jsonify({"success": False, "error": "Clip not found"}), 404
    if new_path.exists():
        return jsonify({"success": False, "error": "Target name already exists"}), 400

    try:
        old_path.rename(new_path)
        return jsonify({"success": True, "old": old_name, "new": new_name})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


@process_bp.route("/metadata/<filename>", methods=["GET"])
def get_metadata(filename):
    """Get metadata for a file in the input directory."""
    filename = Path(filename).name
    video_path = config.INPUT_DIR / filename

    if not video_path.exists():
        return jsonify({"success": False, "error": "File not found"}), 404

    try:
        loader = VideoLoader(video_path)
        info = loader.metadata()
        loader.close()
        return jsonify({"success": True, "metadata": info})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


# ======================================================
# Global active jobs
# ======================================================

@process_bp.route("/active-jobs", methods=["GET"])
def active_jobs():
    """Return summary of all active pipeline jobs."""
    with JOB_LOCK:
        jobs = []
        for job in JOBS.values():
            if not job.finished:
                jobs.append({
                    "job_id": job.job_id,
                    "filename": job.filename,
                    "status": job.status,
                    "step": job.step,
                    "steps_completed": job.steps_completed,
                    "total_steps": job.total_steps,
                })
    return jsonify({"success": True, "jobs": jobs, "count": len(jobs)})


@process_bp.route("/clip/send-to-input", methods=["POST"])
def clip_send_to_input():
    """Copy a generated clip to the input directory so it can be used elsewhere."""
    data = request.get_json(silent=True) or {}
    filename = Path(data.get("filename", "")).name
    if not filename:
        return jsonify({"success": False, "error": "No filename"}), 400

    clip_path = config.CLIPS_DIR / filename
    if not clip_path.exists():
        return jsonify({"success": False, "error": "Clip not found"}), 404

    try:
        import shutil
        dest = config.INPUT_DIR / filename
        shutil.copy2(str(clip_path), str(dest))
        return jsonify({"success": True, "filename": filename, "path": f"/download/input/{filename}"})
    except Exception as e:
        return jsonify({"success": False, "error": str(e)}), 500


def _style_to_dict(style):
    if not style:
        return None
    return {
        "id": style.id,
        "name": style.name,
        "font_family": style.font_family,
        "font_size": style.font_size,
        "font_weight": style.font_weight,
        "text_color": style.text_color,
        "active_word_color": style.active_word_color,
        "background_color": style.background_color,
        "background_opacity": style.background_opacity,
        "outline_color": style.outline_color,
        "outline_width": style.outline_width,
        "shadow_color": style.shadow_color,
        "shadow_blur": style.shadow_blur,
        "shadow_offset_y": style.shadow_offset_y,
        "position": style.position,
        "animation": style.animation,
        "letter_spacing": style.letter_spacing,
        "line_height": style.line_height,
        "max_lines": style.max_lines,
    }


def _write_clip_subtitles(transcript, srt_path, vtt_path, clip_start, clip_end):
    """Write SRT and VTT files for a clip, adjusting timestamps relative to clip_start."""
    builder = SubtitleBuilder()
    segments = []
    for seg in transcript:
        seg_start = float(seg.get("start", 0))
        seg_end = float(seg.get("end", 0))
        if clip_end is not None:
            if seg_end <= clip_start or seg_start >= clip_end:
                continue
            adj_start = max(0, seg_start - clip_start)
            adj_end = min(clip_end - clip_start, seg_end - clip_start)
        else:
            adj_start = max(0, seg_start - clip_start)
            adj_end = seg_end - clip_start
        if adj_end <= adj_start:
            continue
        segments.append({
            "start": adj_start,
            "end": adj_end,
            "text": seg.get("text", ""),
        })

    srt_path = Path(srt_path)
    vtt_path = Path(vtt_path)
    srt_path.parent.mkdir(parents=True, exist_ok=True)
    vtt_path.parent.mkdir(parents=True, exist_ok=True)
    if segments:
        builder.save_all(segments, srt_path, vtt_path)
