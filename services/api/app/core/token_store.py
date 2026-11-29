import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.redis import get_redis_client
from app.models.audit import AuditLog

logger = logging.getLogger("sentinelgrid.token_store")

_in_memory_blacklist = set()
_in_memory_refresh_tokens = {}


def _log_redis_fallback(context: str, exc: Exception) -> None:
    if "not configured" in str(exc):
        logger.debug("Redis not configured for %s; using DB/memory fallback.", context)
    else:
        logger.warning("Redis unavailable for %s, using DB/memory fallback: %s", context, exc)


async def blacklist_token(jti: str, ttl_seconds: int, db: Optional[AsyncSession] = None) -> None:
    """Store revoked token JTI with expiration TTL in Redis, or PostgreSQL when Redis is unavailable."""
    try:
        r = get_redis_client()
        await r.setex(f"blacklist:{jti}", ttl_seconds, "revoked")
        return
    except Exception as e:
        _log_redis_fallback("token blacklisting", e)

    if db is not None:
        try:
            exp_iso = (datetime.now(timezone.utc) + timedelta(seconds=max(1, ttl_seconds))).isoformat()
            db.add(
                AuditLog(
                    action="AUTH_TOKEN_REVOKED",
                    target_entity="AccessToken",
                    target_id=jti,
                    details={"expires_at": exp_iso},
                )
            )
            await db.commit()
        except Exception as db_err:
            logger.warning(f"DB blacklist fallback write failed, recording in memory: {db_err}")
    _in_memory_blacklist.add(jti)


async def is_token_blacklisted(jti: str, db: Optional[AsyncSession] = None) -> bool:
    """Check if token JTI has been revoked in Redis, PostgreSQL, or in-memory fallback."""
    try:
        r = get_redis_client()
        val = await r.get(f"blacklist:{jti}")
        return val is not None
    except Exception as e:
        _log_redis_fallback("blacklist check", e)

    if jti in _in_memory_blacklist:
        return True
    if db is not None:
        try:
            stmt = select(AuditLog).where(
                AuditLog.target_entity == "AccessToken",
                AuditLog.target_id == jti,
                AuditLog.action == "AUTH_TOKEN_REVOKED",
            )
            rows = (await db.execute(stmt)).scalars().all()
            return any(
                r.target_entity == "AccessToken" and r.target_id == jti and r.action == "AUTH_TOKEN_REVOKED"
                for r in rows
            )
        except Exception as db_err:
            logger.warning(f"DB blacklist check failed: {db_err}")
    return False


async def store_refresh_token(
    user_id: str,
    jti: str,
    ttl_days: int = 7,
    db: Optional[AsyncSession] = None,
) -> None:
    """Store active refresh token JTI in Redis, or PostgreSQL AuditLog fallback when Redis is unavailable."""
    ttl_seconds = ttl_days * 86400
    try:
        r = get_redis_client()
        await r.setex(f"refresh:{user_id}:{jti}", ttl_seconds, "active")
        return
    except Exception as e:
        _log_redis_fallback("refresh token storage", e)

    if db is not None:
        try:
            uid = uuid.UUID(str(user_id))
            exp_iso = (datetime.now(timezone.utc) + timedelta(days=ttl_days)).isoformat()
            db.add(
                AuditLog(
                    user_id=uid,
                    action="AUTH_REFRESH_ISSUED",
                    target_entity="RefreshToken",
                    target_id=jti,
                    details={"expires_at": exp_iso},
                )
            )
            await db.commit()
            _in_memory_refresh_tokens[f"{user_id}:{jti}"] = True
            return
        except Exception as db_err:
            logger.warning(f"DB refresh token fallback write failed, using memory: {db_err}")

    _in_memory_refresh_tokens[f"{user_id}:{jti}"] = True


async def verify_and_revoke_refresh_token(
    user_id: str,
    jti: str,
    db: Optional[AsyncSession] = None,
) -> bool:
    """Verify refresh token JTI exists, and atomically revoke it for rotation."""
    key = f"refresh:{user_id}:{jti}"
    try:
        r = get_redis_client()
        val = await r.get(key)
        if val is not None:
            await r.delete(key)
            return True
        return False
    except Exception as e:
        _log_redis_fallback("refresh token rotation", e)

    in_mem_key = f"{user_id}:{jti}"
    if db is not None:
        try:
            stmt = (
                select(AuditLog)
                .where(
                    AuditLog.target_entity == "RefreshToken",
                    AuditLog.target_id == jti,
                )
                .with_for_update()
            )
            rows = (await db.execute(stmt)).scalars().all()
            now = datetime.now(timezone.utc)
            matching = next(
                (
                    row
                    for row in rows
                    if row.target_entity == "RefreshToken"
                    and row.target_id == jti
                    and str(row.user_id) == str(user_id)
                    and row.action == "AUTH_REFRESH_ISSUED"
                ),
                None,
            )
            if matching is not None:
                exp_str = (matching.details or {}).get("expires_at")
                if exp_str and datetime.fromisoformat(exp_str) < now:
                    matching.action = "AUTH_REFRESH_EXPIRED"
                    await db.commit()
                    _in_memory_refresh_tokens.pop(in_mem_key, None)
                    return False
                matching.action = "AUTH_REFRESH_USED"
                await db.commit()
                _in_memory_refresh_tokens.pop(in_mem_key, None)
                return True
            if any(row.target_id == jti and row.action in {"AUTH_REFRESH_USED", "AUTH_REFRESH_EXPIRED"} for row in rows):
                _in_memory_refresh_tokens.pop(in_mem_key, None)
                return False
        except Exception as db_err:
            logger.warning(f"DB refresh token rotation fallback failed: {db_err}")

    if in_mem_key in _in_memory_refresh_tokens:
        del _in_memory_refresh_tokens[in_mem_key]
        return True
    return False
