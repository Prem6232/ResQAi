import logging
import re
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple
from sqlalchemy import select, update, delete, func
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.notification import Notification, DevicePushToken, NotificationPreference
from app.models.outbox import OutboxEvent
from app.models.user import User, TrustedContact
from app.models.responder import ResponderProfile
from app.modules.notifications.fcm_client import send_push_notifications
from app.modules.notifications.schemas import (
    NotificationOut,
    NotificationListResponse,
    MarkReadResponse,
    DevicePushTokenRequest,
    DevicePushTokenOut,
    NotificationPreferenceOut,
    NotificationPreferenceUpdate,
)

logger = logging.getLogger("sentinelgrid.notifications.service")

_URGENT_STATUS_LABELS = {
    "reported": "Reported",
    "triaged": "Triaged",
    "verified": "Verified",
    "assigned": "Responder Dispatched",
    "en_route": "Responder En Route",
    "on_scene": "Responder On Scene",
    "arrived": "Responder Arrived",
    "accepted": "Responder Accepted",
    "declined": "Offer Declined",
    "resolved": "Resolved",
    "closed": "Closed",
    "cancelled": "Cancelled",
    "failed": "Assignment Failed",
    "completed": "Mission Completed",
}


def normalize_phone_digits(raw: Optional[str]) -> str:
    digits = re.sub(r"\D+", "", str(raw or ""))
    if len(digits) >= 10:
        return digits[-10:]
    return digits


def _parse_uuid(val: Any) -> Optional[uuid.UUID]:
    if not val:
        return None
    if isinstance(val, uuid.UUID):
        return val
    try:
        return uuid.UUID(str(val))
    except Exception:
        return None


def _notification_to_out(n: Notification) -> NotificationOut:
    return NotificationOut(
        id=str(n.id),
        event_type=n.event_type,
        category=n.category,
        priority=n.priority,
        title=n.title,
        body=n.body,
        incident_id=str(n.incident_id) if n.incident_id else None,
        assignment_id=str(n.assignment_id) if n.assignment_id else None,
        data=n.data if isinstance(n.data, dict) else {},
        is_read=bool(n.is_read),
        read_at=n.read_at,
        created_at=n.created_at,
    )


def _in_quiet_hours(pref: Optional[NotificationPreference], now_utc: datetime) -> bool:
    if not pref or not pref.quiet_hours_start or not pref.quiet_hours_end:
        return False
    try:
        s_h, s_m = map(int, pref.quiet_hours_start.split(":"))
        e_h, e_m = map(int, pref.quiet_hours_end.split(":"))
    except Exception:
        return False
    cur = now_utc.hour * 60 + now_utc.minute
    start = s_h * 60 + s_m
    end = e_h * 60 + e_m
    if start == end:
        return False
    if start < end:
        return start <= cur < end
    return cur >= start or cur < end


def should_deliver_to_user(
    pref: Optional[NotificationPreference],
    *,
    category: str,
    priority: str,
    event_type: str,
    now_utc: Optional[datetime] = None,
) -> Tuple[bool, bool]:
    """
    Returns (save_inbox, send_push) respecting user preferences.
    CRITICAL life-safety SOS, critical evacuation alerts, and active dispatch offers
    cannot be muted or blocked by quiet hours.
    """
    prio = (priority or "normal").lower()
    is_life_safety = prio == "critical" or event_type in {
        "OUTBOX_SOS_CREATED",
        "sos.trusted_contact",
        "assignment.offered",
        "campus.evacuation",
        "incident.critical_alert",
    }
    if is_life_safety:
        return True, True

    if not pref:
        return True, True

    if category == "safety_alert" and not pref.nearby_alerts_enabled:
        return False, False
    if category == "incident" and not pref.incident_updates_enabled:
        return True, False
    if event_type == "sos.trusted_contact" and not pref.trusted_contact_alerts_enabled:
        return True, True  # Safety SOS override

    if not pref.push_enabled:
        return True, False
    if _in_quiet_hours(pref, now_utc or datetime.now(timezone.utc)):
        return True, False
    return True, True


