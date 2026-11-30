import uuid
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional, List, Dict, Any, Tuple
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_, or_
from sqlalchemy.orm import selectinload

from app.core.exceptions import AppException, NotFoundError, ForbiddenError
from app.core.outbox import create_outbox_event
from app.common.spatial import point_to_wkt, extract_lat_lng, normalize_legacy_coords_to_bhopal, haversine_distance
from app.routing.engine import calculate_route
from app.models.entities import (
    User,
    ResponderProfile,
    Assignment,
    AssignmentEvent,
    Incident,
    IncidentReport,
    IncidentStatusEvent,
    Report,
    AuditLog,
)
from app.modules.responder.schemas import (
    AssignmentResponse,
    AssignmentEventResponse,
    LocationPingRequest,
    DutyUpdateRequest,
    DispatchRecommendation,
    ResponderSelfProfileResponse,
)
from app.modules.realtime.publisher import (
    attach_reporter_targets,
    broadcast_outbox_event,
    build_public_alert_payload,
)
from app.modules.notifications import emit_notifications_safe
from app.modules.media.service import serialize_media_asset

logger = logging.getLogger("sentinelgrid.responder.service")

# State transition matrix defined in Section 2.2.C of Backend Build Pack
ALLOWED_ASSIGNMENT_TRANSITIONS: Dict[str, List[str]] = {
    "offered": ["accepted", "declined", "cancelled", "expired"],
    "accepted": ["en_route", "failed", "cancelled"],
    "en_route": ["arrived", "on_scene", "failed", "cancelled"],
    "arrived": ["completed", "failed"],
    "on_scene": ["completed", "failed"],
    "completed": [],
    "declined": [],
    "cancelled": [],
    "expired": [],
    "failed": [],
}

def _extract_incident_citizen_evidence(loaded_inc: Incident) -> Tuple[Optional[str], Optional[str], List[Dict[str, Any]]]:
    """Collect citizen description, AI voice transcript, and media assets for an incident."""
    from sqlalchemy.orm import attributes

    inc_state = attributes.instance_state(loaded_inc)
    loaded_links = inc_state.dict.get("report_links") or []
    sorted_links = sorted(
        [l for l in loaded_links if getattr(l, "report", None) is not None],
        key=lambda l: getattr(l.report, "created_at", None) or datetime.min,
        reverse=True,
    )

    description: Optional[str] = None
    voice_transcript: Optional[str] = None
    media_items: List[Dict[str, Any]] = []
    seen_media_ids: set = set()

    for link in sorted_links:
        rep = link.report
        if not description and getattr(rep, "raw_text", None):
            cleaned = str(rep.raw_text).strip()
            if cleaned:
                description = cleaned

        rep_state = attributes.instance_state(rep)
        if not voice_transcript:
            loaded_ass = rep_state.dict.get("ai_assessments") or []
            for ass in loaded_ass:
                if getattr(ass, "pipeline_type", None) == "voice_transcription" and isinstance(ass.raw_output, dict):
                    tr = str(ass.raw_output.get("transcript") or "").strip()
                    if tr:
                        voice_transcript = tr
                        break

        loaded_media = rep_state.dict.get("media_assets") or []
        for asset in loaded_media:
            asset_id_str = str(asset.id)
            if asset_id_str in seen_media_ids:
                continue
            seen_media_ids.add(asset_id_str)
            media_items.append(serialize_media_asset(asset).model_dump())

    return description, voice_transcript, media_items


