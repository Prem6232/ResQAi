import React, { useState, useEffect } from "react";
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Switch,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Feather } from "@expo/vector-icons";
import { COLORS, SHADOWS } from "../../theme";
import { NotificationItem, NotificationPreferences } from "../../types";

interface NotificationInboxModalProps {
  visible: boolean;
  notifications: NotificationItem[];
  unreadCount: number;
  preferences: NotificationPreferences;
  onClose: () => void;
  onRefresh: () => void;
  onMarkRead: (item: NotificationItem) => void;
  onMarkAllRead: () => void;
  onDismiss: (id: string) => void;
  onUpdatePreferences: (patch: Partial<NotificationPreferences>) => Promise<void>;
}

const PRIORITY_STYLE: Record<string, { bg: string; border: string; badge: string; text: string }> = {
  critical: { bg: "#FFF1F2", border: "#FDA4AF", badge: "#E11D48", text: "#9F1239" },
  high: { bg: "#FFFBEB", border: "#FCD34D", badge: "#D97706", text: "#92400E" },
  normal: { bg: "#F8FAFC", border: "#E2E8F0", badge: "#2563EB", text: "#1E40AF" },
  low: { bg: "#F8FAFC", border: "#E2E8F0", badge: "#64748B", text: "#475569" },
};

function formatTimeAgo(iso: string): string {
  try {
    const diffMs = Date.now() - new Date(iso).getTime();
    const mins = Math.max(0, Math.floor(diffMs / 60000));
    if (mins < 1) return "Just now";
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
  } catch {
    return "";
  }
}

