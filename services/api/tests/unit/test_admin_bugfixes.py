from datetime import datetime, timezone
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

from app.models.audit import _utc_now_naive
from app.modules.admin.schemas import AuditLogOut
from app.modules.admin.service import get_active_operating_area, get_drill_mode_state
from app.modules.analytics.service import _calc_avg_and_p95, get_analytics_summary


def _drive_coro(coro):
    """Step an async coroutine with pre-resolved AsyncMocks without requiring OS socketpair handles."""
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_calc_avg_and_p95_real_samples_and_empty_fallback():
    assert _calc_avg_and_p95([], 0.0, 0.0) == (0.0, 0.0)

    samples = [10.0, 20.0, 30.0, 40.0, 100.0]
    avg_val, p95_val = _calc_avg_and_p95(samples, 0.0, 0.0)
    assert avg_val == 40.0
    assert p95_val == 100.0


def test_drill_mode_falls_back_to_latest_audit_log_when_redis_unavailable():
    mock_redis = MagicMock()
    mock_redis.get = AsyncMock(side_effect=ConnectionError("Redis offline"))

    fake_audit = MagicMock()
    fake_audit.details = {"drill_mode": False}
    fake_result = MagicMock()
    fake_result.scalar_one_or_none.return_value = fake_audit

    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=fake_result)

    with patch("app.modules.admin.service.get_redis_client", return_value=mock_redis):
        state = _drive_coro(get_drill_mode_state(fake_session))

    assert state is False


def test_empty_operating_area_initializes_bhopal_metro_grid():
    empty_result = MagicMock()
    empty_result.scalar_one_or_none.return_value = None

    fake_session = MagicMock()
    fake_session.execute = AsyncMock(return_value=empty_result)
    fake_session.add = MagicMock()

    async def fake_refresh(obj):
        obj.id = uuid.uuid4()
        obj.created_at = datetime.utcnow()

    fake_session.commit = AsyncMock()
    fake_session.refresh = AsyncMock(side_effect=fake_refresh)

    area = _drive_coro(get_active_operating_area(fake_session))

    assert area.name == "Bhopal Metropolitan Safety Grid"
    assert area.srid == 4326
    assert len(area.polygon) == 5
    # Verify coordinates are inside Bhopal (not Delhi 28.54)
    for lng, lat in area.polygon:
        assert 23.0 <= lat <= 24.0
        assert 77.0 <= lng <= 78.0


def test_analytics_summary_counts_assigned_and_en_route_statuses():
    executed_sql = []

    async def fake_execute(stmt):
        compiled = str(stmt.compile(compile_kwargs={"literal_binds": True}))
        executed_sql.append(compiled)
        res = MagicMock()
        res.scalar.return_value = 3
        res.scalars.return_value.all.return_value = []
        return res

    fake_session = MagicMock()
    fake_session.execute = AsyncMock(side_effect=fake_execute)

    with patch("app.modules.analytics.service.get_drill_mode_state", AsyncMock(return_value=False)):
        summary = _drive_coro(get_analytics_summary(fake_session))

    assert summary.synthetic_drill_mode is False
    active_query = executed_sql[1]
    assert "'assigned'" in active_query
    assert "'en_route'" in active_query
    assert "'dispatched'" not in active_query


def test_audit_log_out_emits_explicit_utc_timezone_for_real_local_clock():
    naive_now = _utc_now_naive()
    assert naive_now.tzinfo is None

    out = AuditLogOut(
        id=uuid.uuid4(),
        at=naive_now,
        created_at=naive_now,
        actor="admin@resqai.org",
        actor_email="admin@resqai.org",
        action="APPROVE_RESPONDER",
        target="ResponderProfile:123",
        target_entity="ResponderProfile",
        target_id="123",
    )

    assert out.at.tzinfo == timezone.utc
    assert out.created_at.tzinfo == timezone.utc
    dumped = out.model_dump_json(by_alias=True)
    assert "Z" in dumped or "+00:00" in dumped


def test_operating_area_update_targets_public_and_operator_channels():
    from app.models.outbox import OutboxEvent
    from app.modules.realtime.publisher import PUBLIC_EVENT_TYPES, get_target_channels_for_event

    assert "operating_area.updated" in PUBLIC_EVENT_TYPES
    ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="OperatingArea",
        aggregate_id=uuid.uuid4(),
        event_type="operating_area.updated",
        payload={"name": "Custom Bhopal Zone", "polygon": [[77.3, 23.16], [77.5, 23.16], [77.5, 23.35]], "broadcast_public": True},
    )
    internal_channels, redis_channels = get_target_channels_for_event(ev)
    assert "operator:all" in internal_channels
    assert "public:all" in internal_channels
    assert "sentinelgrid:ws:public" in redis_channels
