from typing import Optional, List, Dict, Any
from datetime import datetime
from pydantic import BaseModel, Field


class NotificationOut(BaseModel):
    id: str
    event_type: str
    category: str
    priority: str
    title: str
    body: str
    incident_id: Optional[str] = None
    assignment_id: Optional[str] = None
    data: Dict[str, Any] = Field(default_factory=dict)
    is_read: bool
    read_at: Optional[datetime] = None
    created_at: datetime


class NotificationListResponse(BaseModel):
    items: List[NotificationOut]
    unread_count: int
    total: int


class MarkReadResponse(BaseModel):
    unread_count: int
    updated: int = 1


class DevicePushTokenRequest(BaseModel):
    token: str = Field(..., min_length=8, max_length=512)
    platform: str = Field(default="android")
    provider: str = Field(default="fcm")
    device_name: Optional[str] = Field(default=None, max_length=120)


class DevicePushTokenDeleteRequest(BaseModel):
    token: str = Field(..., min_length=8, max_length=512)


class DevicePushTokenOut(BaseModel):
    id: str
    platform: str
    provider: str
    is_active: bool
    last_seen_at: datetime


class NotificationPreferenceOut(BaseModel):
    push_enabled: bool = True
    incident_updates_enabled: bool = True
    nearby_alerts_enabled: bool = True
    trusted_contact_alerts_enabled: bool = True
    quiet_hours_start: Optional[str] = None
    quiet_hours_end: Optional[str] = None
    critical_override_locked: bool = True


class NotificationPreferenceUpdate(BaseModel):
    push_enabled: Optional[bool] = None
    incident_updates_enabled: Optional[bool] = None
    nearby_alerts_enabled: Optional[bool] = None
    trusted_contact_alerts_enabled: Optional[bool] = None
    quiet_hours_start: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    quiet_hours_end: Optional[str] = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
