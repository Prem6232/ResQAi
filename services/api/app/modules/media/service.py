import hmac
import hashlib
import time
import uuid
import logging
from typing import Optional, Tuple
from urllib.parse import urlparse
import boto3
from botocore.client import Config
from botocore.exceptions import ClientError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.core.exceptions import AppException, ForbiddenError, NotFoundError
from app.core.middleware import get_request_public_base_url
from app.models.entities import Assignment, IncidentReport, MediaAsset, Report, ResponderProfile, User
from app.modules.media.schemas import (
    PresignedUrlRequest,
    PresignedUrlResponse,
    MediaAssetResponse,
)

logger = logging.getLogger("sentinelgrid.media.service")

MAX_FILE_SIZE_BYTES = 15 * 1024 * 1024 # 15 MB

ALLOWED_MIME_TYPES = {
    # Images
    "image/jpeg": "image",
    "image/jpg": "image",
    "image/png": "image",
    "image/webp": "image",
    "image/gif": "image",
    "image/heic": "image",
    "image/heif": "image",
    # Audio
    "audio/webm": "audio",
    "audio/mp4": "audio",
    "audio/m4a": "audio",
    "audio/x-m4a": "audio",
    "audio/aac": "audio",
    "audio/mpeg": "audio",
    "audio/ogg": "audio",
    "audio/wav": "audio",
    "audio/x-wav": "audio",
    "audio/3gpp": "audio",
    # Video
    "video/mp4": "video",
    "video/webm": "video",
    "video/quicktime": "video",
}


def normalize_mime_type(raw_mime: Optional[str]) -> str:
    return (raw_mime or "").split(";")[0].strip().lower()


def _is_localhost_url(url: Optional[str]) -> bool:
    if not url:
        return False
    host = (urlparse(url).hostname or "").lower()
    return host in {"localhost", "127.0.0.1", "0.0.0.0"}


