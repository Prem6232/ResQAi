import { WS_BASE_URL } from "../config/api";
import { mobileApi } from "./api";

type MessageHandler = (data: any) => void;

class MobileRealtimeService {
  private socket: WebSocket | null = null;
  private listeners: Set<MessageHandler> = new Set();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private isConnecting = false;
  private shouldReconnect = false;
  private hasConnectedOnce = false;
  private lastEventAt: string | null = null;
  private seenIds: Set<string> = new Set();

  connect() {
    const token = mobileApi.getAccessToken();
    if (!token) {
      return;
    }

    this.shouldReconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (
      this.socket &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const sinceParam =
      this.hasConnectedOnce && this.lastEventAt
        ? `&since=${encodeURIComponent(this.lastEventAt)}`
        : "";
    const url = `${WS_BASE_URL}?token=${encodeURIComponent(token)}${sinceParam}`;

    try {
      this.isConnecting = true;
      const ws = new WebSocket(url);
      this.socket = ws;

      ws.onopen = () => {
        if (this.socket !== ws) return;
        const wasReconnect = this.hasConnectedOnce;
        this.isConnecting = false;
        this.hasConnectedOnce = true;
        if (!this.lastEventAt) {
          this.lastEventAt = new Date().toISOString();
        }
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
        }
        this.heartbeatTimer = setInterval(() => {
          if (this.socket === ws && ws.readyState === WebSocket.OPEN) {
            ws.send("ping");
          }
        }, 20_000);
        if (wasReconnect) {
          this.listeners.forEach((handler) => handler({ type: "ws.reconnected" }));
        }
        console.log("🟢 Mobile Realtime WebSocket connected to ResQAi backend");
      };

      ws.onmessage = (event) => {
        if (this.socket !== ws) return;
        if (event.data === "pong") return;
        try {
          const data = JSON.parse(event.data);
          if (data?.type === "ping") {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "pong" }));
            }
            return;
          }
          if (data?.type === "pong") return;
          if (data?.occurredAt) {
            const incomingMs = Date.parse(String(data.occurredAt));
            const prevMs = this.lastEventAt ? Date.parse(this.lastEventAt) : 0;
            if (!Number.isNaN(incomingMs) && (Number.isNaN(prevMs) || incomingMs > prevMs)) {
              this.lastEventAt = String(data.occurredAt);
            }
          }
          if (data?.id) {
            const eventId = String(data.id);
            if (this.seenIds.has(eventId)) return;
            this.seenIds.add(eventId);
            if (this.seenIds.size > 200) {
              const oldest = this.seenIds.values().next().value;
              if (oldest) this.seenIds.delete(oldest);
            }
          }
          this.listeners.forEach((handler) => handler(data));
        } catch (e) {
          console.warn("Failed to parse websocket message", e);
        }
      };

      ws.onerror = (err) => {
        if (this.socket !== ws) return;
        console.warn("WebSocket error:", err);
      };

      ws.onclose = async (ev) => {
        if (this.socket !== ws) return;
        this.socket = null;
        this.isConnecting = false;
        if (this.heartbeatTimer) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = null;
        }
        if (!this.shouldReconnect) return;

        if (ev?.code === 4001 || ev?.code === 4401 || ev?.code === 1008) {
          try {
            await mobileApi.refreshSession();
          } catch {
            this.shouldReconnect = false;
            return;
          }
        }

        if (!this.shouldReconnect || this.reconnectTimer) return;
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          if (this.shouldReconnect) {
            this.connect();
          }
        }, 5000);
      };
    } catch (e) {
      this.isConnecting = false;
      console.warn("Failed to create WebSocket", e);
    }
  }

  subscribe(handler: MessageHandler) {
    this.listeners.add(handler);
    return () => {
      this.listeners.delete(handler);
    };
  }

  disconnect() {
    this.shouldReconnect = false;
    this.isConnecting = false;
    this.hasConnectedOnce = false;
    this.lastEventAt = null;
    this.seenIds.clear();
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.socket) {
      const prev = this.socket;
      this.socket = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
      prev.close();
    }
  }
}

export const mobileRealtime = new MobileRealtimeService();
