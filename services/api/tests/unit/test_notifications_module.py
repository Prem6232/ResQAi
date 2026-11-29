import uuid
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

from app.models.notification import DevicePushToken, Notification, NotificationPreference
from app.models.user import TrustedContact, User
from app.modules.notifications import fcm_client
from app.modules.notifications import service as notif_service


def _drive(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def test_role_event_copy_mapping_and_admin_exclusion():
    payload = {
        "incident_id": str(uuid.uuid4()),
        "assignment_id": str(uuid.uuid4()),
        "title": "Hostel Fire",
        "location_label": "Block A",
        "unit_code": "F-1",
    }

    # Operator gets CRITICAL SOS & assignment failure/expiry alerts
    op_sos = notif_service._format_event_copy_for_role("OUTBOX_SOS_CREATED", payload, "operator")
    assert op_sos is not None
    assert op_sos["priority"] == "critical"
    assert op_sos["category"] == "sos"

    op_fail = notif_service._format_event_copy_for_role("assignment.failed", {**payload, "reason": "Blocked"}, "operator")
    assert op_fail is not None
    assert op_fail["priority"] == "critical"
    assert "Blocked" in op_fail["body"]

    # Responder gets critical 90s dispatch offer
    resp_offer = notif_service._format_event_copy_for_role("assignment.offered", payload, "responder")
    assert resp_offer is not None
    assert resp_offer["priority"] == "critical"
    assert resp_offer["target_screen"] == "responder_offer"

    # Citizen gets SOS receipt + trusted contact SOS + privacy-safe personal_safety alert
    cit_sos = notif_service._format_event_copy_for_role("OUTBOX_SOS_CREATED", payload, "citizen")
    assert cit_sos is not None and cit_sos["priority"] == "critical"

    tc_sos = notif_service._format_event_copy_for_role(
        "sos.trusted_contact", {"caller_name": "Aarav", "location_label": "MP Nagar"}, "citizen"
    )
    assert tc_sos is not None and "Aarav" in tc_sos["title"] and tc_sos["priority"] == "critical"

    private_alert = notif_service._format_event_copy_for_role(
        "incident.critical_alert",
        {"category": "personal_safety", "location_label": "Exact Secret Room"},
        "citizen",
    )
    assert private_alert is not None and "Exact Secret Room" not in private_alert["body"]

    # Admins intentionally receive zero notifications
    assert notif_service._format_event_copy_for_role("OUTBOX_SOS_CREATED", payload, "admin") is None
    assert notif_service._format_event_copy_for_role("assignment.failed", payload, "admin") is None


def test_notification_preferences_never_mute_critical_safety():
    pref = NotificationPreference(
        user_id=uuid.uuid4(),
        push_enabled=False,
        incident_updates_enabled=False,
        nearby_alerts_enabled=False,
        trusted_contact_alerts_enabled=False,
        quiet_hours_start="00:00",
        quiet_hours_end="23:59",
    )

    # Non-critical nearby & incident updates respect mute / push off
    save_nearby, push_nearby = notif_service.should_deliver_to_user(
        pref, category="safety_alert", priority="normal", event_type="alert.broadcast"
    )
    assert (save_nearby, push_nearby) == (False, False)

    save_inc, push_inc = notif_service.should_deliver_to_user(
        pref, category="incident", priority="normal", event_type="report.created"
    )
    assert (save_inc, push_inc) == (True, False)

    # Critical SOS, Trusted Contact SOS, and 90s Dispatch Offers bypass mute & quiet hours
    for ev_type, prio, cat in [
        ("OUTBOX_SOS_CREATED", "critical", "sos"),
        ("sos.trusted_contact", "critical", "sos"),
        ("assignment.offered", "critical", "dispatch"),
        ("campus.evacuation", "critical", "safety_alert"),
    ]:
        save_crit, push_crit = notif_service.should_deliver_to_user(
            pref, category=cat, priority=prio, event_type=ev_type
        )
        assert (save_crit, push_crit) == (True, True)


def test_phone_normalization_and_trusted_contact_matching():
    assert notif_service.normalize_phone_digits("+91 98765-43210") == "9876543210"
    assert notif_service.normalize_phone_digits("09876543210") == "9876543210"

    reporter_id = uuid.uuid4()
    contact_user_id = uuid.uuid4()
    unrelated_user_id = uuid.uuid4()

    reporter = User(id=reporter_id, email="rep@resqai.in", hashed_password="x", full_name="Riya", role="citizen", phone="9990001111", is_active=True)
    matched_user = User(id=contact_user_id, email="mom@resqai.in", hashed_password="x", full_name="Mom", role="citizen", phone="+91 9876543210", is_active=True)
    other_user = User(id=unrelated_user_id, email="stranger@resqai.in", hashed_password="x", full_name="Other", role="citizen", phone="8887776665", is_active=True)
    saved_contact = TrustedContact(id=uuid.uuid4(), user_id=reporter_id, name="Mom", phone="9876543210", is_active=True)

    db = MagicMock()
    res1 = MagicMock()
    res1.scalar_one_or_none.return_value = reporter
    res2 = MagicMock()
    res2.scalars.return_value.all.return_value = [saved_contact]
    res3 = MagicMock()
    res3.scalars.return_value.all.return_value = [matched_user, other_user]
    db.execute = AsyncMock(side_effect=[res1, res2, res3])

    found_reporter, matched = _drive(notif_service.resolve_registered_trusted_contact_users(db, reporter_id))
    assert found_reporter.id == reporter_id
    assert [u.id for u in matched] == [contact_user_id]


def test_push_client_expo_and_fcm_channel_routing_and_stale_token_cleanup():
    assert fcm_client.android_channel_for_notification("critical", "sos") == "resqai_critical"
    assert fcm_client.android_channel_for_notification("high", "dispatch") == "resqai_dispatch"
    assert fcm_client.android_channel_for_notification("normal", "incident") == "resqai_updates"

    class _FakeResp:
        status_code = 200
        text = "ok"

        def json(self):
            return {
                "data": [
                    {"status": "ok", "id": "ticket-1"},
                    {"status": "error", "details": {"error": "DeviceNotRegistered"}},
                ]
            }

    captured = {}

    class _FakeHttpClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def post(self, url, headers=None, json=None, data=None):
            captured["url"] = url
            captured["json"] = json
            return _FakeResp()

    with patch("app.modules.notifications.fcm_client.httpx.AsyncClient", _FakeHttpClient):
        stale = _drive(
            fcm_client.send_push_notifications(
                [
                    {
                        "token": "ExponentPushToken[valid123]",
                        "provider": "expo",
                        "title": "SOS",
                        "body": "Emergency",
                        "priority": "critical",
                        "category": "sos",
                        "data": {"target_screen": "citizen_alerts"},
                    },
                    {
                        "token": "ExponentPushToken[dead456]",
                        "provider": "expo",
                        "title": "SOS",
                        "body": "Emergency",
                        "priority": "critical",
                        "category": "sos",
                        "data": {},
                    },
                ]
            )
        )

    assert stale == ["ExponentPushToken[dead456]"]
    assert captured["json"][0]["channelId"] == "resqai_critical"
    assert captured["json"][0]["priority"] == "high"
