import uuid
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from geoalchemy2.shape import from_shape
from shapely.geometry import Point
from sqlalchemy.exc import IntegrityError

from app.ai.celery_tasks import async_relay_outbox_events
from app.ai.pipeline import _upsert_assessment
from app.core.exceptions import AppException
from app.models.entities import (
    AIAssessment,
    Assignment,
    Incident,
    IncidentReport,
    OutboxEvent,
    Report,
    ResponderProfile,
    User,
)
from app.modules.citizen.schemas import GeoPointInput, SOSRequest
from app.modules.citizen.service import create_sos_beacon
from app.modules.operator.service import (
    advance_incident_state,
    cluster_report_to_incident,
    merge_reports_action,
)
from app.modules.responder.service import ingest_responder_location_ping


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def _make_user(role: str = "operator", email: str = "op@resqai.in") -> User:
    return User(
        id=uuid.uuid4(),
        email=email,
        hashed_password="x",
        full_name=f"User {role}",
        role=role,
        is_active=True,
    )


def _make_incident(
    *,
    category: str = "fire_smoke",
    urgency: str = "high",
    status: str = "assigned",
    lat: float = 23.2599,
    lng: float = 77.4126,
    created_at: datetime | None = None,
) -> Incident:
    inc = Incident(
        id=uuid.uuid4(),
        public_code=f"INC-{uuid.uuid4().hex[:6].upper()}",
        category=category,
        urgency=urgency,
        status=status,
        title=f"Incident {category}",
        location=from_shape(Point(lng, lat), srid=4326),
        location_label="MP Nagar",
        created_at=created_at or datetime.utcnow(),
        updated_at=datetime.utcnow(),
    )
    inc.assignments = []
    inc.report_links = []
    return inc


def test_b07_cancelling_incident_reconciles_active_assignments_and_frees_unit():
    operator = _make_user("operator")
    inc = _make_incident(status="assigned")
    prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        unit_code="F-7",
        display_name="Fire 7",
        responder_type="fire_warden",
        capabilities=["fire_smoke"],
        is_on_duty=True,
        availability_status="busy",
        share_location=True,
        is_approved=True,
    )
    asg = Assignment(
        id=uuid.uuid4(),
        incident_id=inc.id,
        responder_id=prof.id,
        status="en_route",
        offered_at=datetime.utcnow(),
    )
    prof.assignments = [asg]
    asg.responder = prof
    asg.incident = inc
    inc.assignments = [asg]

    inc_res = MagicMock()
    inc_res.scalar_one_or_none.return_value = inc
    refetch_res = MagicMock()
    refetch_res.scalar_one.return_value = inc

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[inc_res, refetch_res])
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    emitted = []

    async def fake_outbox(**kwargs):
        ev = MagicMock(event_type=kwargs["event_type"], payload=kwargs["payload"])
        emitted.append(kwargs)
        return ev

    with (
        patch("app.modules.operator.service.create_outbox_event", AsyncMock(side_effect=fake_outbox)),
        patch("app.modules.operator.service.broadcast_outbox_event", AsyncMock()),
    ):
        result = _drive_coro(advance_incident_state(db, operator, str(inc.id), "cancelled", reason="False alarm"))

    assert result.status == "cancelled"
    assert asg.status == "cancelled"
    assert prof.availability_status == "available"
    event_types = [e["event_type"] for e in emitted]
    assert "assignment.updated" in event_types
    assert "incident.updated" in event_types


def test_b07_merge_closes_emptied_source_as_duplicate_and_escalates_urgency():
    operator = _make_user("operator")
    target = _make_incident(category="fire_smoke", urgency="medium", status="confirmed")
    source = _make_incident(category="fire_smoke", urgency="critical", status="assigned")
    rep = Report(
        id=uuid.uuid4(),
        reporter_id=uuid.uuid4(),
        category="fire_smoke",
        urgency="critical",
        raw_text="Smoke spreading fast",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="MP Nagar",
    )
    link = IncidentReport(incident_id=source.id, report_id=rep.id)
    link.report = rep

    prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        unit_code="F-9",
        display_name="Fire 9",
        responder_type="fire_warden",
        capabilities=[],
        is_on_duty=True,
        availability_status="busy",
        share_location=True,
        is_approved=True,
    )
    source_asg = Assignment(
        id=uuid.uuid4(),
        incident_id=source.id,
        responder_id=prof.id,
        status="offered",
        offered_at=datetime.utcnow(),
    )
    prof.assignments = [source_asg]
    source_asg.responder = prof
    source.assignments = [source_asg]
    source.report_links = []

    target_res = MagicMock()
    target_res.scalar_one_or_none.return_value = target
    links_res = MagicMock()
    links_res.scalars.return_value.all.return_value = [link]
    src_inc_res = MagicMock()
    src_inc_res.scalars.return_value.all.return_value = [source]

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[target_res, links_res, src_inc_res])
    db.get = AsyncMock(return_value=rep)
    db.add = MagicMock()
    db.delete = AsyncMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()
    db.refresh = AsyncMock()

    with (
        patch("app.modules.operator.service.create_outbox_event", AsyncMock(return_value=MagicMock(event_type="incident.merged"))),
        patch("app.modules.operator.service.broadcast_outbox_event", AsyncMock()),
    ):
        updated = _drive_coro(
            merge_reports_action(db, operator, str(target.id), [str(rep.id)], reason="Same fire")
        )

    assert updated.urgency == "critical"
    assert source.status == "duplicate"
    assert source_asg.status == "cancelled"
    assert prof.availability_status == "available"


