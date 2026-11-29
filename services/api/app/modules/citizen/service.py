import uuid
import logging
from datetime import datetime, timezone
from typing import Optional, List, Tuple
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload
from shapely.geometry import Point
from geoalchemy2.shape import from_shape, to_shape

from app.core.exceptions import AppException, NotFoundError, ForbiddenError
from app.core.outbox import create_outbox_event
from app.common.spatial import haversine_distance, coarsen_coordinates, normalize_legacy_coords_to_bhopal
from app.modules.realtime.publisher import broadcast_outbox_event, build_public_alert_payload
from app.modules.notifications import emit_notifications_safe
from app.models.entities import Report, Incident, IncidentReport, MediaAsset, TrustedContact, User, AuditLog
from app.modules.media.schemas import MediaAssetResponse
from app.modules.media.service import get_media_url
from app.modules.citizen.schemas import (
    GeoPointInput,
    SOSRequest,
    ReportCreateRequest,
    ReportLocationUpdateRequest,
    ReportResponse,
    TrustedContactCreate,
    TrustedContactResponse,
    NearbyAlertResponse,
    PrivacyDeletionResponse,
)

logger = logging.getLogger("sentinelgrid.citizen.service")

UNKNOWN_LOCATION_LABEL = "LOCATION UNKNOWN — Call Citizen"


def _is_location_unknown(loc: Optional[GeoPointInput]) -> bool:
    if loc is None or loc.lat is None or loc.lng is None:
        return True
    if getattr(loc, "location_unknown", False) or getattr(loc, "locationUnknown", False):
        return True
    if str(loc.source or "").strip().lower() == "unknown":
        return True
    if abs(float(loc.lat)) < 1e-6 and abs(float(loc.lng)) < 1e-6:
        return True
    return False


def build_report_response(report: Report) -> ReportResponse:
    """Transform Report entity to schema matching frontend contract."""
    point = to_shape(report.location)
    lng = float(point.x)
    lat = float(point.y)
    loc_unknown = (
        (abs(lat) < 1e-6 and abs(lng) < 1e-6)
        or (report.location_label or "").startswith("LOCATION UNKNOWN")
    )

    from sqlalchemy.orm import attributes
    state = attributes.instance_state(report)

    media_items = []
    loaded_media = state.dict.get("media_assets")
    if loaded_media:
        for m in loaded_media:
            media_items.append(
                MediaAssetResponse(
                    id=str(m.id),
                    kind=m.file_type,
                    fileName=m.file_name or "evidence",
                    file_name=m.file_name or "evidence",
                    mimeType=m.mime_type or "application/octet-stream",
                    mime_type=m.mime_type or "application/octet-stream",
                    sizeBytes=m.file_size_bytes or 0,
                    size_bytes=m.file_size_bytes or 0,
                    url=None, # Loaded on-demand
                )
            )

    incident_id = None
    incident_status = None
    loaded_links = state.dict.get("incident_links")
    if loaded_links:
        first_link = loaded_links[0]
        incident_id = str(first_link.incident_id)
        link_state = attributes.instance_state(first_link)
        linked_inc = link_state.dict.get("incident")
        if linked_inc is not None:
            incident_status = linked_inc.status

    created_iso = report.created_at.replace(tzinfo=timezone.utc).isoformat() if report.created_at else datetime.now(timezone.utc).isoformat()

    return ReportResponse(
        id=str(report.id),
        reporterId=str(report.reporter_id) if report.reporter_id else "anonymous",
        reporter_id=str(report.reporter_id) if report.reporter_id else "anonymous",
        createdAt=created_iso,
        created_at=created_iso,
        channel=report.channel,
        category=report.category,
        urgency=report.urgency,
        text=report.raw_text or "",
        location={
            "lat": lat,
            "lng": lng,
            "source": "unknown" if loc_unknown else ("gps" if report.channel == "sos" else "manual_map"),
            "locationUnknown": loc_unknown,
        },
        locationLabel=report.location_label or "Coordinates Broadcasted",
        location_label=report.location_label or "Coordinates Broadcasted",
        media=media_items,
        processingState=report.processing_state,
        processing_state=report.processing_state,
        deliveryState=report.delivery_state,
        delivery_state=report.delivery_state,
        incidentId=incident_id,
        incident_id=incident_id,
        incidentStatus=incident_status,
        incident_status=incident_status,
        cancelledReason=report.cancelled_reason,
        cancelled_reason=report.cancelled_reason,
        synthetic=True,
    )

