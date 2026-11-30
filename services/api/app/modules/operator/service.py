import uuid
import random
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional, List, Dict, Any, Tuple
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, and_, or_, case
from sqlalchemy.orm import selectinload
from shapely.geometry import Point
from geoalchemy2.shape import to_shape, from_shape

from app.core.exceptions import AppException, NotFoundError, ForbiddenError
from app.core.outbox import create_outbox_event
from app.common.spatial import (
    haversine_distance,
    haversine_distance_meters,
    extract_lat_lng,
    normalize_legacy_coords_to_bhopal,
)
from app.routing.engine import calculate_route, calculate_route_async
from app.modules.realtime.publisher import (
    attach_reporter_targets,
    broadcast_outbox_event,
    build_public_alert_payload,
)
from app.modules.notifications import emit_notifications_safe
from app.models.entities import (
    Incident,
    IncidentReport,
    IncidentStatusEvent,
    Report,
    Assignment,
    AssignmentEvent,
    AuditLog,
    ResponderProfile,
    User,
)
from app.modules.citizen.service import build_report_response
from app.modules.operator.schemas import (
    IncidentResponse,
    IncidentDetailResponse,
    IncidentStatusEventResponse,
    DuplicatePairing,
    OperatorSettingsSchema,
)

logger = logging.getLogger("sentinelgrid.operator.service")

# State transition matrix defined in Section 2.2.B of Backend Build Pack
ALLOWED_INCIDENT_TRANSITIONS: Dict[str, List[str]] = {
    "reported": ["under_review", "cancelled", "duplicate", "unverified"],
    "under_review": ["confirmed", "unverified", "cancelled", "duplicate"],
    "confirmed": ["assigned", "under_review", "cancelled"],
    "assigned": ["en_route", "confirmed", "cancelled"],
    "en_route": ["on_scene", "assigned"],
    "on_scene": ["resolved", "en_route"],
    "resolved": ["closed", "under_review"],
    "unverified": ["under_review", "closed"],
    "cancelled": [],   # Terminal
    "duplicate": [],   # Terminal
    "closed": [],      # Terminal
}

# Cached operator preferences
_operator_settings = OperatorSettingsSchema()

def get_operator_settings() -> OperatorSettingsSchema:
    return _operator_settings

def update_operator_settings(new_settings: OperatorSettingsSchema) -> OperatorSettingsSchema:
    global _operator_settings
    _operator_settings = new_settings
    return _operator_settings

def build_incident_response(incident: Incident) -> IncidentResponse:
    """Transform Incident entity to schema matching frontend contract."""
    lat, lng = extract_lat_lng(incident.location)

    from sqlalchemy.orm import attributes
    state = attributes.instance_state(incident)
    loaded_links = state.dict.get("report_links")
    report_ids = [str(link.report_id) for link in loaded_links] if loaded_links else []

    created_iso = incident.created_at.replace(tzinfo=timezone.utc).isoformat() if incident.created_at else datetime.now(timezone.utc).isoformat()
    updated_iso = incident.updated_at.replace(tzinfo=timezone.utc).isoformat() if incident.updated_at else created_iso

    loc_unknown = (
        (abs(lat) < 1e-6 and abs(lng) < 1e-6)
        or (incident.location_label or "").startswith("LOCATION UNKNOWN")
    )
    return IncidentResponse(
        id=str(incident.id),
        publicCode=incident.public_code,
        public_code=incident.public_code,
        category=incident.category,
        urgency=incident.urgency,
        status=incident.status,
        title=incident.title,
        location={"lat": lat, "lng": lng, "source": "unknown" if loc_unknown else "manual_map", "locationUnknown": loc_unknown},
        locationLabel=incident.location_label or "Campus Incident Location",
        location_label=incident.location_label or "Campus Incident Location",
        reportIds=report_ids,
        report_ids=report_ids,
        createdAt=created_iso,
        created_at=created_iso,
        updatedAt=updated_iso,
        updated_at=updated_iso,
        evidenceLabel=incident.evidence_label,
        evidence_label=incident.evidence_label,
        hidePreciseLocationFromPublic=incident.hide_precise_location,
        hide_precise_location=incident.hide_precise_location,
        synthetic=False,
    )