async def list_user_notifications(
    db: AsyncSession,
    user: User,
    limit: int = 50,
    offset: int = 0,
    unread_only: bool = False,
) -> NotificationListResponse:
    base_filter = [Notification.user_id == user.id]
    if unread_only:
        base_filter.append(Notification.is_read == False)

    total_stmt = select(func.count()).select_from(Notification).where(Notification.user_id == user.id)
    unread_stmt = (
        select(func.count())
        .select_from(Notification)
        .where(Notification.user_id == user.id, Notification.is_read == False)
    )
    items_stmt = (
        select(Notification)
        .where(*base_filter)
        .order_by(Notification.created_at.desc())
        .limit(limit)
        .offset(offset)
    )

    total = int((await db.execute(total_stmt)).scalar() or 0)
    unread = int((await db.execute(unread_stmt)).scalar() or 0)
    rows = (await db.execute(items_stmt)).scalars().all()
    return NotificationListResponse(
        items=[_notification_to_out(r) for r in rows],
        unread_count=unread,
        total=total,
    )


async def mark_notification_read(
    db: AsyncSession,
    user: User,
    notification_id: str,
) -> MarkReadResponse:
    nid = _parse_uuid(notification_id)
    updated = 0
    if nid:
        now = datetime.utcnow()
        res = await db.execute(
            update(Notification)
            .where(
                Notification.id == nid,
                Notification.user_id == user.id,
                Notification.is_read == False,
            )
            .values(is_read=True, read_at=now)
        )
        updated = int(res.rowcount or 0)
        await db.commit()

    unread = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Notification)
                .where(Notification.user_id == user.id, Notification.is_read == False)
            )
        ).scalar()
        or 0
    )
    return MarkReadResponse(unread_count=unread, updated=updated)


async def mark_all_notifications_read(db: AsyncSession, user: User) -> MarkReadResponse:
    now = datetime.utcnow()
    res = await db.execute(
        update(Notification)
        .where(Notification.user_id == user.id, Notification.is_read == False)
        .values(is_read=True, read_at=now)
    )
    await db.commit()
    return MarkReadResponse(unread_count=0, updated=int(res.rowcount or 0))


async def dismiss_notification(db: AsyncSession, user: User, notification_id: str) -> MarkReadResponse:
    nid = _parse_uuid(notification_id)
    updated = 0
    if nid:
        res = await db.execute(
            delete(Notification).where(Notification.id == nid, Notification.user_id == user.id)
        )
        updated = int(res.rowcount or 0)
        await db.commit()

    unread = int(
        (
            await db.execute(
                select(func.count())
                .select_from(Notification)
                .where(Notification.user_id == user.id, Notification.is_read == False)
            )
        ).scalar()
        or 0
    )
    return MarkReadResponse(unread_count=unread, updated=updated)


async def register_device_token(
    db: AsyncSession,
    user: User,
    req: DevicePushTokenRequest,
) -> DevicePushTokenOut:
    now = datetime.utcnow()
    clean_tok = req.token.strip()
    existing = (
        await db.execute(select(DevicePushToken).where(DevicePushToken.token == clean_tok))
    ).scalar_one_or_none()
    if existing:
        existing.user_id = user.id
        existing.platform = (req.platform or "android").lower()
        existing.provider = (req.provider or "fcm").lower()
        existing.device_name = req.device_name
        existing.is_active = True
        existing.last_seen_at = now
        row = existing
    else:
        row = DevicePushToken(
            user_id=user.id,
            token=clean_tok,
            platform=(req.platform or "android").lower(),
            provider=(req.provider or "fcm").lower(),
            device_name=req.device_name,
            is_active=True,
            last_seen_at=now,
        )
        db.add(row)
    await db.commit()
    await db.refresh(row)
    return DevicePushTokenOut(
        id=str(row.id),
        platform=row.platform,
        provider=row.provider,
        is_active=row.is_active,
        last_seen_at=row.last_seen_at,
    )


async def unregister_device_token(
    db: AsyncSession,
    user: User,
    token: Optional[str] = None,
) -> int:
    stmt = update(DevicePushToken).where(DevicePushToken.user_id == user.id, DevicePushToken.is_active == True)
    if token:
        stmt = stmt.where(DevicePushToken.token == token.strip())
    res = await db.execute(stmt.values(is_active=False))
    await db.commit()
    return int(res.rowcount or 0)


