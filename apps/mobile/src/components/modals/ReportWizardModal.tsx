import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Linking,
  Modal,
  PermissionsAndroid,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons";
import * as ImagePicker from "expo-image-picker";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import { COLORS, SHADOWS } from "../../theme";
import { GeoPoint, IncidentCategory } from "../../types";
import { mobileApi } from "../../services/api";
import { mobileLocation } from "../../services/location";
import { runTextClassifier } from "../../services/mlBridge";

interface AttachedMedia {
  uri: string;
  name: string;
  mimeType: string;
  kind: "image" | "audio";
}

interface ReportWizardModalProps {
  visible: boolean;
  initialCategory?: IncidentCategory;
  currentLocation?: GeoPoint;
  onClose: () => void;
  onSubmit: (report: {
    category: IncidentCategory;
    title: string;
    text: string;
    locationLabel: string;
    lat?: number;
    lng?: number;
    accuracyMeters?: number;
    source?: "gps" | "manual_map" | "unknown";
    channel?: "sos" | "form" | "voice";
    mediaAssetIds?: string[];
    voiceTranscript?: string;
  }) => void | Promise<void>;
}

export const ReportWizardModal: React.FC<ReportWizardModalProps> = ({
  visible,
  initialCategory = "fire_smoke",
  currentLocation,
  onClose,
  onSubmit,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<IncidentCategory>(initialCategory);
  const [description, setDescription] = useState("");
  const [locationLabel, setLocationLabel] = useState("");
  const [gpsPoint, setGpsPoint] = useState<GeoPoint | null>(null);
  const [fetchingGps, setFetchingGps] = useState(false);
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [aiTag, setAiTag] = useState<{ label: string; confidence: number; explanation?: string } | null>(null);
  const [attachments, setAttachments] = useState<AttachedMedia[]>([]);
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);

  const labelTouchedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioRecorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);

  const fetchCurrentGps = useCallback(async () => {
    setFetchingGps(true);
    try {
      const fix = await mobileLocation.getCurrentLocation();
      if (fix) {
        setGpsPoint(fix);
        if (!labelTouchedRef.current) {
          setLocationLabel(`GPS (${fix.lat.toFixed(4)}, ${fix.lng.toFixed(4)})`);
        }
      } else if (!gpsPoint && !labelTouchedRef.current) {
        setLocationLabel("");
      }
    } catch {
      // Location unavailable; user can still enter landmark manually
    } finally {
      setFetchingGps(false);
    }
  }, [gpsPoint]);

  useEffect(() => {
    if (visible) {
      labelTouchedRef.current = false;
      setSelectedCategory(initialCategory);
      setDescription("");
      setAiTag(null);
      setAnalyzingAi(false);
      setAttachments([]);
      setRecording(false);
      setRecordSeconds(0);
      setSubmitting(false);

      if (currentLocation && (currentLocation.source === "gps" || currentLocation.accuracyMeters !== undefined)) {
        setGpsPoint(currentLocation);
        setLocationLabel(`GPS (${currentLocation.lat.toFixed(4)}, ${currentLocation.lng.toFixed(4)})`);
      } else {
        setGpsPoint(null);
        setLocationLabel("");
      }
      void fetchCurrentGps();
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    // Only reset/re-fetch when modal opens or category prop changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialCategory]);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  const categories: Array<{ id: IncidentCategory; label: string }> = [
    { id: "fire_smoke", label: "Fire & Smoke" },
    { id: "road_accident", label: "Road Accident" },
    { id: "water_flood", label: "Flood / Water" },
    { id: "medical", label: "Medical" },
    { id: "personal_sos", label: "Personal SOS" },
    { id: "hazard", label: "Hazard" },
  ];

  const handleAnalyzeDescription = async () => {
    const trimmed = description.trim();
    if (!trimmed || analyzingAi) return;
    setAnalyzingAi(true);
    try {
      const aiRes = await runTextClassifier(trimmed);
      setSelectedCategory(aiRes.suggestedCategory);
      setAiTag({
        label: `${aiRes.suggestedCategory.replace("_", " ").toUpperCase()}`,
        confidence: Math.round(aiRes.modelConfidence * 100),
        explanation: aiRes.explanation,
      });
    } finally {
      setAnalyzingAi(false);
    }
  };

  const addImageFromResult = (res: ImagePicker.ImagePickerResult) => {
    if (res.canceled || !res.assets?.length) return;
    const asset = res.assets[0];
    setAttachments((prev) => [
      ...prev.slice(0, 3),
      {
        uri: asset.uri,
        name: asset.fileName || `photo_${Date.now()}.jpg`,
        mimeType: asset.mimeType || "image/jpeg",
        kind: "image",
      },
    ]);
  };

  const handlePickImage = async (fromCamera: boolean) => {
    try {
      const perm = fromCamera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) {
        Alert.alert("Permission required", "Please grant camera or photo library permission to attach an image.");
        return;
      }
      const res = fromCamera
        ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.75 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], quality: 0.75 });
      addImageFromResult(res);
    } catch (e) {
      console.warn("Image pick failed:", e);
    }
  };

  const handleToggleVoice = async () => {
    if (recording) {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setRecording(false);
      try {
        await audioRecorder.stop();
        const uri = audioRecorder.uri;
        if (uri) {
          setAttachments((prev) => [
            ...prev.filter((item) => item.kind !== "audio").slice(0, 3),
            {
              uri,
              name: `voice_note_${Date.now()}.m4a`,
              mimeType: "audio/m4a",
              kind: "audio",
            },
          ]);
        }
      } catch (e) {
        console.warn("Failed to stop recording:", e);
      }
      return;
    }

    try {
      let granted = false;
      const perm = await requestRecordingPermissionsAsync();
      granted = Boolean(perm?.granted);

      if (!granted && Platform.OS === "android" && PermissionsAndroid.PERMISSIONS.RECORD_AUDIO) {
        const nativeRes = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
          title: "Microphone Permission",
          message: "ResQAI needs microphone access so you can send emergency voice notes.",
          buttonPositive: "Allow",
          buttonNegative: "Cancel",
        });
        granted = nativeRes === PermissionsAndroid.RESULTS.GRANTED;
      }

      if (!granted) {
        Alert.alert(
          "Microphone permission",
          "Please enable microphone access in Settings to send a voice note.",
          [
            { text: "Cancel", style: "cancel" },
            { text: "Open Settings", onPress: () => void Linking.openSettings() },
          ]
        );
        return;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await audioRecorder.prepareToRecordAsync();
      audioRecorder.record();
      setRecordSeconds(0);
      setRecording(true);
      timerRef.current = setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch (e) {
      console.warn("Voice recording start error:", e);
      setRecording(false);
      Alert.alert("Voice Recording Unavailable", "Could not start microphone recording. Check app microphone permission in Settings.");
    }
  };

  const removeAttachment = (uri: string) => {
    setAttachments((prev) => prev.filter((a) => a.uri !== uri));
  };

  const handleSubmit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      const title =
        selectedCategory === "fire_smoke"
          ? "Fire & Smoke Report"
          : selectedCategory === "road_accident"
          ? "Road Collision / Accident"
          : selectedCategory === "medical"
          ? "Medical Emergency"
          : selectedCategory === "water_flood"
          ? "Waterlogged Road"
          : selectedCategory === "personal_sos" || selectedCategory === "personal_safety"
          ? "Personal Safety SOS"
          : "Community Incident";

      const uploadedIds: string[] = [];
      for (const att of attachments) {
        try {
          const assetId = await mobileApi.uploadMediaAsset({
            uri: att.uri,
            name: att.name,
            mimeType: att.mimeType,
          });
          if (assetId) uploadedIds.push(assetId);
        } catch (err) {
          console.warn("Attachment upload failed; continuing emergency report:", err);
        }
      }

      const hasVoiceOnly = attachments.some((a) => a.kind === "audio") && !description.trim();
      await onSubmit({
        category: selectedCategory,
        title,
        text:
          description.trim() ||
          (hasVoiceOnly
            ? "Voice note emergency report submitted via ResQAI App."
            : "Citizen emergency report submitted via ResQAI App."),
        locationLabel:
          locationLabel.trim() ||
          (gpsPoint
            ? `GPS (${gpsPoint.lat.toFixed(4)}, ${gpsPoint.lng.toFixed(4)})`
            : "LOCATION UNKNOWN — Call Citizen"),
        ...(gpsPoint
          ? {
              lat: gpsPoint.lat,
              lng: gpsPoint.lng,
              accuracyMeters: gpsPoint.accuracyMeters,
              source: "gps" as const,
            }
          : {
              source: "unknown" as const,
            }),
        channel: hasVoiceOnly ? "voice" : "form",
        mediaAssetIds: uploadedIds,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent>
      <View style={styles.overlay}>
        <View style={styles.sheetContainer}>
          {/* Header */}
          <View style={styles.header}>
            <View>
              <Text style={styles.headerTitle}>Report Incident</Text>
              <Text style={styles.headerSubtitle}>
                AI Assisted Evidence Assessment
              </Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Feather name="x" size={20} color={COLORS.textSecondary} />
            </TouchableOpacity>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.body}>
            {/* Category Selector Pills */}
            <Text style={styles.sectionTitle}>SELECT CATEGORY</Text>
            <View style={styles.categoryGrid}>
              {categories.map((cat) => {
                const isSelected = selectedCategory === cat.id;
                return (
                  <TouchableOpacity
                    key={cat.id}
                    onPress={() => setSelectedCategory(cat.id)}
                    style={[
                      styles.categoryChip,
                      isSelected && styles.categoryChipSelected,
                    ]}
                  >
                    <Text
                      style={[
                        styles.categoryChipText,
                        isSelected && styles.categoryChipTextSelected,
                      ]}
                    >
                      {cat.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Quick Evidence Icons: Photo Upload & Voice Sending */}
            <Text style={[styles.sectionTitle, { marginTop: 18 }]}>
              UPLOAD IMAGE OR SEND VOICE NOTE
            </Text>
            <View style={styles.mediaActionsRow}>
              <TouchableOpacity
                testID="report-camera-btn"
                style={styles.mediaActionBtn}
                onPress={() => void handlePickImage(true)}
              >
                <Feather name="camera" size={18} color="#2563EB" />
                <Text style={styles.mediaActionText}>Camera</Text>
              </TouchableOpacity>

              <TouchableOpacity
                testID="report-gallery-btn"
                style={styles.mediaActionBtn}
                onPress={() => void handlePickImage(false)}
              >
                <Feather name="image" size={18} color="#0284C7" />
                <Text style={styles.mediaActionText}>Gallery</Text>
              </TouchableOpacity>

              <TouchableOpacity
                testID="report-voice-btn"
                style={[styles.mediaActionBtn, recording && styles.mediaActionBtnRecording]}
                onPress={() => void handleToggleVoice()}
              >
                <Feather
                  name={recording ? "square" : "mic"}
                  size={18}
                  color={recording ? "#FFFFFF" : COLORS.sosPrimary}
                />
                <Text style={[styles.mediaActionText, recording && { color: "#FFFFFF" }]}>
                  {recording ? `Stop (${recordSeconds}s)` : "Voice"}
                </Text>
              </TouchableOpacity>
            </View>

            {attachments.length > 0 ? (
              <View style={styles.attachmentList}>
                {attachments.map((att) => (
                  <View key={att.uri} style={styles.attachmentChip}>
                    {att.kind === "image" ? (
                      <Image source={{ uri: att.uri }} style={styles.attachmentThumb} />
                    ) : (
                      <Feather name="mic" size={16} color={COLORS.sosPrimary} />
                    )}
                    <Text numberOfLines={1} style={styles.attachmentName}>
                      {att.name}
                    </Text>
                    <TouchableOpacity onPress={() => removeAttachment(att.uri)}>
                      <Feather name="x" size={15} color={COLORS.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : null}

            {/* Live AI Triage Trigger */}
            <Text style={[styles.sectionTitle, { marginTop: 16 }]}>
              LIVE AI TRIAGE PREVIEW (MURIL &amp; WHISPER)
            </Text>
            <View style={styles.voiceCard}>
              <TouchableOpacity
                onPress={handleAnalyzeDescription}
                disabled={analyzingAi || !description.trim()}
                style={[
                  styles.micButton,
                  analyzingAi && styles.micButtonRecording,
                ]}
              >
                <Feather
                  name="cpu"
                  size={20}
                  color={analyzingAi ? "#FFFFFF" : COLORS.sosPrimary}
                />
              </TouchableOpacity>
              <View style={styles.voiceInfo}>
                <Text style={styles.voiceTitle}>
                  {analyzingAi
                    ? "Running live MuRIL triage..."
                    : "Tap CPU icon to classify details (En / Hi / Hinglish)"}
                </Text>
                <Text style={styles.voiceHint}>
                  Photos &amp; voice notes are analyzed by server AI on submission.
                </Text>
              </View>
            </View>

            {/* Text Description */}
            <Text style={[styles.sectionTitle, { marginTop: 18 }]}>
              EMERGENCY DETAILS
            </Text>
            <TextInput
              style={styles.textInput}
              placeholder="Describe situation (e.g., MP Nagar mein transformer me aag), people affected..."
              placeholderTextColor={COLORS.textMuted}
              multiline
              value={description}
              onChangeText={setDescription}
              onBlur={handleAnalyzeDescription}
            />

            {/* AI Decision-Support Preview Banner */}
            {aiTag ? (
              <View style={styles.aiBadge}>
                <MaterialCommunityIcons
                  name="robot-outline"
                  size={18}
                  color="#2563EB"
                />
                <View style={{ flex: 1 }}>
                  <Text style={styles.aiBadgeText}>
                    AI Triage Suggestion: {aiTag.label} ({aiTag.confidence}% confidence)
                  </Text>
                  {aiTag.explanation ? (
                    <Text style={[styles.voiceHint, { color: "#1E40AF" }]}>{aiTag.explanation}</Text>
                  ) : null}
                </View>
              </View>
            ) : null}

            {/* Live Current GPS Location Confirmation */}
            <Text style={[styles.sectionTitle, { marginTop: 18 }]}>
              INCIDENT LOCATION (CURRENT GPS)
            </Text>
            <View style={styles.gpsStatusRow}>
              <Text style={styles.gpsStatusText}>
                {fetchingGps
                  ? "Fetching current location..."
                  : gpsPoint
                    ? `Current GPS locked: ${gpsPoint.lat.toFixed(4)}, ${gpsPoint.lng.toFixed(4)}${gpsPoint.accuracyMeters ? ` (±${Math.round(gpsPoint.accuracyMeters)} m)` : ""}`
                    : "Location permission off or unavailable — enter landmark"}
              </Text>
              <TouchableOpacity
                testID="report-refresh-gps-btn"
                onPress={() => {
                  labelTouchedRef.current = false;
                  void fetchCurrentGps();
                }}
                style={styles.gpsRefreshBtn}
              >
                {fetchingGps ? (
                  <ActivityIndicator size="small" color={COLORS.sosPrimary} />
                ) : (
                  <Feather name="crosshair" size={16} color={COLORS.sosPrimary} />
                )}
              </TouchableOpacity>
            </View>
            <View style={styles.locationBox}>
              <Feather name="map-pin" size={18} color={COLORS.sosPrimary} />
              <TextInput
                style={styles.locationInput}
                placeholder="Building / landmark (GPS coordinates auto-fetched)"
                placeholderTextColor={COLORS.textMuted}
                value={locationLabel}
                onChangeText={(val) => {
                  labelTouchedRef.current = true;
                  setLocationLabel(val);
                }}
              />
            </View>
          </ScrollView>

          {/* Submit Action */}
          <View style={styles.footer}>
            <TouchableOpacity
              onPress={() => void handleSubmit()}
              activeOpacity={0.8}
              disabled={submitting}
              style={styles.submitBtn}
            >
              <Text style={styles.submitBtnText}>
                {submitting ? "Uploading & Submitting..." : "Submit Emergency Report"}
              </Text>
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
    backgroundColor: "rgba(15, 23, 42, 0.5)",
    justifyContent: "flex-end",
  },
  sheetContainer: {
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    maxHeight: "90%",
    paddingBottom: 24,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 22,
    paddingTop: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderSubtle,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: COLORS.textPrimary,
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: "500",
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: COLORS.surfaceSubtle,
    alignItems: "center",
    justifyContent: "center",
  },
  body: {
    paddingHorizontal: 22,
    paddingTop: 16,
    paddingBottom: 20,
  },
  sectionTitle: {
    fontSize: 11,
    fontWeight: "800",
    color: COLORS.textSecondary,
    letterSpacing: 0.6,
    marginBottom: 8,
  },
  categoryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  categoryChip: {
    backgroundColor: COLORS.surfaceSubtle,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  categoryChipSelected: {
    backgroundColor: "#FFE4E6",
    borderColor: COLORS.sosPrimary,
  },
  categoryChipText: {
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textSecondary,
  },
  categoryChipTextSelected: {
    color: COLORS.sosPrimary,
    fontWeight: "700",
  },
  mediaActionsRow: {
    flexDirection: "row",
    gap: 10,
  },
  mediaActionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingVertical: 11,
  },
  mediaActionBtnRecording: {
    backgroundColor: COLORS.sosPrimary,
    borderColor: COLORS.sosPrimary,
  },
  mediaActionText: {
    fontSize: 12,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  attachmentList: {
    marginTop: 10,
    gap: 8,
  },
  attachmentChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#EFF6FF",
    borderWidth: 1,
    borderColor: "#BFDBFE",
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  attachmentThumb: {
    width: 28,
    height: 28,
    borderRadius: 6,
  },
  attachmentName: {
    flex: 1,
    fontSize: 12,
    fontWeight: "600",
    color: COLORS.textPrimary,
  },
  voiceCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.borderSubtle,
  },
  micButton: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#FFE4E6",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  micButtonRecording: {
    backgroundColor: COLORS.sosPrimary,
  },
  voiceInfo: {
    flex: 1,
  },
  voiceTitle: {
    fontSize: 13,
    fontWeight: "700",
    color: COLORS.textPrimary,
  },
  voiceHint: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  textInput: {
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 16,
    padding: 14,
    fontSize: 13,
    color: COLORS.textPrimary,
    minHeight: 70,
    textAlignVertical: "top",
  },
  aiBadge: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#EFF6FF",
    borderWidth: 1,
    borderColor: "#BFDBFE",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    marginTop: 10,
    gap: 8,
  },
  aiBadgeText: {
    fontSize: 12,
    fontWeight: "700",
    color: "#1E40AF",
  },
  gpsStatusRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 8,
    gap: 8,
  },
  gpsStatusText: {
    flex: 1,
    fontSize: 11,
    fontWeight: "600",
    color: "#047857",
  },
  gpsRefreshBtn: {
    padding: 6,
    borderRadius: 10,
    backgroundColor: "#FFE4E6",
  },
  locationBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#F8FAFC",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  locationInput: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
    color: COLORS.textPrimary,
  },
  footer: {
    paddingHorizontal: 22,
    paddingTop: 10,
  },
  submitBtn: {
    backgroundColor: COLORS.sosPrimary,
    paddingVertical: 15,
    borderRadius: 16,
    alignItems: "center",
    ...SHADOWS.card,
  },
  submitBtnText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "800",
    letterSpacing: 0.2,
  },
});
