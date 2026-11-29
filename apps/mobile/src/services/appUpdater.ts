import * as Updates from "expo-updates";
import { Linking } from "react-native";
import { API_BASE_URL } from "../config/api";

export interface AvailableAppUpdate {
  kind: "ota" | "apk";
  versionName: string;
  runtimeVersion: string;
  releaseNotes: string;
  updateId?: string;
  downloadUrl?: string;
}

const APP_RUNTIME_VERSION = Updates.runtimeVersion || "1.0.2";

export async function checkForAppUpdate(): Promise<AvailableAppUpdate | null> {
  try {
    // 1. Check incremental Expo OTA update (only changed JS/assets download)
    if (Updates.isEnabled) {
      const check = await Updates.checkForUpdateAsync();
      if (check.isAvailable) {
        const extra = (check.manifest as { extra?: { releaseNotes?: string; versionName?: string } } | undefined)
          ?.extra;
        return {
          kind: "ota",
          versionName: extra?.versionName || APP_RUNTIME_VERSION,
          runtimeVersion: APP_RUNTIME_VERSION,
          releaseNotes:
            extra?.releaseNotes ||
            "New improvements & bug fixes are ready. Only changed files will download — no full APK reinstall needed.",
          updateId: (check.manifest as { id?: string } | undefined)?.id,
        };
      }
    }

    // 2. Check if a newer native runtimeVersion requires an APK upgrade
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(
        `${API_BASE_URL}/mobile/version?platform=android&runtimeVersion=${encodeURIComponent(APP_RUNTIME_VERSION)}`,
        { signal: controller.signal }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          runtimeVersion?: string;
          versionName?: string;
          releaseNotes?: string;
          apkDownloadUrl?: string;
          requiresApkUpgrade?: boolean;
        };
        if (
          data.requiresApkUpgrade &&
          data.runtimeVersion &&
          data.runtimeVersion !== APP_RUNTIME_VERSION &&
          data.apkDownloadUrl
        ) {
          return {
            kind: "apk",
            versionName: data.versionName || data.runtimeVersion,
            runtimeVersion: data.runtimeVersion,
            releaseNotes:
              data.releaseNotes ||
              "A new native update is available with new device capabilities. Tap Update Now to download.",
            downloadUrl: data.apkDownloadUrl,
          };
        }
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    // Silent fallback when offline or in local Metro dev mode
  }

  return null;
}

export async function applyAvailableUpdate(update: AvailableAppUpdate): Promise<void> {
  if (update.kind === "ota") {
    const result = await Updates.fetchUpdateAsync();
    if (result.isNew) {
      await Updates.reloadAsync();
    }
    return;
  }

  if (update.downloadUrl) {
    await Linking.openURL(update.downloadUrl);
  }
}
