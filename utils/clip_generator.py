from pathlib import Path
import subprocess
import re

import config
from utils.video_utils import VideoLoader


class ClipGenerator:

    def __init__(self, video_path):
        self.video_path = Path(video_path)

    # ======================================================
    # Build FFmpeg filter for aspect-ratio smart crop
    # ======================================================

    def _build_crop_filter(self, target_width, target_height, reframe_x=None):
        """
        Build an ffmpeg scale + crop filter that does intelligent
        crop/reframe (center or subject-aware) instead of stretching.

        Returns None if no aspect change needed (original).
        """
        if target_width is None or target_height is None:
            return None

        # Ensure even pixel dimensions for libx264 encoding
        target_width = (int(target_width) // 2) * 2
        target_height = (int(target_height) // 2) * 2

        scale_part = f"scale={target_width}:{target_height}:force_original_aspect_ratio=increase"

        # Explicit center crop as reliable default
        crop_part = f"crop={target_width}:{target_height}:(in_w-{target_width})/2:(in_h-{target_height})/2"

        if reframe_x is not None:
            try:
                rx = float(reframe_x)
                if 0.05 <= rx <= 0.95:
                    # Subject center as ratio (e.g. 0.5 = center, 0.3 = left, 0.7 = right)
                    crop_part = f"crop={target_width}:{target_height}:max(0\\,min(in_w-{target_width}\\,in_w*{rx}-{target_width}/2)):(in_h-{target_height})/2"
                elif abs(rx) > 0.5:
                    # Pixel/canvas offset from center
                    crop_part = f"crop={target_width}:{target_height}:max(0\\,min(in_w-{target_width}\\,(in_w-{target_width})/2+({rx}))):(in_h-{target_height})/2"
            except (ValueError, TypeError):
                pass

        return f"{scale_part},{crop_part}"

    # ======================================================
    # Build FFmpeg scale filter for quality presets
    # ======================================================

    def _build_quality_filter(self, quality_key, target_w, target_h):
        """
        Build a scale filter enforcing a max resolution for the selected
        quality preset, preserving the target aspect ratio.

        Returns None if original quality or already within bounds.
        """
        preset = config.QUALITY_PRESETS.get(
            quality_key,
            config.QUALITY_PRESETS[config.DEFAULT_QUALITY]
        )
        max_w, max_h = preset[1], preset[2]
        if max_w is None or max_h is None:
            return None

        # If aspect crop already determines exact dimensions:
        if target_w and target_h:
            # For vertical/portrait formats (target_h > target_w):
            # The preset dimensions (e.g. 1920x1080 for 1080p, 1280x720 for 720p)
            # must align with vertical bounds: max vertical width = min(max_w, max_h),
            # max vertical height = max(max_w, max_h).
            if target_h > target_w:
                preset_limit_w = min(max_w, max_h)
                preset_limit_h = max(max_w, max_h)
            elif target_w > target_h:
                preset_limit_w = max(max_w, max_h)
                preset_limit_h = min(max_w, max_h)
            else:  # 1:1 square
                square_limit = min(max_w, max_h)
                preset_limit_w = square_limit
                preset_limit_h = square_limit

            # Calculate if scaling down is required
            scale_factor = min(1.0, preset_limit_w / float(target_w), preset_limit_h / float(target_h))
            if scale_factor >= 1.0:
                # Target dimensions already fit within quality preset bounds!
                return None

            out_w = (int(target_w * scale_factor) // 2) * 2
            out_h = (int(target_h * scale_factor) // 2) * 2
            return f"scale={out_w}:{out_h}"

        # Otherwise scale down to fit within (max_w, max_h), preserving ratio.
        return (
            f"scale={max_w}:{max_h}:force_original_aspect_ratio=decrease"
        )

    # ======================================================
    # Create Single Clip
    # ======================================================

    def create_clip(
        self,
        start_time,
        duration,
        output_file,
        aspect_key="original",
        fps=None,
        quality=config.DEFAULT_QUALITY,
        reframe_x=None,
        normalize_audio=False,
    ):
        """
        Create one MP4 clip using FFmpeg.

        start_time      : float start (seconds)
        duration        : float duration (seconds)
        output_file     : Path output file
        aspect_key      : config.ASPECT_OPTIONS key (e.g. 'original', '9:16')
        quality         : config.QUALITY_PRESETS key (e.g. 'original', '1080p')
        reframe_x       : optional horizontal subject offset or center ratio
        normalize_audio : whether to apply EBU R128 audio loudnorm filter
        """

        output_file = Path(output_file)
        output_file.parent.mkdir(parents=True, exist_ok=True)

        # Resolve aspect ratio
        aspect = config.ASPECT_OPTIONS.get(
            aspect_key,
            config.ASPECT_OPTIONS["original"]
        )
        target_w, target_h = aspect[1], aspect[2]

        command = [
            config.FFMPEG_PATH,
            "-y",
            # Fast input seeking (before -i) for much faster start
            "-ss", str(start_time),
            "-i", str(self.video_path),
            "-t", str(duration),
        ]

        # Build combined video filter: aspect crop + quality scaling
        filters = []
        crop_filter = self._build_crop_filter(target_w, target_h, reframe_x=reframe_x)
        if crop_filter:
            filters.append(crop_filter)

        quality_filter = self._build_quality_filter(quality, target_w, target_h)
        if quality_filter:
            filters.append(quality_filter)

        if filters:
            command += ["-vf", ",".join(filters)]

        # Optional audio normalization (EBU R128 standard)
        if normalize_audio:
            command += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]

        # Optional FPS (only when explicitly requested to avoid re-encode)
        if fps:
            command += ["-r", str(fps)]

        command += [
            "-c:v", config.VIDEO_CODEC,
            # Fast encoding preset + quality CRF
            "-preset", "veryfast",
            "-crf", "23",
            "-c:a", config.AUDIO_CODEC,
            str(output_file)
        ]

        try:
            subprocess.run(
                command,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=True
            )
            return output_file
        except subprocess.CalledProcessError as e:
            print(f"❌ Failed : {output_file.name}")
            print(e)
            return None

    # ======================================================
    # Content-based clip naming
    # ======================================================

    def _slugify(self, text, max_len=40):
        """Convert arbitrary text to a safe filename slug."""
        text = (text or "").strip().lower()
        text = re.sub(r"[^\w\s-]", "", text)
        text = re.sub(r"[\s_]+", "_", text).strip("_")
        if not text:
            return None
        return text[:max_len]

    def _build_clip_name(
        self,
        index,
        naming,
        transcript=None,
        start_time=0,
        duration=0,
        existing_names=None,
        prefix=None,
        format_str=None,
        title=None,
    ):
        """
        Build a clip filename based on naming mode.

        naming         : config.NAME_SEQUENTIAL or config.NAME_CONTENT
        transcript     : optional list of {start,end,text} used for content names
        existing_names : optional set of already-used filenames to avoid duplicates
        prefix         : optional custom user prefix (e.g. 'Clip_', 'Short_')
        format_str     : optional index numbering format ('001', '01', '1')
        title          : optional AI-generated hook title for content slug
        """
        existing_names = existing_names or set()
        base_name = None
        target_naming = naming if naming is not None else getattr(config, "DEFAULT_NAMING", config.NAME_CONTENT)

        if target_naming == config.NAME_CONTENT:
            if title and str(title).strip():
                title_str = str(title).strip()
                try:
                    from utils.hinglish_transliterator import devanagari_to_hinglish, is_urdu_or_arabic
                    if any(0x0900 <= ord(c) <= 0x097F for c in title_str) or is_urdu_or_arabic(title_str):
                        title_str = devanagari_to_hinglish(title_str)
                except Exception:
                    pass
                clean_title = re.sub(r"[^\w\s-]", "", title_str).strip()
                clean_title = re.sub(r"[-\s]+", "_", clean_title).strip("_")
                if clean_title:
                    base_name = clean_title[:48]
            if not base_name:
                base_name = self._get_content_name(transcript, start_time, duration, index, prefix=None, format_str=None)
        elif target_naming == config.NAME_SEQUENTIAL:
            fmt = format_str or "001"
            if fmt == "1":
                idx_str = f"{index}"
            elif fmt == "01":
                idx_str = f"{index:02d}"
            else:
                idx_str = f"{index:03d}"
            pfx = prefix if (prefix and prefix.strip()) else "Clip_"
            pfx = re.sub(r"[^A-Za-z0-9_]", "_", pfx).strip("_")
            if pfx:
                base_name = f"{pfx}_{idx_str}"
            else:
                base_name = f"Clip_{idx_str}"

        if not base_name:
            base_name = f"Clip_{index:03d}"

        # Ensure filesystem-safe filename
        safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", base_name).strip("._")
        if not safe_name:
            safe_name = f"Clip_{index:03d}"

        # Handle duplicate names
        final_name = f"{safe_name}.mp4"
        counter = 1
        while final_name in existing_names:
            final_name = f"{safe_name}_{counter:02d}.mp4"
            counter += 1

        existing_names.add(final_name)
        return final_name

    def _get_content_name(self, transcript, start_time, duration, index, prefix=None, format_str=None):
        """Extract a meaningful, high-clarity content-based name from spoken transcript and topic."""
        # 1. Format the index suffix
        if format_str == "1":
            idx_str = f"{index}"
        elif format_str == "001":
            idx_str = f"{index:03d}"
        else:
            # Default to 02d (e.g. 01, 02) or 03d if 100+
            idx_str = f"{index:03d}" if index >= 100 else f"{index:02d}"

        # 2. Extract transcript segments
        clip_end = start_time + max(float(duration or 0), 1.0)
        collected_texts = []

        raw_segments = transcript
        if isinstance(transcript, dict):
            raw_segments = transcript.get("segments") or transcript.get("captions") or []
        elif hasattr(transcript, "segments"):
            raw_segments = transcript.segments

        def _safe_float(val, default=0.0):
            try:
                if isinstance(val, (int, float)):
                    return float(val)
                s = str(val).strip().replace(",", ".")
                if ":" in s:
                    parts = s.split(":")
                    if len(parts) == 3:
                        return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
                    elif len(parts) == 2:
                        return float(parts[0]) * 60 + float(parts[1])
                return float(s)
            except Exception:
                return default

        if raw_segments and isinstance(raw_segments, list):
            # Pass 1: exact clip window overlap
            for seg in raw_segments:
                if isinstance(seg, dict):
                    s_start = _safe_float(seg.get("start") or seg.get("startTime"), 0)
                    s_end = _safe_float(seg.get("end") or seg.get("endTime"), s_start + 1.0)
                    t = str(seg.get("text") or seg.get("content") or "").strip()
                elif hasattr(seg, "start") and hasattr(seg, "text"):
                    s_start = _safe_float(getattr(seg, "start", 0), 0)
                    s_end = _safe_float(getattr(seg, "end", s_start + 1.0), s_start + 1.0)
                    t = str(getattr(seg, "text", "")).strip()
                else:
                    continue

                if not (s_end < start_time or s_start > clip_end):
                    if t:
                        collected_texts.append(t)

            # Pass 2: if no speech within exact window, expand window by +/- 5 seconds
            if not collected_texts:
                for seg in raw_segments:
                    if isinstance(seg, dict):
                        s_start = _safe_float(seg.get("start") or seg.get("startTime"), 0)
                        s_end = _safe_float(seg.get("end") or seg.get("endTime"), s_start + 1.0)
                        t = str(seg.get("text") or seg.get("content") or "").strip()
                    elif hasattr(seg, "start") and hasattr(seg, "text"):
                        s_start = _safe_float(getattr(seg, "start", 0), 0)
                        s_end = _safe_float(getattr(seg, "end", s_start + 1.0), s_start + 1.0)
                        t = str(getattr(seg, "text", "")).strip()
                    else:
                        continue

                    if not (s_end < (start_time - 5.0) or s_start > (clip_end + 5.0)):
                        if t:
                            collected_texts.append(t)

        full_clip_text = " ".join(collected_texts).strip()

        # 3. If full_clip_text contains Devanagari Hindi or Urdu script, transliterate to Roman/Latin!
        if full_clip_text:
            try:
                from utils.hinglish_transliterator import devanagari_to_hinglish, is_urdu_or_arabic
                has_devanagari = any(0x0900 <= ord(c) <= 0x097F for c in full_clip_text)
                if has_devanagari or is_urdu_or_arabic(full_clip_text):
                    full_clip_text = devanagari_to_hinglish(full_clip_text)
            except Exception:
                pass

        # 4. Comprehensive multi-language stop words (English + Hindi/Hinglish + conversational fillers)
        stop_words = {
            # English articles, prepositions, pronouns, auxiliaries
            "a", "about", "above", "after", "again", "against", "all", "also", "am",
            "an", "and", "any", "are", "aren't", "as", "at", "be", "because", "been",
            "before", "being", "below", "between", "both", "but", "by", "can", "can't",
            "cannot", "could", "couldn't", "did", "didn't", "do", "does", "doesn't",
            "doing", "don't", "down", "during", "each", "few", "for", "from", "further",
            "had", "hadn't", "has", "hasn't", "have", "haven't", "having", "he",
            "he'd", "he'll", "he's", "her", "here", "here's", "hers", "herself",
            "him", "himself", "his", "how", "how's", "i", "i'd", "i'll", "i'm",
            "i've", "if", "in", "into", "is", "isn't", "it", "it's", "its", "itself",
            "let's", "me", "more", "most", "mustn't", "my", "myself", "no", "nor",
            "not", "of", "off", "on", "once", "only", "or", "other", "ought", "our",
            "ours", "ourselves", "out", "over", "own", "same", "shan't", "she",
            "she'd", "she'll", "she's", "should", "shouldn't", "so", "some", "such",
            "than", "that", "that's", "the", "their", "theirs", "them", "themselves",
            "then", "there", "there's", "these", "they", "they'd", "they'll", "they're",
            "they've", "this", "those", "through", "to", "too", "under", "until", "up",
            "very", "was", "wasn't", "we", "we'd", "we'll", "we're", "we've", "were",
            "weren't", "what", "what's", "when", "when's", "where", "where's", "which",
            "while", "who", "who's", "whom", "why", "why's", "with", "won't", "would",
            "wouldn't", "you", "you'd", "you'll", "you're", "you've", "your", "yours",
            "yourself", "yourselves", "video", "clip", "shorts", "said", "just", "like",
            "know", "good", "well", "come", "time", "make", "think", "look", "see",
            "yeah", "okay", "actually", "basically", "really", "thing", "things",
            # Hindi / Hinglish common stop words
            "kya", "kyun", "kaise", "kab", "kahan", "kaun", "kis", "kise", "kisko",
            "kisne", "jahan", "jaisa", "jaise", "jaisi", "jab", "jo", "jis", "jise",
            "jisko", "aur", "lekin", "magar", "par", "parantu", "kintu", "agar",
            "yadi", "to", "bhi", "hi", "hai", "hain", "tha", "thi", "the", "ho",
            "hua", "hui", "hue", "hota", "hoti", "hote", "hona", "hone", "kar",
            "karna", "karne", "karta", "karti", "karte", "karein", "kare", "kiya",
            "kiye", "ki", "ke", "ka", "ko", "se", "mein", "me", "tak", "yeh", "ye",
            "woh", "wo", "is", "ise", "iska", "iski", "iske", "us", "use", "uska",
            "uski", "uske", "in", "inhe", "inka", "inki", "inke", "un", "unhe",
            "unka", "unki", "unke", "apna", "apni", "apne", "aap", "tum", "hum",
            "ham", "main", "mai", "mujh", "mujhe", "mera", "meri", "mere", "tere",
            "teri", "tera", "tujhe", "bahut", "bohot", "zyaada", "zyada", "kam",
            "thoda", "thodi", "pehle", "baad", "ab", "abhi", "tab", "tabhi", "aise",
            "waise", "log", "baat", "chal", "raha", "rahi", "rahe", "gaya", "gayi",
            "gaye", "nahi", "nahin", "na", "islye", "isliye"
        }

        # 5. Extract significant keywords / entities
        chosen_words = []
        try:
            from ai.keyword_extractor import KeywordExtractor
            kw_ext = KeywordExtractor()
            kws = kw_ext.extract_keywords(full_clip_text, top_n=6)
            for item in kws:
                w = item.get("word", "")
                if w and len(w) >= 3 and w.lower() not in stop_words:
                    if w.lower() not in [x.lower() for x in chosen_words]:
                        chosen_words.append(w.capitalize())
                if len(chosen_words) >= 4:
                    break
        except Exception:
            pass

        # If keyword extraction yielded fewer than 2 words, scan words in transcript order
        if len(chosen_words) < 2 and full_clip_text:
            raw_tokens = re.findall(r"[A-Za-z0-9]{3,}", full_clip_text)
            for w in raw_tokens:
                if w.lower() not in stop_words and w.lower() not in [x.lower() for x in chosen_words]:
                    chosen_words.append(w.capitalize())
                if len(chosen_words) >= 4:
                    break

        # 6. Build slug from chosen words (supports 1 strong keyword or multi-word)
        title_slug = None
        if len(chosen_words) >= 2:
            title_slug = "_".join(chosen_words[:4])
        elif len(chosen_words) == 1:
            title_slug = f"{chosen_words[0]}_Viral"

        # 7. Fallback to source video filename topic
        if not title_slug:
            source_stem = Path(self.video_path).stem
            try:
                from utils.hinglish_transliterator import devanagari_to_hinglish
                source_stem = devanagari_to_hinglish(source_stem)
            except Exception:
                pass
            source_words = re.findall(r"[A-Za-z0-9]{3,}", source_stem)
            filtered_source = [w for w in source_words if w.lower() not in stop_words]
            if filtered_source:
                source_slug = "_".join(w.capitalize() for w in filtered_source[:4])
                title_slug = f"{source_slug}_Clip"

        if not title_slug:
            hook_labels = ["Viral_Hook", "Top_Moment", "Best_Scene", "Key_Highlight", "Epic_Clip"]
            title_slug = hook_labels[(index - 1) % len(hook_labels)]

        # 8. Clean up slug
        title_slug = re.sub(r"[^A-Za-z0-9_]", "_", title_slug)
        title_slug = re.sub(r"_+", "_", title_slug).strip("_")

        # 9. Format with optional custom user prefix
        pfx = ""
        if prefix and prefix.strip() and prefix.strip() not in ("Clip_", "Clip", "clip_", "clip"):
            clean_pfx = re.sub(r"[^A-Za-z0-9_]", "_", prefix.strip()).strip("_")
            if clean_pfx and not title_slug.lower().startswith(clean_pfx.lower()):
                pfx = f"{clean_pfx}_"

        return f"{pfx}{title_slug}_{idx_str}"

    # ======================================================
    # Phase 3 - Split by Fixed Duration
    # ======================================================

    def split_video(
        self,
        clip_duration=None,
        aspect_key="original",
        naming=None,
        transcript=None,
        fps=None,
        quality=config.DEFAULT_QUALITY,
        reframe_x=None,
        prefix=None,
        format_str=None,
        audio_normalization=False,
    ):

        if clip_duration is None:
            clip_duration = config.CLIP_DURATION

        loader = VideoLoader(self.video_path)
        info = loader.metadata()
        total_duration = int(info["duration"])
        loader.close()

        clips = []
        start = 0
        index = 1
        used_names = set()

        print("\nGenerating Fixed Clips...")
        print("-" * 50)

        while start < total_duration:

            duration = min(
                clip_duration,
                total_duration - start
            )

            filename = self._build_clip_name(
                index, naming, transcript, start, duration, used_names, prefix=prefix, format_str=format_str
            )
            output_file = config.CLIPS_DIR / filename

            clip = self.create_clip(
                start,
                duration,
                output_file,
                aspect_key=aspect_key,
                fps=fps,
                quality=quality,
                reframe_x=reframe_x,
                normalize_audio=audio_normalization,
            )

            if clip:
                clips.append(clip)
                print(
                    f"✅ Clip {index:03d} | "
                    f"{start:.1f}s → {start+duration:.1f}s"
                )

            start += clip_duration
            index += 1

        print("-" * 50)
        print(f"Total Fixed Clips : {len(clips)}")

        return clips

    # ======================================================
    # Build clips from scene segments with modes
    # ======================================================

    def generate_clips(
        self,
        scenes,
        mode=config.CLIPPING_AI,
        clip_duration=None,
        clip_count=None,
        aspect_key="original",
        naming=None,
        transcript=None,
        fps=None,
        quality=config.DEFAULT_QUALITY,
        reframe_x=None,
        prefix=None,
        format_str=None,
        audio_normalization=False,
    ):
        """
        Generate clips from detected scenes according to user clipping mode.

        mode : config.CLIPPING_AI | CLIPPING_DURATION | CLIPPING_COUNT

        - AI mode: uses merged scenes as-is (AI decides count & duration)
        - DURATION mode: splits into fixed-duration clips, up to all possible
        - COUNT mode: picks N best scenes (evenly spaced) and adjusts duration
        """
        if mode == config.CLIPPING_DURATION:
            return self.split_video(
                clip_duration=clip_duration or config.CLIP_DURATION,
                aspect_key=aspect_key,
                naming=naming,
                transcript=transcript,
                fps=fps,
                quality=quality,
                reframe_x=reframe_x,
                prefix=prefix,
                format_str=format_str,
                audio_normalization=audio_normalization,
            )

        if mode == config.CLIPPING_COUNT:
            return self._generate_by_count(
                scenes,
                clip_count=clip_count or 1,
                aspect_key=aspect_key,
                naming=naming,
                transcript=transcript,
                fps=fps,
                quality=quality,
                reframe_x=reframe_x,
                prefix=prefix,
                format_str=format_str,
                audio_normalization=audio_normalization,
            )

        # Default: AI mode generates one unique edited clip per scene.
        # This keeps the output aligned with the final workflow: each detected
        # scene becomes a complete, stand-alone clip with no duplicate versions.
        return self.split_by_scenes(
            scenes,
            aspect_key=aspect_key,
            naming=naming,
            transcript=transcript,
            fps=fps,
            quality=quality,
            reframe_x=reframe_x,
            prefix=prefix,
            format_str=format_str,
            audio_normalization=audio_normalization,
        )

    # ======================================================
    # COUNT mode - pick N best scenes
    # ======================================================

    def _generate_by_count(
        self,
        scenes,
        clip_count,
        aspect_key="original",
        naming=None,
        transcript=None,
        fps=None,
        quality=config.DEFAULT_QUALITY,
        reframe_x=None,
        prefix=None,
        format_str=None,
        audio_normalization=False,
    ):
        """Pick `clip_count` best scenes evenly spaced through the video."""
        clips = []
        if not scenes:
            return clips

        # We use merged-like scenes; pick evenly spaced indices
        n = len(scenes)
        if clip_count >= n:
            selected_indices = list(range(n))
        else:
            step = n / clip_count
            selected_indices = [int(i * step) for i in range(clip_count)]

        print("\nGenerating Clips by Count...")
        print("-" * 50)
        used_names = set()

        for pos, idx in enumerate(selected_indices, start=1):
            scene = scenes[idx]
            start = scene["start"]
            end = scene["end"]
            duration = end - start
            min_dur = getattr(config, "MIN_DURATION", 60.0)
            if len(scenes) > 1 and duration < min(min_dur * 0.7, 45.0):
                continue

            scene_title = scene.get("title") if isinstance(scene, dict) else None
            filename = self._build_clip_name(
                pos, naming, transcript, start, duration, used_names, prefix=prefix, format_str=format_str, title=scene_title
            )
            output_file = config.CLIPS_DIR / filename

            clip = self.create_clip(
                start,
                duration,
                output_file,
                aspect_key=aspect_key,
                fps=fps,
                quality=quality,
                reframe_x=reframe_x,
                normalize_audio=audio_normalization,
            )

            if clip:
                clips.append(clip)
                print(
                    f"🎬 Clip {pos:03d} | "
                    f"{start:.2f}s → {end:.2f}s"
                )

        print("-" * 50)
        print(f"Total Count Clips : {len(clips)}")
        return clips

    # ======================================================
    # Split by Scene Detection (AI mode)
    # ======================================================

    def split_by_scenes(
        self,
        scenes,
        aspect_key="original",
        naming=None,
        transcript=None,
        fps=None,
        quality=config.DEFAULT_QUALITY,
        reframe_x=None,
        prefix=None,
        format_str=None,
        audio_normalization=False,
    ):

        clips = []

        print("\nGenerating Scene Clips...")
        print("-" * 50)

        index = 1
        used_names = set()

        for scene in scenes:

            start = scene["start"]
            end = scene["end"]

            duration = end - start

            # Skip very small scenes (must be genuine clip duration floor >= 60s)
            min_dur = getattr(config, "MIN_DURATION", 60.0)
            if len(scenes) > 1 and duration < min(min_dur * 0.7, 45.0):
                continue

            # Cap very long scenes to max clip duration
            if duration > config.MAX_CLIP_DURATION:
                duration = config.MAX_CLIP_DURATION

            scene_title = scene.get("title") if isinstance(scene, dict) else None
            filename = self._build_clip_name(
                index, naming, transcript, start, duration, used_names, prefix=prefix, format_str=format_str, title=scene_title
            )
            output_file = config.CLIPS_DIR / filename

            clip = self.create_clip(
                start,
                duration,
                output_file,
                aspect_key=aspect_key,
                fps=fps,
                quality=quality,
                reframe_x=reframe_x,
                normalize_audio=audio_normalization,
            )

            if clip:
                clips.append(clip)
                print(
                    f"🎬 Scene {index:03d} | "
                    f"{start:.2f}s → {end:.2f}s"
                )

            index += 1

        print("-" * 50)
        print(f"Total Scene Clips : {len(clips)}")

        return clips
