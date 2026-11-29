"""0003_notification_module

Revision ID: 0003_notifications
Revises: 0002_media_nullable
Create Date: 2026-11-29 20:15:00.000000

"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = '0003_notifications'
down_revision: Union[str, None] = '0002_media_nullable'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'notifications',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('event_type', sa.String(length=100), nullable=False),
        sa.Column('category', sa.String(length=50), nullable=False, server_default='incident'),
        sa.Column('priority', sa.String(length=20), nullable=False, server_default='normal'),
        sa.Column('title', sa.String(length=255), nullable=False),
        sa.Column('body', sa.Text(), nullable=False),
        sa.Column('incident_id', postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column('assignment_id', postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column('data', sa.JSON(), nullable=False, server_default=sa.text("'{}'::json")),
        sa.Column('is_read', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('read_at', sa.DateTime(), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
    )
    op.create_index('ix_notifications_user_id', 'notifications', ['user_id'])
    op.create_index('ix_notifications_event_type', 'notifications', ['event_type'])
    op.create_index('ix_notifications_category', 'notifications', ['category'])
    op.create_index('ix_notifications_incident_id', 'notifications', ['incident_id'])
    op.create_index('ix_notifications_assignment_id', 'notifications', ['assignment_id'])
    op.create_index('ix_notifications_is_read', 'notifications', ['is_read'])
    op.create_index('ix_notifications_created_at', 'notifications', ['created_at'])

    op.create_table(
        'device_push_tokens',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True, nullable=False),
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('token', sa.String(length=512), nullable=False),
        sa.Column('platform', sa.String(length=30), nullable=False, server_default='android'),
        sa.Column('provider', sa.String(length=30), nullable=False, server_default='fcm'),
        sa.Column('device_name', sa.String(length=120), nullable=True),
        sa.Column('is_active', sa.Boolean(), nullable=False, server_default=sa.text('true')),
        sa.Column('last_seen_at', sa.DateTime(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
    )
    op.create_index('ix_device_push_tokens_user_id', 'device_push_tokens', ['user_id'])
    op.create_index('ix_device_push_tokens_token', 'device_push_tokens', ['token'], unique=True)
    op.create_index('ix_device_push_tokens_is_active', 'device_push_tokens', ['is_active'])

    op.create_table(
        'notification_preferences',
        sa.Column('user_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('users.id', ondelete='CASCADE'), primary_key=True, nullable=False),
        sa.Column('push_enabled', sa.Boolean(), nullable=False, server_default=sa.text('true')),
        sa.Column('incident_updates_enabled', sa.Boolean(), nullable=False, server_default=sa.text('true')),
        sa.Column('nearby_alerts_enabled', sa.Boolean(), nullable=False, server_default=sa.text('true')),
        sa.Column('trusted_contact_alerts_enabled', sa.Boolean(), nullable=False, server_default=sa.text('true')),
        sa.Column('quiet_hours_start', sa.String(length=5), nullable=True),
        sa.Column('quiet_hours_end', sa.String(length=5), nullable=True),
        sa.Column('updated_at', sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table('notification_preferences')
    op.drop_index('ix_device_push_tokens_is_active', table_name='device_push_tokens')
    op.drop_index('ix_device_push_tokens_token', table_name='device_push_tokens')
    op.drop_index('ix_device_push_tokens_user_id', table_name='device_push_tokens')
    op.drop_table('device_push_tokens')
    op.drop_index('ix_notifications_created_at', table_name='notifications')
    op.drop_index('ix_notifications_is_read', table_name='notifications')
    op.drop_index('ix_notifications_assignment_id', table_name='notifications')
    op.drop_index('ix_notifications_incident_id', table_name='notifications')
    op.drop_index('ix_notifications_category', table_name='notifications')
    op.drop_index('ix_notifications_event_type', table_name='notifications')
    op.drop_index('ix_notifications_user_id', table_name='notifications')
    op.drop_table('notifications')