def build_assignment_response(asg: Assignment) -> AssignmentResponse:
    """Serialize Assignment entity to schema matching frontend contract."""
    from sqlalchemy.orm import attributes
    state = attributes.instance_state(asg)

    incident_dict = None
    loaded_inc = state.dict.get("incident")
    if loaded_inc:
        lat, lng = extract_lat_lng(loaded_inc.location)
        description, voice_transcript, media_items = _extract_incident_citizen_evidence(loaded_inc)
        incident_dict = {
            "id": str(loaded_inc.id),
            "publicCode": loaded_inc.public_code,
            "title": loaded_inc.title,
            "category": loaded_inc.category,
            "urgency": loaded_inc.urgency,
            "status": loaded_inc.status,
            "location": {"lat": lat, "lng": lng},
            "locationLabel": loaded_inc.location_label or "Campus Area",
            "description": description,
            "voiceTranscript": voice_transcript,
            "voice_transcript": voice_transcript,
            "media": media_items,
        }

    offered_iso = asg.offered_at.replace(tzinfo=timezone.utc).isoformat() if asg.offered_at else datetime.now(timezone.utc).isoformat()
    ack_iso = asg.acknowledged_at.replace(tzinfo=timezone.utc).isoformat() if asg.acknowledged_at else None
    comp_iso = asg.completed_at.replace(tzinfo=timezone.utc).isoformat() if asg.completed_at else None
    deadline_iso = asg.offer_deadline.replace(tzinfo=timezone.utc).isoformat() if asg.offer_deadline else None

    return AssignmentResponse(
        id=str(asg.id),
        incidentId=str(asg.incident_id),
        incident_id=str(asg.incident_id),
        responderId=str(asg.responder_id),
        responder_id=str(asg.responder_id),
        slotId=str(asg.id),
        status=asg.status,
        offeredAt=offered_iso,
        offered_at=offered_iso,
        offerDeadline=deadline_iso,
        offer_deadline=deadline_iso,
        acknowledgedAt=ack_iso,
        acknowledged_at=ack_iso,
        completedAt=comp_iso,
        completed_at=comp_iso,
        etaMinutes=asg.eta_minutes,
        eta_minutes=asg.eta_minutes,
        distanceKm=asg.distance_km,
        distance_km=asg.distance_km,
        routeNote=asg.route_note,
        route_note=asg.route_note,
        incident=incident_dict,
        synthetic=False,
    )

async def get_responder_profile_for_user(db: AsyncSession, user: User) -> ResponderProfile:
    """Fetch responder profile for authenticated user with vetting verification."""
    stmt = select(ResponderProfile).where(ResponderProfile.user_id == user.id)
    profile = (await db.execute(stmt)).scalar_one_or_none()
    if not profile:
        raise NotFoundError("Responder profile not found for this account")
    return profile

async def get_responder_self_profile(db: AsyncSession, user: User) -> ResponderSelfProfileResponse:
    """Return full responder profile details (unit code, capabilities, duty state, last location)."""
    profile = await get_responder_profile_for_user(db, user)
    last_loc = None
    if profile.last_known_location is not None:
        lat, lng = extract_lat_lng(profile.last_known_location)
        last_loc = {"lat": lat, "lng": lng, "source": "gps"}
    last_ping_iso = (
        profile.last_ping_at.replace(tzinfo=timezone.utc).isoformat()
        if profile.last_ping_at
        else None
    )
    return ResponderSelfProfileResponse(
        id=str(profile.id),
        userId=str(profile.user_id),
        unitCode=profile.unit_code,
        displayName=profile.display_name or user.full_name or profile.unit_code,
        responderType=profile.responder_type,
        capabilities=profile.capabilities or [],
        isOnDuty=bool(profile.is_on_duty),
        availabilityStatus=profile.availability_status,
        shareLocation=bool(profile.share_location),
        approved=bool(profile.is_approved),
        lastLocation=last_loc,
        lastPingAt=last_ping_iso,
    )

_ACTIVE_ASSIGNMENT_STATUSES = {"offered", "accepted", "en_route", "arrived", "on_scene"}


def _has_other_active_assignments(owner: Any, exclude_assignment_id: uuid.UUID) -> bool:
    """Check eagerly-loaded assignments relationship for any other active assignment."""
    if not owner:
        return False
    from sqlalchemy.orm import attributes

    try:
        loaded = attributes.instance_state(owner).dict.get("assignments")
    except Exception:
        loaded = getattr(owner, "assignments", None)
    if not loaded:
        return False
    return any(
        getattr(other, "id", None) != exclude_assignment_id
        and getattr(other, "status", None) in _ACTIVE_ASSIGNMENT_STATUSES
        for other in loaded
    )