async def create_sos_beacon(
    db: AsyncSession,
    user: User,
    payload: SOSRequest
) -> Tuple[ReportResponse, bool]:
    """
    Sub-second emergency SOS ingestion.
    Saves report and writes OUTBOX_SOS_CREATED in a single atomic transaction.
    Guarantees idempotency deduplication.
    """
    if payload.idempotency_key:
        stmt = (
            select(Report)
            .options(
                selectinload(Report.media_assets),
                selectinload(Report.incident_links).selectinload(IncidentReport.incident),
            )
            .where(Report.idempotency_key == payload.idempotency_key)
        )
        res = await db.execute(stmt)
        existing = res.scalar_one_or_none()
        if existing:
            return build_report_response(existing), False

    loc_unknown = _is_location_unknown(payload.location)
    loc_source = "unknown" if loc_unknown else (payload.location.source or "gps")
    lat_val = 0.0 if loc_unknown else float(payload.location.lat)
    lng_val = 0.0 if loc_unknown else float(payload.location.lng)
    geom = from_shape(Point(lng_val, lat_val), srid=4326)
    report = Report(
        reporter_id=user.id,
        channel="sos",
        category="personal_safety",
        urgency="critical",
        raw_text=payload.note or "CRITICAL PERSONAL SOS",
        location=geom,
        location_label=(
            UNKNOWN_LOCATION_LABEL
            if loc_unknown
            else (payload.location_label or "Bhopal Metro · Coordinates Broadcasted")
        ),
        status="submitted",
        processing_state="received",
        delivery_state="received_by_server",
        idempotency_key=payload.idempotency_key,
    )
    db.add(report)
    await db.flush()

    # Spatial auto-clustering into existing incident or spawn new incident (never cluster unknown locations)
    from app.modules.operator.service import cluster_report_to_incident
    clustered_inc = await cluster_report_to_incident(db, report, location_source=loc_source)

    # Outbox event for sub-second asynchronous notification (operators + submitting citizen)
    outbox_ev = await create_outbox_event(
        session=db,
        aggregate_type="Report",
        aggregate_id=report.id,
        event_type="OUTBOX_SOS_CREATED",
        payload={
            "report_id": str(report.id),
            "reporter_id": str(user.id),
            "incident_id": str(clustered_inc.id),
            "lat": lat_val,
            "lng": lng_val,
            "source": loc_source,
            "location_unknown": loc_unknown,
            "urgency": "critical",
            "category": "personal_safety",
            "channel": "sos",
            "created_at": report.created_at.isoformat() if report.created_at else datetime.utcnow().isoformat(),
        }
    )
    outbox_batch = [outbox_ev]
    if not loc_unknown:
        # Sanitized public campus critical alert (coarsened, zero PII)
        public_alert_ev = await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=clustered_inc.id,
            event_type="incident.critical_alert",
            payload=build_public_alert_payload(clustered_inc),
        )
        outbox_batch.append(public_alert_ev)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if payload.idempotency_key:
            dup_stmt = (
                select(Report)
                .options(
                    selectinload(Report.media_assets),
                    selectinload(Report.incident_links).selectinload(IncidentReport.incident),
                )
                .where(Report.idempotency_key == payload.idempotency_key)
            )
            existing = (await db.execute(dup_stmt)).scalar_one_or_none()
            if existing:
                return build_report_response(existing), False
        raise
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

    # Reload with relationships
    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.id == report.id)
    )
    reloaded = (await db.execute(stmt)).scalar_one()
    return build_report_response(reloaded), True