def _sign_media_action(asset_id: uuid.UUID, action: str, exp: int) -> str:
    msg = f"{asset_id}:{action}:{exp}".encode("utf-8")
    return hmac.new(settings.JWT_SECRET.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def verify_signed_media_action(asset_id: str, action: str, exp: int, sig: str) -> bool:
    try:
        asset_uuid = uuid.UUID(asset_id)
    except ValueError:
        return False
    if int(time.time()) > int(exp):
        return False
    expected = _sign_media_action(asset_uuid, action, int(exp))
    return hmac.compare_digest(expected, sig or "")


def _build_backend_media_url(asset_id: uuid.UUID, action: str, expires_in: int) -> str:
    exp = int(time.time()) + expires_in
    sig = _sign_media_action(asset_id, action, exp)
    path = f"{settings.API_V1_PREFIX}/media/{asset_id}/{action}?exp={exp}&sig={sig}"
    public_base = get_request_public_base_url().rstrip("/")
    return f"{public_base}{path}" if public_base else path


def get_s3_client(for_public_presign: bool = False, fast_probe: bool = False):
    endpoint = (
        settings.S3_PUBLIC_ENDPOINT_URL
        if for_public_presign and settings.S3_PUBLIC_ENDPOINT_URL
        else settings.S3_ENDPOINT_URL
    )
    addressing = getattr(settings, "S3_ADDRESSING_STYLE", "path") or "path"
    cfg_kwargs = {"signature_version": "s3v4", "s3": {"addressing_style": addressing}}
    if fast_probe:
        cfg_kwargs["connect_timeout"] = 1
        cfg_kwargs["read_timeout"] = 2
        cfg_kwargs["retries"] = {"max_attempts": 1}
    return boto3.client(
        "s3",
        endpoint_url=endpoint or None,
        aws_access_key_id=settings.S3_ACCESS_KEY,
        aws_secret_access_key=settings.S3_SECRET_KEY,
        config=Config(**cfg_kwargs),
        region_name=settings.S3_REGION or "us-east-1",
    )


def ensure_bucket_exists() -> bool:
    endpoint = (settings.S3_ENDPOINT_URL or "").strip()
    if not endpoint:
        return False
    if (settings.ENVIRONMENT or "").lower() == "production" and _is_localhost_url(endpoint) and not (settings.S3_PUBLIC_ENDPOINT_URL or "").strip():
        return False
    s3 = get_s3_client(fast_probe=True)
    try:
        s3.head_bucket(Bucket=settings.S3_BUCKET_NAME)
        return True
    except ClientError:
        try:
            s3.create_bucket(Bucket=settings.S3_BUCKET_NAME)
            logger.info(f"Created S3 bucket: {settings.S3_BUCKET_NAME}")
            return True
        except Exception as e:
            logger.warning(f"Could not create S3 bucket: {e}")
            return False
    except Exception as e:
        logger.warning(f"S3/R2 bucket check skipped: {e}")
        return False

def extract_uploader_id_from_s3_key(s3_key: Optional[str]) -> Optional[str]:
    """Extract uploader user UUID encoded into evidence/<user_id>/<asset_id>_<name> keys."""
    if not s3_key:
        return None
    parts = s3_key.split("/")
    if len(parts) >= 3 and parts[0] == "evidence":
        try:
            return str(uuid.UUID(parts[1]))
        except ValueError:
            return None
    return None


async def _authorize_media_access(db: AsyncSession, asset: MediaAsset, user: User) -> None:
    """Enforce role and ownership access control on media assets."""
    role = (getattr(user, "role", "") or "").lower()
    if role in {"operator", "admin"}:
        return

    uploader_id = extract_uploader_id_from_s3_key(asset.s3_key)
    if uploader_id and uploader_id == str(user.id):
        return

    from sqlalchemy.orm import attributes

    try:
        report = attributes.instance_state(asset).dict.get("report")
    except Exception:
        report = getattr(asset, "report", None)
    if report is None and asset.report_id:
        report = (await db.execute(select(Report).where(Report.id == asset.report_id))).scalar_one_or_none()

    if report is not None and report.reporter_id == user.id:
        return

    if role == "responder" and asset.report_id:
        assigned_match = await db.scalar(
            select(Assignment.id)
            .join(ResponderProfile, Assignment.responder_id == ResponderProfile.id)
            .join(IncidentReport, IncidentReport.incident_id == Assignment.incident_id)
            .where(
                ResponderProfile.user_id == user.id,
                IncidentReport.report_id == asset.report_id,
            )
        )
        if assigned_match is not None:
            return

    raise ForbiddenError("You are not authorized to access or modify this media asset")


async def create_presigned_upload(
    db: AsyncSession,
    payload: PresignedUrlRequest,
    current_user: Optional[User] = None,
) -> PresignedUrlResponse:
    """Generate a short-lived upload URL (S3/R2 presigned or signed backend DB fallback)."""
    if payload.file_size_bytes > MAX_FILE_SIZE_BYTES:
        raise AppException(
            code="FILE_TOO_LARGE",
            message=f"File size {payload.file_size_bytes} exceeds the 15MB limit.",
            status_code=400,
        )

    mime = normalize_mime_type(payload.mime_type)
    if mime not in ALLOWED_MIME_TYPES:
        raise AppException(
            code="UNSUPPORTED_MEDIA_TYPE",
            message=f"MIME type '{payload.mime_type}' is not supported. Allowed: images, audio, video.",
            status_code=400,
        )

    # Parse and authorize report_id if provided
    report_uuid = None
    if payload.report_id:
        try:
            report_uuid = uuid.UUID(payload.report_id)
        except ValueError:
            raise NotFoundError("Invalid report ID")
        report = (await db.execute(select(Report).where(Report.id == report_uuid))).scalar_one_or_none()
        if not report:
            raise NotFoundError("Target report not found")
        if current_user and current_user.role not in {"operator", "admin"} and report.reporter_id != current_user.id:
            raise ForbiddenError("Cannot attach media upload to another user's report")

    s3_ready = ensure_bucket_exists()

    asset_id = uuid.uuid4()
    kind = ALLOWED_MIME_TYPES[mime]
    clean_name = payload.file_name.replace(" ", "_")
    s3_key = (
        f"evidence/{current_user.id}/{asset_id}_{clean_name}"
        if current_user
        else f"evidence/{asset_id}_{clean_name}"
    )

    storage_backend = "s3" if s3_ready else "db"

    media_asset = MediaAsset(
        id=asset_id,
        report_id=report_uuid,
        file_type=kind,
        file_name=payload.file_name,
        s3_key=s3_key,
        storage_backend=storage_backend,
        file_size_bytes=payload.file_size_bytes,
        mime_type=mime,
    )
    db.add(media_asset)
    await db.commit()

    if s3_ready:
        s3 = get_s3_client(for_public_presign=True)
        public_base = settings.S3_PUBLIC_ENDPOINT_URL or settings.S3_ENDPOINT_URL
        try:
            presigned_url = s3.generate_presigned_url(
                "put_object",
                Params={
                    "Bucket": settings.S3_BUCKET_NAME,
                    "Key": s3_key,
                    "ContentType": mime,
                },
                ExpiresIn=900,
            )
        except Exception as e:
            logger.error(f"Failed to generate presigned upload URL: {e}")
            presigned_url = f"{public_base}/{settings.S3_BUCKET_NAME}/{s3_key}"
    else:
        presigned_url = _build_backend_media_url(asset_id, "upload", expires_in=900)

    return PresignedUrlResponse(
        mediaAssetId=str(asset_id),
        media_asset_id=str(asset_id),
        uploadUrl=presigned_url,
        upload_url=presigned_url,
        expiresInSeconds=900,
        expires_in_seconds=900,
    )


async def store_direct_media_upload(
    db: AsyncSession,
    asset_id: str,
    raw_bytes: bytes,
    content_type: Optional[str] = None,
    current_user: Optional[User] = None,
    exp: Optional[int] = None,
    sig: Optional[str] = None,
) -> MediaAssetResponse:
    """Persist uploaded binary media payload directly in PostgreSQL (and S3 if configured)."""
    if len(raw_bytes) > MAX_FILE_SIZE_BYTES:
        raise AppException(
            code="FILE_TOO_LARGE",
            message=f"File size {len(raw_bytes)} exceeds the 15MB limit.",
            status_code=400,
        )

    try:
        asset_uuid = uuid.UUID(asset_id)
    except ValueError:
        raise NotFoundError("Invalid media asset ID")

    stmt = select(MediaAsset).options(selectinload(MediaAsset.report)).where(MediaAsset.id == asset_uuid)
    asset = (await db.execute(stmt)).scalar_one_or_none()
    if not asset:
        raise NotFoundError("Media asset not found")

    if current_user is not None:
        await _authorize_media_access(db, asset, current_user)
    elif not (exp is not None and sig and verify_signed_media_action(asset_id, "upload", exp, sig)):
        raise ForbiddenError("Invalid or expired upload signature")

    norm_mime = normalize_mime_type(content_type) or normalize_mime_type(asset.mime_type)
    if norm_mime and norm_mime != "application/octet-stream":
        if norm_mime not in ALLOWED_MIME_TYPES:
            raise AppException(
                code="UNSUPPORTED_MEDIA_TYPE",
                message=f"Uploaded MIME '{norm_mime}' is not allowed.",
                status_code=400,
            )
        asset.mime_type = norm_mime
        asset.file_type = ALLOWED_MIME_TYPES[norm_mime]

    asset.file_size_bytes = len(raw_bytes)
    asset.content_bytes = raw_bytes
    asset.storage_backend = "db"

    await db.commit()
    return serialize_media_asset(asset)


async def fetch_media_content_bytes(
    db: AsyncSession,
    asset_id: str,
    current_user: Optional[User] = None,
    exp: Optional[int] = None,
    sig: Optional[str] = None,
) -> Tuple[bytes, str, str]:
    """Return `(bytes, mime_type, file_name)` from PostgreSQL fallback or S3/MinIO."""
    try:
        asset_uuid = uuid.UUID(asset_id)
    except ValueError:
        raise NotFoundError("Invalid media asset ID")

    stmt = (
        select(MediaAsset)
        .options(selectinload(MediaAsset.report), selectinload(MediaAsset.report).selectinload(Report.incident_links))
        .where(MediaAsset.id == asset_uuid)
    )
    asset = (await db.execute(stmt)).scalar_one_or_none()
    if not asset:
        raise NotFoundError("Media asset not found")

    if current_user is not None:
        await _authorize_media_access(db, asset, current_user)
    elif not (exp is not None and sig and verify_signed_media_action(asset_id, "content", exp, sig)):
        raise ForbiddenError("Invalid or expired media token")

    # Ensure deferred column content_bytes is loaded explicitly
    raw = asset.content_bytes
    if raw is None and (settings.S3_ENDPOINT_URL or "").strip():
        try:
            obj = get_s3_client(for_public_presign=False, fast_probe=True).get_object(
                Bucket=settings.S3_BUCKET_NAME,
                Key=asset.s3_key,
            )
            raw = obj["Body"].read()
        except Exception as e:
            logger.warning("Failed fetching S3 media %s: %s", asset.s3_key, e)

    if raw is None:
        raise NotFoundError("Media file content has not been uploaded yet")

    return (
        raw,
        asset.mime_type or "application/octet-stream",
        asset.file_name or "evidence",
    )


async def confirm_media_asset(
    db: AsyncSession,
    asset_id: str,
    current_user: Optional[User] = None,
    report_id: Optional[str] = None,
) -> MediaAssetResponse:
    """Authorize owner, verify stored object size/MIME if present, and link to report."""
    try:
        asset_uuid = uuid.UUID(asset_id)
    except ValueError:
        raise NotFoundError("Invalid media asset ID")

    stmt = select(MediaAsset).options(selectinload(MediaAsset.report)).where(MediaAsset.id == asset_uuid)
    res = await db.execute(stmt)
    asset = res.scalar_one_or_none()

    if not asset:
        raise NotFoundError("Media asset not found")

    if current_user is not None:
        await _authorize_media_access(db, asset, current_user)

    # Verify uploaded object size & MIME from S3 when backed by S3 and reachable
    if (getattr(asset, "storage_backend", "s3") != "db") and (settings.S3_ENDPOINT_URL or "").strip():
        try:
            head = get_s3_client(for_public_presign=False, fast_probe=True).head_object(
                Bucket=settings.S3_BUCKET_NAME,
                Key=asset.s3_key,
            )
            real_size = int(head.get("ContentLength", 0) or 0)
            real_mime = normalize_mime_type(head.get("ContentType") or asset.mime_type)
            if real_size > MAX_FILE_SIZE_BYTES:
                raise AppException(400, "FILE_TOO_LARGE", f"Uploaded file ({real_size} bytes) exceeds 15MB limit.")
            if real_mime and real_mime in ALLOWED_MIME_TYPES:
                asset.mime_type = real_mime
                asset.file_type = ALLOWED_MIME_TYPES[real_mime]
            elif real_mime:
                raise AppException(400, "UNSUPPORTED_MEDIA_TYPE", f"Uploaded object MIME '{real_mime}' is not allowed.")
            if real_size > 0:
                asset.file_size_bytes = real_size
        except AppException:
            raise
        except Exception as head_err:
            logger.debug("Media head_object metadata verification skipped for %s: %s", asset.s3_key, head_err)

    if report_id:
        try:
            target_report_uuid = uuid.UUID(report_id)
        except ValueError:
            raise NotFoundError("Invalid report ID")
        target_rep = (await db.execute(select(Report).where(Report.id == target_report_uuid))).scalar_one_or_none()
        if not target_rep:
            raise NotFoundError("Target report not found")
        if current_user and current_user.role not in {"operator", "admin"} and target_rep.reporter_id != current_user.id:
            raise ForbiddenError("Cannot link media asset to another user's report")
        asset.report_id = target_report_uuid

    await db.commit()
    return serialize_media_asset(asset)


def build_media_asset_url(
    asset_id: uuid.UUID,
    s3_key: str,
    storage_backend: Optional[str] = "s3",
) -> str:
    """Build signed download URL using backend relay (DB storage) or S3/R2 presigned GET."""
    if storage_backend == "db":
        return _build_backend_media_url(asset_id, "content", expires_in=3600)

    s3 = get_s3_client(for_public_presign=True)
    public_base = settings.S3_PUBLIC_ENDPOINT_URL or settings.S3_ENDPOINT_URL
    try:
        return s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": settings.S3_BUCKET_NAME, "Key": s3_key},
            ExpiresIn=3600,
        )
    except Exception as e:
        logger.warning(f"Could not generate presigned GET url: {e}")
        return f"{public_base}/{settings.S3_BUCKET_NAME}/{s3_key}"


