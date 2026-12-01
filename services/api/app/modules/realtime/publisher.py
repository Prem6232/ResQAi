import json
import logging
from typing import Dict, Any, List, Tuple, Optional
from datetime import datetime, timezone
from sqlalchemy.orm import attributes
from app.models.outbox import OutboxEvent
from app.common.spatial import (
    coarsen_coordinates,
    extract_lat_lng,
    normalize_legacy_coords_to_bhopal,
)
from app.core.redis import get_redis_client
from app.modules.realtime.connection_manager import connection_manager

logger = logging.getLogger("sentinelgrid.realtime.publisher")

# Public broadcast event types received by all users on campus
PUBLIC_EVENT_TYPES = {
    "alert.broadcast",
    "campus.evacuation",
    "incident.critical_alert",
    "operating_area.updated",
}


def extract_incident_reporter_ids(incident: Any) -> List[str]:
    """Safely extract unique reporter user IDs from an eagerly-loaded Incident."""
    if not incident:
        return []
    try:
        state = attributes.instance_state(incident)
        loaded_links = state.dict.get("report_links")
    except Exception:
        loaded_links = getattr(incident, "report_links", None)
    if not loaded_links:
        return []

    reporter_ids: List[str] = []
    for link in loaded_links:
        try:
            link_state = attributes.instance_state(link)
            report = link_state.dict.get("report")
        except Exception:
            report = getattr(link, "report", None)
        rep_id = getattr(report, "reporter_id", None) if report is not None else None
        if rep_id:
            rep_str = str(rep_id)
            if rep_str not in reporter_ids:
                reporter_ids.append(rep_str)
    return reporter_ids


def extract_incident_responder_ids(incident: Any) -> List[str]:
    """Safely extract unique active responder_profile IDs from an eagerly-loaded Incident."""
    if not incident:
        return []
    try:
        state = attributes.instance_state(incident)
        loaded_asgs = state.dict.get("assignments")
    except Exception:
        loaded_asgs = getattr(incident, "assignments", None)
    if not loaded_asgs:
        return []

    responder_ids: List[str] = []
    for asg in loaded_asgs:
        if getattr(asg, "status", None) in {"offered", "accepted", "en_route", "arrived", "on_scene"}:
            rid = getattr(asg, "responder_id", None)
            if rid:
                rid_str = str(rid)
                if rid_str not in responder_ids:
                    responder_ids.append(rid_str)
    return responder_ids


def attach_reporter_targets(payload: Dict[str, Any], incident: Any) -> Dict[str, Any]:
    """Attach linked reporter_id(s) and active assigned responder_id(s) onto an outbox payload."""
    reporter_ids = extract_incident_reporter_ids(incident)
    if reporter_ids:
        payload["reporter_id"] = reporter_ids[0]
        payload["reporter_ids"] = reporter_ids
    responder_ids = extract_incident_responder_ids(incident)
    if responder_ids:
        if "responder_id" not in payload or not payload["responder_id"]:
            payload["responder_id"] = responder_ids[0]
        existing = payload.get("responder_ids")
        merged = list(existing) if isinstance(existing, list) else []
        for rid in responder_ids:
            if rid not in merged:
                merged.append(rid)
        payload["responder_ids"] = merged
    return payload


def build_public_alert_payload(incident: Any) -> Dict[str, Any]:
    """Build privacy-coarsened public campus alert payload with zero reporter PII."""
    raw_lat, raw_lng = extract_lat_lng(getattr(incident, "location", None))
    inc_lat, inc_lng = normalize_legacy_coords_to_bhopal(raw_lat, raw_lng)
    coarsened = coarsen_coordinates(inc_lat, inc_lng, grid_size=0.001)
    category = getattr(incident, "category", "other")
    hide_precise = bool(getattr(incident, "hide_precise_location", False))
    safe_label = (
        "Bhopal Metro Area"
        if (hide_precise or category == "personal_safety")
        else (getattr(incident, "location_label", None) or "Bhopal Metro")
    )
    return {
        "incident_id": str(incident.id),
        "public_code": getattr(incident, "public_code", None),
        "category": category,
        "urgency": getattr(incident, "urgency", "high"),
        "status": getattr(incident, "status", "reported"),
        "title": getattr(incident, "title", "Campus Safety Notice"),
        "location_label": safe_label,
        "lat": coarsened.lat,
        "lng": coarsened.lng,
        "coarsened": True,
    }