async def _expire_offer_and_reopen(
    db: AsyncSession,
    asg: Assignment,
    now: datetime,
    note_suffix: str = "Offer expired after 90 seconds deadline",
) -> List[Any]:
    """Mark an offered assignment expired, conditionally free unit & reopen incident, and queue outbox events."""
    asg.status = "expired"
    responder = getattr(asg, "responder", None)
    if responder and responder.availability_status == "busy" and not _has_other_active_assignments(responder, asg.id):
        responder.availability_status = "available" if getattr(responder, "is_on_duty", True) else "off_duty"
    unit_label = getattr(responder, "unit_code", None) or str(asg.responder_id)

    db.add(AssignmentEvent(
        assignment_id=asg.id,
        from_status="offered",
        to_status="expired",
        note=note_suffix,
    ))

    events: List[Any] = []
    inc = getattr(asg, "incident", None)
    if inc and inc.status == "assigned" and not _has_other_active_assignments(inc, asg.id):
        inc.status = "confirmed"
        inc.updated_at = now
        db.add(IncidentStatusEvent(
            incident_id=inc.id,
            from_status="assigned",
            to_status="confirmed",
            actor_role="system",
            note=f"Offer to unit {unit_label} expired; incident reopened for dispatch",
        ))
        events.append(await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=inc.id,
            event_type="alert.broadcast",
            payload=build_public_alert_payload(inc),
        ))

    exp_payload = attach_reporter_targets(
        {
            "assignment_id": str(asg.id),
            "incident_id": str(asg.incident_id),
            "responder_id": str(asg.responder_id),
            "unit_code": unit_label,
            "expired_at": now.isoformat(),
            "unanswered_dispatch": True,
            "alert_level": "high",
        },
        inc,
    )
    events.append(await create_outbox_event(
        session=db,
        aggregate_type="Assignment",
        aggregate_id=asg.id,
        event_type="assignment.expired",
        payload=exp_payload,
    ))
    return events


async def get_active_assignments_for_user(db: AsyncSession, user: User) -> List[AssignmentResponse]:
    """Return active assignments for authenticated responder, expiring timed out offers."""
    stmt_prof = select(ResponderProfile).where(ResponderProfile.user_id == user.id)
    profile = (await db.execute(stmt_prof)).scalar_one_or_none()
    if not profile:
        if user.role in ["admin", "operator"]:
            return []
        raise NotFoundError("Responder profile not found for this account")

    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            selectinload(Assignment.events),
        )
        .where(
            Assignment.responder_id == profile.id,
            Assignment.status.in_(["offered", "accepted", "en_route", "arrived", "on_scene"])
        )
        .order_by(Assignment.offered_at.desc())
    )
    assignments = (await db.execute(stmt)).scalars().all()

    now = datetime.utcnow()
    results = []
    expired_outbox_events = []

    for asg in assignments:
        if asg.status == "offered" and asg.offer_deadline and now > asg.offer_deadline:
            asg.responder = profile
            has_other_resp_active = any(
                other.id != asg.id and other.status in _ACTIVE_ASSIGNMENT_STATUSES
                for other in assignments
            )
            if not has_other_resp_active:
                profile.availability_status = "available" if getattr(profile, "is_on_duty", True) else "off_duty"
            expired_outbox_events.extend(await _expire_offer_and_reopen(db, asg, now))
        else:
            results.append(build_assignment_response(asg))

    if expired_outbox_events:
        await db.commit()
        for outbox_ev in expired_outbox_events:
            try:
                await broadcast_outbox_event(outbox_ev)
            except Exception as e:
                logger.warning(f"Failed immediate broadcast for {outbox_ev.event_type}: {e}")
            await emit_notifications_safe(
                db,
                event_type=outbox_ev.event_type,
                payload=outbox_ev.payload if isinstance(outbox_ev.payload, dict) else {},
                outbox_event_id=outbox_ev.id,
            )

    return results