def serialize_media_asset(asset: MediaAsset) -> MediaAssetResponse:
    storage_backend = getattr(asset, "storage_backend", None) or "s3"
    url = build_media_asset_url(asset.id, asset.s3_key, storage_backend=storage_backend)
    return MediaAssetResponse(
        id=str(asset.id),
        kind=asset.file_type,
        fileName=asset.file_name or "evidence",
        file_name=asset.file_name or "evidence",
        mimeType=asset.mime_type or "application/octet-stream",
        mime_type=asset.mime_type or "application/octet-stream",
        sizeBytes=asset.file_size_bytes or 0,
        size_bytes=asset.file_size_bytes or 0,
        url=url,
    )


async def get_media_url(asset_id: uuid.UUID, s3_key: str, storage_backend: Optional[str] = "s3") -> str:
    """Async wrapper returning temporary download/preview URL."""
    return build_media_asset_url(asset_id, s3_key, storage_backend=storage_backend)


async def get_media_asset_response(
    db: AsyncSession,
    asset_id: str,
    current_user: Optional[User] = None,
) -> MediaAssetResponse:
    try:
        asset_uuid = uuid.UUID(asset_id)
    except ValueError:
        raise NotFoundError("Invalid media asset ID")

    stmt = select(MediaAsset).options(selectinload(MediaAsset.report)).where(MediaAsset.id == asset_uuid)
    res = await db.execute(stmt)
    asset = res.scalar_one_or_none()

    if not asset:
        raise NotFoundError("Media asset not found")

    if current_user is not None:
        await _authorize_media_access(db, asset, current_user)

    return serialize_media_asset(asset)