async def get_user_preferences(db: AsyncSession, user: User) -> NotificationPreferenceOut:
    row = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id == user.id))
    ).scalar_one_or_none()
    if not row:
        return NotificationPreferenceOut()
    return NotificationPreferenceOut(
        push_enabled=bool(row.push_enabled),
        incident_updates_enabled=bool(row.incident_updates_enabled),
        nearby_alerts_enabled=bool(row.nearby_alerts_enabled),
        trusted_contact_alerts_enabled=bool(row.trusted_contact_alerts_enabled),
        quiet_hours_start=row.quiet_hours_start,
        quiet_hours_end=row.quiet_hours_end,
        critical_override_locked=True,
    )


async def update_user_preferences(
    db: AsyncSession,
    user: User,
    req: NotificationPreferenceUpdate,
) -> NotificationPreferenceOut:
    row = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id == user.id))
    ).scalar_one_or_none()
    if not row:
        row = NotificationPreference(user_id=user.id)
        db.add(row)
    if req.push_enabled is not None:
        row.push_enabled = req.push_enabled
    if req.incident_updates_enabled is not None:
        row.incident_updates_enabled = req.incident_updates_enabled
    if req.nearby_alerts_enabled is not None:
        row.nearby_alerts_enabled = req.nearby_alerts_enabled
    if req.trusted_contact_alerts_enabled is not None:
        row.trusted_contact_alerts_enabled = req.trusted_contact_alerts_enabled
    if "quiet_hours_start" in req.model_fields_set:
        row.quiet_hours_start = req.quiet_hours_start
    if "quiet_hours_end" in req.model_fields_set:
        row.quiet_hours_end = req.quiet_hours_end
    row.updated_at = datetime.utcnow()
    await db.commit()
    await db.refresh(row)
    return await get_user_preferences(db, user)


async def resolve_registered_trusted_contact_users(
    db: AsyncSession,
    reporter_user_id: uuid.UUID,
) -> Tuple[Optional[User], List[User]]:
    """
    Find active ResQAI users whose phone matches any of the SOS sender's TrustedContacts.
    Returns (reporter_user, matched_contact_users).
    """
    reporter = (
        await db.execute(select(User).where(User.id == reporter_user_id))
    ).scalar_one_or_none()
    contacts = (
        await db.execute(
            select(TrustedContact).where(
                TrustedContact.user_id == reporter_user_id,
                TrustedContact.is_active == True,
            )
        )
    ).scalars().all()
    if not contacts:
        return reporter, []

    target_digits = {normalize_phone_digits(c.phone) for c in contacts}
    target_digits.discard("")
    if not target_digits:
        return reporter, []

    candidates = (
        await db.execute(
            select(User).where(
                User.is_active == True,
                User.id != reporter_user_id,
                User.phone.isnot(None),
            )
        )
    ).scalars().all()

    matched: List[User] = []
    seen_ids = set()
    for u in candidates:
        if normalize_phone_digits(u.phone) in target_digits and u.id not in seen_ids:
            seen_ids.add(u.id)
            matched.append(u)
    return reporter, matched


async def _resolve_responder_user_ids(db: AsyncSession, payload: Dict[str, Any]) -> List[uuid.UUID]:
    raw_ids: List[uuid.UUID] = []
    for k in ("responder_id", "responderId"):
        uid = _parse_uuid(payload.get(k))
        if uid and uid not in raw_ids:
            raw_ids.append(uid)
    extra = payload.get("responder_ids")
    if isinstance(extra, list):
        for item in extra:
            uid = _parse_uuid(item)
            if uid and uid not in raw_ids:
                raw_ids.append(uid)
    if not raw_ids:
        return []

    rows = (
        await db.execute(
            select(ResponderProfile.user_id).where(ResponderProfile.id.in_(raw_ids))
        )
    ).scalars().all()
    user_ids = [r for r in rows if r is not None]
    # Also allow cases where user_id was passed directly in responder_id(s)
    if not user_ids:
        user_rows = (
            await db.execute(
                select(User.id).where(User.id.in_(raw_ids), User.role == "responder", User.is_active == True)
            )
        ).scalars().all()
        user_ids = list(user_rows)
    return user_ids


async def _active_users_by_role(db: AsyncSession, roles: Sequence[str]) -> List[uuid.UUID]:
    rows = (
        await db.execute(
            select(User.id).where(User.is_active == True, User.role.in_(list(roles)))
        )
    ).scalars().all()
    return list(rows)