def test_b07_merge_rejects_terminal_target_with_409():
    operator = _make_user("operator")
    resolved_target = _make_incident(status="resolved")
    target_res = MagicMock()
    target_res.scalar_one_or_none.return_value = resolved_target
    db = MagicMock()
    db.execute = AsyncMock(return_value=target_res)

    with pytest.raises(AppException) as exc:
        _drive_coro(merge_reports_action(db, operator, str(resolved_target.id), [str(uuid.uuid4())], reason="Late merge"))
    assert exc.value.status_code == 409


def test_b08_cluster_report_picks_same_category_nearest_and_never_commits_early():
    far_same = _make_incident(category="medical", urgency="medium", status="confirmed", lat=23.2610, lng=77.4126)
    close_diff = _make_incident(category="flood", urgency="high", status="confirmed", lat=23.25995, lng=77.4126)
    close_same = _make_incident(category="medical", urgency="low", status="reported", lat=23.2601, lng=77.4126)

    rep = Report(
        id=uuid.uuid4(),
        reporter_id=uuid.uuid4(),
        channel="form",
        category="medical",
        urgency="high",
        raw_text="Student fainted near gate",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="Gate 1",
        created_at=datetime.utcnow(),
    )

    cand_res = MagicMock()
    cand_res.scalars.return_value.all.return_value = [far_same, close_diff, close_same]
    db = MagicMock()
    db.execute = AsyncMock(return_value=cand_res)
    db.scalar = AsyncMock(return_value=None)
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    chosen = _drive_coro(cluster_report_to_incident(db, rep, radius_meters=250.0, location_source="gps"))

    assert chosen is close_same
    assert chosen.urgency == "high"
    db.commit.assert_not_awaited()


def test_b08_cluster_report_never_merges_critical_sos_into_non_critical():
    non_crit = _make_incident(category="fire_smoke", urgency="medium", status="reported", lat=23.25992, lng=77.4126)
    sos_rep = Report(
        id=uuid.uuid4(),
        reporter_id=uuid.uuid4(),
        channel="sos",
        category="fire_smoke",
        urgency="critical",
        raw_text="SOS fire trapped",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="Block C",
        created_at=datetime.utcnow(),
    )

    cand_res = MagicMock()
    cand_res.scalars.return_value.all.return_value = [non_crit]
    db = MagicMock()
    db.execute = AsyncMock(return_value=cand_res)
    db.scalar = AsyncMock(return_value=None)
    db.add = MagicMock()
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    chosen = _drive_coro(cluster_report_to_incident(db, sos_rep, radius_meters=150.0, location_source="gps"))

    assert chosen is not non_crit
    assert chosen.urgency == "critical"
    db.commit.assert_not_awaited()


def test_b09_concurrent_idempotent_sos_integrity_error_returns_existing_report():
    citizen = _make_user("citizen", email="cit@resqai.in")
    existing = Report(
        id=uuid.uuid4(),
        reporter_id=citizen.id,
        channel="sos",
        category="other",
        urgency="critical",
        raw_text="EMERGENCY SOS TRIGGERED",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="Live GPS",
        idempotency_key="sos-race-key-1",
        processing_state="pending",
        delivery_state="persisted",
        created_at=datetime.utcnow(),
    )
    existing.media_assets = []
    inc = _make_incident(category="other", urgency="critical", status="reported")
    link = IncidentReport(incident_id=inc.id, report_id=existing.id)
    link.incident = inc
    existing.incident_links = [link]

    first_check = MagicMock(scalar_one_or_none=lambda: None)
    dup_lookup = MagicMock(scalar_one_or_none=lambda: existing)
    call_idx = {"i": 0}

    async def seq_exec(_stmt):
        i = call_idx["i"]
        call_idx["i"] += 1
        return first_check if i == 0 else dup_lookup

    def capture_add(obj):
        if isinstance(obj, (Report, Incident)):
            obj.id = obj.id or uuid.uuid4()
            obj.created_at = getattr(obj, "created_at", None) or datetime.utcnow()

    db = MagicMock()
    db.execute = AsyncMock(side_effect=seq_exec)
    db.scalar = AsyncMock(return_value=None)
    db.add = MagicMock(side_effect=capture_add)
    db.flush = AsyncMock()
    db.commit = AsyncMock(side_effect=IntegrityError("insert", {}, Exception("duplicate key")))
    db.rollback = AsyncMock()

    payload = SOSRequest(
        location=GeoPointInput(lat=23.2599, lng=77.4126, source="gps", accuracyMeters=5.0),
        idempotencyKey="sos-race-key-1",
    )

    with (
        patch("app.modules.citizen.service.create_outbox_event", AsyncMock(return_value=MagicMock(event_type="OUTBOX_SOS_CREATED"))),
        patch("app.modules.citizen.service.broadcast_outbox_event", AsyncMock()) as mock_bcast,
    ):
        dto, created = _drive_coro(create_sos_beacon(db, citizen, payload))

    assert created is False
    assert dto.id == str(existing.id)
    db.rollback.assert_awaited_once()
    mock_bcast.assert_not_awaited()


