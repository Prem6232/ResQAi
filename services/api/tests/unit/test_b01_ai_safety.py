import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from geoalchemy2.shape import from_shape
from shapely.geometry import Point

from app.ai import hf_bootstrap
from app.ai.pipeline import execute_report_ai_pipeline
from app.ai.warmup import check_ai_readiness
from app.api.v1.endpoints.health import check_health
from app.core.config import settings
from app.models.entities import AIAssessment, MediaAsset, Report


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_b01_live_remote_ml_failure_never_fabricates_mock_output_and_marks_ai_failed(monkeypatch):
    monkeypatch.setattr(settings, "AI_ADAPTER_MODE", "live")
    monkeypatch.setattr(settings, "ML_INFERENCE_BASE_URL", "http://127.0.0.1:59999")
    monkeypatch.setattr(settings, "ML_REMOTE_TIMEOUT_SECONDS", 0.5)
    for attr in ("TEXT_INFERENCE_URL", "VOICE_INFERENCE_URL", "DUPLICATE_INFERENCE_URL", "VISION_INFERENCE_URL"):
        monkeypatch.setattr(settings, attr, "")

    report = Report(
        id=uuid.uuid4(),
        reporter_id=uuid.uuid4(),
        channel="voice",
        category="medical",
        urgency="critical",
        raw_text="Voice emergency report",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="Habibganj",
        status="submitted",
        processing_state="received",
        delivery_state="received_by_server",
    )
    report.media_assets = [
        MediaAsset(id=uuid.uuid4(), report_id=report.id, file_type="audio", s3_key="voice/clip.wav"),
        MediaAsset(id=uuid.uuid4(), report_id=report.id, file_type="image", s3_key="img/photo.jpg"),
    ]
    report.ai_assessments = []
    report.incident_links = []

    rep_res = MagicMock()
    rep_res.scalar_one_or_none.return_value = report
    inc_res = MagicMock()
    inc_res.scalars.return_value.all.return_value = [
        SimpleNamespace(
            public_code="INC-777",
            category="medical",
            location=from_shape(Point(77.4127, 23.2600), srid=4326),
            title="Medical emergency nearby",
        )
    ]
    link_res = report.id

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[rep_res, inc_res])
    db.scalar = AsyncMock(return_value=link_res)
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    with (
        patch("app.ai.adapters.voice_transcriber._fetch_s3_audio_bytes", return_value=b"RIFFfakeaudio"),
        patch("app.ai.adapters.vision_detector._fetch_s3_image_bytes", return_value=b"\xff\xd8\xff\xe0fakeimg"),
        patch("app.ai.pipeline.create_outbox_event", AsyncMock()) as mock_outbox,
    ):
        evidence = _drive_coro(execute_report_ai_pipeline(db, report.id))

    assert evidence is not None
    assert report.processing_state == "ai_failed"
    assert report.raw_text == "Voice emergency report"

    # Vision must not return fabricated possible_fire_smoke_evidence
    assert evidence.vision is not None
    assert evidence.vision.finding == "unavailable"
    assert evidence.vision.adapter == "unavailable"
    assert evidence.vision.modelScore is None
    assert evidence.vision.boundingBoxes == []
    assert evidence.corroboratingVisual is False

    # Voice must not fabricate fire/smoke shop transcript
    assert evidence.voice is not None
    assert evidence.voice.adapter == "unavailable"
    assert evidence.voice.transcript == ""
    assert evidence.voice.confidence is None
    assert evidence.voice.unverified is True

    # Text classifier must indicate unavailable and require human review
    assert evidence.text is not None
    assert evidence.text.suggestedCategory == "unavailable"
    assert evidence.text.modelScore is None
    assert evidence.text.reviewRequired is True
    assert evidence.text.adapter == "unavailable"

    added_assessments = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], AIAssessment)]
    assert len(added_assessments) >= 3
    assert all(a.is_flagged_uncertain is True for a in added_assessments)
    mock_outbox.assert_awaited_once()
    assert mock_outbox.call_args.kwargs["payload"]["processing_state"] == "ai_failed"


def test_b01_ai_readiness_and_health_expose_missing_live_models(monkeypatch):
    monkeypatch.setattr(settings, "AI_ADAPTER_MODE", "live")
    monkeypatch.setattr(settings, "ML_INFERENCE_BASE_URL", "")
    for attr in ("TEXT_INFERENCE_URL", "VOICE_INFERENCE_URL", "DUPLICATE_INFERENCE_URL", "VISION_INFERENCE_URL"):
        monkeypatch.setattr(settings, attr, "")
    monkeypatch.setattr(hf_bootstrap, "_existing_local_model_dir", lambda *_args, **_kwargs: None)
    monkeypatch.setattr("app.ai.warmup._existing_local_model_dir", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(settings, "REDIS_URL", "")

    readiness = check_ai_readiness()
    assert readiness["ai_ready"] is False
    assert all(p["ready"] is False and p["source"] == "missing" for p in readiness["pipelines"].values())

    db = MagicMock()
    db.execute = AsyncMock(return_value=MagicMock(scalar=lambda: "3.4"))
    health = _drive_coro(check_health(db))
    assert health["ai_ready"] is False
    assert health["ai_mode"] == "live"
