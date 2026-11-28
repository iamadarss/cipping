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

CLIP_RESPONSE_SCHEMA: Dict[str, Any] = {
    "type": "object",
    "properties": {
        "total_clips": {"type": "integer"},
        "clips": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "viral_score": {"type": "integer"},
                    "start_time": {"type": "number"},
                    "end_time": {"type": "number"},
                    "duration_sec": {"type": "number"},
                },
                "required": ["title", "viral_score", "start_time", "end_time", "duration_sec"],
            },
        },
    },
    "required": ["total_clips", "clips"],
}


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
    ) -> tuple[str, str]:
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
                    cfg = (
                        types.GenerateContentConfig(response_mime_type="application/json", temperature=0.2)
                        if json_schema
                        else None
                    )
                    response = client.models.generate_content(model=m, contents=prompt, config=cfg)
                    return (response.text or "").strip(), m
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
                    return (interaction.output_text or "").strip(), m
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
        json_mode: bool = False,
    ) -> tuple[str, str]:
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
                json_schema=CLIP_RESPONSE_SCHEMA if json_mode else None,
            )

        if prov == "anthropic":
            url = f"{self.base_url or meta['base_url']}/messages"
            resp = _http_post_json(
                url,
                headers={"x-api-key": key, "anthropic-version": "2023-06-01"},
                payload={
                    "model": used_model,
                    "max_tokens": 2048 if json_mode else 64,
                    "messages": [{"role": "user", "content": prompt}],
                },
            )
            content = resp.get("content") or []
            text = "".join(block.get("text", "") for block in content if isinstance(block, dict))
            return text.strip(), used_model

        # OpenAI-compatible providers (openai, groq, openrouter, deepseek, mistral, together, custom)
        base = (self.base_url or meta["base_url"]).rstrip("/")
        if not base:
            raise ValueError(f"Base URL is required for {meta['name']}.")
        url = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
        payload: Dict[str, Any] = {
            "model": used_model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.2,
        }
        if json_mode and prov in ("openai", "groq", "deepseek", "mistral"):
            payload["response_format"] = {"type": "json_object"}
        resp = _http_post_json(url, headers={"Authorization": f"Bearer {key}"}, payload=payload)
        choices = resp.get("choices") or []
        if not choices:
            raise RuntimeError(f"{meta['name']} returned an empty response.")
        text = ((choices[0].get("message") or {}).get("content") or "").strip()
        return text, used_model

    def test_connection(self, api_key: Optional[str] = None) -> Dict[str, Any]:
        """Verify the configured provider API key with a fast minimal request."""
        meta = LLM_PROVIDERS[self.provider]
        try:
            ping_model = self.DEFAULT_MODEL if self.provider == "gemini" else None
            text, used_model = self._generate_provider_text(
                "Ping. Respond with OK.",
                api_key=api_key,
                model=ping_model,
                json_mode=False,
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
    ) -> Dict[str, Any]:
        """
        Analyze normalized transcript and extract viral short-form clips.
        Guarantees structured JSON output with exact timestamps and dynamic durations.
        """
        if not transcript_segments:
            return {"total_clips": 0, "clips": [], "error": "Transcript is empty"}

        # Format transcript with timestamps
        formatted_transcript = TranscriptParser.format_for_ai(transcript_segments)
        transcript_total_dur = max(0.1, transcript_segments[-1]["end"] - transcript_segments[0]["start"])

        if target_clip_count and target_clip_count > 0:
            clip_count_instruction = f"Target exactly {target_clip_count} clips if the content supports it."
        else:
            clip_count_instruction = "Identify 3 to 7 of the most engaging, viral-worthy standalone segments."

        prompt = f"""
You are an expert viral content strategist and video editor specializing in YouTube Shorts, Instagram Reels, and TikTok clips.

Analyze the following timestamped video transcript. Identify and select the highest-potential viral clips.

## Transcript Rules & Dynamic Durations:
1. Dynamic Clip Duration: Each clip duration MUST be between {min_duration:.0f} seconds and {max_duration:.0f} seconds. Never cut short or micro-clips below {min_duration:.0f}s unless the entire video is shorter.
2. Complete Thoughts & Narrative Hooks:
   - Every clip must start at a compelling hook or the beginning of a key point/story.
   - Every clip must conclude at a complete sentence, thought, punchline, or takeaway.
   - NEVER cut mid-sentence or mid-explanation.
3. Language: The "title" of each clip MUST be in the exact same language (e.g. Hindi, Hinglish, English, etc.) as spoken in that segment.
4. Timestamps: "start_time" and "end_time" must be exact float seconds matching the transcript timestamps. "duration_sec" must equal round(end_time - start_time, 2).
5. Viral Score: Rate each clip honestly on virality potential (1 to 100), where 90+ is an exceptional viral hook, high retention, and strong payoff.
6. {clip_count_instruction}

## Timestamped Transcript:
{formatted_transcript}

Respond ONLY with valid JSON conforming strictly to this JSON schema:
{{
  "total_clips": <integer count of returned clips>,
  "clips": [
    {{
      "title": "<Catchy Viral Clip Name in the transcript's language>",
      "viral_score": <integer between 1 and 100>,
      "start_time": <float start seconds>,
      "end_time": <float end seconds>,
      "duration_sec": <float duration seconds>
    }}
  ]
}}
"""

        try:
            raw_text, used_model = self._generate_provider_text(
                prompt,
                api_key=api_key,
                model=model,
                json_mode=True,
            )
            cleaned_json = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_text.strip())
            # Extract JSON object if model wrapped it with prose
            if not cleaned_json.startswith("{"):
                m_obj = re.search(r"\{[\s\S]*\}", cleaned_json)
                if m_obj:
                    cleaned_json = m_obj.group(0)
            data = json.loads(cleaned_json)

            raw_clips = data.get("clips", [])
            valid_clips = []
            for item in raw_clips:
                st = round(float(item.get("start_time", 0.0)), 2)
                et = round(float(item.get("end_time", 0.0)), 2)
                dur = round(et - st, 2)
                if et > st and dur >= min(min_duration * 0.7, transcript_total_dur * 0.5):
                    valid_clips.append({
                        "title": str(item.get("title") or f"Viral Clip {len(valid_clips)+1}").strip(),
                        "viral_score": int(item.get("viral_score", 85)),
                        "start_time": st,
                        "end_time": et,
                        "duration_sec": dur,
                    })

            valid_clips.sort(key=lambda x: x["viral_score"], reverse=True)

            return {
                "total_clips": len(valid_clips),
                "clips": valid_clips,
                "model_used": used_model,
                "provider": self.provider,
            }

        except Exception as e:
            logger.error("Online clipping analysis error (%s): %s", self.provider, e)
            return {
                "total_clips": 0,
                "clips": [],
                "error": str(e),
            }
