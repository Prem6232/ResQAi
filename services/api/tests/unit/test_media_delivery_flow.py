from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
import uuid

import pytest

from app.core.config import settings
from app.core.exceptions import ForbiddenError
from app.models.entities import Assignment, Incident, IncidentReport, MediaAsset, Report, AIAssessment, User
from app.modules.media.schemas import PresignedUrlRequest
from app.modules.media.service import (
    ALLOWED_MIME_TYPES,
    create_presigned_upload,
    fetch_media_content_bytes,
    normalize_mime_type,
    serialize_media_asset,
    store_direct_media_upload,
)
from app.modules.responder.service import build_assignment_response


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_mobile_and_browser_audio_mime_types_are_supported():
    assert normalize_mime_type("audio/webm;codecs=opus") == "audio/webm"
    assert ALLOWED_MIME_TYPES["audio/m4a"] == "audio"
    assert ALLOWED_MIME_TYPES["audio/x-m4a"] == "audio"
    assert ALLOWED_MIME_TYPES["audio/aac"] == "audio"
    assert ALLOWED_MIME_TYPES["image/heic"] == "image"


def test_db_media_fallback_upload_download_and_assignment_serialization(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "S3_ENDPOINT_URL", "http://localhost:9000")
    monkeypatch.setattr(settings, "S3_PUBLIC_ENDPOINT_URL", "")

    citizen = User(
        id=uuid.uuid4(),
        email="citizen@bhopal.resqai",
        hashed_password="x",
        full_name="Citizen",
        role="citizen",
    )

    db_up = MagicMock()
    db_up.add = MagicMock()
    db_up.commit = AsyncMock()

    presigned = _drive_coro(
        create_presigned_upload(
            db_up,
            PresignedUrlRequest(
                fileName="fire_voice.m4a",
                mimeType="audio/m4a",
                fileSizeBytes=2048,
            ),
            current_user=citizen,
        )
    )
    asset = db_up.add.call_args.args[0]
    assert isinstance(asset, MediaAsset)
    assert asset.storage_backend == "db"
    assert "/api/v1/media/" in presigned.uploadUrl
    assert "/upload?" in presigned.uploadUrl

    # Extract exp & sig from signed upload URL and upload audio bytes
    query = presigned.uploadUrl.split("?", 1)[1]
    params = dict(part.split("=", 1) for part in query.split("&"))

    db_store = MagicMock()
    db_store.execute = AsyncMock(return_value=MagicMock(scalar_one_or_none=lambda: asset))
    db_store.commit = AsyncMock()

    saved_dto = _drive_coro(
        store_direct_media_upload(
            db=db_store,
            asset_id=str(asset.id),
            raw_bytes=b"FAKE_M4A_AUDIO_BYTES",
            content_type="audio/m4a",
            exp=int(params["exp"]),
            sig=params["sig"],
        )
    )
    assert asset.content_bytes == b"FAKE_M4A_AUDIO_BYTES"
    assert saved_dto.url is not None and "/content?" in saved_dto.url

    # Invalid signature must be rejected
    with pytest.raises(ForbiddenError):
        _drive_coro(
            fetch_media_content_bytes(
                db=db_store,
                asset_id=str(asset.id),
                exp=int(params["exp"]),
                sig="0" * 64,
            )
        )

    # Signed content URL serves exact bytes
    c_query = saved_dto.url.split("?", 1)[1]
    c_params = dict(part.split("=", 1) for part in c_query.split("&"))
    raw, mime, fname = _drive_coro(
        fetch_media_content_bytes(
            db=db_store,
            asset_id=str(asset.id),
            exp=int(c_params["exp"]),
            sig=c_params["sig"],
        )
    )
    assert raw == b"FAKE_M4A_AUDIO_BYTES"
    assert mime == "audio/m4a"
    assert fname == "fire_voice.m4a"

    # Assignment serialization carries citizen description, transcript, photo, and voice to Responder
    img_asset = MediaAsset(
        id=uuid.uuid4(),
        report_id=uuid.uuid4(),
        file_type="image",
        file_name="flames.jpg",
        s3_key=f"evidence/{citizen.id}/flames.jpg",
        storage_backend="db",
        file_size_bytes=4096,
        mime_type="image/jpeg",
    )
    voice_ass = AIAssessment(
        pipeline_type="voice_transcription",
        model_name="VoiceTranscriberAdapter",
        raw_output={"transcript": "Fire on second floor near stairs", "detectedLanguage": "en"},
    )
    report = Report(
        id=img_asset.report_id,
        reporter_id=citizen.id,
        channel="form",
        category="fire_smoke",
        urgency="high",
        raw_text="Heavy flames and black smoke outside block B",
        location="SRID=4326;POINT(77.4126 23.2599)",
        media_assets=[img_asset, asset],
        ai_assessments=[voice_ass],
    )
    inc = Incident(
        id=uuid.uuid4(),
        public_code="INC-901",
        category="fire_smoke",
        urgency="critical",
        status="assigned",
        title="Fire at Block B",
        location="SRID=4326;POINT(77.4126 23.2599)",
        location_label="Block B Hostel",
        report_links=[IncidentReport(incident_id=uuid.uuid4(), report=report)],
    )
    asg = Assignment(
        id=uuid.uuid4(),
        incident_id=inc.id,
        responder_id=uuid.uuid4(),
        status="offered",
        eta_minutes=4,
        distance_km=1.2,
        incident=inc,
    )

    resp = build_assignment_response(asg)
    assert resp.incident is not None
    assert resp.incident["description"] == "Heavy flames and black smoke outside block B"
    assert resp.incident["voiceTranscript"] == "Fire on second floor near stairs"
    kinds = {m["kind"]: m["url"] for m in resp.incident["media"]}
    assert "image" in kinds and "/content?" in kinds["image"]
    assert "audio" in kinds and "/content?" in kinds["audio"]
    assert serialize_media_asset(asset).url is not None
