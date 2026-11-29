import axios from "axios";
import { apiConfig } from "@/config/api.config";

export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt?: number;
}

const STORAGE_KEYS = {
  tokens: "sg.tokens",
  session: "sg.session",
} as const;

let inflightRefresh: Promise<string | null> | null = null;

function readStoredTokens(): StoredTokens | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.tokens);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredTokens>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      accessToken: String(parsed.accessToken || ""),
      refreshToken: String(parsed.refreshToken || ""),
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : undefined,
    };
  } catch {
    return null;
  }
}

export function isJwtExpired(token: string, skewSeconds = 30): boolean {
  if (!token) return true;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return false;
    const payloadB64 = parts[1];
    if (!payloadB64) return false;
    const json = atob(payloadB64.replace(/-/g, "+").replace(/_/g, "/"));
    const payload = JSON.parse(json) as { exp?: number };
    if (typeof payload.exp !== "number") return false;
    return payload.exp * 1000 < Date.now() + skewSeconds * 1000;
  } catch {
    return false;
  }
}

function clearAuthStorage(): void {
  localStorage.removeItem(STORAGE_KEYS.session);
  localStorage.removeItem(STORAGE_KEYS.tokens);
  window.dispatchEvent(new Event("sg:auth-changed"));
}

async function runLocked<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks && typeof locks.request === "function") {
    return locks.request("sg-auth-refresh-lock", fn);
  }
  return fn();
}

/**
 * Refresh the JWT token pair using a single-flight + cross-tab Web Lock so concurrent 401s
 * or background WebSocket reconnects never submit an already-rotated refresh token twice.
 * Only clears local auth storage on genuine 401/403 rejections from `/auth/refresh`.
 */
export async function refreshSessionTokens(staleAccessToken?: string): Promise<string | null> {
  if (inflightRefresh) {
    return inflightRefresh;
  }

  inflightRefresh = runLocked(async () => {
    const latest = readStoredTokens();
    if (!latest?.refreshToken) {
      return null;
    }

    // Another tab or caller already rotated the token while we waited for the lock.
    if (
      latest.accessToken &&
      (!staleAccessToken || latest.accessToken !== staleAccessToken) &&
      !isJwtExpired(latest.accessToken)
    ) {
      return latest.accessToken;
    }

    try {
      const res = await axios.post(`${apiConfig.baseUrl}/auth/refresh`, {
        refreshToken: latest.refreshToken,
        refresh_token: latest.refreshToken,
      });
      const data = res.data || {};
      const nextAccess = data.accessToken || data.access_token;
      const nextRefresh = data.refreshToken || data.refresh_token || latest.refreshToken;
      if (!nextAccess) {
        return null;
      }

      const rawExp = data.expiresAt || data.expires_at;
      const expiresAt =
        typeof rawExp === "number"
          ? rawExp
          : Date.now() + (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000;

      const newTokens: StoredTokens = {
        accessToken: nextAccess,
        refreshToken: nextRefresh,
        expiresAt,
      };
      localStorage.setItem(STORAGE_KEYS.tokens, JSON.stringify(newTokens));

      const sessRaw = localStorage.getItem(STORAGE_KEYS.session);
      if (sessRaw) {
        try {
          const sess = JSON.parse(sessRaw);
          sess.tokens = newTokens;
          localStorage.setItem(STORAGE_KEYS.session, JSON.stringify(sess));
        } catch {
          // ignore malformed session blob
        }
      }
      window.dispatchEvent(new Event("sg:auth-changed"));
      return newTokens.accessToken;
    } catch (err) {
      if (axios.isAxiosError(err) && (err.response?.status === 401 || err.response?.status === 403)) {
        // Re-check once: if another tab updated tokens just before our request resolved, preserve it.
        const currentAfterErr = readStoredTokens();
        if (
          currentAfterErr?.accessToken &&
          currentAfterErr.refreshToken !== latest.refreshToken &&
          !isJwtExpired(currentAfterErr.accessToken)
        ) {
          return currentAfterErr.accessToken;
        }
        clearAuthStorage();
      }
      return null;
    }
  }).finally(() => {
    inflightRefresh = null;
  });

  return inflightRefresh;
}

export async function getOrRefreshAccessToken(): Promise<string | null> {
  const latest = readStoredTokens();
  if (!latest) return null;
  if (latest.accessToken && !isJwtExpired(latest.accessToken)) {
    return latest.accessToken;
  }
  if (!latest.refreshToken) {
    clearAuthStorage();
    return null;
  }
  return refreshSessionTokens(latest.accessToken);
}
