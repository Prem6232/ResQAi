export interface NotificationItem {
  id: string;
  event_type: string;
  category: "sos" | "dispatch" | "incident" | "safety_alert" | "system" | string;
  priority: "critical" | "high" | "normal" | "low" | string;
  title: string;
  body: string;
  incident_id?: string | null;
  assignment_id?: string | null;
  data?: Record<string, unknown>;
  is_read: boolean;
  read_at?: string | null;
  created_at: string;
}

export interface NotificationListResponse {
  items: NotificationItem[];
  unread_count: number;
  total: number;
}

export interface NotificationPreferences {
  push_enabled: boolean;
  incident_updates_enabled: boolean;
  nearby_alerts_enabled: boolean;
  trusted_contact_alerts_enabled: boolean;
  quiet_hours_start?: string | null;
  quiet_hours_end?: string | null;
  critical_override_locked?: boolean;
}
