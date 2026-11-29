import asyncio
import uuid
from unittest.mock import AsyncMock, patch

import pytest
from geoalchemy2.shape import from_shape
from shapely.geometry import Point

from app.main import _inline_outbox_loop
from app.models.entities import Assignment, Incident, IncidentReport, Report
from app.models.outbox import OutboxEvent
from app.modules.realtime.publisher import (
    attach_reporter_targets,
    build_public_alert_payload,
    format_outbox_envelope,
    get_target_channels_for_event,
)


def test_attach_reporter_targets_and_channel_routing():
    r1_id = uuid.uuid4()
    r2_id = uuid.uuid4()
    inc_id = uuid.uuid4()
    resp_id = uuid.uuid4()

    inc = Incident(
        id=inc_id,
        public_code="INC-808",
        category="fire_smoke",
        urgency="critical",
        status="en_route",
        title="Smoke near MP Nagar",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
        location_label="MP Nagar Zone 1",
    )
    rep1 = Report(
        id=uuid.uuid4(),
        reporter_id=r1_id,
        channel="form",
        category="fire_smoke",
        urgency="critical",
        location=inc.location,
    )
    rep2 = Report(
        id=uuid.uuid4(),
        reporter_id=r2_id,
        channel="form",
        category="fire_smoke",
        urgency="critical",
        location=inc.location,
    )
    inc.report_links = [
        IncidentReport(incident_id=inc_id, report_id=rep1.id, report=rep1),
        IncidentReport(incident_id=inc_id, report_id=rep2.id, report=rep2),
        IncidentReport(incident_id=inc_id, report_id=rep1.id, report=rep1),
    ]

    payload = attach_reporter_targets(
        {
            "incident_id": str(inc_id),
            "responder_id": str(resp_id),
            "to_status": "en_route",
        },
        inc,
    )
    assert payload["reporter_id"] == str(r1_id)
    assert payload["reporter_ids"] == [str(r1_id), str(r2_id)]

    ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="Assignment",
        aggregate_id=uuid.uuid4(),
        event_type="assignment.updated",
        payload=payload,
    )
    internal_channels, _ = get_target_channels_for_event(ev)
    assert set(internal_channels) == {
        "operator:all",
        f"responder:{resp_id}",
        f"citizen:{r1_id}",
        f"citizen:{r2_id}",
    }
    assert "public:all" not in internal_channels


def test_public_alert_payload_privacy_and_envelope_normalization():
    inc_id = uuid.uuid4()
    sos_inc = Incident(
        id=inc_id,
        public_code="SOS-99",
        category="personal_safety",
        urgency="critical",
        status="reported",
        title="Distress Call",
        location=from_shape(Point(77.412678, 23.259912), srid=4326),
        location_label="Private Hostel Room 12",
        hide_precise_location=True,
    )
    public_payload = build_public_alert_payload(sos_inc)
    assert public_payload["location_label"] == "Bhopal Metro Area"
    assert public_payload["coarsened"] is True
    assert "reporter_id" not in public_payload

    ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="Incident",
        aggregate_id=inc_id,
        event_type="incident.critical_alert",
        payload=public_payload,
    )
    internal_channels, redis_channels = get_target_channels_for_event(ev)
    assert "public:all" in internal_channels
    assert "sentinelgrid:ws:public" in redis_channels

    env = format_outbox_envelope(ev)
    assert env["type"] == "incident.critical_alert"
    assert env["incidentId"] == str(inc_id)


def _drive_coro(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_inline_outbox_loop_runs_relay_and_assignment_expiry():
    relay_mock = AsyncMock(return_value=1)
    expiry_mock = AsyncMock(return_value=1)
    sleep_mock = AsyncMock(side_effect=asyncio.CancelledError())

    with (
        patch("app.ai.celery_tasks.async_relay_outbox_events", relay_mock),
        patch("app.ai.celery_tasks.async_check_expired_assignment_offers", expiry_mock),
        patch("app.main.asyncio.sleep", sleep_mock),
    ):
        with pytest.raises(asyncio.CancelledError):
            _drive_coro(_inline_outbox_loop(2.0))

    relay_mock.assert_awaited_once_with(batch_size=25)
    expiry_mock.assert_awaited_once()


def test_b05_incident_updated_routes_to_active_assigned_responder():
    inc_id = uuid.uuid4()
    resp_id = uuid.uuid4()
    inc = Incident(
        id=inc_id,
        public_code="INC-909",
        category="medical",
        urgency="critical",
        status="en_route",
        title="Emergency",
        location=from_shape(Point(77.4126, 23.2599), srid=4326),
    )
    inc.report_links = []
    inc.assignments = [
        Assignment(id=uuid.uuid4(), incident_id=inc_id, responder_id=resp_id, status="en_route")
    ]
    payload = attach_reporter_targets({"incident_id": str(inc_id), "to_status": "cancelled"}, inc)
    ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="Incident",
        aggregate_id=inc_id,
        event_type="incident.updated",
        payload=payload,
    )
    internal_channels, _ = get_target_channels_for_event(ev)
    assert f"responder:{resp_id}" in internal_channels
    assert "operator:all" in internal_channels