def build_incident_detail_response(incident: Incident) -> IncidentDetailResponse:
    """Build comprehensive workspace view for operator detail inspection."""
    incident_resp = build_incident_response(incident)

    from sqlalchemy.orm import attributes
    state = attributes.instance_state(incident)
    linked_reports = []
    loaded_links = state.dict.get("report_links")
    text_assessment = None
    voice_assessment = None
    vision_assessment = None
    duplicates_list = []

    if loaded_links:
        sorted_links = sorted(
            [l for l in loaded_links if getattr(l, "report", None) is not None],
            key=lambda l: l.report.created_at or datetime.min,
            reverse=True
        )
        for link in sorted_links:
            rep = link.report
            linked_reports.append(build_report_response(rep))
            rep_state = attributes.instance_state(rep)
            loaded_ass = rep_state.dict.get("ai_assessments")
            if loaded_ass:
                sorted_ass = sorted(
                    loaded_ass,
                    key=lambda a: getattr(a, "created_at", None) or datetime.min,
                    reverse=True,
                )
                for ass in sorted_ass:
                    if ass.pipeline_type == "text_classifier" and isinstance(ass.raw_output, dict) and "suggestedCategory" in ass.raw_output and not text_assessment:
                        text_assessment = ass.raw_output
                    elif ass.pipeline_type == "voice_transcription" and isinstance(ass.raw_output, dict) and "transcript" in ass.raw_output and not voice_assessment:
                        voice_assessment = ass.raw_output
                    elif ass.pipeline_type == "vision_fire_smoke" and isinstance(ass.raw_output, dict) and "finding" in ass.raw_output and not vision_assessment:
                        vision_assessment = ass.raw_output
                    elif ass.pipeline_type == "duplicate_matching" and isinstance(ass.raw_output, dict) and not duplicates_list:
                        duplicates_list = ass.raw_output.get("candidates", [])


    timeline = []
    if incident.status_events:
        for ev in sorted(incident.status_events, key=lambda x: x.created_at):
            timeline.append(
                IncidentStatusEventResponse(
                    id=str(ev.id),
                    incidentId=str(ev.incident_id),
                    incident_id=str(ev.incident_id),
                    fromStatus=ev.from_status,
                    from_status=ev.from_status,
                    toStatus=ev.to_status,
                    to_status=ev.to_status,
                    at=ev.created_at.replace(tzinfo=timezone.utc).isoformat() if ev.created_at else datetime.now(timezone.utc).isoformat(),
                    actorRole=ev.actor_role,
                    actor_role=ev.actor_role,
                    note=ev.note,
                )
            )

    assignments_list = []
    if incident.assignments:
        for asg in incident.assignments:
            assignments_list.append({
                "id": str(asg.id),
                "incidentId": str(asg.incident_id),
                "responderId": str(asg.responder_id),
                "status": asg.status,
                "offeredAt": asg.offered_at.isoformat() if asg.offered_at else None,
                "acceptedAt": (
                    asg.acknowledged_at.isoformat()
                    if asg.acknowledged_at and asg.status != "declined"
                    else None
                ),
                "completedAt": asg.completed_at.isoformat() if asg.completed_at else None,
                "etaMinutes": asg.eta_minutes,
                "distanceKm": asg.distance_km,
            })

    corroborating_visual = (
        vision_assessment.get("finding") == "possible_fire_smoke_evidence"
        if vision_assessment is not None
        else False
    )

    evidence_data = {
        "linkedReports": len(incident.report_links) if incident.report_links else 0,
        "temporalConsistency": "aligned",
        "locationConsistency": "aligned",
        "reusedMediaFlag": False,
        "corroboratingVisual": corroborating_visual,
        "missing": [],
        "conflicting": [],
        "duplicates": duplicates_list,
    }

    if text_assessment:
        evidence_data["text"] = text_assessment
    else:
        evidence_data["text"] = {
            "suggestedCategory": incident.category,
            "suggestedUrgency": incident.urgency,
            "modelScore": 0.0,
            "scoreMeaning": "Relative classifier score, not probability the incident is real.",
            "reviewRequired": True,
            "explanation": f"Incident categorized as {incident.category}; AI text triage pending.",
            "modelVersion": "pending-ai-triage",
        }
    if voice_assessment:
        evidence_data["voice"] = voice_assessment
    if vision_assessment:
        evidence_data["vision"] = vision_assessment

    return IncidentDetailResponse(
        incident=incident_resp,
        linkedReports=linked_reports,
        linked_reports=linked_reports,
        evidence=evidence_data,
        assignments=assignments_list,
        timeline=timeline,
    )

# --- 150m Spatial Auto-Clustering ---

_URGENCY_RANK = {"low": 1, "medium": 2, "high": 3, "critical": 4}
_TERMINAL_INCIDENT_STATUSES = {"resolved", "closed", "cancelled", "duplicate"}
_ACTIVE_ASG_STATUSES = {"offered", "accepted", "en_route", "arrived", "on_scene"}


async def _reconcile_assignments_for_incident_transition(
    db: AsyncSession,
    incident: Incident,
    to_status: str,
    actor_id: Optional[uuid.UUID],
    note_text: str,
    now: datetime,
) -> List[Any]:
    """Cancel or complete active assignments when an incident enters a terminal status."""
    if to_status not in _TERMINAL_INCIDENT_STATUSES:
        return []

    from sqlalchemy.orm import attributes
    from app.modules.responder.service import _has_other_active_assignments

    try:
        loaded_asgs = attributes.instance_state(incident).dict.get("assignments")
    except Exception:
        loaded_asgs = getattr(incident, "assignments", None)
    if not loaded_asgs:
        return []

    outbox_events: List[Any] = []
    target_asg_status = "completed" if to_status in {"resolved", "closed"} else "cancelled"

    for asg in loaded_asgs:
        if getattr(asg, "status", None) not in _ACTIVE_ASG_STATUSES:
            continue
        prev_asg_status = asg.status
        asg.status = target_asg_status
        if target_asg_status == "completed":
            asg.completed_at = now
        db.add(
            AssignmentEvent(
                assignment_id=asg.id,
                from_status=prev_asg_status,
                to_status=target_asg_status,
                triggered_by_user_id=actor_id,
                reason=note_text,
                note=f"Incident transitioned to {to_status}: {note_text}",
            )
        )
        responder = getattr(asg, "responder", None)
        if responder and responder.availability_status == "busy" and not _has_other_active_assignments(responder, asg.id):
            responder.availability_status = "available" if getattr(responder, "is_on_duty", True) else "off_duty"

        outbox_events.append(
            await create_outbox_event(
                session=db,
                aggregate_type="Assignment",
                aggregate_id=asg.id,
                event_type="assignment.updated",
                payload=attach_reporter_targets(
                    {
                        "assignment_id": str(asg.id),
                        "incident_id": str(incident.id),
                        "incident_status": to_status,
                        "responder_id": str(asg.responder_id),
                        "from_status": prev_asg_status,
                        "to_status": target_asg_status,
                        "reason": note_text,
                    },
                    incident,
                ),
            )
        )
    return outbox_events