def _format_event_copy_for_role(
    event_type: str,
    payload: Dict[str, Any],
    role: str,
) -> Optional[Dict[str, Any]]:
    """
    Build {title, body, category, priority, target_screen} per recipient role.
    Returns None when that role should not receive this event.
    """
    title_hint = str(payload.get("title") or payload.get("category") or "Incident").replace("_", " ").title()
    loc_label = str(payload.get("location_label") or payload.get("locationLabel") or "").strip()
    loc_suffix = f" at {loc_label}" if loc_label else ""
    status_val = str(payload.get("status") or payload.get("to_status") or "").lower()
    status_human = _URGENT_STATUS_LABELS.get(status_val, status_val.replace("_", " ").title() if status_val else "Updated")
    unit_code = str(payload.get("unit_code") or payload.get("responder_unit") or "Responder Unit")

    # ── Operator notifications (no admin noise, no responder.location GPS spam) ──
    if role == "operator":
        if event_type in {"OUTBOX_SOS_CREATED", "incident.critical_alert"}:
            return {
                "title": "Emergency SOS Alert",
                "body": f"SOS beacon triggered{loc_suffix}. Immediate operator triage required.",
                "category": "sos",
                "priority": "critical",
                "target_screen": "operator_incident",
            }
        if event_type in {"report.created", "citizen.report_submitted"}:
            urgency = str(payload.get("urgency") or "high").lower()
            return {
                "title": f"New {title_hint} Report",
                "body": f"Citizen reported {title_hint.lower()}{loc_suffix} ({urgency.upper()}).",
                "category": "incident",
                "priority": "high" if urgency in {"critical", "high"} else "normal",
                "target_screen": "operator_queue",
            }
        if event_type == "ai.assessment.ready":
            return {
                "title": "AI Triage Ready",
                "body": f"AI severity and duplicate assessment completed for {title_hint}.",
                "category": "incident",
                "priority": "normal",
                "target_screen": "operator_incident",
            }
        if event_type == "assignment.updated":
            if status_val == "declined":
                return {
                    "title": f"Dispatch Declined — {unit_code}",
                    "body": f"{unit_code} declined the offer for {title_hint}. Assign another unit.",
                    "category": "dispatch",
                    "priority": "high",
                    "target_screen": "operator_incident",
                }
            return {
                "title": f"Mission {status_human}",
                "body": f"{unit_code} is now {status_human.lower()} for {title_hint}{loc_suffix}.",
                "category": "dispatch",
                "priority": "normal",
                "target_screen": "operator_incident",
            }
        if event_type == "assignment.expired":
            return {
                "title": "90s Dispatch Offer Expired",
                "body": f"{unit_code} missed the 90-second response window for {title_hint}. Reassign immediately.",
                "category": "dispatch",
                "priority": "critical",
                "target_screen": "operator_incident",
            }
        if event_type == "assignment.failed":
            reason = str(payload.get("reason") or payload.get("explanation") or "").strip()
            reason_txt = f" Reason: {reason}" if reason else ""
            return {
                "title": f"Mission Failed — {unit_code}",
                "body": f"{unit_code} reported failure on {title_hint}.{reason_txt}",
                "category": "dispatch",
                "priority": "critical",
                "target_screen": "operator_incident",
            }
        if event_type == "report.cancelled":
            return {
                "title": "Citizen Cancelled Report",
                "body": f"A citizen withdrew report {title_hint}{loc_suffix}.",
                "category": "incident",
                "priority": "normal",
                "target_screen": "operator_incident",
            }
        if event_type == "report.location_updated":
            return {
                "title": "Updated Reporter GPS Location",
                "body": f"Reporter attached a follow-up GPS location fix{loc_suffix}.",
                "category": "incident",
                "priority": "normal",
                "target_screen": "operator_incident",
            }
        if event_type == "assignment.notes_added":
            return {
                "title": f"Field Notes — {unit_code}",
                "body": f"{unit_code} added notes on {title_hint}.",
                "category": "dispatch",
                "priority": "normal",
                "target_screen": "operator_incident",
            }
        if event_type == "responder.duty_changed":
            state_lbl = "on-duty" if payload.get("is_on_duty") else "off-duty"
            return {
                "title": f"{unit_code} Now {state_lbl.title()}",
                "body": f"Responder availability changed to {payload.get('availability_status', state_lbl)}.",
                "category": "system",
                "priority": "low",
                "target_screen": "operator_roster",
            }
        if event_type == "system.drill_mode_changed":
            enabled = bool(payload.get("drill_mode"))
            return {
                "title": "Drill Mode Activated" if enabled else "Drill Mode Ended",
                "body": "Platform alerts are in simulated DRILL mode." if enabled else "Platform returned to LIVE emergency operations.",
                "category": "system",
                "priority": "high",
                "target_screen": "operator_dashboard",
            }
        if event_type == "operator.approval_changed":
            approved = bool(payload.get("approved"))
            return {
                "title": "Operator Account Approved" if approved else "Operator Access Revoked",
                "body": "Your Command Center operator access has been updated by an administrator.",
                "category": "system",
                "priority": "high",
                "target_screen": "operator_dashboard",
            }
        return None

    # ── Responder notifications ──
    if role == "responder":
        if event_type == "assignment.offered":
            return {
                "title": "NEW 90s Dispatch Offer",
                "body": f"Respond within 90s: {title_hint}{loc_suffix}.",
                "category": "dispatch",
                "priority": "critical",
                "target_screen": "responder_offer",
            }
        if event_type == "assignment.expired":
            return {
                "title": "Dispatch Offer Timed Out",
                "body": f"The 90-second response window for {title_hint} expired.",
                "category": "dispatch",
                "priority": "high",
                "target_screen": "responder_home",
            }
        if event_type in {"incident.updated", "incident.merged"}:
            if status_val in {"resolved", "closed", "cancelled"}:
                return {
                    "title": f"Stand Down — {status_human}",
                    "body": f"Incident {title_hint}{loc_suffix} has been marked {status_human.lower()}.",
                    "category": "dispatch",
                    "priority": "high",
                    "target_screen": "responder_home",
                }
            return {
                "title": f"Active Mission Updated",
                "body": f"Incident {title_hint}{loc_suffix} changed to {status_human}.",
                "category": "dispatch",
                "priority": "high",
                "target_screen": "responder_mission",
            }
        if event_type == "report.cancelled":
            return {
                "title": "Mission Cancelled by Reporter",
                "body": f"Stand down: {title_hint}{loc_suffix} was cancelled prior to completion.",
                "category": "dispatch",
                "priority": "high",
                "target_screen": "responder_home",
            }
        if event_type in {"incident.critical_alert", "campus.evacuation"}:
            return {
                "title": "Critical Safety / Backup Alert",
                "body": f"High-priority {title_hint.lower()}{loc_suffix}. Stay alert for dispatch.",
                "category": "safety_alert",
                "priority": "critical",
                "target_screen": "responder_home",
            }
        if event_type == "responder.approval_changed":
            approved = bool(payload.get("approved"))
            return {
                "title": "Responder Unit Approved" if approved else "Responder Approval Revoked",
                "body": (
                    "Your responder unit is now vetted and eligible for dispatch missions."
                    if approved
                    else "Your responder dispatch eligibility was revoked by an administrator."
                ),
                "category": "system",
                "priority": "high",
                "target_screen": "responder_home",
            }
        if event_type == "system.drill_mode_changed":
            enabled = bool(payload.get("drill_mode"))
            return {
                "title": "Drill Mode Active" if enabled else "Live Mode Restored",
                "body": "Incoming offers are simulated drills." if enabled else "Live emergency dispatch resumed.",
                "category": "system",
                "priority": "high",
                "target_screen": "responder_home",
            }
        return None

    # ── Citizen notifications ──
    if role == "citizen":
        if event_type == "OUTBOX_SOS_CREATED":
            return {
                "title": "SOS Beacon Active",
                "body": f"Your emergency SOS{loc_suffix} was received. Operators and trusted contacts are being alerted.",
                "category": "sos",
                "priority": "critical",
                "target_screen": "citizen_reports",
            }
        if event_type == "sos.trusted_contact":
            caller = str(payload.get("caller_name") or "A trusted contact")
            return {
                "title": f"EMERGENCY SOS: {caller}",
                "body": f"{caller} triggered an emergency SOS beacon{loc_suffix}. Open ResQAI to view location.",
                "category": "sos",
                "priority": "critical",
                "target_screen": "citizen_alerts",
            }
        if event_type in {"report.created", "citizen.report_submitted"}:
            return {
                "title": "Incident Report Submitted",
                "body": f"Your {title_hint.lower()} report{loc_suffix} is queued for operator triage.",
                "category": "incident",
                "priority": "normal",
                "target_screen": "citizen_reports",
            }
        if event_type == "ai.assessment.ready":
            return {
                "title": "AI Triage Complete",
                "body": f"AI severity triage finished for your {title_hint.lower()} report.",
                "category": "incident",
                "priority": "low",
                "target_screen": "citizen_reports",
            }
        if event_type in {"incident.updated", "incident.merged", "incident.split"}:
            return {
                "title": f"Incident {status_human}",
                "body": f"Your reported {title_hint.lower()}{loc_suffix} is now {status_human.lower()}.",
                "category": "incident",
                "priority": "high" if event_type == "incident.updated" else "low",
                "target_screen": "citizen_reports",
            }
        if event_type == "assignment.updated":
            eta = payload.get("eta_minutes")
            eta_txt = f" (ETA ~{eta} min)" if eta else ""
            return {
                "title": f"{status_human}{eta_txt}",
                "body": f"{unit_code} updated your response status to {status_human.lower()}.",
                "category": "dispatch",
                "priority": "high",
                "target_screen": "citizen_reports",
            }
        if event_type in {"assignment.failed", "assignment.expired"}:
            return {
                "title": "Reassigning Emergency Responder",
                "body": "Control desk is assigning the next available unit to your report.",
                "category": "dispatch",
                "priority": "high",
                "target_screen": "citizen_reports",
            }
        if event_type == "report.cancelled":
            return {
                "title": "Report Cancelled",
                "body": f"Your {title_hint.lower()} report was cancelled.",
                "category": "incident",
                "priority": "normal",
                "target_screen": "citizen_reports",
            }
        if event_type in {"incident.critical_alert", "campus.evacuation", "alert.broadcast"}:
            is_critical = event_type in {"incident.critical_alert", "campus.evacuation"}
            cat_raw = str(payload.get("category") or "").lower()
            safe_loc = "nearby area" if (payload.get("hide_precise_location") or cat_raw == "personal_safety") else (loc_label or "Bhopal Metro")
            return {
                "title": "Critical Campus Safety Alert" if is_critical else "Nearby Safety Alert",
                "body": f"{title_hint} reported near {safe_loc}. Follow safety guidance.",
                "category": "safety_alert",
                "priority": "critical" if is_critical else "high",
                "target_screen": "citizen_alerts",
            }
        if event_type == "system.drill_mode_changed":
            enabled = bool(payload.get("drill_mode"))
            return {
                "title": "Campus Emergency Drill Active" if enabled else "Emergency Drill Ended",
                "body": "Notice: A scheduled safety drill is underway." if enabled else "Scheduled drill concluded; normal alerts active.",
                "category": "system",
                "priority": "high",
                "target_screen": "citizen_alerts",
            }
    return None


