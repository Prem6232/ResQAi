import { http } from "@/lib/axios";
import { normalizeUtcIso, parseUtcDate } from "@/lib/utils";

export interface AuditLogRow {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  synthetic: boolean;
}

interface RawAuditLog {
  id: string;
  createdAt?: string;
  created_at?: string;
  at?: string;
  actorEmail?: string;
  actor_email?: string;
  actor?: string;
  action?: string;
  targetId?: string;
  target_id?: string;
  target?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  ip_address?: string;
  synthetic?: boolean;
}

export async function getAuditLogs(): Promise<AuditLogRow[]> {
  const res = await http.get("/admin/audit-logs");
  const rawItems: RawAuditLog[] = Array.isArray(res.data?.items)
    ? res.data.items
    : Array.isArray(res.data)
      ? res.data
      : [];
  return rawItems
    .map((l) => {
      const rawAt = l.at || l.createdAt || l.created_at || new Date().toISOString();
      return {
        id: String(l.id),
        at: normalizeUtcIso(rawAt),
        actor: l.actorEmail || l.actor_email || l.actor || "system",
        action: l.action || "SYSTEM_EVENT",
        target: l.target || l.targetId || l.target_id || "general",
        details: l.details && typeof l.details === "object" ? l.details : undefined,
        ipAddress: l.ipAddress || l.ip_address || undefined,
        synthetic: Boolean(l.synthetic ?? false),
      };
    })
    .sort((a, b) => parseUtcDate(b.at).getTime() - parseUtcDate(a.at).getTime());
}