async def cluster_report_to_incident(
    db: AsyncSession,
    report: Report,
    radius_meters: float = 150.0,
    window_minutes: int = 10,
    location_source: str = "gps",
) -> Incident:
    """
    Search pre-dispatch active incidents within radius (150m) and 10-min window,
    requiring compatible category, picking the nearest candidate under row lock,
    escalating urgency, and flushing without committing so caller commits atomically.
    """
    link_check = await db.scalar(select(IncidentReport.incident_id).where(IncidentReport.report_id == report.id))
    if link_check:
        inc = await db.get(Incident, link_check)
        if inc:
            return inc

    r_lat, r_lng = extract_lat_lng(report.location)
    loc_unknown = (
        location_source == "unknown"
        or (report.location_label or "").startswith("LOCATION UNKNOWN")
        or (abs(r_lat) < 1e-6 and abs(r_lng) < 1e-6)
    )

    matched_incident = None
    best_dist = float("inf")
    is_critical_or_sos = (
        report.channel == "sos"
        or report.category == "personal_safety"
        or report.urgency == "critical"
    )
    if not loc_unknown and report.category != "personal_safety":
        cutoff_time = datetime.utcnow() - timedelta(minutes=window_minutes)
        stmt = (
            select(Incident)
            .options(selectinload(Incident.report_links))
            .where(
                Incident.status.in_(["reported", "under_review", "confirmed"]),
                Incident.category == report.category,
                Incident.created_at >= cutoff_time,
            )
            .with_for_update()
        )
        res = await db.execute(stmt)
        active_incidents = res.scalars().all()

        for candidate in active_incidents:
            if candidate.category != report.category:
                continue
            cand_lat, cand_lng = extract_lat_lng(candidate.location)
            if (candidate.location_label or "").startswith("LOCATION UNKNOWN") or (abs(cand_lat) < 1e-6 and abs(cand_lng) < 1e-6):
                continue
            if is_critical_or_sos and candidate.urgency != "critical":
                continue
            dist_meters = haversine_distance_meters(r_lat, r_lng, cand_lat, cand_lng)
            if dist_meters <= radius_meters and dist_meters < best_dist:
                best_dist = dist_meters
                matched_incident = candidate

    if matched_incident:
        link = IncidentReport(
            incident_id=matched_incident.id,
            report_id=report.id,
            link_reason=f"Spatial auto-clustering ({int(best_dist)}m, same category)",
        )
        db.add(link)
        if _URGENCY_RANK.get(report.urgency, 0) > _URGENCY_RANK.get(matched_incident.urgency, 0):
            matched_incident.urgency = report.urgency
        matched_incident.updated_at = datetime.utcnow()
        await db.flush()
        return matched_incident

    # Generate collision-resistant publicCode
    prefix = "SOS" if report.channel == "sos" else "INC"
    code = f"{prefix}-{uuid.uuid4().hex[:6].upper()}"

    title = (
        f"Incident {code} · LOCATION UNKNOWN — Call Citizen"
        if loc_unknown
        else f"Incident {code} · {report.category.replace('_', ' ').title()}"
    )
    new_incident = Incident(
        public_code=code,
        title=title,
        category=report.category,
        urgency=report.urgency,
        status="reported",
        evidence_label="unverified",
        location=report.location,
        location_label=(
            "LOCATION UNKNOWN — Call Citizen"
            if loc_unknown
            else (report.location_label or "Campus Area")
        ),
        operator_notes=(
            "Report received without GPS coordinates. Call citizen immediately to verify location."
            if loc_unknown
            else None
        ),
    )
    db.add(new_incident)
    await db.flush()

    link = IncidentReport(
        incident_id=new_incident.id,
        report_id=report.id,
        link_reason="Primary incident origin report"
    )
    db.add(link)

    event = IncidentStatusEvent(
        incident_id=new_incident.id,
        from_status=None,
        to_status="reported",
        actor_role="system",
        note="Incident initiated via report ingestion"
    )
    db.add(event)
    await db.flush()
    return new_incident

# --- State Machine Enforcement ---

async def advance_incident_state(
    db: AsyncSession,
    user: User,
    incident_id: str,
    to_status: str,
    reason: Optional[str] = None
) -> Incident:
    """
    Advance incident state machine.
    Strictly enforce the transition matrix from Section 2.2.B.
    Reject illegal jumps (e.g. resolved -> en_route, closed -> under_review) with HTTP 400.
    """
    try:
        inc_uuid = uuid.UUID(incident_id)
    except ValueError:
        raise NotFoundError("Invalid incident ID format")

    stmt = (
        select(Incident)
        .options(
            selectinload(Incident.report_links).selectinload(IncidentReport.report),
            selectinload(Incident.assignments).selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            selectinload(Incident.status_events),
        )
        .where(Incident.id == inc_uuid)
    )
    res = await db.execute(stmt)
    incident = res.scalar_one_or_none()

    if not incident:
        raise NotFoundError(f"Incident '{incident_id}' not found")

    allowed_next = ALLOWED_INCIDENT_TRANSITIONS.get(incident.status, [])
    if to_status not in allowed_next:
        raise AppException(
            code="ILLEGAL_STATE_TRANSITION",
            message=f"Illegal transition from '{incident.status}' to '{to_status}'. Allowed transitions: {allowed_next}",
            status_code=400,
        )

    now = datetime.utcnow()
    from_status = incident.status
    incident.status = to_status
    incident.updated_at = now

    if to_status == "resolved":
        incident.resolved_at = now
    elif to_status == "confirmed":
        incident.evidence_label = "confirmed_by_operator"

    note_text = reason or f"State transitioned to {to_status} by operator {user.email}"
    status_event = IncidentStatusEvent(
        incident_id=incident.id,
        from_status=from_status,
        to_status=to_status,
        actor_id=user.id,
        actor_role=user.role,
        note=note_text,
    )
    db.add(status_event)

    # Immutable audit log
    audit = AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="UPDATE_INCIDENT_STATE",
        target_entity="Incident",
        target_id=str(incident.id),
        details={"from": from_status, "to": to_status, "reason": note_text},
    )
    db.add(audit)

    # Reconcile active assignments and responder availability when incident reaches terminal state
    outbox_batch = await _reconcile_assignments_for_incident_transition(
        db=db,
        incident=incident,
        to_status=to_status,
        actor_id=user.id,
        note_text=note_text,
        now=now,
    )

    # Transactional outbox events (operators + linked reporters + active responders + public alert status)
    inc_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=incident.id,
        event_type="incident.updated",
        payload=attach_reporter_targets(
            {
                "incident_id": str(incident.id),
                "public_code": incident.public_code,
                "title": incident.title,
                "location_label": incident.location_label,
                "from_status": from_status,
                "to_status": to_status,
                "reason": note_text,
            },
            incident,
        ),
    )
    alert_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=incident.id,
        event_type="alert.broadcast",
        payload=build_public_alert_payload(incident),
    )
    outbox_batch.extend([inc_ev, alert_ev])
    await db.commit()
    for ev in outbox_batch:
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
    refetch = (
        select(Incident)
        .options(selectinload(Incident.report_links), selectinload(Incident.status_events))
        .where(Incident.id == incident.id)
    )
    return (await db.execute(refetch)).scalar_one()

# --- Merge & Split Actions ---

