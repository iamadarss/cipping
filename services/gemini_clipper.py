"""
Online AI Clipping Engine for UpClip Studio.
Supports Google AI Studio (Gemini) and major LLM providers (OpenAI, Anthropic,
Groq, OpenRouter, DeepSeek, Mistral, Together AI, Custom OpenAI-Compatible).
"""

from __future__ import annotations

import json
import logging
import os
import re
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

from services.transcript_parser import TranscriptParser

logger = logging.getLogger(__name__)

LLM_PROVIDERS: Dict[str, Dict[str, Any]] = {
    "gemini": {
        "name": "Google AI Studio (Gemini)",
        "type": "gemini",
        "default_model": "gemini-3.5-flash-lite",
        "fallback_model": "gemini-3.8-flash",
        "base_url": "",
        "key_placeholder": "AIzaSy... or AQ...",
        "docs_url": "https://aistudio.google.com/app/apikey",
    },
    "openai": {
        "name": "OpenAI",
        "type": "openai",
        "default_model": "gpt-4o-mini",
        "base_url": "https://api.openai.com/v1",
        "key_placeholder": "sk-...",
        "docs_url": "https://platform.openai.com/api-keys",
    },
    "anthropic": {
        "name": "Anthropic Claude",
        "type": "anthropic",
        "default_model": "claude-3-5-haiku-latest",
        "base_url": "https://api.anthropic.com/v1",
        "key_placeholder": "sk-ant-...",
        "docs_url": "https://console.anthropic.com/settings/keys",
    },
    "groq": {
        "name": "Groq",
        "type": "openai",
        "default_model": "llama-3.3-70b-versatile",
        "base_url": "https://api.groq.com/openai/v1",
        "key_placeholder": "gsk_...",
        "docs_url": "https://console.groq.com/keys",
    },
    "openrouter": {
        "name": "OpenRouter",
        "type": "openai",
        "default_model": "google/gemini-2.5-flash",
        "base_url": "https://openrouter.ai/api/v1",
        "key_placeholder": "sk-or-...",
        "docs_url": "https://openrouter.ai/keys",
    },
    "deepseek": {
        "name": "DeepSeek",
        "type": "openai",
        "default_model": "deepseek-chat",
        "base_url": "https://api.deepseek.com/v1",
        "key_placeholder": "sk-...",
        "docs_url": "https://platform.deepseek.com/api_keys",
    },
    "mistral": {
        "name": "Mistral AI",
        "type": "openai",
        "default_model": "mistral-small-latest",
        "base_url": "https://api.mistral.ai/v1",
        "key_placeholder": "...",
        "docs_url": "https://console.mistral.ai/api-keys",
    },
    "together": {
        "name": "Together AI",
        "type": "openai",
        "default_model": "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        "base_url": "https://api.together.xyz/v1",
        "key_placeholder": "...",
        "docs_url": "https://api.together.xyz/settings/api-keys",
    },
    "custom": {
        "name": "Custom OpenAI-Compatible Endpoint",
        "type": "openai",
        "default_model": "gpt-4o-mini",
        "base_url": "",
        "key_placeholder": "sk-...",
        "docs_url": "",
    },
}

OUTPUT_FORMATS: Dict[str, Dict[str, Any]] = {
    "minimal": {
        "label": "Minimal",
        "fields": ["start_time", "end_time"],
        "est_output_tokens_per_clip": 24,
        "example": '{"clips": [{"start_time": 12.5, "end_time": 45.8}]}',
    },
    "standard": {
        "label": "Standard",
        "fields": ["title", "start_time", "end_time", "duration"],
        "est_output_tokens_per_clip": 52,
        "example": '{"clips": [{"title": "Example Clip", "start_time": 12.5, "end_time": 45.8, "duration": 33.3}]}',
    },
    "detailed": {
        "label": "Detailed",
        "fields": ["title", "start_time", "end_time", "duration", "description"],
        "est_output_tokens_per_clip": 92,
        "example": '{"clips": [{"title": "Example Clip", "start_time": 12.5, "end_time": 45.8, "duration": 33.3, "description": "Short clip description"}]}',
    },
}

