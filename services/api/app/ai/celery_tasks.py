import uuid
import asyncio
import logging
from typing import Dict, Any, List
from datetime import datetime
from celery.signals import worker_process_init
from app.core.celery_app import celery_app
from app.core.config import settings
from app.core.database import AsyncSessionLocal
from app.core.outbox import claim_pending_outbox_events, mark_outbox_event_published, mark_outbox_event_failed
from app.ai.pipeline import execute_report_ai_pipeline
from app.ai.warmup import preload_live_models

logger = logging.getLogger("sentinelgrid.ai.tasks")


@worker_process_init.connect
def _warmup_ai_models_on_worker_init(**_kwargs) -> None:
    if settings.AI_ADAPTER_MODE != "mock":
        preload_live_models()

async def async_process_report_ai(report_id_str: str) -> Dict[str, Any]:
    """Execute AI pipeline inside an async database session."""
    report_uuid = uuid.UUID(report_id_str)
    async with AsyncSessionLocal() as session:
        try:
            evidence = await execute_report_ai_pipeline(session, report_uuid)
            return evidence.model_dump() if evidence else {}
        except Exception as e:
            logger.error(f"Error in async_process_report_ai for report {report_id_str}: {e}", exc_info=True)
            raise

@celery_app.task(name="app.ai.celery_tasks.process_report_ai_task", bind=True, max_retries=3)
def process_report_ai_task(self, report_id_str: str) -> Dict[str, Any]:
    """Celery task worker invoking AI triage pipeline."""
    try:
        return asyncio.run(async_process_report_ai(report_id_str))
    except Exception as exc:
        logger.error(f"process_report_ai_task failure: {exc}. Retrying...")
        raise self.retry(exc=exc, countdown=2 ** self.request.retries)

async def async_relay_outbox_events(batch_size: int = 50) -> int:
    """
    Relay worker claiming pending events using FOR UPDATE SKIP LOCKED, releasing DB
    row locks before executing AI pipelines, retrying on error, and pruning stale events.
    """
    from sqlalchemy import delete, select
    from datetime import timedelta
    from app.models.outbox import OutboxEvent

    total_processed = 0
    _AI_EVENT_TYPES = {"report.created", "OUTBOX_SOS_CREATED", "citizen.report_submitted", "citizen.sos_created"}

    for _pass in range(2):
        ai_triggered = False
        async with AsyncSessionLocal() as session:
            claimed = await claim_pending_outbox_events(session, batch_size=batch_size)
            if not claimed:
                break
            claimed_snapshots = [
                {
                    "id": ev.id,
                    "event_type": ev.event_type,
                    "aggregate_id": ev.aggregate_id,
                }
                for ev in claimed
            ]
            # Mark claimed rows 'processing' and commit immediately to release FOR UPDATE locks
            for ev in claimed:
                ev.status = "processing"
            await session.commit()

        for snap in claimed_snapshots:
            ev_id = snap["id"]
            ev_type = snap["event_type"]
            agg_id = snap["aggregate_id"]
            work_failed = False

            if ev_type in _AI_EVENT_TYPES:
                ai_triggered = True
                try:
                    await async_process_report_ai(str(agg_id))
                except Exception as pipe_err:
                    work_failed = True
                    logger.error("AI processing during relay failed for event %s: %s", ev_id, pipe_err, exc_info=True)

            async with AsyncSessionLocal() as finalize_session:
                ev_row = (await finalize_session.execute(select(OutboxEvent).where(OutboxEvent.id == ev_id))).scalar_one_or_none()
                if ev_row is None:
                    continue
                if work_failed:
                    ev_row.retry_count += 1
                    ev_row.processed_at = datetime.utcnow()
                    if ev_row.retry_count >= 5:
                        ev_row.status = "failed"
                        logger.error("Outbox event %s (%s) permanently failed after 5 retries", ev_id, ev_type)
                    else:
                        ev_row.status = "pending"
                    await finalize_session.commit()
                    continue

                ev_row.status = "published"
                ev_row.processed_at = datetime.utcnow()
                await finalize_session.commit()
                total_processed += 1

                try:
                    from app.modules.realtime import broadcast_outbox_event
                    await broadcast_outbox_event(ev_row)
                except Exception as b_err:
                    logger.warning(f"Realtime broadcast for outbox event {ev_row.id} failed: {b_err}")

                try:
                    from app.modules.notifications import emit_notifications_safe
                    await emit_notifications_safe(
                        finalize_session,
                        event_type=ev_row.event_type,
                        payload=ev_row.payload if isinstance(ev_row.payload, dict) else {},
                        outbox_event_id=ev_row.id,
                    )
                except Exception as n_err:
                    logger.warning(f"Notification fanout for outbox event {ev_row.id} failed: {n_err}")

        if not ai_triggered:
            break

    return total_processed


async def async_prune_old_outbox_events(older_than_hours: int = 24) -> int:
    """Prune published outbox events older than retention horizon."""
    from datetime import timedelta
    from sqlalchemy import delete
    from app.models.outbox import OutboxEvent

    cutoff = datetime.utcnow() - timedelta(hours=older_than_hours)
    async with AsyncSessionLocal() as session:
        res = await session.execute(
            delete(OutboxEvent).where(
                OutboxEvent.status == "published",
                OutboxEvent.processed_at < cutoff,
            )
        )
        await session.commit()
        return int(res.rowcount or 0)

@celery_app.task(name="app.ai.celery_tasks.relay_outbox_events_task")
def relay_outbox_events_task() -> int:
    """Periodic task executed by Celery Beat every 2 seconds."""
    return asyncio.run(async_relay_outbox_events())

async def async_check_expired_assignment_offers() -> int:
    """Background routine to auto-expire offers past their 90s deadline."""
    from app.modules.responder.service import auto_expire_assignment_offers
    async with AsyncSessionLocal() as session:
        try:
            return await auto_expire_assignment_offers(session)
        except Exception as e:
            logger.error(f"Error checking expired assignment offers: {e}", exc_info=True)
            return 0

@celery_app.task(name="app.ai.celery_tasks.check_expired_assignment_offers_task")
def check_expired_assignment_offers_task() -> int:
    """Periodic task executed by Celery Beat every 10 seconds."""
    return asyncio.run(async_check_expired_assignment_offers())

