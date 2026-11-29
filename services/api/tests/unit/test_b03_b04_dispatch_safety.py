from datetime import datetime, timedelta
import uuid
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from geoalchemy2.shape import from_shape
from shapely.geometry import Point

from app.core.exceptions import AppException
from app.models.entities import (
    Assignment,
    Incident,
    ResponderProfile,
    User,
)
from app.modules.operator.service import (
    dispatch_responder_offer,
    get_dispatch_recommendations,
)
from app.modules.responder.service import (
    auto_expire_assignment_offers,
    update_assignment_status_action,
)


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def _make_responder(
    unit_code: str,
    lat: float | None,
    lng: float | None,
    capabilities=None,
    availability: str = "available",
    on_duty: bool = True,
):
    uid = uuid.uuid4()
    prof = ResponderProfile(
        id=uuid.uuid4(),
        user_id=uid,
        unit_code=unit_code,
        display_name=f"Unit {unit_code}",
        responder_type="fire_warden",
        capabilities=capabilities or [],
        is_on_duty=on_duty,
        availability_status=availability,
        share_location=True,
        is_approved=True,
        last_known_location=from_shape(Point(lng, lat), srid=4326) if lat is not None and lng is not None else None,
    )
    prof.user = User(id=uid, email=f"{unit_code.lower()}@resqai.in", hashed_password="x", full_name=unit_code, role="responder")
    prof.assignments = []
    return prof


def test_b03_auto_expire_after_91s_reopens_incident_frees_unit_and_alerts_operator():
    prof = _make_responder("F-2", 23.2599, 77.4126, availability="busy")
    inc = Incident(
        id=uuid.uuid4(),
        public_code="INC-91S",
        category="fire_smoke",
        urgency="critical",
        status="assigned",
        title="MP Nagar Fire",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="MP Nagar",
    )
    inc.assignments = []
    inc.report_links = []

    overdue = Assignment(
        id=uuid.uuid4(),
        incident_id=inc.id,
        responder_id=prof.id,
        status="offered",
        offered_at=datetime.utcnow() - timedelta(seconds=181),
        offer_deadline=datetime.utcnow() - timedelta(seconds=91),
    )
    overdue.responder = prof
    overdue.incident = inc

    res = MagicMock()
    res.scalars.return_value.all.return_value = [overdue]
    db = MagicMock()
    db.execute = AsyncMock(return_value=res)
    db.add = MagicMock()
    db.commit = AsyncMock()

    emitted = []

    async def cap_outbox(**kwargs):
        emitted.append(kwargs)
        return MagicMock(event_type=kwargs["event_type"])

    with (
        patch("app.modules.responder.service.create_outbox_event", AsyncMock(side_effect=cap_outbox)),
        patch("app.modules.responder.service.broadcast_outbox_event", AsyncMock()) as mock_bcast,
    ):
        expired_count = _drive_coro(auto_expire_assignment_offers(db))

    assert expired_count == 1
    assert overdue.status == "expired"
    assert inc.status == "confirmed"
    assert prof.availability_status == "available"
    assert mock_bcast.await_count == 2
    exp_ev = next(e for e in emitted if e["event_type"] == "assignment.expired")
    assert exp_ev["payload"]["unanswered_dispatch"] is True
    assert exp_ev["payload"]["alert_level"] == "high"


def test_b04_null_location_unit_ranked_last_and_near_unit_beats_distant_matched():
    inc = Incident(
        id=uuid.uuid4(),
        public_code="INC-RANK",
        category="fire_smoke",
        urgency="critical",
        status="confirmed",
        title="Fire Near Center",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="New Market",
    )
    null_gps = _make_responder("NOGPS", None, None, capabilities=["firefighting", "rescue"])
    far_matched = _make_responder("FAR", 23.4400, 77.4126, capabilities=["firefighting", "rescue"])  # ~20km north
    near_unmatched = _make_responder("NEAR", 23.2625, 77.4126, capabilities=[])  # ~300m away
    busy_closest = _make_responder("BUSY", 23.2600, 77.4126, capabilities=["firefighting"], availability="busy")

    inc_res = MagicMock(scalar_one_or_none=lambda: inc)
    resp_res = MagicMock()
    resp_res.scalars.return_value.all.return_value = [null_gps, far_matched, busy_closest, near_unmatched]
    db = MagicMock()
    db.execute = AsyncMock(side_effect=[inc_res, resp_res])

    with patch("app.modules.operator.service.calculate_route_async", AsyncMock(side_effect=[
        (20.0, 48, "osrm"),
        (0.29, 1, "osrm"),
        (0.05, 1, "estimated_straight_line"),
    ])):
        recs = _drive_coro(get_dispatch_recommendations(db, str(inc.id)))

    codes = [r.unitCode for r in recs]
    assert codes == ["NEAR", "FAR", "NOGPS", "BUSY"]
    nogps_rec = next(r for r in recs if r.unitCode == "NOGPS")
    assert nogps_rec.locationUnknown is True
    assert nogps_rec.distanceKm is None
    assert nogps_rec.etaMinutes is None
    assert nogps_rec.score < 0


