import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from app.core.config import settings
from app.core.exceptions import ForbiddenError
from app.core.security import get_password_hash
from app.main import _assert_no_demo_credentials_in_production
from app.models.entities import Assignment, MediaAsset, Report, User
from app.modules.media.schemas import PresignedUrlRequest
from app.modules.media.service import (
    confirm_media_asset,
    create_presigned_upload,
    get_media_asset_response,
)
from scripts import seed


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_b11_seed_skipped_in_production_and_startup_blocks_demo1234(monkeypatch):
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.delenv("SEED_DEMO_DATA", raising=False)

    # 1. seed_database must skip immediately in production
    with patch("app.core.database.AsyncSessionLocal") as mock_session_maker:
        _drive_coro(seed.seed_database())
    mock_session_maker.assert_not_called()

    # 2. Startup check must deactivate any @campus.demo account still using 'demo1234' in production
    demo_admin = User(
        id=uuid.uuid4(),
        email="admin@campus.demo",
        hashed_password=get_password_hash("demo1234"),
        full_name="Campus Admin",
        role="admin",
        is_active=True,
    )
    res = MagicMock()
    res.scalars.return_value.all.return_value = [demo_admin]
    session_cm = MagicMock()
    session_ctx = MagicMock()
    session_ctx.execute = AsyncMock(return_value=res)
    session_ctx.commit = AsyncMock()
    session_cm.__aenter__ = AsyncMock(return_value=session_ctx)
    session_cm.__aexit__ = AsyncMock(return_value=None)

    with patch("app.core.database.AsyncSessionLocal", return_value=session_cm):
        _drive_coro(_assert_no_demo_credentials_in_production())
    assert demo_admin.is_active is False
    session_ctx.commit.assert_awaited_once()


def test_b12_media_endpoints_enforce_ownership_and_role_authorization(monkeypatch):
    monkeypatch.setattr(settings, "S3_ENDPOINT_URL", "http://localhost:9000")
    monkeypatch.setattr(settings, "S3_PUBLIC_ENDPOINT_URL", "http://localhost:9000")
    user_a = User(id=uuid.uuid4(), email="a@cit.in", hashed_password="x", full_name="A", role="citizen")
    user_b = User(id=uuid.uuid4(), email="b@cit.in", hashed_password="x", full_name="B", role="citizen")
    operator = User(id=uuid.uuid4(), email="op@resqai.in", hashed_password="x", full_name="Op", role="operator")
    responder = User(id=uuid.uuid4(), email="resp@resqai.in", hashed_password="x", full_name="Resp", role="responder")

    db_up = MagicMock()
    db_up.add = MagicMock()
    db_up.commit = AsyncMock()
    presigned = _drive_coro(
        create_presigned_upload(
            db_up,
            PresignedUrlRequest(fileName="smoke.jpg", mimeType="image/jpeg", fileSizeBytes=1024),
            current_user=user_a,
        )
    )
    added_asset = db_up.add.call_args.args[0]
    assert isinstance(added_asset, MediaAsset)
    assert str(user_a.id) in added_asset.s3_key
    added_asset.report_id = uuid.uuid4()
    added_asset.report = Report(id=added_asset.report_id, reporter_id=user_a.id, channel="form", category="fire_smoke", urgency="high", location="SRID=4326;POINT(77.4 23.2)")

    # User B cannot read User A's media URL or confirm User A's asset
    asset_res = MagicMock(scalar_one_or_none=lambda: added_asset)
    db_b = MagicMock()
    db_b.execute = AsyncMock(return_value=asset_res)
    with pytest.raises(ForbiddenError):
        _drive_coro(get_media_asset_response(db_b, presigned.mediaAssetId, current_user=user_b))
    with pytest.raises(ForbiddenError):
        _drive_coro(confirm_media_asset(db_b, presigned.mediaAssetId, current_user=user_b))

    # User A and Operator CAN access
    dto_a = _drive_coro(get_media_asset_response(db_b, presigned.mediaAssetId, current_user=user_a))
    assert dto_a.id == str(added_asset.id)
    dto_op = _drive_coro(get_media_asset_response(db_b, presigned.mediaAssetId, current_user=operator))
    assert dto_op.id == str(added_asset.id)

    # Assigned responder CAN access; unassigned responder is blocked
    db_resp_ok = MagicMock()
    db_resp_ok.execute = AsyncMock(return_value=asset_res)
    db_resp_ok.scalar = AsyncMock(return_value=uuid.uuid4())
    dto_r = _drive_coro(get_media_asset_response(db_resp_ok, presigned.mediaAssetId, current_user=responder))
    assert dto_r.id == str(added_asset.id)

    db_resp_denied = MagicMock()
    db_resp_denied.execute = AsyncMock(return_value=asset_res)
    db_resp_denied.scalar = AsyncMock(return_value=None)
    with pytest.raises(ForbiddenError):
        _drive_coro(get_media_asset_response(db_resp_denied, presigned.mediaAssetId, current_user=responder))
