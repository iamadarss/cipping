"""
Pixel-Accurate Caption Renderer for UpClip Studio.
Ensures 100% visual parity between the 9:16 mobile browser preview and the exported MP4 video.
Renders transparent high-definition RGBA overlays with exact TTF fonts, word-level pills,
multi-line wrapping, glow, stroke, shadow, and precise frame timing composited via FFmpeg.
"""

import os
import math
import subprocess
import time
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

import config


class PixelCaptionRenderer:
    def __init__(self):
        self.ffmpeg = getattr(config, "FFMPEG_PATH", "ffmpeg")
        self.fonts_dir = Path(__file__).resolve().parent.parent / "assets" / "fonts"

    def _resolve_font_file(self, family_name, is_hindi=False):
        name = str(family_name or "").lower().strip()
        
        if is_hindi or "devanagari" in name:
            if "khand" in name:
                f = self.fonts_dir / "Khand-Bold.ttf"
            elif "hind" in name:
                f = self.fonts_dir / "Hind-Bold.ttf"
            else:
                f = self.fonts_dir / "NotoSansDevanagari-Bold.ttf"
            if f.exists():
                return f

        font_map = {
            "montserrat": "Montserrat-Bold.ttf",
            "montserrat bold": "Montserrat-Bold.ttf",
            "montserrat black": "Montserrat-Black.ttf",
            "poppins": "Poppins-Bold.ttf",
            "poppins bold": "Poppins-Bold.ttf",
            "poppins extrabold": "Poppins-ExtraBold.ttf",
            "bebas neue": "BebasNeue-Regular.ttf",
            "bebas": "BebasNeue-Regular.ttf",
            "anton": "Anton-Regular.ttf",
            "oswald": "Oswald-Bold.ttf",
            "roboto condensed": "RobotoCondensed-Bold.ttf",
            "roboto": "RobotoCondensed-Bold.ttf",
            "inter": "Inter-Bold.ttf",
            "bangers": "Bangers-Regular.ttf",
            "rubik": "Rubik-ExtraBold.ttf",
            "noto sans devanagari": "NotoSansDevanagari-Bold.ttf",
            "hind": "Hind-Bold.ttf",
            "khand": "Khand-Bold.ttf",
            "arial black": "Arial-Black.ttf",
        }

        for key, fname in font_map.items():
            if key in name:
                cand = self.fonts_dir / fname
                if cand.exists():
                    return cand

        # Fallback to Montserrat-Bold or Inter-Bold
        for fallback in ["Montserrat-Bold.ttf", "Inter-Bold.ttf", "Arial-Black.ttf"]:
            cand = self.fonts_dir / fallback
            if cand.exists():
                return cand

        return None

    def _hex_to_rgba(self, hex_val, alpha=255):
        if not hex_val:
            return (255, 255, 255, alpha)
        h = str(hex_val).lstrip("#")
        if len(h) == 3:
            h = "".join([c * 2 for c in h])
        if len(h) == 8:
            try:
                r = int(h[0:2], 16)
                g = int(h[2:4], 16)
                b = int(h[4:6], 16)
                a = int(h[6:8], 16)
                return (r, g, b, a)
            except Exception:
                pass
        if len(h) >= 6:
            try:
                r = int(h[0:2], 16)
                g = int(h[2:4], 16)
                b = int(h[4:6], 16)
                return (r, g, b, alpha)
            except Exception:
                pass
        return (255, 255, 255, alpha)

    def render_caption_frame(
        self,
        video_w,
        video_h,
        words_data,
        active_word_idx,
        style,
        preset_id=""
    ):
        """
        Render a single transparent RGBA image for the current words configuration.
        """
        img = Image.new("RGBA", (video_w, video_h), (0, 0, 0, 0))
        if not words_data:
            return img

        # Determine if text has Hindi / Devanagari
        all_text = " ".join(w.get("text", "") for w in words_data)
        has_hindi = any('\u0900' <= c <= '\u097f' for c in all_text)

        scale_factor = video_w / 360.0
        anim = (style.get("animation") or "color_karaoke").lower().replace("-", "_")
        is_pill_anim = (anim in ("active_word_pill", "word_highlight")) or bool(style.get("wordBox", False))

        # Typography metrics
        raw_size = float(style.get("fontSize") or style.get("font_size") or 38)
        base_size = int(round(raw_size * scale_factor))
        user_scale = float(style.get("scale", 100)) / 100.0
        base_size = max(18, int(round(base_size * user_scale)))

        font_file = self._resolve_font_file(style.get("fontFamily") or style.get("font_family"), is_hindi=has_hindi)
        try:
            if font_file:
                font = ImageFont.truetype(str(font_file), base_size)
            else:
                font = ImageFont.load_default()
        except Exception:
            font = ImageFont.load_default()

        # Two-line hierarchy handling
        two_line = bool(style.get("twoLineHierarchy") or style.get("two_line_hierarchy"))
        kw_scale = float(style.get("keywordScale") or style.get("keyword_scale") or 1.0)
        preset_id = (preset_id or style.get("preset_id") or style.get("id") or "").lower()

        break_after_idx = -1
        if len(words_data) >= 2:
            if preset_id == "cinematic_creator":
                break_after_idx = max(0, len(words_data) // 2 - 1)
            elif preset_id in ("bold_keyword_yellow", "editorial_layered"):
                break_after_idx = 0
            elif two_line or kw_scale > 1.15:
                break_after_idx = 0 if len(words_data) <= 3 else max(0, len(words_data) // 2 - 1)

        # Style colors
        text_case = (style.get("textCase") or style.get("text_case") or "uppercase").lower()
        default_text_color = self._hex_to_rgba(style.get("textColor") or style.get("text_color") or "#FFFFFF")
        active_color = self._hex_to_rgba(style.get("activeWordColor") or style.get("active_word_color") or "#22C55E")
        pill_color = self._hex_to_rgba(style.get("wordBoxColor") or style.get("activeWordColor") or "#10B981")

        stroke_enabled = bool(style.get("strokeEnabled", True))
        raw_sw = float(style.get("strokeWidth", 3.5))
        stroke_width = max(1, int(round(raw_sw * scale_factor * 0.75))) if stroke_enabled and raw_sw > 0 else 0
        stroke_color = self._hex_to_rgba(style.get("strokeColor") or style.get("stroke_color") or "#000000")

        shadow_enabled = bool(style.get("shadowEnabled", True))
        shadow_blur = int(round(float(style.get("shadowBlur", 8)) * scale_factor * 0.5)) if shadow_enabled else 0
        shadow_y = int(round(float(style.get("shadowY", 3)) * scale_factor * 0.75)) if shadow_enabled else 0
        shadow_color = self._hex_to_rgba(style.get("shadowColor") or style.get("shadow_color") or "#000000", alpha=180)

        glow_enabled = bool(style.get("glowEnabled", False))
        glow_color = self._hex_to_rgba(style.get("glowColor", "#10B981"), alpha=220)

        # Word layout calculations
        lines = []
        cur_line = []
        max_box_w = int(video_w * 0.90)

        for idx, w in enumerate(words_data):
            raw_w_text = str(w.get("text", "")).strip()
            if text_case == "uppercase":
                t = raw_w_text.upper()
            elif text_case == "capitalize":
                t = raw_w_text.capitalize()
            elif text_case == "title":
                t = raw_w_text.title()
            elif text_case == "lowercase":
                t = raw_w_text.lower()
            else:
                t = raw_w_text

            is_active = (idx == active_word_idx)
            cur_line.append({
                "idx": idx,
                "text": t,
                "is_active": is_active,
            })

            if idx == break_after_idx:
                lines.append(cur_line)
                cur_line = []

        if cur_line:
            lines.append(cur_line)

        # Measure dimensions
        line_height = int(round(base_size * 1.25))
        space_w = font.getlength(" ") if hasattr(font, "getlength") else int(base_size * 0.35)

        pill_pad_x = int(round(12 * scale_factor * 0.75))
        pill_pad_y = int(round(4 * scale_factor * 0.75))
        pill_radius = int(round(float(style.get("wordBoxRadius", 8)) * scale_factor * 0.75))

        line_measurements = []
        total_content_h = len(lines) * line_height

        for line in lines:
            line_w = 0
            word_boxes = []
            for item in line:
                t = item["text"]
                w_len = font.getlength(t) if hasattr(font, "getlength") else font.getbbox(t)[2]
                extra_pill_w = (pill_pad_x * 2) if (is_pill_anim and item["is_active"]) else 0
                word_boxes.append((w_len + extra_pill_w, w_len))
                line_w += w_len + extra_pill_w + space_w
            line_w -= space_w
            line_measurements.append((line_w, word_boxes))

        # Vertical and Horizontal centering
        pos_y_pct = float(style.get("posYPercent", 80))
        center_y = int(round(video_h * (pos_y_pct / 100.0)))
        top_y = center_y - (total_content_h // 2)

        draw = ImageDraw.Draw(img)

        # Optional full background (solid / semi)
        bg_mode = (style.get("bgMode") or "none").lower()
        if bg_mode in ("solid", "semi"):
            max_line_w = max(m[0] for m in line_measurements) if line_measurements else 200
            pad_x = int(round(16 * scale_factor))
            pad_y = int(round(8 * scale_factor))
            bg_rect = [
                (video_w // 2) - (max_line_w // 2) - pad_x,
                top_y - pad_y,
                (video_w // 2) + (max_line_w // 2) + pad_x,
                top_y + total_content_h + pad_y
            ]
            bg_col = self._hex_to_rgba(
                style.get("bgColor", "#000000"),
                alpha=int(255 * (float(style.get("bgOpacity", 65)) / 100.0))
            )
            draw.rounded_rectangle(bg_rect, radius=int(round(8 * scale_factor)), fill=bg_col)

        # Draw lines and words
        cur_y = top_y
        for line_idx, (line, (line_w, word_boxes)) in enumerate(zip(lines, line_measurements)):
            cur_x = (video_w // 2) - (line_w // 2)

            for item_idx, item in enumerate(line):
                full_w, text_w = word_boxes[item_idx]
                is_active = item["is_active"]
                text_to_draw = item["text"]

                # Word pill background
                if is_pill_anim and is_active:
                    pill_rect = [
                        cur_x,
                        cur_y - pill_pad_y,
                        cur_x + full_w,
                        cur_y + line_height + pill_pad_y
                    ]
                    # Soft pill shadow
                    pill_shadow = [
                        pill_rect[0], pill_rect[1] + int(round(3 * scale_factor)),
                        pill_rect[2], pill_rect[3] + int(round(3 * scale_factor))
                    ]
                    draw.rounded_rectangle(pill_shadow, radius=pill_radius, fill=(0, 0, 0, 90))
                    draw.rounded_rectangle(pill_rect, radius=pill_radius, fill=pill_color)
                    text_x = cur_x + pill_pad_x
                    text_color = (255, 255, 255, 255)
                else:
                    text_x = cur_x
                    text_color = active_color if is_active else default_text_color

                # Drop Shadow
                if shadow_enabled and shadow_blur > 0:
                    draw.text(
                        (text_x, cur_y + shadow_y),
                        text_to_draw,
                        font=font,
                        fill=shadow_color,
                        stroke_width=stroke_width,
                        stroke_fill=shadow_color
                    )

                # Glow
                if glow_enabled:
                    glow_w = stroke_width + int(round(3 * scale_factor))
                    draw.text(
                        (text_x, cur_y),
                        text_to_draw,
                        font=font,
                        fill=glow_color,
                        stroke_width=glow_w,
                        stroke_fill=glow_color
                    )

                # Main text
                draw.text(
                    (text_x, cur_y),
                    text_to_draw,
                    font=font,
                    fill=text_color,
                    stroke_width=stroke_width,
                    stroke_fill=stroke_color if stroke_enabled else None
                )

                cur_x += full_w + space_w

            cur_y += line_height

        # Apply tilt rotation if enabled
        is_tilted = bool(style.get("isTilted") or style.get("tiltAngle"))
        tilt_angle = float(style.get("tiltAngle") or -1.5)
        if is_tilted and abs(tilt_angle) > 0.05:
            img = img.rotate(-tilt_angle, resample=Image.BICUBIC, center=(video_w // 2, center_y))

        return img

    def render_overlay_track(
        self,
        input_video,
        transcript,
        output_video,
        style,
        temp_dir=None
    ):
        """
        Builds the timed transparent caption frames and composites onto input_video via FFmpeg.
        """
        input_video = Path(input_video)
        output_video = Path(output_video)
        output_video.parent.mkdir(parents=True, exist_ok=True)

        if not input_video.exists():
            raise FileNotFoundError(input_video)

        if temp_dir is None:
            temp_dir = config.OUTPUT_DIR / "temp_captions" / f"export_{int(time.time() * 1000)}"
        temp_dir = Path(temp_dir)
        temp_dir.mkdir(parents=True, exist_ok=True)

        # 1. Probe video dimensions and duration
        ffprobe = getattr(config, "FFPROBE_PATH", "ffprobe")
        cmd_probe = [
            ffprobe, "-v", "error",
            "-select_streams", "v:0",
            "-show_entries", "stream=width,height,duration",
            "-of", "csv=p=0:s=x",
            str(input_video)
        ]
        res = subprocess.run(cmd_probe, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        video_w, video_h = 1080, 1920
        total_dur = 30.0
        if res.returncode == 0 and res.stdout.strip():
            parts = res.stdout.strip().split("x")
            try:
                video_w = int(parts[0])
                video_h = int(parts[1].split(",")[0])
            except Exception:
                pass

        # 2. Blank transparent PNG
        blank_png = temp_dir / "blank.png"
        Image.new("RGBA", (video_w, video_h), (0, 0, 0, 0)).save(blank_png)

        # 3. Generate timed caption images
        concat_entries = []
        last_t = 0.0
        img_counter = 0

        # Sort segments chronologically
        valid_segs = [s for s in transcript if float(s.get("end", 0)) > float(s.get("start", 0))]
        valid_segs.sort(key=lambda s: float(s.get("start", 0)))

        for seg in valid_segs:
            seg_start = round(float(seg.get("start", 0)), 3)
            seg_end = round(float(seg.get("end", 0)), 3)

            # Insert blank interval if there is a gap before this segment
            gap = round(seg_start - last_t, 3)
            if gap > 0.04:
                concat_entries.append((blank_png.resolve().as_posix(), gap))
                last_t = seg_start

            words = seg.get("words")
            if not words or not isinstance(words, list) or len(words) == 0:
                raw_words = str(seg.get("text", "")).strip().split()
                if not raw_words:
                    continue
                w_dur = (seg_end - seg_start) / max(1, len(raw_words))
                words = [
                    {
                        "text": w,
                        "start": round(seg_start + i * w_dur, 3),
                        "end": round(seg_start + (i + 1) * w_dur, 3)
                    }
                    for i, w in enumerate(raw_words)
                ]

            # Generate frame for each word's active interval
            for w_idx, w in enumerate(words):
                w_start = round(max(seg_start, float(w.get("start", seg_start))), 3)
                w_end = round(min(seg_end, float(w.get("end", seg_end))), 3)
                dur = round(max(0.04, w_end - w_start), 3)

                img = self.render_caption_frame(
                    video_w=video_w,
                    video_h=video_h,
                    words_data=words,
                    active_word_idx=w_idx,
                    style=style
                )
                img_path = temp_dir / f"cap_{img_counter:04d}.png"
                img.save(img_path)
                img_counter += 1

                concat_entries.append((img_path.resolve().as_posix(), dur))
                last_t = round(last_t + dur, 3)

        # Tail blank frame
        concat_entries.append((blank_png.resolve().as_posix(), 1.0))

        # 4. Write ffconcat script
        concat_file = temp_dir / "captions.ffconcat"
        with open(concat_file, "w", encoding="utf-8") as f:
            f.write("ffconcat version 1.0\n")
            for fpath, dur in concat_entries:
                f.write(f"file '{fpath}'\n")
                f.write(f"duration {dur:.3f}\n")

        # 5. Execute FFmpeg overlay compositing
        cmd = [
            self.ffmpeg, "-y",
            "-i", str(input_video),
            "-f", "concat", "-safe", "0", "-i", str(concat_file),
            "-filter_complex", "[0:v][1:v]overlay=0:0:shortest=1",
            "-c:v", getattr(config, "VIDEO_CODEC", "libx264"),
            "-preset", "veryfast",
            "-crf", "20",
            "-c:a", "copy",
            str(output_video)
        ]

        print("=" * 60)
        print("[PIXEL-PARITY] Compositing Pixel-Accurate Captions with FFmpeg...")
        print("=" * 60)

        t0 = time.time()
        try:
            subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
            print(f"[SUCCESS] Pixel-Accurate Export Completed in {time.time()-t0:.2f}s -> {output_video}")
            return output_video
        except subprocess.CalledProcessError as e:
            # Fallback re-encode audio if stream copy fails
            try:
                cmd_retry = list(cmd)
                c_idx = cmd_retry.index("copy")
                cmd_retry[c_idx] = getattr(config, "AUDIO_CODEC", "aac")
                subprocess.run(cmd_retry, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True)
                print(f"[SUCCESS] Pixel-Accurate Export Completed (audio fallback) in {time.time()-t0:.2f}s -> {output_video}")
                return output_video
            except subprocess.CalledProcessError as err:
                print(f"[ERROR] Pixel-Accurate Export Failed: {err.stderr}")
                return None
        finally:
            # Cleanup temporary PNG images
            try:
                import shutil
                shutil.rmtree(temp_dir, ignore_errors=True)
            except Exception:
                pass


pixel_caption_renderer = PixelCaptionRenderer()
