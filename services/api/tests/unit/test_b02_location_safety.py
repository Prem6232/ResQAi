import uuid
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

from geoalchemy2.shape import from_shape
from shapely.geometry import Point

from app.models.entities import Incident, IncidentReport, Report, User
from app.modules.citizen.schemas import GeoPointInput, ReportLocationUpdateRequest, SOSRequest
from app.modules.citizen.service import create_sos_beacon, update_citizen_report_location
from app.modules.operator.service import cluster_report_to_incident


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_b02_sos_without_gps_marks_location_unknown_and_never_uses_bhopal_center():
    citizen = User(
        id=uuid.uuid4(),
        email="cit_nogps@bhopal.in",
        hashed_password="x",
        full_name="No GPS Citizen",
        role="citizen",
        is_active=True,
    )
    added_objs = []
    added_report = {}

    def capture_add(obj):
        added_objs.append(obj)
        if isinstance(obj, Report):
            obj.id = obj.id or uuid.uuid4()
            obj.created_at = datetime.utcnow()
            added_report["rep"] = obj
        if isinstance(obj, Incident):
            obj.id = obj.id or uuid.uuid4()
            obj.created_at = datetime.utcnow()

    reload_res = MagicMock()
    call_idx = {"i": 0}

    async def seq_exec(_stmt):
        i = call_idx["i"]
        call_idx["i"] += 1
        if i == 0:
            return MagicMock(scalar_one_or_none=lambda: None)
        reload_res.scalar_one.return_value = added_report["rep"]
        return reload_res

    db = MagicMock()
    db.execute = AsyncMock(side_effect=seq_exec)
    db.scalar = AsyncMock(return_value=None)
    db.add = MagicMock(side_effect=capture_add)
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    outbox_calls = []

    async def fake_outbox(**kwargs):
        outbox_calls.append(kwargs)
        return MagicMock(event_type=kwargs["event_type"])

    payload = SOSRequest(
        location=GeoPointInput(source="unknown", location_unknown=True),
        idempotencyKey="sos-nogps-1",
    )

    with (
        patch("app.modules.citizen.service.create_outbox_event", AsyncMock(side_effect=fake_outbox)),
        patch("app.modules.citizen.service.broadcast_outbox_event", AsyncMock()) as mock_bcast,
    ):
        dto, created = _drive_coro(create_sos_beacon(db, citizen, payload))

    assert created is True
    assert dto.location["source"] == "unknown"
    assert dto.location["locationUnknown"] is True
    assert dto.location["lat"] == 0.0 and dto.location["lng"] == 0.0
    assert dto.locationLabel == "LOCATION UNKNOWN — Call Citizen"

    # Must not emit fake campus map broadcast when location is unknown
    assert len(outbox_calls) == 1
    assert outbox_calls[0]["event_type"] == "OUTBOX_SOS_CREATED"
    assert outbox_calls[0]["payload"]["location_unknown"] is True
    assert outbox_calls[0]["payload"]["source"] == "unknown"
    mock_bcast.assert_awaited_once()

    created_inc = next(o for o in added_objs if isinstance(o, Incident))
    assert "LOCATION UNKNOWN" in created_inc.title
    assert created_inc.location_label == "LOCATION UNKNOWN — Call Citizen"


def test_b02_cluster_report_never_merges_unknown_location_into_active_incident_and_late_fix_updates():
    report = Report(
        id=uuid.uuid4(),
        reporter_id=uuid.uuid4(),
        channel="sos",
        category="personal_safety",
        urgency="critical",
        raw_text="SOS no GPS",
        location=from_shape(Point(0.0, 0.0), srid=4326),
        location_label="LOCATION UNKNOWN — Call Citizen",
        status="submitted",
        processing_state="received",
        delivery_state="received_by_server",
    )
    active_bhopal = Incident(
        id=uuid.uuid4(),
        public_code="402",
        category="fire_smoke",
        urgency="critical",
        status="reported",
        title="Bhopal Fire",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
    )

    added_inc = {}

    def cap_add(obj):
        if isinstance(obj, Incident):
            obj.id = uuid.uuid4()
            added_inc["inc"] = obj

    db = MagicMock()
    db.scalar = AsyncMock(return_value=None)
    db.add = MagicMock(side_effect=cap_add)
    db.flush = AsyncMock()
    db.commit = AsyncMock()

    async def exec_side(_stmt):
        r = MagicMock()
        r.scalar_one.return_value = added_inc["inc"]
        r.scalars.return_value.all.return_value = [active_bhopal]
        return r

    db.execute = AsyncMock(side_effect=exec_side)

    inc = _drive_coro(cluster_report_to_incident(db, report, location_source="unknown"))
    assert inc.id != active_bhopal.id
    assert "LOCATION UNKNOWN" in inc.title

    # Late GPS fix updates both report and linked unknown incident
    owner = User(
        id=report.reporter_id,
        email="cit@bhopal.in",
        hashed_password="x",
        full_name="Citizen",
        role="citizen",
        is_active=True,
    )
    report.incident_links = [IncidentReport(incident_id=inc.id, report_id=report.id, incident=inc)]
    upd_res = MagicMock()
    upd_res.scalar_one_or_none.return_value = report
    db_upd = MagicMock()
    db_upd.execute = AsyncMock(return_value=upd_res)
    db_upd.commit = AsyncMock()

    with (
        patch("app.modules.citizen.service.create_outbox_event", AsyncMock(return_value=MagicMock())) as mock_ev,
        patch("app.modules.citizen.service.broadcast_outbox_event", AsyncMock()),
    ):
        updated_dto = _drive_coro(
            update_citizen_report_location(
                db_upd,
                owner,
                str(report.id),
                ReportLocationUpdateRequest(
                    location=GeoPointInput(lat=23.2401, lng=77.4302, accuracy_meters=12.0, source="gps")
                ),
            )
        )

    assert updated_dto.location["lat"] == 23.2401
    assert updated_dto.location["source"] == "gps"
    assert updated_dto.location["locationUnknown"] is False
    assert "LOCATION UNKNOWN" not in inc.title
    mock_ev.assert_awaited_once()
