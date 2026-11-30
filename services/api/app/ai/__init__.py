from typing import Any

__all__ = [
    "execute_report_ai_pipeline",
    "process_report_ai_task",
    "relay_outbox_events_task",
    "async_process_report_ai",
    "async_relay_outbox_events",
]


def __getattr__(name: str) -> Any:
    if name == "execute_report_ai_pipeline":
        from app.ai.pipeline import execute_report_ai_pipeline
        return execute_report_ai_pipeline
    if name in {
        "process_report_ai_task",
        "relay_outbox_events_task",
        "async_process_report_ai",
        "async_relay_outbox_events",
    }:
        from app.ai import celery_tasks
        return getattr(celery_tasks, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