async def merge_reports_action(
    db: AsyncSession,
    user: User,
    target_incident_id: str,
    report_ids: List[str],
    reason: str
) -> Incident:
    """
    Merge multiple reports into one incident with mandatory reason.
    Retains all evidence and writes immutable audit log.
    """
    try:
        target_uuid = uuid.UUID(target_incident_id)
    except ValueError:
        raise NotFoundError("Invalid target incident ID")

    stmt = (
        select(Incident)
        .options(
            selectinload(Incident.report_links).selectinload(IncidentReport.report),
            selectinload(Incident.assignments),
            selectinload(Incident.status_events),
        )
        .where(Incident.id == target_uuid)
    )
    res = await db.execute(stmt)
    target_incident = res.scalar_one_or_none()

    if not target_incident:
        raise NotFoundError("Target incident not found")
    if target_incident.status in _TERMINAL_INCIDENT_STATUSES:
        raise AppException(
            409,
            "INCIDENT_TERMINAL",
            f"Cannot merge reports into terminal incident '{target_incident.public_code}' ({target_incident.status})",
        )

    now = datetime.utcnow()
    linked_count = 0
    invalid_ids: List[str] = []
    source_incident_ids: set[uuid.UUID] = set()
    for rep_id_str in report_ids:
        try:
            rep_uuid = uuid.UUID(rep_id_str)
        except ValueError:
            invalid_ids.append(rep_id_str)
            continue

        # Check if report exists
        rep_check = await db.get(Report, rep_uuid)
        if not rep_check:
            invalid_ids.append(rep_id_str)
            continue

        # Remove previous links to other incidents
        del_stmt = select(IncidentReport).where(IncidentReport.report_id == rep_uuid)
        existing_links = (await db.execute(del_stmt)).scalars().all()
        for link in existing_links:
            if link.incident_id != target_incident.id:
                source_incident_ids.add(link.incident_id)
            await db.delete(link)

        # Create link to target incident
        new_link = IncidentReport(
            incident=target_incident,
            incident_id=target_incident.id,
            report=rep_check,
            report_id=rep_uuid,
            linked_by_user_id=user.id,
            link_reason=f"Merged by {user.email}: {reason}",
        )
        db.add(new_link)
        if new_link not in target_incident.report_links:
            target_incident.report_links.append(new_link)
        if _URGENCY_RANK.get(rep_check.urgency, 0) > _URGENCY_RANK.get(target_incident.urgency, 0):
            target_incident.urgency = rep_check.urgency
        linked_count += 1

    if invalid_ids:
        raise AppException(
            400,
            "INVALID_REPORT_IDS",
            f"Invalid or nonexistent report ID(s): {', '.join(invalid_ids)}",
        )

    target_incident.updated_at = now
    outbox_batch: List[Any] = []

    # Auto-close emptied source incidents as 'duplicate' so no ghost dispatch remains
    if source_incident_ids:
        await db.flush()
        src_stmt = (
            select(Incident)
            .options(
                selectinload(Incident.report_links),
                selectinload(Incident.assignments).selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            )
            .where(Incident.id.in_(list(source_incident_ids)))
        )
        src_incidents = (await db.execute(src_stmt)).scalars().all()
        for src_inc in src_incidents:
            remaining = [l for l in (src_inc.report_links or []) if l.incident_id == src_inc.id]
            if not remaining and src_inc.status not in _TERMINAL_INCIDENT_STATUSES:
                prev_src_status = src_inc.status
                src_inc.status = "duplicate"
                src_inc.updated_at = now
                merge_note = f"All reports merged into {target_incident.public_code}: {reason}"
                db.add(
                    IncidentStatusEvent(
                        incident_id=src_inc.id,
                        from_status=prev_src_status,
                        to_status="duplicate",
                        actor_id=user.id,
                        actor_role=user.role,
                        note=merge_note,
                    )
                )
                outbox_batch.extend(
                    await _reconcile_assignments_for_incident_transition(
                        db=db,
                        incident=src_inc,
                        to_status="duplicate",
                        actor_id=user.id,
                        note_text=merge_note,
                        now=now,
                    )
                )
                outbox_batch.append(
                    await create_outbox_event(
                        session=db,
                        aggregate_type="Incident",
                        aggregate_id=src_inc.id,
                        event_type="incident.updated",
                        payload=attach_reporter_targets(
                            {
                                "incident_id": str(src_inc.id),
                                "public_code": src_inc.public_code,
                                "from_status": prev_src_status,
                                "to_status": "duplicate",
                                "reason": merge_note,
                            },
                            src_inc,
                        ),
                    )
                )

    # Immutable audit trail
    audit = AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="MERGE_REPORTS",
        target_entity="Incident",
        target_id=str(target_incident.id),
        details={"target_incident": target_incident.public_code, "report_ids": report_ids, "reason": reason},
    )
    db.add(audit)

    merge_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=target_incident.id,
        event_type="incident.merged",
        payload=attach_reporter_targets(
            {
                "incident_id": str(target_incident.id),
                "merged_reports_count": linked_count,
                "reason": reason,
            },
            target_incident,
        ),
    )
    alert_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=target_incident.id,
        event_type="alert.broadcast",
        payload=build_public_alert_payload(target_incident),
    )
    outbox_batch.extend([merge_ev, alert_ev])
    await db.commit()
    for ev in outbox_batch:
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
    return target_incident

