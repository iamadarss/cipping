"""Focused verification tests for Master Prompt updates."""

from pathlib import Path
from services.gemini_clipper import GeminiClipper, LLM_PROVIDERS
from services.model_manager import ModelManager
from utils.clip_generator import ClipGenerator
import config
from app import create_app


def test_llm_providers_and_clipper_init():
    expected = {"gemini", "openai", "anthropic", "groq", "openrouter", "deepseek", "mistral", "together", "custom"}
    assert expected.issubset(set(LLM_PROVIDERS.keys()))
    c = GeminiClipper(api_key="sk-test", provider="openai")
    assert c.provider == "openai"
    assert c.model == "gpt-4o-mini"


def test_model_manager_order_and_install_check(tmp_path):
    mm = ModelManager(storage_dir=tmp_path)
    models = mm.list_models()
    assert [m["id"] for m in models] == [
        "all-MiniLM-L6-v2",
        "bge-small-en-v1.5",
        "paraphrase-multilingual-MiniLM-L12-v2",
        "multilingual-e5-small",
    ]
    # Partial dir with only config.json must NOT be marked installed
    partial = tmp_path / "all-MiniLM-L6-v2"
    partial.mkdir()
    (partial / "config.json").write_text("{}", encoding="utf-8")
    assert mm.is_model_installed("all-MiniLM-L6-v2") is False


def test_clip_naming_content_vs_sequential(tmp_path):
    gen = ClipGenerator(tmp_path / "dummy.mp4")
    content_name = gen._build_clip_name(
        index=1,
        naming=config.NAME_CONTENT,
        prefix="Short_",
        format_str="01",
        title="Five Tips For Productivity",
    )
    assert content_name == "Five_Tips_For_Productivity.mp4"

    seq_name = gen._build_clip_name(
        index=2,
        naming=config.NAME_SEQUENTIAL,
        prefix="Short_",
        format_str="01",
        title="Five Tips For Productivity",
    )
    assert seq_name == "Short_02.mp4"


def test_routes_and_templates_clean():
    app = create_app()
    client = app.test_client()

    # API status for unconfigured provider must not claim verified/configured
    res = client.get("/api/settings/api-key?provider=openai")
    assert res.status_code == 200
    data = res.get_json()
    assert data["has_key"] is False
    assert data["verified"] is False

    # Home page: New Project button + 3-card layout
    home_html = client.get("/").get_data(as_text=True)
    assert 'id="btnHomeNewProject"' in home_html
    assert "Welcome to" in home_html
    assert "AI Clip Studio" in home_html
    assert "Caption Studio" in home_html

    # Settings page: 9 providers, no privacy/storage/downloads
    settings_html = client.get("/settings").get_data(as_text=True)
    for pid in LLM_PROVIDERS:
        assert f'value="{pid}"' in settings_html
    assert 'id="pane-privacy"' not in settings_html
    assert 'id="pane-storage"' not in settings_html
    assert 'id="pane-downloads"' not in settings_html

    # Storage route purged
    assert client.get("/api/settings/storage").status_code == 404

    # Dashboard: Mode selector + naming blur/fade IDs, purged sections absent
    dash_html = client.get("/dashboard").get_data(as_text=True)
    assert 'id="cfgClippingEngineSelect"' in dash_html
    assert 'id="namingCardContent"' in dash_html
    assert 'id="namingSequentialFields"' in dash_html
    for removed in ("btnToggleAllSettings", "sec-clipmode", "sec-merger", "sec-silence", "sec-viral", "wfCardHighlights"):
        assert removed not in dash_html