async def create_citizen_report(
    db: AsyncSession,
    user: User,
    payload: ReportCreateRequest
) -> Tuple[ReportResponse, bool]:
    """
    Ingest structured report with category, location, and optional media attachments.
    Enforces idempotency deduplication and outbox event creation.
    """
    if payload.idempotency_key:
        stmt = (
            select(Report)
            .options(
                selectinload(Report.media_assets),
                selectinload(Report.incident_links).selectinload(IncidentReport.incident),
            )
            .where(Report.idempotency_key == payload.idempotency_key)
        )
        res = await db.execute(stmt)
        existing = res.scalar_one_or_none()
        if existing:
            return build_report_response(existing), False

    normalized_category = (
        "personal_safety"
        if str(payload.category).lower().strip() in {"personal_sos", "sos"}
        else payload.category
    )
    loc_unknown = _is_location_unknown(payload.location)
    loc_source = "unknown" if loc_unknown else (payload.location.source or "gps")
    lat_val = 0.0 if loc_unknown else float(payload.location.lat)
    lng_val = 0.0 if loc_unknown else float(payload.location.lng)
    geom = from_shape(Point(lng_val, lat_val), srid=4326)
    report = Report(
        reporter_id=user.id,
        channel=payload.channel or "form",
        category=normalized_category,
        urgency=payload.urgency or "high",
        raw_text=payload.text,
        location=geom,
        location_label=(
            UNKNOWN_LOCATION_LABEL
            if loc_unknown
            else (payload.location_label or "Bhopal Metro Location")
        ),
        status="submitted",
        processing_state="received",
        delivery_state="received_by_server",
        idempotency_key=payload.idempotency_key,
    )
    db.add(report)
    await db.flush()

    # Associate uploaded media assets if provided (only unclaimed assets uploaded by this user)
    if payload.media_asset_ids:
        from app.modules.media.service import extract_uploader_id_from_s3_key

        for media_id_str in payload.media_asset_ids:
            try:
                media_uuid = uuid.UUID(media_id_str)
                m_stmt = select(MediaAsset).where(MediaAsset.id == media_uuid)
                m_res = await db.execute(m_stmt)
                asset = m_res.scalar_one_or_none()
                if asset and asset.report_id is None:
                    uploader_id = extract_uploader_id_from_s3_key(asset.s3_key)
                    if uploader_id is None or uploader_id == str(user.id):
                        asset.report_id = report.id
            except ValueError:
                pass

    # Spatial auto-clustering into existing incident or spawn new incident (never cluster unknown locations)
    from app.modules.operator.service import cluster_report_to_incident
    clustered_inc = await cluster_report_to_incident(db, report, location_source=loc_source)

    # Transactional outbox event (operators + submitting citizen)
    outbox_ev = await create_outbox_event(
        session=db,
        aggregate_type="Report",
        aggregate_id=report.id,
        event_type="report.created",
        payload={
            "report_id": str(report.id),
            "reporter_id": str(user.id),
            "incident_id": str(clustered_inc.id),
            "category": normalized_category,
            "channel": report.channel,
            "urgency": report.urgency,
            "lat": lat_val,
            "lng": lng_val,
            "source": loc_source,
            "location_unknown": loc_unknown,
        }
    )
    outbox_batch = [outbox_ev]
    if not loc_unknown:
        # Sanitized public campus alert (coarsened, zero PII)
        public_alert_type = (
            "incident.critical_alert" if clustered_inc.urgency == "critical" else "alert.broadcast"
        )
        public_alert_ev = await create_outbox_event(
            session=db,
            aggregate_type="Incident",
            aggregate_id=clustered_inc.id,
            event_type=public_alert_type,
            payload=build_public_alert_payload(clustered_inc),
        )
        outbox_batch.append(public_alert_ev)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        if payload.idempotency_key:
            dup_stmt = (
                select(Report)
                .options(
                    selectinload(Report.media_assets),
                    selectinload(Report.incident_links).selectinload(IncidentReport.incident),
                )
                .where(Report.idempotency_key == payload.idempotency_key)
            )
            existing = (await db.execute(dup_stmt)).scalar_one_or_none()
            if existing:
                return build_report_response(existing), False
        raise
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

    # Reload with relationships
    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.id == report.id)
    )
    reloaded = (await db.execute(stmt)).scalar_one()
    return build_report_response(reloaded), True