async def dispatch_notifications_for_event(
    db: AsyncSession,
    *,
    event_type: str,
    payload: Dict[str, Any],
    explicit_targets: Optional[List[Tuple[uuid.UUID, str]]] = None,
) -> int:
    """
    Create persistent user inbox notifications, broadcast over user:{id} WebSocket channels,
    and push via FCM HTTP v1 / Expo Push to logged-in devices.
    Admin accounts are explicitly excluded from notifications.
    """
    if event_type == "responder.location":
        return 0

    payload = payload if isinstance(payload, dict) else {}
    incident_uuid = _parse_uuid(payload.get("incident_id") or payload.get("incidentId"))
    assignment_uuid = _parse_uuid(payload.get("assignment_id") or payload.get("assignmentId"))

    # Resolve (user_id, target_role) pairs
    recipient_roles: Dict[uuid.UUID, str] = {}

    if explicit_targets:
        for uid, r_name in explicit_targets:
            if r_name != "admin":
                recipient_roles[uid] = r_name
    else:
        # 1. Operators (always receive operational events, never admins)
        if event_type in {
            "OUTBOX_SOS_CREATED",
            "incident.critical_alert",
            "report.created",
            "citizen.report_submitted",
            "ai.assessment.ready",
            "assignment.updated",
            "assignment.expired",
            "assignment.failed",
            "report.cancelled",
            "report.location_updated",
            "assignment.notes_added",
            "responder.duty_changed",
            "system.drill_mode_changed",
        }:
            for op_uid in await _active_users_by_role(db, ["operator"]):
                recipient_roles[op_uid] = "operator"

        # 2. Responders
        if event_type in {"assignment.offered", "assignment.expired", "incident.updated", "incident.merged", "report.cancelled"}:
            for resp_uid in await _resolve_responder_user_ids(db, payload):
                recipient_roles.setdefault(resp_uid, "responder")
        elif event_type in {"incident.critical_alert", "campus.evacuation", "system.drill_mode_changed"}:
            vetted_uids = (
                await db.execute(
                    select(ResponderProfile.user_id)
                    .join(User, User.id == ResponderProfile.user_id)
                    .where(User.is_active == True, User.role == "responder", ResponderProfile.is_approved == True)
                )
            ).scalars().all()
            for r_uid in vetted_uids:
                recipient_roles.setdefault(r_uid, "responder")

        # 3. Citizens (owner reports strictly scoped)
        reporter_uuids: List[uuid.UUID] = []
        for k in ("reporter_id", "user_id"):
            ruid = _parse_uuid(payload.get(k))
            if ruid and ruid not in reporter_uuids:
                reporter_uuids.append(ruid)
        if isinstance(payload.get("reporter_ids"), list):
            for item in payload["reporter_ids"]:
                ruid = _parse_uuid(item)
                if ruid and ruid not in reporter_uuids:
                    reporter_uuids.append(ruid)

        if reporter_uuids and event_type in {
            "OUTBOX_SOS_CREATED",
            "report.created",
            "citizen.report_submitted",
            "ai.assessment.ready",
            "incident.updated",
            "incident.merged",
            "incident.split",
            "assignment.updated",
            "assignment.failed",
            "assignment.expired",
            "report.cancelled",
        }:
            cit_rows = (
                await db.execute(
                    select(User.id).where(User.id.in_(reporter_uuids), User.is_active == True, User.role == "citizen")
                )
            ).scalars().all()
            for c_uid in cit_rows:
                recipient_roles.setdefault(c_uid, "citizen")

        # 4. Citizen Trusted Contacts when SOS triggered
        if event_type == "OUTBOX_SOS_CREATED" and reporter_uuids:
            reporter_user, matched_contacts = await resolve_registered_trusted_contact_users(db, reporter_uuids[0])
            if matched_contacts:
                sos_contact_payload = dict(payload)
                sos_contact_payload["caller_name"] = (
                    reporter_user.full_name if reporter_user else "Your trusted contact"
                )
                await dispatch_notifications_for_event(
                    db,
                    event_type="sos.trusted_contact",
                    payload=sos_contact_payload,
                    explicit_targets=[(mc.id, "citizen") for mc in matched_contacts],
                )

        # 5. Nearby / Campus Safety Broadcasts to Citizens (not excluding owner who already gets C1)
        if event_type in {"incident.critical_alert", "campus.evacuation", "alert.broadcast", "system.drill_mode_changed"} or payload.get("broadcast_public"):
            all_cit_uids = await _active_users_by_role(db, ["citizen"])
            for c_uid in all_cit_uids:
                if c_uid not in recipient_roles and c_uid not in reporter_uuids:
                    recipient_roles[c_uid] = "citizen"

    if not recipient_roles:
        return 0

    target_uids = list(recipient_roles.keys())
    prefs_rows = (
        await db.execute(select(NotificationPreference).where(NotificationPreference.user_id.in_(target_uids)))
    ).scalars().all()
    prefs_map = {p.user_id: p for p in prefs_rows}

    tokens_rows = (
        await db.execute(
            select(DevicePushToken).where(
                DevicePushToken.user_id.in_(target_uids),
                DevicePushToken.is_active == True,
            )
        )
    ).scalars().all()
    tokens_by_user: Dict[uuid.UUID, List[DevicePushToken]] = {}
    for tok in tokens_rows:
        tokens_by_user.setdefault(tok.user_id, []).append(tok)

    created_records: List[Notification] = []
    push_queue: List[Dict[str, Any]] = []
    now_utc = datetime.now(timezone.utc)

    for uid, role in recipient_roles.items():
        copy = _format_event_copy_for_role(event_type, payload, role)
        if not copy:
            continue

        save_inbox, send_push = should_deliver_to_user(
            prefs_map.get(uid),
            category=copy["category"],
            priority=copy["priority"],
            event_type=event_type,
            now_utc=now_utc,
        )
        if not save_inbox:
            continue

        notif_id = uuid.uuid4()
        meta = {
            "target_screen": copy["target_screen"],
            "incident_id": str(incident_uuid) if incident_uuid else None,
            "assignment_id": str(assignment_uuid) if assignment_uuid else None,
            "event_type": event_type,
        }
        rec = Notification(
            id=notif_id,
            user_id=uid,
            event_type=event_type,
            category=copy["category"],
            priority=copy["priority"],
            title=copy["title"],
            body=copy["body"],
            incident_id=incident_uuid,
            assignment_id=assignment_uuid,
            data=meta,
            is_read=False,
        )
        db.add(rec)
        created_records.append(rec)

        if send_push:
            for dev in tokens_by_user.get(uid, []):
                push_queue.append(
                    {
                        "token": dev.token,
                        "provider": dev.provider,
                        "title": copy["title"],
                        "body": copy["body"],
                        "priority": copy["priority"],
                        "category": copy["category"],
                        "data": {**meta, "notification_id": str(notif_id)},
                    }
                )

    if not created_records:
        return 0

    await db.commit()

    # Best-effort real-time WebSocket inbox event to each user:{uid} channel
    try:
        from app.modules.realtime.connection_manager import connection_manager
        for rec in created_records:
            envelope = {
                "id": str(rec.id),
                "type": "notification.created",
                "occurredAt": datetime.now(timezone.utc).isoformat(),
                "incidentId": str(rec.incident_id) if rec.incident_id else None,
                "payload": _notification_to_out(rec).model_dump(mode="json"),
            }
            await connection_manager.broadcast_to_channels([f"user:{rec.user_id}"], envelope)
    except Exception as ws_exc:
        logger.debug("WebSocket user notification fanout skipped/failed: %s", ws_exc)

    # Best-effort background push delivery (FCM / Expo Push)
    if push_queue:
        try:
            stale_tokens = await send_push_notifications(push_queue)
            if stale_tokens:
                await db.execute(
                    update(DevicePushToken)
                    .where(DevicePushToken.token.in_(stale_tokens))
                    .values(is_active=False)
                )
                await db.commit()
        except Exception as push_exc:
            logger.warning("Push delivery failed cleanly: %s", push_exc)

    return len(created_records)


