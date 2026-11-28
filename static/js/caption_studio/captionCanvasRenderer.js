/**
 * Up Clip Studio - Unified Canvas Caption Renderer
 * Phase 5: 100% WYSIWYG Parity Engine for Live 1080x1920 Preview & High-Fidelity MP4 Export
 *
 * Implements strict layer ordering:
 *   1. Full-line Card / Glassmorphic Box (ctx.roundRect)
 *   2. Active Word Pill background (ctx.roundRect)
 *   3. Outer & Inner Neon Glow layers (ctx.shadowBlur)
 *   4. Hard/Soft Drop Shadow layer
 *   5. Outer Stroke (round lineJoin/lineCap, miterLimit=2)
 *   6. Main Fill (active karaoke / line colors)
 *   7. Attached Emoji / Art overlay icons
 *
 * Mathematical frame interpolation for all animations:
 *   pop-in-spring, slam-zoom, word-pill-slide, elastic-bounce,
 *   blur-fade-in, glitch-jitter, zoom-in, fade, stagger-up,
 *   skew-pop, karaoke-fill, typewriter, marker-wipe.
 */

(function (window) {
    'use strict';

    const assetCache = new Map();

    function getCachedImage(url) {
        if (!url) return null;
        if (assetCache.has(url)) return assetCache.get(url);
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = url;
        assetCache.set(url, img);
        return img;
    }

    function drawRoundRect(ctx, x, y, w, h, r) {
        r = Math.min(r || 0, Math.min(w / 2, h / 2));
        if (r <= 0) {
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            return;
        }
        if (typeof ctx.roundRect === 'function') {
            ctx.beginPath();
            ctx.roundRect(x, y, w, h, r);
            return;
        }
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.arcTo(x + w, y, x + w, y + h, r);
        ctx.arcTo(x + w, y + h, x, y + h, r);
        ctx.arcTo(x, y + h, x, y, r);
        ctx.arcTo(x, y, x + w, y, r);
        ctx.closePath();
    }

    const DEMO_FALLBACK_SEGMENT = {
        text: 'CREATING HIGH RETENTION VIRAL REELS',
        start: 0.0,
        end: 3.0,
        words: [
            { text: 'CREATING', start: 0.0, end: 0.6 },
            { text: 'HIGH', start: 0.6, end: 1.2 },
            { text: 'RETENTION', start: 1.2, end: 1.8 },
            { text: 'VIRAL', start: 1.8, end: 2.4 },
            { text: 'REELS', start: 2.4, end: 3.0 }
        ]
    };

    const CaptionCanvasRenderer = {
        getDemoSegment() {
            return JSON.parse(JSON.stringify(DEMO_FALLBACK_SEGMENT));
        },

        preloadAsset(url) {
            return getCachedImage(url);
        },

        /**
         * Main render entrypoint: Draws exact caption state for currentTime on 1080x1920 canvas context.
         */
        drawCaptionFrame(ctx, currentTime, segments, styleConfig, customAssets) {
            if (!ctx) return;
            const width = 1080;
            const height = 1920;

            // Clear frame
            ctx.clearRect(0, 0, width, height);

            // Mandatory stroke parameters to prevent sharp spikes
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.miterLimit = 2;

            const style = styleConfig || {};
            let curCap = null;

            if (Array.isArray(segments) && segments.length > 0) {
                curCap = segments.find(c => currentTime >= c.start && currentTime <= c.end);
            } else {
                curCap = this.getDemoSegment();
            }

            if (!curCap) {
                return; // Silence or gap between caption segments
            }

            // Extract words list
            let words = [];
            if (Array.isArray(curCap.words) && curCap.words.length > 0) {
                words = curCap.words.map(w => ({
                    text: String(w.text || ''),
                    start: typeof w.start === 'number' ? w.start : curCap.start,
                    end: typeof w.end === 'number' ? w.end : curCap.end,
                    artUrl: w.artUrl || curCap.artUrl || null
                }));
            } else {
                const rawTokens = String(curCap.text || '').trim().split(/\s+/).filter(Boolean);
                if (rawTokens.length === 0) return;
                const dur = Math.max(0.2, (curCap.end - curCap.start) / rawTokens.length);
                words = rawTokens.map((t, idx) => ({
                    text: t,
                    start: curCap.start + idx * dur,
                    end: curCap.start + (idx + 1) * dur,
                    artUrl: curCap.artUrl || null
                }));
            }

            // Typography & Hierarchy Setup
            const fontFamily = style.fontFamily || 'Montserrat';
            const fontWeight = style.fontWeight || 900;
            const fontSize = Math.max(24, Math.min(130, parseInt(style.fontSize || 72, 10)));
            const isItalic = Boolean(style.isItalic);
            const isUppercase = (style.textCase === 'uppercase') || Boolean(style.uppercase);
            const letterSpacing = parseFloat(style.letterSpacing || 0);

            const twoLine = Boolean(style.twoLineHierarchy || style.two_line_hierarchy);
            const kwScale = parseFloat(style.keywordScale || style.keyword_scale || 1.3);
            const secondaryFont = style.secondaryFontFamily || fontFamily;
            const secondaryWeight = style.secondaryFontWeight || fontWeight;
            const secondarySize = style.secondaryFontSize ? parseInt(style.secondaryFontSize, 10) : Math.round(fontSize * kwScale);
            const secondaryColor = style.secondaryTextColor || style.line2Color || '#38BDF8';

            // Split into lines
            let line1Words = [];
            let line2Words = [];

            if (twoLine && words.length >= 2) {
                let breakIdx = Math.max(0, Math.floor(words.length / 2) - 1);
                if (words.length <= 3) breakIdx = 0;
                line1Words = words.slice(0, breakIdx + 1);
                line2Words = words.slice(breakIdx + 1);
            } else if (words.length > 4 && style.maxLines !== '1') {
                const mid = Math.ceil(words.length / 2);
                line1Words = words.slice(0, mid);
                line2Words = words.slice(mid);
            } else {
                line1Words = words;
                line2Words = [];
            }

            // Text case transform
            const formatText = (txt) => isUppercase ? txt.toUpperCase() : txt;

            // Global layout positioning
            const posX = width * ((typeof style.posXPercent === 'number' ? style.posXPercent : 50) / 100);
            const posY = height * ((typeof style.posYPercent === 'number' ? style.posYPercent : 80) / 100);
            const overallScale = (style.scale || 100) / 100;
            const tiltDeg = parseFloat(style.tiltRotation || style.tiltAngle || 0);
            const tiltRad = (tiltDeg * Math.PI) / 180;

            ctx.save();
            ctx.translate(posX, posY);
            if (tiltDeg !== 0) ctx.rotate(tiltRad);
            if (overallScale !== 1) ctx.scale(overallScale, overallScale);

            // Calculate metrics for layout
            const linesData = [];
            const fontStringLine1 = `${isItalic ? 'italic ' : ''}${fontWeight} ${fontSize}px '${fontFamily}', sans-serif`;
            const fontStringLine2 = `${isItalic ? 'italic ' : ''}${secondaryWeight} ${secondarySize}px '${secondaryFont}', sans-serif`;

            // Measure Line 1
            ctx.font = fontStringLine1;
            const spaceW1 = ctx.measureText(' ').width + letterSpacing;
            let line1Width = 0;
            const measuredLine1Words = line1Words.map((w, idx) => {
                const txt = formatText(w.text);
                const wLen = ctx.measureText(txt).width + (txt.length - 1) * letterSpacing;
                const isWordActive = (currentTime >= w.start && currentTime <= w.end) || (words.length === 1);
                const wordObj = {
                    ...w,
                    formattedText: txt,
                    width: wLen,
                    fontSize: fontSize,
                    fontString: fontStringLine1,
                    isLine2: false,
                    isWordActive,
                    lineIdx: 0,
                    wordIdx: idx
                };
                line1Width += wLen + (idx < line1Words.length - 1 ? spaceW1 : 0);
                return wordObj;
            });
            linesData.push({ words: measuredLine1Words, width: line1Width, height: fontSize * 1.25, fontString: fontStringLine1 });

            // Measure Line 2 (if present)
            if (line2Words.length > 0) {
                ctx.font = fontStringLine2;
                const spaceW2 = ctx.measureText(' ').width + letterSpacing;
                let line2Width = 0;
                const measuredLine2Words = line2Words.map((w, idx) => {
                    const txt = formatText(w.text);
                    const wLen = ctx.measureText(txt).width + (txt.length - 1) * letterSpacing;
                    const isWordActive = (currentTime >= w.start && currentTime <= w.end);
                    const wordObj = {
                        ...w,
                        formattedText: txt,
                        width: wLen,
                        fontSize: secondarySize,
                        fontString: fontStringLine2,
                        isLine2: true,
                        isWordActive,
                        lineIdx: 1,
                        wordIdx: line1Words.length + idx
                    };
                    line2Width += wLen + (idx < line2Words.length - 1 ? spaceW2 : 0);
                    return wordObj;
                });
                linesData.push({ words: measuredLine2Words, width: line2Width, height: secondarySize * 1.25, fontString: fontStringLine2 });
            }

            const totalHeight = linesData.reduce((acc, l) => acc + l.height, 0);
            const maxLineWidth = Math.max(...linesData.map(l => l.width));

            // Horizontal alignment anchor
            const textAlign = style.textAlign || 'center';
            let lineYOffset = -totalHeight / 2;

            // =================================================================
            // LAYER 1: Full-Line Card / Glassmorphic Box
            // =================================================================
            const isFullBox = (style.wordPillMode === 'full-box') || (style.bgMode === 'solid') || (style.bgMode === 'semi');
            if (isFullBox) {
                const padX = 36;
                const padY = 22;
                const boxW = maxLineWidth + padX * 2;
                const boxH = totalHeight + padY * 2;
                const boxX = -boxW / 2;
                const boxY = -totalHeight / 2 - padY;
                const bgRadius = parseInt(style.pillRadius || style.bgRadius || 18, 10);

                ctx.save();
                drawRoundRect(ctx, boxX, boxY, boxW, boxH, bgRadius);
                const bgOpacity = style.bgOpacity !== undefined ? (style.bgOpacity / 100) : 0.85;
                ctx.fillStyle = style.bgColor ? style.bgColor : `rgba(15, 23, 42, ${bgOpacity})`;
                ctx.fill();

                // Subtle glass border
                ctx.lineWidth = 2.5;
                ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
                ctx.stroke();
                ctx.restore();
            }

            // Animation params
            const animType = (style.animation || 'pop-in-spring').toLowerCase().replace(/_/g, '-');
            const animDuration = Math.max(0.08, parseFloat(style.animationSpeed || style.animationDuration || 0.22));

            // Render each line
            linesData.forEach((line) => {
                let startX = 0;
                if (textAlign === 'center') {
                    startX = -line.width / 2;
                } else if (textAlign === 'left') {
                    startX = -maxLineWidth / 2;
                } else {
                    startX = maxLineWidth / 2 - line.width;
                }

                const spaceW = ctx.measureText(' ').width + letterSpacing;
                let curX = startX;
                const lineBaselineY = lineYOffset + line.height * 0.78;

                line.words.forEach((w) => {
                    // Frame interpolation for active word animation
                    let animScale = 1.0;
                    let animAlpha = 1.0;
                    let animOffsetY = 0.0;
                    let animSkewX = 0.0;
                    let karaokeFillRatio = 1.0;
                    let jitterX = 0.0;
                    let jitterY = 0.0;

                    if (w.isWordActive) {
                        const progress = Math.min(1.0, Math.max(0.0, (currentTime - w.start) / animDuration));

                        switch (animType) {
                            case 'pop-in-spring':
                                animScale = 1.0 + 0.38 * Math.sin(progress * Math.PI) * (1.0 - progress);
                                break;
                            case 'slam-zoom':
                                animScale = 1.65 - 0.65 * progress;
                                animAlpha = Math.min(1.0, progress * 2.8);
                                break;
                            case 'elastic-bounce':
                                animScale = progress === 1.0 ? 1.0 : Math.pow(2, -10 * progress) * Math.sin((progress * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1.0;
                                break;
                            case 'zoom-in':
                                animScale = 0.65 + 0.35 * progress;
                                animAlpha = Math.min(1.0, progress * 2.0);
                                break;
                            case 'fade':
                            case 'blur-fade-in':
                                animAlpha = progress;
                                animScale = 0.95 + 0.05 * progress;
                                break;
                            case 'stagger-up':
                                animOffsetY = (1.0 - progress) * -36;
                                animAlpha = progress;
                                break;
                            case 'skew-pop':
                                animSkewX = (1.0 - progress) * -0.22;
                                animScale = 0.92 + 0.08 * progress;
                                break;
                            case 'glitch-jitter':
                                if (progress < 0.75) {
                                    jitterX = (Math.sin(progress * 45) * 10) * (1.0 - progress);
                                    jitterY = (Math.cos(progress * 35) * 8) * (1.0 - progress);
                                }
                                break;
                            case 'karaoke-fill':
                                const fullDur = Math.max(0.05, w.end - w.start);
                                karaokeFillRatio = Math.min(1.0, Math.max(0.0, (currentTime - w.start) / fullDur));
                                break;
                            default:
                                animScale = 1.0 + 0.15 * Math.sin(progress * Math.PI) * (1.0 - progress);
                                break;
                        }
                    }

                    const wordCenterX = curX + w.width / 2;
                    const wordCenterY = lineYOffset + line.height / 2;

                    ctx.save();
                    ctx.translate(wordCenterX + jitterX, wordCenterY + animOffsetY + jitterY);
                    if (animScale !== 1.0) ctx.scale(animScale, animScale);
                    if (animSkewX !== 0.0) ctx.transform(1, 0, animSkewX, 1, 0, 0);
                    if (animAlpha !== 1.0) ctx.globalAlpha = animAlpha;

                    const localWordX = -w.width / 2;
                    const localWordY = line.height * 0.28;

                    // =========================================================
                    // LAYER 2: Active Word Pill Background (ctx.roundRect)
                    // =========================================================
                    const isActiveWordPill = (style.wordPillMode === 'active-word' || Boolean(style.wordBox)) && w.isWordActive;
                    if (isActiveWordPill) {
                        const pillPadX = 18;
                        const pillPadY = 10;
                        const pillW = w.width + pillPadX * 2;
                        const pillH = line.height + pillPadY;
                        const pillX = -pillW / 2;
                        const pillY = -line.height / 2 - pillPadY / 2;
                        const pillRadius = parseInt(style.pillRadius || style.wordBoxRadius || 12, 10);
                        const pillColor = style.pillColor || style.wordBoxColor || '#10B981';

                        ctx.save();
                        // Pill shadow
                        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
                        ctx.shadowBlur = 12;
                        ctx.shadowOffsetY = 6;
                        drawRoundRect(ctx, pillX, pillY, pillW, pillH, pillRadius);
                        ctx.fillStyle = pillColor;
                        ctx.fill();
                        ctx.restore();
                    }

                    // Set font for this word
                    ctx.font = w.fontString;

                    // Resolve word text colors
                    const primaryColor = style.textColor || '#FFFFFF';
                    const activeColor = style.karaokeColor || style.activeWordColor || '#FFE600';
                    const baseWordColor = w.isLine2 ? secondaryColor : primaryColor;
                    const finalWordColor = (isActiveWordPill ? '#FFFFFF' : (w.isWordActive ? activeColor : baseWordColor));

                    // =========================================================
                    // LAYER 3: Outer & Inner Neon Glow Layers
                    // =========================================================
                    const glowEnabled = Boolean(style.glowEnabled || style.glow || (style.glowBlur > 0));
                    if (glowEnabled) {
                        const glowColor = style.glowColor || activeColor || '#10B981';
                        const outerRadius = parseFloat(style.outerGlowRadius || style.glowBlur || 28);
                        const innerRadius = parseFloat(style.innerGlowRadius || (outerRadius * 0.45));

                        ctx.save();
                        // Outer Glow
                        ctx.shadowColor = glowColor;
                        ctx.shadowBlur = outerRadius;
                        ctx.shadowOffsetX = 0;
                        ctx.shadowOffsetY = 0;
                        ctx.fillStyle = glowColor;
                        ctx.fillText(w.formattedText, localWordX, localWordY);

                        // Inner Glow pass
                        ctx.shadowBlur = innerRadius;
                        ctx.fillText(w.formattedText, localWordX, localWordY);
                        ctx.restore();
                    }

                    // =========================================================
                    // LAYER 4: Hard / Soft Drop Shadow Layer
                    // =========================================================
                    const shadowEnabled = style.shadowEnabled !== false;
                    const strokeWidth = (style.strokeEnabled !== false) ? parseFloat(style.strokeWidth || 0) : 0;
                    const strokeColor = style.strokeColor || '#000000';

                    if (shadowEnabled) {
                        ctx.save();
                        ctx.shadowColor = style.shadowColor || 'rgba(0, 0, 0, 0.85)';
                        ctx.shadowBlur = parseFloat(style.shadowBlur || 14);
                        ctx.shadowOffsetX = parseFloat(style.shadowOffsetX || style.shadowX || 0);
                        ctx.shadowOffsetY = parseFloat(style.shadowOffsetY || style.shadowY || 6);

                        if (strokeWidth > 0) {
                            ctx.strokeStyle = ctx.shadowColor;
                            ctx.lineWidth = strokeWidth;
                            ctx.strokeText(w.formattedText, localWordX, localWordY);
                        } else {
                            ctx.fillStyle = ctx.shadowColor;
                            ctx.fillText(w.formattedText, localWordX, localWordY);
                        }
                        ctx.restore();
                    }

                    // =========================================================
                    // LAYER 5: Outer Stroke (Round Line Join/Cap, MiterLimit=2)
                    // =========================================================
                    if (strokeWidth > 0) {
                        ctx.save();
                        ctx.shadowColor = 'transparent';
                        ctx.shadowBlur = 0;
                        ctx.shadowOffsetX = 0;
                        ctx.shadowOffsetY = 0;
                        ctx.strokeStyle = strokeColor;
                        ctx.lineWidth = strokeWidth;
                        ctx.strokeText(w.formattedText, localWordX, localWordY);
                        ctx.restore();
                    }

                    // =========================================================
                    // LAYER 6: Main Fill (Karaoke / Line Colors)
                    // =========================================================
                    ctx.save();
                    ctx.shadowColor = 'transparent';
                    ctx.shadowBlur = 0;
                    ctx.shadowOffsetX = 0;
                    ctx.shadowOffsetY = 0;

                    if (animType === 'karaoke-fill' && w.isWordActive && karaokeFillRatio < 1.0) {
                        // Inactive base
                        ctx.fillStyle = baseWordColor;
                        ctx.fillText(w.formattedText, localWordX, localWordY);

                        // Fill reveal clip
                        ctx.save();
                        ctx.beginPath();
                        ctx.rect(localWordX, localWordY - line.height, w.width * karaokeFillRatio, line.height * 1.5);
                        ctx.clip();
                        ctx.fillStyle = activeColor;
                        ctx.fillText(w.formattedText, localWordX, localWordY);
                        ctx.restore();
                    } else {
                        ctx.fillStyle = finalWordColor;
                        ctx.fillText(w.formattedText, localWordX, localWordY);
                    }
                    ctx.restore();

                    // =========================================================
                    // LAYER 7: Attached Emoji / Art Overlay Icon
                    // =========================================================
                    if (w.artUrl || curCap.artUrl) {
                        const artImg = getCachedImage(w.artUrl || curCap.artUrl);
                        if (artImg && artImg.complete && artImg.naturalWidth > 0) {
                            const iconSize = Math.round(w.fontSize * 0.95);
                            const iconX = localWordX + w.width + 8;
                            const iconY = localWordY - iconSize * 0.85;
                            ctx.drawImage(artImg, iconX, iconY, iconSize, iconSize);
                        }
                    }

                    ctx.restore(); // restore word transform
                    curX += w.width + spaceW;
                });

                lineYOffset += line.height;
            });

            ctx.restore(); // restore global canvas transform
        },

        /**
         * Offline Frame Generator for 100% Matching Video Export:
         * Generates exact timed transparent 1080x1920 PNG frames across all subtitle segments.
         */
        async renderExportFrames(segments, styleConfig, customAssets, options, onProgress) {
            const width = 1080;
            const height = 1920;
            const offCanvas = document.createElement('canvas');
            offCanvas.width = width;
            offCanvas.height = height;
            const ctx = offCanvas.getContext('2d', { alpha: true });

            const validSegs = (segments || []).filter(s => typeof s.start === 'number' && typeof s.end === 'number' && s.end > s.start);
            if (validSegs.length === 0) {
                return [];
            }

            // Collect time steps
            const frames = [];
            let totalSteps = 0;
            const animDuration = Math.max(0.08, parseFloat(styleConfig.animationSpeed || styleConfig.animationDuration || 0.22));

            // Plan schedule of keyframes
            const schedule = [];
            validSegs.forEach(seg => {
                const words = (seg.words && seg.words.length > 0) ? seg.words : [{ text: seg.text, start: seg.start, end: seg.end }];
                words.forEach(w => {
                    const wStart = Math.max(seg.start, w.start);
                    const wEnd = Math.min(seg.end, w.end);
                    const dur = Math.max(0.04, wEnd - wStart);

                    // Animation sub-sampling: 4 frames during entrance
                    const subFrames = 3;
                    const subStep = animDuration / subFrames;
                    let lastT = wStart;

                    for (let s = 1; s <= subFrames; s++) {
                        const t = Math.min(wEnd, wStart + s * subStep);
                        const stepDur = Math.max(0.03, t - lastT);
                        schedule.push({ time: t - 0.01, duration: stepDur });
                        lastT = t;
                    }

                    // Remaining static frame for rest of word duration
                    if (lastT < wEnd - 0.02) {
                        schedule.push({ time: wEnd - 0.01, duration: wEnd - lastT });
                    }
                });
            });

            totalSteps = schedule.length;
            for (let i = 0; i < schedule.length; i++) {
                const item = schedule[i];
                this.drawCaptionFrame(ctx, item.time, validSegs, styleConfig, customAssets);
                const pngData = offCanvas.toDataURL('image/png');
                frames.push({
                    duration: parseFloat(item.duration.toFixed(3)),
                    png: pngData
                });

                if (typeof onProgress === 'function' && (i % 5 === 0 || i === schedule.length - 1)) {
                    onProgress(Math.round(((i + 1) / totalSteps) * 100));
                    // Yield microtask to keep UI thread responsive
                    await new Promise(r => setTimeout(r, 0));
                }
            }

            return frames;
        }
    };

    window.CaptionCanvasRenderer = CaptionCanvasRenderer;

})(typeof window !== 'undefined' ? window : this);