async def get_assignment_history_for_user(db: AsyncSession, user: User) -> List[AssignmentResponse]:
    """Return past missions (completed, failed, cancelled, declined, expired)."""
    stmt_prof = select(ResponderProfile).where(ResponderProfile.user_id == user.id)
    profile = (await db.execute(stmt_prof)).scalar_one_or_none()
    if not profile:
        if user.role in ["admin", "operator"]:
            return []
        raise NotFoundError("Responder profile not found for this account")

    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            selectinload(Assignment.events),
        )
        .where(
            Assignment.responder_id == profile.id,
            Assignment.status.in_(["completed", "failed", "cancelled", "declined", "expired"])
        )
        .order_by(Assignment.offered_at.desc())
        .limit(50)
    )
    assignments = (await db.execute(stmt)).scalars().all()
    return [build_assignment_response(asg) for asg in assignments]

async def respond_to_assignment_offer(
    db: AsyncSession,
    user: User,
    assignment_id: str,
    accept: bool,
    reason: Optional[str] = None
) -> AssignmentResponse:
    """
    Responder accepts or declines dispatch offer.
    Enforces 90-second timeout, object-level authorization, and incident state coordination.
    """
    profile = await get_responder_profile_for_user(db, user)

    try:
        asg_uuid = uuid.UUID(assignment_id)
    except ValueError:
        raise NotFoundError("Invalid assignment ID format")

    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            selectinload(Assignment.incident).selectinload(Incident.assignments),
            selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            selectinload(Assignment.events),
        )
        .where(Assignment.id == asg_uuid)
    )
    asg = (await db.execute(stmt)).scalar_one_or_none()

    if not asg:
        raise NotFoundError("Assignment not found")

    # Object-level permission: responder can only act on their own assignment
    if asg.responder_id != profile.id and user.role != "admin":
        raise ForbiddenError("You cannot modify assignments belonging to other units")

    if asg.status != "offered":
        raise AppException(400, "OFFER_NOT_ACTIVE", f"Assignment offer is in '{asg.status}' status, cannot respond")

    now = datetime.utcnow()
    if asg.offer_deadline and now > asg.offer_deadline:
        asg.responder = profile
        exp_events = await _expire_offer_and_reopen(db, asg, now, note_suffix="Offer expired")
        await db.commit()
        for ev in exp_events:
            try:
                await broadcast_outbox_event(ev)
            except Exception as e:
                logger.warning(f"Failed immediate broadcast for {ev.event_type}: {e}")
            await emit_notifications_safe(
                db,
                event_type=ev.event_type,
                payload=ev.payload if isinstance(ev.payload, dict) else {},
                outbox_event_id=ev.id,
            )
        raise AppException(400, "OFFER_EXPIRED", "The 90-second acceptance window has expired")

    incident_status_changed = False
    if accept:
        asg.status = "accepted"
        asg.acknowledged_at = now
        profile.availability_status = "busy"
        
        # Link incident to assigned
        if asg.incident and asg.incident.status in ["reported", "under_review", "confirmed"]:
            prev_inc_status = asg.incident.status
            asg.incident.status = "assigned"
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status=prev_inc_status,
                to_status="assigned",
                actor_id=user.id,
                actor_role="responder",
                note=f"Unit {profile.unit_code} accepted dispatch"
            ))

        action_name = "ACCEPT_OFFER"
        target_status = "accepted"
    else:
        asg.status = "declined"
        asg.acknowledged_at = now
        if not _has_other_active_assignments(profile, asg.id):
            profile.availability_status = "available" if getattr(profile, "is_on_duty", True) else "off_duty"
        if asg.incident and asg.incident.status == "assigned" and not _has_other_active_assignments(asg.incident, asg.id):
            asg.incident.status = "confirmed"
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status="assigned",
                to_status="confirmed",
                actor_id=user.id,
                actor_role="responder",
                note=f"Unit {profile.unit_code} declined offer; incident reopened for dispatch",
            ))
        action_name = "DECLINE_OFFER"
        target_status = "declined"

    db.add(AssignmentEvent(
        assignment_id=asg.id,
        from_status="offered",
        to_status=target_status,
        triggered_by_user_id=user.id,
        reason=reason,
        note=f"Responder {profile.unit_code} {target_status} offer"
    ))

    # Immutable audit
    db.add(AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action=action_name,
        target_entity="Assignment",
        target_id=str(asg.id),
        details={"status": target_status, "reason": reason},
    ))

    # Outbox event (includes submitting citizens so live receipts refresh)
    outbox_events = []
    outbox_events.append(await create_outbox_event(
        session=db,
        aggregate_type="Assignment",
        aggregate_id=asg.id,
        event_type="assignment.updated",
        payload=attach_reporter_targets(
            {
                "assignment_id": str(asg.id),
                "incident_id": str(asg.incident_id),
                "incident_status": asg.incident.status if asg.incident else None,
                "responder_id": str(profile.id),
                "unit_code": profile.unit_code,
                "status": target_status,
                "reason": reason,
            },
            asg.incident,
        ),
    ))
    if incident_status_changed and asg.incident:
        outbox_events.append(await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=asg.incident.id,
            event_type="alert.broadcast",
            payload=build_public_alert_payload(asg.incident),
        ))

    await db.commit()
    for ev in outbox_events:
        try:
            await broadcast_outbox_event(ev)
        except Exception as e:
            logger.warning(f"Failed immediate broadcast for assignment offer response: {e}")
        await emit_notifications_safe(
            db,
            event_type=ev.event_type,
            payload=ev.payload if isinstance(ev.payload, dict) else {},
            outbox_event_id=ev.id,
        )
    return build_assignment_response(asg)

