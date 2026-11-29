import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck, ShieldAlert, SlidersHorizontal, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { playAlertChime } from "@/lib/audioAlerts";
import { useAuth } from "@/hooks/useAuth";
import { WebSocketCtx } from "@/context/webSocketStore";
import type { NotificationItem, NotificationPreferences } from "@/types/notification";

const PRIO_CLASSES: Record<string, string> = {
  critical: "border-rose-200 bg-rose-50/80 text-rose-900",
  high: "border-amber-200 bg-amber-50/70 text-amber-900",
  normal: "border-slate-200 bg-white text-slate-900",
  low: "border-slate-200 bg-slate-50 text-slate-700",
};

function routeForNotification(role: string, item: NotificationItem): string | null {
  const screen = String(item.data?.target_screen || "");
  if (role === "operator") {
    if (screen === "operator_queue") return "/operator/queue";
    if (screen === "operator_roster") return "/operator/responders";
    if (item.incident_id) return `/operator/incidents/${item.incident_id}`;
    return "/operator";
  }
  if (role === "responder") return "/responder";
  if (role === "citizen") {
    if (screen === "citizen_alerts") return "/citizen/alerts";
    return "/citizen/reports";
  }
  return null;
}

export function NotificationBell() {
  const { user } = useAuth();
  const wsCtx = useContext(WebSocketCtx);
  const navigate = useNavigate();

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"inbox" | "prefs">("inbox");
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [prefs, setPrefs] = useState<NotificationPreferences>({
    push_enabled: true,
    incident_updates_enabled: true,
    nearby_alerts_enabled: true,
    trusted_contact_alerts_enabled: true,
    critical_override_locked: true,
  });
  const seenWsIds = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    if (!user || user.activeRole === "admin") return;
    if (typeof api.notifications !== "function") return;
    const inbox = await api.notifications(40, false);
    setItems(inbox.items);
    setUnreadCount(inbox.unread_count);
    if (typeof api.notificationPreferences === "function") {
      try {
        const p = await api.notificationPreferences();
        setPrefs(p);
      } catch {
        // ignore if partial mock or transient network error
      }
    }
  }, [user]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const events = wsCtx?.events || [];
    for (const ev of events) {
      if (ev.type !== "notification.created" || seenWsIds.current.has(ev.id)) continue;
      seenWsIds.current.add(ev.id);
      const n = ev.payload as unknown as NotificationItem;
      if (!n?.id) continue;

      setItems((prev) => [n, ...prev.filter((p) => p.id !== n.id)]);
      setUnreadCount((c) => c + 1);
      if (n.priority === "critical" || n.priority === "high") {
        playAlertChime(n.priority === "critical" ? "offer" : "dispatch");
        if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
          try {
            new Notification(n.title, { body: n.body });
          } catch {
            // ignore unsupported desktop notification constructor
          }
        }
      }
    }
  }, [wsCtx?.events]);

  if (!user || user.activeRole === "admin") return null;

  const browserNotifDefault =
    typeof window !== "undefined" && "Notification" in window && Notification.permission === "default";

  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Open notifications"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void refresh();
        }}
        className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 shadow-xs transition hover:bg-slate-50"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-[18px] items-center justify-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 z-50 mt-2 w-96 max-w-[92vw] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <div>
              <p className="text-sm font-bold text-slate-900">Notifications</p>
              <p className="text-[11px] text-slate-500">
                {unreadCount > 0 ? `${unreadCount} unread` : "All caught up"}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                title="Preferences"
                onClick={() => setTab((t) => (t === "inbox" ? "prefs" : "inbox"))}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <SlidersHorizontal className="h-4 w-4" />
              </button>
              {tab === "inbox" && unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setItems((prev) => prev.map((x) => ({ ...x, is_read: true })));
                    setUnreadCount(0);
                    void api.markAllNotificationsRead();
                  }}
                  className="inline-flex items-center gap-1 rounded-md bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  Mark all
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {browserNotifDefault && tab === "inbox" && (
            <div className="flex items-center justify-between border-b border-blue-100 bg-blue-50 px-4 py-2 text-[11px] text-blue-900">
              <span>Enable browser alerts for SOS & dispatch?</span>
              <button
                type="button"
                onClick={() => void Notification.requestPermission()}
                className="rounded bg-blue-600 px-2 py-0.5 font-semibold text-white"
              >
                Allow
              </button>
            </div>
          )}

          {tab === "inbox" ? (
            <div className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
              {items.length === 0 ? (
                <div className="px-4 py-10 text-center text-xs text-slate-500">
                  No notifications yet.
                </div>
              ) : (
                items.map((item) => {
                  const tone = PRIO_CLASSES[item.priority] || PRIO_CLASSES.normal;
                  return (
                    <div
                      key={item.id}
                      onClick={() => {
                        if (!item.is_read) {
                          setItems((prev) =>
                            prev.map((p) => (p.id === item.id ? { ...p, is_read: true } : p))
                          );
                          setUnreadCount((c) => Math.max(0, c - 1));
                          void api.markNotificationRead(item.id).then(setUnreadCount);
                        }
                        const dest = routeForNotification(user.activeRole, item);
                        setOpen(false);
                        if (dest) navigate(dest);
                      }}
                      className={`cursor-pointer border-l-4 px-4 py-3 transition hover:brightness-98 ${tone} ${
                        item.is_read ? "opacity-70" : ""
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-xs font-bold">{item.title}</p>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setItems((prev) => prev.filter((p) => p.id !== item.id));
                            void api.dismissNotification(item.id).then(setUnreadCount);
                          }}
                          className="text-slate-400 hover:text-slate-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <p className="mt-0.5 text-xs leading-snug text-slate-700">{item.body}</p>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div className="space-y-3 p-4 text-xs">
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-rose-900">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>Critical SOS & active 90s dispatch alerts remain locked ON for safety.</span>
              </div>
              {(
                [
                  ["push_enabled", "Desktop / Background Push Alerts"],
                  ["incident_updates_enabled", "Incident Status Updates"],
                  ["nearby_alerts_enabled", "Nearby Safety Broadcasts"],
                  ["trusted_contact_alerts_enabled", "Trusted Contact SOS Alerts"],
                ] as const
              ).map(([key, label]) => (
                <label key={key} className="flex items-center justify-between py-1">
                  <span className="font-medium text-slate-800">{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[key])}
                    onChange={(e) => {
                      const patch = { [key]: e.target.checked };
                      setPrefs((prev) => ({ ...prev, ...patch }));
                      void api.updateNotificationPreferences(patch);
                    }}
                  />
                </label>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