_FIELD_SCHEMAS: Dict[str, Dict[str, Any]] = {
    "title": {"type": "string"},
    "start_time": {"type": "number"},
    "end_time": {"type": "number"},
    "duration": {"type": "number"},
    "description": {"type": "string"},
}


def get_output_schema(output_format: str = "standard") -> Dict[str, Any]:
    """Build JSON schema containing only fields for the selected AI Output Format."""
    fmt = (output_format or "standard").lower().strip()
    if fmt not in OUTPUT_FORMATS:
        fmt = "standard"
    fields = OUTPUT_FORMATS[fmt]["fields"]
    return {
        "type": "object",
        "properties": {
            "clips": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {f: _FIELD_SCHEMAS[f] for f in fields},
                    "required": ["start_time", "end_time"],
                },
            },
        },
        "required": ["clips"],
    }


def estimate_clipping_tokens(
    prompt_chars: int,
    output_format: str = "standard",
    expected_clips: int = 5,
) -> Dict[str, int]:
    """Estimate input, output, and total tokens for a given prompt size and output format."""
    fmt = (output_format or "standard").lower().strip()
    if fmt not in OUTPUT_FORMATS:
        fmt = "standard"
    est_in = max(1, round(prompt_chars / 4))
    est_out = 16 + (max(1, int(expected_clips or 5)) * OUTPUT_FORMATS[fmt]["est_output_tokens_per_clip"])
    return {
        "estimated_input_tokens": est_in,
        "estimated_output_tokens": est_out,
        "estimated_total_tokens": est_in + est_out,
    }


def parse_clip_json(raw_text: str) -> Dict[str, Any]:
    """
    Robustly parse the first valid JSON object/array from an LLM response,
    preventing 'Extra data' errors from trailing text or multiple JSON objects.
    """
    if not raw_text or not raw_text.strip():
        raise ValueError("AI provider returned an empty response.")

    text = raw_text.strip()
    # Strip markdown code fences if present
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", text, flags=re.IGNORECASE)
    if fence_match:
        text = fence_match.group(1).strip()
    else:
        text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text).strip()

    decoder = json.JSONDecoder()
    # Find first '{' or '[' and decode a single JSON value
    obj_idx = text.find("{")
    arr_idx = text.find("[")
    if obj_idx == -1 and arr_idx == -1:
        raise ValueError(f"No JSON object found in AI response: {text[:200]}")

    if obj_idx == -1:
        start_idx = arr_idx
    elif arr_idx == -1:
        start_idx = obj_idx
    else:
        start_idx = min(obj_idx, arr_idx)

    parsed, _ = decoder.raw_decode(text, start_idx)
    if isinstance(parsed, list):
        return {"clips": parsed}
    if isinstance(parsed, dict):
        return parsed
    raise ValueError(f"Expected JSON object or array, got {type(parsed).__name__}")


CLIP_RESPONSE_SCHEMA: Dict[str, Any] = get_output_schema("standard")


def _http_post_json(url: str, headers: Dict[str, str], payload: Dict[str, Any], timeout: int = 60) -> Dict[str, Any]:
    """Send JSON POST request using stdlib urllib and surface real API error messages."""
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", **headers},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = ""
        try:
            raw = e.read().decode("utf-8", errors="replace")
            err_json = json.loads(raw)
            msg = (
                (err_json.get("error") or {}).get("message")
                if isinstance(err_json.get("error"), dict)
                else err_json.get("message") or err_json.get("error") or raw
            )
        except Exception:
            msg = raw or str(e)
        raise RuntimeError(f"HTTP {e.code}: {msg}") from e
    except urllib.error.URLError as e:
        raise RuntimeError(f"Network error: {e.reason}") from e