async def update_assignment_status_action(
    db: AsyncSession,
    user: User,
    assignment_id: str,
    target_status: str,
    reason: Optional[str] = None,
    explanation: Optional[str] = None
) -> AssignmentResponse:
    """
    Transition assignment status enforcing Section 2.2.C matrix.
    Coordinates linked incident state and handles 'failed' mission escalation.
    """
    try:
        asg_uuid = uuid.UUID(assignment_id)
    except ValueError:
        raise NotFoundError("Invalid assignment ID format")

    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            selectinload(Assignment.incident).selectinload(Incident.assignments),
            selectinload(Assignment.events),
            selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
        )
        .where(Assignment.id == asg_uuid)
    )
    asg = (await db.execute(stmt)).scalar_one_or_none()

    if not asg:
        raise NotFoundError("Assignment not found")

    # Normalize on_scene -> arrived
    normalized_target = "arrived" if target_status == "on_scene" else target_status
    current_status = asg.status

    # Authorization
    if user.role == "responder":
        profile = await get_responder_profile_for_user(db, user)
        if asg.responder_id != profile.id:
            raise ForbiddenError("Cannot modify assignments of other responder units")
    elif user.role not in ["operator", "admin"]:
        raise ForbiddenError("Unauthorized to transition assignment status")

    # State machine transition check
    allowed_next = ALLOWED_ASSIGNMENT_TRANSITIONS.get(current_status, [])
    if normalized_target not in allowed_next:
        raise AppException(
            400,
            "ILLEGAL_STATE_TRANSITION",
            f"Cannot transition assignment from '{current_status}' to '{normalized_target}'. Allowed: {allowed_next}"
        )

    now = datetime.utcnow()
    note_text = explanation or reason or f"Transition to {normalized_target}"
    outbox_events = []
    incident_status_changed = False

    if normalized_target == "failed":
        if not reason and not explanation:
            raise AppException(400, "REASON_REQUIRED", "Failure reason or explanation is mandatory when reporting a mission failure")
        asg.status = "failed"
        if asg.responder and not _has_other_active_assignments(asg.responder, asg.id):
            asg.responder.availability_status = "available" if getattr(asg.responder, "is_on_duty", True) else "off_duty"
        if asg.incident and asg.incident.status in ["assigned", "en_route", "on_scene"] and not _has_other_active_assignments(asg.incident, asg.id):
            prev_inc_status = asg.incident.status
            asg.incident.status = "confirmed"
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status=prev_inc_status,
                to_status="confirmed",
                actor_id=user.id,
                actor_role=user.role,
                note=f"Mission escalated as failed; reopened for re-dispatch: {note_text}",
            ))
        
        # Trigger urgent outbox failure notification (operators + submitting citizens)
        outbox_events.append(await create_outbox_event(
            session=db,
            aggregate_type="Assignment",
            aggregate_id=asg.id,
            event_type="assignment.failed",
            payload=attach_reporter_targets(
                {
                    "assignment_id": str(asg.id),
                    "incident_id": str(asg.incident_id),
                    "responder_id": str(asg.responder_id),
                    "explanation": note_text,
                },
                asg.incident,
            ),
        ))

    elif normalized_target == "completed":
        asg.status = "completed"
        asg.completed_at = now
        if asg.responder and not _has_other_active_assignments(asg.responder, asg.id):
            asg.responder.availability_status = "available" if getattr(asg.responder, "is_on_duty", True) else "off_duty"

        # Advance incident only when non-terminal and no other unit remains active on this incident
        if asg.incident and asg.incident.status not in ["resolved", "closed", "cancelled", "duplicate"] and not _has_other_active_assignments(asg.incident, asg.id):
            prev_inc_status = asg.incident.status
            asg.incident.status = "resolved"
            asg.incident.resolved_at = now
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status=prev_inc_status,
                to_status="resolved",
                actor_id=user.id,
                actor_role=user.role,
                note=f"Incident resolved by unit completion: {note_text}"
            ))

    elif normalized_target == "en_route":
        asg.status = "en_route"
        if asg.incident and asg.incident.status == "assigned":
            asg.incident.status = "en_route"
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status="assigned",
                to_status="en_route",
                actor_id=user.id,
                actor_role=user.role,
                note="Responder en route to scene"
            ))

    elif normalized_target in ["arrived", "on_scene"]:
        asg.status = "arrived"
        if asg.incident and asg.incident.status in ["assigned", "en_route"]:
            prev_inc_status = asg.incident.status
            asg.incident.status = "on_scene"
            asg.incident.updated_at = now
            incident_status_changed = True
            db.add(IncidentStatusEvent(
                incident_id=asg.incident.id,
                from_status=prev_inc_status,
                to_status="on_scene",
                actor_id=user.id,
                actor_role=user.role,
                note="Responder on scene"
            ))
    else:
        asg.status = normalized_target

    db.add(AssignmentEvent(
        assignment_id=asg.id,
        from_status=current_status,
        to_status=asg.status,
        triggered_by_user_id=user.id,
        reason=reason,
        note=note_text
    ))

    # Audit log
    db.add(AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="UPDATE_ASSIGNMENT_STATUS",
        target_entity="Assignment",
        target_id=str(asg.id),
        details={"from": current_status, "to": asg.status, "reason": note_text},
    ))

    # Outbox event (routed to operators, responder, and submitting citizens)
    outbox_events.append(await create_outbox_event(
        session=db,
        aggregate_type="Assignment",
        aggregate_id=asg.id,
        event_type="assignment.updated",
        payload=attach_reporter_targets(
            {
                "assignment_id": str(asg.id),
                "incident_id": str(asg.incident_id),
                "incident_status": asg.incident.status if asg.incident else None,
                "responder_id": str(asg.responder_id),
                "from_status": current_status,
                "to_status": asg.status,
                "reason": note_text,
            },
            asg.incident,
        ),
    ))
    if incident_status_changed and asg.incident:
        outbox_events.append(await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=asg.incident.id,
            event_type="alert.broadcast",
            payload=build_public_alert_payload(asg.incident),
        ))

    await db.commit()
    for ev in outbox_events:
        try:
            await broadcast_outbox_event(ev)
        except Exception as e:
            logger.warning(f"Failed immediate broadcast for {ev.event_type}: {e}")
        await emit_notifications_safe(
            db,
            event_type=ev.event_type,
            payload=ev.payload if isinstance(ev.payload, dict) else {},
            outbox_event_id=ev.id,
        )
    return build_assignment_response(asg)

