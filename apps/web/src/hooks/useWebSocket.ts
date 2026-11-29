import { useEffect, useRef, useState } from "react";
import { apiConfig } from "@/config/api.config";
import { getOrRefreshAccessToken } from "@/lib/authRefresh";
import type { WsEvent } from "@/types/websocket";

const MAX_SEEN_EVENT_IDS = 1000;
const getOrRefreshToken = getOrRefreshAccessToken;

export function useWebSocket(enabled: boolean) {
  const [events, setEvents] = useState<WsEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const seen = useRef(new Set<string>());
  const hasConnectedRef = useRef(false);
  const lastEventAtRef = useRef<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setConnected(false);
      hasConnectedRef.current = false;
      lastEventAtRef.current = null;
      seen.current.clear();
      return;
    }
    let ws: WebSocket | undefined;
    let attempt = 0;
    let timer: number | undefined;
    let heartbeatTimer: number | undefined;
    let isCleanedUp = false;

    const detachSocket = (sock?: WebSocket) => {
      if (heartbeatTimer) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = undefined;
      }
      if (!sock) return;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onclose = null;
      sock.onerror = null;
      sock.close();
    };

    const connect = async () => {
      if (isCleanedUp) return;

      const token = await getOrRefreshToken();
      if (!token) {
        // No valid token available (expired or logged out)
        setConnected(false);
        // Do not connect or hammer the server with dead tokens!
        return;
      }

      if (isCleanedUp) return;

      detachSocket(ws);
      const sinceParam =
        hasConnectedRef.current && lastEventAtRef.current
          ? `&since=${encodeURIComponent(lastEventAtRef.current)}`
          : "";
      const wsUrl = `${apiConfig.wsUrl}?token=${encodeURIComponent(token)}${sinceParam}`;
      const currentWs = new WebSocket(wsUrl);
      ws = currentWs;

      currentWs.onopen = () => {
        if (isCleanedUp || ws !== currentWs) return;
        setConnected(true);
        attempt = 0;
        hasConnectedRef.current = true;
        if (!lastEventAtRef.current) {
          lastEventAtRef.current = new Date().toISOString();
        }
        if (heartbeatTimer) window.clearInterval(heartbeatTimer);
        heartbeatTimer = window.setInterval(() => {
          if (currentWs.readyState === WebSocket.OPEN) {
            currentWs.send("ping");
          }
        }, 20_000);
      };

      currentWs.onmessage = (msg) => {
        if (isCleanedUp || ws !== currentWs) return;
        if (msg.data === "pong") return;
        try {
          const parsed = JSON.parse(msg.data) as { type?: string };
          if (parsed?.type === "ping") {
            if (currentWs.readyState === WebSocket.OPEN) {
              currentWs.send(JSON.stringify({ type: "pong" }));
            }
            return;
          }
          if (parsed?.type === "pong") return;
          const event = parsed as WsEvent;
          if (event && event.id) {
            if (event.occurredAt) {
              const incomingMs = Date.parse(event.occurredAt);
              const prevMs = lastEventAtRef.current ? Date.parse(lastEventAtRef.current) : 0;
              if (!Number.isNaN(incomingMs) && (Number.isNaN(prevMs) || incomingMs > prevMs)) {
                lastEventAtRef.current = event.occurredAt;
              }
            }
            if (seen.current.has(event.id)) return;
            if (seen.current.size >= MAX_SEEN_EVENT_IDS) {
              const oldest = seen.current.values().next().value;
              if (oldest !== undefined) seen.current.delete(oldest);
            }
            seen.current.add(event.id);
            setEvents((e) => [event, ...e].slice(0, 50));
          }
        } catch {
          // ignore non-json messages (e.g. heartbeat pongs)
        }
      };

      currentWs.onclose = async (event) => {
        if (isCleanedUp || ws !== currentWs) return;
        setConnected(false);

        // If rejected due to unauthorized / expired token
        if (event.code === 4001 || event.code === 4401 || event.code === 1008) {
          console.warn("[WebSocket] Handshake rejected with auth error. Attempting silent token refresh...");
          const refreshedToken = await getOrRefreshToken();
          if (refreshedToken && !isCleanedUp) {
            // Reconnect once with newly minted token
            timer = window.setTimeout(connect, 1000);
          } else {
            // Stale session. Stop retry loop completely.
            console.warn("[WebSocket] Unable to refresh token. Halting connection loop.");
          }
          return;
        }

        // Normal network disconnect: exponential backoff (1s, 2s, 4s, 8s, max 15s)
        attempt += 1;
        const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
        timer = window.setTimeout(connect, delay);
      };

      currentWs.onerror = () => {
        // Error will be followed by onclose
      };
    };

    connect();

    // Reconnect immediately if user logs in or tokens are refreshed
    const handleAuthChanged = () => {
      if (timer) window.clearTimeout(timer);
      attempt = 0;
      if (!localStorage.getItem("sg.tokens")) {
        hasConnectedRef.current = false;
        lastEventAtRef.current = null;
        seen.current.clear();
      }
      detachSocket(ws);
      ws = undefined;
      connect();
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === "sg.tokens") {
        handleAuthChanged();
      }
    };

    window.addEventListener("sg:auth-changed", handleAuthChanged);
    window.addEventListener("storage", handleStorage);

    return () => {
      isCleanedUp = true;
      if (timer) window.clearTimeout(timer);
      window.removeEventListener("sg:auth-changed", handleAuthChanged);
      window.removeEventListener("storage", handleStorage);
      detachSocket(ws);
      ws = undefined;
    };
  }, [enabled]);

  return { events, connected };
}
