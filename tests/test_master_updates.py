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
