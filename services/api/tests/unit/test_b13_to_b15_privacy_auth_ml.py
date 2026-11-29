import sys
import uuid
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException
from geoalchemy2.shape import from_shape
from shapely.geometry import Point
from starlette.requests import Request

from app.api.v1.endpoints.health import check_health
from app.core.config import settings
from app.core.exceptions import RateLimitExceededError
from app.core.token_store import store_refresh_token, verify_and_revoke_refresh_token
from app.main import _assert_secure_production_config
from app.models.entities import AuditLog, Incident
from app.modules.auth.router import login as auth_login_endpoint
from app.modules.auth.schemas import LoginPayload
from app.modules.citizen.alerts_router import fetch_nearby_alerts
from app.modules.citizen.service import get_nearby_alerts

_REPO_ROOT = Path(__file__).resolve().parents[4]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_b13_nearby_alerts_prevents_trilateration_and_hides_personal_safety_pin():
    priv_inc = Incident(
        id=uuid.uuid4(),
        public_code="SOS-PRIV",
        category="personal_safety",
        urgency="critical",
        status="assigned",
        title="Distress Call",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="Room 312",
        hide_precise_location=True,
    )
    pub_inc = Incident(
        id=uuid.uuid4(),
        public_code="FIR-PUB",
        category="fire_smoke",
        urgency="high",
        status="confirmed",
        title="Lab Fire",
        # Distinct exact sub-grid coordinates
        location=from_shape(Point(77.41937, 23.26437), srid=4326),
        location_label="Science Block",
        hide_precise_location=False,
    )

    res = MagicMock()
    res.scalars.return_value.all.return_value = [priv_inc, pub_inc]
    db = MagicMock()
    db.execute = AsyncMock(return_value=res)

    alerts = _drive_coro(get_nearby_alerts(db, lat=23.2599, lng=77.4126, radius_km=5.0))
    assert len(alerts) == 2

    # Personal safety incident never exposes map pin or exact distance
    assert alerts[0].location is None
    assert alerts[0].distanceLabel == "Active area alert"
    assert "Room 312" not in alerts[0].title

    # Public incident distanceLabel must be quantized (no meter-level trilateration)
    assert alerts[1].distanceLabel.startswith("~") or alerts[1].distanceLabel == "Within 500m"
    assert "km away" in alerts[1].distanceLabel or alerts[1].distanceLabel == "Within 500m"

    # Rate-limiting blocks excessive alert queries
    with patch("app.modules.citizen.alerts_router.check_rate_limit", AsyncMock(return_value=(True, 61))):
        with pytest.raises(RateLimitExceededError):
            _drive_coro(fetch_nearby_alerts(lat=23.2599, lng=77.4126, radius_km=5.0, db=db, current_user=MagicMock(id=uuid.uuid4())))


def test_b14_xff_uses_rightmost_hop_db_refresh_fallback_and_prod_secret_guard(monkeypatch):
    # 1. X-Forwarded-For left-spoofing does not change resolved client_ip
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/auth/login",
        "headers": [(b"x-forwarded-for", b"1.2.3.4, 203.0.113.9")],
        "client": ("10.0.0.1", 12345),
    }
    req = Request(scope)
    captured = {}

    async def fake_login_user(_db, _payload, client_ip: str):
        captured["ip"] = client_ip
        return MagicMock()

    with patch("app.modules.auth.router.login_user", side_effect=fake_login_user):
        _drive_coro(auth_login_endpoint(LoginPayload(email="a@b.com", password="password123"), req, MagicMock()))
    assert captured["ip"] == "203.0.113.9"

    # 2. DB-backed refresh token rotation survives when Redis is disabled
    uid = uuid.uuid4()
    jti = "refresh-jti-db-1"
    stored_logs = []

    def capture_add(obj):
        if isinstance(obj, AuditLog):
            stored_logs.append(obj)

    db = MagicMock()
    db.add = MagicMock(side_effect=capture_add)
    db.commit = AsyncMock()
    db.execute = AsyncMock(side_effect=lambda *_a, **_kw: MagicMock(scalars=lambda: MagicMock(all=lambda: list(stored_logs))))

    with patch("app.core.token_store.get_redis_client", side_effect=RuntimeError("REDIS_URL is not configured")):
        _drive_coro(store_refresh_token(str(uid), jti, db=db))
        assert len(stored_logs) == 1
        assert stored_logs[0].action == "AUTH_REFRESH_ISSUED"
        assert _drive_coro(verify_and_revoke_refresh_token(str(uid), jti, db=db)) is True
        # Replay attempt fails because DB row transitioned to AUTH_REFRESH_USED
        assert _drive_coro(verify_and_revoke_refresh_token(str(uid), jti, db=db)) is False

    # 3. Production startup warns/blocks default JWT_SECRET cleanly
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "JWT_SECRET", "dev_jwt_secret_sentinelgrid_supersecure_32chars_min")
    monkeypatch.setenv("STRICT_PROD_CONFIG", "true")
    with pytest.raises(RuntimeError, match="JWT_SECRET"):
        _assert_secure_production_config()

    # 4. Health returns 503 without leaking raw exception message
    monkeypatch.setattr(settings, "REDIS_URL", "")
    db_fail = MagicMock()
    db_fail.execute = AsyncMock(side_effect=RuntimeError("postgresql://secret_user:secret_pass@db:5432/resqai"))
    resp = _drive_coro(check_health(db=db_fail))
    assert resp.status_code == 503
    body_text = resp.body.decode("utf-8")
    assert "secret_pass" not in body_text
    assert '"database":"disconnected"' in body_text


def test_b15_ml_server_auth_and_ssrf_guards(monkeypatch):
    from ml import server as ml_server

    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(settings, "ML_INFERENCE_API_KEY", "")
    monkeypatch.delenv("ML_INFERENCE_API_KEY", raising=False)
    with pytest.raises(HTTPException) as exc:
        ml_server._verify_api_key(authorization=None, x_ml_api_key=None)
    assert exc.value.status_code == 503

    # SSRF targets (loopback & cloud metadata IP) must be rejected
    with pytest.raises(HTTPException) as meta_exc:
        ml_server._validate_safe_media_url("https://169.254.169.254/latest/meta-data/")
    assert meta_exc.value.status_code == 400
    with pytest.raises(HTTPException) as local_exc:
        ml_server._validate_safe_media_url("http://127.0.0.1:8080/secret")
    assert local_exc.value.status_code == 400