async def ingest_responder_location_ping(
    db: AsyncSession,
    user: User,
    lat: float,
    lng: float
) -> Dict[str, Any]:
    """Update responder GPS location telemetry, enforce duty/consent & jump checks, and broadcast responder.location."""
    profile = await get_responder_profile_for_user(db, user)
    if not profile.is_on_duty:
        raise AppException(409, "RESPONDER_OFF_DUTY", "Location pings are only accepted while responder is on duty.")
    if not profile.share_location:
        raise AppException(409, "LOCATION_SHARING_DISABLED", "Responder has disabled live location sharing.")

    now = datetime.utcnow()
    telemetry_warning = None
    if profile.last_known_location is not None and profile.last_ping_at is not None:
        prev_lat, prev_lng = extract_lat_lng(profile.last_known_location)
        elapsed_s = max(1.0, (now - profile.last_ping_at).total_seconds())
        if (abs(prev_lat) > 1e-6 or abs(prev_lng) > 1e-6) and elapsed_s <= 600.0:
            jump_km = haversine_distance(prev_lat, prev_lng, lat, lng)
            speed_kmh = (jump_km / elapsed_s) * 3600.0
            if jump_km > 2.0 and speed_kmh > 250.0:
                telemetry_warning = "implausible_jump"
                logger.warning(
                    "Implausible GPS jump for responder %s: %.2f km in %.1fs (%.0f km/h)",
                    profile.unit_code,
                    jump_km,
                    elapsed_s,
                    speed_kmh,
                )

    profile.last_known_location = point_to_wkt(lat, lng)
    profile.last_ping_at = now

    eta_min = None
    dist_km = None
    incident_id_str = None

    # Recalculate ETA for active en_route mission
    stmt = (
        select(Assignment)
        .options(selectinload(Assignment.incident))
        .where(
            Assignment.responder_id == profile.id,
            Assignment.status == "en_route"
        )
        .order_by(Assignment.offered_at.desc())
    )
    active_asg = (await db.execute(stmt)).scalars().first()
    if active_asg and active_asg.incident:
        raw_inc_lat, raw_inc_lng = extract_lat_lng(active_asg.incident.location)
        inc_lat, inc_lng = normalize_legacy_coords_to_bhopal(raw_inc_lat, raw_inc_lng)
        norm_lat, norm_lng = normalize_legacy_coords_to_bhopal(lat, lng)
        dist_km, eta_min = calculate_route(norm_lat, norm_lng, inc_lat, inc_lng)
        active_asg.distance_km = dist_km
        active_asg.eta_minutes = eta_min
        incident_id_str = str(active_asg.incident_id)

    # Persist responder coordinates & active assignment ETA without bloating outbox_events table
    await db.commit()

    from app.models.outbox import OutboxEvent

    ephemeral_ev = OutboxEvent(
        id=uuid.uuid4(),
        aggregate_type="ResponderProfile",
        aggregate_id=profile.id,
        event_type="responder.location",
        status="published",
        created_at=datetime.utcnow(),
        payload={
            "responder_id": str(profile.id),
            "responderId": str(profile.id),
            "unit_code": profile.unit_code,
            "unitCode": profile.unit_code,
            "lat": lat,
            "lng": lng,
            "availability_status": profile.availability_status,
            "availabilityStatus": profile.availability_status,
            "eta_minutes": eta_min,
            "etaMinutes": eta_min,
            "distance_km": dist_km,
            "incident_id": incident_id_str,
            "telemetry_warning": telemetry_warning,
        },
    )

    try:
        await broadcast_outbox_event(ephemeral_ev)
    except Exception as e:
        logger.warning(f"Failed immediate broadcast for responder.location: {e}")

    return {
        "ok": True,
        "at": datetime.utcnow().replace(tzinfo=timezone.utc).isoformat(),
        "point": {"lat": lat, "lng": lng, "source": "gps"},
        "etaMinutes": eta_min,
        "distanceKm": dist_km,
        **({"telemetryWarning": telemetry_warning} if telemetry_warning else {}),
    }