_dispatched_outbox_ids: deque[str] = deque(maxlen=2000)


async def dispatch_notifications_for_outbox_event(db: AsyncSession, outbox_event: OutboxEvent) -> int:
    payload = outbox_event.payload if isinstance(outbox_event.payload, dict) else {}
    return await dispatch_notifications_for_event(
        db,
        event_type=outbox_event.event_type,
        payload=payload,
    )


async def emit_notifications_safe(
    db: Any,
    *,
    event_type: str,
    payload: Optional[Dict[str, Any]] = None,
    explicit_targets: Optional[List[Tuple[uuid.UUID, str]]] = None,
    outbox_event_id: Any = None,
) -> int:
    """
    Non-blocking notification helper safe to call after business transactions commit.
    No-ops cleanly for unit-test fake/mock DB objects and deduplicates by outbox_event_id.
    """
    if not isinstance(db, AsyncSession):
        return 0
    if event_type == "responder.location":
        return 0

    dedup_key = str(outbox_event_id) if outbox_event_id else None
    if dedup_key:
        if dedup_key in _dispatched_outbox_ids:
            return 0
        _dispatched_outbox_ids.append(dedup_key)

    try:
        return await dispatch_notifications_for_event(
            db,
            event_type=event_type,
            payload=payload or {},
            explicit_targets=explicit_targets,
        )
    except Exception as exc:
        logger.warning("Non-fatal notification dispatch failed for %s: %s", event_type, exc)
        return 0
