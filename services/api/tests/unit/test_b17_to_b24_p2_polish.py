import uuid
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from geoalchemy2.shape import from_shape
from shapely.geometry import Point

from app.common.spatial import normalize_legacy_coords_to_bhopal
from app.core.config import settings
from app.core.exceptions import AppException
from app.models.entities import ResponderProfile, User
from app.modules.admin.schemas import PolygonUpdateRequest
from app.modules.admin.service import update_campus_operating_area
from app.modules.responder.service import ingest_responder_location_ping


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_b17_legacy_coord_normalization_disabled_in_production(monkeypatch):
    monkeypatch.setattr(settings, "NORMALIZE_LEGACY_SEED_COORDS", None)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    assert normalize_legacy_coords_to_bhopal(28.5452, 77.2731) == (28.5452, 77.2731)

    monkeypatch.setattr(settings, "ENVIRONMENT", "development")
    lat, lng = normalize_legacy_coords_to_bhopal(28.5452, 77.2731)
    assert 23.0 <= lat <= 23.5 and 77.2 <= lng <= 77.6


def test_b21_operating_area_rejects_zero_area_and_out_of_bounds_polygons():
    admin = User(id=uuid.uuid4(), email="admin@resqai.in", hashed_password="x", full_name="Admin", role="admin")
    db = MagicMock()

    # Degenerate collinear polygon (zero area) -> 400
    with pytest.raises(HTTPException) as exc:
        _drive_coro(
            update_campus_operating_area(
                session=db,
                req=PolygonUpdateRequest(
                    name="Collinear",
                    polygon=[[77.4, 23.2], [77.41, 23.2], [77.42, 23.2]],
                ),
                admin_user=admin,
            )
        )
    assert exc.value.status_code == 400

    # Out-of-bounds latitude (> 90) -> 400
    with pytest.raises(HTTPException) as exc2:
        _drive_coro(
            update_campus_operating_area(
                session=db,
                req=PolygonUpdateRequest(
                    name="Bad Lat",
                    polygon=[[77.4, 95.0], [77.5, 23.2], [77.4, 23.2]],
                ),
                admin_user=admin,
            )
        )
    assert exc2.value.status_code == 400


def test_b23_responder_ping_requires_duty_consent_and_flags_implausible_jump():
    uid = uuid.uuid4()
    user = User(id=uid, email="r@resqai.in", hashed_password="x", full_name="Resp", role="responder")
    off_duty_prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uid,
        unit_code="F-1",
        display_name="Fire 1",
        responder_type="fire_warden",
        capabilities=[],
        is_on_duty=False,
        availability_status="off_duty",
        share_location=True,
        is_approved=True,
    )
    res_off = MagicMock(scalar_one_or_none=lambda: off_duty_prof)
    db_off = MagicMock(execute=AsyncMock(return_value=res_off))
    with pytest.raises(AppException) as exc:
        _drive_coro(ingest_responder_location_ping(db_off, user, 23.2599, 77.4126))
    assert exc.value.code == "RESPONDER_OFF_DUTY"

    # Plausible on-duty but 150km jump in 10 seconds flags telemetryWarning="implausible_jump"
    jump_prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uid,
        unit_code="F-2",
        display_name="Fire 2",
        responder_type="fire_warden",
        capabilities=[],
        is_on_duty=True,
        availability_status="available",
        share_location=True,
        is_approved=True,
        last_known_location=from_shape(Point(77.4126, 23.2599), srid=4326),
        last_ping_at=datetime.utcnow() - timedelta(seconds=10),
    )
    res_p = MagicMock(scalar_one_or_none=lambda: jump_prof)
    res_asg = MagicMock()
    res_asg.scalars.return_value.first.return_value = None
    db_ok = MagicMock()
    db_ok.execute = AsyncMock(side_effect=[res_p, res_asg])
    db_ok.commit = AsyncMock()

    with patch("app.modules.responder.service.broadcast_outbox_event", AsyncMock()):
        out = _drive_coro(ingest_responder_location_ping(db_ok, user, 24.5, 77.4126))
    assert out["telemetryWarning"] == "implausible_jump"