def format_outbox_envelope(event: OutboxEvent) -> Dict[str, Any]:
    """
    Format OutboxEvent into frontend-compatible WsEvent envelope:
    {
      "id": str,
      "type": str,
      "occurredAt": str (ISO 8601 UTC),
      "incidentId": Optional[str],
      "payload": dict
    }
    """
    payload = event.payload if isinstance(event.payload, dict) else {}
    
    # Normalize event type for frontend compatibility
    ev_type = event.event_type
    if ev_type in ["report.created", "citizen.report_submitted", "OUTBOX_SOS_CREATED"]:
        ev_type = "report.received"

    # Extract incident identifier if available
    incident_id = None
    if "incident_id" in payload and payload["incident_id"]:
        incident_id = str(payload["incident_id"])
    elif "incidentId" in payload and payload["incidentId"]:
        incident_id = str(payload["incidentId"])

    occurred_at = (
        event.created_at.replace(tzinfo=timezone.utc).isoformat()
        if event.created_at
        else datetime.now(timezone.utc).isoformat()
    )

    return {
        "id": str(event.id),
        "type": ev_type,
        "occurredAt": occurred_at,
        "incidentId": incident_id,
        "payload": payload,
    }

def get_target_channels_for_event(event: OutboxEvent) -> Tuple[List[str], List[str]]:
    """
    Determine recipient channel list and corresponding Redis Pub/Sub channels.
    Enforces strict role-based isolation: Citizens NEVER receive operator events.
    """
    payload = event.payload if isinstance(event.payload, dict) else {}
    internal_channels: List[str] = []
    redis_channels: List[str] = []

    # 1. Operators & Admins receive all operational and dispatch events
    internal_channels.append("operator:all")
    redis_channels.append("sentinelgrid:ws:operator")

    # 2. Responders receive mission offers, updates, incident changes, and telemetry (never citizens)
    responder_ids: List[str] = []
    single_resp = payload.get("responder_id") or payload.get("responderId")
    if single_resp:
        responder_ids.append(str(single_resp))
    extra_responders = payload.get("responder_ids")
    if isinstance(extra_responders, list):
        for rid in extra_responders:
            if rid:
                rid_str = str(rid)
                if rid_str not in responder_ids:
                    responder_ids.append(rid_str)

    if responder_ids:
        for resp_str in responder_ids:
            internal_channels.append(f"responder:{resp_str}")
            redis_channels.append(f"sentinelgrid:ws:responder:{resp_str}")
    elif (
        event.event_type == "responder.location"
        or event.event_type.startswith("assignment.")
    ) and event.event_type != "responder.location":
        internal_channels.append("responder:all")
        redis_channels.append("sentinelgrid:ws:responder:all")


    # 3. Citizens receive receipts and updates strictly for their own submitted reports
    reporter_ids: List[str] = []
    single_reporter = payload.get("reporter_id") or payload.get("user_id")
    if single_reporter:
        reporter_ids.append(str(single_reporter))
    extra_reporters = payload.get("reporter_ids")
    if isinstance(extra_reporters, list):
        for rid in extra_reporters:
            if rid:
                rid_str = str(rid)
                if rid_str not in reporter_ids:
                    reporter_ids.append(rid_str)
    for rep_str in reporter_ids:
        internal_channels.append(f"citizen:{rep_str}")
        redis_channels.append(f"sentinelgrid:ws:citizen:{rep_str}")

    # 4. Public events broadcast to everyone
    if event.event_type in PUBLIC_EVENT_TYPES or payload.get("broadcast_public", False):
        internal_channels.append("public:all")
        redis_channels.append("sentinelgrid:ws:public")

    return list(set(internal_channels)), list(set(redis_channels))

async def broadcast_outbox_event(event: OutboxEvent) -> int:
    """
    Publish outbox event to connected local WebSocket clients and Redis Pub/Sub.
    Returns total local clients delivered to.
    """
    try:
        envelope = format_outbox_envelope(event)
        internal_channels, redis_channels = get_target_channels_for_event(event)

        # 1. Direct local fanout for low-latency delivery (< 100ms)
        dispatched_count = await connection_manager.broadcast_to_channels(
            target_channels=internal_channels,
            envelope=envelope
        )

        # 2. Multi-process Redis Pub/Sub publish (skipped in single-container inline mode)
        from app.core.config import settings
        if (settings.REDIS_URL or "").strip():
            try:
                r = get_redis_client()
                envelope_str = json.dumps(envelope)
                for r_ch in redis_channels:
                    await r.publish(r_ch, envelope_str)
            except Exception as redis_err:
                logger.warning(f"Redis pubsub publish warning: {redis_err}")

        logger.debug(f"Broadcasted outbox event {event.id} ({event.event_type}) to {dispatched_count} local client(s)")
        return dispatched_count

    except Exception as e:
        logger.error(f"Error in broadcast_outbox_event: {e}", exc_info=True)
        return 0