async def list_citizen_reports(db: AsyncSession, user: User) -> List[ReportResponse]:
    """List reports strictly authored by the authenticated citizen (Server-side RBAC)."""
    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.reporter_id == user.id)
        .order_by(Report.created_at.desc())
    )
    res = await db.execute(stmt)
    reports = res.scalars().all()
    return [build_report_response(r) for r in reports]

async def get_citizen_report(db: AsyncSession, user: User, report_id: str) -> ReportResponse:
    """Fetch report receipt ensuring caller owns the report."""
    try:
        report_uuid = uuid.UUID(report_id)
    except ValueError:
        raise NotFoundError("Invalid report ID")

    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.id == report_uuid)
    )
    res = await db.execute(stmt)
    report = res.scalar_one_or_none()

    if not report:
        raise NotFoundError("Report not found")

    if report.reporter_id != user.id:
        raise ForbiddenError("Access denied: You are not authorized to view this report")

    return build_report_response(report)

async def cancel_citizen_report(
    db: AsyncSession,
    user: User,
    report_id: str,
    reason: str
) -> ReportResponse:
    """
    Cancel a report. Allowed only if caller is owner and incident has not yet been dispatched/confirmed.
    """
    try:
        report_uuid = uuid.UUID(report_id)
    except ValueError:
        raise NotFoundError("Invalid report ID")

    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident)
        )
        .where(Report.id == report_uuid)
    )
    res = await db.execute(stmt)
    report = res.scalar_one_or_none()

    if not report:
        raise NotFoundError("Report not found")

    if report.reporter_id != user.id:
        raise ForbiddenError("Access denied: You can only cancel your own reports")

    if report.status == "cancelled":
        return build_report_response(report)

    # Check dispatch status across linked incidents
    if report.incident_links:
        for link in report.incident_links:
            inc = link.incident
            if inc and inc.status not in ["reported", "under_review", "unverified"]:
                raise AppException(
                    code="CANNOT_CANCEL_DISPATCHED_INCIDENT",
                    message=f"Incident '{inc.public_code}' is in state '{inc.status}'. Dispatched or confirmed incidents cannot be cancelled.",
                    status_code=400,
                )

    report.status = "cancelled"
    report.processing_state = "cancelled"
    report.cancelled_reason = reason

    outbox_ev = await create_outbox_event(
        session=db,
        aggregate_type="Report",
        aggregate_id=report.id,
        event_type="report.cancelled",
        payload={
            "report_id": str(report.id),
            "reporter_id": str(user.id),
            "reason": reason,
            "cancelled_at": datetime.utcnow().isoformat(),
        }
    )
    await db.commit()
    try:
        await broadcast_outbox_event(outbox_ev)
    except Exception as e:
        logger.warning(f"Failed immediate broadcast for report.cancelled: {e}")
    await emit_notifications_safe(
        db,
        event_type=outbox_ev.event_type,
        payload=outbox_ev.payload if isinstance(outbox_ev.payload, dict) else {},
        outbox_event_id=outbox_ev.id,
    )
    await db.refresh(report)

    # Re-query
    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.id == report.id)
    )
    reloaded = (await db.execute(stmt)).scalar_one()
    return build_report_response(reloaded)


