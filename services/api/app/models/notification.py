import uuid
from datetime import datetime
from sqlalchemy import Column, String, Boolean, DateTime, ForeignKey, Text, JSON
from sqlalchemy.dialects.postgresql import UUID
from app.core.database import Base


class Notification(Base):
    """Persistent user-facing notification inbox entry."""

    __tablename__ = "notifications"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    event_type = Column(String(100), nullable=False, index=True)
    category = Column(String(50), nullable=False, default="incident", index=True)
    priority = Column(String(20), nullable=False, default="normal")
    title = Column(String(255), nullable=False)
    body = Column(Text, nullable=False)
    incident_id = Column(UUID(as_uuid=True), nullable=True, index=True)
    assignment_id = Column(UUID(as_uuid=True), nullable=True, index=True)
    data = Column(JSON, nullable=False, default=dict)
    is_read = Column(Boolean, nullable=False, default=False, index=True)
    read_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False, index=True)


class DevicePushToken(Base):
    """Registered device push token for background/locked-screen delivery while logged in."""

    __tablename__ = "device_push_tokens"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    token = Column(String(512), unique=True, nullable=False, index=True)
    platform = Column(String(30), nullable=False, default="android")
    provider = Column(String(30), nullable=False, default="fcm")
    device_name = Column(String(120), nullable=True)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    last_seen_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)


class NotificationPreference(Base):
    """Per-user notification channel/category preferences (critical SOS/dispatch always stay enabled)."""

    __tablename__ = "notification_preferences"

    user_id = Column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    push_enabled = Column(Boolean, nullable=False, default=True)
    incident_updates_enabled = Column(Boolean, nullable=False, default=True)
    nearby_alerts_enabled = Column(Boolean, nullable=False, default=True)
    trusted_contact_alerts_enabled = Column(Boolean, nullable=False, default=True)
    quiet_hours_start = Column(String(5), nullable=True)  # "HH:MM" 24h UTC
    quiet_hours_end = Column(String(5), nullable=True)    # "HH:MM" 24h UTC
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False)
