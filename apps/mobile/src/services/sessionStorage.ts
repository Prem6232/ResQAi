import { Platform } from "react-native";
import { Role, UserProfile } from "../types";

export interface PersistedSession {
  accessToken: string;
  refreshToken: string | null;
  role: Role;
  user: UserProfile;
}

const SESSION_FILE_NAME = "resqai_auth_session.json";
const WEB_STORAGE_KEY = "resqai_mobile_auth_session";

function getLegacyFs(): {
  documentDirectory?: string | null;
  readAsStringAsync?: (uri: string) => Promise<string>;
  writeAsStringAsync?: (uri: string, content: string) => Promise<void>;
  deleteAsync?: (uri: string, options?: { idempotent?: boolean }) => Promise<void>;
} | null {
  try {
    // Compiled natively into APK via core `expo` -> `expo-file-system`
    return require("expo-file-system/legacy");
  } catch {
    return null;
  }
}

export async function savePersistedSession(session: PersistedSession): Promise<void> {
  const serialized = JSON.stringify(session);
  if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.setItem(WEB_STORAGE_KEY, serialized);
    } catch {
      // ignore storage quota errors
    }
    return;
  }

  const fs = getLegacyFs();
  if (!fs?.documentDirectory || !fs.writeAsStringAsync) return;
  try {
    await fs.writeAsStringAsync(`${fs.documentDirectory}${SESSION_FILE_NAME}`, serialized);
  } catch {
    // ignore transient disk errors
  }
}

export async function loadPersistedSession(): Promise<PersistedSession | null> {
  if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(WEB_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as PersistedSession) : null;
    } catch {
      return null;
    }
  }

  const fs = getLegacyFs();
  if (!fs?.documentDirectory || !fs.readAsStringAsync) return null;
  try {
    const raw = await fs.readAsStringAsync(`${fs.documentDirectory}${SESSION_FILE_NAME}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PersistedSession;
    if (!parsed?.accessToken || !parsed?.user) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function clearPersistedSession(): Promise<void> {
  if (Platform.OS === "web" && typeof window !== "undefined" && window.localStorage) {
    try {
      window.localStorage.removeItem(WEB_STORAGE_KEY);
    } catch {
      // ignore
    }
    return;
  }

  const fs = getLegacyFs();
  if (!fs?.documentDirectory || !fs.deleteAsync) return;
  try {
    await fs.deleteAsync(`${fs.documentDirectory}${SESSION_FILE_NAME}`, { idempotent: true });
  } catch {
    // ignore
  }
}
