import uuid
import logging
from datetime import datetime
from typing import Optional, Dict, Any, List
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.entities import Report, MediaAsset, AIAssessment, Incident, IncidentReport
from app.common.spatial import extract_lat_lng
from app.core.outbox import create_outbox_event
from app.ai.adapters.text_classifier import TextClassifierAdapter
from app.ai.adapters.voice_transcriber import VoiceTranscriberAdapter
from app.ai.adapters.vision_detector import VisionDetectorAdapter
from app.ai.adapters.duplicate_matcher import DuplicateMatcherAdapter
from app.ai.schemas import (
    TextAssessmentSchema,
    VoiceTranscriptionSchema,
    VisionDetectionSchema,
    DuplicateCandidateSchema,
    EvidenceAssessmentSchema,
)

logger = logging.getLogger("sentinelgrid.ai.pipeline")

text_classifier = TextClassifierAdapter()
voice_transcriber = VoiceTranscriberAdapter()
vision_detector = VisionDetectorAdapter()
duplicate_matcher = DuplicateMatcherAdapter()

_PLACEHOLDER_REPORT_TEXTS = {
    "",
    "incident reported from citizen portal",
    "incident reported from citizen web",
    "citizen emergency report submitted via resqai app.",
    "voice emergency report",
    "sos from citizen app",
}

def _upsert_assessment(
    session: AsyncSession,
    report: Report,
    pipeline_type: str,
    *,
    model_name: str,
    model_version: str,
    confidence_score: Optional[float],
    explanation: Optional[str],
    raw_output: Dict[str, Any],
    is_flagged_uncertain: bool,
) -> AIAssessment:
    """Update existing assessment for (report, pipeline_type) or insert a new one (idempotent)."""
    from sqlalchemy.orm import attributes

    try:
        existing_list = attributes.instance_state(report).dict.get("ai_assessments") or []
    except Exception:
        existing_list = getattr(report, "ai_assessments", None) or []

    existing = next((a for a in existing_list if getattr(a, "pipeline_type", None) == pipeline_type), None)
    if existing is not None:
        existing.model_name = model_name
        existing.model_version = model_version
        existing.confidence_score = confidence_score
        existing.explanation = explanation
        existing.raw_output = raw_output
        existing.is_flagged_uncertain = is_flagged_uncertain
        return existing

    created = AIAssessment(
        report_id=report.id,
        pipeline_type=pipeline_type,
        model_name=model_name,
        model_version=model_version,
        confidence_score=confidence_score,
        explanation=explanation,
        raw_output=raw_output,
        is_flagged_uncertain=is_flagged_uncertain,
    )
    session.add(created)
    return created