def test_b04_dispatch_guards_409_and_double_booking_availability_preserved():
    op = User(id=uuid.uuid4(), email="op@resqai.in", hashed_password="x", full_name="Op", role="operator")
    avail_resp = _make_responder("F-2", 23.2599, 77.4126, availability="available")

    # 1. Incident already has an active assignment -> 409 INCIDENT_ALREADY_ASSIGNED
    inc_assigned = Incident(
        id=uuid.uuid4(),
        public_code="INC-DUP",
        category="fire_smoke",
        urgency="critical",
        status="confirmed",
        title="Active",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
    )
    inc_assigned.assignments = [Assignment(id=uuid.uuid4(), incident_id=inc_assigned.id, responder_id=uuid.uuid4(), status="offered")]
    inc_assigned.report_links = []

    db1 = MagicMock()
    db1.execute = AsyncMock(side_effect=[
        MagicMock(scalar_one_or_none=lambda: inc_assigned),
        MagicMock(scalar_one_or_none=lambda: avail_resp),
    ])
    with pytest.raises(AppException) as exc1:
        _drive_coro(dispatch_responder_offer(db1, op, str(inc_assigned.id), str(avail_resp.id)))
    assert exc1.value.status_code == 409
    assert exc1.value.code == "INCIDENT_ALREADY_ASSIGNED"

    # 2. Responder is busy -> 409 RESPONDER_NOT_AVAILABLE
    inc_clean = Incident(
        id=uuid.uuid4(),
        public_code="INC-FREE",
        category="fire_smoke",
        urgency="high",
        status="confirmed",
        title="Free Inc",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
    )
    inc_clean.assignments = []
    inc_clean.report_links = []
    busy_resp = _make_responder("A-12", 23.2599, 77.4126, availability="busy")

    db2 = MagicMock()
    db2.execute = AsyncMock(side_effect=[
        MagicMock(scalar_one_or_none=lambda: inc_clean),
        MagicMock(scalar_one_or_none=lambda: busy_resp),
    ])
    with pytest.raises(AppException) as exc2:
        _drive_coro(dispatch_responder_offer(db2, op, str(inc_clean.id), str(busy_resp.id)))
    assert exc2.value.status_code == 409
    assert exc2.value.code == "RESPONDER_NOT_AVAILABLE"

    # 3. Completing one mission while another active en_route assignment exists keeps unit busy
    inc2 = Incident(
        id=uuid.uuid4(),
        public_code="INC-SECOND",
        category="medical",
        urgency="high",
        status="on_scene",
        title="Second Inc",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
    )
    inc2.assignments = []
    inc2.report_links = []

    other_active = Assignment(id=uuid.uuid4(), incident_id=uuid.uuid4(), responder_id=busy_resp.id, status="en_route")
    completing = Assignment(id=uuid.uuid4(), incident_id=inc2.id, responder_id=busy_resp.id, status="arrived")
    busy_resp.assignments = [other_active, completing]
    completing.responder = busy_resp
    completing.incident = inc2

    db3 = MagicMock()
    db3.execute = AsyncMock(side_effect=[
        MagicMock(scalar_one_or_none=lambda: completing),
        MagicMock(scalar_one_or_none=lambda: busy_resp),
    ])
    db3.add = MagicMock()
    db3.commit = AsyncMock()

    with (
        patch("app.modules.responder.service.create_outbox_event", AsyncMock(return_value=MagicMock())),
        patch("app.modules.responder.service.broadcast_outbox_event", AsyncMock()),
    ):
        _drive_coro(update_assignment_status_action(db3, busy_resp.user, str(completing.id), "completed"))

    assert completing.status == "completed"
    assert busy_resp.availability_status == "busy"