export const NotificationInboxModal: React.FC<NotificationInboxModalProps> = ({
  visible,
  notifications,
  unreadCount,
  preferences,
  onClose,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onDismiss,
  onUpdatePreferences,
}) => {
  const [tab, setTab] = useState<"inbox" | "prefs">("inbox");
  const [unreadOnly, setUnreadOnly] = useState(false);

  useEffect(() => {
    if (visible) onRefresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const visibleItems = unreadOnly ? notifications.filter((n) => !n.is_read) : notifications;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.container} edges={["top", "bottom"]}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Notifications</Text>
            <Text style={styles.subtitle}>
              {unreadCount > 0 ? `${unreadCount} unread alert${unreadCount === 1 ? "" : "s"}` : "All caught up"}
            </Text>
          </View>
          <View style={styles.headerActions}>
            {tab === "inbox" && unreadCount > 0 && (
              <TouchableOpacity style={styles.markAllBtn} onPress={onMarkAllRead}>
                <Text style={styles.markAllText}>Mark all read</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Feather name="x" size={20} color={COLORS.textPrimary} />
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.tabBar}>
          <TouchableOpacity
            style={[styles.tabBtn, tab === "inbox" && styles.tabBtnActive]}
            onPress={() => setTab("inbox")}
          >
            <Text style={[styles.tabText, tab === "inbox" && styles.tabTextActive]}>
              Inbox ({notifications.length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, tab === "prefs" && styles.tabBtnActive]}
            onPress={() => setTab("prefs")}
          >
            <Text style={[styles.tabText, tab === "prefs" && styles.tabTextActive]}>
              Preferences
            </Text>
          </TouchableOpacity>
        </View>

        {tab === "inbox" ? (
          <View style={{ flex: 1 }}>
            <View style={styles.filterRow}>
              <TouchableOpacity
                style={[styles.chip, !unreadOnly && styles.chipActive]}
                onPress={() => setUnreadOnly(false)}
              >
                <Text style={[styles.chipText, !unreadOnly && styles.chipTextActive]}>All</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.chip, unreadOnly && styles.chipActive]}
                onPress={() => setUnreadOnly(true)}
              >
                <Text style={[styles.chipText, unreadOnly && styles.chipTextActive]}>
                  Unread ({unreadCount})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.refreshChip} onPress={onRefresh}>
                <Feather name="refresh-cw" size={13} color={COLORS.textSecondary} />
                <Text style={styles.refreshText}>Refresh</Text>
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
              {visibleItems.length === 0 ? (
                <View style={styles.emptyBox}>
                  <Feather name="bell-off" size={28} color="#94A3B8" />
                  <Text style={styles.emptyTitle}>No notifications yet</Text>
                  <Text style={styles.emptySub}>
                    SOS receipts, responder updates, dispatch offers, and safety alerts will appear here.
                  </Text>
                </View>
              ) : (
                visibleItems.map((item) => {
                  const st = PRIORITY_STYLE[item.priority] || PRIORITY_STYLE.normal;
                  return (
                    <TouchableOpacity
                      key={item.id}
                      activeOpacity={0.8}
                      onPress={() => onMarkRead(item)}
                      style={[
                        styles.card,
                        { backgroundColor: st.bg, borderColor: st.border },
                        item.is_read && styles.cardRead,
                      ]}
                    >
                      <View style={styles.cardTop}>
                        <View style={styles.badgeRow}>
                          {!item.is_read && <View style={[styles.unreadDot, { backgroundColor: st.badge }]} />}
                          <Text style={[styles.prioTag, { color: st.text }]}>
                            {item.priority.toUpperCase()}
                          </Text>
                          <Text style={styles.timeText}>{formatTimeAgo(item.created_at)}</Text>
                        </View>
                        <TouchableOpacity
                          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          onPress={() => onDismiss(item.id)}
                        >
                          <Feather name="trash-2" size={14} color="#94A3B8" />
                        </TouchableOpacity>
                      </View>
                      <Text style={styles.cardTitle}>{item.title}</Text>
                      <Text style={styles.cardBody}>{item.body}</Text>
                    </TouchableOpacity>
                  );
                })
              )}
            </ScrollView>
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator={false}>
            <View style={styles.safetyLockBanner}>
              <Feather name="shield" size={16} color="#BE123C" />
              <Text style={styles.safetyLockText}>
                Critical SOS beacons, Trusted Contact SOS alerts, evacuations, and 90s dispatch offers stay enabled even when non-critical updates are muted.
              </Text>
            </View>

            <View style={styles.prefCard}>
              <View style={styles.prefRow}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.prefTitle}>Background Push Notifications</Text>
                  <Text style={styles.prefDesc}>Receive alerts when screen is off or app is closed</Text>
                </View>
                <Switch
                  value={preferences.push_enabled}
                  onValueChange={(v) => void onUpdatePreferences({ push_enabled: v })}
                />
              </View>

              <View style={styles.prefDivider} />
              <View style={styles.prefRow}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.prefTitle}>Incident Status Updates</Text>
                  <Text style={styles.prefDesc}>Verification, triage, responder ETA, and resolution updates</Text>
                </View>
                <Switch
                  value={preferences.incident_updates_enabled}
                  onValueChange={(v) => void onUpdatePreferences({ incident_updates_enabled: v })}
                />
              </View>

              <View style={styles.prefDivider} />
              <View style={styles.prefRow}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.prefTitle}>Nearby Safety Broadcasts</Text>
                  <Text style={styles.prefDesc}>Non-critical hazard notices near your location</Text>
                </View>
                <Switch
                  value={preferences.nearby_alerts_enabled}
                  onValueChange={(v) => void onUpdatePreferences({ nearby_alerts_enabled: v })}
                />
              </View>

              <View style={styles.prefDivider} />
              <View style={styles.prefRow}>
                <View style={{ flex: 1, paddingRight: 12 }}>
                  <Text style={styles.prefTitle}>Trusted Contact SOS Alerts</Text>
                  <Text style={styles.prefDesc}>Receive urgent SOS alerts if a registered contact triggers SOS</Text>
                </View>
                <Switch
                  value={preferences.trusted_contact_alerts_enabled}
                  onValueChange={(v) => void onUpdatePreferences({ trusted_contact_alerts_enabled: v })}
                />
              </View>
            </View>
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 20,
    paddingVertical: 14,
    backgroundColor: COLORS.surface,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  title: { fontSize: 19, fontWeight: "800", color: COLORS.textPrimary },
  subtitle: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  headerActions: { flexDirection: "row", alignItems: "center", gap: 10 },
  markAllBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: "#EFF6FF",
  },
  markAllText: { fontSize: 12, fontWeight: "700", color: COLORS.brandBlue },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#F1F5F9",
    alignItems: "center",
    justifyContent: "center",
  },
  tabBar: {
    flexDirection: "row",
    backgroundColor: COLORS.surface,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: "#E2E8F0",
  },
  tabBtn: { paddingVertical: 12, marginRight: 20, borderBottomWidth: 2, borderBottomColor: "transparent" },
  tabBtnActive: { borderBottomColor: COLORS.brandBlue },
  tabText: { fontSize: 13, fontWeight: "700", color: COLORS.textSecondary },
  tabTextActive: { color: COLORS.brandBlue },
  filterRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingTop: 12 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  chipActive: { backgroundColor: COLORS.brandBlue, borderColor: COLORS.brandBlue },
  chipText: { fontSize: 12, fontWeight: "700", color: COLORS.textSecondary },
  chipTextActive: { color: "#FFFFFF" },
  refreshChip: {
    marginLeft: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  refreshText: { fontSize: 12, fontWeight: "600", color: COLORS.textSecondary },
  scrollBody: { padding: 16, gap: 10 },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    ...SHADOWS.card,
  },
  cardRead: { opacity: 0.72 },
  cardTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 6 },
  badgeRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
  prioTag: { fontSize: 10, fontWeight: "800", letterSpacing: 0.4 },
  timeText: { fontSize: 11, color: "#64748B" },
  cardTitle: { fontSize: 14, fontWeight: "800", color: COLORS.textPrimary, marginBottom: 3 },
  cardBody: { fontSize: 13, color: "#334155", lineHeight: 18 },
  emptyBox: { alignItems: "center", justifyContent: "center", paddingVertical: 60, paddingHorizontal: 24 },
  emptyTitle: { fontSize: 15, fontWeight: "700", color: COLORS.textPrimary, marginTop: 10 },
  emptySub: { fontSize: 12, color: COLORS.textSecondary, textAlign: "center", marginTop: 4, lineHeight: 18 },
  safetyLockBanner: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    backgroundColor: "#FFF1F2",
    borderColor: "#FECDD3",
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    marginBottom: 4,
  },
  safetyLockText: { flex: 1, fontSize: 12, color: "#9F1239", lineHeight: 17, fontWeight: "600" },
  prefCard: {
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 14,
  },
  prefRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 6 },
  prefTitle: { fontSize: 14, fontWeight: "700", color: COLORS.textPrimary },
  prefDesc: { fontSize: 12, color: COLORS.textSecondary, marginTop: 2 },
  prefDivider: { height: 1, backgroundColor: "#F1F5F9", marginVertical: 8 },
});