async def execute_report_ai_pipeline(
    session: AsyncSession,
    report_id: uuid.UUID
) -> Optional[EvidenceAssessmentSchema]:
    """
    Execute multimodal AI triage pipeline for an ingested report.
    Guarantees failure isolation: model crashes never block report flow.
    Persists granular AIAssessment records and emits 'ai.assessment.ready' event.
    """
    stmt = (
        select(Report)
        .options(
            selectinload(Report.media_assets),
            selectinload(Report.ai_assessments),
            selectinload(Report.incident_links)
        )
        .where(Report.id == report_id)
    )
    res = await session.execute(stmt)
    report = res.scalar_one_or_none()

    if not report:
        logger.error(f"Report {report_id} not found for AI pipeline execution")
        return None

    if report.status == "cancelled":
        logger.info(f"Report {report_id} was cancelled; skipping AI execution")
        return None

    report.processing_state = "queued_for_ai"
    await session.flush()

    text_output: Optional[TextAssessmentSchema] = None
    voice_output: Optional[VoiceTranscriptionSchema] = None
    vision_output: Optional[VisionDetectionSchema] = None
    duplicate_candidates: List[DuplicateCandidateSchema] = []
    has_failure = False

    # 1. Voice Transcription (if audio media present)
    audio_assets = [m for m in report.media_assets if m.file_type == "audio"]
    if audio_assets:
        try:
            primary_audio = audio_assets[0]
            audio_bytes = (
                primary_audio.content_bytes
                if getattr(primary_audio, "storage_backend", None) == "db"
                else None
            )
            voice_output = await voice_transcriber.predict(
                s3_key=primary_audio.s3_key,
                file_bytes=audio_bytes,
            )
            is_voice_unavailable = (
                voice_output.adapter == "unavailable"
                or voice_output.modelVersion == "unavailable"
            )
            is_voice_mock = "mock" in (voice_output.modelVersion or "").lower()
            conf_val = voice_output.confidence if voice_output.confidence is not None else 0.0
            is_voice_unverified = bool(
                is_voice_unavailable or is_voice_mock or conf_val < 0.70 or voice_output.unverified
            )
            voice_output.unverified = is_voice_unverified
            voice_output.reviewRequired = bool(voice_output.reviewRequired or is_voice_unverified)
            if is_voice_unavailable:
                has_failure = True

            _upsert_assessment(
                session,
                report,
                "voice_transcription",
                model_name="VoiceTranscriberAdapter",
                model_version=(voice_output.modelVersion or "unknown")[:50],
                confidence_score=voice_output.confidence,
                explanation=(
                    "Live voice transcription unavailable. Human review required."
                    if is_voice_unavailable
                    else f"Voice memo transcribed in {voice_output.detectedLanguage}"
                ),
                raw_output=voice_output.model_dump(),
                is_flagged_uncertain=bool(is_voice_unavailable or is_voice_mock or conf_val < 0.80),
            )

            # Never overwrite report.raw_text from mock, unavailable, or low-confidence transcripts.
            if (
                voice_output.transcript
                and not is_voice_unavailable
                and not is_voice_mock
                and conf_val >= 0.70
            ):
                cleaned_raw = (report.raw_text or "").strip()
                if cleaned_raw.lower() in _PLACEHOLDER_REPORT_TEXTS:
                    report.raw_text = voice_output.transcript
        except Exception as e:
            logger.error(f"Voice transcription failed for report {report.id}: {e}", exc_info=True)
            has_failure = True
            _upsert_assessment(
                session,
                report,
                "voice_transcription",
                model_name="VoiceTranscriberAdapter",
                model_version="error-fallback",
                confidence_score=None,
                explanation=f"Voice transcription error: {str(e)}",
                raw_output={"error": str(e), "reviewRequired": True, "unverified": True},
                is_flagged_uncertain=True,
            )

    # 2. Text Classification
    try:
        text_output = await text_classifier.predict(report.raw_text or "")
        is_text_unavailable = (
            text_output.adapter == "unavailable"
            or text_output.suggestedCategory == "unavailable"
            or text_output.modelVersion == "unavailable"
        )
        if is_text_unavailable:
            has_failure = True
            text_output.reviewRequired = True
        _upsert_assessment(
            session,
            report,
            "text_classifier",
            model_name="TextClassifierAdapter",
            model_version=(text_output.modelVersion or "unknown")[:50],
            confidence_score=text_output.modelScore,
            explanation=text_output.explanation,
            raw_output=text_output.model_dump(),
            is_flagged_uncertain=bool(text_output.reviewRequired or is_text_unavailable),
        )
    except Exception as e:
        logger.error(f"Text classification failed for report {report.id}: {e}", exc_info=True)
        has_failure = True
        _upsert_assessment(
            session,
            report,
            "text_classifier",
            model_name="TextClassifierAdapter",
            model_version="error-fallback",
            confidence_score=None,
            explanation=f"Text classification error: {str(e)}",
            raw_output={"error": str(e), "reviewRequired": True},
            is_flagged_uncertain=True,
        )

    # 3. Vision Detection (if image media present)
    image_assets = [m for m in report.media_assets if m.file_type == "image"]
    if image_assets:
        try:
            primary_img = image_assets[0]
            image_bytes = (
                primary_img.content_bytes
                if getattr(primary_img, "storage_backend", None) == "db"
                else None
            )
            vision_output = await vision_detector.predict(
                s3_key=primary_img.s3_key,
                file_bytes=image_bytes,
            )
            is_vision_unavailable = (
                vision_output.adapter == "unavailable"
                or vision_output.finding == "unavailable"
                or vision_output.modelVersion == "unavailable"
            )
            if is_vision_unavailable:
                has_failure = True
            _upsert_assessment(
                session,
                report,
                "vision_fire_smoke",
                model_name="VisionDetectorAdapter",
                model_version=(vision_output.modelVersion or "unknown")[:50],
                confidence_score=vision_output.modelScore,
                explanation=vision_output.explanation,
                raw_output=vision_output.model_dump(),
                is_flagged_uncertain=is_vision_unavailable,
            )
        except Exception as e:
            logger.error(f"Vision detection failed for report {report.id}: {e}", exc_info=True)
            has_failure = True
            _upsert_assessment(
                session,
                report,
                "vision_fire_smoke",
                model_name="VisionDetectorAdapter",
                model_version="error-fallback",
                confidence_score=None,
                explanation=f"Vision detection error: {str(e)}",
                raw_output={"error": str(e), "reviewRequired": True},
                is_flagged_uncertain=True,
            )

    # 4. Duplicate Matching
    try:
        r_lat, r_lng = extract_lat_lng(report.location)
        active_incidents = (
            await session.execute(
                select(Incident)
                .where(Incident.status.notin_(["closed", "duplicate", "cancelled"]))
                .order_by(Incident.created_at.desc())
                .limit(50)
            )
        ).scalars().all()

        duplicate_candidates = await duplicate_matcher.predict(
            category=report.category,
            text=report.raw_text,
            lat=r_lat,
            lng=r_lng,
            candidates=active_incidents
        )

        if duplicate_candidates:
            has_onnx_signal = any(
                "e5-small-indian-duplicate" in s
                for cand in duplicate_candidates
                for s in cand.signals
            )
            dup_version = duplicate_matcher.get_model_version() if has_onnx_signal else "heuristic-v1"
            _upsert_assessment(
                session,
                report,
                "duplicate_matching",
                model_name="DuplicateMatcherAdapter",
                model_version=(dup_version or "heuristic-v1")[:50],
                confidence_score=duplicate_candidates[0].score,
                explanation=f"Identified {len(duplicate_candidates)} duplicate incident candidates",
                raw_output={"candidates": [c.model_dump() for c in duplicate_candidates]},
                is_flagged_uncertain=(duplicate_candidates[0].recommendation == "review"),
            )
    except Exception as e:
        logger.error(f"Duplicate matching failed for report {report.id}: {e}", exc_info=True)
        has_failure = True

    # Update processing state
    report.processing_state = "ai_failed" if has_failure else "ai_complete"

    # Assemble comprehensive evidence payload matching frontend contract
    evidence = EvidenceAssessmentSchema(
        linkedReports=len(report.incident_links) if report.incident_links else 1,
        temporalConsistency="aligned",
        locationConsistency="aligned",
        reusedMediaFlag=False,
        corroboratingVisual=(vision_output is not None and vision_output.finding == "possible_fire_smoke_evidence"),
        missing=[] if report.raw_text else ["user_description"],
        conflicting=[],
        text=text_output,
        voice=voice_output,
        vision=vision_output,
        duplicates=duplicate_candidates,
    )

    linked_incident_id: Optional[str] = None
    if report.incident_links:
        linked_incident_id = str(report.incident_links[0].incident_id)
    else:
        linked_inc_row = await session.scalar(
            select(IncidentReport.incident_id).where(IncidentReport.report_id == report.id)
        )
        if linked_inc_row:
            linked_incident_id = str(linked_inc_row)

    # Emit transactional outbox event (routed to operators + submitting citizen)
    outbox_payload: Dict[str, Any] = {
        "report_id": str(report.id),
        "processing_state": report.processing_state,
        "evidence": evidence.model_dump(),
    }
    if linked_incident_id:
        outbox_payload["incident_id"] = linked_incident_id
    if report.reporter_id:
        outbox_payload["reporter_id"] = str(report.reporter_id)

    await create_outbox_event(
        session=session,
        aggregate_type="Report",
        aggregate_id=report.id,
        event_type="ai.assessment.ready",
        payload=outbox_payload,
    )

    await session.commit()
    return evidence