class GeminiClipper:
    """
    Multi-provider online AI clipping engine (Google AI Studio Gemini + OpenAI/Anthropic/Groq/etc.).
    """

    DEFAULT_MODEL = "gemini-3.5-flash-lite"
    FALLBACK_MODEL = "gemini-3.8-flash"

    def __init__(
        self,
        api_key: Optional[str] = None,
        provider: str = "gemini",
        base_url: str = "",
        model: str = "",
    ):
        self.provider = (provider or "gemini").lower().strip()
        if self.provider not in LLM_PROVIDERS:
            self.provider = "gemini"
        self.api_key = (api_key or (os.environ.get("GEMINI_API_KEY", "") if self.provider == "gemini" else "")).strip()
        self.base_url = (base_url or LLM_PROVIDERS[self.provider].get("base_url", "")).strip().rstrip("/")
        self.model = (model or LLM_PROVIDERS[self.provider]["default_model"]).strip()

    def _get_client(self, api_key: Optional[str] = None, timeout_ms: int = 30000):
        key = (api_key or self.api_key or os.environ.get("GEMINI_API_KEY", "")).strip()
        if not key:
            raise ValueError("Google AI Studio API key not found. Please configure it in Settings.")

        from google import genai
        from google.genai import types
        return genai.Client(api_key=key, http_options=types.HttpOptions(timeout=timeout_ms))

    def _generate_text(
        self,
        client,
        prompt: str,
        model: Optional[str] = None,
        json_schema: Optional[Dict[str, Any]] = None,
    ) -> tuple[str, str, Optional[Dict[str, int]]]:
        """Invoke Gemini via generate_content (primary) with Interactions API and fallback model resilience."""
        candidates = []
        for m in (model or self.model or self.DEFAULT_MODEL, self.FALLBACK_MODEL):
            if m and m not in candidates:
                candidates.append(m)

        last_err: Optional[Exception] = None
        for m in candidates:
            if hasattr(client, "models"):
                try:
                    from google.genai import types
                    cfg = None
                    if json_schema:
                        try:
                            cfg = types.GenerateContentConfig(
                                response_mime_type="application/json",
                                response_schema=json_schema,
                                temperature=0.2,
                            )
                        except Exception:
                            cfg = types.GenerateContentConfig(
                                response_mime_type="application/json",
                                temperature=0.2,
                            )
                    response = client.models.generate_content(model=m, contents=prompt, config=cfg)
                    usage = None
                    um = getattr(response, "usage_metadata", None)
                    if um is not None:
                        in_t = getattr(um, "prompt_token_count", None)
                        out_t = getattr(um, "candidates_token_count", None)
                        tot_t = getattr(um, "total_token_count", None)
                        if in_t is not None or out_t is not None:
                            usage = {
                                "actual_input_tokens": int(in_t or 0),
                                "actual_output_tokens": int(out_t or 0),
                                "actual_total_tokens": int(tot_t or ((in_t or 0) + (out_t or 0))),
                            }
                    return (response.text or "").strip(), m, usage
                except Exception as e:
                    last_err = e
                    err_str = str(e)
                    if any(tok in err_str for tok in ("401", "403", "429", "API_KEY", "PERMISSION_DENIED", "RESOURCE_EXHAUSTED")):
                        raise
                    logger.warning("generate_content failed for %s (%s); trying fallback.", m, e)

            if hasattr(client, "interactions"):
                try:
                    kwargs: Dict[str, Any] = {"model": m, "input": prompt, "store": False}
                    if json_schema:
                        kwargs["response_format"] = {
                            "type": "text",
                            "mime_type": "application/json",
                            "schema": json_schema,
                        }
                    interaction = client.interactions.create(**kwargs)
                    if getattr(interaction, "status", None) == "failed":
                        raise RuntimeError(f"Gemini interaction failed: {getattr(interaction, 'errors', None)}")
                    return (interaction.output_text or "").strip(), m, None
                except Exception as e:
                    last_err = e
                    if "404" in str(e) or "NOT_FOUND" in str(e):
                        continue
                    raise

        if last_err:
            raise last_err
        raise RuntimeError("No supported Gemini SDK method available on client.")

    def _generate_provider_text(
        self,
        prompt: str,
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        json_schema: Optional[Dict[str, Any]] = None,
    ) -> tuple[str, str, Optional[Dict[str, int]]]:
        """Dispatch prompt to the configured LLM provider."""
        prov = self.provider
        meta = LLM_PROVIDERS[prov]
        key = (api_key or self.api_key).strip()
        if not key:
            raise ValueError(f"{meta['name']} API key not found. Please configure it in Settings.")

        used_model = (model or self.model or meta["default_model"]).strip()

        if prov == "gemini":
            client = self._get_client(key)
            return self._generate_text(
                client,
                prompt,
                model=used_model,
                json_schema=json_schema,
            )

        if prov == "anthropic":
            url = f"{self.base_url or meta['base_url']}/messages"
            resp = _http_post_json(
                url,
                headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                payload={
                    "model": used_model,
                    "max_tokens": 2048 if json_schema else 64,
                    "messages": [{"role": "user", "content": prompt}],
                },
            )
            content = resp.get("content") or []
            text = "".join(block.get("text", "") for block in content if isinstance(block, dict))
            u = resp.get("usage") or {}
            usage = None
            if u:
                in_t = int(u.get("input_tokens", 0) or 0)
                out_t = int(u.get("output_tokens", 0) or 0)
                usage = {"actual_input_tokens": in_t, "actual_output_tokens": out_t, "actual_total_tokens": in_t + out_t}
            return text.strip(), used_model, usage

        # OpenAI-compatible providers
        base = (self.base_url or meta["base_url"]).rstrip("/")
        if not base:
            raise ValueError(f"Base URL is required for {meta['name']}.")
        url = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        payload: Dict[str, Any] = {
            "model": used_model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.2,
        }
        if json_schema and prov in ("openai", "groq", "deepseek", "mistral"):
            payload["response_format"] = {"type": "json_object"}
        resp = _http_post_json(url, headers={"Authorization": f"Bearer {key}"}, payload=payload)
        choices = resp.get("choices") or []
        if not choices:
            raise RuntimeError(f"{meta['name']} returned an empty response.")
        text = ((choices[0].get("message") or {}).get("content") or "").strip()
        u = resp.get("usage") or {}
        usage = None
        if u:
            in_t = int(u.get("prompt_tokens", 0) or 0)
            out_t = int(u.get("completion_tokens", 0) or 0)
            usage = {"actual_input_tokens": in_t, "actual_output_tokens": out_t, "actual_total_tokens": int(u.get("total_tokens", in_t + out_t) or (in_t + out_t))}
        return text, used_model, usage

    def test_connection(self, api_key: Optional[str] = None) -> Dict[str, Any]:
        """Verify the configured provider API key with a fast minimal request."""
        meta = LLM_PROVIDERS[self.provider]
        try:
            ping_model = self.DEFAULT_MODEL if self.provider == "gemini" else None
            text, used_model, _ = self._generate_provider_text(
                "Ping. Respond with OK.",
                api_key=api_key,
                model=ping_model,
                json_schema=None,
            )
            return {
                "success": True,
                "provider": self.provider,
                "model": used_model,
                "message": f"Connection to {meta['name']} successful!",
                "response": text,
            }
        except Exception as e:
            logger.error("%s connection test failed: %s", meta["name"], e)
            return {
                "success": False,
                "provider": self.provider,
                "error": str(e),
                "message": f"Connection failed: {str(e)}",
            }

    def analyze_and_clip(
        self,
        transcript_segments: List[Dict[str, Any]],
        api_key: Optional[str] = None,
        model: Optional[str] = None,
        target_clip_count: Optional[int] = None,
        min_duration: float = 45.0,
        max_duration: float = 120.0,
        language_hint: Optional[str] = None,
        output_format: str = "standard",
    ) -> Dict[str, Any]:
        """
        Analyze normalized transcript and extract short-form clips using the selected AI Output Format.
        """
        if not transcript_segments:
            return {"total_clips": 0, "clips": [], "error": "Transcript is empty"}

        fmt = (output_format or "standard").lower().strip()
        if fmt not in OUTPUT_FORMATS:
            fmt = "standard"
        fmt_meta = OUTPUT_FORMATS[fmt]
        allowed_fields = fmt_meta["fields"]
        schema = get_output_schema(fmt)

        formatted_transcript = TranscriptParser.format_for_ai(transcript_segments)
        if target_clip_count and target_clip_count > 0:
            clip_count_instruction = f"Target exactly {target_clip_count} clips if the content supports it."
        else:
            clip_count_instruction = "Identify 3 to 7 engaging standalone segments."

        field_rules = [
            '- "start_time" and "end_time" (required floats in seconds matching transcript timestamps).',
        ]
        if "title" in allowed_fields:
            field_rules.append('- "title": concise clip title in the exact spoken language of the segment.')
        if "duration" in allowed_fields:
            field_rules.append('- "duration": round(end_time - start_time, 2).')
        if "description" in allowed_fields:
            field_rules.append('- "description": short 1-sentence summary of the clip.')

        prompt = f"""You are a video editor selecting standalone short-form clips from a timestamped transcript.

Rules:
1. Each clip duration should be between {min_duration:.0f}s and {max_duration:.0f}s (unless the entire video is shorter).
2. Start at a strong opening and end at a complete sentence or thought.
3. {clip_count_instruction}
4. Output ONLY these fields per clip:
{chr(10).join(field_rules)}

Transcript:
{formatted_transcript}

Respond ONLY with valid JSON matching this structure (no extra text or markdown):
{fmt_meta["example"]}"""

        est_usage = estimate_clipping_tokens(len(prompt), fmt, target_clip_count or 5)

        try:
            raw_text, used_model, actual_usage = self._generate_provider_text(
                prompt,
                api_key=api_key,
                model=model,
                json_schema=schema,
            )
            logger.debug("Raw AI clipping response (%s, %s): %s", self.provider, fmt, raw_text[:1000])
            data = parse_clip_json(raw_text)

            raw_clips = data.get("clips")
            if not isinstance(raw_clips, list):
                raise ValueError("AI JSON response missing 'clips' array.")

            valid_clips = []
            for item in raw_clips:
                if not isinstance(item, dict):
                    continue
                if "start_time" not in item or "end_time" not in item:
                    continue
                try:
                    st = round(float(item["start_time"]), 2)
                    et = round(float(item["end_time"]), 2)
                except (TypeError, ValueError):
                    continue
                if et <= st:
                    continue
                dur = round(et - st, 2)
                clip_obj: Dict[str, Any] = {
                    "start_time": st,
                    "end_time": et,
                    "duration_sec": dur,
                }
                if "title" in allowed_fields and item.get("title"):
                    clip_obj["title"] = str(item["title"]).strip()
                if "duration" in allowed_fields:
                    clip_obj["duration"] = round(float(item.get("duration") or dur), 2)
                if "description" in allowed_fields and item.get("description"):
                    clip_obj["description"] = str(item["description"]).strip()
                valid_clips.append(clip_obj)

            return {
                "total_clips": len(valid_clips),
                "clips": valid_clips,
                "output_format": fmt,
                "model_used": used_model,
                "provider": self.provider,
                "token_usage": {
                    "estimated": est_usage,
                    "actual": actual_usage,
                },
            }

        except Exception as e:
            logger.error("Online clipping analysis error (%s): %s", self.provider, e)
            return {
                "total_clips": 0,
                "clips": [],
                "output_format": fmt,
                "token_usage": {
                    "estimated": est_usage,
                    "actual": None,
                },
                "error": str(e),
            }