async def split_report_action(
    db: AsyncSession,
    user: User,
    report_id: str,
    reason: str
) -> Incident:
    """
    Detach an incorrectly grouped report into a separate incident with audit log.
    """
    try:
        rep_uuid = uuid.UUID(report_id)
    except ValueError:
        raise NotFoundError("Invalid report ID")

    rep_stmt = select(Report).where(Report.id == rep_uuid)
    report = (await db.execute(rep_stmt)).scalar_one_or_none()

    if not report:
        raise NotFoundError("Report not found")

    # Remove old incident link
    del_stmt = select(IncidentReport).where(IncidentReport.report_id == rep_uuid)
    old_links = (await db.execute(del_stmt)).scalars().all()
    old_inc_uuids = {link.incident_id for link in old_links if link.incident_id}
    old_inc_id = str(old_links[0].incident_id) if old_links else None
    for link in old_links:
        await db.delete(link)

    # Create new Incident (collision-free code)
    code = f"SPL-{uuid.uuid4().hex[:6].upper()}"

    title = f"Incident {code} · {report.category.replace('_', ' ').title()}"
    new_inc = Incident(
        public_code=code,
        title=title,
        category=report.category,
        urgency=report.urgency,
        status="reported",
        evidence_label="unverified",
        location=report.location,
        location_label=report.location_label or "Split Location",
        operator_notes=f"Split from incident {old_inc_id} by {user.email}: {reason}",
    )
    db.add(new_inc)
    await db.flush()

    new_link = IncidentReport(
        incident_id=new_inc.id,
        report_id=report.id,
        linked_by_user_id=user.id,
        link_reason=f"Split by {user.email}: {reason}",
    )
    db.add(new_link)

    # Status event for new incident
    event = IncidentStatusEvent(
        incident_id=new_inc.id,
        from_status=None,
        to_status="reported",
        actor_id=user.id,
        actor_role=user.role,
        note=f"Split from prior incident: {reason}"
    )
    db.add(event)

    # Immutable audit log
    audit = AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="SPLIT_REPORT",
        target_entity="Report",
        target_id=str(report.id),
        details={"old_incident_id": old_inc_id, "new_incident_id": str(new_inc.id), "reason": reason},
    )
    db.add(audit)

    split_payload: Dict[str, Any] = {
        "incident_id": str(new_inc.id),
        "old_incident_id": old_inc_id,
        "new_incident_id": str(new_inc.id),
        "report_id": str(report.id),
        "reason": reason,
    }
    if report.reporter_id:
        split_payload["reporter_id"] = str(report.reporter_id)

    split_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=new_inc.id,
        event_type="incident.split",
        payload=split_payload,
    )
    alert_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=new_inc.id,
        event_type="alert.broadcast",
        payload=build_public_alert_payload(new_inc),
    )
    outbox_batch: List[Any] = [split_ev, alert_ev]
    if old_inc_uuids:
        await db.flush()
        now = datetime.utcnow()
        src_stmt = (
            select(Incident)
            .options(
                selectinload(Incident.report_links),
                selectinload(Incident.assignments).selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            )
            .where(Incident.id.in_(list(old_inc_uuids)))
        )
        old_incidents = (await db.execute(src_stmt)).scalars().all()
        for old_inc in old_incidents:
            if not old_inc.report_links and old_inc.status not in _TERMINAL_INCIDENT_STATUSES:
                prev_old = old_inc.status
                old_inc.status = "closed"
                old_inc.updated_at = now
                split_note = f"Last report split into incident {new_inc.public_code}: {reason}"
                db.add(
                    IncidentStatusEvent(
                        incident_id=old_inc.id,
                        from_status=prev_old,
                        to_status="closed",
                        actor_id=user.id,
                        actor_role=user.role,
                        note=split_note,
                    )
                )
                outbox_batch.extend(
                    await _reconcile_assignments_for_incident_transition(
                        db=db,
                        incident=old_inc,
                        to_status="closed",
                        actor_id=user.id,
                        note_text=split_note,
                        now=now,
                    )
                )
                outbox_batch.append(
                    await create_outbox_event(
                        session=db,
                        aggregate_type="Incident",
                        aggregate_id=old_inc.id,
                        event_type="incident.updated",
                        payload=attach_reporter_targets(
                            {
                                "incident_id": str(old_inc.id),
                                "public_code": old_inc.public_code,
                                "from_status": prev_old,
                                "to_status": "closed",
                                "reason": split_note,
                            },
                            old_inc,
                        ),
                    )
                )

    await db.commit()
    for ev in outbox_batch:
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

    refetch = (
        select(Incident)
        .options(selectinload(Incident.report_links), selectinload(Incident.status_events))
        .where(Incident.id == new_inc.id)
    )
    return (await db.execute(refetch)).scalar_one()

async def override_ai_assessment_action(
    db: AsyncSession,
    user: User,
    incident_id: str,
    category: Optional[str],
    urgency: Optional[str],
    reason: str
) -> Incident:
    """Override AI classification with human operator authority."""
    try:
        inc_uuid = uuid.UUID(incident_id)
    except ValueError:
        raise NotFoundError("Invalid incident ID")

    stmt = (
        select(Incident)
        .options(
            selectinload(Incident.report_links).selectinload(IncidentReport.report),
            selectinload(Incident.assignments).selectinload(Assignment.responder).selectinload(ResponderProfile.assignments),
            selectinload(Incident.status_events),
        )
        .where(Incident.id == inc_uuid)
    )
    incident = (await db.execute(stmt)).scalar_one_or_none()
    if not incident:
        raise NotFoundError("Incident not found")

    old_cat = incident.category
    old_urg = incident.urgency

    if category:
        incident.category = category
    if urgency:
        incident.urgency = urgency

    incident.evidence_label = "confirmed_by_operator"
    incident.updated_at = datetime.utcnow()

    audit = AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="OVERRIDE_AI",
        target_entity="Incident",
        target_id=str(incident.id),
        details={
            "old_category": old_cat,
            "new_category": incident.category,
            "old_urgency": old_urg,
            "new_urgency": incident.urgency,
            "reason": reason,
        },
    )
    db.add(audit)
    inc_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=incident.id,
        event_type="incident.updated",
        payload=attach_reporter_targets(
            {
                "incident_id": str(incident.id),
                "public_code": incident.public_code,
                "category": incident.category,
                "urgency": incident.urgency,
                "reason": reason,
            },
            incident,
        ),
    )
    public_type = (
        "incident.critical_alert"
        if incident.urgency == "critical" and old_urg != "critical"
        else "alert.broadcast"
    )
    alert_ev = await create_outbox_event(
        session=db,
        aggregate_type="Incident",
        aggregate_id=incident.id,
        event_type=public_type,
        payload=build_public_alert_payload(incident),
    )
    await db.commit()
    for ev in (inc_ev, alert_ev):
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
    refetch = (
        select(Incident)
        .options(selectinload(Incident.report_links), selectinload(Incident.status_events))
        .where(Incident.id == incident.id)
    )
    return (await db.execute(refetch)).scalar_one()

# --- Queues & Roster ---

async def get_report_triage_queue(db: AsyncSession) -> List[Any]:
    """Return unreviewed reports waiting for human triage."""
    stmt = (
        select(Report)
        .options(selectinload(Report.media_assets), selectinload(Report.incident_links))
        .where(Report.processing_state.in_(["received", "queued_for_ai"]))
        .order_by(Report.created_at.desc())
    )
    res = await db.execute(stmt)
    reports = res.scalars().all()
    return [build_report_response(r) for r in reports]

