import React from "react";
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
} from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { COLORS, SHADOWS } from "../../theme";
import { Role, UserProfile } from "../../types";

interface RoleSwitcherModalProps {
  visible: boolean;
  currentRole: Role;
  onSelectRole?: (role: Role) => void;
  onClose: () => void;
  onLogout?: () => void;
  currentUser?: UserProfile | null;
}

export const RoleSwitcherModal: React.FC<RoleSwitcherModalProps> = ({
  visible,
  currentRole,
  onClose,
  onLogout,
  currentUser,
}) => {
  const isResponder = currentRole === "responder";

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.content}>
          <View style={styles.header}>
            <View>
              <Text style={styles.title}>Account Session</Text>
              <Text style={styles.subtitle}>
                Role switching is locked — sign out to log in with another role
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Feather name="x" size={18} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>

          <View
            style={[
              styles.roleCard,
              isResponder ? styles.responderCard : styles.citizenCard,
            ]}
          >
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isResponder ? "#DCFCE7" : "#FFE4E6" },
              ]}
            >
              <MaterialCommunityIcons
                name={isResponder ? "truck-fast" : "account-alert"}
                size={24}
                color={isResponder ? COLORS.dutyPrimary : COLORS.sosPrimary}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.roleTitle}>
                {isResponder ? "First Responder Account" : "Citizen Account"}
              </Text>
              <Text style={styles.roleDesc}>
                {isResponder
                  ? "Active responder workspace locked to your verified credentials."
                  : "Active citizen workspace locked to your verified credentials."}
              </Text>
            </View>
            <Feather name="lock" size={16} color={COLORS.textSecondary} />
          </View>

          {currentUser && (
            <View style={styles.userSection}>
              <View style={styles.userInfoCol}>
                <Text style={styles.userNameText}>{currentUser.fullName || currentUser.name}</Text>
                <Text style={styles.userEmailText}>{currentUser.email}</Text>
              </View>
            </View>
          )}

          {onLogout && (
            <TouchableOpacity
              activeOpacity={0.7}
              style={styles.logoutBtn}
              onPress={() => {
                onClose();
                onLogout();
              }}
            >
              <Feather name="log-out" size={16} color="#E11D48" />
              <Text style={styles.logoutBtnText}>Sign Out</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.6)",
    justifyContent: "center",
    alignItems: "center",
    padding: 20,
  },
  content: {
    width: "100%",
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 20,
    borderWidth: 1,
    borderColor: COLORS.border,
    ...SHADOWS.cardHover,
  },
  header: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 16,
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  subtitle: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 2,
    paddingRight: 12,
  },
  closeBtn: {
    padding: 4,
  },
  roleCard: {
    flexDirection: "row",
    alignItems: "center",
    padding: 14,
    borderRadius: 16,
    borderWidth: 1.5,
  },
  citizenCard: {
    borderColor: "#FECDD3",
    backgroundColor: "#FFF1F2",
  },
  responderCard: {
    borderColor: "#A7F3D0",
    backgroundColor: "#ECFDF5",
  },
  iconBox: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 14,
  },
  roleTitle: {
    fontSize: 15,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  roleDesc: {
    fontSize: 11,
    color: COLORS.textSecondary,
    marginTop: 2,
    lineHeight: 15,
  },
  userSection: {
    marginTop: 16,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  userInfoCol: {
    marginBottom: 4,
  },
  userNameText: {
    fontSize: 13,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  userEmailText: {
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    marginTop: 10,
    paddingVertical: 10,
    backgroundColor: "#FFF1F2",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#FECDD3",
  },
  logoutBtnText: {
    color: "#E11D48",
    fontSize: 12,
    fontWeight: "700",
  },
});
