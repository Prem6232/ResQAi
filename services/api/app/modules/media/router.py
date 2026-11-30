from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Optional

from app.core.database import get_db
from app.core.security import decode_jwt_token
from app.modules.auth.dependencies import get_current_user
from app.models.entities import User
from app.modules.media.schemas import (
    PresignedUrlRequest,
    PresignedUrlResponse,
    MediaConfirmRequest,
    MediaAssetResponse,
)
from app.modules.media.service import (
    create_presigned_upload,
    confirm_media_asset,
    get_media_asset_response,
    store_direct_media_upload,
    fetch_media_content_bytes,
)

router = APIRouter()


async def _resolve_optional_bearer_user(
    request: Request,
    db: AsyncSession,
) -> Optional[User]:
    auth_header = request.headers.get("Authorization") or ""
    if not auth_header.lower().startswith("bearer "):
        return None
    token = auth_header.split(" ", 1)[1].strip()
    try:
        payload = decode_jwt_token(token)
        user_id = payload.get("sub")
        if not user_id:
            return None
        from sqlalchemy import select
        import uuid
        return (await db.execute(select(User).where(User.id == uuid.UUID(str(user_id))))).scalar_one_or_none()
    except Exception:
        return None


@router.post(
    "/upload-url",
    response_model=PresignedUrlResponse,
    status_code=status.HTTP_200_OK,
    summary="Generate upload URL (S3 presigned or signed backend relay)"
)
async def request_upload_url(
    payload: PresignedUrlRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """
    Generate short-lived upload URL for evidence photos/audio/video.
    Uses S3/R2/MinIO when reachable, or signed PostgreSQL fallback storage.
    """
    return await create_presigned_upload(db, payload, current_user)


@router.put(
    "/{id}/upload",
    response_model=MediaAssetResponse,
    status_code=status.HTTP_200_OK,
    summary="Direct signed upload into backend storage"
)
async def direct_upload_media(
    id: str,
    request: Request,
    exp: Optional[int] = Query(default=None),
    sig: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Receive direct binary PUT uploads when S3 presigned storage is unavailable."""
    current_user = await _resolve_optional_bearer_user(request, db)
    raw_bytes = await request.body()
    content_type = request.headers.get("content-type")
    return await store_direct_media_upload(
        db=db,
        asset_id=id,
        raw_bytes=raw_bytes,
        content_type=content_type,
        current_user=current_user,
        exp=exp,
        sig=sig,
    )


@router.post(
    "/{id}/confirm",
    response_model=MediaAssetResponse,
    status_code=status.HTTP_200_OK,
    summary="Confirm media upload completion"
)
async def confirm_upload(
    id: str,
    payload: Optional[MediaConfirmRequest] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """
    Validate and confirm media upload. Optionally associates asset with a Report ID.
    """
    report_id = payload.report_id if payload else None
    return await confirm_media_asset(db, id, current_user, report_id)


@router.get(
    "/{id}/url",
    response_model=MediaAssetResponse,
    status_code=status.HTTP_200_OK,
    summary="Get temporary GET URL for media asset"
)
async def get_media_url_endpoint(
    id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user)
):
    """
    Return temporary signed URL for viewing/playing an evidence asset.
    """
    return await get_media_asset_response(db, id, current_user)


@router.get(
    "/{id}/content",
    status_code=status.HTTP_200_OK,
    summary="Stream evidence image or voice audio bytes"
)
async def get_media_content_endpoint(
    id: str,
    request: Request,
    exp: Optional[int] = Query(default=None),
    sig: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """Serve stored image/audio content authorized via signed URL or Bearer JWT."""
    current_user = await _resolve_optional_bearer_user(request, db)
    if current_user is None and (exp is None or not sig):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Missing authentication or signature")
    raw_bytes, mime_type, file_name = await fetch_media_content_bytes(
        db=db,
        asset_id=id,
        current_user=current_user,
        exp=exp,
        sig=sig,
    )
    safe_name = (file_name or "evidence").replace('"', "")
    return Response(
        content=raw_bytes,
        media_type=mime_type,
        headers={
            "Content-Disposition": f'inline; filename="{safe_name}"',
            "Cache-Control": "private, max-age=300",
        },
    )
