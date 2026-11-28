/**
 * UpClip Studio — Caption Studio Engine (Step 3)
 * Features:
 * - Clean Initial State: No preset auto-selected on load; playback controls, timeline & caption overlay
 *   are strictly hidden until video is imported.
 * - Video Import: Local instant preview + background upload to /upload/video to retrieve server filename.
 * - Working Caption Import: Supports .srt, .vtt, .json via POST /api/caption-studio/import.
 * - AI Auto-Caption Modal: Supports Hinglish (transliteration: Hindi in English script e.g. "vah kutta hai"),
 *   Hindi (Devanagari), and English with Whisper AI integration.
 * - 12 High-Retention Creator Grade Presets: Hormozi, MrBeast, Ali Abdaal, Neon Cyberpunk, Vox Yellow, etc.
 * - Working Video Export Modal: Resolution, FPS, MP4 format, FFmpeg burned caption render & direct download.
 * - Full Undo & Redo System: Stack history with Ctrl+Z / Ctrl+Y shortcuts and topbar button states.
 * - Live Karaoke Caption Sync: Synchronized highlight on video timeupdate.
 */

(function () {
    'use strict';

    // =========================================================================
    // 1. STATE DEFINITION
    // =========================================================================
    const state = {
        videoLoaded: false,
        videoElement: null,
        serverFilename: '',
        projectId: '',
        captions: [],
        activeCategory: 'all',
        activePresetId: null, // Clean initial state: no preset selected until chosen
        activeViewMode: 'presets_styling', // 'presets_styling' | 'transcript_editor'
        activeSegmentIdx: -1,
        fontsCatalog: [],
        activeFontFilter: 'all',
        fontSearchQuery: '',
        viralEnhancements: {
            watermark: {
                enabled: false,
                image_path: '',
                image_url: '',
                text: '',
                position: 'top_right',
                scale_pct: 16,
                opacity: 80
            },
            outro_cta: {
                enabled: false,
                channel_name: 'UpClip Creator',
                handle: '@creator',
                avatar_path: '',
                avatar_url: '',
                duration: 4
            },
            sfx: {
                enabled: false,
                sound_type: 'whoosh',
                trigger_cue: 'major',
                volume: 70
            }
        }
    };

    const activeStyle = {
        fontFamily: 'Montserrat',
        accentFontFamily: 'Montserrat',
        fontWeight: '800',
        fontSize: 42,
        isItalic: false,
        isUppercase: true,
        letterSpacing: 0,
        lineHeight: 1.2,
        visualHierarchy: false, // 2-line visual hierarchy (line 1 setup 75%, line 2 punch 100%)

        // Location & Anchor
        quickAnchor: 'bottom', // 'top' | 'middle' | 'bottom' | 'custom'
        posYPercent: 82,
        posXPercent: 50,
        tiltRotation: 0, // -25deg to +25deg
        maxLines: '2', // '1' | '2' | '3' | 'auto'
        textAlign: 'center',  // left | center | right
        scale: 100,

        // Colors & Highlights
        textColor: '#FFFFFF',
        activeWordColor: '#10B981',
        inactiveWordColor: '#9CA3AF',
        inactiveWordOpacity: 100, // 0 to 100%
        textOpacity: 100,
        textCase: 'uppercase', // uppercase | capitalize | normal

        // Multi-Color Gradient Fill
        gradientEnabled: false,
        gradStartColor: '#F59E0B',
        gradEndColor: '#EF4444',
        gradAngle: 90,

        // Border & Stroke
        strokeEnabled: true,
        strokeColor: '#000000',
        strokeWidth: 3,

        // Shadow & Glow
        shadowEnabled: true,
        shadowColor: '#000000',
        shadowX: 0,
        shadowY: 3,
        shadowBlur: 8,
        glowEnabled: false,
        glowColor: '#10B981',
        glowBlur: 14,
        glowSpread: 4,

        // 3D Extrusion Shadow
        threeDShadowEnabled: false,
        threeDDepth: 4,
        threeDColor: '#000000',

        // Word Pill Background Accent
        wordPillEnabled: false,
        wordPillColor: '#10B981',
        wordPillRadius: 8,
        wordPillPaddingX: 12,
        wordPillPaddingY: 4,

        // Full Line Background Box
        bgMode: 'none', // none | solid | semi | highlight
        bgColor: '#000000',
        bgOpacity: 0,
        bgPadding: 10,
        bgRadius: 8,

        // Animation Controls
        animation: 'popInSpring', // popInSpring, glowPulse, slideUpStagger, zoomSlam, flip3DRotation, letterStagger, elasticBounce, typeWriter, waveFloat, shakeImpact, color_karaoke, none
        animDuration: 0.35, // 0.15s to 1.5s
        animEasing: 'spring', // spring, ease-out, linear
    };

    // =========================================================================
    // 2. UNDO & REDO STACK
    // =========================================================================
    const undoStack = [];
    const redoStack = [];
    const MAX_HISTORY = 40;
    let isPerformingUndoRedo = false;

    function pushHistory() {
        if (isPerformingUndoRedo) return;
        undoStack.push({
            style: JSON.parse(JSON.stringify(activeStyle)),
            captions: JSON.parse(JSON.stringify(state.captions || [])),
            presetId: state.activePresetId,
        });
        if (undoStack.length > MAX_HISTORY) {
            undoStack.shift();
        }
        redoStack.length = 0; // Clear redo on new action
        updateUndoRedoButtonUI();
        if (typeof debouncedSaveCaptionState === 'function') {
            debouncedSaveCaptionState();
        }
    }

    function undo() {
        if (undoStack.length === 0) return;
        isPerformingUndoRedo = true;
        redoStack.push({
            style: JSON.parse(JSON.stringify(activeStyle)),
            captions: JSON.parse(JSON.stringify(state.captions || [])),
            presetId: state.activePresetId,
        });

        const prevState = undoStack.pop();
        Object.assign(activeStyle, prevState.style);
        state.captions = prevState.captions;
        state.activePresetId = prevState.presetId;

        applyStyleToControls(activeStyle);
        updatePresetCardActiveUI();
        updateLiveCaptionOverlay();
        updateUndoRedoButtonUI();
        isPerformingUndoRedo = false;
        showToast('Undone', 'info', 1000);
        if (typeof debouncedSaveCaptionState === 'function') {
            debouncedSaveCaptionState();
        }
    }

    function redo() {
        if (redoStack.length === 0) return;
        isPerformingUndoRedo = true;
        undoStack.push({
            style: JSON.parse(JSON.stringify(activeStyle)),
            captions: JSON.parse(JSON.stringify(state.captions || [])),
            presetId: state.activePresetId,
        });

        const nextState = redoStack.pop();
        Object.assign(activeStyle, nextState.style);
        state.captions = nextState.captions;
        state.activePresetId = nextState.presetId;

        applyStyleToControls(activeStyle);
        updatePresetCardActiveUI();
        updateLiveCaptionOverlay();
        updateUndoRedoButtonUI();
        isPerformingUndoRedo = false;
        showToast('Redone', 'info', 1000);
        if (typeof debouncedSaveCaptionState === 'function') {
            debouncedSaveCaptionState();
        }
    }

    function updateUndoRedoButtonUI() {
        if (el.undoBtn) {
            if (undoStack.length > 0) {
                el.undoBtn.classList.add('can-undo');
                el.undoBtn.removeAttribute('disabled');
            } else {
                el.undoBtn.classList.remove('can-undo');
                el.undoBtn.setAttribute('disabled', 'true');
            }
        }
        if (el.redoBtn) {
            if (redoStack.length > 0) {
                el.redoBtn.classList.add('can-redo');
                el.redoBtn.removeAttribute('disabled');
            } else {
                el.redoBtn.classList.remove('can-redo');
                el.redoBtn.setAttribute('disabled', 'true');
            }
        }
    }

    // =========================================================================
    // 3. ULTRA HIGH-QUALITY CINEMATIC MASTER & CREATOR GRADE PRESETS (ALL 50 PRESETS)
    // =========================================================================
    const PRESETS = (typeof window !== 'undefined' && Array.isArray(window.CAPTION_50_PRESETS)) ? window.CAPTION_50_PRESETS : [
        {
                "id": "cinematic_creator",
                "name": "Cinematic Creator",
                "category": "cinematic master",
                "description": "Bold condensed uppercase with Ice Blue glow and 2-line visual hierarchy.",
                "platform": "Cinematic Master",
                "tagClass": "tag-cinematic",
                "previewWord1": "BHAI SCOUT KIA",
                "previewWord2": "ROYA HOGA",
                "style": {
                        "fontFamily": "Anton",
                        "fontWeight": "900",
                        "fontSize": 42,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#80D8FF",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#001830",
                        "strokeWidth": 2.5,
                        "shadowEnabled": true,
                        "shadowColor": "#001428",
                        "shadowBlur": 8.0,
                        "shadowY": 3.0,
                        "glowEnabled": true,
                        "glowColor": "#0088FF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "pop_in",
                        "position": "center",
                        "twoLineHierarchy": true
                }
        },
        {
                "id": "cinematic_minimal_hindi",
                "name": "Cinematic Minimal (Devanagari)",
                "category": "cinematic master",
                "description": "Elegant Hindi Devanagari typography, pure white, center-aligned, minimal soft shadow.",
                "platform": "Cinematic Master",
                "tagClass": "tag-minimal",
                "previewWord1": "\u0909\u0938\u0915\u0947 \u0906\u0938\u092a\u093e\u0938",
                "previewWord2": "\u0915\u0947 \u0932\u094b\u0917",
                "style": {
                        "fontFamily": "Noto Sans Devanagari",
                        "fontWeight": "600",
                        "fontSize": 34,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.0,
                        "shadowY": 1.5,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "smooth_fade",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "bold_keyword_yellow",
                "name": "Bold Keyword Highlight",
                "category": "cinematic master",
                "description": "Main keyword in bright yellow with white supporting text, large bold condensed font.",
                "platform": "Cinematic Master",
                "tagClass": "tag-viral",
                "previewWord1": "AGAR",
                "previewWord2": "US DIN",
                "style": {
                        "fontFamily": "Anton",
                        "fontWeight": "900",
                        "fontSize": 46,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FFEA00",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 3.0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 3.0,
                        "glowEnabled": true,
                        "glowColor": "#FFEA00",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "zoom_in",
                        "position": "bottom",
                        "twoLineHierarchy": true
                }
        },
        {
                "id": "modern_kinetic_cyan",
                "name": "Modern Kinetic Typography",
                "category": "cinematic master",
                "description": "White + electric cyan/turquoise, modern bold sans-serif, dynamic composition.",
                "platform": "Cinematic Master",
                "tagClass": "tag-podcast",
                "previewWord1": "with something",
                "previewWord2": "predictable",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#00F0FF",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 2.0,
                        "glowEnabled": true,
                        "glowColor": "#00E5FF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "word_reveal",
                        "position": "center",
                        "twoLineHierarchy": true
                }
        },
        {
                "id": "editorial_layered",
                "name": "Editorial Layered Typography",
                "category": "cinematic master",
                "description": "Cream lowercase typography with combination of bold sans and elegant serif italic.",
                "platform": "Cinematic Master",
                "tagClass": "tag-minimal",
                "previewWord1": "paaji ch dekho",
                "previewWord2": "is",
                "style": {
                        "fontFamily": "Playfair Display",
                        "fontWeight": "700",
                        "fontSize": 42,
                        "textColor": "#FDF6E9",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "normal",
                        "isItalic": true,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 5.0,
                        "shadowY": 2.5,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "slide_up",
                        "position": "center",
                        "twoLineHierarchy": true
                }
        },
        {
                "id": "boxed",
                "name": "Boxed",
                "category": "card & aesthetic",
                "description": "White words on a rounded black card. Reads on any background.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "morning",
                "previewWord2": "matcha routine.",
                "style": {
                        "fontFamily": "Inter",
                        "fontWeight": "700",
                        "fontSize": 36,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FACC15",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 3.0,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FACC15",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#000000",
                        "animation": "smooth_fade",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "subtitle",
                "name": "Subtitle",
                "category": "card & aesthetic",
                "description": "Classic subtitles on a dark box. Calm, and easy to read for long videos.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "morning",
                "previewWord2": "matcha routine.",
                "style": {
                        "fontFamily": "Inter",
                        "fontWeight": "600",
                        "fontSize": 34,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FEF08A",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.0,
                        "shadowY": 1.5,
                        "glowEnabled": false,
                        "glowColor": "#FEF08A",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "semi",
                        "bgColor": "#000000",
                        "animation": "smooth_fade",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "highlight",
                "name": "Highlight",
                "category": "card & aesthetic",
                "description": "The spoken word sits on a tilted colour pill.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": true,
                        "tiltAngle": -2.0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 1.5,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 3.0,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": true,
                        "wordBoxColor": "#7C3AED",
                        "wordBoxRadius": 8,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "active_word_pill",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "comic",
                "name": "Comic",
                "category": "card & aesthetic",
                "description": "Black on a tilted yellow panel with a hard shadow.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Arial Black",
                        "fontWeight": "900",
                        "fontSize": 36,
                        "textColor": "#000000",
                        "activeWordColor": "#000000",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": true,
                        "tiltAngle": -1.5,
                        "threeDShadow": true,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 2.5,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2,
                        "shadowY": 4.0,
                        "glowEnabled": false,
                        "glowColor": "#000000",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#FDE047",
                        "animation": "soft_pop",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "terminal",
                "name": "Terminal",
                "category": "card & aesthetic",
                "description": "Mono on a dark strip, typed on. Tech.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-tech",
                "previewWord1": "> morning",
                "previewWord2": "match",
                "style": {
                        "fontFamily": "JetBrains Mono",
                        "fontWeight": "600",
                        "fontSize": 32,
                        "textColor": "#E2E8F0",
                        "activeWordColor": "#4ADE80",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.0,
                        "shadowY": 1.5,
                        "glowEnabled": false,
                        "glowColor": "#4ADE80",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#0F172A",
                        "animation": "typewriter",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "soft_glass",
                "name": "Soft glass",
                "category": "card & aesthetic",
                "description": "Sans on a see-through pill. Clean, modern.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "morning",
                "previewWord2": "matcha routine.",
                "style": {
                        "fontFamily": "Inter",
                        "fontWeight": "600",
                        "fontSize": 34,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "glass",
                        "bgColor": "#FFFFFF",
                        "animation": "smooth_fade",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "magazine",
                "name": "Magazine",
                "category": "card & aesthetic",
                "description": "Fashion caps on a black band, italic.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-minimal",
                "previewWord1": "morning",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Playfair Display",
                        "fontWeight": "700",
                        "fontSize": 35,
                        "textColor": "#F8FAFC",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "normal",
                        "isItalic": true,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.0,
                        "shadowY": 1.0,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#000000",
                        "animation": "sentence_fade",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "highlighter",
                "name": "Highlighter",
                "category": "card & aesthetic",
                "description": "A highlighter swipes the key word. Tips, explainers.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "morning",
                "previewWord2": "matcha routine.",
                "style": {
                        "fontFamily": "Inter",
                        "fontWeight": "700",
                        "fontSize": 36,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#000000",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 1.5,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.5,
                        "shadowY": 1.5,
                        "glowEnabled": false,
                        "glowColor": "#000000",
                        "wordBox": true,
                        "wordBoxColor": "#FACC15",
                        "wordBoxRadius": 4,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "word_highlight",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "paper",
                "name": "Paper",
                "category": "card & aesthetic",
                "description": "Typewriter on torn paper, typed on. Stories, journals.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-minimal",
                "previewWord1": "morning",
                "previewWord2": "matc",
                "style": {
                        "fontFamily": "Courier New",
                        "fontWeight": "700",
                        "fontSize": 33,
                        "textColor": "#1F2937",
                        "activeWordColor": "#111827",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": true,
                        "tiltAngle": -1.0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 2.5,
                        "glowEnabled": false,
                        "glowColor": "#111827",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#F3EDE2",
                        "animation": "typewriter",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "label",
                "name": "Label",
                "category": "card & aesthetic",
                "description": "Mono caps on a white label. Minimal, polished.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "JetBrains Mono",
                        "fontWeight": "800",
                        "fontSize": 34,
                        "textColor": "#000000",
                        "activeWordColor": "#000000",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 3.0,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#000000",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "solid",
                        "bgColor": "#FFFFFF",
                        "animation": "color_karaoke",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "sticker",
                "name": "Sticker",
                "category": "card & aesthetic",
                "description": "Rounded words on a white sticker, the key word on colour.",
                "platform": "Card & Aesthetic",
                "tagClass": "tag-aesthetic",
                "previewWord1": "morning",
                "previewWord2": "matcha routine.",
                "style": {
                        "fontFamily": "Poppins",
                        "fontWeight": "700",
                        "fontSize": 34,
                        "textColor": "#0F172A",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": false,
                        "strokeColor": "#000000",
                        "strokeWidth": 0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 2.5,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": true,
                        "wordBoxColor": "#FB7185",
                        "wordBoxRadius": 14,
                        "bgMode": "solid",
                        "bgColor": "#FFFFFF",
                        "animation": "active_word_pill",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "bold_pop",
                "name": "Bold pop",
                "category": "loud captions",
                "description": "Heavy white caps, black outline, the spoken word pops in yellow.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Arial Black",
                        "fontWeight": "900",
                        "fontSize": 40,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FACC15",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 3.5,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 3.0,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FACC15",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "soft_pop",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "karaoke",
                "name": "Karaoke",
                "category": "loud captions",
                "description": "The whole line shows; words fill with colour as they're said.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FACC15",
                        "textCase": "normal",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 2.5,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.5,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FACC15",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "color_karaoke",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "typewriter",
                "name": "Typewriter",
                "category": "loud captions",
                "description": "Words appear one by one, as they're said.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FACC15",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 3.0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2.5,
                        "shadowY": 2.0,
                        "glowEnabled": false,
                        "glowColor": "#FACC15",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "typewriter",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "one_word",
                "name": "One word",
                "category": "loud captions",
                "description": "One huge word at a time, punched in. High energy.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MATCHA",
                "previewWord2": "",
                "style": {
                        "fontFamily": "Anton",
                        "fontWeight": "900",
                        "fontSize": 58,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FFFFFF",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 4.0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 3.0,
                        "glowEnabled": false,
                        "glowColor": "#FFFFFF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "emphasis_scale",
                        "position": "center",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "neon",
                "name": "Neon",
                "category": "loud captions",
                "description": "Geometric caps with a coloured glow on the spoken word.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#00F5FF",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 2.0,
                        "shadowEnabled": true,
                        "shadowColor": "#00F5FF",
                        "shadowBlur": 16.0,
                        "shadowY": 1,
                        "glowEnabled": true,
                        "glowColor": "#00F5FF",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "color_karaoke",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "pop_3d",
                "name": "3D pop",
                "category": "loud captions",
                "description": "Chunky caps with a stacked 3D shadow; the spoken word jumps.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Arial Black",
                        "fontWeight": "900",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FACC15",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": true,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 3.0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 2,
                        "shadowY": 5.0,
                        "glowEnabled": false,
                        "glowColor": "#FACC15",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "emphasis_scale",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "gradient",
                "name": "Gradient",
                "category": "loud captions",
                "description": "Bold caps; the spoken word glows in a sunset gradient.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Montserrat",
                        "fontWeight": "800",
                        "fontSize": 38,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FB923C",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 2.8,
                        "shadowEnabled": true,
                        "shadowColor": "#F43F5E",
                        "shadowBlur": 10.0,
                        "shadowY": 2.0,
                        "glowEnabled": true,
                        "glowColor": "#FB923C",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "soft_pop",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        },
        {
                "id": "beast",
                "name": "Beast",
                "category": "loud captions",
                "description": "Huge condensed caps in three colours, punched in. Maximum energy.",
                "platform": "Loud Captions",
                "tagClass": "tag-viral",
                "previewWord1": "MORNING",
                "previewWord2": "MATCHA",
                "style": {
                        "fontFamily": "Anton",
                        "fontWeight": "900",
                        "fontSize": 48,
                        "textColor": "#FFFFFF",
                        "activeWordColor": "#FDE047",
                        "textCase": "uppercase",
                        "isItalic": false,
                        "isTilted": false,
                        "tiltAngle": 0,
                        "threeDShadow": false,
                        "strokeEnabled": true,
                        "strokeColor": "#000000",
                        "strokeWidth": 4.0,
                        "shadowEnabled": true,
                        "shadowColor": "#000000",
                        "shadowBlur": 4.0,
                        "shadowY": 3.0,
                        "glowEnabled": false,
                        "glowColor": "#FDE047",
                        "wordBox": false,
                        "wordBoxColor": "#4F46E5",
                        "wordBoxRadius": 6,
                        "bgMode": "none",
                        "bgColor": "#000000",
                        "animation": "emphasis_scale",
                        "position": "bottom",
                        "twoLineHierarchy": false
                }
        }
];

    // DOM Elements Cache
    let el = {};

    // =========================================================================
    // 4. INITIALIZATION
    // =========================================================================
    document.addEventListener('DOMContentLoaded', () => {
        cacheDomElements();
        initSidebar();
        initTopBarActions();
        initVideoDropZone();
        initBottomTransportControls();
        initPresetsColumn();
        initSettingsAccordions();
        initSettingsFormSync();
        initCaptionImport();
        initGenerateCaptionsModal();
        initTranscriptEditorSystem();
        initCustomPresetsSystem();
        initExportModal();
        initUndoRedo();
        initViralEnhancements();
        initPreloadData();

        // Enforce clean initial state:
        // Do NOT select any preset card by default.
        applyStyleToControls(activeStyle);
        updatePresetCardActiveUI();

        // Ensure caption overlay and transport remain hidden until video is loaded
        if (!state.videoLoaded) {
            if (el.captionOverlayContainer) el.captionOverlayContainer.style.display = 'none';
            if (el.videoBottomTransport) el.videoBottomTransport.style.display = 'none';
        }

        if (window.lucide) {
            window.lucide.createIcons();
        }
    });

    function cacheDomElements() {
        el = {
            appSidebar: document.getElementById('appSidebar'),
            sidebarToggle: document.getElementById('sidebarToggle'),
            undoBtn: document.getElementById('undoBtn'),
            redoBtn: document.getElementById('redoBtn'),
            importVideoTopBtn: document.getElementById('importVideoTopBtn'),
            importCaptionsTopBtn: document.getElementById('importCaptionsTopBtn'),
            generateCaptionsTopBtn: document.getElementById('generateCaptionsTopBtn'),
            exportVideoTopBtn: document.getElementById('exportVideoTopBtn'),
            videoFileInput: document.getElementById('videoFileInput'),
            captionFileInput: document.getElementById('captionFileInput'),
            videoDropZone: document.getElementById('videoDropZone'),
            captionVideo: document.getElementById('captionVideo'),
            mobilePhoneFrame: document.getElementById('mobilePhoneFrame'),
            captionOverlayContainer: document.getElementById('captionOverlayContainer'),
            captionDragBox: document.getElementById('captionDragBox'),
            videoBottomTransport: document.getElementById('videoBottomTransport'),
            videoTimelineWrap: document.getElementById('videoTimelineWrap'),
            videoProgressBar: document.getElementById('videoProgressBar'),
            videoProgressFill: document.getElementById('videoProgressFill'),
            videoProgressThumb: document.getElementById('videoProgressThumb'),
            currentTimeDisplay: document.getElementById('currentTimeDisplay'),
            durationTimeDisplay: document.getElementById('durationTimeDisplay'),
            btnSeekLeft: document.getElementById('btnSeekLeft'),
            btnPlayPause: document.getElementById('btnPlayPause'),
            btnSeekRight: document.getElementById('btnSeekRight'),
            btnToggleMute: document.getElementById('btnToggleMute'),
            playPauseIcon: document.getElementById('playPauseIcon'),
            muteIcon: document.getElementById('muteIcon'),
            presetFilterPills: document.getElementById('presetFilterPills'),
            presetsGrid: document.getElementById('presetsGrid'),
            savePresetBtn: document.getElementById('savePresetBtn'),
            myPresetsBtn: document.getElementById('myPresetsBtn'),
            resetStyleBtn: document.getElementById('resetStyleBtn'),
            captionContextData: document.getElementById('captionContextData'),
            toastContainer: document.getElementById('toastContainer'),

            // Transcript Editor Elements
            colPresets: document.getElementById('colPresets'),
            colSettings: document.getElementById('colSettings'),
            colTranscriptEditor: document.getElementById('colTranscriptEditor'),
            openTranscriptFromPresetsBtn: document.getElementById('openTranscriptFromPresetsBtn'),
            openTranscriptFromSettingsBtn: document.getElementById('openTranscriptFromSettingsBtn'),
            backToPresetsBtn: document.getElementById('backToPresetsBtn'),
            transcriptCountBadge: document.getElementById('transcriptCountBadge'),
            toggleSearchReplaceBtn: document.getElementById('toggleSearchReplaceBtn'),
            transcriptSearchReplaceBar: document.getElementById('transcriptSearchReplaceBar'),
            transcriptFindInput: document.getElementById('transcriptFindInput'),
            transcriptReplaceInput: document.getElementById('transcriptReplaceInput'),
            transcriptSearchCountPill: document.getElementById('transcriptSearchCountPill'),
            replaceNextBtn: document.getElementById('replaceNextBtn'),
            replaceAllBtn: document.getElementById('replaceAllBtn'),
            closeSearchBarBtn: document.getElementById('closeSearchBarBtn'),
            transcriptGenProgressPanel: document.getElementById('transcriptGenProgressPanel'),
            transcriptGenTitle: document.getElementById('transcriptGenTitle'),
            transcriptGenSubtitle: document.getElementById('transcriptGenSubtitle'),
            transcriptGenProgressBar: document.getElementById('transcriptGenProgressBar'),
            transcriptGenStatusText: document.getElementById('transcriptGenStatusText'),
            transcriptEmptyState: document.getElementById('transcriptEmptyState'),
            transcriptCardsContainer: document.getElementById('transcriptCardsContainer'),
            addTranscriptLineBtn: document.getElementById('addTranscriptLineBtn'),
            emptyGenCaptionsBtn: document.getElementById('emptyGenCaptionsBtn'),
            emptyImportCaptionsBtn: document.getElementById('emptyImportCaptionsBtn'),
            transcriptRegenBtn: document.getElementById('transcriptRegenBtn'),
            transcriptExportSrtBtn: document.getElementById('transcriptExportSrtBtn'),

            // Modals
            generateCaptionsModal: document.getElementById('generateCaptionsModal'),
            generateModalCloseBtn: document.getElementById('generateModalCloseBtn'),
            genLanguageSelect: document.getElementById('genLanguageSelect'),
            genStyleSelect: document.getElementById('genStyleSelect'),
            genModelSelect: document.getElementById('genModelSelect'),
            genProgressPanel: document.getElementById('genProgressPanel'),
            genProgressStatus: document.getElementById('genProgressStatus'),
            genReadyPanel: document.getElementById('genReadyPanel'),
            genReadyCountText: document.getElementById('genReadyCountText'),
            genPreviewBox: document.getElementById('genPreviewBox'),
            genCancelBtn: document.getElementById('genCancelBtn'),
            genStartBtn: document.getElementById('genStartBtn'),
            genApplyBtn: document.getElementById('genApplyBtn'),

            savePresetModal: document.getElementById('savePresetModal'),
            savePresetCloseBtn: document.getElementById('savePresetCloseBtn'),
            presetNameInput: document.getElementById('presetNameInput'),
            presetSaveSummary: document.getElementById('presetSaveSummary'),
            savePresetCancelBtn: document.getElementById('savePresetCancelBtn'),
            savePresetConfirmBtn: document.getElementById('savePresetConfirmBtn'),

            myPresetsModal: document.getElementById('myPresetsModal'),
            myPresetsCloseBtn: document.getElementById('myPresetsCloseBtn'),
            myPresetsList: document.getElementById('myPresetsList'),
            myPresetsDismissBtn: document.getElementById('myPresetsDismissBtn'),

            exportVideoModal: document.getElementById('exportVideoModal'),
            exportModalCloseBtn: document.getElementById('exportModalCloseBtn'),
            exportResolutionSelect: document.getElementById('exportResolutionSelect'),
            exportFpsSelect: document.getElementById('exportFpsSelect'),
            exportFormatSelect: document.getElementById('exportFormatSelect'),
            exportProgressPanel: document.getElementById('exportProgressPanel'),
            exportProgressSpinner: document.getElementById('exportProgressSpinner'),
            exportProgressBar: document.getElementById('exportProgressBar'),
            exportStatusText: document.getElementById('exportStatusText'),
            exportSrtOnlyBtn: document.getElementById('exportSrtOnlyBtn'),
            exportVttOnlyBtn: document.getElementById('exportVttOnlyBtn'),
            exportJsonOnlyBtn: document.getElementById('exportJsonOnlyBtn'),
            exportCancelBtn: document.getElementById('exportCancelBtn'),
            exportStartRenderBtn: document.getElementById('exportStartRenderBtn'),
            exportDownloadLinkBtn: document.getElementById('exportDownloadLinkBtn'),

            // Settings Form Inputs
            // Phase 3 Typography Controls
            fontFamilySelect: document.getElementById('fontFamilySelect'),
            accentFontFamilySelect: document.getElementById('accentFontFamilySelect'),
            italicToggle: document.getElementById('italicToggle'),
            uppercaseToggle: document.getElementById('uppercaseToggle'),
            visualHierarchyToggle: document.getElementById('visualHierarchyToggle'),
            posCustomBtn: document.getElementById('posCustomBtn'),
            captionTiltRange: document.getElementById('captionTiltRange'),
            captionTiltDisplay: document.getElementById('captionTiltDisplay'),
            maxLinesSelect: document.getElementById('maxLinesSelect'),
            inactiveWordColorPicker: document.getElementById('inactiveWordColorPicker'),
            inactiveWordColorHex: document.getElementById('inactiveWordColorHex'),
            inactiveWordOpacityRange: document.getElementById('inactiveWordOpacityRange'),
            inactiveWordOpacityDisplay: document.getElementById('inactiveWordOpacityDisplay'),
            gradientFillToggle: document.getElementById('gradientFillToggle'),
            gradientControlsGroup: document.getElementById('gradientControlsGroup'),
            gradStartColorPicker: document.getElementById('gradStartColorPicker'),
            gradEndColorPicker: document.getElementById('gradEndColorPicker'),
            gradAngleRange: document.getElementById('gradAngleRange'),
            gradAngleDisplay: document.getElementById('gradAngleDisplay'),
            strokeToggle: document.getElementById('strokeToggle'),
            shadowXRange: document.getElementById('shadowXRange'),
            shadowXDisplay: document.getElementById('shadowXDisplay'),
            glowBlurRange: document.getElementById('glowBlurRange'),
            glowBlurDisplay: document.getElementById('glowBlurDisplay'),
            glowSpreadRange: document.getElementById('glowSpreadRange'),
            glowSpreadDisplay: document.getElementById('glowSpreadDisplay'),
            threeDShadowToggle: document.getElementById('threeDShadowToggle'),
            threeDShadowControls: document.getElementById('threeDShadowControls'),
            threeDDepthRange: document.getElementById('threeDDepthRange'),
            threeDDepthDisplay: document.getElementById('threeDDepthDisplay'),
            threeDColorPicker: document.getElementById('threeDColorPicker'),
            wordPillToggle: document.getElementById('wordPillToggle'),
            wordPillControlsGroup: document.getElementById('wordPillControlsGroup'),
            pillRadiusRange: document.getElementById('pillRadiusRange'),
            pillRadiusDisplay: document.getElementById('pillRadiusDisplay'),
            pillPaddingXRange: document.getElementById('pillPaddingXRange'),
            pillPaddingXDisplay: document.getElementById('pillPaddingXDisplay'),
            pillPaddingYRange: document.getElementById('pillPaddingYRange'),
            pillPaddingYDisplay: document.getElementById('pillPaddingYDisplay'),
            animDurationRange: document.getElementById('animDurationRange'),
            animDurationDisplay: document.getElementById('animDurationDisplay'),
            animEasingSelect: document.getElementById('animEasingSelect'),
            fontWeightSelect: document.getElementById('fontWeightSelect'),
            fontSizeRange: document.getElementById('fontSizeRange'),
            fontSizeDisplay: document.getElementById('fontSizeDisplay'),
            fontSizeDecBtn: document.getElementById('fontSizeDecBtn'),
            fontSizeIncBtn: document.getElementById('fontSizeIncBtn'),
            fontMetaBadge: document.getElementById('fontMetaBadge'),
            letterSpacingRange: document.getElementById('letterSpacingRange'),
            letterSpacingDisplay: document.getElementById('letterSpacingDisplay'),
            lineHeightRange: document.getElementById('lineHeightRange'),
            lineHeightDisplay: document.getElementById('lineHeightDisplay'),
            posTopBtn: document.getElementById('posTopBtn'),
            posMiddleBtn: document.getElementById('posMiddleBtn'),
            posBottomBtn: document.getElementById('posBottomBtn'),
            alignLeftBtn: document.getElementById('alignLeftBtn'),
            alignCenterBtn: document.getElementById('alignCenterBtn'),
            alignRightBtn: document.getElementById('alignRightBtn'),
            posYPercentRange: document.getElementById('posYPercentRange'),
            posYPercentDisplay: document.getElementById('posYPercentDisplay'),
            posXPercentRange: document.getElementById('posXPercentRange'),
            posXPercentDisplay: document.getElementById('posXPercentDisplay'),
            captionScaleSlider: document.getElementById('captionScaleSlider'),
            captionScaleDisplay: document.getElementById('captionScaleDisplay'),
            textColorPicker: document.getElementById('textColorPicker'),
            textColorHex: document.getElementById('textColorHex'),
            activeWordColorPicker: document.getElementById('activeWordColorPicker'),
            activeWordColorHex: document.getElementById('activeWordColorHex'),
            textOpacityRange: document.getElementById('textOpacityRange'),
            textOpacityDisplay: document.getElementById('textOpacityDisplay'),
            strokeColorPicker: document.getElementById('strokeColorPicker'),
            strokeColorHex: document.getElementById('strokeColorHex'),
            strokeWidthRange: document.getElementById('strokeWidthRange'),
            strokeWidthDisplay: document.getElementById('strokeWidthDisplay'),
            shadowToggle: document.getElementById('shadowToggle'),
            shadowColorPicker: document.getElementById('shadowColorPicker'),
            shadowBlurRange: document.getElementById('shadowBlurRange'),
            shadowBlurDisplay: document.getElementById('shadowBlurDisplay'),
            shadowYRange: document.getElementById('shadowYRange'),
            shadowYDisplay: document.getElementById('shadowYDisplay'),
            glowToggle: document.getElementById('glowToggle'),
            glowColorPicker: document.getElementById('glowColorPicker'),
            glowIntensityRange: document.getElementById('glowIntensityRange'),
            glowIntensityDisplay: document.getElementById('glowIntensityDisplay'),
            bgModeSelect: document.getElementById('bgModeSelect'),
            bgColorPicker: document.getElementById('bgColorPicker'),
            bgOpacityRange: document.getElementById('bgOpacityRange'),
            bgOpacityDisplay: document.getElementById('bgOpacityDisplay'),
            bgPaddingRange: document.getElementById('bgPaddingRange'),
            bgPaddingDisplay: document.getElementById('bgPaddingDisplay'),
            bgRadiusRange: document.getElementById('bgRadiusRange'),
            bgRadiusDisplay: document.getElementById('bgRadiusDisplay'),
            wordBoxColorPicker: document.getElementById('wordBoxColorPicker'),
            wordBoxColorHex: document.getElementById('wordBoxColorHex'),
            animationTypeSelect: document.getElementById('animationTypeSelect'),
            animationSpeedRange: document.getElementById('animationSpeedRange'),
            animationSpeedDisplay: document.getElementById('animationSpeedDisplay'),
            caseUpperBtn: document.getElementById('caseUpperBtn'),
            caseTitleBtn: document.getElementById('caseTitleBtn'),
            caseNormalBtn: document.getElementById('caseNormalBtn'),

            // Viral Enhancements
            watermarkPreview: document.getElementById('watermarkPreview'),
            watermarkPreviewImg: document.getElementById('watermarkPreviewImg'),
            watermarkPreviewText: document.getElementById('watermarkPreviewText'),
            watermarkToggle: document.getElementById('watermarkToggle'),
            watermarkFileInput: document.getElementById('watermarkFileInput'),
            watermarkUploadBtn: document.getElementById('watermarkUploadBtn'),
            watermarkPreviewRow: document.getElementById('watermarkPreviewRow'),
            watermarkThumbImg: document.getElementById('watermarkThumbImg'),
            watermarkRemoveBtn: document.getElementById('watermarkRemoveBtn'),
            watermarkTextInput: document.getElementById('watermarkTextInput'),
            watermarkPositionSelect: document.getElementById('watermarkPositionSelect'),
            watermarkScaleRange: document.getElementById('watermarkScaleRange'),
            watermarkScaleDisplay: document.getElementById('watermarkScaleDisplay'),
            watermarkOpacityRange: document.getElementById('watermarkOpacityRange'),
            watermarkOpacityDisplay: document.getElementById('watermarkOpacityDisplay'),

            outroCtaPreview: document.getElementById('outroCtaPreview'),
            outroAvatarLetter: document.getElementById('outroAvatarLetter'),
            outroAvatarImg: document.getElementById('outroAvatarImg'),
            outroChannelNameDisplay: document.getElementById('outroChannelNameDisplay'),
            outroHandleDisplay: document.getElementById('outroHandleDisplay'),
            outroToggle: document.getElementById('outroToggle'),
            outroChannelNameInput: document.getElementById('outroChannelNameInput'),
            outroHandleInput: document.getElementById('outroHandleInput'),
            outroDurationRange: document.getElementById('outroDurationRange'),
            outroDurationDisplay: document.getElementById('outroDurationDisplay'),

            sfxToggle: document.getElementById('sfxToggle'),
            sfxTypeSelect: document.getElementById('sfxTypeSelect'),
            sfxFreqSelect: document.getElementById('sfxFreqSelect'),
            sfxVolumeRange: document.getElementById('sfxVolumeRange'),
            sfxVolumeDisplay: document.getElementById('sfxVolumeDisplay'),
            sfxPreviewPlayBtn: document.getElementById('sfxPreviewPlayBtn'),

            captionRenderCanvas: document.getElementById('captionRenderCanvas'),
            tabTrendingPresetsBtn: document.getElementById('tabTrendingPresetsBtn'),
            tabFontManagerBtn: document.getElementById('tabFontManagerBtn') || document.getElementById('tabFontAssetManagerBtn'),
            viewTrendingPresets: document.getElementById('viewTrendingPresets'),
            viewFontManager: document.getElementById('viewFontManager') || document.getElementById('viewFontAssetManager'),
            fontsSummaryBadge: document.getElementById('fontsSummaryBadge'),
            refreshFontsStatusBtn: document.getElementById('refreshFontsStatusBtn'),
            downloadAllFontsBtn: document.getElementById('downloadAllFontsBtn'),
            uploadFontBtn: document.getElementById('uploadFontBtn'),
            fontUploadInput: document.getElementById('fontUploadInput'),
            missingFontsBanner: document.getElementById('missingFontsBanner'),
            missingFontsBannerText: document.getElementById('missingFontsBannerText'),
            bannerDownloadAllBtn: document.getElementById('bannerDownloadAllBtn'),
            fontCategoryPills: document.getElementById('fontCategoryPills'),
            fontSearchInput: document.getElementById('fontSearchInput'),
            fontsStatusList: document.getElementById('fontsStatusList'),

            // Inspector Font Availability Indicator
            fontAvailabilityIndicator: document.getElementById('fontAvailabilityIndicator'),
            fontStatusDot: document.getElementById('fontStatusDot'),
            fontStatusText: document.getElementById('fontStatusText'),
            fontMissingDownloadBtn: document.getElementById('fontMissingDownloadBtn'),
            openFontManagerFromStyleBtn: document.getElementById('openFontManagerFromStyleBtn'),
        };
    }

    // =========================================================================
    // 5. SIDEBAR COLLAPSE / EXPAND
    // =========================================================================
    function initSidebar() {
        if (!el.appSidebar || !el.sidebarToggle) return;

        const savedState = localStorage.getItem('upclip_sidebar_collapsed') || localStorage.getItem('flip_sidebar_collapsed');
        if (savedState === 'true' || savedState === '1') {
            el.appSidebar.classList.add('collapsed');
            document.documentElement.classList.add('sidebar-collapsed');
        } else {
            el.appSidebar.classList.remove('collapsed');
            document.documentElement.classList.remove('sidebar-collapsed');
        }

        el.sidebarToggle.addEventListener('click', () => {
            el.appSidebar.classList.toggle('collapsed');
            const isCollapsed = el.appSidebar.classList.contains('collapsed');
            localStorage.setItem('upclip_sidebar_collapsed', isCollapsed ? 'true' : 'false');
            localStorage.setItem('flip_sidebar_collapsed', isCollapsed ? '1' : '0');
            if (isCollapsed) {
                document.documentElement.classList.add('sidebar-collapsed');
            } else {
                document.documentElement.classList.remove('sidebar-collapsed');
            }
        });
    }

    // =========================================================================
    // 6. TOPBAR ACTIONS & UNDO / REDO HOOKS
    // =========================================================================
    function initTopBarActions() {
        if (el.importVideoTopBtn && el.videoFileInput) {
            el.importVideoTopBtn.addEventListener('click', () => el.videoFileInput.click());
        }

        if (el.importCaptionsTopBtn && el.captionFileInput) {
            el.importCaptionsTopBtn.addEventListener('click', () => {
                if (!state.videoLoaded) {
                    showToast('Please import a video first.', 'warning');
                    return;
                }
                el.captionFileInput.click();
            });
        }

        if (el.generateCaptionsTopBtn) {
            el.generateCaptionsTopBtn.addEventListener('click', () => {
                if (!state.videoLoaded) {
                    showToast('Please import a video first.', 'warning');
                    return;
                }
                if (state.captions && state.captions.length > 0) {
                    // Captions exist: Toggle between Transcript Editor and Presets/Styling
                    if (state.activeViewMode === 'transcript_editor') {
                        toggleViewMode('presets_styling');
                    } else {
                        toggleViewMode('transcript_editor');
                    }
                } else {
                    // No captions yet: open generation modal / workflow
                    openGenerateModal();
                }
            });
        }

        if (el.exportVideoTopBtn) {
            el.exportVideoTopBtn.addEventListener('click', () => {
                if (!state.videoLoaded) {
                    showToast('Please import a video first.', 'warning');
                    return;
                }
                openExportModal();
            });
        }
    }

    function initUndoRedo() {
        if (el.undoBtn) {
            el.undoBtn.addEventListener('click', undo);
        }
        if (el.redoBtn) {
            el.redoBtn.addEventListener('click', redo);
        }

        // Global Keyboard Shortcuts (Ctrl+Z / Ctrl+Y / Cmd+Z / Cmd+Shift+Z)
        window.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                if (e.shiftKey) {
                    e.preventDefault();
                    redo();
                } else {
                    e.preventDefault();
                    undo();
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
            }
        });

        updateUndoRedoButtonUI();
    }

    // =========================================================================
    // 7. VIDEO IMPORT & DRAG & DROP
    // =========================================================================
    function initVideoDropZone() {
        const dropZone = el.videoDropZone;
        const fileInput = el.videoFileInput;
        if (!dropZone || !fileInput) return;

        dropZone.addEventListener('click', () => fileInput.click());

        fileInput.addEventListener('change', (e) => {
            if (e.target.files && e.target.files[0]) {
                loadVideoFile(e.target.files[0]);
            }
        });

        ['dragenter', 'dragover'].forEach(eventName => {
            dropZone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropZone.classList.add('drag-active');
            });
        });

        ['dragleave', 'dragend'].forEach(eventName => {
            dropZone.addEventListener(eventName, (e) => {
                e.preventDefault();
                e.stopPropagation();
                dropZone.classList.remove('drag-active');
            });
        });

        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            e.stopPropagation();
            dropZone.classList.remove('drag-active');

            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                const file = e.dataTransfer.files[0];
                if (file.type.startsWith('video/') || /\.(mp4|mov|webm|m4v|mkv)$/i.test(file.name)) {
                    loadVideoFile(file);
                } else {
                    showToast('Please drop a valid video file (.mp4, .mov, .webm)', 'warning');
                }
            }
        });
    }

    function loadVideoFile(file) {
        const objectUrl = URL.createObjectURL(file);
        loadVideoSource(objectUrl, file.name);

        // Upload video file to server in background so Whisper & FFmpeg export have it on disk
        const formData = new FormData();
        formData.append('video', file);

        showToast('Processing video...', 'info', 2000);
        fetch('/upload/video', {
            method: 'POST',
            body: formData,
        })
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                state.serverFilename = res.filename;
                state.projectId = res.project_id || state.projectId || '';
                showToast(`Video ready for AI captioning: ${res.filename}`, 'success', 2500);
                if (typeof debouncedSaveCaptionState === 'function') {
                    debouncedSaveCaptionState(400);
                }
            } else {
                console.warn('Upload server warning:', res.error);
            }
        })
        .catch(err => {
            console.warn('Video background upload error:', err);
        });
    }

    function loadVideoSource(url, filename = '') {
        const video = el.captionVideo;
        const dropZone = el.videoDropZone;
        if (!video) return;

        video.src = url;
        video.style.display = 'block';
        if (dropZone) dropZone.style.display = 'none';

        state.videoLoaded = true;
        state.videoElement = video;
        if (filename && !state.serverFilename) {
            state.serverFilename = filename;
        }

        // Unhide caption overlay container and bottom transport controls strictly AFTER video import
        if (el.captionOverlayContainer) {
            el.captionOverlayContainer.style.display = 'flex';
        }
        if (el.videoBottomTransport) {
            el.videoBottomTransport.style.display = 'flex';
        }

        updateLiveCaptionOverlay();

        video.play().then(() => {
            updatePlayPauseButtonIcon(false);
        }).catch(() => {
            updatePlayPauseButtonIcon(true);
        });

        showToast(filename ? `Loaded: ${filename}` : 'Video loaded successfully', 'success');
    }

    // =========================================================================
    // 8. INTEGRATED BOTTOM VIDEO TRANSPORT & TIMELINE SCRUB
    // =========================================================================
    function initBottomTransportControls() {
        const video = el.captionVideo;
        const frame = el.mobilePhoneFrame;

        if (!video || !frame) return;

        // Play / Pause toggle
        if (el.btnPlayPause) {
            el.btnPlayPause.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!state.videoLoaded) return;
                if (video.paused) {
                    video.play();
                } else {
                    video.pause();
                }
            });
        }

        // Seek Left (-5s)
        if (el.btnSeekLeft) {
            el.btnSeekLeft.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!state.videoLoaded) return;
                video.currentTime = Math.max(0, video.currentTime - 5);
                showToast('-5s', 'info', 800);
            });
        }

        // Seek Right (+5s)
        if (el.btnSeekRight) {
            el.btnSeekRight.addEventListener('click', (e) => {
                e.stopPropagation();
                if (!state.videoLoaded) return;
                const dur = video.duration || 0;
                video.currentTime = Math.min(dur, video.currentTime + 5);
                showToast('+5s', 'info', 800);
            });
        }

        // Mute / Unmute
        if (el.btnToggleMute) {
            el.btnToggleMute.addEventListener('click', (e) => {
                e.stopPropagation();
                video.muted = !video.muted;
                updateMuteButtonIcon(video.muted);
            });
        }

        // Timeline Progress Updates & Karaoke sync
        video.addEventListener('timeupdate', () => {
            const current = video.currentTime || 0;
            const duration = video.duration || 0;
            const pct = duration > 0 ? (current / duration) * 100 : 0;

            if (el.videoProgressFill) el.videoProgressFill.style.width = `${pct}%`;
            if (el.videoProgressThumb) el.videoProgressThumb.style.left = `${pct}%`;
            if (el.currentTimeDisplay) el.currentTimeDisplay.textContent = formatTime(current);
            if (el.durationTimeDisplay) el.durationTimeDisplay.textContent = formatTime(duration);

            // Sync live karaoke caption playback if captions are loaded
            syncCaptionsToTime(current);
            syncOutroPreviewToTime(current, duration);
        });

        video.addEventListener('loadedmetadata', () => {
            if (el.durationTimeDisplay) el.durationTimeDisplay.textContent = formatTime(video.duration || 0);
        });

        // Timeline click / drag scrubbing
        let isScrubbing = false;

        function seekFromMouseEvent(e) {
            if (!state.videoLoaded || !video.duration) return;
            const rect = el.videoTimelineWrap.getBoundingClientRect();
            const posX = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
            const ratio = posX / rect.width;
            video.currentTime = ratio * video.duration;
        }

        if (el.videoTimelineWrap) {
            el.videoTimelineWrap.addEventListener('mousedown', (e) => {
                isScrubbing = true;
                seekFromMouseEvent(e);
            });

            window.addEventListener('mousemove', (e) => {
                if (isScrubbing) {
                    seekFromMouseEvent(e);
                }
            });

            window.addEventListener('mouseup', () => {
                if (isScrubbing) {
                    isScrubbing = false;
                }
            });
        }

        // Live 1080x1920 Canvas Synchronous Render Loop
        let canvasRenderLoopId = null;
        function runCanvasRenderLoop() {
            if (canvasRenderLoopId) cancelAnimationFrame(canvasRenderLoopId);
            function step() {
                if (video && !video.paused && !video.ended) {
                    renderCurrentCaptionToCanvas(video.currentTime);
                    canvasRenderLoopId = requestAnimationFrame(step);
                }
            }
            canvasRenderLoopId = requestAnimationFrame(step);
        }

        // Video state sync
        video.addEventListener('play', () => {
            updatePlayPauseButtonIcon(false);
            runCanvasRenderLoop();
        });
        video.addEventListener('pause', () => {
            updatePlayPauseButtonIcon(true);
            if (canvasRenderLoopId) cancelAnimationFrame(canvasRenderLoopId);
            renderCurrentCaptionToCanvas(video.currentTime);
        });
        video.addEventListener('seeking', () => {
            renderCurrentCaptionToCanvas(video.currentTime);
        });
        video.addEventListener('seeked', () => {
            renderCurrentCaptionToCanvas(video.currentTime);
        });

    }

    function updatePlayPauseButtonIcon(isPaused) {
        if (!el.btnPlayPause) return;
        if (isPaused) {
            el.btnPlayPause.innerHTML = `<svg data-lucide="play" width="16" height="16" style="margin-left:1px;"></svg>`;
        } else {
            el.btnPlayPause.innerHTML = `<svg data-lucide="pause" width="16" height="16"></svg>`;
        }
        if (window.lucide) window.lucide.createIcons();
    }

    function updateMuteButtonIcon(isMuted) {
        if (!el.btnToggleMute) return;
        if (isMuted) {
            el.btnToggleMute.innerHTML = `<svg data-lucide="volume-x" width="14" height="14" style="color:var(--error,#EF4444);"></svg>`;
        } else {
            el.btnToggleMute.innerHTML = `<svg data-lucide="volume-2" width="14" height="14"></svg>`;
        }
        if (window.lucide) window.lucide.createIcons();
    }

    function formatTime(sec) {
        if (isNaN(sec) || sec < 0) return '00:00';
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    }

    // =========================================================================
    // 9. COLUMN 1: CANONICAL PRESETS IMPLEMENTATION
    // =========================================================================
    let canonicalApiPresets = [];

    async function loadCanonicalPresets() {
        try {
            const res = await fetch('/api/caption-studio/presets/canonical');
            const data = await res.json();
            if (data.success && Array.isArray(data.presets)) {
                canonicalApiPresets = data.presets.map(p => {
                    let pw1 = 'morning';
                    let pw2 = 'matcha';
                    let tagCls = 'tag-aesthetic';
                    const cat = p.category || 'Card & Aesthetic';
                    const catLower = cat.toLowerCase();

                    if (p.id === 'cinematic_creator') {
                        pw1 = 'BHAI SCOUT KIA';
                        pw2 = 'ROYA HOGA';
                        tagCls = 'tag-cinematic';
                    } else if (p.id === 'cinematic_minimal_hindi') {
                        pw1 = 'उसके आसपास';
                        pw2 = 'के लोग';
                        tagCls = 'tag-minimal';
                    } else if (p.id === 'bold_keyword_yellow') {
                        pw1 = 'AGAR';
                        pw2 = 'US DIN';
                        tagCls = 'tag-viral';
                    } else if (p.id === 'modern_kinetic_cyan') {
                        pw1 = 'with something';
                        pw2 = 'predictable';
                        tagCls = 'tag-podcast';
                    } else if (p.id === 'editorial_layered') {
                        pw1 = 'paaji ch dekho';
                        pw2 = 'is';
                        tagCls = 'tag-minimal';
                    } else if (p.id === 'terminal') {
                        pw1 = '> morning';
                        pw2 = 'match';
                        tagCls = 'tag-tech';
                    } else if (p.id === 'one_word') {
                        pw1 = 'MATCHA';
                        pw2 = '';
                        tagCls = 'tag-viral';
                    } else if (p.id === 'paper') {
                        pw1 = 'morning';
                        pw2 = 'matc';
                        tagCls = 'tag-minimal';
                    } else if (p.id === 'magazine') {
                        pw1 = 'morning';
                        pw2 = 'MATCHA';
                        tagCls = 'tag-minimal';
                    } else if (p.id === 'highlight' || p.id === 'comic' || p.id === 'label' || cat === 'Loud Captions') {
                        pw1 = 'MORNING';
                        pw2 = 'MATCHA';
                        tagCls = cat === 'Loud Captions' ? 'tag-viral' : 'tag-aesthetic';
                    } else if (['boxed', 'subtitle', 'soft_glass', 'highlighter', 'sticker'].includes(p.id)) {
                        pw1 = 'morning';
                        pw2 = 'matcha routine.';
                        tagCls = 'tag-aesthetic';
                    }

                    return {
                        id: p.id,
                        name: p.name,
                        category: catLower,
                        description: p.description || '',
                        platform: p.category || 'Creator Style',
                        tagClass: tagCls,
                        previewWord1: pw1,
                        previewWord2: pw2,
                        style: {
                            fontFamily: p.fontFamily || p.font_family || 'Inter',
                            fontWeight: String(p.fontWeight || p.font_weight || 700),
                            fontSize: p.fontSize || p.font_size || 36,
                            textColor: p.textColor || p.text_color || '#FFFFFF',
                            activeWordColor: p.activeWordColor || p.active_word_color || '#FFE000',
                            textCase: p.uppercase ? 'uppercase' : (p.textCase || 'normal'),
                            isItalic: Boolean(p.isItalic || p.is_italic || p.id === 'magazine' || p.id === 'editorial_layered'),
                            isTilted: Boolean(p.isTilted || p.is_tilted || p.id === 'comic' || p.id === 'highlight'),
                            tiltAngle: p.tiltAngle || p.tilt_angle || (p.id === 'comic' ? -2 : p.id === 'highlight' ? -1.5 : 0),
                            threeDShadow: Boolean(p.threeDShadow || p.three_d_shadow || p.id === 'pop_3d'),
                            strokeEnabled: Boolean(p.outlineEnabled || (p.outlineWidth && p.outlineWidth > 0)),
                            strokeColor: p.outlineColor || '#000000',
                            strokeWidth: p.outlineWidth || 0,
                            shadowEnabled: p.shadowEnabled !== false,
                            shadowColor: p.shadowColor || '#000000',
                            shadowBlur: p.shadowBlur || 2,
                            shadowY: p.shadowOffsetY || 1,
                            glowEnabled: Boolean(p.glow || p.glowEnabled),
                            glowColor: p.glowColor || p.glow_color || p.activeWordColor || '#FFE000',
                            wordBox: Boolean(p.wordBox),
                            wordBoxColor: p.wordBoxColor || '#4F46E5',
                            wordBoxRadius: p.wordBoxRadius || 6,
                            bgMode: p.bgMode || (p.backgroundOpacity > 0 ? 'semi' : (p.background ? 'solid' : 'none')),
                            bgColor: p.backgroundColor || '#000000',
                            animation: p.animation || 'color_karaoke',
                            position: p.position || 'bottom',
                            twoLineHierarchy: Boolean(p.twoLineHierarchy || p.two_line_hierarchy),
                        }
                    };
                });
                renderPresets();
            }
        } catch (e) {
            console.warn('Could not load canonical presets from API, using defaults:', e);
        }
    }

    let autoPlayInterval = null;

    function initPresetsColumn() {
        if (!el.presetsGrid) return;

        // Auto-Play Toggle Button
        const toggleAutoAnimBtn = document.getElementById('toggleAutoAnimBtn');
        const autoPlayBtnText = document.getElementById('autoPlayBtnText');
        const animStatusDot = toggleAutoAnimBtn ? toggleAutoAnimBtn.querySelector('.anim-status-dot') : null;
        if (toggleAutoAnimBtn) {
            state.autoPlayActive = true;
            toggleAutoAnimBtn.addEventListener('click', () => {
                state.autoPlayActive = !state.autoPlayActive;
                if (autoPlayBtnText) autoPlayBtnText.textContent = state.autoPlayActive ? 'Auto-Play: ON' : 'Auto-Play: OFF';
                if (animStatusDot) {
                    animStatusDot.style.background = state.autoPlayActive ? '#10B981' : '#6B7280';
                    animStatusDot.style.boxShadow = state.autoPlayActive ? '0 0 8px #10B981' : 'none';
                }
                toggleAutoAnimBtn.style.color = state.autoPlayActive ? '#10B981' : '#94A3B8';
                if (state.autoPlayActive) {
                    replayAllPresetAnimations();
                }
            });
        }

        // Category filter tabs
        if (el.presetFilterPills) {
            const pills = el.presetFilterPills.querySelectorAll('.filter-pill');
            pills.forEach(pill => {
                pill.addEventListener('click', () => {
                    pills.forEach(p => p.classList.remove('active'));
                    pill.classList.add('active');
                    state.activeCategory = pill.getAttribute('data-category') || 'all';
                    renderPresets();
                });
            });
        }

        startAutoPlayLoop();
        loadCanonicalPresets();
        renderPresets();
    }

    function startAutoPlayLoop() {
        if (autoPlayInterval) clearInterval(autoPlayInterval);
        autoPlayInterval = setInterval(() => {
            if (state.autoPlayActive !== false) {
                replayAllPresetAnimations();
            }
        }, 2800);
    }

    function replayAllPresetAnimations() {
        if (!el.presetsGrid) return;
        const cards = el.presetsGrid.querySelectorAll('.preset-card');
        cards.forEach(card => {
            card.classList.remove('anim-active');
            void card.offsetWidth;
            card.classList.add('anim-active');
        });
    }

    function renderPresets() {
        if (!el.presetsGrid) return;
        el.presetsGrid.innerHTML = '';

        const sourcePresets = (typeof window !== 'undefined' && Array.isArray(window.CAPTION_50_PRESETS))
            ? window.CAPTION_50_PRESETS
            : (Array.isArray(PRESETS) ? PRESETS : []);

        const allPresets = sourcePresets.concat(customPresets);
        const filtered = allPresets.filter(p => {
            if (state.activeCategory === 'all') return true;
            if (state.activeCategory === 'custom') return p.category === 'custom';
            const cat = (p.category || '').toLowerCase().replace(/[^a-z0-9]/g, '_');
            const target = state.activeCategory.toLowerCase().replace(/[^a-z0-9]/g, '_');
            return cat === target || cat.includes(target) || target.includes(cat);
        });

        filtered.forEach(preset => {
            const card = document.createElement('div');
            const isActive = (preset.id === state.activePresetId);
            card.className = `preset-card ${isActive ? 'active' : ''} anim-active`;
            card.setAttribute('data-preset-id', preset.id);

            const badgeName = preset.badge || (preset.style && preset.style.animation) || 'pop-in-spring';
            const tiltStyle = preset.style && preset.style.tiltRotation ? `transform: rotate(${preset.style.tiltRotation}deg);` : '';

            let previewHtml = '';
            if (typeof window !== 'undefined' && typeof window.renderPresetPreviewHTML === 'function') {
                previewHtml = window.renderPresetPreviewHTML(preset);
            } else {
                const s = preset.sample || { line1: preset.name, line2: '' };
                previewHtml = `
                    <div class="vfx-sample-wrap anim-${badgeName}" style="font-family:'Montserrat',sans-serif; font-weight:800; font-size:13px; color:#FFF; text-align:center;">
                        <div>${s.line1 || ''}</div>
                        <div style="color:#10B981;">${s.line2 || ''}</div>
                    </div>`;
            }

            // Clean Preset Card UI: Preview box on top, Name on bottom-left, Badge on bottom-right (No description paragraphs)
            card.innerHTML = `
                <div class="preset-preview-box" style="${tiltStyle}">
                    ${previewHtml}
                </div>
                <div class="preset-card-meta">
                    <div class="preset-card-header">
                        <span class="preset-card-title" title="${preset.name}">${preset.name}</span>
                        <span class="preset-anim-tag">${badgeName}</span>
                    </div>
                </div>
            `;

            // Real-time hover triggers animation replay
            card.addEventListener('mouseenter', () => {
                card.classList.remove('anim-active');
                void card.offsetWidth;
                card.classList.add('anim-active');
            });

            card.addEventListener('click', () => {
                selectPreset(preset);
            });

            el.presetsGrid.appendChild(card);
        });
    }

    function selectPreset(preset) {
        pushHistory();
        state.activePresetId = preset.id;
        const st = preset.style || {};

        // Merge preset style completely into activeStyle
        Object.assign(activeStyle, st);
        activeStyle.id = preset.id;
        activeStyle.preset_id = preset.id;
        activeStyle.fontFamily = st.fontFamily || 'Montserrat';
        activeStyle.accentFontFamily = st.accentFontFamily || st.fontFamily || 'Montserrat';
        activeStyle.fontWeight = st.fontWeight || '800';
        activeStyle.fontSize = st.fontSize || 70;
        activeStyle.isUppercase = st.isUppercase !== undefined ? st.isUppercase : true;
        activeStyle.textCase = st.textCase || (activeStyle.isUppercase ? 'uppercase' : 'normal');
        activeStyle.isItalic = Boolean(st.isItalic);
        activeStyle.letterSpacing = st.letterSpacing !== undefined ? st.letterSpacing : 0;
        activeStyle.lineHeight = st.lineHeight || 1.15;
        activeStyle.twoLineHierarchy = Boolean(st.twoLineHierarchy);
        activeStyle.line1FontSize = st.line1FontSize || 0;
        activeStyle.line2FontSize = st.line2FontSize || 0;
        activeStyle.line1Color = st.line1Color || '';
        activeStyle.line2Color = st.line2Color || '';
        activeStyle.textColor = st.textColor || '#FFFFFF';
        activeStyle.activeWordColor = st.activeWordColor || '#10B981';
        activeStyle.altKaraokeColor = st.altKaraokeColor || '';
        activeStyle.wordPillMode = st.wordPillMode || 'none';
        activeStyle.wordPillEnabled = Boolean(st.wordPillEnabled || st.wordPillMode === 'active-word');
        activeStyle.wordPillColor = st.wordPillColor || '#10B981';
        activeStyle.wordPillRadius = st.wordPillRadius !== undefined ? st.wordPillRadius : 8;
        activeStyle.strokeEnabled = Boolean(st.strokeEnabled || (st.strokeWidth && st.strokeWidth > 0));
        activeStyle.strokeColor = st.strokeColor || '#000000';
        activeStyle.strokeWidth = st.strokeWidth !== undefined ? st.strokeWidth : 0;
        activeStyle.shadowEnabled = Boolean(st.shadowEnabled);
        activeStyle.shadowColor = st.shadowColor || '#000000';
        activeStyle.shadowX = st.shadowX !== undefined ? st.shadowX : 0;
        activeStyle.shadowY = st.shadowY !== undefined ? st.shadowY : 3;
        activeStyle.shadowBlur = st.shadowBlur !== undefined ? st.shadowBlur : 8;
        activeStyle.glowEnabled = Boolean(st.glowEnabled);
        activeStyle.glowColor = st.glowColor || '#10B981';
        activeStyle.innerGlowRadius = st.innerGlowRadius !== undefined ? st.innerGlowRadius : 0;
        activeStyle.outerGlowRadius = st.outerGlowRadius !== undefined ? st.outerGlowRadius : (st.glowBlur || 14);
        activeStyle.glowBlur = activeStyle.outerGlowRadius;
        activeStyle.accentBar = st.accentBar || 'none';
        activeStyle.accentBarColor = st.accentBarColor || '';
        activeStyle.accentBarWidth = st.accentBarWidth || 0;
        activeStyle.tiltRotation = st.tiltRotation !== undefined ? st.tiltRotation : 0;
        activeStyle.animation = st.animation || preset.badge || 'pop-in-spring';
        activeStyle.animDuration = st.animDuration || 0.35;
        activeStyle.quickAnchor = st.quickAnchor || 'bottom';
        activeStyle.posYPercent = st.posYPercent !== undefined ? st.posYPercent : 80;
        activeStyle.posXPercent = st.posXPercent !== undefined ? st.posXPercent : 50;
        activeStyle.textAlign = st.textAlign || 'center';
        activeStyle.scale = st.scale || 100;

        updatePresetCardActiveUI();
        applyStyleToControls(activeStyle);
        if (el.captionDragBox) {
            el.captionDragBox.removeAttribute('data-current-text');
        }
        updateLiveCaptionOverlay();
        showToast(`Preset: ${preset.name} applied`, 'success', 1500);
    }

    function updatePresetCardActiveUI() {
        if (!el.presetsGrid) return;
        const allCards = el.presetsGrid.querySelectorAll('.preset-card');
        allCards.forEach(c => {
            if (state.activePresetId && c.getAttribute('data-preset-id') === state.activePresetId) {
                c.classList.add('active');
            } else {
                c.classList.remove('active');
            }
        });
    }

    // =========================================================================
    // 10. COLUMN 2: SETTINGS ACCORDIONS & CONTROLS
    // =========================================================================
    function initSettingsAccordions() {
        const headers = document.querySelectorAll('.accordion-header');
        headers.forEach(header => {
            header.addEventListener('click', () => {
                const group = header.closest('.accordion-group');
                if (group) {
                    group.classList.toggle('open');
                }
            });
        });

        // Reset Style Button
        if (el.resetStyleBtn) {
            el.resetStyleBtn.addEventListener('click', () => {
                pushHistory();
                const defaultPreset = PRESETS[0];
                selectPreset(defaultPreset);
                showToast('Reset to default Hormozi preset', 'info');
            });
        }
    }

    function initSettingsFormSync() {
        // --- 1. Typography & Font ---
        if (el.fontFamilySelect) {
            el.fontFamilySelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.fontFamily = e.target.value;
                updateMetaBadge();
                syncFontAvailabilityIndicator(e.target.value);
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.accentFontFamilySelect) {
            el.accentFontFamilySelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.accentFontFamily = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.fontWeightSelect) {
            el.fontWeightSelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.fontWeight = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.fontSizeRange) {
            el.fontSizeRange.addEventListener('input', (e) => {
                activeStyle.fontSize = parseInt(e.target.value, 10);
                if (el.fontSizeDisplay) el.fontSizeDisplay.textContent = activeStyle.fontSize;
                updateMetaBadge();
                updateLiveCaptionOverlay();
            });
            el.fontSizeRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.fontSizeDecBtn) {
            el.fontSizeDecBtn.addEventListener('click', () => {
                pushHistory();
                activeStyle.fontSize = Math.max(20, activeStyle.fontSize - 2);
                if (el.fontSizeRange) el.fontSizeRange.value = activeStyle.fontSize;
                if (el.fontSizeDisplay) el.fontSizeDisplay.textContent = activeStyle.fontSize;
                updateMetaBadge();
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.fontSizeIncBtn) {
            el.fontSizeIncBtn.addEventListener('click', () => {
                pushHistory();
                activeStyle.fontSize = Math.min(120, activeStyle.fontSize + 2);
                if (el.fontSizeRange) el.fontSizeRange.value = activeStyle.fontSize;
                if (el.fontSizeDisplay) el.fontSizeDisplay.textContent = activeStyle.fontSize;
                updateMetaBadge();
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.italicToggle) {
            el.italicToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.isItalic = e.target.checked;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.uppercaseToggle) {
            el.uppercaseToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.isUppercase = e.target.checked;
                activeStyle.textCase = e.target.checked ? 'uppercase' : 'normal';
                if (el.caseUpperBtn) el.caseUpperBtn.classList.toggle('active', e.target.checked);
                if (el.caseNormalBtn) el.caseNormalBtn.classList.toggle('active', !e.target.checked);
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.letterSpacingRange) {
            el.letterSpacingRange.addEventListener('input', (e) => {
                activeStyle.letterSpacing = parseInt(e.target.value, 10);
                if (el.letterSpacingDisplay) el.letterSpacingDisplay.textContent = activeStyle.letterSpacing;
                updateLiveCaptionOverlay();
            });
            el.letterSpacingRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.lineHeightRange) {
            el.lineHeightRange.addEventListener('input', (e) => {
                activeStyle.lineHeight = parseFloat(e.target.value);
                if (el.lineHeightDisplay) el.lineHeightDisplay.textContent = activeStyle.lineHeight.toFixed(2);
                updateLiveCaptionOverlay();
            });
            el.lineHeightRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.visualHierarchyToggle) {
            el.visualHierarchyToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.visualHierarchy = e.target.checked;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
                showToast(e.target.checked ? '2-Line Hierarchy Enabled' : '2-Line Hierarchy Disabled', 'info', 1500);
            });
        }

        // --- 2. Location, Anchor & Tilt ---
        const anchorBtns = [el.posTopBtn, el.posMiddleBtn, el.posBottomBtn, el.posCustomBtn];
        [el.posTopBtn, el.posMiddleBtn, el.posBottomBtn].forEach(btn => {
            if (!btn) return;
            btn.addEventListener('click', () => {
                pushHistory();
                anchorBtns.forEach(b => { if (b) b.classList.remove('active'); });
                btn.classList.add('active');
                const y = parseInt(btn.getAttribute('data-y'), 10);
                activeStyle.posYPercent = y;
                activeStyle.quickAnchor = btn === el.posTopBtn ? 'top' : (btn === el.posMiddleBtn ? 'middle' : 'bottom');
                if (el.posYPercentRange) el.posYPercentRange.value = y;
                if (el.posYPercentDisplay) el.posYPercentDisplay.textContent = y;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        });

        if (el.posCustomBtn) {
            el.posCustomBtn.addEventListener('click', () => {
                anchorBtns.forEach(b => { if (b) b.classList.remove('active'); });
                el.posCustomBtn.classList.add('active');
                activeStyle.quickAnchor = 'custom';
            });
        }

        [el.alignLeftBtn, el.alignCenterBtn, el.alignRightBtn].forEach(btn => {
            if (!btn) return;
            btn.addEventListener('click', () => {
                pushHistory();
                [el.alignLeftBtn, el.alignCenterBtn, el.alignRightBtn].forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                activeStyle.textAlign = btn.getAttribute('data-align');
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        });

        if (el.posYPercentRange) {
            el.posYPercentRange.addEventListener('input', (e) => {
                activeStyle.posYPercent = parseInt(e.target.value, 10);
                if (el.posYPercentDisplay) el.posYPercentDisplay.textContent = activeStyle.posYPercent;
                anchorBtns.forEach(b => { if (b) b.classList.remove('active'); });
                if (el.posCustomBtn) el.posCustomBtn.classList.add('active');
                activeStyle.quickAnchor = 'custom';
                updateLiveCaptionOverlay();
            });
            el.posYPercentRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.posXPercentRange) {
            el.posXPercentRange.addEventListener('input', (e) => {
                activeStyle.posXPercent = parseInt(e.target.value, 10);
                if (el.posXPercentDisplay) el.posXPercentDisplay.textContent = activeStyle.posXPercent;
                updateLiveCaptionOverlay();
            });
            el.posXPercentRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.captionTiltRange) {
            el.captionTiltRange.addEventListener('input', (e) => {
                activeStyle.tiltRotation = parseInt(e.target.value, 10);
                if (el.captionTiltDisplay) el.captionTiltDisplay.textContent = activeStyle.tiltRotation;
                updateLiveCaptionOverlay();
            });
            el.captionTiltRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.maxLinesSelect) {
            el.maxLinesSelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.maxLines = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.captionScaleSlider) {
            el.captionScaleSlider.addEventListener('input', (e) => {
                activeStyle.scale = parseInt(e.target.value, 10);
                if (el.captionScaleDisplay) el.captionScaleDisplay.textContent = activeStyle.scale;
                updateLiveCaptionOverlay();
            });
            el.captionScaleSlider.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // --- 3. Colors, Highlights & Gradients ---
        if (el.textColorPicker) {
            el.textColorPicker.addEventListener('input', (e) => {
                activeStyle.textColor = e.target.value;
                if (el.textColorHex) el.textColorHex.textContent = e.target.value.toUpperCase();
                updateLiveCaptionOverlay();
            });
            el.textColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.activeWordColorPicker) {
            el.activeWordColorPicker.addEventListener('input', (e) => {
                activeStyle.activeWordColor = e.target.value;
                if (el.activeWordColorHex) {
                    el.activeWordColorHex.textContent = e.target.value.toUpperCase();
                    el.activeWordColorHex.style.color = e.target.value;
                }
                updateLiveCaptionOverlay();
            });
            el.activeWordColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.inactiveWordColorPicker) {
            el.inactiveWordColorPicker.addEventListener('input', (e) => {
                activeStyle.inactiveWordColor = e.target.value;
                if (el.inactiveWordColorHex) el.inactiveWordColorHex.textContent = e.target.value.toUpperCase();
                updateLiveCaptionOverlay();
            });
            el.inactiveWordColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.inactiveWordOpacityRange) {
            el.inactiveWordOpacityRange.addEventListener('input', (e) => {
                activeStyle.inactiveWordOpacity = parseInt(e.target.value, 10);
                if (el.inactiveWordOpacityDisplay) el.inactiveWordOpacityDisplay.textContent = activeStyle.inactiveWordOpacity;
                updateLiveCaptionOverlay();
            });
            el.inactiveWordOpacityRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.textOpacityRange) {
            el.textOpacityRange.addEventListener('input', (e) => {
                activeStyle.textOpacity = parseInt(e.target.value, 10);
                if (el.textOpacityDisplay) el.textOpacityDisplay.textContent = activeStyle.textOpacity;
                updateLiveCaptionOverlay();
            });
            el.textOpacityRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // Multi-Color Gradient Fill
        if (el.gradientFillToggle) {
            el.gradientFillToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.gradientEnabled = e.target.checked;
                if (el.gradientControlsGroup) {
                    el.gradientControlsGroup.style.display = e.target.checked ? 'flex' : 'none';
                }
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.gradStartColorPicker) {
            el.gradStartColorPicker.addEventListener('input', (e) => {
                activeStyle.gradStartColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.gradStartColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.gradEndColorPicker) {
            el.gradEndColorPicker.addEventListener('input', (e) => {
                activeStyle.gradEndColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.gradEndColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.gradAngleRange) {
            el.gradAngleRange.addEventListener('input', (e) => {
                activeStyle.gradAngle = parseInt(e.target.value, 10);
                if (el.gradAngleDisplay) el.gradAngleDisplay.textContent = activeStyle.gradAngle;
                updateLiveCaptionOverlay();
            });
            el.gradAngleRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // --- 4. Border & Stroke ---
        if (el.strokeToggle) {
            el.strokeToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.strokeEnabled = e.target.checked;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.strokeColorPicker) {
            el.strokeColorPicker.addEventListener('input', (e) => {
                activeStyle.strokeColor = e.target.value;
                if (el.strokeColorHex) el.strokeColorHex.textContent = e.target.value.toUpperCase();
                updateLiveCaptionOverlay();
            });
            el.strokeColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.strokeWidthRange) {
            el.strokeWidthRange.addEventListener('input', (e) => {
                activeStyle.strokeWidth = parseInt(e.target.value, 10);
                if (el.strokeWidthDisplay) el.strokeWidthDisplay.textContent = activeStyle.strokeWidth;
                updateLiveCaptionOverlay();
            });
            el.strokeWidthRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // --- 5. Shadow, Glow & 3D Extrusion ---
        if (el.shadowToggle) {
            el.shadowToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.shadowEnabled = e.target.checked;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.shadowColorPicker) {
            el.shadowColorPicker.addEventListener('input', (e) => {
                activeStyle.shadowColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.shadowColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.shadowXRange) {
            el.shadowXRange.addEventListener('input', (e) => {
                activeStyle.shadowX = parseInt(e.target.value, 10);
                if (el.shadowXDisplay) el.shadowXDisplay.textContent = activeStyle.shadowX;
                updateLiveCaptionOverlay();
            });
            el.shadowXRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.shadowYRange) {
            el.shadowYRange.addEventListener('input', (e) => {
                activeStyle.shadowY = parseInt(e.target.value, 10);
                if (el.shadowYDisplay) el.shadowYDisplay.textContent = activeStyle.shadowY;
                updateLiveCaptionOverlay();
            });
            el.shadowYRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.shadowBlurRange) {
            el.shadowBlurRange.addEventListener('input', (e) => {
                activeStyle.shadowBlur = parseInt(e.target.value, 10);
                if (el.shadowBlurDisplay) el.shadowBlurDisplay.textContent = activeStyle.shadowBlur;
                updateLiveCaptionOverlay();
            });
            el.shadowBlurRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // Neon Glow
        if (el.glowToggle) {
            el.glowToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.glowEnabled = e.target.checked;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.glowColorPicker) {
            el.glowColorPicker.addEventListener('input', (e) => {
                activeStyle.glowColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.glowColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.glowBlurRange) {
            el.glowBlurRange.addEventListener('input', (e) => {
                activeStyle.glowBlur = parseInt(e.target.value, 10);
                if (el.glowBlurDisplay) el.glowBlurDisplay.textContent = activeStyle.glowBlur;
                updateLiveCaptionOverlay();
            });
            el.glowBlurRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.glowSpreadRange) {
            el.glowSpreadRange.addEventListener('input', (e) => {
                activeStyle.glowSpread = parseInt(e.target.value, 10);
                if (el.glowSpreadDisplay) el.glowSpreadDisplay.textContent = activeStyle.glowSpread;
                updateLiveCaptionOverlay();
            });
            el.glowSpreadRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // 3D Extrusion Shadow
        if (el.threeDShadowToggle) {
            el.threeDShadowToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.threeDShadowEnabled = e.target.checked;
                if (el.threeDShadowControls) {
                    el.threeDShadowControls.style.display = e.target.checked ? 'flex' : 'none';
                }
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.threeDDepthRange) {
            el.threeDDepthRange.addEventListener('input', (e) => {
                activeStyle.threeDDepth = parseInt(e.target.value, 10);
                if (el.threeDDepthDisplay) el.threeDDepthDisplay.textContent = activeStyle.threeDDepth;
                updateLiveCaptionOverlay();
            });
            el.threeDDepthRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.threeDColorPicker) {
            el.threeDColorPicker.addEventListener('input', (e) => {
                activeStyle.threeDColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.threeDColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // --- 6. Word Pill Background & Box ---
        if (el.wordPillToggle) {
            el.wordPillToggle.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.wordPillEnabled = e.target.checked;
                if (el.wordPillControlsGroup) {
                    el.wordPillControlsGroup.style.display = e.target.checked ? 'flex' : 'none';
                }
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.wordBoxColorPicker) {
            el.wordBoxColorPicker.addEventListener('input', (e) => {
                activeStyle.wordPillColor = e.target.value;
                activeStyle.wordBoxColor = e.target.value;
                if (el.wordBoxColorHex) {
                    el.wordBoxColorHex.textContent = e.target.value.toUpperCase();
                    el.wordBoxColorHex.style.color = e.target.value;
                }
                updateLiveCaptionOverlay();
            });
            el.wordBoxColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.pillRadiusRange) {
            el.pillRadiusRange.addEventListener('input', (e) => {
                activeStyle.wordPillRadius = parseInt(e.target.value, 10);
                if (el.pillRadiusDisplay) el.pillRadiusDisplay.textContent = activeStyle.wordPillRadius;
                updateLiveCaptionOverlay();
            });
            el.pillRadiusRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.pillPaddingXRange) {
            el.pillPaddingXRange.addEventListener('input', (e) => {
                activeStyle.wordPillPaddingX = parseInt(e.target.value, 10);
                if (el.pillPaddingXDisplay) el.pillPaddingXDisplay.textContent = activeStyle.wordPillPaddingX;
                updateLiveCaptionOverlay();
            });
            el.pillPaddingXRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.pillPaddingYRange) {
            el.pillPaddingYRange.addEventListener('input', (e) => {
                activeStyle.wordPillPaddingY = parseInt(e.target.value, 10);
                if (el.pillPaddingYDisplay) el.pillPaddingYDisplay.textContent = activeStyle.wordPillPaddingY;
                updateLiveCaptionOverlay();
            });
            el.pillPaddingYRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // Full Line Box Mode
        if (el.bgModeSelect) {
            el.bgModeSelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.bgMode = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.bgColorPicker) {
            el.bgColorPicker.addEventListener('input', (e) => {
                activeStyle.bgColor = e.target.value;
                updateLiveCaptionOverlay();
            });
            el.bgColorPicker.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.bgOpacityRange) {
            el.bgOpacityRange.addEventListener('input', (e) => {
                activeStyle.bgOpacity = parseInt(e.target.value, 10);
                if (el.bgOpacityDisplay) el.bgOpacityDisplay.textContent = activeStyle.bgOpacity;
                updateLiveCaptionOverlay();
            });
            el.bgOpacityRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.bgRadiusRange) {
            el.bgRadiusRange.addEventListener('input', (e) => {
                activeStyle.bgRadius = parseInt(e.target.value, 10);
                if (el.bgRadiusDisplay) el.bgRadiusDisplay.textContent = activeStyle.bgRadius;
                updateLiveCaptionOverlay();
            });
            el.bgRadiusRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.bgPaddingRange) {
            el.bgPaddingRange.addEventListener('input', (e) => {
                activeStyle.bgPadding = parseInt(e.target.value, 10);
                if (el.bgPaddingDisplay) el.bgPaddingDisplay.textContent = activeStyle.bgPadding;
                updateLiveCaptionOverlay();
            });
            el.bgPaddingRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        // --- 7. Animation Controls ---
        if (el.animationTypeSelect) {
            el.animationTypeSelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.animation = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
                showToast(`Animation: ${e.target.options[e.target.selectedIndex].text}`, 'info', 1200);
            });
        }

        if (el.animDurationRange) {
            el.animDurationRange.addEventListener('input', (e) => {
                activeStyle.animDuration = parseFloat(e.target.value) || 0.35;
                if (el.animDurationDisplay) el.animDurationDisplay.textContent = activeStyle.animDuration.toFixed(2);
                updateLiveCaptionOverlay();
            });
            el.animDurationRange.addEventListener('change', () => {
                pushHistory();
                debouncedSaveCaptionState(800);
            });
        }

        if (el.animEasingSelect) {
            el.animEasingSelect.addEventListener('change', (e) => {
                pushHistory();
                activeStyle.animEasing = e.target.value;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        }

        // Casing Buttons
        [el.caseUpperBtn, el.caseTitleBtn, el.caseNormalBtn].forEach(btn => {
            if (!btn) return;
            btn.addEventListener('click', () => {
                pushHistory();
                [el.caseUpperBtn, el.caseTitleBtn, el.caseNormalBtn].forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                activeStyle.textCase = btn.getAttribute('data-case');
                activeStyle.isUppercase = activeStyle.textCase === 'uppercase';
                if (el.uppercaseToggle) el.uppercaseToggle.checked = activeStyle.isUppercase;
                updateLiveCaptionOverlay();
                debouncedSaveCaptionState(800);
            });
        });
    }

    function applyStyleToControls(st) {
        // Typography & Font
        if (el.fontFamilySelect) el.fontFamilySelect.value = st.fontFamily || 'Montserrat';
        if (el.accentFontFamilySelect) el.accentFontFamilySelect.value = st.accentFontFamily || st.fontFamily || 'Montserrat';
        if (el.fontWeightSelect) el.fontWeightSelect.value = st.fontWeight || '800';
        if (el.fontSizeRange) el.fontSizeRange.value = st.fontSize || 42;
        if (el.fontSizeDisplay) el.fontSizeDisplay.textContent = st.fontSize || 42;
        if (el.italicToggle) el.italicToggle.checked = Boolean(st.isItalic);
        if (el.uppercaseToggle) el.uppercaseToggle.checked = st.isUppercase !== undefined ? Boolean(st.isUppercase) : (st.textCase === 'uppercase');
        if (el.letterSpacingRange) el.letterSpacingRange.value = st.letterSpacing || 0;
        if (el.letterSpacingDisplay) el.letterSpacingDisplay.textContent = st.letterSpacing || 0;
        if (el.lineHeightRange) el.lineHeightRange.value = st.lineHeight || 1.2;
        if (el.lineHeightDisplay) el.lineHeightDisplay.textContent = (st.lineHeight || 1.2).toFixed(2);
        if (el.visualHierarchyToggle) el.visualHierarchyToggle.checked = Boolean(st.visualHierarchy || st.twoLineHierarchy);

        // Location & Anchor
        if (el.posYPercentRange) el.posYPercentRange.value = st.posYPercent !== undefined ? st.posYPercent : 82;
        if (el.posYPercentDisplay) el.posYPercentDisplay.textContent = st.posYPercent !== undefined ? st.posYPercent : 82;
        if (el.posXPercentRange) el.posXPercentRange.value = st.posXPercent !== undefined ? st.posXPercent : 50;
        if (el.posXPercentDisplay) el.posXPercentDisplay.textContent = st.posXPercent !== undefined ? st.posXPercent : 50;
        if (el.captionTiltRange) el.captionTiltRange.value = st.tiltRotation !== undefined ? st.tiltRotation : (st.tiltAngle || 0);
        if (el.captionTiltDisplay) el.captionTiltDisplay.textContent = st.tiltRotation !== undefined ? st.tiltRotation : (st.tiltAngle || 0);
        if (el.maxLinesSelect) el.maxLinesSelect.value = st.maxLines || '2';
        if (el.captionScaleSlider) el.captionScaleSlider.value = st.scale || 100;
        if (el.captionScaleDisplay) el.captionScaleDisplay.textContent = st.scale || 100;

        // Quick Anchor buttons active state
        const anchor = st.quickAnchor || (st.posYPercent <= 25 ? 'top' : (st.posYPercent >= 70 ? 'bottom' : 'middle'));
        if (el.posTopBtn) el.posTopBtn.classList.toggle('active', anchor === 'top');
        if (el.posMiddleBtn) el.posMiddleBtn.classList.toggle('active', anchor === 'middle');
        if (el.posBottomBtn) el.posBottomBtn.classList.toggle('active', anchor === 'bottom');
        if (el.posCustomBtn) el.posCustomBtn.classList.toggle('active', anchor === 'custom');

        // Alignment buttons
        const align = st.textAlign || 'center';
        if (el.alignLeftBtn) el.alignLeftBtn.classList.toggle('active', align === 'left');
        if (el.alignCenterBtn) el.alignCenterBtn.classList.toggle('active', align === 'center');
        if (el.alignRightBtn) el.alignRightBtn.classList.toggle('active', align === 'right');

        // Colors
        if (el.textColorPicker) el.textColorPicker.value = st.textColor || '#FFFFFF';
        if (el.textColorHex) el.textColorHex.textContent = (st.textColor || '#FFFFFF').toUpperCase();
        if (el.activeWordColorPicker) el.activeWordColorPicker.value = st.activeWordColor || '#10B981';
        if (el.activeWordColorHex) {
            el.activeWordColorHex.textContent = (st.activeWordColor || '#10B981').toUpperCase();
            el.activeWordColorHex.style.color = st.activeWordColor || '#10B981';
        }
        if (el.inactiveWordColorPicker) el.inactiveWordColorPicker.value = st.inactiveWordColor || '#9CA3AF';
        if (el.inactiveWordColorHex) el.inactiveWordColorHex.textContent = (st.inactiveWordColor || '#9CA3AF').toUpperCase();
        if (el.inactiveWordOpacityRange) el.inactiveWordOpacityRange.value = st.inactiveWordOpacity !== undefined ? st.inactiveWordOpacity : 100;
        if (el.inactiveWordOpacityDisplay) el.inactiveWordOpacityDisplay.textContent = st.inactiveWordOpacity !== undefined ? st.inactiveWordOpacity : 100;
        if (el.textOpacityRange) el.textOpacityRange.value = st.textOpacity !== undefined ? st.textOpacity : 100;
        if (el.textOpacityDisplay) el.textOpacityDisplay.textContent = st.textOpacity !== undefined ? st.textOpacity : 100;

        // Gradient Fill
        if (el.gradientFillToggle) el.gradientFillToggle.checked = Boolean(st.gradientEnabled);
        if (el.gradientControlsGroup) el.gradientControlsGroup.style.display = st.gradientEnabled ? 'flex' : 'none';
        if (el.gradStartColorPicker) el.gradStartColorPicker.value = st.gradStartColor || '#F59E0B';
        if (el.gradEndColorPicker) el.gradEndColorPicker.value = st.gradEndColor || '#EF4444';
        if (el.gradAngleRange) el.gradAngleRange.value = st.gradAngle !== undefined ? st.gradAngle : 90;
        if (el.gradAngleDisplay) el.gradAngleDisplay.textContent = st.gradAngle !== undefined ? st.gradAngle : 90;

        // Stroke
        if (el.strokeToggle) el.strokeToggle.checked = Boolean(st.strokeEnabled !== undefined ? st.strokeEnabled : (st.strokeWidth > 0));
        if (el.strokeColorPicker) el.strokeColorPicker.value = st.strokeColor || '#000000';
        if (el.strokeColorHex) el.strokeColorHex.textContent = (st.strokeColor || '#000000').toUpperCase();
        if (el.strokeWidthRange) el.strokeWidthRange.value = st.strokeWidth !== undefined ? st.strokeWidth : 3;
        if (el.strokeWidthDisplay) el.strokeWidthDisplay.textContent = st.strokeWidth !== undefined ? st.strokeWidth : 3;

        // Shadow, Glow & 3D Extrusion
        if (el.shadowToggle) el.shadowToggle.checked = Boolean(st.shadowEnabled);
        if (el.shadowColorPicker) el.shadowColorPicker.value = st.shadowColor || '#000000';
        if (el.shadowXRange) el.shadowXRange.value = st.shadowX !== undefined ? st.shadowX : 0;
        if (el.shadowXDisplay) el.shadowXDisplay.textContent = st.shadowX !== undefined ? st.shadowX : 0;
        if (el.shadowYRange) el.shadowYRange.value = st.shadowY !== undefined ? st.shadowY : 3;
        if (el.shadowYDisplay) el.shadowYDisplay.textContent = st.shadowY !== undefined ? st.shadowY : 3;
        if (el.shadowBlurRange) el.shadowBlurRange.value = st.shadowBlur !== undefined ? st.shadowBlur : 8;
        if (el.shadowBlurDisplay) el.shadowBlurDisplay.textContent = st.shadowBlur !== undefined ? st.shadowBlur : 8;

        if (el.glowToggle) el.glowToggle.checked = Boolean(st.glowEnabled);
        if (el.glowColorPicker) el.glowColorPicker.value = st.glowColor || '#10B981';
        if (el.glowBlurRange) el.glowBlurRange.value = st.glowBlur !== undefined ? st.glowBlur : (st.glowIntensity || 14);
        if (el.glowBlurDisplay) el.glowBlurDisplay.textContent = st.glowBlur !== undefined ? st.glowBlur : (st.glowIntensity || 14);
        if (el.glowSpreadRange) el.glowSpreadRange.value = st.glowSpread !== undefined ? st.glowSpread : 4;
        if (el.glowSpreadDisplay) el.glowSpreadDisplay.textContent = st.glowSpread !== undefined ? st.glowSpread : 4;

        if (el.threeDShadowToggle) el.threeDShadowToggle.checked = Boolean(st.threeDShadowEnabled || st.threeDShadow);
        if (el.threeDShadowControls) el.threeDShadowControls.style.display = (st.threeDShadowEnabled || st.threeDShadow) ? 'flex' : 'none';
        if (el.threeDDepthRange) el.threeDDepthRange.value = st.threeDDepth !== undefined ? st.threeDDepth : 4;
        if (el.threeDDepthDisplay) el.threeDDepthDisplay.textContent = st.threeDDepth !== undefined ? st.threeDDepth : 4;
        if (el.threeDColorPicker) el.threeDColorPicker.value = st.threeDColor || '#000000';

        // Word Pill Background Accent
        if (el.wordPillToggle) el.wordPillToggle.checked = Boolean(st.wordPillEnabled || st.bgMode === 'highlight');
        if (el.wordPillControlsGroup) el.wordPillControlsGroup.style.display = (st.wordPillEnabled || st.bgMode === 'highlight') ? 'flex' : 'none';
        if (el.wordBoxColorPicker) el.wordBoxColorPicker.value = st.wordPillColor || st.wordBoxColor || '#10B981';
        if (el.wordBoxColorHex) {
            const pillHex = (st.wordPillColor || st.wordBoxColor || '#10B981').toUpperCase();
            el.wordBoxColorHex.textContent = pillHex;
            el.wordBoxColorHex.style.color = pillHex;
        }
        if (el.pillRadiusRange) el.pillRadiusRange.value = st.wordPillRadius !== undefined ? st.wordPillRadius : (st.bgRadius || 8);
        if (el.pillRadiusDisplay) el.pillRadiusDisplay.textContent = st.wordPillRadius !== undefined ? st.wordPillRadius : (st.bgRadius || 8);
        if (el.pillPaddingXRange) el.pillPaddingXRange.value = st.wordPillPaddingX !== undefined ? st.wordPillPaddingX : 12;
        if (el.pillPaddingXDisplay) el.pillPaddingXDisplay.textContent = st.wordPillPaddingX !== undefined ? st.wordPillPaddingX : 12;
        if (el.pillPaddingYRange) el.pillPaddingYRange.value = st.wordPillPaddingY !== undefined ? st.wordPillPaddingY : 4;
        if (el.pillPaddingYDisplay) el.pillPaddingYDisplay.textContent = st.wordPillPaddingY !== undefined ? st.wordPillPaddingY : 4;

        // Full Line Box Mode
        if (el.bgModeSelect) el.bgModeSelect.value = st.bgMode || 'none';
        if (el.bgColorPicker) el.bgColorPicker.value = st.bgColor || '#000000';
        if (el.bgOpacityRange) el.bgOpacityRange.value = st.bgOpacity !== undefined ? st.bgOpacity : 0;
        if (el.bgOpacityDisplay) el.bgOpacityDisplay.textContent = st.bgOpacity !== undefined ? st.bgOpacity : 0;
        if (el.bgRadiusRange) el.bgRadiusRange.value = st.bgRadius !== undefined ? st.bgRadius : 8;
        if (el.bgRadiusDisplay) el.bgRadiusDisplay.textContent = st.bgRadius !== undefined ? st.bgRadius : 8;
        if (el.bgPaddingRange) el.bgPaddingRange.value = st.bgPadding !== undefined ? st.bgPadding : 10;
        if (el.bgPaddingDisplay) el.bgPaddingDisplay.textContent = st.bgPadding !== undefined ? st.bgPadding : 10;

        // Animation Type
        if (el.animationTypeSelect) {
            const rawAnim = st.animation || 'popInSpring';
            el.animationTypeSelect.value = rawAnim;
            if (!el.animationTypeSelect.value && el.animationTypeSelect.options.length > 0) {
                el.animationTypeSelect.selectedIndex = 0;
            }
        }
        if (el.animDurationRange) {
            const dur = st.animDuration !== undefined ? st.animDuration : 0.35;
            el.animDurationRange.value = dur;
            if (el.animDurationDisplay) el.animDurationDisplay.textContent = Number(dur).toFixed(2);
        }
        if (el.animEasingSelect) {
            el.animEasingSelect.value = st.animEasing || 'spring';
        }

        // Casing buttons
        const currentCase = (st.textCase || 'uppercase').toLowerCase();
        if (el.caseUpperBtn) el.caseUpperBtn.classList.toggle('active', currentCase === 'uppercase');
        if (el.caseTitleBtn) el.caseTitleBtn.classList.toggle('active', currentCase === 'capitalize' || currentCase === 'title');
        if (el.caseNormalBtn) el.caseNormalBtn.classList.toggle('active', currentCase === 'normal' || currentCase === 'lowercase');

        syncFontAvailabilityIndicator(st.fontFamily || 'Montserrat');
        updateMetaBadge();
    }

    function updateMetaBadge() {
        if (el.fontMetaBadge) {
            el.fontMetaBadge.textContent = `${activeStyle.fontFamily} • ${activeStyle.fontSize}px`;
        }
    }

    // =========================================================================
    // 11. CAPTION IMPORT (.srt, .vtt, .json)
    // =========================================================================
    function initCaptionImport() {
        if (!el.captionFileInput) return;

        el.captionFileInput.addEventListener('change', (e) => {
            if (!e.target.files || !e.target.files[0]) return;
            const file = e.target.files[0];

            const formData = new FormData();
            formData.append('file', file);
            if (state.projectId) {
                formData.append('project_id', state.projectId);
            }

            showToast(`Importing ${file.name}...`, 'info');
            fetch('/api/caption-studio/import', {
                method: 'POST',
                body: formData,
            })
            .then(r => r.json())
            .then(res => {
                if (res.success && res.captions && res.captions.length > 0) {
                    pushHistory();
                    state.captions = res.captions;
                    toggleViewMode('transcript_editor');
                    renderTranscriptCards();
                    updateTopGenerateButtonState();
                    showToast(`Successfully imported ${res.captions.length} captions!`, 'success', 3000);
                    if (state.videoElement && state.captions[0]) {
                        state.videoElement.currentTime = state.captions[0].start;
                    }
                    updateLiveCaptionOverlay();
                    if (typeof debouncedSaveCaptionState === 'function') {
                        debouncedSaveCaptionState(300);
                    }
                } else {
                    showToast(res.error || 'Failed to import captions', 'error');
                }
            })
            .catch(err => {
                showToast(`Import error: ${err.message}`, 'error');
            })
            .finally(() => {
                el.captionFileInput.value = '';
            });
        });
    }

    // =========================================================================
    // 12. AI AUTO-CAPTION MODAL & WHISPER INTEGRATION (WITH APPLY CAPTIONS)
    // =========================================================================
    let pendingGeneratedCaptions = [];

    function initGenerateCaptionsModal() {
        if (!el.generateCaptionsModal) return;

        if (el.generateModalCloseBtn) {
            el.generateModalCloseBtn.addEventListener('click', closeGenerateModal);
        }
        if (el.genCancelBtn) {
            el.genCancelBtn.addEventListener('click', closeGenerateModal);
        }

        if (el.genStartBtn) {
            el.genStartBtn.addEventListener('click', () => {
                triggerAutoCaptionGeneration();
            });
        }

        if (el.genApplyBtn) {
            el.genApplyBtn.addEventListener('click', () => {
                applyGeneratedCaptions();
            });
        }
    }

    async function syncDownloadedCaptionModels() {
        if (!el.genModelSelect) return;
        try {
            const res = await fetch('/api/settings/models/available');
            const data = await res.json();
            if (data.success && Array.isArray(data.available_models) && data.available_models.length > 0) {
                const cur = el.genModelSelect.value;
                el.genModelSelect.innerHTML = '';
                data.available_models.forEach(m => {
                    const opt = document.createElement('option');
                    opt.value = m.id;
                    opt.textContent = `${m.name} (${m.size || 'Ready'})`;
                    if (m.id === cur || (m.id === (data.active_model || 'base') && !cur)) {
                        opt.selected = true;
                    }
                    el.genModelSelect.appendChild(opt);
                });
            }
        } catch (e) {
            console.debug('Failed to sync caption models:', e);
        }
    }

    function openGenerateModal() {
        if (!el.generateCaptionsModal) return;
        el.generateCaptionsModal.style.display = 'flex';
        syncDownloadedCaptionModels();
        pendingGeneratedCaptions = [];
        if (el.genProgressPanel) el.genProgressPanel.style.display = 'none';
        if (el.genReadyPanel) el.genReadyPanel.style.display = 'none';
        if (el.genStartBtn) {
            el.genStartBtn.style.display = 'inline-flex';
            el.genStartBtn.disabled = false;
        }
        if (el.genApplyBtn) el.genApplyBtn.style.display = 'none';
    }

    function closeGenerateModal() {
        if (el.generateCaptionsModal) {
            el.generateCaptionsModal.style.display = 'none';
        }
    }

    function triggerAutoCaptionGeneration() {
        if (!state.serverFilename) {
            showToast('Video file is still processing on the server, please wait 2 seconds...', 'warning');
            return;
        }

        const language = el.genLanguageSelect ? el.genLanguageSelect.value : 'hinglish';
        const style = el.genStyleSelect ? el.genStyleSelect.value : 'viral';
        const model = el.genModelSelect ? el.genModelSelect.value : 'base';

        // Close modal and switch directly to Transcript Editor with sleek live progress state!
        closeGenerateModal();
        toggleViewMode('transcript_editor');
        if (el.transcriptGenProgressPanel) el.transcriptGenProgressPanel.style.display = 'flex';
        if (el.transcriptCardsContainer) el.transcriptCardsContainer.style.display = 'none';
        if (el.transcriptEmptyState) el.transcriptEmptyState.style.display = 'none';
        if (el.transcriptGenStatusText) {
            el.transcriptGenStatusText.textContent = language === 'hinglish' ?
                'Transcribing audio with Whisper AI & transliterating to Hinglish...' :
                'Transcribing audio with Whisper AI...';
        }

        fetch('/api/caption-studio/auto-caption', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                videoFileName: state.serverFilename,
                language: language,
                style: style,
                model: model,
                project_id: state.projectId || ''
            })
        })
        .then(r => r.json())
        .then(res => {
            if (el.transcriptGenProgressPanel) el.transcriptGenProgressPanel.style.display = 'none';
            if (res.success && res.captions && res.captions.length > 0) {
                pushHistory();
                state.captions = res.captions;
                pendingGeneratedCaptions = res.captions;
                if (el.transcriptCardsContainer) el.transcriptCardsContainer.style.display = 'flex';
                renderTranscriptCards();
                updateTopGenerateButtonState();

                if (state.videoElement && state.captions[0]) {
                    state.videoElement.currentTime = state.captions[0].start;
                }
                updateLiveCaptionOverlay();
                showToast(`✓ Generated ${res.captions.length} captions!`, 'success', 3500);
                if (typeof debouncedSaveCaptionState === 'function') {
                    debouncedSaveCaptionState(300);
                }
            } else {
                showToast(res.error || 'Whisper transcription failed', 'error');
                if (state.captions.length === 0 && el.transcriptEmptyState) {
                    el.transcriptEmptyState.style.display = 'flex';
                }
            }
        })
        .catch(err => {
            if (el.transcriptGenProgressPanel) el.transcriptGenProgressPanel.style.display = 'none';
            if (state.captions.length === 0 && el.transcriptEmptyState) {
                el.transcriptEmptyState.style.display = 'flex';
            }
            showToast(`Auto-caption error: ${err.message}`, 'error');
        });
    }

    function applyGeneratedCaptions() {
        if (!pendingGeneratedCaptions || pendingGeneratedCaptions.length === 0) return;
        pushHistory();
        state.captions = pendingGeneratedCaptions;
        closeGenerateModal();

        toggleViewMode('transcript_editor');
        renderTranscriptCards();
        updateTopGenerateButtonState();

        // Seek video or render first card so user immediately sees captions
        if (state.videoElement && state.captions[0]) {
            state.videoElement.currentTime = state.captions[0].start;
        }
        updateLiveCaptionOverlay();
        showToast(`✓ Applied ${state.captions.length} captions to video!`, 'success', 3500);
        if (typeof debouncedSaveCaptionState === 'function') {
            debouncedSaveCaptionState(300);
        }
    }

    // =========================================================================
    // 12b. CUSTOM PRESETS ENGINE (SAVE PRESET / MY PRESETS / SELECT & DELETE)
    // =========================================================================
    let customPresets = [];
    const CUSTOM_PRESETS_STORAGE_KEY = 'upclip_custom_caption_presets';

    function initCustomPresetsSystem() {
        loadCustomPresets();

        if (el.savePresetBtn) {
            el.savePresetBtn.addEventListener('click', openSavePresetModal);
        }
        if (el.savePresetCloseBtn) {
            el.savePresetCloseBtn.addEventListener('click', closeSavePresetModal);
        }
        if (el.savePresetCancelBtn) {
            el.savePresetCancelBtn.addEventListener('click', closeSavePresetModal);
        }
        if (el.savePresetConfirmBtn) {
            el.savePresetConfirmBtn.addEventListener('click', handleConfirmSavePreset);
        }

        if (el.myPresetsBtn) {
            el.myPresetsBtn.addEventListener('click', openMyPresetsModal);
        }
        if (el.myPresetsCloseBtn) {
            el.myPresetsCloseBtn.addEventListener('click', closeMyPresetsModal);
        }
        if (el.myPresetsDismissBtn) {
            el.myPresetsDismissBtn.addEventListener('click', closeMyPresetsModal);
        }
    }

    function loadCustomPresets() {
        try {
            const raw = localStorage.getItem(CUSTOM_PRESETS_STORAGE_KEY);
            customPresets = raw ? JSON.parse(raw) : [];
        } catch (e) {
            customPresets = [];
        }

        // Also fetch from server to synchronize
        fetch('/api/caption-studio/presets/list')
            .then(r => r.json())
            .then(res => {
                if (res.success && Array.isArray(res.presets) && res.presets.length > 0) {
                    const map = new Map();
                    customPresets.forEach(p => map.set(p.id, p));
                    res.presets.forEach(p => map.set(p.id, p));
                    customPresets = Array.from(map.values());
                    saveCustomPresetsToLocalStorage();
                    renderPresets();
                }
            })
            .catch(() => {});
    }

    function saveCustomPresetsToLocalStorage() {
        try {
            localStorage.setItem(CUSTOM_PRESETS_STORAGE_KEY, JSON.stringify(customPresets));
        } catch (e) {}
    }

    function openSavePresetModal() {
        if (!el.savePresetModal) return;
        if (el.presetNameInput) {
            el.presetNameInput.value = `Custom Style ${customPresets.length + 1}`;
        }
        if (el.presetSaveSummary) {
            const boxModeText = activeStyle.bgMode === 'none' ? 'Transparent' : activeStyle.bgMode;
            el.presetSaveSummary.innerHTML = `
                <div><b>Font:</b> ${activeStyle.fontFamily} (${activeStyle.fontWeight}) • ${activeStyle.fontSize}px</div>
                <div><b>Colors:</b> Base <span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${activeStyle.textColor}; vertical-align:middle;"></span> ${activeStyle.textColor} • Active <span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${activeStyle.activeWordColor}; vertical-align:middle;"></span> ${activeStyle.activeWordColor}</div>
                <div><b>Box / Backdrop:</b> ${boxModeText} • Casing: ${activeStyle.textCase} • Animation: ${activeStyle.animation}</div>
            `;
        }
        el.savePresetModal.style.display = 'flex';
        if (el.presetNameInput) el.presetNameInput.focus();
        if (window.lucide) window.lucide.createIcons();
    }

    function closeSavePresetModal() {
        if (el.savePresetModal) el.savePresetModal.style.display = 'none';
    }

    function handleConfirmSavePreset() {
        const name = (el.presetNameInput ? el.presetNameInput.value.trim() : '') || `Custom Style ${customPresets.length + 1}`;
        const newId = `custom_${Date.now()}`;
        const newPreset = {
            id: newId,
            name: name,
            category: 'custom',
            platform: 'My Presets',
            tagClass: 'tag-custom',
            previewWord1: name.split(' ')[0].toUpperCase() || 'CUSTOM',
            previewWord2: 'STYLE',
            style: JSON.parse(JSON.stringify(activeStyle)),
            created_at: Date.now()
        };

        customPresets.unshift(newPreset);
        saveCustomPresetsToLocalStorage();

        // Also post to server
        fetch('/api/caption-studio/presets/save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, style: activeStyle })
        }).catch(() => {});

        closeSavePresetModal();
        renderPresets();
        showToast(`Preset "${name}" saved! View it in My Presets.`, 'success', 3000);
    }

    function openMyPresetsModal() {
        if (!el.myPresetsModal) return;
        renderMyPresetsList();
        el.myPresetsModal.style.display = 'flex';
        if (window.lucide) window.lucide.createIcons();
    }

    function closeMyPresetsModal() {
        if (el.myPresetsModal) el.myPresetsModal.style.display = 'none';
    }

    function renderMyPresetsList() {
        if (!el.myPresetsList) return;
        if (customPresets.length === 0) {
            el.myPresetsList.innerHTML = `
                <div style="text-align:center; padding:32px 16px; color:var(--text-muted, #94A3B8);">
                    <div style="font-size:28px; margin-bottom:8px;">🔖</div>
                    <div style="font-weight:600; font-size:14px; margin-bottom:4px; color:var(--text-primary, #FFF);">No Custom Presets Saved Yet</div>
                    <div style="font-size:12px;">Customize your styling settings and click <b>Save Preset</b> to create your first reusable preset.</div>
                </div>
            `;
            return;
        }

        el.myPresetsList.innerHTML = customPresets.map(p => {
            const st = p.style || {};
            const font = st.fontFamily || 'Montserrat';
            const textColor = st.textColor || '#FFFFFF';
            const activeColor = st.activeWordColor || '#22C55E';
            return `
                <div class="my-preset-card" data-preset-id="${p.id}" style="display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 14px; background:var(--surface-2, #1E293B); border:1px solid var(--border, #334155); border-radius:8px;">
                    <div style="flex:1; min-width:0;">
                        <div style="font-weight:700; font-size:13px; color:var(--text-primary, #FFF); margin-bottom:4px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${p.name}</div>
                        <div style="display:flex; align-items:center; gap:8px; font-size:11px; color:var(--text-secondary, #94A3B8);">
                            <span>${font} • ${st.fontSize || 38}px</span>
                            <span style="display:inline-flex; align-items:center; gap:3px;">
                                <span style="width:8px; height:8px; border-radius:50%; background:${textColor}; display:inline-block;"></span>
                                <span style="width:8px; height:8px; border-radius:50%; background:${activeColor}; display:inline-block;"></span>
                            </span>
                        </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                        <button type="button" class="btn btn-primary btn-sm btn-select-preset" data-id="${p.id}" style="padding:5px 12px; font-size:11px;">
                            Select
                        </button>
                        <button type="button" class="btn btn-secondary btn-sm btn-delete-preset" data-id="${p.id}" style="padding:5px 10px; font-size:11px; color:var(--error, #EF4444);" title="Delete Preset">
                            Delete
                        </button>
                    </div>
                </div>
            `;
        }).join('');

        // Wire Select and Delete buttons
        el.myPresetsList.querySelectorAll('.btn-select-preset').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const preset = customPresets.find(p => p.id === id);
                if (preset && preset.style) {
                    pushHistory();
                    Object.assign(activeStyle, preset.style);
                    state.activePresetId = preset.id;
                    applyStyleToControls(activeStyle);
                    updatePresetCardActiveUI();
                    updateLiveCaptionOverlay();
                    closeMyPresetsModal();
                    showToast(`Preset "${preset.name}" selected!`, 'success', 2500);
                }
            });
        });

        el.myPresetsList.querySelectorAll('.btn-delete-preset').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.getAttribute('data-id');
                const p = customPresets.find(item => item.id === id);
                const name = p ? p.name : 'preset';
                if (!confirm(`Are you sure you want to delete preset "${name}"?`)) return;

                customPresets = customPresets.filter(item => item.id !== id);
                saveCustomPresetsToLocalStorage();

                // Delete from server
                fetch('/api/caption-studio/presets/delete', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ id })
                }).catch(() => {});

                renderMyPresetsList();
                renderPresets();
                showToast(`Preset "${name}" deleted`, 'info', 2000);
            });
        });

        if (window.lucide) window.lucide.createIcons();
    }

    // =========================================================================
    // 12c. DYNAMIC CAPTION TRANSCRIPT EDITOR & REAL-TIME CONTROLS
    // =========================================================================

    function formatTimestamp(sec) {
        if (isNaN(sec) || sec < 0) sec = 0;
        const m = Math.floor(sec / 60);
        const s = Math.floor(sec % 60);
        const ms = Math.floor((sec % 1) * 100);
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
    }

    function parseTimestamp(str) {
        if (!str) return 0;
        str = String(str).trim().replace('s', '');
        if (str.includes(':')) {
            const parts = str.split(':');
            const m = parseFloat(parts[0]) || 0;
            const s = parseFloat(parts[1]) || 0;
            return Math.max(0, m * 60 + s);
        }
        const val = parseFloat(str);
        return isNaN(val) ? 0 : Math.max(0, val);
    }

    function toggleViewMode(targetMode) {
        const mode = targetMode || (state.activeViewMode === 'transcript_editor' ? 'presets_styling' : 'transcript_editor');
        state.activeViewMode = mode;

        if (mode === 'transcript_editor') {
            if (el.colPresets) el.colPresets.style.display = 'none';
            if (el.colSettings) el.colSettings.style.display = 'none';
            if (el.colTranscriptEditor) el.colTranscriptEditor.style.display = 'flex';
            renderTranscriptCards();
        } else {
            if (el.colTranscriptEditor) el.colTranscriptEditor.style.display = 'none';
            if (el.colPresets) el.colPresets.style.display = '';
            if (el.colSettings) el.colSettings.style.display = '';
        }

        updateTopGenerateButtonState();
        if (window.lucide) window.lucide.createIcons();
    }

    function updateTopGenerateButtonState() {
        if (!el.generateCaptionsTopBtn) return;
        const hasCaptions = state.captions && state.captions.length > 0;
        if (hasCaptions) {
            if (state.activeViewMode === 'transcript_editor') {
                el.generateCaptionsTopBtn.innerHTML = `
                    <svg data-lucide="sliders-horizontal" width="15" height="15" style="color:var(--primary);"></svg>
                    <span>Edit Style & Presets</span>
                `;
                el.generateCaptionsTopBtn.title = 'Switch to Styling & Presets';
            } else {
                el.generateCaptionsTopBtn.innerHTML = `
                    <svg data-lucide="file-text" width="15" height="15" style="color:var(--primary);"></svg>
                    <span>Caption Editor</span>
                `;
                el.generateCaptionsTopBtn.title = 'Switch to Caption Transcript Editor';
            }
        } else {
            el.generateCaptionsTopBtn.innerHTML = `
                <svg data-lucide="sparkles" width="15" height="15" style="color:var(--primary);"></svg>
                <span>Generate Caption</span>
            `;
            el.generateCaptionsTopBtn.title = 'Generate Captions using AI';
        }
        if (window.lucide) window.lucide.createIcons();
    }

    function initTranscriptEditorSystem() {
        if (el.openTranscriptFromPresetsBtn) {
            el.openTranscriptFromPresetsBtn.addEventListener('click', () => toggleViewMode('transcript_editor'));
        }
        if (el.openTranscriptFromSettingsBtn) {
            el.openTranscriptFromSettingsBtn.addEventListener('click', () => toggleViewMode('transcript_editor'));
        }
        if (el.backToPresetsBtn) {
            el.backToPresetsBtn.addEventListener('click', () => toggleViewMode('presets_styling'));
        }

        // Toggle Search & Replace Bar
        if (el.toggleSearchReplaceBtn) {
            el.toggleSearchReplaceBtn.addEventListener('click', () => {
                if (!el.transcriptSearchReplaceBar) return;
                const isHidden = el.transcriptSearchReplaceBar.style.display === 'none';
                el.transcriptSearchReplaceBar.style.display = isHidden ? 'flex' : 'none';
                if (isHidden && el.transcriptFindInput) {
                    el.transcriptFindInput.focus();
                }
            });
        }

        if (el.closeSearchBarBtn) {
            el.closeSearchBarBtn.addEventListener('click', () => {
                if (el.transcriptSearchReplaceBar) el.transcriptSearchReplaceBar.style.display = 'none';
                searchTranscriptText('');
            });
        }

        if (el.transcriptFindInput) {
            el.transcriptFindInput.addEventListener('input', (e) => {
                searchTranscriptText(e.target.value);
            });
        }

        if (el.replaceAllBtn) {
            el.replaceAllBtn.addEventListener('click', () => {
                const findStr = el.transcriptFindInput ? el.transcriptFindInput.value : '';
                const replaceStr = el.transcriptReplaceInput ? el.transcriptReplaceInput.value : '';
                replaceAllTranscriptText(findStr, replaceStr);
            });
        }

        if (el.replaceNextBtn) {
            el.replaceNextBtn.addEventListener('click', () => {
                const findStr = el.transcriptFindInput ? el.transcriptFindInput.value : '';
                const replaceStr = el.transcriptReplaceInput ? el.transcriptReplaceInput.value : '';
                replaceNextTranscriptText(findStr, replaceStr);
            });
        }

        // Add Line Button
        if (el.addTranscriptLineBtn) {
            el.addTranscriptLineBtn.addEventListener('click', () => addNewTranscriptLine());
        }

        // Empty state buttons
        if (el.emptyGenCaptionsBtn) {
            el.emptyGenCaptionsBtn.addEventListener('click', () => openGenerateModal());
        }
        if (el.emptyImportCaptionsBtn) {
            el.emptyImportCaptionsBtn.addEventListener('click', () => {
                if (el.captionFileInput) el.captionFileInput.click();
            });
        }

        // Toolbar buttons
        if (el.transcriptRegenBtn) {
            el.transcriptRegenBtn.addEventListener('click', () => openGenerateModal());
        }
        if (el.transcriptExportSrtBtn) {
            el.transcriptExportSrtBtn.addEventListener('click', () => exportSrtToFile());
        }
    }

    function renderTranscriptCards() {
        if (!el.transcriptCardsContainer) return;
        const total = state.captions ? state.captions.length : 0;
        if (el.transcriptCountBadge) {
            el.transcriptCountBadge.textContent = `${total} ${total === 1 ? 'Segment' : 'Segments'}`;
        }

        if (total === 0) {
            if (el.transcriptEmptyState) el.transcriptEmptyState.style.display = 'flex';
            if (el.transcriptCardsContainer) el.transcriptCardsContainer.style.display = 'none';
            return;
        }

        if (el.transcriptEmptyState) el.transcriptEmptyState.style.display = 'none';
        if (el.transcriptCardsContainer) el.transcriptCardsContainer.style.display = 'flex';

        el.transcriptCardsContainer.innerHTML = '';

        state.captions.forEach((cap, idx) => {
            const card = document.createElement('div');
            card.className = 'transcript-segment-card';
            card.id = `transcriptCard_${idx}`;
            card.setAttribute('data-idx', idx);

            const durationSec = Math.max(0, cap.end - cap.start).toFixed(2);

            card.innerHTML = `
                <div class="card-meta-row">
                    <div class="card-meta-left">
                        <span class="segment-number">#${idx + 1}</span>
                        <button type="button" class="btn-card-play" title="Play from here" data-action="play" data-idx="${idx}">
                            <svg data-lucide="play" width="11" height="11"></svg>
                        </button>
                        <div class="timestamp-group">
                            <div class="ts-input-wrap">
                                <label>Start</label>
                                <input type="text" class="ts-input start-ts" value="${formatTimestamp(cap.start)}" data-idx="${idx}">
                            </div>
                            <span class="ts-arrow">→</span>
                            <div class="ts-input-wrap">
                                <label>End</label>
                                <input type="text" class="ts-input end-ts" value="${formatTimestamp(cap.end)}" data-idx="${idx}">
                            </div>
                        </div>
                        <span class="card-duration-badge" id="cardDur_${idx}">${durationSec}s</span>
                    </div>
                    <div class="card-actions-right">
                        <button type="button" class="btn-card-action split-seg-btn" title="Split into two lines" data-action="split" data-idx="${idx}">
                            <svg data-lucide="scissors" width="12" height="12"></svg>
                            <span>Split</span>
                        </button>
                        <button type="button" class="btn-card-action merge-seg-btn" title="Merge with next line" data-action="merge" data-idx="${idx}">
                            <svg data-lucide="git-merge" width="12" height="12"></svg>
                            <span>Merge</span>
                        </button>
                        <button type="button" class="btn-card-action delete-seg-btn" title="Delete segment" data-action="delete" data-idx="${idx}">
                            <svg data-lucide="trash-2" width="12" height="12"></svg>
                        </button>
                    </div>
                </div>
                <div class="card-text-row">
                    <textarea class="transcript-text-input" rows="1" data-idx="${idx}" placeholder="Caption line text...">${cap.text || ''}</textarea>
                </div>
            `;

            // Wire Card Events
            // 1. Play Button
            const playBtn = card.querySelector('[data-action="play"]');
            if (playBtn) {
                playBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    seekAndPlayAt(cap.start);
                });
            }

            // 2. Click on card row (outside textarea/input) seeks video
            card.addEventListener('click', (e) => {
                if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'TEXTAREA' && !e.target.closest('button')) {
                    seekAndPlayAt(cap.start);
                }
            });

            // 3. Start Timestamp Input
            const startInput = card.querySelector('.start-ts');
            if (startInput) {
                startInput.addEventListener('change', function () {
                    const parsed = parseTimestamp(this.value);
                    if (parsed >= 0 && parsed < cap.end) {
                        pushHistory();
                        cap.start = Number(parsed.toFixed(2));
                        this.value = formatTimestamp(cap.start);
                        const durEl = document.getElementById(`cardDur_${idx}`);
                        if (durEl) durEl.textContent = `${Math.max(0, cap.end - cap.start).toFixed(2)}s`;
                        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
                        updateLiveCaptionOverlay();
                        debouncedSaveCaptionState(800);
                    } else {
                        showToast('Start time must be before end time', 'warning');
                        this.value = formatTimestamp(cap.start);
                    }
                });
            }

            // 4. End Timestamp Input
            const endInput = card.querySelector('.end-ts');
            if (endInput) {
                endInput.addEventListener('change', function () {
                    const parsed = parseTimestamp(this.value);
                    if (parsed > cap.start) {
                        pushHistory();
                        cap.end = Number(parsed.toFixed(2));
                        this.value = formatTimestamp(cap.end);
                        const durEl = document.getElementById(`cardDur_${idx}`);
                        if (durEl) durEl.textContent = `${Math.max(0, cap.end - cap.start).toFixed(2)}s`;
                        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
                        updateLiveCaptionOverlay();
                        debouncedSaveCaptionState(800);
                    } else {
                        showToast('End time must be after start time', 'warning');
                        this.value = formatTimestamp(cap.end);
                    }
                });
            }

            // 5. Inline Textarea Real-time Editing
            const textarea = card.querySelector('.transcript-text-input');
            if (textarea) {
                // Auto-expand height
                textarea.addEventListener('input', function () {
                    this.style.height = 'auto';
                    this.style.height = `${this.scrollHeight}px`;
                    handleCaptionTextEdit(idx, this.value);
                });

                // Auto-fit on render
                setTimeout(() => {
                    textarea.style.height = 'auto';
                    textarea.style.height = `${textarea.scrollHeight}px`;
                }, 0);
            }

            // 6. Split Button
            const splitBtn = card.querySelector('[data-action="split"]');
            if (splitBtn) {
                splitBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const cursor = textarea ? textarea.selectionStart : undefined;
                    splitCaptionSegment(idx, cursor);
                });
            }

            // 7. Merge Button
            const mergeBtn = card.querySelector('[data-action="merge"]');
            if (mergeBtn) {
                mergeBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    mergeCaptionWithNext(idx);
                });
            }

            // 8. Delete Button
            const delBtn = card.querySelector('[data-action="delete"]');
            if (delBtn) {
                delBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    deleteCaptionSegment(idx);
                });
            }

            el.transcriptCardsContainer.appendChild(card);
        });

        if (window.lucide) window.lucide.createIcons();
        if (state.videoElement) {
            syncActiveTranscriptCard(state.videoElement.currentTime);
        }
    }

    function seekAndPlayAt(sec) {
        if (!state.videoElement) return;
        state.videoElement.currentTime = sec;
        state.videoElement.play().catch(() => {});
        updateLiveCaptionOverlay();
    }

    function handleCaptionTextEdit(idx, newText) {
        if (!state.captions[idx]) return;
        state.captions[idx].text = newText;

        // Distribute word timings proportionally across the new text
        const words = newText.trim().split(/\s+/).filter(Boolean);
        const segStart = state.captions[idx].start;
        const segEnd = state.captions[idx].end;
        const dur = Math.max(0.2, segEnd - segStart);
        const step = dur / (words.length || 1);

        state.captions[idx].words = words.map((w, wIdx) => ({
            text: w,
            start: Number((segStart + wIdx * step).toFixed(2)),
            end: Number((segStart + (wIdx + 1) * step).toFixed(2))
        }));

        // Invalidate DOM cache so 9:16 mobile video preview immediately reflects typed text
        if (el.captionDragBox) {
            el.captionDragBox.removeAttribute('data-current-text');
        }
        updateLiveCaptionOverlay();

        if (typeof debouncedSaveCaptionState === 'function') {
            debouncedSaveCaptionState(800);
        }
    }

    function syncActiveTranscriptCard(currentTime) {
        if (!state.captions || state.captions.length === 0) return;
        if (state.activeViewMode !== 'transcript_editor') return;

        const activeIdx = state.captions.findIndex(c => currentTime >= c.start && currentTime <= c.end);
        if (activeIdx === state.activeSegmentIdx) return;

        if (state.activeSegmentIdx !== -1) {
            const prevCard = document.getElementById(`transcriptCard_${state.activeSegmentIdx}`);
            if (prevCard) prevCard.classList.remove('is-active-playback');
        }

        state.activeSegmentIdx = activeIdx;

        if (activeIdx !== -1) {
            const activeCard = document.getElementById(`transcriptCard_${activeIdx}`);
            if (activeCard) {
                activeCard.classList.add('is-active-playback');
                // Auto-scroll into view smoothly if user is not actively typing
                const activeElem = document.activeElement;
                const isEditing = activeElem && (activeElem.tagName === 'INPUT' || activeElem.tagName === 'TEXTAREA') && activeCard.contains(activeElem);
                if (!isEditing) {
                    activeCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            }
        }
    }

    function addNewTranscriptLine() {
        pushHistory();
        const curTime = state.videoElement ? Number(state.videoElement.currentTime.toFixed(2)) : 0;
        const dur = 2.0;

        const newLine = {
            start: curTime,
            end: Number((curTime + dur).toFixed(2)),
            text: 'New caption line',
            words: [
                { text: 'New', start: curTime, end: Number((curTime + 0.6).toFixed(2)) },
                { text: 'caption', start: Number((curTime + 0.6).toFixed(2)), end: Number((curTime + 1.3).toFixed(2)) },
                { text: 'line', start: Number((curTime + 1.3).toFixed(2)), end: Number((curTime + 2.0).toFixed(2)) }
            ]
        };

        state.captions.push(newLine);
        state.captions.sort((a, b) => a.start - b.start);
        const newIdx = state.captions.indexOf(newLine);

        renderTranscriptCards();
        if (state.videoElement) state.videoElement.currentTime = newLine.start;
        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
        updateLiveCaptionOverlay();

        setTimeout(() => {
            const card = document.getElementById(`transcriptCard_${newIdx}`);
            if (card) {
                const ta = card.querySelector('.transcript-text-input');
                if (ta) {
                    ta.focus();
                    ta.select();
                }
                card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        }, 60);

        debouncedSaveCaptionState(500);
        showToast('+ Added new caption segment', 'success', 2000);
    }

    function splitCaptionSegment(idx, cursorPosition) {
        const cap = state.captions[idx];
        if (!cap) return;
        pushHistory();

        const fullText = cap.text || '';
        let part1 = '', part2 = '';

        if (cursorPosition !== undefined && cursorPosition > 0 && cursorPosition < fullText.length) {
            part1 = fullText.slice(0, cursorPosition).trim();
            part2 = fullText.slice(cursorPosition).trim();
        } else {
            const words = fullText.split(' ').filter(Boolean);
            if (words.length <= 1) {
                const midChar = Math.floor(fullText.length / 2);
                part1 = fullText.slice(0, midChar).trim();
                part2 = fullText.slice(midChar).trim();
            } else {
                const midWord = Math.ceil(words.length / 2);
                part1 = words.slice(0, midWord).join(' ').trim();
                part2 = words.slice(midWord).join(' ').trim();
            }
        }

        if (!part1) part1 = 'Part 1';
        if (!part2) part2 = 'Part 2';

        const start = cap.start;
        const end = cap.end;
        const dur = end - start;
        const ratio = Math.max(0.2, Math.min(0.8, part1.length / (part1.length + part2.length || 1)));
        const midTime = Number((start + dur * ratio).toFixed(2));

        const seg1 = {
            start: start,
            end: midTime,
            text: part1,
            words: []
        };
        const seg2 = {
            start: midTime,
            end: end,
            text: part2,
            words: []
        };

        state.captions.splice(idx, 1, seg1, seg2);
        renderTranscriptCards();
        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
        updateLiveCaptionOverlay();
        showToast(`Segment #${idx + 1} split into two lines`, 'success');
        debouncedSaveCaptionState(500);
    }

    function mergeCaptionWithNext(idx) {
        if (idx < 0 || idx >= state.captions.length - 1) {
            showToast('No next segment to merge with', 'warning');
            return;
        }
        pushHistory();
        const cur = state.captions[idx];
        const next = state.captions[idx + 1];

        cur.text = `${cur.text.trim()} ${next.text.trim()}`;
        cur.end = Math.max(cur.end, next.end);
        cur.words = (cur.words || []).concat(next.words || []);

        state.captions.splice(idx + 1, 1);
        renderTranscriptCards();
        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
        updateLiveCaptionOverlay();
        showToast(`Merged segment #${idx + 1} with next`, 'success');
        debouncedSaveCaptionState(500);
    }

    function deleteCaptionSegment(idx) {
        if (idx < 0 || idx >= state.captions.length) return;
        pushHistory();
        state.captions.splice(idx, 1);
        renderTranscriptCards();
        if (el.captionDragBox) el.captionDragBox.removeAttribute('data-current-text');
        updateLiveCaptionOverlay();
        showToast(`Deleted segment #${idx + 1}`, 'info', 2000);
        debouncedSaveCaptionState(500);
    }

    function searchTranscriptText(query) {
        query = (query || '').trim().toLowerCase();
        if (!query) {
            if (el.transcriptSearchCountPill) el.transcriptSearchCountPill.textContent = '0 matches';
            document.querySelectorAll('.transcript-segment-card').forEach(c => {
                c.style.opacity = '1';
                c.style.borderColor = '#2A2D37';
            });
            return;
        }

        let matchCount = 0;
        state.captions.forEach((cap, idx) => {
            const card = document.getElementById(`transcriptCard_${idx}`);
            const hasMatch = (cap.text || '').toLowerCase().includes(query);
            if (hasMatch) {
                matchCount++;
                if (card) {
                    card.style.opacity = '1';
                    card.style.borderColor = '#10B981';
                }
            } else {
                if (card) {
                    card.style.opacity = '0.35';
                    card.style.borderColor = '#2A2D37';
                }
            }
        });

        if (el.transcriptSearchCountPill) {
            el.transcriptSearchCountPill.textContent = `${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`;
        }
    }

    function replaceNextTranscriptText(findStr, replaceStr) {
        if (!findStr) {
            showToast('Enter text to find', 'warning');
            return;
        }
        pushHistory();
        const regex = new RegExp(findStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
        let replaced = false;

        for (let i = 0; i < state.captions.length; i++) {
            const cap = state.captions[i];
            if (regex.test(cap.text || '')) {
                cap.text = cap.text.replace(regex, replaceStr);
                handleCaptionTextEdit(i, cap.text);
                replaced = true;
                showToast(`Replaced in segment #${i + 1}`, 'success');
                break;
            }
        }

        if (replaced) {
            renderTranscriptCards();
            searchTranscriptText(findStr);
        } else {
            showToast(`No more matches for "${findStr}"`, 'info');
        }
    }

    function replaceAllTranscriptText(findStr, replaceStr) {
        if (!findStr) {
            showToast('Enter text to find', 'warning');
            return;
        }
        pushHistory();
        let total = 0;
        const regex = new RegExp(findStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');

        state.captions.forEach((cap, i) => {
            const matches = (cap.text || '').match(regex);
            if (matches) {
                total += matches.length;
                cap.text = cap.text.replace(regex, replaceStr);
                handleCaptionTextEdit(i, cap.text);
            }
        });

        if (total > 0) {
            renderTranscriptCards();
            showToast(`✓ Replaced ${total} occurrence(s)`, 'success');
            searchTranscriptText(findStr);
            debouncedSaveCaptionState(500);
        } else {
            showToast(`No matches found for "${findStr}"`, 'info');
        }
    }

    function exportSrtToFile() {
        if (!state.captions || state.captions.length === 0) {
            showToast('No captions to export', 'warning');
            return;
        }
        let srt = '';
        state.captions.forEach((c, idx) => {
            const sH = Math.floor(c.start / 3600);
            const sM = Math.floor((c.start % 3600) / 60);
            const sS = Math.floor(c.start % 60);
            const sMs = Math.floor((c.start % 1) * 1000);

            const eH = Math.floor(c.end / 3600);
            const eM = Math.floor((c.end % 3600) / 60);
            const eS = Math.floor(c.end % 60);
            const eMs = Math.floor((c.end % 1) * 1000);

            const pad = (n, len = 2) => String(n).padStart(len, '0');
            const startStr = `${pad(sH)}:${pad(sM)}:${pad(sS)},${pad(sMs, 3)}`;
            const endStr = `${pad(eH)}:${pad(eM)}:${pad(eS)},${pad(eMs, 3)}`;

            srt += `${idx + 1}\n${startStr} --> ${endStr}\n${c.text}\n\n`;
        });

        const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const stem = state.serverFilename ? state.serverFilename.replace(/\.[^/.]+$/, '') : 'captions';
        a.download = `${stem}.srt`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('Downloaded captions.srt', 'success');
    }

    // =========================================================================
    // 13. EXPORT VIDEO MODAL & FFMPEG RENDER
    // =========================================================================
    function initExportModal() {
        if (!el.exportVideoModal) return;

        if (el.exportModalCloseBtn) {
            el.exportModalCloseBtn.addEventListener('click', closeExportModal);
        }
        if (el.exportCancelBtn) {
            el.exportCancelBtn.addEventListener('click', closeExportModal);
        }

        if (el.exportStartRenderBtn) {
            el.exportStartRenderBtn.addEventListener('click', () => {
                triggerExportRender();
            });
        }

        // Quick Subtitles Only Downloads
        if (el.exportSrtOnlyBtn) {
            el.exportSrtOnlyBtn.addEventListener('click', () => exportSubtitlesOnly('srt'));
        }
        if (el.exportVttOnlyBtn) {
            el.exportVttOnlyBtn.addEventListener('click', () => exportSubtitlesOnly('vtt'));
        }
        if (el.exportJsonOnlyBtn) {
            el.exportJsonOnlyBtn.addEventListener('click', () => exportSubtitlesOnly('json'));
        }
    }

    function openExportModal() {
        if (!el.exportVideoModal) return;
        el.exportVideoModal.style.display = 'flex';
        // Respect global default export format from Settings
        const defaultFmt = localStorage.getItem('upclip_export_format') || 'mp4';
        if (el.exportFormatSelect) {
            el.exportFormatSelect.value = defaultFmt;
        }
        if (el.exportProgressPanel) el.exportProgressPanel.style.display = 'none';
        if (el.exportDownloadLinkBtn) el.exportDownloadLinkBtn.style.display = 'none';
        if (el.exportStartRenderBtn) {
            el.exportStartRenderBtn.style.display = 'inline-flex';
            el.exportStartRenderBtn.disabled = false;
        }
    }

    function closeExportModal() {
        if (el.exportVideoModal) {
            el.exportVideoModal.style.display = 'none';
        }
    }

    async function triggerExportRender() {
        if (!state.serverFilename) {
            showToast('Video source is not ready for export.', 'warning');
            return;
        }

        // If no captions generated yet, create sample burned captions so user gets a captioned video
        const captionsToExport = (state.captions && state.captions.length > 0) ? state.captions : getFallbackDemoCaptions();

        if (el.exportProgressPanel) el.exportProgressPanel.style.display = 'flex';
        if (el.exportProgressSpinner) el.exportProgressSpinner.style.display = 'block';
        if (el.exportStatusText) el.exportStatusText.textContent = 'Preparing high-fidelity 1080x1920 canvas frames...';
        if (el.exportProgressBar) el.exportProgressBar.style.width = '5%';
        if (el.exportStartRenderBtn) el.exportStartRenderBtn.disabled = true;

        let exportFrames = [];
        try {
            if (window.CaptionCanvasRenderer && typeof window.CaptionCanvasRenderer.renderExportFrames === 'function') {
                exportFrames = await window.CaptionCanvasRenderer.renderExportFrames(
                    captionsToExport,
                    activeStyle,
                    state.customAssets,
                    {},
                    (progressPct) => {
                        if (el.exportStatusText) {
                            el.exportStatusText.textContent = `Rendering Canvas Frames... ${progressPct}%`;
                        }
                        if (el.exportProgressBar) {
                            el.exportProgressBar.style.width = `${Math.min(75, Math.round(progressPct * 0.75))}%`;
                        }
                    }
                );
            }
        } catch (frameErr) {
            console.warn('Canvas frame generation fallback to server renderer:', frameErr);
            exportFrames = [];
        }

        if (el.exportStatusText) el.exportStatusText.textContent = 'Compositing video with burned captions via FFmpeg...';
        if (el.exportProgressBar) el.exportProgressBar.style.width = '80%';

        const payload = {
            videoFileName: state.serverFilename,
            captions: captionsToExport,
            frames: exportFrames,
            style: {
                ...activeStyle,
                id: state.activePresetId || activeStyle.id || '',
                preset_id: state.activePresetId || activeStyle.id || '',
                twoLineHierarchy: Boolean(activeStyle.twoLineHierarchy || activeStyle.two_line_hierarchy),
                keywordScale: parseFloat(activeStyle.keywordScale || activeStyle.keyword_scale || 1.0),
                emphasisColor: activeStyle.emphasisColor || activeStyle.emphasis_color || '',
            },
            project_id: state.projectId || '',
            resolution: el.exportResolutionSelect ? el.exportResolutionSelect.value : '9:16_1080p',
            fps: el.exportFpsSelect ? parseInt(el.exportFpsSelect.value, 10) : 30,
            format: el.exportFormatSelect ? el.exportFormatSelect.value : 'mp4',
            watermark: state.viralEnhancements.watermark.enabled ? state.viralEnhancements.watermark : null,
            outro_cta: state.viralEnhancements.outro_cta.enabled ? state.viralEnhancements.outro_cta : null,
            sfx: state.viralEnhancements.sfx.enabled ? state.viralEnhancements.sfx : null,
        };

        fetch('/api/export-video', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        })
        .then(r => r.json())
        .then(res => {
            if (res.success && res.download_url) {
                if (el.exportProgressBar) el.exportProgressBar.style.width = '100%';
                if (el.exportProgressSpinner) el.exportProgressSpinner.style.display = 'none';
                if (el.exportStatusText) el.exportStatusText.textContent = '✓ Render Complete! Downloading video...';
                if (el.exportStartRenderBtn) el.exportStartRenderBtn.style.display = 'none';
                if (el.exportDownloadLinkBtn) {
                    el.exportDownloadLinkBtn.href = res.download_url;
                    el.exportDownloadLinkBtn.download = res.filename || 'captioned_video.mp4';
                    el.exportDownloadLinkBtn.style.display = 'inline-flex';
                }

                // Automatic direct download trigger
                const autoLink = document.createElement('a');
                autoLink.href = res.download_url;
                autoLink.download = res.filename || 'captioned_video.mp4';
                document.body.appendChild(autoLink);
                autoLink.click();
                autoLink.remove();

                showToast('Render Complete! Video downloaded.', 'success', 4000);
            } else {
                if (el.exportProgressPanel) el.exportProgressPanel.style.display = 'none';
                if (el.exportStartRenderBtn) el.exportStartRenderBtn.disabled = false;
                showToast(res.error || 'Video rendering failed', 'error');
            }
        })
        .catch(err => {
            if (el.exportProgressPanel) el.exportProgressPanel.style.display = 'none';
            if (el.exportStartRenderBtn) el.exportStartRenderBtn.disabled = false;
            showToast(`Render error: ${err.message}`, 'error');
        });
    }

    function exportSubtitlesOnly(format) {
        const captionsToExport = (state.captions && state.captions.length > 0) ? state.captions : getFallbackDemoCaptions();
        fetch('/api/caption-studio/export-captions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                captions: captionsToExport,
                format: format,
                project_id: state.projectId || ''
            })
        })
        .then(r => r.json())
        .then(res => {
            if (res.success && res.files && res.files[format]) {
                const url = res.files[format].url;
                const link = document.createElement('a');
                link.href = url;
                link.download = res.files[format].filename;
                document.body.appendChild(link);
                link.click();
                link.remove();
                showToast(`Downloaded .${format.toUpperCase()} subtitles`, 'success');
            } else {
                showToast(res.error || 'Failed to export subtitles', 'error');
            }
        })
        .catch(err => {
            showToast(`Subtitle export error: ${err.message}`, 'error');
        });
    }

    function getFallbackDemoCaptions() {
        return [
            {
                id: 'demo_1',
                text: 'CREATING VIRAL SHORTS',
                start: 0.0,
                end: 3.0,
                words: [
                    { text: 'CREATING', start: 0.0, end: 1.0 },
                    { text: 'VIRAL', start: 1.0, end: 2.0 },
                    { text: 'SHORTS', start: 2.0, end: 3.0 },
                ]
            }
        ];
    }

    // =========================================================================
    // 14. LIVE CAPTION OVERLAY RENDERING & KARAOKE SYNC (100% WYSIWYG CANVAS)
    // =========================================================================
    function renderCurrentCaptionToCanvas(currentTime) {
        const canvas = el.captionRenderCanvas;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        if (window.CaptionCanvasRenderer && typeof window.CaptionCanvasRenderer.drawCaptionFrame === 'function') {
            const curT = (typeof currentTime === 'number') ? currentTime : (el.captionVideo ? el.captionVideo.currentTime : 1.2);
            window.CaptionCanvasRenderer.drawCaptionFrame(ctx, curT, state.captions, activeStyle, state.customAssets);
        }
    }

    function syncCaptionsToTime(currentTime) {
        // Sync active transcript card in Transcript Editor
        syncActiveTranscriptCard(currentTime);

        // Render synchronous 1080x1920 canvas frame
        renderCurrentCaptionToCanvas(currentTime);

        if (!state.captions || state.captions.length === 0) {
            // Keep default preview tokens visible so user can adjust styles
            return;
        }

        const curCap = state.captions.find(c => currentTime >= c.start && currentTime <= c.end);
        const box = el.captionDragBox;
        if (!box) return;

        if (!curCap) {
            // No spoken caption at this moment
            box.style.opacity = '0';
            return;
        }

        box.style.opacity = '1';
        renderCaptionWords(curCap, currentTime);
    }

    function renderCaptionWords(cap, currentTime) {
        const box = el.captionDragBox;
        if (!box) return;

        const words = cap.words && cap.words.length > 0 ? cap.words : cap.text.split(' ').map(w => ({ text: w, start: cap.start, end: cap.end }));

        const presetId = (activeStyle.preset_id || activeStyle.id || '').toLowerCase();
        const twoLine = Boolean(activeStyle.twoLineHierarchy || activeStyle.two_line_hierarchy);
        const kwScale = parseFloat(activeStyle.keywordScale || activeStyle.keyword_scale || 1.0);

        // Determine split index for two-line hierarchy
        let breakAfterIdx = -1;
        if (words.length >= 2) {
            if (presetId === 'cinematic_creator') {
                breakAfterIdx = Math.max(0, Math.floor(words.length / 2) - 1);
            } else if (presetId === 'bold_keyword_yellow') {
                breakAfterIdx = 0;
            } else if (presetId === 'editorial_layered') {
                breakAfterIdx = 0;
            } else if (twoLine || kwScale > 1.15) {
                breakAfterIdx = words.length <= 3 ? 0 : Math.max(0, Math.floor(words.length / 2) - 1);
            }
        }

        // Rebuild tokens if text or hierarchy layout changed
        const currentKey = `${words.map(w => w.text).join(' ')}__${presetId}__${breakAfterIdx}`;
        if (box.getAttribute('data-current-text') !== currentKey) {
            box.setAttribute('data-current-text', currentKey);
            box.innerHTML = '';
            words.forEach((w, idx) => {
                const span = document.createElement('span');
                span.className = 'caption-word-token';
                span.id = `capWord_${idx}`;
                span.textContent = w.text;
                span.setAttribute('data-word-idx', idx);
                box.appendChild(span);

                if (idx === breakAfterIdx && breakAfterIdx < words.length - 1) {
                    const br = document.createElement('div');
                    br.className = 'caption-flex-break';
                    br.style.flexBasis = '100%';
                    br.style.width = '100%';
                    br.style.height = '0';
                    br.style.margin = '0';
                    br.style.padding = '0';
                    box.appendChild(br);
                }
            });
        }

        // Highlight active word
        const tokens = box.querySelectorAll('.caption-word-token');
        words.forEach((w, idx) => {
            const span = tokens[idx];
            if (!span) return;
            const isWordActive = (currentTime >= w.start && currentTime <= w.end) || (idx === 0 && words.length === 1);
            if (isWordActive) {
                span.classList.add('active-karaoke-word');
            } else {
                span.classList.remove('active-karaoke-word');
            }
        });

        applyActiveStyleToDOM();
        renderCurrentCaptionToCanvas(el.captionVideo ? el.captionVideo.currentTime : 1.2);
    }

    function updateLiveCaptionOverlay() {
        const overlay = el.captionOverlayContainer;
        const box = el.captionDragBox;
        if (!overlay || !box) return;

        // Position Y & Scale & Rotation
        overlay.style.top = `${activeStyle.posYPercent}%`;
        const scaleVal = (activeStyle.scale || 100) / 100;
        const tiltDeg = activeStyle.tiltRotation || 0;
        box.style.transform = `scale(${scaleVal}) rotate(${tiltDeg}deg)`;

        // Horizontal Alignment
        const alignVal = activeStyle.textAlign === 'left' ? 'flex-start' :
                         activeStyle.textAlign === 'right' ? 'flex-end' : 'center';
        box.style.justifyContent = alignVal;
        overlay.style.justifyContent = alignVal;
        box.style.textAlign = activeStyle.textAlign || 'center';

        // Max Lines Wrapping
        if (activeStyle.maxLines === '1') {
            box.style.maxWidth = '92%';
            box.style.whiteSpace = 'nowrap';
            box.style.flexWrap = 'nowrap';
        } else if (activeStyle.maxLines === '2') {
            box.style.maxWidth = '84%';
            box.style.whiteSpace = 'normal';
            box.style.flexWrap = 'wrap';
        } else if (activeStyle.maxLines === '3') {
            box.style.maxWidth = '78%';
            box.style.whiteSpace = 'normal';
            box.style.flexWrap = 'wrap';
        } else {
            box.style.maxWidth = '88%';
            box.style.whiteSpace = 'normal';
            box.style.flexWrap = 'wrap';
        }

        // Demo fallback if no captions loaded
        if (!state.captions || state.captions.length === 0) {
            renderCaptionWords({
                text: 'CREATING HIGH RETENTION VIRAL REELS',
                start: 0,
                end: 3,
                words: [
                    { text: 'CREATING', start: 0, end: 0.6 },
                    { text: 'HIGH', start: 0.6, end: 1.2 },
                    { text: 'RETENTION', start: 1.2, end: 1.8 },
                    { text: 'VIRAL', start: 1.8, end: 2.4 },
                    { text: 'REELS', start: 2.4, end: 3.0 }
                ]
            }, 1.5);
        }

        // Full-Line Background Box
        if (activeStyle.bgMode === 'semi') {
            box.style.background = `rgba(15, 23, 42, ${(activeStyle.bgOpacity || 65) / 100})`;
            box.style.borderRadius = `${activeStyle.bgRadius || 8}px`;
            box.style.padding = `${activeStyle.bgPadding || 8}px 14px`;
            box.style.border = 'none';
        } else if (activeStyle.bgMode === 'solid') {
            box.style.background = activeStyle.bgColor || '#000000';
            box.style.borderRadius = `${activeStyle.bgRadius || 6}px`;
            box.style.padding = `${activeStyle.bgPadding || 6}px 12px`;
            box.style.border = 'none';
        } else {
            box.style.background = 'transparent';
            box.style.padding = '0';
            box.style.border = 'none';
        }

        applyActiveStyleToDOM();
        renderCurrentCaptionToCanvas(el.captionVideo ? el.captionVideo.currentTime : 1.2);
    }

    function applyActiveStyleToDOM() {
        const box = el.captionDragBox;
        if (!box) return;

        // Text Stroke
        const hasStroke = activeStyle.strokeEnabled && (activeStyle.strokeWidth > 0);
        const strokeStr = hasStroke ? `${activeStyle.strokeWidth || 3}px ${activeStyle.strokeColor || '#000000'}` : 'none';

        // Text Shadow / Neon Glow / 3D Extrusion Shadow
        let textShadow = 'none';
        if (activeStyle.threeDShadowEnabled) {
            const depth = Math.max(1, activeStyle.threeDDepth || 4);
            const col = activeStyle.threeDColor || '#000000';
            const steps = [];
            for (let s = 1; s <= depth; s++) {
                steps.push(`${s}px ${s}px 0px ${col}`);
            }
            textShadow = steps.join(', ');
        } else if (activeStyle.glowEnabled) {
            const radius = activeStyle.glowBlur || 14;
            const spread = activeStyle.glowSpread || 4;
            const col = activeStyle.glowColor || '#10B981';
            textShadow = `0 0 ${radius}px ${col}, 0 0 ${radius + spread}px ${col}`;
        } else if (activeStyle.shadowEnabled) {
            textShadow = `${activeStyle.shadowX || 0}px ${activeStyle.shadowY || 3}px ${activeStyle.shadowBlur || 8}px ${activeStyle.shadowColor || '#000000'}`;
        }

        // Casing & Opacity
        const textTransform = activeStyle.textCase === 'uppercase' ? 'uppercase' :
                              activeStyle.textCase === 'capitalize' ? 'capitalize' : 'none';
        const baseAlpha = (activeStyle.textOpacity !== undefined ? activeStyle.textOpacity : 100) / 100;
        const inactiveAlpha = ((activeStyle.inactiveWordOpacity !== undefined ? activeStyle.inactiveWordOpacity : 100) / 100) * baseAlpha;

        // Animation classes & variables
        box.style.setProperty('--anim-duration', `${activeStyle.animDuration || 0.35}s`);
        box.style.setProperty('--anim-glow-color', activeStyle.glowColor || '#10B981');
        const animCls = `anim-${activeStyle.animation || 'popInSpring'}`;

        const words = box.querySelectorAll('.caption-word-token');
        const numWords = words.length;
        const baseFontSize = activeStyle.fontSize || 42;
        const is2Line = Boolean(activeStyle.visualHierarchy || activeStyle.twoLineHierarchy);

        words.forEach((w, idx) => {
            const isKaraokeActive = w.classList.contains('active-karaoke-word');
            let wordFontSize = baseFontSize;
            w.style.fontFamily = `"${activeStyle.fontFamily || 'Montserrat'}", sans-serif`;
            w.style.fontWeight = activeStyle.fontWeight || '800';
            w.style.fontStyle = activeStyle.isItalic ? 'italic' : 'normal';
            w.style.letterSpacing = `${activeStyle.letterSpacing || 0}px`;
            w.style.lineHeight = `${activeStyle.lineHeight || 1.2}`;
            w.style.textTransform = textTransform;
            w.style.webkitTextStroke = strokeStr;
            w.style.textShadow = textShadow;

            // 2-Line Visual Hierarchy
            if (is2Line && numWords >= 2) {
                const split = Math.max(1, Math.floor(numWords / 2));
                if (idx < split) {
                    wordFontSize = Math.round(baseFontSize * 0.75);
                    w.style.opacity = `${inactiveAlpha * 0.9}`;
                } else {
                    wordFontSize = Math.round(baseFontSize * 1.05);
                    w.style.fontWeight = '900';
                    if (activeStyle.accentFontFamily && activeStyle.accentFontFamily !== activeStyle.fontFamily) {
                        w.style.fontFamily = `"${activeStyle.accentFontFamily}", sans-serif`;
                    }
                }
            }
            w.style.fontSize = `${wordFontSize}px`;

            // Active vs Inactive Colors
            if (isKaraokeActive) {
                w.style.color = activeStyle.activeWordColor || '#10B981';
                w.style.opacity = `${baseAlpha}`;

                // Word Pill Background Accent
                if (activeStyle.wordPillEnabled) {
                    w.style.background = activeStyle.wordPillColor || activeStyle.wordBoxColor || '#10B981';
                    w.style.borderRadius = `${activeStyle.wordPillRadius !== undefined ? activeStyle.wordPillRadius : 8}px`;
                    w.style.padding = `${activeStyle.wordPillPaddingY || 4}px ${activeStyle.wordPillPaddingX || 12}px`;
                    w.style.display = 'inline-block';
                    w.style.boxDecorationBreak = 'clone';
                    w.style.webkitBoxDecorationBreak = 'clone';
                } else {
                    w.style.background = 'transparent';
                    w.style.padding = '0 2px';
                }

                // Animation Class on Active Word
                w.className = `caption-word-token active-karaoke-word ${animCls}`;
            } else {
                w.style.color = activeStyle.inactiveWordColor || activeStyle.textColor || '#9CA3AF';
                w.style.opacity = `${inactiveAlpha}`;
                w.style.background = 'transparent';
                w.style.padding = '0 2px';
                w.className = 'caption-word-token';
            }

            // Multi-Color Gradient Fill (applies to base text or inactive words)
            if (activeStyle.gradientEnabled) {
                w.classList.add('caption-gradient-text');
                w.style.backgroundImage = `linear-gradient(${activeStyle.gradAngle || 90}deg, ${activeStyle.gradStartColor || '#F59E0B'}, ${activeStyle.gradEndColor || '#EF4444'})`;
            } else {
                w.classList.remove('caption-gradient-text');
                w.style.backgroundImage = 'none';
            }
        });
    }

    // =========================================================================
    // 15. PRELOAD BACKEND DATA & AUTO-SAVE ENGINE
    // =========================================================================
    let _saveCaptionTimer = null;
    function debouncedSaveCaptionState(delay = 1200) {
        clearTimeout(_saveCaptionTimer);
        _saveCaptionTimer = setTimeout(() => {
            saveCaptionStateNow();
        }, delay);
    }

    async function saveCaptionStateNow(useBeacon = false) {
        if (!state.serverFilename && (!state.captions || !state.captions.length)) {
            return;
        }
        const payload = {
            project_id: state.projectId || '',
            filename: state.serverFilename || '',
            video_filename: state.serverFilename || '',
            captions: state.captions || [],
            style: activeStyle,
            state: {
                origin: 'caption_studio',
                activePresetId: state.activePresetId,
                viral_enhancements: state.viralEnhancements
            }
        };

        if (useBeacon && navigator.sendBeacon) {
            try {
                const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
                navigator.sendBeacon('/api/caption-studio/save-state', blob);
                return;
            } catch (e) {}
        }

        try {
            const res = await fetch('/api/caption-studio/save-state', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await res.json();
            if (data.success && data.project_id) {
                state.projectId = data.project_id;
                const url = new URL(window.location.href);
                if (!url.searchParams.get('project_id')) {
                    url.searchParams.set('project_id', data.project_id);
                    window.history.replaceState({}, '', url.toString());
                }
            }
        } catch (err) {
            console.warn('Caption Studio auto-save failed:', err);
        }
    }

    function initPreloadData() {
        const urlParams = new URLSearchParams(window.location.search);
        const pId = urlParams.get('project_id') || urlParams.get('projectId');
        if (pId) {
            state.projectId = pId;
        }

        if (el.captionContextData) {
            const ctxProjId = el.captionContextData.getAttribute('data-project-id');
            if (ctxProjId && !state.projectId) {
                state.projectId = ctxProjId;
            }

            const sourceFile = el.captionContextData.getAttribute('data-source-file');
            if (sourceFile && !state.serverFilename) {
                state.serverFilename = sourceFile;
            }

            const rawPreload = el.captionContextData.getAttribute('data-preload');
            if (rawPreload && rawPreload !== 'null') {
                try {
                    const preload = JSON.parse(rawPreload);
                    if (preload && preload.video_url) {
                        state.serverFilename = preload.filename || sourceFile || state.serverFilename || '';
                        loadVideoSource(preload.video_url, preload.filename || 'Preloaded Video');
                    }
                } catch (e) {
                    console.warn('Caption Studio: Preload video parse error', e);
                }
            }

            const rawSavedCaptions = el.captionContextData.getAttribute('data-saved-captions');
            if (rawSavedCaptions && rawSavedCaptions !== 'null') {
                try {
                    const savedCaps = JSON.parse(rawSavedCaptions);
                    if (Array.isArray(savedCaps) && savedCaps.length > 0) {
                        state.captions = savedCaps;
                        if (el.captionOverlayContainer) el.captionOverlayContainer.style.display = 'flex';
                        if (el.videoBottomTransport) el.videoBottomTransport.style.display = 'flex';
                        renderTranscriptCards();
                        updateTopGenerateButtonState();
                        updateLiveCaptionOverlay();
                    }
                } catch (e) {
                    console.warn('Caption Studio: Saved captions parse error', e);
                }
            }

            const rawSavedStyle = el.captionContextData.getAttribute('data-saved-style');
            if (rawSavedStyle && rawSavedStyle !== 'null') {
                try {
                    const savedSt = JSON.parse(rawSavedStyle);
                    if (savedSt && typeof savedSt === 'object') {
                        Object.assign(activeStyle, savedSt);
                        applyStyleToControls(activeStyle);
                        updateLiveCaptionOverlay();
                    }
                } catch (e) {
                    console.warn('Caption Studio: Saved style parse error', e);
                }
            }
        }

        // If project_id exists but captions were not preloaded via HTML, fetch state from backend
        if (state.projectId && (!state.captions || !state.captions.length)) {
            fetch(`/api/caption-studio/load-state?project_id=${encodeURIComponent(state.projectId)}`)
                .then(r => r.json())
                .then(res => {
                    if (res.success && res.state) {
                        if (res.state.captions && res.state.captions.length) {
                            state.captions = res.state.captions;
                            if (el.captionOverlayContainer) el.captionOverlayContainer.style.display = 'flex';
                            if (el.videoBottomTransport) el.videoBottomTransport.style.display = 'flex';
                            renderTranscriptCards();
                            updateTopGenerateButtonState();
                            updateLiveCaptionOverlay();
                        }
                        if (res.state.caption_style) {
                            Object.assign(activeStyle, res.state.caption_style);
                            applyStyleToControls(activeStyle);
                            updateLiveCaptionOverlay();
                        }
                        if (res.state.video_filename && !state.videoLoaded) {
                            state.serverFilename = res.state.video_filename;
                            loadVideoSource(`/download/input/${encodeURIComponent(res.state.video_filename)}`, res.state.video_filename);
                        }
                    }
                })
                .catch(err => console.warn('Caption Studio: Load state fetch error', err));
        }

        // Auto-save listeners on page departure / app switch
        window.addEventListener('beforeunload', () => {
            saveCaptionStateNow(true);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden') {
                saveCaptionStateNow(true);
            }
        });
    }

    // =========================================================================
    // 16. TOAST NOTIFICATIONS
    // =========================================================================
    function showToast(message, type = 'info', duration = 2500) {
        let container = el.toastContainer;
        if (!container) {
            container = document.createElement('div');
            container.id = 'toastContainer';
            container.className = 'toast-container';
            document.body.appendChild(container);
            el.toastContainer = container;
        }

        const toast = document.createElement('div');
        toast.className = `upclip-toast toast-${type}`;
        toast.style.cssText = `
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 14px;
            margin-bottom: 8px;
            background: var(--surface-2, #323232);
            color: var(--text-primary, #FFF7E8);
            border: 1px solid var(--border, #3A3A3A);
            border-left: 3px solid ${type === 'success' ? '#10B981' : type === 'warning' ? '#F59E0B' : '#3B82F6'};
            border-radius: 6px;
            box-shadow: 0 6px 20px rgba(0,0,0,0.5);
            font-size: 11px;
            font-weight: 500;
            opacity: 0;
            transform: translateY(8px);
            transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
            pointer-events: auto;
        `;

        toast.textContent = message;
        container.appendChild(toast);

        requestAnimationFrame(() => {
            toast.style.opacity = '1';
            toast.style.transform = 'translateY(0)';
        });

        setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(-8px)';
            setTimeout(() => toast.remove(), 200);
        }, duration);
    }

    // =========================================================================
    // 17. VIRAL ENHANCEMENTS ENGINE (WATERMARK, OUTRO CTA, SFX)
    // =========================================================================
    function initViralEnhancements() {
        initWatermarkControls();
        initOutroCtaControls();
        initSfxControls();
        initFontManagerSystem();
    }

    function initWatermarkControls() {
        const wm = state.viralEnhancements.watermark;

        if (el.watermarkToggle) {
            el.watermarkToggle.addEventListener('change', (e) => {
                wm.enabled = e.target.checked;
                updateWatermarkPreview();
            });
        }

        if (el.watermarkUploadBtn && el.watermarkFileInput) {
            el.watermarkUploadBtn.addEventListener('click', () => el.watermarkFileInput.click());
            el.watermarkFileInput.addEventListener('change', () => {
                const file = el.watermarkFileInput.files[0];
                if (!file) return;

                const formData = new FormData();
                formData.append('logo', file);

                showToast('Uploading channel logo...', 'info', 2000);
                fetch('/api/caption-studio/upload-logo', {
                    method: 'POST',
                    body: formData
                })
                .then(r => r.json())
                .then(res => {
                    if (res.success) {
                        wm.image_path = res.file_path;
                        wm.image_url = res.url;
                        if (el.watermarkThumbImg) el.watermarkThumbImg.src = res.url;
                        if (el.watermarkPreviewRow) el.watermarkPreviewRow.style.display = 'flex';
                        if (el.watermarkToggle && !el.watermarkToggle.checked) {
                            el.watermarkToggle.checked = true;
                            wm.enabled = true;
                        }
                        updateWatermarkPreview();
                        showToast('Channel logo attached successfully!', 'success');
                    } else {
                        showToast(res.error || 'Failed to upload logo', 'error');
                    }
                })
                .catch(err => showToast(`Upload error: ${err.message}`, 'error'));
            });
        }

        if (el.watermarkRemoveBtn) {
            el.watermarkRemoveBtn.addEventListener('click', () => {
                wm.image_path = '';
                wm.image_url = '';
                if (el.watermarkFileInput) el.watermarkFileInput.value = '';
                if (el.watermarkPreviewRow) el.watermarkPreviewRow.style.display = 'none';
                updateWatermarkPreview();
                showToast('Logo removed', 'info');
            });
        }

        if (el.watermarkTextInput) {
            el.watermarkTextInput.addEventListener('input', (e) => {
                wm.text = e.target.value.trim();
                updateWatermarkPreview();
            });
        }

        if (el.watermarkPositionSelect) {
            el.watermarkPositionSelect.addEventListener('change', (e) => {
                wm.position = e.target.value;
                updateWatermarkPreview();
            });
        }

        if (el.watermarkScaleRange) {
            el.watermarkScaleRange.addEventListener('input', (e) => {
                wm.scale_pct = parseInt(e.target.value, 10);
                if (el.watermarkScaleDisplay) el.watermarkScaleDisplay.textContent = wm.scale_pct;
                updateWatermarkPreview();
            });
        }

        if (el.watermarkOpacityRange) {
            el.watermarkOpacityRange.addEventListener('input', (e) => {
                wm.opacity = parseInt(e.target.value, 10);
                if (el.watermarkOpacityDisplay) el.watermarkOpacityDisplay.textContent = wm.opacity;
                updateWatermarkPreview();
            });
        }
    }

    function updateWatermarkPreview() {
        const wm = state.viralEnhancements.watermark;
        if (!el.watermarkPreview) return;

        if (!wm.enabled || (!wm.image_url && !wm.text)) {
            el.watermarkPreview.style.display = 'none';
            return;
        }

        el.watermarkPreview.style.display = 'flex';
        el.watermarkPreview.style.opacity = (wm.opacity / 100).toString();

        // Clear previous placement
        el.watermarkPreview.style.top = '';
        el.watermarkPreview.style.bottom = '';
        el.watermarkPreview.style.left = '';
        el.watermarkPreview.style.right = '';
        el.watermarkPreview.style.transform = '';

        const margin = '16px';
        switch (wm.position) {
            case 'top_right':
                el.watermarkPreview.style.top = margin;
                el.watermarkPreview.style.right = margin;
                break;
            case 'top_left':
                el.watermarkPreview.style.top = margin;
                el.watermarkPreview.style.left = margin;
                break;
            case 'bottom_right':
                el.watermarkPreview.style.bottom = '85px';
                el.watermarkPreview.style.right = margin;
                break;
            case 'bottom_left':
                el.watermarkPreview.style.bottom = '85px';
                el.watermarkPreview.style.left = margin;
                break;
            case 'top_center':
                el.watermarkPreview.style.top = margin;
                el.watermarkPreview.style.left = '50%';
                el.watermarkPreview.style.transform = 'translateX(-50%)';
                break;
            default:
                el.watermarkPreview.style.top = margin;
                el.watermarkPreview.style.right = margin;
        }

        if (wm.image_url) {
            if (el.watermarkPreviewImg) {
                el.watermarkPreviewImg.src = wm.image_url;
                el.watermarkPreviewImg.style.display = 'block';
                const px = Math.round(280 * (wm.scale_pct / 100));
                el.watermarkPreviewImg.style.maxWidth = `${px}px`;
                el.watermarkPreviewImg.style.maxHeight = `${px}px`;
            }
            if (el.watermarkPreviewText) el.watermarkPreviewText.style.display = 'none';
        } else if (wm.text) {
            if (el.watermarkPreviewText) {
                el.watermarkPreviewText.textContent = wm.text;
                el.watermarkPreviewText.style.display = 'block';
                const fontSize = Math.max(10, Math.round(18 * (wm.scale_pct / 16)));
                el.watermarkPreviewText.style.fontSize = `${fontSize}px`;
            }
            if (el.watermarkPreviewImg) el.watermarkPreviewImg.style.display = 'none';
        }
    }

    function initOutroCtaControls() {
        const outro = state.viralEnhancements.outro_cta;

        if (el.outroToggle) {
            el.outroToggle.addEventListener('change', (e) => {
                outro.enabled = e.target.checked;
                updateOutroPreview();
            });
        }

        if (el.outroChannelNameInput) {
            el.outroChannelNameInput.addEventListener('input', (e) => {
                outro.channel_name = e.target.value.trim() || 'UpClip Creator';
                updateOutroPreview();
            });
        }

        if (el.outroHandleInput) {
            el.outroHandleInput.addEventListener('input', (e) => {
                outro.handle = e.target.value.trim() || '@creator';
                updateOutroPreview();
            });
        }

        if (el.outroDurationRange) {
            el.outroDurationRange.addEventListener('input', (e) => {
                outro.duration = parseInt(e.target.value, 10);
                if (el.outroDurationDisplay) el.outroDurationDisplay.textContent = outro.duration;
            });
        }
    }

    function updateOutroPreview() {
        const outro = state.viralEnhancements.outro_cta;
        if (!el.outroCtaPreview) return;

        if (!outro.enabled) {
            el.outroCtaPreview.style.display = 'none';
            return;
        }

        el.outroCtaPreview.style.display = 'flex';
        if (el.outroChannelNameDisplay) {
            el.outroChannelNameDisplay.textContent = outro.channel_name || 'UpClip Creator';
        }
        if (el.outroHandleDisplay) {
            el.outroHandleDisplay.textContent = outro.handle || '@creator';
        }
        if (el.outroAvatarLetter) {
            const firstLetter = (outro.channel_name || 'U').charAt(0).toUpperCase();
            el.outroAvatarLetter.textContent = firstLetter;
        }
    }

    function syncOutroPreviewToTime(current, duration) {
        if (!el.outroCtaPreview) return;
        const outro = state.viralEnhancements.outro_cta;
        if (!outro.enabled) {
            el.outroCtaPreview.style.display = 'none';
            return;
        }
        const outroDur = outro.duration || 4;
        if (duration > 0 && current >= Math.max(0, duration - outroDur)) {
            el.outroCtaPreview.style.display = 'flex';
        } else {
            // Only hide during playback if video is actively playing
            if (state.videoElement && !state.videoElement.paused) {
                el.outroCtaPreview.style.display = 'none';
            }
        }
    }

    function initSfxControls() {
        const sfx = state.viralEnhancements.sfx;

        if (el.sfxToggle) {
            el.sfxToggle.addEventListener('change', (e) => {
                sfx.enabled = e.target.checked;
            });
        }

        if (el.sfxTypeSelect) {
            el.sfxTypeSelect.addEventListener('change', (e) => {
                sfx.sound_type = e.target.value;
            });
        }

        if (el.sfxFreqSelect) {
            el.sfxFreqSelect.addEventListener('change', (e) => {
                sfx.trigger_cue = e.target.value;
            });
        }

        if (el.sfxVolumeRange) {
            el.sfxVolumeRange.addEventListener('input', (e) => {
                sfx.volume = parseInt(e.target.value, 10);
                if (el.sfxVolumeDisplay) el.sfxVolumeDisplay.textContent = sfx.volume;
            });
        }

        if (el.sfxPreviewPlayBtn) {
            el.sfxPreviewPlayBtn.addEventListener('click', () => {
                const soundType = (el.sfxTypeSelect ? el.sfxTypeSelect.value : sfx.sound_type) || 'whoosh';
                const audioPath = `/static/audio/${soundType}.wav`;
                try {
                    const audio = new Audio(audioPath);
                    audio.volume = Math.max(0.05, Math.min(1.0, (sfx.volume || 70) / 100));
                    audio.play().catch(err => {
                        console.warn('[SFX Preview] audio play error:', err);
                    });
                } catch (err) {
                    console.warn('[SFX Preview] failed to instantiate Audio:', err);
                }
            });
        }
    }

    // =========================================================================
    // 18. CREATOR FONT MANAGER & TYPOGRAPHY AVAILABILITY SYSTEM
    // =========================================================================
    function initFontManagerSystem() {
        const tabTrending = el.tabTrendingPresetsBtn;
        const tabFont = el.tabFontManagerBtn;
        const viewTrending = el.viewTrendingPresets;
        const viewFont = el.viewFontManager;

        if (tabTrending && tabFont) {
            tabTrending.addEventListener('click', () => {
                tabTrending.classList.add('active');
                tabTrending.style.background = 'var(--surface-3, #222634)';
                tabTrending.style.color = '#FFFFFF';
                tabFont.classList.remove('active');
                tabFont.style.background = 'transparent';
                tabFont.style.color = 'var(--text-muted)';

                if (viewTrending) viewTrending.style.display = 'flex';
                if (viewFont) viewFont.style.display = 'none';
            });

            tabFont.addEventListener('click', () => {
                tabFont.classList.add('active');
                tabFont.style.background = 'var(--surface-3, #222634)';
                tabFont.style.color = '#FFFFFF';
                tabTrending.classList.remove('active');
                tabTrending.style.background = 'transparent';
                tabTrending.style.color = 'var(--text-muted)';

                if (viewTrending) viewTrending.style.display = 'none';
                if (viewFont) viewFont.style.display = 'flex';

                loadFontManagerCatalog();
            });
        }

        // Quick open Font Manager from styling inspector
        if (el.openFontManagerFromStyleBtn) {
            el.openFontManagerFromStyleBtn.addEventListener('click', () => {
                if (tabFont) tabFont.click();
            });
        }

        // Refresh / Check All Availability
        if (el.refreshFontsStatusBtn) {
            el.refreshFontsStatusBtn.addEventListener('click', () => {
                loadFontManagerCatalog(true);
            });
        }

        // Download All Missing Fonts
        if (el.downloadAllFontsBtn) {
            el.downloadAllFontsBtn.addEventListener('click', downloadAllMissingFonts);
        }
        if (el.bannerDownloadAllBtn) {
            el.bannerDownloadAllBtn.addEventListener('click', downloadAllMissingFonts);
        }

        // Upload Custom Font (.ttf / .otf)
        if (el.uploadFontBtn && el.fontUploadInput) {
            el.uploadFontBtn.addEventListener('click', () => el.fontUploadInput.click());
            el.fontUploadInput.addEventListener('change', (e) => {
                const file = e.target.files && e.target.files[0];
                if (file) uploadFontFile(file);
                el.fontUploadInput.value = '';
            });
        }

        // Category Filter Pills (All, Installed, Missing, Hindi)
        if (el.fontCategoryPills) {
            el.fontCategoryPills.addEventListener('click', (e) => {
                const btn = e.target.closest('.filter-pill');
                if (!btn) return;
                el.fontCategoryPills.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
                btn.classList.add('active');
                state.activeFontFilter = btn.getAttribute('data-font-filter') || 'all';
                renderFontCards();
            });
        }

        // Quick Search Input
        if (el.fontSearchInput) {
            el.fontSearchInput.addEventListener('input', (e) => {
                state.fontSearchQuery = (e.target.value || '').trim().toLowerCase();
                renderFontCards();
            });
        }

        // Inspector Font Dropdown Listener
        if (el.fontFamilySelect) {
            el.fontFamilySelect.addEventListener('change', () => {
                syncFontAvailabilityIndicator(el.fontFamilySelect.value);
            });
        }

        // 1-Click Download for Selected Missing Font
        if (el.fontMissingDownloadBtn) {
            el.fontMissingDownloadBtn.addEventListener('click', () => {
                const selectedFont = el.fontFamilySelect ? el.fontFamilySelect.value : '';
                const matched = state.fontsCatalog.find(f =>
                    f.family.toLowerCase() === selectedFont.toLowerCase() ||
                    f.name.toLowerCase() === selectedFont.toLowerCase()
                );
                if (matched) {
                    downloadSingleFont(matched.id, el.fontMissingDownloadBtn);
                }
            });
        }

        // Initial background fetch of font catalog
        loadFontManagerCatalog();
    }

    function loadFontManagerCatalog(forceToast = false) {
        fetch('/api/caption-studio/fonts')
            .then(r => r.json())
            .then(data => {
                if (data.success && Array.isArray(data.fonts)) {
                    state.fontsCatalog = data.fonts;

                    // Verify frontend browser FontFace readiness
                    state.fontsCatalog.forEach(font => {
                        if (font.is_installed && font.static_url) {
                            registerDynamicFontFace(font.family, font.static_url);
                        }
                    });

                    const totalCount = state.fontsCatalog.length;
                    const installedCount = state.fontsCatalog.filter(f => f.is_installed).length;
                    const missingCount = totalCount - installedCount;

                    // Update summary badge
                    if (el.fontsSummaryBadge) {
                        el.fontsSummaryBadge.textContent = `${installedCount}/${totalCount} Installed`;
                        el.fontsSummaryBadge.style.color = missingCount === 0 ? '#10B981' : '#F59E0B';
                        el.fontsSummaryBadge.style.borderColor = missingCount === 0 ? 'rgba(16,185,129,0.3)' : 'rgba(245,158,11,0.3)';
                        el.fontsSummaryBadge.style.background = missingCount === 0 ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.12)';
                    }

                    // Update missing banner
                    if (el.missingFontsBanner) {
                        if (missingCount > 0) {
                            el.missingFontsBanner.style.display = 'flex';
                            if (el.missingFontsBannerText) {
                                el.missingFontsBannerText.textContent = `${missingCount} core preset font${missingCount === 1 ? '' : 's'} not installed locally.`;
                            }
                        } else {
                            el.missingFontsBanner.style.display = 'none';
                        }
                    }

                    renderFontCards();

                    // Sync right panel indicator for active font
                    const activeFont = activeStyle.fontFamily || (el.fontFamilySelect ? el.fontFamilySelect.value : 'Montserrat');
                    syncFontAvailabilityIndicator(activeFont);

                    if (forceToast) {
                        showToast(`✓ Fonts checked: ${installedCount} installed, ${missingCount} available for download`, 'info', 2500);
                    }
                }
            })
            .catch(err => {
                console.warn('Caption Studio: font catalog load error', err);
            });
    }

    function renderFontCards() {
        if (!el.fontsStatusList) return;
        el.fontsStatusList.innerHTML = '';

        let list = state.fontsCatalog || [];

        // Apply category filter
        const filter = state.activeFontFilter || 'all';
        if (filter === 'installed') {
            list = list.filter(f => f.is_installed);
        } else if (filter === 'missing') {
            list = list.filter(f => !f.is_installed);
        } else if (filter === 'hindi') {
            list = list.filter(f => {
                const cat = (f.category || '').toLowerCase();
                const nm = (f.name || '').toLowerCase();
                return cat.includes('hindi') || cat.includes('devanagari') || nm.includes('devanagari') || nm.includes('hind') || nm.includes('khand') || nm.includes('rozha') || nm.includes('yatra');
            });
        }

        // Apply search query
        const q = state.fontSearchQuery || '';
        if (q) {
            list = list.filter(f =>
                (f.name || '').toLowerCase().includes(q) ||
                (f.family || '').toLowerCase().includes(q) ||
                (f.category || '').toLowerCase().includes(q)
            );
        }

        if (list.length === 0) {
            el.fontsStatusList.innerHTML = `
                <div style="padding: 24px; text-align: center; color: var(--text-muted); font-size: 12px;">
                    No fonts match the selected filter.
                </div>
            `;
            return;
        }

        list.forEach(font => {
            const card = document.createElement('div');
            card.className = `font-card ${font.is_installed ? 'is-installed' : 'is-missing'}`;
            card.id = `fontCard_${font.id}`;

            const isHindi = (font.category || '').toLowerCase().includes('hindi') || (font.category || '').toLowerCase().includes('devanagari');
            const previewText = isHindi ? (font.sample_text_hi || 'नमस्ते भारत 123') : (font.sample_text || 'THE QUICK BROWN FOX 123');

            card.innerHTML = `
                <div class="font-card-header">
                    <div class="font-card-title-group">
                        <span class="font-card-name">${font.name}</span>
                        <span class="font-card-cat-badge">${font.category}</span>
                    </div>
                    <span class="font-card-size">${font.size_formatted}</span>
                </div>

                <div class="font-card-preview" style="font-family:'${font.family}', sans-serif;" title="Live Typography Preview">
                    ${previewText}
                </div>

                <div class="font-card-footer">
                    <div class="font-card-meta-left">
                        ${font.is_installed ? `
                            <span class="badge-font-status badge-font-installed">
                                <svg data-lucide="check" width="10" height="10"></svg>
                                <span>Installed</span>
                            </span>
                        ` : `
                            <span class="badge-font-status badge-font-missing">
                                <svg data-lucide="alert-triangle" width="10" height="10"></svg>
                                <span>Missing (.ttf)</span>
                            </span>
                        `}
                    </div>
                    <div class="font-card-actions">
                        ${font.is_installed ? `
                            <button type="button" class="btn-font-action btn-font-redownload" title="Re-download Font" data-action="redownload" data-id="${font.id}">
                                <svg data-lucide="rotate-ccw" width="10" height="10"></svg>
                                <span>Re-sync</span>
                            </button>
                            <button type="button" class="btn-font-action btn-font-delete" title="Delete Font" data-action="delete" data-id="${font.id}">
                                <svg data-lucide="trash-2" width="11" height="11"></svg>
                            </button>
                        ` : `
                            <button type="button" class="btn-font-action btn-font-download" title="Download TrueType Font" data-action="download" data-id="${font.id}">
                                <svg data-lucide="download" width="11" height="11"></svg>
                                <span>Download (.ttf)</span>
                            </button>
                        `}
                    </div>
                </div>
            `;

            // Wire action buttons
            const dlBtn = card.querySelector('[data-action="download"]');
            if (dlBtn) {
                dlBtn.addEventListener('click', () => downloadSingleFont(font.id, dlBtn));
            }

            const redlBtn = card.querySelector('[data-action="redownload"]');
            if (redlBtn) {
                redlBtn.addEventListener('click', () => downloadSingleFont(font.id, redlBtn));
            }

            const delBtn = card.querySelector('[data-action="delete"]');
            if (delBtn) {
                delBtn.addEventListener('click', () => deleteFont(font.id));
            }

            el.fontsStatusList.appendChild(card);
        });

        if (window.lucide) window.lucide.createIcons();
    }

    function downloadSingleFont(fontId, btnElement) {
        if (btnElement) {
            btnElement.disabled = true;
            btnElement.innerHTML = `<span>Downloading...</span>`;
        }

        fetch('/api/caption-studio/fonts/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ font_id: fontId })
        })
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                if (res.family && res.static_url) {
                    registerDynamicFontFace(res.family, res.static_url);
                }
                showToast(`✓ ${res.name || 'Font'} installed successfully!`, 'success', 2500);
                loadFontManagerCatalog();
            } else {
                showToast(res.error || 'Font download failed', 'error');
                if (btnElement) {
                    btnElement.disabled = false;
                    btnElement.innerHTML = `<span>Download (.ttf)</span>`;
                }
            }
        })
        .catch(err => {
            showToast(`Download error: ${err.message}`, 'error');
            if (btnElement) btnElement.disabled = false;
        });
    }

    function downloadAllMissingFonts() {
        showToast('Downloading all missing creator fonts from repository...', 'info', 3000);
        if (el.downloadAllFontsBtn) el.downloadAllFontsBtn.disabled = true;
        if (el.bannerDownloadAllBtn) el.bannerDownloadAllBtn.disabled = true;

        fetch('/api/caption-studio/fonts/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ download_all: true })
        })
        .then(r => r.json())
        .then(res => {
            if (el.downloadAllFontsBtn) el.downloadAllFontsBtn.disabled = false;
            if (el.bannerDownloadAllBtn) el.bannerDownloadAllBtn.disabled = false;

            if (res.success) {
                showToast(`✓ All missing fonts downloaded (${res.installed_count} installed)!`, 'success', 3500);
                loadFontManagerCatalog();
            } else {
                showToast(res.error || 'Failed to download all fonts', 'error');
            }
        })
        .catch(err => {
            if (el.downloadAllFontsBtn) el.downloadAllFontsBtn.disabled = false;
            if (el.bannerDownloadAllBtn) el.bannerDownloadAllBtn.disabled = false;
            showToast(`Batch download error: ${err.message}`, 'error');
        });
    }

    function uploadFontFile(file) {
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext !== 'ttf' && ext !== 'otf') {
            showToast('Only .ttf and .otf font files are supported', 'warning');
            return;
        }

        showToast(`Uploading ${file.name}...`, 'info', 2000);
        const formData = new FormData();
        formData.append('font', file);

        fetch('/api/caption-studio/fonts/upload', {
            method: 'POST',
            body: formData
        })
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                if (res.family && res.static_url) {
                    registerDynamicFontFace(res.family, res.static_url);
                }
                showToast(`✓ Font ${res.name || file.name} uploaded & registered!`, 'success', 3000);
                loadFontManagerCatalog();
            } else {
                showToast(res.error || 'Failed to upload font', 'error');
            }
        })
        .catch(err => showToast(`Upload error: ${err.message}`, 'error'));
    }

    function deleteFont(fontId) {
        if (!confirm('Are you sure you want to delete this font file from the server?')) return;

        fetch(`/api/caption-studio/fonts/${encodeURIComponent(fontId)}`, {
            method: 'DELETE'
        })
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                showToast(res.message || 'Font file deleted', 'info', 2500);
                loadFontManagerCatalog();
            } else {
                showToast(res.error || 'Failed to delete font', 'error');
            }
        })
        .catch(err => showToast(`Delete error: ${err.message}`, 'error'));
    }

    function registerDynamicFontFace(family, staticUrl) {
        if (!family || !staticUrl) return;

        // 1. Modern CSS Font Loading API
        try {
            const fontFace = new FontFace(family, `url(${staticUrl}) format('truetype')`);
            fontFace.load().then(loaded => {
                document.fonts.add(loaded);
            }).catch(e => console.warn('FontFace API load warning:', e));
        } catch (e) {}

        // 2. Fallback dynamic <style> injection
        const cleanId = `fontface_${family.replace(/[^a-zA-Z0-9]/g, '_')}`;
        let styleTag = document.getElementById(cleanId);
        if (!styleTag) {
            styleTag = document.createElement('style');
            styleTag.id = cleanId;
            document.head.appendChild(styleTag);
        }
        styleTag.textContent = `@font-face { font-family: '${family}'; src: url('${staticUrl}') format('truetype'); font-display: swap; }`;
    }

    function syncFontAvailabilityIndicator(currentFontFamily) {
        if (!el.fontAvailabilityIndicator || !currentFontFamily) return;

        const catalog = state.fontsCatalog || [];
        const matched = catalog.find(f =>
            f.family.toLowerCase() === currentFontFamily.toLowerCase() ||
            f.name.toLowerCase() === currentFontFamily.toLowerCase()
        );

        const isInstalled = matched ? matched.is_installed : true; // standard fallback assumption if not in catalog

        if (isInstalled) {
            el.fontAvailabilityIndicator.style.background = 'rgba(16, 185, 129, 0.08)';
            el.fontAvailabilityIndicator.style.borderColor = 'rgba(16, 185, 129, 0.25)';
            el.fontAvailabilityIndicator.style.color = '#10B981';
            if (el.fontStatusDot) el.fontStatusDot.style.background = '#10B981';
            if (el.fontStatusText) el.fontStatusText.textContent = `${currentFontFamily} is installed (.ttf)`;
            if (el.fontMissingDownloadBtn) el.fontMissingDownloadBtn.style.display = 'none';
        } else {
            el.fontAvailabilityIndicator.style.background = 'rgba(245, 158, 11, 0.12)';
            el.fontAvailabilityIndicator.style.borderColor = 'rgba(245, 158, 11, 0.35)';
            el.fontAvailabilityIndicator.style.color = '#F59E0B';
            if (el.fontStatusDot) el.fontStatusDot.style.background = '#F59E0B';
            if (el.fontStatusText) el.fontStatusText.textContent = `⚠️ ${currentFontFamily} is not installed locally`;
            if (el.fontMissingDownloadBtn) {
                el.fontMissingDownloadBtn.style.display = 'inline-flex';
                el.fontMissingDownloadBtn.textContent = 'Download .TTF';
            }
        }
    }
})();
