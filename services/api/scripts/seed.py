import asyncio
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from sqlalchemy import delete, select

from app.core.database import AsyncSessionLocal
from app.core.security import get_password_hash
from app.models.entities import (
    AIAssessment,
    Assignment,
    AssignmentEvent,
    AuditLog,
    Incident,
    IncidentReport,
    IncidentStatusEvent,
    MediaAsset,
    OperatingArea,
    OutboxEvent,
    Report,
    ResponderProfile,
    TrustedContact,
    User,
)


async def seed_database() -> None:
    """
    Bootstrap an initial administrator account only when explicit environment credentials
    (BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD) are provided.
    Never seeds demo accounts, default passwords, or sample incidents/responders.
    """
    from app.core.config import settings

    if settings.ENVIRONMENT.lower() == "production" and os.getenv("SEED_DEMO_DATA", "").lower() != "true":
        print("[SKIP] Admin bootstrap / seeding skipped in production without explicit override.")
        return

    admin_email = (os.getenv("BOOTSTRAP_ADMIN_EMAIL") or "").strip()
    admin_password = (os.getenv("BOOTSTRAP_ADMIN_PASSWORD") or "").strip()
    admin_name = (os.getenv("BOOTSTRAP_ADMIN_NAME") or "Platform Administrator").strip()

    if not admin_email or not admin_password:
        print("[SKIP] No dummy data seeded. Set BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD to create an initial admin.")
        return

    if len(admin_password) < 8:
        raise ValueError("BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters.")

    async with AsyncSessionLocal() as session:
        existing = (await session.execute(select(User).where(User.email == admin_email))).scalar_one_or_none()
        if existing:
            print(f"[INFO] Admin account '{admin_email}' already exists.")
            return

        admin_user = User(
            email=admin_email,
            hashed_password=get_password_hash(admin_password),
            full_name=admin_name,
            role="admin",
            is_active=True,
        )
        session.add(admin_user)
        await session.commit()
        print(f"[SUCCESS] Created initial administrator '{admin_email}'.")


async def purge_all_tables() -> None:
    """Truncate/delete all operational and demo rows across all database tables."""
    async with AsyncSessionLocal() as session:
        for model in (
            AssignmentEvent,
            Assignment,
            IncidentStatusEvent,
            IncidentReport,
            AIAssessment,
            MediaAsset,
            OutboxEvent,
            Report,
            Incident,
            TrustedContact,
            ResponderProfile,
            OperatingArea,
            AuditLog,
            User,
        ):
            await session.execute(delete(model))
        await session.commit()
        print("[SUCCESS] Cleared all database table rows.")


if __name__ == "__main__":
    if "--purge-all" in sys.argv:
        asyncio.run(purge_all_tables())
    else:
        asyncio.run(seed_database())
