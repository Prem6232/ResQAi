import React from "react";
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Feather } from "@expo/vector-icons";
import { AvailableAppUpdate } from "../../services/appUpdater";
import { COLORS, SHADOWS } from "../../theme";

interface AppUpdateModalProps {
  visible: boolean;
  update: AvailableAppUpdate | null;
  installing: boolean;
  errorMsg?: string | null;
  onUpdateNow: () => void;
  onDismiss: () => void;
}

export const AppUpdateModal: React.FC<AppUpdateModalProps> = ({
  visible,
  update,
  installing,
  errorMsg,
  onUpdateNow,
  onDismiss,
}) => {
  if (!update) return null;

  const isOta = update.kind === "ota";

  return (
    <Modal visible={visible} animationType="fade" transparent>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.topRow}>
            <View style={styles.iconCircle}>
              <Feather name={isOta ? "download-cloud" : "package"} size={22} color="#1D4ED8" />
            </View>
            <View style={{ flex: 1 }}>
              <View style={styles.badge}>
                <Text style={styles.badgeText}>
                  {isOta ? "INCREMENTAL DELTA UPDATE" : `NEW VERSION v${update.versionName}`}
                </Text>
              </View>
              <Text style={styles.title}>Update Available</Text>
            </View>
          </View>

          <Text style={styles.body}>{update.releaseNotes}</Text>

          <View style={styles.infoBox}>
            <Feather name="zap" size={14} color="#047857" />
            <Text style={styles.infoText}>
              {isOta
                ? "Smart update: downloads only changed bundle/assets without reinstalling the APK."
                : "Native permissions or SDK updated — installs the latest signed APK release."}
            </Text>
          </View>

          {errorMsg ? <Text style={styles.errorText}>{errorMsg}</Text> : null}

          <View style={styles.actionsRow}>
            <TouchableOpacity
              testID="update-later-btn"
              style={styles.laterBtn}
              onPress={onDismiss}
              disabled={installing}
            >
              <Text style={styles.laterText}>Later</Text>
            </TouchableOpacity>
            <TouchableOpacity
              testID="update-now-btn"
              style={styles.updateBtn}
              onPress={onUpdateNow}
              disabled={installing}
            >
              {installing ? (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                  <Text style={styles.updateText}>
                    {isOta ? "Integrating..." : "Opening Link..."}
                  </Text>
                </View>
              ) : (
                <Text style={styles.updateText}>
                  {isOta ? "Update Now" : "Download APK"}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.55)",
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 22,
  },
  card: {
    width: "100%",
    maxWidth: 400,
    backgroundColor: COLORS.surface,
    borderRadius: 24,
    padding: 22,
    ...SHADOWS.card,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginBottom: 12,
  },
  iconCircle: {
    width: 46,
    height: 46,
    borderRadius: 16,
    backgroundColor: "#EFF6FF",
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    alignSelf: "flex-start",
    backgroundColor: "#DBEAFE",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    marginBottom: 4,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#1E40AF",
    letterSpacing: 0.4,
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  body: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textSecondary,
    marginBottom: 12,
  },
  infoBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ECFDF5",
    borderRadius: 12,
    padding: 10,
    marginBottom: 14,
  },
  infoText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: "#065F46",
  },
  errorText: {
    fontSize: 12,
    color: "#DC2626",
    marginBottom: 10,
  },
  actionsRow: {
    flexDirection: "row",
    gap: 10,
  },
  laterBtn: {
    flex: 1,
    paddingVertical: 13,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: "center",
  },
  laterText: {
    fontSize: 14,
    fontWeight: "700",
    color: COLORS.textSecondary,
  },
  updateBtn: {
    flex: 1.4,
    paddingVertical: 13,
    borderRadius: 14,
    backgroundColor: "#2563EB",
    alignItems: "center",
    justifyContent: "center",
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  updateText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#FFFFFF",
  },
});
