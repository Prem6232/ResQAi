import React, { useMemo, useState } from "react";
import {
  Image,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import type { MediaAttachment } from "../../types";

interface CitizenMediaPreviewProps {
  media?: MediaAttachment[];
  description?: string;
  voiceTranscript?: string;
  title?: string;
  compact?: boolean;
}

function formatDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${secs < 10 ? "0" : ""}${secs}`;
}

function VoiceNoteRow({ asset }: { asset: MediaAttachment }) {
  const player = useAudioPlayer(asset.url ? { uri: asset.url } : null);
  const status = useAudioPlayerStatus(player);
  const [playError, setPlayError] = useState<string | null>(null);

  const isPlaying = Boolean(status?.playing);
  const durationSec = typeof status?.duration === "number" ? status.duration : 0;
  const currentSec = typeof status?.currentTime === "number" ? status.currentTime : 0;

  const handleTogglePlay = async () => {
    if (!asset.url) {
      setPlayError("Audio stream unavailable");
      return;
    }
    setPlayError(null);
    try {
      await setAudioModeAsync({
        allowsRecording: false,
        playsInSilentMode: true,
      });
      if (isPlaying) {
        player.pause();
      } else {
        if (status?.didJustFinish || (durationSec > 0 && currentSec >= durationSec - 0.15)) {
          await player.seekTo(0);
        }
        player.play();
      }
    } catch (err) {
      console.warn("Voice playback error:", err);
      setPlayError("Could not play voice note");
    }
  };

  return (
    <View style={styles.audioRow}>
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => void handleTogglePlay()}
        style={[styles.playBtn, isPlaying && styles.playBtnActive]}
      >
        <Feather name={isPlaying ? "pause" : "play"} size={14} color="#FFFFFF" />
      </TouchableOpacity>
      <View style={{ flex: 1 }}>
        <Text style={styles.audioTitle} numberOfLines={1}>
          {asset.fileName || "Citizen Voice Note"}
        </Text>
        <Text style={styles.audioMeta}>
          {playError
            ? playError
            : !asset.url
            ? "Audio URL unavailable"
            : durationSec > 0
            ? `${formatDuration(currentSec)} / ${formatDuration(durationSec)}`
            : isPlaying
            ? "Playing citizen voice..."
            : "Tap to listen to citizen voice"}
        </Text>
      </View>
      <Feather name="volume-2" size={16} color="#0284C7" />
    </View>
  );
}

export const CitizenMediaPreview: React.FC<CitizenMediaPreviewProps> = ({
  media,
  description,
  voiceTranscript,
  title = "CITIZEN SCENE EVIDENCE",
  compact = false,
}) => {
  const [viewerImage, setViewerImage] = useState<MediaAttachment | null>(null);

  const uniqueMedia = useMemo(() => {
    const seen = new Set<string>();
    const list: MediaAttachment[] = [];
    for (const m of media ?? []) {
      if (!m?.id || seen.has(m.id)) continue;
      seen.add(m.id);
      list.push(m);
    }
    return list;
  }, [media]);

  const images = uniqueMedia.filter((m) => m.kind === "image" && Boolean(m.url));
  const audioNotes = uniqueMedia.filter((m) => m.kind === "audio");
  const hasDesc = Boolean(description && description.trim());
  const hasTranscript = Boolean(voiceTranscript && voiceTranscript.trim());

  if (images.length === 0 && audioNotes.length === 0 && !hasDesc && !hasTranscript) {
    return null;
  }

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.headerLabel}>{title}</Text>
        <Text style={styles.headerCount}>
          {[
            images.length > 0 ? `${images.length} photo${images.length > 1 ? "s" : ""}` : "",
            audioNotes.length > 0 ? `${audioNotes.length} voice` : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </View>

      {hasDesc ? <Text style={styles.descriptionText}>{description}</Text> : null}

      {images.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.imageScroll}
        >
          {images.map((img) => (
            <TouchableOpacity
              key={img.id}
              activeOpacity={0.85}
              onPress={() => setViewerImage(img)}
              style={[styles.imageCard, compact && styles.imageCardCompact]}
            >
              <Image source={{ uri: img.url }} style={styles.imageThumb} resizeMode="cover" />
              <View style={styles.imageFooter}>
                <Feather name="maximize-2" size={11} color="#334155" />
                <Text style={styles.imageLabel} numberOfLines={1}>
                  {img.fileName || "Scene Photo"}
                </Text>
              </View>
            </TouchableOpacity>
          ))}
        </ScrollView>
      ) : null}

      {audioNotes.map((audio) => (
        <VoiceNoteRow key={audio.id} asset={audio} />
      ))}

      {hasTranscript ? (
        <View style={styles.transcriptBox}>
          <Text style={styles.transcriptLabel}>VOICE TRANSCRIPT</Text>
          <Text style={styles.transcriptText}>&ldquo;{voiceTranscript}&rdquo;</Text>
        </View>
      ) : null}

      <Modal visible={Boolean(viewerImage)} transparent animationType="fade">
        <View style={styles.lightboxOverlay}>
          <View style={styles.lightboxHeader}>
            <Text style={styles.lightboxTitle} numberOfLines={1}>
              {viewerImage?.fileName || "Citizen Scene Photo"}
            </Text>
            <TouchableOpacity
              onPress={() => setViewerImage(null)}
              style={styles.lightboxCloseBtn}
            >
              <Feather name="x" size={20} color="#FFFFFF" />
            </TouchableOpacity>
          </View>
          {viewerImage?.url ? (
            <Image
              source={{ uri: viewerImage.url }}
              style={styles.lightboxImage}
              resizeMode="contain"
            />
          ) : null}
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: "#F8FAFC",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#E2E8F0",
    padding: 10,
    marginTop: 10,
    gap: 8,
  },
  headerRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  headerLabel: {
    fontSize: 10,
    fontWeight: "800",
    color: "#334155",
    letterSpacing: 0.6,
  },
  headerCount: {
    fontSize: 10,
    fontWeight: "600",
    color: "#64748B",
  },
  descriptionText: {
    fontSize: 12,
    color: "#0F172A",
    lineHeight: 17,
    backgroundColor: "#FFFFFF",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  imageScroll: {
    gap: 8,
  },
  imageCard: {
    width: 148,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#CBD5E1",
  },
  imageCardCompact: {
    width: 126,
  },
  imageThumb: {
    width: "100%",
    height: 92,
    backgroundColor: "#E2E8F0",
  },
  imageFooter: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  imageLabel: {
    flex: 1,
    fontSize: 10,
    fontWeight: "600",
    color: "#334155",
  },
  audioRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#FFFFFF",
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "#BAE6FD",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  playBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "#0284C7",
    alignItems: "center",
    justifyContent: "center",
  },
  playBtnActive: {
    backgroundColor: "#DC2626",
  },
  audioTitle: {
    fontSize: 12,
    fontWeight: "700",
    color: "#0C4A6E",
  },
  audioMeta: {
    fontSize: 11,
    color: "#475569",
    marginTop: 1,
  },
  transcriptBox: {
    backgroundColor: "#EFF6FF",
    borderRadius: 8,
    padding: 8,
    borderWidth: 1,
    borderColor: "#BFDBFE",
  },
  transcriptLabel: {
    fontSize: 9,
    fontWeight: "800",
    color: "#1D4ED8",
    letterSpacing: 0.5,
  },
  transcriptText: {
    fontSize: 12,
    color: "#1E3A8A",
    marginTop: 2,
    lineHeight: 16,
  },
  lightboxOverlay: {
    flex: 1,
    backgroundColor: "rgba(15, 23, 42, 0.94)",
    justifyContent: "center",
    padding: 16,
  },
  lightboxHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  lightboxTitle: {
    flex: 1,
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
    marginRight: 12,
  },
  lightboxCloseBtn: {
    padding: 8,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  lightboxImage: {
    width: "100%",
    height: "75%",
  },
});