async def get_active_incidents_list(
    db: AsyncSession,
    status_filter: Optional[str] = None,
    category_filter: Optional[str] = None,
    urgency_filter: Optional[str] = None,
) -> List[IncidentResponse]:
    """
    Return active incidents sorted by urgency priority
    (critical > high > medium > low), then created_at DESC.
    """
    urgency_order = case(
        (Incident.urgency == "critical", 1),
        (Incident.urgency == "high", 2),
        (Incident.urgency == "medium", 3),
        (Incident.urgency == "low", 4),
        else_=5
    )

    query = select(Incident).options(selectinload(Incident.report_links))

    if status_filter:
        query = query.where(Incident.status == status_filter)
    else:
        query = query.where(Incident.status.notin_(["closed", "duplicate", "cancelled"]))

    if category_filter:
        query = query.where(Incident.category == category_filter)

    if urgency_filter:
        query = query.where(Incident.urgency == urgency_filter)

    query = query.order_by(urgency_order, Incident.created_at.desc())
    res = await db.execute(query)
    incidents = res.scalars().all()
    return [build_incident_response(inc) for inc in incidents]

async def get_incident_detail(db: AsyncSession, incident_id: str) -> IncidentDetailResponse:
    try:
        inc_uuid = uuid.UUID(incident_id)
        stmt = (
            select(Incident)
            .options(
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
                selectinload(Incident.assignments),
                selectinload(Incident.status_events),
            )
            .where(Incident.id == inc_uuid)
        )
    except ValueError:
        # Search by publicCode if not UUID
        stmt = (
            select(Incident)
            .options(
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
                selectinload(Incident.assignments),
                selectinload(Incident.status_events),
            )
            .where(Incident.public_code == incident_id)
        )

    res = await db.execute(stmt)
    incident = res.scalar_one_or_none()

    if not incident:
        raise NotFoundError(f"Incident '{incident_id}' not found")

    return build_incident_detail_response(incident)

async def get_responders_roster(db: AsyncSession) -> List[Dict[str, Any]]:
    """Return available and on-duty field responders with telemetry coordinates."""
    stmt = (
        select(ResponderProfile)
        .options(selectinload(ResponderProfile.user))
        .where(ResponderProfile.is_approved == True)
        .order_by(ResponderProfile.is_on_duty.desc(), ResponderProfile.unit_code.asc())
    )
    res = await db.execute(stmt)
    profiles = res.scalars().all()

    roster = []
    for p in profiles:
        loc = None
        if p.last_known_location is not None:
            pt_lat, pt_lng = extract_lat_lng(p.last_known_location)
            loc = {"lat": pt_lat, "lng": pt_lng, "source": "gps"}

        roster.append({
            "id": str(p.id),
            "unitCode": p.unit_code,
            "unit_code": p.unit_code,
            "displayName": p.display_name or (p.user.full_name if p.user else p.unit_code),
            "display_name": p.display_name or (p.user.full_name if p.user else p.unit_code),
            "responderType": p.responder_type,
            "responder_type": p.responder_type,
            "capabilities": p.capabilities or [],
            "isOnDuty": p.is_on_duty,
            "is_on_duty": p.is_on_duty,
            "availabilityStatus": p.availability_status,
            "availability_status": p.availability_status,
            "location": loc,
            "lastLocation": loc,
            "shareLocation": bool(p.share_location) if p.share_location is not None else True,
            "share_location": bool(p.share_location) if p.share_location is not None else True,
            "lastPingAt": p.last_ping_at.replace(tzinfo=timezone.utc).isoformat() if p.last_ping_at else None,
            "last_ping_at": p.last_ping_at.replace(tzinfo=timezone.utc).isoformat() if p.last_ping_at else None,
            "isApproved": p.is_approved,
            "is_approved": p.is_approved,
        })
    return roster

async def get_suspected_duplicates(db: AsyncSession) -> List[DuplicatePairing]:
    """Find active incident pairs within 300m for candidate merge recommendations."""
    from app.ai.adapters.duplicate_matcher import DuplicateMatcherAdapter, _extract_incident_text

    stmt = (
        select(Incident)
        .where(Incident.status.notin_(["closed", "duplicate", "cancelled"]))
        .order_by(Incident.created_at.desc())
        .limit(30)
    )
    incidents = (await db.execute(stmt)).scalars().all()
    matcher = DuplicateMatcherAdapter()
    coords = [extract_lat_lng(inc.location) for inc in incidents]
    texts = [_extract_incident_text(inc) for inc in incidents]

    pairings: List[DuplicatePairing] = []
    for i in range(len(incidents)):
        for j in range(i + 1, len(incidents)):
            inc_a = incidents[i]
            inc_b = incidents[j]
            lat_a, lng_a = coords[i]
            lat_b, lng_b = coords[j]

            dist_m = haversine_distance_meters(lat_a, lng_a, lat_b, lng_b)
            if dist_m <= 300.0:
                score, signals, rec = await matcher.score_incident_pair(
                    dist_m=dist_m,
                    cat_a=inc_a.category,
                    cat_b=inc_b.category,
                    text_a=texts[i],
                    text_b=texts[j],
                )
                pairings.append(
                    DuplicatePairing(
                        incidentIdA=inc_a.public_code,
                        incidentIdB=inc_b.public_code,
                        incident_id_a=inc_a.public_code,
                        incident_id_b=inc_b.public_code,
                        score=score,
                        signals=signals,
                        recommendation=rec,
                    )
                )

    pairings.sort(key=lambda item: item.score, reverse=True)
    return pairings

# --- Dispatch Recommendations & Operator Dispatch ---

