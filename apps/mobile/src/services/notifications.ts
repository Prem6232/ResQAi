import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { mobileApi } from "./api";

let handlerConfigured = false;
let channelsConfigured = false;
let registeredPushToken: string | null = null;

function ensureNotificationHandler(): void {
  if (handlerConfigured) return;
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
      }),
    });
    handlerConfigured = true;
  } catch (err) {
    console.warn("Notification handler setup skipped:", err);
  }
}

export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android" || channelsConfigured) return;
  try {
    await Notifications.setNotificationChannelAsync("resqai_critical", {
      name: "Critical Emergency SOS & Evacuations",
      importance: Notifications.AndroidImportance.MAX,
      sound: "default",
      enableVibrate: true,
      vibrationPattern: [0, 350, 150, 350, 150, 500],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      bypassDnd: true,
    });

    await Notifications.setNotificationChannelAsync("resqai_dispatch", {
      name: "Responder Dispatch Offers & Missions",
      importance: Notifications.AndroidImportance.MAX,
      sound: "default",
      enableVibrate: true,
      vibrationPattern: [0, 300, 150, 300],
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
      bypassDnd: true,
    });

    await Notifications.setNotificationChannelAsync("resqai_updates", {
      name: "Incident Status & Safety Updates",
      importance: Notifications.AndroidImportance.HIGH,
      sound: "default",
      enableVibrate: true,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    });
    channelsConfigured = true;
  } catch (err) {
    console.warn("Android notification channel setup skipped:", err);
  }
}

export async function registerForPushNotifications(): Promise<string | null> {
  ensureNotificationHandler();
  await ensureAndroidNotificationChannels();

  try {
    const existing = await Notifications.getPermissionsAsync();
    let finalStatus = existing.status;
    if (finalStatus !== "granted") {
      const requested = await Notifications.requestPermissionsAsync();
      finalStatus = requested.status;
    }
    if (finalStatus !== "granted") {
      return null;
    }

    let token: string | null = null;
    let provider: "fcm" | "expo" = "fcm";

    try {
      const deviceToken = await Notifications.getDevicePushTokenAsync();
      if (deviceToken?.data) {
        token = String(deviceToken.data);
        provider = Platform.OS === "ios" ? "apns" as any : "fcm";
      }
    } catch {
      // Fall through to Expo token if device token is unavailable in dev/simulator
    }

    if (!token) {
      try {
        const expoTok = await Notifications.getExpoPushTokenAsync();
        if (expoTok?.data) {
          token = expoTok.data;
          provider = "expo";
        }
      } catch {
        // Running offline or without EAS projectId
      }
    }

    if (token) {
      registeredPushToken = token;
      await mobileApi.registerDevicePushToken(token, Platform.OS, provider, `ResQAI-${Platform.OS}`);
    }
    return token;
  } catch (err) {
    console.warn("Push token registration skipped:", err);
    return null;
  }
}

export async function unregisterPushNotifications(): Promise<void> {
  const tok = registeredPushToken;
  registeredPushToken = null;
  try {
    await mobileApi.unregisterDevicePushToken(tok || undefined);
  } catch (err) {
    console.warn("Push token unregister skipped:", err);
  }
}

export async function triggerLocalAlertNotification(params: {
  title: string;
  body: string;
  priority?: string;
  category?: string;
  data?: Record<string, any>;
}): Promise<void> {
  ensureNotificationHandler();
  await ensureAndroidNotificationChannels();

  const prio = (params.priority || "normal").toLowerCase();
  const cat = (params.category || "incident").toLowerCase();
  const channelId =
    prio === "critical"
      ? "resqai_critical"
      : cat === "dispatch"
      ? "resqai_dispatch"
      : "resqai_updates";

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: params.title,
        body: params.body,
        sound: prio === "critical" || prio === "high" ? "default" : undefined,
        priority:
          prio === "critical"
            ? Notifications.AndroidNotificationPriority.MAX
            : prio === "high"
            ? Notifications.AndroidNotificationPriority.HIGH
            : Notifications.AndroidNotificationPriority.DEFAULT,
        data: params.data || {},
        ...(Platform.OS === "android" ? { channelId } : {}),
      },
      trigger: null,
    });
  } catch (err) {
    console.warn("Local alert scheduling skipped:", err);
  }
}

export function subscribeNotificationResponses(
  onTap: (data: Record<string, any>) => void
): () => void {
  ensureNotificationHandler();
  try {
    // Handle tap that launched a killed app
    Notifications.getLastNotificationResponseAsync?.()
      .then((resp) => {
        const data = resp?.notification?.request?.content?.data;
        if (data && typeof data === "object") {
          onTap(data as Record<string, any>);
        }
      })
      .catch(() => {});

    const sub = Notifications.addNotificationResponseReceivedListener((resp) => {
      const data = resp?.notification?.request?.content?.data;
      if (data && typeof data === "object") {
        onTap(data as Record<string, any>);
      }
    });
    return () => sub.remove();
  } catch {
    return () => {};
  }
}
