# core/font_manager.py
"""
Typography and Font Asset Manager for UpClip Studio.
Manages Open Font Licensed (OFL) creator fonts, Devanagari Unicode support,
font discovery, downloading, upload, deletion, and validation for viral subtitle rendering.
"""

import shutil
import urllib.request
from pathlib import Path
from typing import Dict, Any, List

import config
from core.logger import logger

# Static font dir for frontend web browser serving (@font-face)
STATIC_FONT_DIR = Path("static/fonts")

FONT_CATALOG: Dict[str, Dict[str, Any]] = {
    "montserrat": {
        "id": "montserrat",
        "family": "Montserrat",
        "name": "Montserrat Bold",
        "filename": "Montserrat-Bold.ttf",
        "format": "TTF",
        "category": "Loud & Viral Display",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Punchy word-by-word karaoke & viral headlines",
        "url": "https://github.com/google/fonts/raw/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf",
        "sample_text": "VIRAL REEL HOOK 123",
        "sample_text_hi": "वायरल रील हुक 123",
        "estimated_bytes": 745000
    },
    "montserrat_black": {
        "id": "montserrat_black",
        "family": "Montserrat",
        "name": "Montserrat Black",
        "filename": "Montserrat-Black.ttf",
        "format": "TTF",
        "category": "Ultra Heavy",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Heavy shadow & high retention punchlines",
        "url": "https://github.com/google/fonts/raw/main/ofl/montserrat/Montserrat%5Bwght%5D.ttf",
        "sample_text": "HEAVY IMPACT WORDS",
        "sample_text_hi": "इम्पैक्ट वर्ड्स 123",
        "estimated_bytes": 745000
    },
    "anton": {
        "id": "anton",
        "family": "Anton",
        "name": "Anton Regular",
        "filename": "Anton-Regular.ttf",
        "format": "TTF",
        "category": "All-Caps Punch",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Beast style, bold workout & motivational reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/anton/Anton-Regular.ttf",
        "sample_text": "NEVER GIVE UP TODAY",
        "sample_text_hi": "हार मत मानो कभी",
        "estimated_bytes": 170800
    },
    "bebasneue": {
        "id": "bebasneue",
        "family": "Bebas Neue",
        "name": "Bebas Neue Regular",
        "filename": "BebasNeue-Regular.ttf",
        "format": "TTF",
        "category": "Tall Condensed",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Uppercase cinematic titles and podcast captions",
        "url": "https://github.com/google/fonts/raw/main/ofl/bebasneue/BebasNeue-Regular.ttf",
        "sample_text": "CINEMATIC SHORT 2026",
        "sample_text_hi": "सिनेमैटिक शॉर्ट्स",
        "estimated_bytes": 61400
    },
    "plusjakartasans": {
        "id": "plusjakartasans",
        "family": "Plus Jakarta Sans",
        "name": "Plus Jakarta Sans Bold",
        "filename": "PlusJakartaSans-Bold.ttf",
        "format": "TTF",
        "category": "Modern Sans",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Tech, startup, finance & clean aesthetic shorts",
        "url": "https://github.com/google/fonts/raw/main/ofl/plusjakartasans/PlusJakartaSans%5Bwght%5D.ttf",
        "sample_text": "Modern Tech Studio",
        "sample_text_hi": "मॉडर्न टेक स्टूडियो",
        "estimated_bytes": 176200
    },
    "inter": {
        "id": "inter",
        "family": "Inter",
        "name": "Inter Bold",
        "filename": "Inter-Bold.ttf",
        "format": "TTF",
        "category": "High Legibility",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Ultra-readable subtitle tracks on mobile screens",
        "url": "https://github.com/google/fonts/raw/main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
        "sample_text": "Crystal Clear Subtitles",
        "sample_text_hi": "स्पष्ट एवं सटीक कैप्शन",
        "estimated_bytes": 876500
    },
    "poppins": {
        "id": "poppins",
        "family": "Poppins",
        "name": "Poppins Bold",
        "filename": "Poppins-Bold.ttf",
        "format": "TTF",
        "category": "Modern Geometric",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Clean educational, lifestyle and storytelling reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/poppins/Poppins-Bold.ttf",
        "sample_text": "Geometric Clean Style",
        "sample_text_hi": "साफ़ और सुंदर स्टाइल",
        "estimated_bytes": 156000
    },
    "poppins_extrabold": {
        "id": "poppins_extrabold",
        "family": "Poppins",
        "name": "Poppins ExtraBold",
        "filename": "Poppins-ExtraBold.ttf",
        "format": "TTF",
        "category": "Geometric Heavy",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Punchy pop animations and color badges",
        "url": "https://github.com/google/fonts/raw/main/ofl/poppins/Poppins-ExtraBold.ttf",
        "sample_text": "POP HIGHLIGHT WORDS",
        "sample_text_hi": "पॉप हाइलाइट वर्ड्स",
        "estimated_bytes": 154800
    },
    "oswald": {
        "id": "oswald",
        "family": "Oswald",
        "name": "Oswald Bold",
        "filename": "Oswald-Bold.ttf",
        "format": "TTF",
        "category": "Bold Condensed",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Sports, gym, breaking news and intense reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/oswald/Oswald%5Bwght%5D.ttf",
        "sample_text": "INTENSE BREAKING NEWS",
        "sample_text_hi": "ताज़ा बड़ी खबर 2026",
        "estimated_bytes": 172000
    },
    "bangers": {
        "id": "bangers",
        "family": "Bangers",
        "name": "Bangers Comic",
        "filename": "Bangers-Regular.ttf",
        "format": "TTF",
        "category": "Comic & Gaming",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Gaming, anime, humorous and high-energy shorts",
        "url": "https://github.com/google/fonts/raw/main/ofl/bangers/Bangers-Regular.ttf",
        "sample_text": "BOOM! WHAT A PLAY!",
        "sample_text_hi": "धमाकेदार गेमिंग क्लिप",
        "estimated_bytes": 93100
    },
    "rubik": {
        "id": "rubik",
        "family": "Rubik",
        "name": "Rubik ExtraBold",
        "filename": "Rubik-ExtraBold.ttf",
        "format": "TTF",
        "category": "Rounded Heavy",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Friendly, modern and rounded corner card captions",
        "url": "https://github.com/google/fonts/raw/main/ofl/rubik/Rubik%5Bwght%5D.ttf",
        "sample_text": "Friendly Rounded Text",
        "sample_text_hi": "आकर्षक राउंडेड फॉन्ट",
        "estimated_bytes": 359800
    },
    "playfairdisplay": {
        "id": "playfairdisplay",
        "family": "Playfair Display",
        "name": "Playfair Display Bold",
        "filename": "PlayfairDisplay-Bold.ttf",
        "format": "TTF",
        "category": "Cinematic Serif",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Luxury, fashion, literature and deep quote shorts",
        "url": "https://github.com/google/fonts/raw/main/ofl/playfairdisplay/PlayfairDisplay%5Bwght%5D.ttf",
        "sample_text": "Elegance & Timeless Art",
        "sample_text_hi": "क्लासिक सिनेमैटिक सेरिफ़",
        "estimated_bytes": 300700
    },
    "instrumentserif": {
        "id": "instrumentserif",
        "family": "Instrument Serif",
        "name": "Instrument Serif Regular",
        "filename": "InstrumentSerif-Regular.ttf",
        "format": "TTF",
        "category": "Editorial Serif",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Trendy aesthetic reels, mood boards and poetry",
        "url": "https://github.com/google/fonts/raw/main/ofl/instrumentserif/InstrumentSerif-Regular.ttf",
        "sample_text": "Poetry in Motion",
        "sample_text_hi": "सुंदर काव्य और विचार",
        "estimated_bytes": 70000
    },
    "caveat": {
        "id": "caveat",
        "family": "Caveat",
        "name": "Caveat Bold Handwriting",
        "filename": "Caveat-Bold.ttf",
        "format": "TTF",
        "category": "Handwritten Cursive",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Personal note style, organic vlog overlays & accent keywords",
        "url": "https://github.com/google/fonts/raw/main/ofl/caveat/Caveat%5Bwght%5D.ttf",
        "sample_text": "Personal note from me...",
        "sample_text_hi": "हाथ से लिखा प्यारा नोट",
        "estimated_bytes": 403600
    },
    "permanentmarker": {
        "id": "permanentmarker",
        "family": "Permanent Marker",
        "name": "Permanent Marker",
        "filename": "PermanentMarker-Regular.ttf",
        "format": "TTF",
        "category": "Marker Script",
        "license": "Apache License 2.0",
        "recommended_for": "Street style, graffiti highlights and raw edits",
        "url": "https://github.com/google/fonts/raw/main/apache/permanentmarker/PermanentMarker-Regular.ttf",
        "sample_text": "RAW STREET STYLE",
        "sample_text_hi": "स्ट्रीट स्टाइल मार्कर",
        "estimated_bytes": 74600
    },
    "spacemono": {
        "id": "spacemono",
        "family": "Space Mono",
        "name": "Space Mono Bold",
        "filename": "SpaceMono-Bold.ttf",
        "format": "TTF",
        "category": "Monospace / Cyber",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Coding, AI explainers, tech terminals & cyberpunk",
        "url": "https://github.com/google/fonts/raw/main/ofl/spacemono/SpaceMono-Bold.ttf",
        "sample_text": "CODE_TERMINAL_2026",
        "sample_text_hi": "साइबर टर्मिनल कोड",
        "estimated_bytes": 98200
    },
    "silkscreen": {
        "id": "silkscreen",
        "family": "Silkscreen",
        "name": "Silkscreen Pixel",
        "filename": "Silkscreen-Bold.ttf",
        "format": "TTF",
        "category": "8-Bit Retro Pixel",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Retro 8-bit gaming, arcade and nostalgia reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/silkscreen/Silkscreen-Bold.ttf",
        "sample_text": "PRESS START TO PLAY",
        "sample_text_hi": "गेम स्टार्ट करें",
        "estimated_bytes": 30600
    },
    "fredoka": {
        "id": "fredoka",
        "family": "Fredoka",
        "name": "Fredoka Bold",
        "filename": "Fredoka-Bold.ttf",
        "format": "TTF",
        "category": "Chunky Bubble",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Playful, cooking, kids, craft and bright viral shorts",
        "url": "https://github.com/google/fonts/raw/main/ofl/fredoka/Fredoka%5Bwdth%2Cwght%5D.ttf",
        "sample_text": "Super Cute Bubble Text",
        "sample_text_hi": "क्यूट और प्यारा कैप्शन",
        "estimated_bytes": 159100
    },
    "notosansdevanagari": {
        "id": "notosansdevanagari",
        "family": "Noto Sans Devanagari",
        "name": "Noto Sans Devanagari Bold",
        "filename": "NotoSansDevanagari-Bold.ttf",
        "format": "TTF",
        "category": "Hindi & Devanagari",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Hindi, Marathi, Nepali, and Hinglish Devanagari shorts",
        "url": "https://github.com/google/fonts/raw/main/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf",
        "sample_text": "Hindi & Hinglish Creator",
        "sample_text_hi": "सटीक हिन्दी फॉन्ट देवनागरी",
        "estimated_bytes": 641900
    },
    "hind": {
        "id": "hind",
        "family": "Hind",
        "name": "Hind Bold",
        "filename": "Hind-Bold.ttf",
        "format": "TTF",
        "category": "Hindi Clean Sans",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Modern Hindi news, podcasts and clean bilingual reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/hind/Hind-Bold.ttf",
        "sample_text": "Clean Bilingual Text",
        "sample_text_hi": "हिन्द - आधुनिक हिन्दी फॉन्ट",
        "estimated_bytes": 286600
    },
    "khand": {
        "id": "khand",
        "family": "Khand",
        "name": "Khand Bold",
        "filename": "Khand-Bold.ttf",
        "format": "TTF",
        "category": "Hindi Tall Condensed",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "High-impact Hindi titles, YouTube Shorts and quotes",
        "url": "https://github.com/google/fonts/raw/main/ofl/khand/Khand-Bold.ttf",
        "sample_text": "HINDI IMPACT HEADLINES",
        "sample_text_hi": "खांड - दमदार हिन्दी हेडलाइन",
        "estimated_bytes": 358600
    },
    "rozhaone": {
        "id": "rozhaone",
        "family": "Rozha One",
        "name": "Rozha One Heavy",
        "filename": "RozhaOne-Regular.ttf",
        "format": "TTF",
        "category": "Hindi High Contrast",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Traditional, cultural, heritage & royal Hindi aesthetics",
        "url": "https://github.com/google/fonts/raw/main/ofl/rozhaone/RozhaOne-Regular.ttf",
        "sample_text": "Royal Cultural Headlines",
        "sample_text_hi": "रोज़ा - शाही हिन्दी शीर्षक",
        "estimated_bytes": 322800
    },
    "yatraone": {
        "id": "yatraone",
        "family": "Yatra One",
        "name": "Yatra One Handcrafted",
        "filename": "YatraOne-Regular.ttf",
        "format": "TTF",
        "category": "Hindi Handcrafted",
        "license": "SIL Open Font License (OFL)",
        "recommended_for": "Devotional, travel, festive & story reels",
        "url": "https://github.com/google/fonts/raw/main/ofl/yatraone/YatraOne-Regular.ttf",
        "sample_text": "Yatra Festive Quotes",
        "sample_text_hi": "यात्रा - भक्ति एवं उत्सव रील",
        "estimated_bytes": 276300
    },
    "arialblack": {
        "id": "arialblack",
        "family": "Arial Black",
        "name": "Arial Black",
        "filename": "Arial-Black.ttf",
        "format": "TTF",
        "category": "Ultra Heavy Impact",
        "license": "System / Core TTF",
        "recommended_for": "Hormozi, MrBeast heavy outline captions",
        "url": None,
        "system_fallback": "C:/Windows/Fonts/ariblk.ttf",
        "sample_text": "HEAVY OUTLINE HOOK",
        "sample_text_hi": "हैवी आउटलाइन कैप्शन",
        "estimated_bytes": 167500
    }
}