def test_b10_ephemeral_location_ping_skips_db_outbox_and_ai_upsert_is_idempotent():
    prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        unit_code="F-11",
        display_name="Fire 11",
        responder_type="fire_warden",
        capabilities=[],
        is_on_duty=True,
        availability_status="busy",
        share_location=True,
        is_approved=True,
    )
    prof.user = _make_user("responder", "f11@resqai.in")

    prof_res = MagicMock()
    prof_res.scalar_one_or_none.return_value = prof
    asg_res = MagicMock()
    asg_res.scalars.return_value.first.return_value = None

    db = MagicMock()
    db.execute = AsyncMock(side_effect=[prof_res, asg_res])
    db.add = MagicMock()
    db.commit = AsyncMock()

    with (
        patch("app.modules.responder.service.create_outbox_event", AsyncMock()) as mock_outbox,
        patch("app.modules.responder.service.broadcast_outbox_event", AsyncMock()) as mock_bcast,
    ):
        _drive_coro(ingest_responder_location_ping(db, prof.user, 23.26, 77.41))

    mock_outbox.assert_not_awaited()
    mock_bcast.assert_awaited_once()
    assert mock_bcast.call_args.args[0].event_type == "responder.location"

    # Idempotent AI upsert updates existing assessment row in place instead of creating duplicates
    rep = Report(id=uuid.uuid4(), reporter_id=uuid.uuid4(), category="fire_smoke", urgency="high", raw_text="smoke")
    existing_assessment = AIAssessment(
        id=uuid.uuid4(),
        report_id=rep.id,
        pipeline_type="text",
        model_name="muril",
        model_version="v1",
        confidence_score=0.4,
        raw_output={"suggestedCategory": "other"},
    )
    rep.ai_assessments = [existing_assessment]
    ai_db = MagicMock()
    ai_db.add = MagicMock()

    returned = _upsert_assessment(
        ai_db,
        rep,
        "text",
        model_name="muril",
        model_version="v2",
        confidence_score=0.92,
        explanation="Matched smoke",
        raw_output={"suggestedCategory": "fire_smoke"},
        is_flagged_uncertain=False,
    )
    assert returned is existing_assessment
    assert existing_assessment.confidence_score == 0.92
    assert existing_assessment.model_version == "v2"
    ai_db.add.assert_not_called()


def test_b10_outbox_relay_marks_failed_retry_on_ai_crash_not_published():
    ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="Report",
        aggregate_id=uuid.uuid4(),
        event_type="report.created",
        payload={"report_id": str(uuid.uuid4())},
        status="pending",
        retry_count=0,
    )

    fetch_res = MagicMock()
    fetch_res.scalar_one_or_none.return_value = ev

    claim_session = MagicMock()
    claim_session.commit = AsyncMock()

    finalize_session = MagicMock()
    finalize_session.execute = AsyncMock(return_value=fetch_res)
    finalize_session.commit = AsyncMock()

    claim_session_2 = MagicMock()
    claim_session_2.commit = AsyncMock()

    sessions = [claim_session, finalize_session, claim_session_2]

    class _Ctx:
        async def __aenter__(self):
            return sessions.pop(0)

        async def __aexit__(self, *args):
            return False

    fake_pipeline = AsyncMock(side_effect=RuntimeError("ML timeout"))
    with (
        patch("app.ai.celery_tasks.AsyncSessionLocal", side_effect=lambda: _Ctx()),
        patch("app.ai.celery_tasks.claim_pending_outbox_events", AsyncMock(side_effect=[[ev], []])),
        patch("app.ai.celery_tasks.async_process_report_ai", fake_pipeline),
    ):
        _drive_coro(async_relay_outbox_events(batch_size=10))

    assert ev.retry_count == 1
    assert ev.status == "pending"
    assert ev.processed_at is not None