async def get_dispatch_recommendations(
    db: AsyncSession,
    incident_id: str
) -> List[Any]:
    """
    Rank on-duty approved responders primarily by ETA/distance, treating
    availability as a hard filter and excluding/flagging units without GPS.
    """
    from app.modules.responder.schemas import DispatchRecommendation

    try:
        inc_uuid = uuid.UUID(incident_id)
        stmt = select(Incident).where(Incident.id == inc_uuid)
    except ValueError:
        stmt = select(Incident).where(Incident.public_code == incident_id)

    incident = (await db.execute(stmt)).scalar_one_or_none()
    if not incident:
        raise NotFoundError(f"Incident '{incident_id}' not found")

    raw_inc_lat, raw_inc_lng = extract_lat_lng(incident.location)
    inc_unknown = (
        (abs(raw_inc_lat) < 1e-6 and abs(raw_inc_lng) < 1e-6)
        or (incident.location_label or "").startswith("LOCATION UNKNOWN")
    )
    inc_lat, inc_lng = (raw_inc_lat, raw_inc_lng) if inc_unknown else normalize_legacy_coords_to_bhopal(raw_inc_lat, raw_inc_lng)

    CATEGORY_CAPABILITIES = {
        "fire_smoke": ["firefighting", "rescue", "hazard"],
        "medical": ["first_aid", "medical"],
        "road_accident": ["first_aid", "rescue", "security_patrol"],
        "personal_safety": ["security_patrol", "rescue"],
        "water_flood": ["rescue", "hazard"],
    }
    preferred_caps = set(CATEGORY_CAPABILITIES.get(incident.category, ["first_aid", "security_patrol"]))

    resp_stmt = (
        select(ResponderProfile)
        .options(selectinload(ResponderProfile.user), selectinload(ResponderProfile.assignments))
        .where(
            ResponderProfile.is_approved == True,
            ResponderProfile.is_on_duty == True,
        )
    )
    profiles = (await db.execute(resp_stmt)).scalars().all()

    now = datetime.utcnow()
    stale_threshold_seconds = 300
    recommendations: List[DispatchRecommendation] = []
    for p in profiles:
        unit_caps = set(p.capabilities or [])
        matched = unit_caps.intersection(preferred_caps)
        from sqlalchemy.orm import attributes

        try:
            loaded_asgs = attributes.instance_state(p).dict.get("assignments")
        except Exception:
            loaded_asgs = getattr(p, "assignments", None)
        has_active_asg = bool(
            loaded_asgs
            and any(
                getattr(a, "status", None) in {"offered", "accepted", "en_route", "arrived", "on_scene"}
                for a in loaded_asgs
            )
        )
        is_busy = p.availability_status != "available" or has_active_asg
        effective_avail = "busy" if is_busy else "available"

        if p.last_known_location is None or inc_unknown:
            loc_unknown = p.last_known_location is None
            match_reason = (
                "Location unknown — no live GPS fix"
                if loc_unknown
                else "Incident location unknown — call citizen"
            )
            if matched:
                match_reason += f" · Skills: {', '.join(sorted(matched))}"
            if is_busy:
                match_reason += " (Currently on mission)"
            recommendations.append(
                DispatchRecommendation(
                    responderId=str(p.id),
                    unitCode=p.unit_code,
                    displayName=p.display_name or (p.user.full_name if p.user else p.unit_code),
                    responderType=p.responder_type,
                    capabilities=p.capabilities or [],
                    distanceKm=None,
                    etaMinutes=None,
                    score=-1.0 if not is_busy else -3.0,
                    matchReason=match_reason,
                    availabilityStatus=effective_avail,
                    locationUnknown=loc_unknown,
                    locationStale=False,
                    lastSeenLabel="No GPS fix" if loc_unknown else None,
                    routeSource="unknown",
                )
            )
            continue

        raw_p_lat, raw_p_lng = extract_lat_lng(p.last_known_location)
        p_lat, p_lng = normalize_legacy_coords_to_bhopal(raw_p_lat, raw_p_lng)
        dist_km, eta_min, route_source = await calculate_route_async(
            p_lat, p_lng, inc_lat, inc_lng, profile="driving"
        )

        # Check GPS staleness if last_ping_at is recorded
        loc_stale = False
        last_seen_label = None
        if getattr(p, "last_ping_at", None):
            ping_dt = p.last_ping_at.replace(tzinfo=None) if p.last_ping_at.tzinfo else p.last_ping_at
            age_s = max(0.0, (now - ping_dt).total_seconds())
            if age_s > stale_threshold_seconds:
                loc_stale = True
                mins = int(age_s // 60)
                last_seen_label = f"Last seen {mins}m ago"

        # Primary score strictly decays with ETA/distance; bounded skill bonus cannot override far distance
        eta_score = 1.0 / (1.0 + (eta_min / 6.0))
        dist_score = max(0.0, 1.0 - (dist_km / 25.0))
        score = 0.70 * eta_score + 0.30 * dist_score
        if matched:
            score += 0.06 * min(2, len(matched))
            match_reason = f"Equipped for {incident.category.replace('_', ' ')}: {', '.join(sorted(matched))}"
        else:
            match_reason = "Nearby active unit"

        if loc_stale and last_seen_label:
            score -= 0.15
            match_reason += f" · {last_seen_label}"
        if route_source == "estimated_straight_line":
            match_reason += " · estimated (straight-line)"
        if is_busy:
            score -= 2.0
            match_reason += " (Currently on mission)"

        recommendations.append(
            DispatchRecommendation(
                responderId=str(p.id),
                unitCode=p.unit_code,
                displayName=p.display_name or (p.user.full_name if p.user else p.unit_code),
                responderType=p.responder_type,
                capabilities=p.capabilities or [],
                distanceKm=dist_km,
                etaMinutes=eta_min,
                score=round(score, 3),
                matchReason=match_reason,
                availabilityStatus=effective_avail,
                locationUnknown=False,
                locationStale=loc_stale,
                lastSeenLabel=last_seen_label,
                routeSource=route_source,
            )
        )

    recommendations.sort(
        key=lambda r: (
            1 if r.availabilityStatus != "available" else 0,
            1 if r.locationUnknown else 0,
            -r.score,
            r.etaMinutes if r.etaMinutes is not None else 999999,
        )
    )
    return recommendations

async def dispatch_responder_offer(
    db: AsyncSession,
    user: User,
    incident_id: str,
    responder_id: str,
    note: Optional[str] = None
) -> Assignment:
    """
    Operator issues a formal dispatch offer to a responder unit with a 90-second deadline.
    Strictly enforces Human-in-the-Loop: background/automated code cannot dispatch (HTTP 403).
    """
    if user.role not in ["operator", "admin"]:
        raise ForbiddenError("Automated background dispatch prohibited. Only authenticated operators can dispatch responders.")

    try:
        inc_uuid = uuid.UUID(incident_id)
        inc_stmt = (
            select(Incident)
            .options(
                selectinload(Incident.assignments),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            )
            .where(Incident.id == inc_uuid)
        )
    except ValueError:
        inc_stmt = (
            select(Incident)
            .options(
                selectinload(Incident.assignments),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
                selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            )
            .where(Incident.public_code == incident_id)
        )

    incident = (await db.execute(inc_stmt)).scalar_one_or_none()
    if not incident:
        raise NotFoundError("Incident not found")

    try:
        resp_uuid = uuid.UUID(responder_id)
        resp_stmt = (
            select(ResponderProfile)
            .options(selectinload(ResponderProfile.assignments))
            .where(ResponderProfile.id == resp_uuid)
        )
    except ValueError:
        resp_stmt = (
            select(ResponderProfile)
            .options(selectinload(ResponderProfile.assignments))
            .where(ResponderProfile.unit_code == responder_id)
        )

    responder = (await db.execute(resp_stmt)).scalar_one_or_none()
    if not responder:
        raise NotFoundError("Responder unit not found")

    if not responder.is_approved:
        raise AppException(400, "RESPONDER_NOT_APPROVED", f"Unit {responder.unit_code} has not been approved by an administrator")

    active_asg_statuses = {"offered", "accepted", "en_route", "arrived", "on_scene"}
    if incident.status in {"resolved", "closed", "cancelled", "duplicate"}:
        raise AppException(
            409,
            "INCIDENT_TERMINAL",
            f"Cannot dispatch responder to incident in terminal status '{incident.status}'",
        )

    from sqlalchemy.orm import attributes

    try:
        loaded_inc_asgs = attributes.instance_state(incident).dict.get("assignments")
    except Exception:
        loaded_inc_asgs = getattr(incident, "assignments", None)
    if loaded_inc_asgs and any(getattr(a, "status", None) in active_asg_statuses for a in loaded_inc_asgs):
        raise AppException(
            409,
            "INCIDENT_ALREADY_ASSIGNED",
            f"Incident '{incident.public_code}' already has an active dispatch offer or mission",
        )

    try:
        loaded_resp_asgs = attributes.instance_state(responder).dict.get("assignments")
    except Exception:
        loaded_resp_asgs = getattr(responder, "assignments", None)
    has_active_resp_asg = bool(
        loaded_resp_asgs and any(getattr(a, "status", None) in active_asg_statuses for a in loaded_resp_asgs)
    )
    if not getattr(responder, "is_on_duty", True) or responder.availability_status != "available" or has_active_resp_asg:
        raise AppException(
            409,
            "RESPONDER_NOT_AVAILABLE",
            f"Unit {responder.unit_code} is not currently available for dispatch",
        )

    raw_inc_lat, raw_inc_lng = extract_lat_lng(incident.location)
    inc_unknown = (
        (abs(raw_inc_lat) < 1e-6 and abs(raw_inc_lng) < 1e-6)
        or (incident.location_label or "").startswith("LOCATION UNKNOWN")
    )
    if responder.last_known_location and not inc_unknown:
        inc_lat, inc_lng = normalize_legacy_coords_to_bhopal(raw_inc_lat, raw_inc_lng)
        raw_p_lat, raw_p_lng = extract_lat_lng(responder.last_known_location)
        p_lat, p_lng = normalize_legacy_coords_to_bhopal(raw_p_lat, raw_p_lng)
        dist_km, eta_min, _route_src = await calculate_route_async(
            p_lat, p_lng, inc_lat, inc_lng, profile="driving"
        )
    else:
        dist_km, eta_min = (None, None)

    now = datetime.utcnow()
    deadline = now + timedelta(seconds=90) # 90-second response window

    assignment = Assignment(
        incident_id=incident.id,
        responder_id=responder.id,
        status="offered",
        offered_at=now,
        offer_deadline=deadline,
        eta_minutes=eta_min,
        distance_km=dist_km,
        route_note=note,
    )
    db.add(assignment)
    await db.flush()

    incident_assigned = False
    prev_status = incident.status
    if incident.status in ["reported", "under_review", "confirmed"]:
        incident.status = "assigned"
        incident.updated_at = now
        incident_assigned = True
        db.add(IncidentStatusEvent(
            incident_id=incident.id,
            from_status=prev_status,
            to_status="assigned",
            actor_id=user.id,
            actor_role=user.role,
            note=f"Dispatch offer sent to {responder.unit_code} by {user.email}"
        ))

    db.add(AssignmentEvent(
        assignment_id=assignment.id,
        from_status=None,
        to_status="offered",
        triggered_by_user_id=user.id,
        note=f"Dispatch offer issued by operator {user.email}"
    ))

    db.add(AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="DISPATCH_OFFER",
        target_entity="Assignment",
        target_id=str(assignment.id),
        details={
            "incident_id": str(incident.id),
            "incident_code": incident.public_code,
            "responder_id": str(responder.id),
            "unit_code": responder.unit_code,
            "deadline": deadline.isoformat(),
        }
    ))

    outbox_events = []
    outbox_events.append(await create_outbox_event(
        session=db,
        aggregate_type="Assignment",
        aggregate_id=assignment.id,
        event_type="assignment.offered",
        payload={
            "assignment_id": str(assignment.id),
            "incident_id": str(incident.id),
            "title": incident.title,
            "location_label": incident.location_label,
            "responder_id": str(responder.id),
            "unit_code": responder.unit_code,
            "deadline": deadline.isoformat(),
            "eta_minutes": eta_min,
            "distance_km": dist_km,
        }
    ))
    if incident_assigned:
        outbox_events.append(await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=incident.id,
            event_type="incident.updated",
            payload=attach_reporter_targets(
                {
                    "incident_id": str(incident.id),
                    "public_code": incident.public_code,
                    "from_status": prev_status,
                    "to_status": "assigned",
                    "reason": f"Dispatch offer sent to {responder.unit_code}",
                },
                incident,
            ),
        ))
        outbox_events.append(await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=incident.id,
            event_type="alert.broadcast",
            payload=build_public_alert_payload(incident),
        ))

    responder.availability_status = "busy"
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

    load_stmt = (
        select(Assignment)
        .options(
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.media_assets),
            selectinload(Assignment.incident).selectinload(Incident.report_links).selectinload(IncidentReport.report).selectinload(Report.ai_assessments),
            selectinload(Assignment.events),
        )
        .where(Assignment.id == assignment.id)
    )
    return (await db.execute(load_stmt)).scalar_one()
