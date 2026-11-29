import React, { useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Image,
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import { COLORS } from "../../theme";
import { Role, UserProfile } from "../../types";
import { mobileApi } from "../../services/api";

type SignupRole = "citizen" | "responder" | "operator";
type ResponderTypeOption = "campus_security" | "medical_volunteer" | "fire_warden" | "volunteer";

const SIGNUP_ROLES: { value: SignupRole; label: string; desc: string }[] = [
  { value: "citizen", label: "Citizen", desc: "SOS beacons & emergency reports" },
  { value: "responder", label: "Field Responder", desc: "Medical, fire, rescue, or security unit" },
  { value: "operator", label: "Control Room Operator", desc: "Dispatch & incident triage desk" },
];

const RESPONDER_TYPES: { value: ResponderTypeOption; label: string }[] = [
  { value: "campus_security", label: "Security" },
  { value: "medical_volunteer", label: "Medical" },
  { value: "fire_warden", label: "Fire" },
  { value: "volunteer", label: "Volunteer" },
];

const CAPABILITY_CHIPS: { value: string; label: string }[] = [
  { value: "first_aid", label: "First Aid" },
  { value: "firefighting", label: "Firefighting" },
  { value: "rescue", label: "Rescue" },
  { value: "hazard", label: "Hazard" },
  { value: "security_patrol", label: "Patrol" },
];

interface AuthScreenProps {
  onAuthSuccess: (user: UserProfile, role: Role) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthSuccess }) => {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [selectedRole, setSelectedRole] = useState<Role>("citizen");
  const [signupRole, setSignupRole] = useState<SignupRole>("citizen");
  const [roleDropdownOpen, setRoleDropdownOpen] = useState(false);

  // Form Fields
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [campusCode, setCampusCode] = useState("");
  const [unitCode, setUnitCode] = useState("");
  const [responderType, setResponderType] = useState<ResponderTypeOption>("campus_security");
  const [capabilities, setCapabilities] = useState<string[]>(["first_aid", "security_patrol"]);
  const [deskCode, setDeskCode] = useState("");
  const [inviteCode, setInviteCode] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const toggleCapability = (cap: string) => {
    setCapabilities((prev) =>
      prev.includes(cap) ? (prev.length > 1 ? prev.filter((item) => item !== cap) : prev) : [...prev, cap]
    );
  };

  const handleSignIn = async (useEmail?: string, usePassword?: string) => {
    setErrorMsg(null);
    const targetEmail = useEmail || email;
    const targetPassword = usePassword || password;

    if (!targetEmail || !targetPassword) {
      setErrorMsg("Please enter both email address and password.");
      return;
    }

    setLoading(true);
    try {
      const res = await mobileApi.login(targetEmail, targetPassword);
      onAuthSuccess(res.user, res.user.role);
    } catch (e: any) {
      console.warn("Sign in error:", e);
      setErrorMsg(e?.message || "Invalid credentials or backend unreachable.");
    } finally {
      setLoading(false);
    }
  };

  const handleSignUp = async () => {
    setErrorMsg(null);
    setStatusMsg(null);
    if (!fullName.trim()) {
      setErrorMsg("Please enter your full name.");
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setErrorMsg("Please enter a valid email address.");
      return;
    }
    if (!password || password.length < 8) {
      setErrorMsg("Password must be at least 8 characters long.");
      return;
    }
    if (!phone.trim() || phone.trim().length < 7) {
      setErrorMsg("Please enter a valid contact phone number.");
      return;
    }
    if (!campusCode.trim() || campusCode.trim().length < 2) {
      setErrorMsg("Please enter your Zone / Campus code (e.g. BHOPAL-CENTRAL).");
      return;
    }

    setLoading(true);
    try {
      if (signupRole === "operator") {
        const res = await mobileApi.requestOperatorAccess({
          email,
          password,
          fullName,
          phone: phone.trim(),
          campusCode: campusCode.trim(),
          deskCode: deskCode.trim() || undefined,
          inviteCode: inviteCode.trim() || undefined,
        });
        setStatusMsg(
          res.pendingApproval
            ? `${res.message} Use the Web Control Room once approved by an Administrator.`
            : `${res.message} Sign in on the Web Control Room to start dispatching.`
        );
        return;
      }

      const targetRole: Role = signupRole === "responder" ? "responder" : "citizen";
      const res = await mobileApi.register({
        email,
        password,
        fullName,
        role: targetRole,
        phone: phone.trim(),
        campusCode: campusCode.trim(),
        unitCode: targetRole === "responder" ? unitCode.trim() || undefined : undefined,
        responderType: targetRole === "responder" ? responderType : undefined,
        capabilities: targetRole === "responder" ? capabilities : undefined,
      });
      onAuthSuccess(res.user, targetRole);
    } catch (e: any) {
      console.warn("Sign up error:", e);
      setErrorMsg(e?.message || "Failed to create account on backend. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Branding & Logo */}
        <View style={styles.brandArea}>
          <Image
            source={require("../../../assets/logo-tight.png")}
            style={styles.logo}
            resizeMode="contain"
          />
          <Text style={styles.brandTitle}>ResQAI</Text>
          <Text style={styles.brandTagline}>Bhopal Emergency Response & Safety Grid</Text>
          <View style={styles.liveApiBadge}>
            <View style={styles.pulseDot} />
            <Text style={styles.liveApiText}>Live Cloud Backend Connected</Text>
          </View>
        </View>

        {/* Tab Toggle: Sign In vs Sign Up */}
        <View style={styles.tabContainer}>
          <TouchableOpacity
            style={[styles.tabBtn, mode === "signin" && styles.tabBtnActive]}
            onPress={() => {
              setMode("signin");
              setErrorMsg(null);
              setStatusMsg(null);
            }}
          >
            <Text style={[styles.tabText, mode === "signin" && styles.tabTextActive]}>
              Sign In
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.tabBtn, mode === "signup" && styles.tabBtnActive]}
            onPress={() => {
              setMode("signup");
              setSignupRole(selectedRole);
              setRoleDropdownOpen(false);
              setErrorMsg(null);
              setStatusMsg(null);
            }}
          >
            <Text style={[styles.tabText, mode === "signup" && styles.tabTextActive]}>
              Create Account
            </Text>
          </TouchableOpacity>
        </View>

        {/* Role Selector: Two cards on Sign In, Role Dropdown on Create Account */}
        {mode === "signin" ? (
          <View style={styles.roleSelectorWrapper}>
            <Text style={styles.fieldLabel}>Select Role</Text>
            <View style={styles.roleRow}>
              <TouchableOpacity
                activeOpacity={0.8}
                style={[styles.roleCard, selectedRole === "citizen" && styles.roleCardActiveCitizen]}
                onPress={() => setSelectedRole("citizen")}
              >
                <View style={[styles.roleIconBox, selectedRole === "citizen" && { backgroundColor: "#DBEAFE" }]}>
                  <Feather
                    name="user"
                    size={18}
                    color={selectedRole === "citizen" ? "#2563EB" : "#64748B"}
                  />
                </View>
                <View>
                  <Text style={[styles.roleCardTitle, selectedRole === "citizen" && { color: "#2563EB" }]}>
                    Citizen
                  </Text>
                  <Text style={styles.roleCardDesc}>SOS beacons &amp; reports</Text>
                </View>
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.8}
                style={[styles.roleCard, selectedRole === "responder" && styles.roleCardActiveResponder]}
                onPress={() => setSelectedRole("responder")}
              >
                <View style={[styles.roleIconBox, selectedRole === "responder" && { backgroundColor: "#D1FAE5" }]}>
                  <Feather
                    name="shield"
                    size={18}
                    color={selectedRole === "responder" ? "#059669" : "#64748B"}
                  />
                </View>
                <View>
                  <Text style={[styles.roleCardTitle, selectedRole === "responder" && { color: "#059669" }]}>
                    First Responder
                  </Text>
                  <Text style={styles.roleCardDesc}>Field dispatch &amp; routing</Text>
                </View>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <View style={styles.roleSelectorWrapper}>
            <Text style={styles.fieldLabel}>Account Role</Text>
            <TouchableOpacity
              testID="signup-role-dropdown"
              activeOpacity={0.85}
              style={styles.dropdownTrigger}
              onPress={() => setRoleDropdownOpen((prev) => !prev)}
            >
              <View>
                <Text style={styles.dropdownValueText}>
                  {SIGNUP_ROLES.find((r) => r.value === signupRole)?.label}
                </Text>
                <Text style={styles.dropdownDescText}>
                  {SIGNUP_ROLES.find((r) => r.value === signupRole)?.desc}
                </Text>
              </View>
              <Feather name={roleDropdownOpen ? "chevron-up" : "chevron-down"} size={18} color="#475569" />
            </TouchableOpacity>

            {roleDropdownOpen && (
              <View style={styles.dropdownMenu}>
                {SIGNUP_ROLES.map((item) => {
                  const active = signupRole === item.value;
                  return (
                    <TouchableOpacity
                      key={item.value}
                      style={[styles.dropdownOption, active && styles.dropdownOptionActive]}
                      onPress={() => {
                        setSignupRole(item.value);
                        setRoleDropdownOpen(false);
                        setErrorMsg(null);
                        setStatusMsg(null);
                      }}
                    >
                      <View>
                        <Text style={[styles.dropdownOptionLabel, active && styles.dropdownOptionLabelActive]}>
                          {item.label}
                        </Text>
                        <Text style={styles.dropdownDescText}>{item.desc}</Text>
                      </View>
                      {active && <Feather name="check" size={16} color="#2563EB" />}
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* Success / Error Banners */}
        {statusMsg && (
          <View style={styles.statusBanner}>
            <Feather name="check-circle" size={16} color="#047857" />
            <Text style={styles.statusText}>{statusMsg}</Text>
          </View>
        )}

        {errorMsg && (
          <View style={styles.errorBanner}>
            <Feather name="alert-circle" size={16} color="#E11D48" />
            <Text style={styles.errorText}>{errorMsg}</Text>
          </View>
        )}

        {/* Form Inputs */}
        <View style={styles.formSection}>
          {mode === "signup" && (
            <View style={styles.inputGroup}>
              <Text style={styles.inputLabel}>Full Name</Text>
              <View style={styles.inputWrapper}>
                <Feather name="user" size={18} color="#94A3B8" style={styles.inputIcon} />
                <TextInput
                  style={styles.textInput}
                  placeholder="Full name"
                  placeholderTextColor="#94A3B8"
                  value={fullName}
                  onChangeText={setFullName}
                  autoCapitalize="words"
                />
              </View>
            </View>
          )}

          <View style={styles.inputGroup}>
            <Text style={styles.inputLabel}>Email Address</Text>
            <View style={styles.inputWrapper}>
              <Feather name="mail" size={18} color="#94A3B8" style={styles.inputIcon} />
              <TextInput
                style={styles.textInput}
                placeholder="you@example.com"
                placeholderTextColor="#94A3B8"
                value={email}
                onChangeText={setEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
            </View>
          </View>

          {mode === "signup" && (
            <>
              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Mobile Phone</Text>
                <View style={styles.inputWrapper}>
                  <Feather name="phone" size={18} color="#94A3B8" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder="+91 98765 43210"
                    placeholderTextColor="#94A3B8"
                    value={phone}
                    onChangeText={setPhone}
                    keyboardType="phone-pad"
                  />
                </View>
              </View>

              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Zone / Campus Code</Text>
                <View style={styles.inputWrapper}>
                  <Feather name="map-pin" size={18} color="#94A3B8" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder="e.g. BHOPAL-CENTRAL"
                    placeholderTextColor="#94A3B8"
                    value={campusCode}
                    onChangeText={setCampusCode}
                    autoCapitalize="characters"
                  />
                </View>
              </View>
            </>
          )}

          {mode === "signup" && signupRole === "responder" && (
            <View style={styles.roleSectionBox}>
              <Text style={styles.roleSectionTitle}>Responder Unit Details</Text>
              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Unit Code (optional)</Text>
                <View style={styles.inputWrapper}>
                  <Feather name="shield" size={18} color="#94A3B8" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder="e.g. MED-04"
                    placeholderTextColor="#94A3B8"
                    value={unitCode}
                    onChangeText={setUnitCode}
                    autoCapitalize="characters"
                  />
                </View>
              </View>

              <Text style={styles.inputLabel}>Responder Type</Text>
              <View style={styles.chipRow}>
                {RESPONDER_TYPES.map((item) => {
                  const active = responderType === item.value;
                  return (
                    <TouchableOpacity
                      key={item.value}
                      style={[styles.chipBtn, active && styles.chipBtnResponderActive]}
                      onPress={() => setResponderType(item.value)}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{item.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <Text style={[styles.inputLabel, { marginTop: 10 }]}>Capabilities</Text>
              <View style={styles.chipRow}>
                {CAPABILITY_CHIPS.map((cap) => {
                  const active = capabilities.includes(cap.value);
                  return (
                    <TouchableOpacity
                      key={cap.value}
                      style={[styles.chipBtn, active && styles.chipBtnResponderActive]}
                      onPress={() => toggleCapability(cap.value)}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{cap.label}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
              <Text style={styles.roleSectionHint}>
                Admin approval is required before dispatch offers are routed to this unit.
              </Text>
            </View>
          )}

          {mode === "signup" && signupRole === "operator" && (
            <View style={[styles.roleSectionBox, styles.roleSectionOperatorBox]}>
              <Text style={[styles.roleSectionTitle, { color: "#312E81" }]}>Control Room Operator Details</Text>
              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Control Desk / Shift ID (optional)</Text>
                <View style={styles.inputWrapper}>
                  <Feather name="monitor" size={18} color="#94A3B8" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder="e.g. DESK-A1"
                    placeholderTextColor="#94A3B8"
                    value={deskCode}
                    onChangeText={setDeskCode}
                    autoCapitalize="characters"
                  />
                </View>
              </View>
              <View style={styles.inputGroup}>
                <Text style={styles.inputLabel}>Operator Invite Code (optional)</Text>
                <View style={styles.inputWrapper}>
                  <Feather name="key" size={18} color="#94A3B8" style={styles.inputIcon} />
                  <TextInput
                    style={styles.textInput}
                    placeholder="Leave blank to request Admin approval"
                    placeholderTextColor="#94A3B8"
                    value={inviteCode}
                    onChangeText={setInviteCode}
                    autoCapitalize="none"
                  />
                </View>
              </View>
              <Text style={[styles.roleSectionHint, { color: "#3730A3" }]}>
                Operator accounts are vetted by Administrators and sign in via the Web Control Room.
              </Text>
            </View>
          )}

          <View style={styles.inputGroup}>
            <Text style={styles.inputLabel}>Password</Text>
            <View style={styles.inputWrapper}>
              <Feather name="lock" size={18} color="#94A3B8" style={styles.inputIcon} />
              <TextInput
                style={styles.textInput}
                placeholder="At least 8 characters"
                placeholderTextColor="#94A3B8"
                value={password}
                onChangeText={setPassword}
                secureTextEntry={!showPassword}
              />
              <TouchableOpacity
                onPress={() => setShowPassword(!showPassword)}
                style={styles.eyeBtn}
              >
                <Feather name={showPassword ? "eye" : "eye-off"} size={18} color="#94A3B8" />
              </TouchableOpacity>
            </View>
          </View>

          {/* Submit Action Button */}
          <TouchableOpacity
            style={[
              styles.submitBtn,
              ((mode === "signin" && selectedRole === "responder") ||
                (mode === "signup" && signupRole === "responder")) &&
                styles.submitBtnResponder,
              mode === "signup" && signupRole === "operator" && styles.submitBtnOperator,
            ]}
            activeOpacity={0.85}
            onPress={() => (mode === "signin" ? handleSignIn() : handleSignUp())}
            disabled={loading}
          >
            {loading ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <Text style={styles.submitBtnText}>
                  {mode === "signin"
                    ? `Sign In as ${selectedRole === "responder" ? "Responder" : "Citizen"}`
                    : signupRole === "responder"
                      ? "Register Responder Unit"
                      : signupRole === "operator"
                        ? "Request Operator Access"
                        : "Create ResQAi Account"}
                </Text>
                <Feather name="arrow-right" size={18} color="#FFFFFF" />
              </>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#F8FAFC",
  },
  scrollContent: {
    paddingHorizontal: 22,
    paddingTop: 50,
    paddingBottom: 40,
  },
  brandArea: {
    alignItems: "center",
    marginBottom: 24,
  },
  logo: {
    width: 60,
    height: 60,
    marginBottom: 10,
  },
  brandTitle: {
    fontSize: 26,
    fontWeight: "900",
    color: "#0F172A",
    letterSpacing: -0.5,
  },
  brandTagline: {
    fontSize: 12,
    color: "#64748B",
    marginTop: 2,
    fontWeight: "500",
  },
  liveApiBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    marginTop: 10,
    gap: 6,
  },
  pulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: "#059669",
  },
  liveApiText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#065F46",
  },
  tabContainer: {
    flexDirection: "row",
    backgroundColor: "#E2E8F0",
    borderRadius: 12,
    padding: 4,
    marginBottom: 20,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: "center",
    borderRadius: 10,
  },
  tabBtnActive: {
    backgroundColor: "#FFFFFF",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  tabText: {
    fontSize: 13,
    fontWeight: "600",
    color: "#64748B",
  },
  tabTextActive: {
    color: "#0F172A",
    fontWeight: "800",
  },
  roleSelectorWrapper: {
    marginBottom: 18,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#475569",
    marginBottom: 8,
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  roleRow: {
    flexDirection: "row",
    gap: 12,
  },
  roleCard: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#FFFFFF",
    padding: 12,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#E2E8F0",
  },
  roleCardActiveCitizen: {
    borderColor: "#2563EB",
    backgroundColor: "#EFF6FF",
  },
  roleCardActiveResponder: {
    borderColor: "#059669",
    backgroundColor: "#ECFDF5",
  },
  roleIconBox: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: "#F1F5F9",
    justifyContent: "center",
    alignItems: "center",
  },
  roleCardTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#0F172A",
  },
  roleCardDesc: {
    fontSize: 10,
    color: "#64748B",
  },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFF1F2",
    borderWidth: 1,
    borderColor: "#FECDD3",
    padding: 12,
    borderRadius: 10,
    marginBottom: 16,
  },
  errorText: {
    color: "#E11D48",
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
  },
  formSection: {
    gap: 14,
  },
  inputGroup: {},
  inputLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    marginBottom: 6,
  },
  inputWrapper: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 10,
    paddingHorizontal: 12,
    height: 48,
  },
  inputIcon: {
    marginRight: 10,
  },
  textInput: {
    flex: 1,
    fontSize: 14,
    color: "#0F172A",
  },
  eyeBtn: {
    padding: 6,
  },
  submitBtn: {
    backgroundColor: "#2563EB",
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: 8,
    height: 50,
    borderRadius: 12,
    marginTop: 6,
    shadowColor: "#2563EB",
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
    elevation: 3,
  },
  submitBtnResponder: {
    backgroundColor: "#059669",
    shadowColor: "#059669",
  },
  submitBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "800",
  },
  demoSection: {
    marginTop: 28,
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 14,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: "#CBD5E1",
  },
  dividerText: {
    fontSize: 10,
    fontWeight: "800",
    color: "#94A3B8",
    letterSpacing: 0.5,
  },
  demoPillsRow: {
    gap: 10,
  },
  demoPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#BFDBFE",
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 10,
  },
  demoDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  demoPillText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#1E40AF",
  },
  dropdownTrigger: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: "#FFFFFF",
    borderWidth: 1.5,
    borderColor: "#CBD5E1",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  dropdownValueText: {
    fontSize: 14,
    fontWeight: "800",
    color: "#0F172A",
  },
  dropdownDescText: {
    fontSize: 11,
    color: "#64748B",
    marginTop: 2,
  },
  dropdownMenu: {
    marginTop: 6,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
    borderRadius: 12,
    overflow: "hidden",
  },
  dropdownOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: "#F1F5F9",
  },
  dropdownOptionActive: {
    backgroundColor: "#EFF6FF",
  },
  dropdownOptionLabel: {
    fontSize: 13,
    fontWeight: "700",
    color: "#0F172A",
  },
  dropdownOptionLabelActive: {
    color: "#1D4ED8",
  },
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  statusText: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: "#065F46",
  },
  roleSectionBox: {
    backgroundColor: "#ECFDF5",
    borderWidth: 1,
    borderColor: "#A7F3D0",
    borderRadius: 12,
    padding: 12,
    marginBottom: 14,
  },
  roleSectionOperatorBox: {
    backgroundColor: "#EEF2FF",
    borderColor: "#C7D2FE",
  },
  roleSectionTitle: {
    fontSize: 13,
    fontWeight: "800",
    color: "#065F46",
    marginBottom: 10,
  },
  roleSectionHint: {
    fontSize: 11,
    color: "#047857",
    marginTop: 10,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 6,
  },
  chipBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#CBD5E1",
    backgroundColor: "#FFFFFF",
  },
  chipBtnResponderActive: {
    backgroundColor: "#059669",
    borderColor: "#059669",
  },
  chipText: {
    fontSize: 11,
    fontWeight: "700",
    color: "#475569",
  },
  chipTextActive: {
    color: "#FFFFFF",
  },
  submitBtnOperator: {
    backgroundColor: "#4F46E5",
    shadowColor: "#4F46E5",
  },
});