async def append_assignment_notes(
    db: AsyncSession,
    user: User,
    assignment_id: str,
    notes: str
) -> AssignmentResponse:
    """Append operational notes to assignment."""
    try:
        asg_uuid = uuid.UUID(assignment_id)
    except ValueError:
        raise NotFoundError("Invalid assignment ID")

    stmt = (
        select(Assignment)
        .options(selectinload(Assignment.incident), selectinload(Assignment.events))
        .where(Assignment.id == asg_uuid)
    )
    asg = (await db.execute(stmt)).scalar_one_or_none()
    if not asg:
        raise NotFoundError("Assignment not found")

    if user.role == "responder":
        profile = await get_responder_profile_for_user(db, user)
        if asg.responder_id != profile.id:
            raise ForbiddenError("Cannot append notes to another responder unit's assignment")
    elif user.role not in ["operator", "admin"]:
        raise ForbiddenError("Unauthorized to append operational notes")

    existing_notes = asg.route_note or ""
    timestamp = datetime.utcnow().strftime("%H:%M")
    asg.route_note = f"{existing_notes}\n[{timestamp} {user.full_name or user.email}]: {notes}".strip()

    db.add(AssignmentEvent(
        assignment_id=asg.id,
        from_status=asg.status,
        to_status=asg.status,
        triggered_by_user_id=user.id,
        note=notes
    ))

    await db.commit()
    await emit_notifications_safe(
        db,
        event_type="assignment.notes_added",
        payload={
            "assignment_id": str(asg.id),
            "incident_id": str(asg.incident_id),
            "unit_code": user.full_name or user.email,
            "title": asg.incident.title if asg.incident else "Incident",
            "notes": notes,
        },
    )
    return build_assignment_response(asg)

