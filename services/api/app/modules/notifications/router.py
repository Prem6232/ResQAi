from typing import Optional
from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db
from app.models.entities import User
from app.modules.auth.dependencies import get_current_user
from app.modules.notifications.schemas import (
    NotificationListResponse,
    MarkReadResponse,
    DevicePushTokenRequest,
    DevicePushTokenDeleteRequest,
    DevicePushTokenOut,
    NotificationPreferenceOut,
    NotificationPreferenceUpdate,
)
from app.modules.notifications import service

router = APIRouter()


@router.get("", response_model=NotificationListResponse, summary="List user notification inbox")
async def list_notifications(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    unread_only: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.list_user_notifications(
        db=db,
        user=current_user,
        limit=limit,
        offset=offset,
        unread_only=unread_only,
    )


@router.post("/{notification_id}/read", response_model=MarkReadResponse, summary="Mark one notification read")
async def read_notification(
    notification_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.mark_notification_read(db=db, user=current_user, notification_id=notification_id)


@router.post("/read-all", response_model=MarkReadResponse, summary="Mark all notifications read")
async def read_all_notifications(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.mark_all_notifications_read(db=db, user=current_user)


@router.delete("/{notification_id}", response_model=MarkReadResponse, summary="Dismiss notification")
async def delete_notification(
    notification_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.dismiss_notification(db=db, user=current_user, notification_id=notification_id)


@router.post("/devices", response_model=DevicePushTokenOut, status_code=status.HTTP_200_OK, summary="Register logged-in device push token")
async def register_device(
    payload: DevicePushTokenRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.register_device_token(db=db, user=current_user, req=payload)


@router.delete("/devices", summary="Deactivate device push token on logout")
async def delete_device(
    token: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    deactivated = await service.unregister_device_token(db=db, user=current_user, token=token)
    return {"deactivated": deactivated}


@router.post("/devices/unregister", summary="Unregister device push token on logout")
async def unregister_device_post(
    payload: Optional[DevicePushTokenDeleteRequest] = None,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    deactivated = await service.unregister_device_token(
        db=db,
        user=current_user,
        token=payload.token if payload else None,
    )
    return {"deactivated": deactivated}


@router.get("/preferences", response_model=NotificationPreferenceOut, summary="Get notification preferences")
async def read_preferences(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.get_user_preferences(db=db, user=current_user)


@router.put("/preferences", response_model=NotificationPreferenceOut, summary="Update notification preferences")
async def update_preferences(
    payload: NotificationPreferenceUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await service.update_user_preferences(db=db, user=current_user, req=payload)