class FontManager:
    """Manages local creator font assets, validation, download, upload and deletion."""

    def __init__(self, font_dir: Path = None):
        self.font_dir = font_dir or config.FONT_DIR
        self.font_dir.mkdir(parents=True, exist_ok=True)
        STATIC_FONT_DIR.mkdir(parents=True, exist_ok=True)

    def _sync_to_static(self, src_path: Path, filename: str):
        """Ensure font exists in static/fonts for web browser @font-face rendering."""
        try:
            dest = STATIC_FONT_DIR / filename
            if not dest.exists() or dest.stat().st_size != src_path.stat().st_size:
                shutil.copy2(src_path, dest)
        except Exception as e:
            logger.warning(f"FontManager static sync warning for {filename}: {e}")

    def get_font_catalog(self) -> List[Dict[str, Any]]:
        """List all catalog fonts with real local disk status and metadata."""
        catalog = []
        for fid, meta in FONT_CATALOG.items():
            fname = meta["filename"]
            asset_dest = self.font_dir / fname
            static_dest = STATIC_FONT_DIR / fname

            # Installed if present in either dir with valid TTF/OTF header
            is_in_asset = asset_dest.exists() and self._validate_font_file(asset_dest)
            is_in_static = static_dest.exists() and self._validate_font_file(static_dest)

            # Keep both synced
            if is_in_asset and not is_in_static:
                self._sync_to_static(asset_dest, fname)
                is_in_static = True
            elif is_in_static and not is_in_asset:
                shutil.copy2(static_dest, asset_dest)
                is_in_asset = True

            is_installed = is_in_asset and is_in_static
            actual_size = asset_dest.stat().st_size if is_in_asset else (meta.get("estimated_bytes") or 150000)
            size_str = f"{round(actual_size / 1024, 1)} KB"

            catalog.append({
                "id": fid,
                "family": meta.get("family", meta["name"]),
                "name": meta["name"],
                "filename": fname,
                "format": meta["format"],
                "category": meta["category"],
                "license": meta["license"],
                "recommended_for": meta["recommended_for"],
                "is_installed": is_installed,
                "status": "Installed" if is_installed else "Missing / Click to Download",
                "size_formatted": size_str,
                "sample_text": meta.get("sample_text", "THE QUICK BROWN FOX 123"),
                "sample_text_hi": meta.get("sample_text_hi", "नमस्ते भारत 123"),
                "url": meta.get("url"),
                "static_url": f"/static/fonts/{fname}" if is_installed else None,
                "path": str(asset_dest) if is_installed else None
            })
        return catalog

    def install_font(self, font_id: str) -> Dict[str, Any]:
        """Download or copy a specific font and validate integrity."""
        if font_id not in FONT_CATALOG:
            return {"success": False, "error": f"Unknown font: {font_id}"}

        meta = FONT_CATALOG[font_id]
        fname = meta["filename"]
        asset_dest = self.font_dir / fname
        static_dest = STATIC_FONT_DIR / fname

        # 1. System file copy fallback (e.g. Arial Black)
        if meta.get("system_fallback"):
            sys_p = Path(meta["system_fallback"])
            if sys_p.exists():
                try:
                    shutil.copy2(sys_p, asset_dest)
                    shutil.copy2(sys_p, static_dest)
                    if self._validate_font_file(asset_dest):
                        return {
                            "success": True,
                            "font_id": font_id,
                            "name": meta["name"],
                            "filename": fname,
                            "family": meta.get("family", meta["name"]),
                            "static_url": f"/static/fonts/{fname}",
                            "message": f"{meta['name']} installed from system fonts"
                        }
                except Exception as e:
                    logger.warning(f"Error copying system font {font_id}: {e}")

        # 2. Remote download from Google Fonts OFL repository
        url = meta.get("url")
        if not url:
            return {"success": False, "error": f"No download URL available for {meta['name']}"}

        try:
            req = urllib.request.Request(url, headers={"User-Agent": "UpClipStudio/2.0 (Font Downloader)"})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
                if len(data) < 1000:
                    return {"success": False, "error": f"Invalid download stream for {meta['name']}"}

                asset_dest.write_bytes(data)
                static_dest.write_bytes(data)

            if not self._validate_font_file(asset_dest):
                asset_dest.unlink(missing_ok=True)
                static_dest.unlink(missing_ok=True)
                return {"success": False, "error": f"Corrupt or invalid TTF font header for {meta['name']}"}

            logger.app(f"Font installed and validated: {meta['name']} ({len(data)} bytes)")
            return {
                "success": True,
                "font_id": font_id,
                "name": meta["name"],
                "filename": fname,
                "family": meta.get("family", meta["name"]),
                "static_url": f"/static/fonts/{fname}",
                "message": f"{meta['name']} downloaded and verified successfully."
            }
        except Exception as e:
            asset_dest.unlink(missing_ok=True)
            static_dest.unlink(missing_ok=True)
            logger.app(f"Failed to install font {meta['name']}: {e}", level="error")
            return {"success": False, "error": f"Download failed: {str(e)}"}

    def install_all_fonts(self) -> Dict[str, Any]:
        """Install all available creator fonts."""
        results = []
        for fid in FONT_CATALOG:
            res = self.install_font(fid)
            results.append(res)
        success_count = sum(1 for r in results if r.get("success"))
        return {
            "success": True,
            "installed_count": success_count,
            "total_count": len(FONT_CATALOG),
            "results": results
        }

    def upload_custom_font(self, file_storage) -> Dict[str, Any]:
        """Upload a custom TTF or OTF font file."""
        if not file_storage or not file_storage.filename:
            return {"success": False, "error": "No file uploaded"}

        raw_name = Path(file_storage.filename).name
        ext = raw_name.split(".")[-1].lower() if "." in raw_name else ""
        if ext not in ("ttf", "otf"):
            return {"success": False, "error": "Only .ttf and .otf font files are supported"}

        # Sanitize filename
        clean_stem = "".join(c for c in Path(raw_name).stem if c.isalnum() or c in ("-", "_")).strip() or "CustomFont"
        clean_filename = f"{clean_stem}.{ext}"

        asset_dest = self.font_dir / clean_filename
        static_dest = STATIC_FONT_DIR / clean_filename

        try:
            file_storage.save(str(asset_dest))
            shutil.copy2(asset_dest, static_dest)

            if not self._validate_font_file(asset_dest):
                asset_dest.unlink(missing_ok=True)
                static_dest.unlink(missing_ok=True)
                return {"success": False, "error": "Invalid font file: genuine TTF/OTF magic header missing"}

            font_family_name = clean_stem.replace("-", " ").replace("_", " ").title()
            font_id = clean_stem.lower().replace("-", "").replace("_", "")

            # Register into runtime catalog
            FONT_CATALOG[font_id] = {
                "id": font_id,
                "family": font_family_name,
                "name": f"{font_family_name} (Custom)",
                "filename": clean_filename,
                "format": ext.upper(),
                "category": "Custom Uploaded",
                "license": "Custom / User Provided",
                "recommended_for": "User custom presets",
                "url": None,
                "sample_text": "Custom Typography 123",
                "sample_text_hi": "कस्टम फॉन्ट 123",
                "estimated_bytes": asset_dest.stat().st_size
            }

            return {
                "success": True,
                "font_id": font_id,
                "name": font_family_name,
                "filename": clean_filename,
                "family": font_family_name,
                "static_url": f"/static/fonts/{clean_filename}",
                "message": f"Font {clean_filename} uploaded and verified successfully"
            }
        except Exception as e:
            asset_dest.unlink(missing_ok=True)
            static_dest.unlink(missing_ok=True)
            return {"success": False, "error": f"Font upload failed: {str(e)}"}

    def delete_font(self, font_id: str) -> Dict[str, Any]:
        """Delete a font from both static and asset directories."""
        if font_id not in FONT_CATALOG:
            # Try by filename
            matched_id = None
            for fid, meta in FONT_CATALOG.items():
                if meta["filename"].lower() == font_id.lower() or meta["name"].lower() == font_id.lower():
                    matched_id = fid
                    break
            if matched_id:
                font_id = matched_id
            else:
                return {"success": False, "error": f"Font {font_id} not found in catalog"}

        meta = FONT_CATALOG[font_id]
        fname = meta["filename"]
        asset_dest = self.font_dir / fname
        static_dest = STATIC_FONT_DIR / fname

        deleted = False
        if asset_dest.exists():
            asset_dest.unlink(missing_ok=True)
            deleted = True
        if static_dest.exists():
            static_dest.unlink(missing_ok=True)
            deleted = True

        return {
            "success": True,
            "font_id": font_id,
            "name": meta["name"],
            "message": f"{meta['name']} deleted from server storage." if deleted else f"{meta['name']} was not on disk."
        }

    def _validate_font_file(self, path: Path) -> bool:
        """Validate that a font file has genuine TrueType/OpenType magic headers."""
        if not path.exists() or path.stat().st_size < 1024:
            return False
        try:
            with open(path, "rb") as f:
                header = f.read(4)
                # TrueType 1.0 (0x00010000), OpenType ('OTTO'), TrueType Collections ('ttcf'), or 'true'
                return header in (b"\x00\x01\x00\x00", b"OTTO", b"ttcf", b"true")
        except Exception:
            return False

    def get_diagnostics(self) -> Dict[str, Any]:
        """Inspect directory and report font health for Diagnostics."""
        ttf_files = list(self.font_dir.glob("*.ttf")) + list(self.font_dir.glob("*.otf"))
        valid_fonts = [f for f in ttf_files if self._validate_font_file(f)]
        has_devanagari = any("devanagari" in f.name.lower() or "noto" in f.name.lower() or "hind" in f.name.lower() or "khand" in f.name.lower() for f in valid_fonts)
        font_names = [f.stem.replace("-", " ") for f in valid_fonts]

        return {
            "count": len(valid_fonts),
            "total_catalog": len(FONT_CATALOG),
            "is_operational": len(valid_fonts) > 0,
            "has_devanagari": has_devanagari,
            "fonts": font_names,
            "directory": str(self.font_dir)
        }


font_manager = FontManager()