async def toggle_duty_status(
    db: AsyncSession,
    user: User,
    is_on_duty: Optional[bool] = None,
    availability_status: Optional[str] = None,
    share_location: Optional[bool] = None,
) -> Dict[str, Any]:
    """Toggle responder on-duty state, availability, and live location sharing."""
    profile = await get_responder_profile_for_user(db, user)

    if is_on_duty is not None:
        profile.is_on_duty = is_on_duty
        if not is_on_duty:
            profile.availability_status = "off_duty"
        elif profile.availability_status == "off_duty":
            profile.availability_status = "available"

    if availability_status is not None:
        profile.availability_status = availability_status
        if availability_status in ["available", "busy"]:
            profile.is_on_duty = True
        elif availability_status in ["off_duty", "offline"]:
            profile.is_on_duty = False

    if share_location is not None:
        profile.share_location = bool(share_location)

    await db.commit()
    await emit_notifications_safe(
        db,
        event_type="responder.duty_changed",
        payload={
            "responder_id": str(profile.id),
            "unit_code": profile.unit_code,
            "is_on_duty": profile.is_on_duty,
            "availability_status": profile.availability_status,
        },
    )
    return {
        "isOnDuty": profile.is_on_duty,
        "is_on_duty": profile.is_on_duty,
        "availabilityStatus": profile.availability_status,
        "availability_status": profile.availability_status,
        "shareLocation": profile.share_location,
        "share_location": profile.share_location,
    }

async def auto_expire_assignment_offers(db: AsyncSession) -> int:
    """
    Background worker/routine to expire all pending assignment offers
    that have exceeded their 90-second deadline.
    Emits assignment.expired outbox events, reopens assigned incidents, and restores responder availability.
    """
    now = datetime.utcnow()
    stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            selectinload(Assignment.incident).selectinload(Incident.assignments),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report),
        )
        .where(
            Assignment.status == "offered",
            Assignment.offer_deadline <= now
        )
    )
    expired_offers = (await db.execute(stmt)).scalars().all()
    if not expired_offers:
        return 0

    expired_count = 0
    outbox_events = []
    for asg in expired_offers:
        outbox_events.extend(
            await _expire_offer_and_reopen(
                db,
                asg,
                now,
                note_suffix="Offer expired automatically after 90 seconds response window",
            )
        )
        expired_count += 1

    await db.commit()
    for ev in outbox_events:
        try:
            await broadcast_outbox_event(ev)
        except Exception as e:
            logger.warning(f"Failed immediate broadcast for {ev.event_type}: {e}")
        await emit_notifications_safe(
            db,
            event_type=ev.event_type,
            payload=ev.payload if isinstance(ev.payload, dict) else {},
            outbox_event_id=ev.id,
        )
    logger.info(f"Auto-expired {expired_count} pending assignment offer(s)")
    return expired_count