def test_run_pipeline_job_completes_with_srt_no_nameerror(tmp_path, monkeypatch):
    """Regression test: run_pipeline_job completes with custom SRT and 3 clips without viral_ranking_enabled NameError."""
    import subprocess
    from routes.process import PipelineJob, run_pipeline_job
    from services.gemini_clipper import GeminiClipper

    app = create_app()
    test_vid_name = "test_reg_pipeline.mp4"
    test_srt_name = "test_reg_pipeline.srt"
    test_vid_path = config.INPUT_DIR / test_vid_name
    test_srt_path = config.SUBTITLE_DIR / test_srt_name
    config.INPUT_DIR.mkdir(parents=True, exist_ok=True)
    config.SUBTITLE_DIR.mkdir(parents=True, exist_ok=True)

    # Create a 30s video with silent audio using ffmpeg
    subprocess.run(
        [
            config.FFMPEG_PATH, "-y",
            "-f", "lavfi", "-i", "color=c=black:s=640x360:d=30",
            "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
            "-t", "30", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
            str(test_vid_path),
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
    )
    test_srt_path.write_text(
        "1\n00:00:00,000 --> 00:00:10,000\nFirst clip speech\n\n"
        "2\n00:00:10,000 --> 00:00:20,000\nSecond clip speech\n\n"
        "3\n00:00:20,000 --> 00:00:30,000\nThird clip speech\n",
        encoding="utf-8",
    )

    def _fake_analyze(self, *args, **kwargs):
        return {
            "total_clips": 3,
            "clips": [
                {"title": "Clip One", "viral_score": 90, "start_time": 0.0, "end_time": 10.0, "duration_sec": 10.0},
                {"title": "Clip Two", "viral_score": 85, "start_time": 10.0, "end_time": 20.0, "duration_sec": 10.0},
                {"title": "Clip Three", "viral_score": 80, "start_time": 20.0, "end_time": 30.0, "duration_sec": 10.0},
            ],
            "model_used": "gemini-3.5-flash-lite",
        }

    monkeypatch.setattr(GeminiClipper, "analyze_and_clip", _fake_analyze)
    monkeypatch.setattr(config, "MIN_DURATION", 5.0, raising=False)
    clips_tmp = tmp_path / "clips"
    clips_tmp.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(config, "CLIPS_DIR", clips_tmp)

    try:
        for vr_setting in ({}, {"viral_ranking_enabled": True}, {"viral_ranking_enabled": False}):
            settings = {
                "aspect": "4:5",
                "clipping_engine": "online",
                "gemini_api_key": "test-key",
                "whisper_enabled": False,
                "use_uploaded_subtitles": True,
                "uploaded_subtitle_file": test_srt_name,
                "caption_enabled": True,
                "subtitle_enabled": True,
                "smart_reframe_enabled": False,
                "audio_energy_enabled": False,
                "motion_detection_enabled": False,
                "emotion_detection_enabled": False,
                **vr_setting,
            }
            job = PipelineJob("reg_job", test_vid_name, settings)
            run_pipeline_job(job, app)
            assert job.status == "done", f"Pipeline failed: {job.error} | logs={job.logs}"
            assert job.finished is True
            assert len(job.result["clips"]) == 3
            assert "viral_ranking_enabled" not in job.result
    finally:
        test_vid_path.unlink(missing_ok=True)
        test_srt_path.unlink(missing_ok=True)


def test_output_formats_schemas_and_token_estimates(monkeypatch):
    from services.gemini_clipper import get_output_schema, estimate_clipping_tokens, parse_clip_json

    # 1-3: Schemas for minimal, standard, detailed
    s_min = get_output_schema("minimal")["properties"]["clips"]["items"]["properties"]
    assert set(s_min.keys()) == {"start_time", "end_time"}
    s_std = get_output_schema("standard")["properties"]["clips"]["items"]["properties"]
    assert set(s_std.keys()) == {"title", "start_time", "end_time", "duration"}
    s_det = get_output_schema("detailed")["properties"]["clips"]["items"]["properties"]
    assert set(s_det.keys()) == {"title", "start_time", "end_time", "duration", "description"}

    # 4-5: Token estimate ordering (minimal < standard < detailed)
    e_min = estimate_clipping_tokens(2000, "minimal", 5)
    e_std = estimate_clipping_tokens(2000, "standard", 5)
    e_det = estimate_clipping_tokens(2000, "detailed", 5)
    assert e_min["estimated_output_tokens"] < e_std["estimated_output_tokens"] < e_det["estimated_output_tokens"]
    assert e_min["estimated_total_tokens"] == e_min["estimated_input_tokens"] + e_min["estimated_output_tokens"]

    # 6-8: Extra data / multiple JSON objects / markdown fences / empty / invalid
    extra_text_resp = '```json\n{"clips": [{"start_time": 1.0, "end_time": 20.0}]}\n```\nHere is some extra commentary\n{"extra": 123}'
    parsed = parse_clip_json(extra_text_resp)
    assert len(parsed["clips"]) == 1
    assert parsed["clips"][0]["start_time"] == 1.0

    # 9: Viral score removed from GeminiClipper output
    c = GeminiClipper(api_key="k", provider="gemini")
    monkeypatch.setattr(
        c,
        "_generate_provider_text",
        lambda *a, **kw: ('{"clips": [{"title": "T1", "start_time": 0, "end_time": 30, "duration": 30, "viral_score": 99}]}', "gemini-3.5-flash-lite", {"actual_input_tokens": 10, "actual_output_tokens": 20, "actual_total_tokens": 30}),
    )
    res = c.analyze_and_clip([{"start": 0.0, "end": 30.0, "text": "hello"}], output_format="standard")
    assert res["total_clips"] == 1
    assert "viral_score" not in res["clips"][0]
    assert res["token_usage"]["actual"]["actual_total_tokens"] == 30


def test_local_icons_srt_drop_and_mutual_exclusion():
    from pathlib import Path
    app = create_app()
    client = app.test_client()

    # Local lucide.min.js bundled and zero unpkg.com/lucide in templates
    assert (Path(config.ROOT_DIR) / "static" / "js" / "lucide.min.js").is_file()
    for html_path in (Path(config.ROOT_DIR) / "templates").glob("*.html"):
        txt = html_path.read_text(encoding="utf-8")
        assert "unpkg.com/lucide" not in txt, f"External Lucide CDN still in {html_path.name}"

    # Dashboard has AI Output Format, Naming Mode, and fixed "Drop SRT File"
    dash = client.get("/dashboard").get_data(as_text=True)
    assert 'id="cfgAiOutputFormat"' in dash
    assert 'id="clipNamingMode"' in dash
    assert "Drop SRT File" in dash

    # Invalid subtitle upload rejected clearly
    import io
    bad = client.post("/upload/subtitle", data={"subtitle": (io.BytesIO(b"bad"), "bad.exe")}, content_type="multipart/form-data")
    assert bad.status_code == 400
    assert bad.get_json()["success"] is False

    # Step 2 Config / AI Clip Configuration & Engine Settings removed
    assert "AI Clip Configuration" not in dash
    assert "Step 02 Config" not in dash


def test_offline_models_lifecycle_and_strict_verification(tmp_path, monkeypatch):
    from services.model_manager import ModelManager, model_manager
    from services.embedding_clipper import EmbeddingClipper, _MODEL_CACHE

    mm = ModelManager(storage_dir=tmp_path)
    dep = mm.get_dependency_status()
    assert dep["ok"] is True, f"sentence_transformers missing: {dep}"

    # All models in fresh dir must report not_downloaded (never pretend ready)
    models = mm.list_models()
    assert all(m["status"] == "not_downloaded" and m["installed"] is False for m in models)
    assert mm.get_active_model_id() == ""

    # Partial file must fail integrity check
    partial = tmp_path / "all-MiniLM-L6-v2"
    partial.mkdir()
    (partial / "config.json").write_text("{}", encoding="utf-8")
    (partial / "model.safetensors").write_bytes(b"tiny")
    ok, err = mm.verify_model_integrity("all-MiniLM-L6-v2")
    assert ok is False and "incomplete" in err.lower()

    # Selecting non-downloaded model must fail explicitly (no silent heuristic fallback)
    orig_dir = model_manager.storage_dir
    _MODEL_CACHE.clear()
    monkeypatch.setattr(model_manager, "storage_dir", tmp_path)
    clipper = EmbeddingClipper(model_id="all-MiniLM-L6-v2")
    long_segs = [{"start": float(i * 10), "end": float((i + 1) * 10), "text": f"Sentence {i}."} for i in range(15)]
    res = clipper.clip(long_segs, model_id="all-MiniLM-L6-v2", max_duration=60.0)
    assert res["total_clips"] == 0
    assert "error" in res and res["fallback_used"] is False

    # Restore real storage_dir and verify real offline semantic segmentation if all-MiniLM-L6-v2 is installed
    monkeypatch.setattr(model_manager, "storage_dir", orig_dir)
    if model_manager.is_model_installed("all-MiniLM-L6-v2"):
        real_res = clipper.clip(long_segs, model_id="all-MiniLM-L6-v2", max_duration=60.0)
        assert real_res["total_clips"] >= 1
        assert real_res["selected_model"] == "all-MiniLM-L6-v2"
        assert real_res["actual_model_loaded"] == "all-MiniLM-L6-v2"
        assert real_res["segmentation_mode"] == "semantic_embeddings"
        assert real_res["fallback_used"] is False

    # Embeddings API endpoints report dependency_ok and lifecycle status
    app = create_app()
    client = app.test_client()
    emb_res = client.get("/api/models/embeddings").get_json()
    assert emb_res["success"] is True
    assert emb_res["dependency_ok"] is True
    assert "loaded_model_id" in emb_res
