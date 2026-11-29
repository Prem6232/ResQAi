import uuid
import logging
from typing import Optional
import boto3
from botocore.client import Config
from botocore.exceptions import ClientError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.core.exceptions import AppException, ForbiddenError, NotFoundError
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
    # Audio
    "audio/webm": "audio",
    "audio/mp4": "audio",
    "audio/mpeg": "audio",
    "audio/ogg": "audio",
    "audio/wav": "audio",
    # Video
    "video/mp4": "video",
    "video/webm": "video",
    "video/quicktime": "video",
}

def get_s3_client(for_public_presign: bool = False):
    endpoint = (
        settings.S3_PUBLIC_ENDPOINT_URL
        if for_public_presign and settings.S3_PUBLIC_ENDPOINT_URL
        else settings.S3_ENDPOINT_URL
    )
    addressing = getattr(settings, "S3_ADDRESSING_STYLE", "path") or "path"
    return boto3.client(
        "s3",
        endpoint_url=endpoint or None,
        aws_access_key_id=settings.S3_ACCESS_KEY,
        aws_secret_access_key=settings.S3_SECRET_KEY,
        config=Config(signature_version="s3v4", s3={"addressing_style": addressing}),
        region_name=settings.S3_REGION or "us-east-1",
    )

def ensure_bucket_exists():
    if not (settings.S3_ENDPOINT_URL or "").strip():
        return
    s3 = get_s3_client()
    try:
        s3.head_bucket(Bucket=settings.S3_BUCKET_NAME)
    except ClientError:
        try:
            s3.create_bucket(Bucket=settings.S3_BUCKET_NAME)
            logger.info(f"Created S3 bucket: {settings.S3_BUCKET_NAME}")
        except Exception as e:
            logger.warning(f"Could not create S3 bucket: {e}")
    except Exception as e:
        logger.warning(f"S3/R2 bucket check skipped: {e}")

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
    """Generate a short-lived MinIO presigned PUT URL with size, MIME, and ownership validation."""
    if payload.file_size_bytes > MAX_FILE_SIZE_BYTES:
        raise AppException(
            code="FILE_TOO_LARGE",
            message=f"File size {payload.file_size_bytes} exceeds the 15MB limit.",
            status_code=400,
        )

    mime = payload.mime_type.lower()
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

    ensure_bucket_exists()
    s3 = get_s3_client(for_public_presign=True)

    asset_id = uuid.uuid4()
    kind = ALLOWED_MIME_TYPES[mime]
    clean_name = payload.file_name.replace(" ", "_")
    s3_key = (
        f"evidence/{current_user.id}/{asset_id}_{clean_name}"
        if current_user
        else f"evidence/{asset_id}_{clean_name}"
    )

    media_asset = MediaAsset(
        id=asset_id,
        report_id=report_uuid,
        file_type=kind,
        file_name=payload.file_name,
        s3_key=s3_key,
        file_size_bytes=payload.file_size_bytes,
        mime_type=mime,
    )
    db.add(media_asset)
    await db.commit()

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
        # Fallback URL for testing
        presigned_url = f"{public_base}/{settings.S3_BUCKET_NAME}/{s3_key}"

    return PresignedUrlResponse(
        mediaAssetId=str(asset_id),
        media_asset_id=str(asset_id),
        uploadUrl=presigned_url,
        upload_url=presigned_url,
        expiresInSeconds=900,
        expires_in_seconds=900,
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

    # Verify uploaded object size & MIME from S3 when reachable
    if (settings.S3_ENDPOINT_URL or "").strip():
        try:
            head = get_s3_client(for_public_presign=False).head_object(
                Bucket=settings.S3_BUCKET_NAME,
                Key=asset.s3_key,
            )
            real_size = int(head.get("ContentLength", 0) or 0)
            real_mime = str(head.get("ContentType") or asset.mime_type or "").split(";")[0].strip().lower()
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

    url = await get_media_url(asset.id, asset.s3_key)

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

async def get_media_url(asset_id: uuid.UUID, s3_key: str) -> str:
    """Generate temporary presigned GET URL for media download/preview."""
    s3 = get_s3_client(for_public_presign=True)
    public_base = settings.S3_PUBLIC_ENDPOINT_URL or settings.S3_ENDPOINT_URL
    try:
        url = s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": settings.S3_BUCKET_NAME, "Key": s3_key},
            ExpiresIn=3600,
        )
        return url
    except Exception as e:
        logger.warning(f"Could not generate presigned GET url: {e}")
        return f"{public_base}/{settings.S3_BUCKET_NAME}/{s3_key}"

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

    url = await get_media_url(asset.id, asset.s3_key)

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