async def update_citizen_report_location(
    db: AsyncSession,
    user: User,
    report_id: str,
    payload: ReportLocationUpdateRequest,
) -> ReportResponse:
    """Attach a late-acquired GPS fix to an existing report sent with unknown location."""
    if _is_location_unknown(payload.location):
        raise AppException(400, "INVALID_GPS_FIX", "Valid non-zero GPS coordinates are required.")

    try:
        report_uuid = uuid.UUID(report_id)
    except ValueError:
        raise NotFoundError("Invalid report ID")

    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.incident_links).selectinload(IncidentReport.incident),
        )
        .where(Report.id == report_uuid)
    )
    report = (await db.execute(stmt)).scalar_one_or_none()
    if not report:
        raise NotFoundError("Report not found")
    if report.reporter_id != user.id:
        raise ForbiddenError("Access denied: You can only update your own report")

    lat_val = float(payload.location.lat)
    lng_val = float(payload.location.lng)
    geom = from_shape(Point(lng_val, lat_val), srid=4326)
    report.location = geom
    report.location_label = payload.location_label or "Live GPS Fix Acquired"

    outbox_batch = []
    if report.incident_links:
        for link in report.incident_links:
            inc = link.incident
            if inc and ((inc.location_label or "").startswith("LOCATION UNKNOWN") or "LOCATION UNKNOWN" in (inc.title or "")):
                inc.location = geom
                inc.location_label = report.location_label
                if "LOCATION UNKNOWN" in (inc.title or ""):
                    inc.title = f"Incident {inc.public_code} · {inc.category.replace('_', ' ').title()}"
                inc.updated_at = datetime.utcnow()
                outbox_batch.append(
                    await create_outbox_event(
                        session=db,
                        aggregate_type="Incident",
                        aggregate_id=inc.id,
                        event_type="incident.updated",
                        payload={
                            "incident_id": str(inc.id),
                            "reporter_id": str(user.id),
                            "lat": lat_val,
                            "lng": lng_val,
                            "location_unknown": False,
                            "reason": "Late GPS fix attached by citizen device",
                        },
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
    await emit_notifications_safe(
        db,
        event_type="report.location_updated",
        payload={
            "report_id": str(report.id),
            "incident_id": str(report.incident_links[0].incident_id) if report.incident_links else None,
            "location_label": report.location_label,
        },
    )

    return build_report_response(report)

# --- Trusted Contacts ---

async def get_user_contacts(db: AsyncSession, user_id: uuid.UUID) -> List[TrustedContactResponse]:
    stmt = select(TrustedContact).where(TrustedContact.user_id == user_id, TrustedContact.is_active == True)
    res = await db.execute(stmt)
    contacts = res.scalars().all()
    return [
        TrustedContactResponse(
            id=str(c.id),
            user_id=str(c.user_id),
            name=c.name,
            phone=c.phone,
            relationship_label=c.relationship_label,
            relationshipLabel=c.relationship_label,
            is_active=c.is_active,
        )
        for c in contacts
    ]

async def add_user_contact(
    db: AsyncSession,
    user_id: uuid.UUID,
    payload: TrustedContactCreate
) -> TrustedContactResponse:
    count_stmt = select(func.count()).select_from(TrustedContact).where(
        TrustedContact.user_id == user_id,
        TrustedContact.is_active == True
    )
    count = await db.scalar(count_stmt)

    if count and count >= 3:
        raise AppException(
            code="MAX_CONTACTS_REACHED",
            message="Maximum of 3 trusted contacts reached. Remove an existing contact before adding a new one.",
            status_code=400,
        )

    contact = TrustedContact(
        user_id=user_id,
        name=payload.name,
        phone=payload.phone,
        relationship_label=payload.relationship_label,
        is_active=True,
    )
    db.add(contact)
    await db.commit()
    await db.refresh(contact)

    return TrustedContactResponse(
        id=str(contact.id),
        user_id=str(contact.user_id),
        name=contact.name,
        phone=contact.phone,
        relationship_label=contact.relationship_label,
        relationshipLabel=contact.relationship_label,
        is_active=contact.is_active,
    )

async def delete_user_contact(db: AsyncSession, user_id: uuid.UUID, contact_id: str) -> dict:
    try:
        c_uuid = uuid.UUID(contact_id)
    except ValueError:
        raise NotFoundError("Invalid contact ID")

    stmt = select(TrustedContact).where(TrustedContact.id == c_uuid, TrustedContact.user_id == user_id)
    res = await db.execute(stmt)
    contact = res.scalar_one_or_none()

    if not contact:
        raise NotFoundError("Trusted contact not found")

    await db.delete(contact)
    await db.commit()
    return {"ok": True, "message": "Trusted contact removed successfully"}

# --- Public Nearby Alerts (Privacy Coarsening) ---

async def get_nearby_alerts(
    db: AsyncSession,
    lat: float,
    lng: float,
    radius_km: float = 5.0
) -> List[NearbyAlertResponse]:
    """
    Fetch active incidents within radius.
    Enforces privacy by design: coordinates are coarsened (~100m grid)
    to protect reporter/victim location privacy.
    """
    stmt = (
        select(Incident)
        .where(Incident.status.notin_(["resolved", "closed", "cancelled", "duplicate"]))
        .order_by(Incident.created_at.desc())
        .limit(100)
    )
    res = await db.execute(stmt)
    incidents = res.scalars().all()

    alerts = []
    q_lat, q_lng = normalize_legacy_coords_to_bhopal(lat, lng)
    for inc in incidents:
        point = to_shape(inc.location)
        raw_inc_lat, raw_inc_lng = float(point.y), float(point.x)
        if (inc.location_label or "").startswith("LOCATION UNKNOWN") or (abs(raw_inc_lat) < 1e-6 and abs(raw_inc_lng) < 1e-6):
            continue
        inc_lat, inc_lng = normalize_legacy_coords_to_bhopal(raw_inc_lat, raw_inc_lng)

        is_private = bool(inc.hide_precise_location or inc.category == "personal_safety")
        # Coarsen before computing distances so callers cannot trilaterate exact incident coordinates.
        coarsened = coarsen_coordinates(inc_lat, inc_lng, grid_size=0.005 if is_private else 0.002)
        coarsened_lat, coarsened_lng = coarsened.lat, coarsened.lng
        distance_km = haversine_distance(q_lat, q_lng, coarsened_lat, coarsened_lng)
        if distance_km <= radius_km:
            if is_private:
                dist_label = "Active area alert"
                public_loc = None
            else:
                if distance_km <= 0.5:
                    dist_label = "Within 500m"
                else:
                    rounded_km = max(0.5, round(distance_km * 2.0) / 2.0)
                    dist_label = f"~{rounded_km:.1f}km away"
                public_loc = {"lat": coarsened_lat, "lng": coarsened_lng}

            status_map = {
                "reported": "Incident Reported",
                "under_review": "Under Operator Review",
                "confirmed": "Verified Incident",
                "assigned": "Responders Assigned",
                "en_route": "Responders En Route",
                "on_scene": "Responders On Scene",
            }
            status_label = status_map.get(inc.status, "Active Emergency")

            tone = "active" if inc.urgency in ["critical", "high"] else "warning"
            safe_location_label = (
                "Bhopal Metro Area"
                if is_private
                else (inc.location_label or "Bhopal Metro")
            )

            alerts.append(
                NearbyAlertResponse(
                    id=f"alt_{inc.public_code}",
                    category=inc.category,
                    title=f"{inc.title} · {safe_location_label}",
                    distanceLabel=dist_label,
                    distance_label=dist_label,
                    statusLabel=status_label,
                    status_label=status_label,
                    tone=tone,
                    coarsened=True,
                    location=public_loc,
                )
            )

    return alerts

async def request_citizen_data_deletion(
    db: AsyncSession,
    user: User,
    reason: Optional[str] = None,
    ip_address: Optional[str] = None,
) -> PrivacyDeletionResponse:
    """Persist citizen personal-data deletion request into the immutable audit trail."""
    now_iso = datetime.now(timezone.utc).isoformat()
    audit = AuditLog(
        user_id=user.id,
        actor_email=user.email,
        action="DATA_DELETION_REQUEST",
        target_entity="User",
        target_id=str(user.id),
        details={
            "reason": reason or "Citizen requested personal data deletion",
            "status": "queued",
            "requestedAt": now_iso,
        },
        ip_address=ip_address,
    )
    db.add(audit)
    await db.commit()
    await db.refresh(audit)

    return PrivacyDeletionResponse(
        ok=True,
        requestId=str(audit.id),
        status="queued",
        recordedAt=now_iso,
        message="Deletion request logged for manual administrator review (no automated erasure job is configured).",
    )
