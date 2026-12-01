import { API_BASE_URL } from "../config/api";
import {
  clearPersistedSession,
  loadPersistedSession,
  savePersistedSession,
} from "./sessionStorage";
import {
  CitizenReport,
  NearbyAlert,
  TrustedContact,
  ResponderJob,
  ResponderProfile,
  IncidentCategory,
  Role,
  OperatorKPISummary,
  MapIncidentItem,
  MapResponderItem,
  GeoPoint,
  UserProfile,
  NotificationItem,
  NotificationPreferences,
  MediaAttachment,
  RoadRoutePath,
  RouteStep,
} from "../types";

function resolveMobileMediaUrl(rawUrl?: string | null): string | undefined {
  if (!rawUrl || typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const apiOrigin = API_BASE_URL.replace(/\/api\/v1\/?$/, "").replace(/\/+$/, "");
  return trimmed.startsWith("/") ? `${apiOrigin}${trimmed}` : `${apiOrigin}/${trimmed}`;
}

function mapMobileMediaList(rawMedia: any): MediaAttachment[] {
  if (!Array.isArray(rawMedia)) return [];
  return rawMedia
    .filter((m) => m && m.id)
    .map((m) => {
      const kindRaw = String(m.kind || m.fileType || m.file_type || "image").toLowerCase();
      const kind: MediaAttachment["kind"] =
        kindRaw === "audio" || kindRaw === "video" ? kindRaw : "image";
      return {
        id: String(m.id),
        kind,
        fileName: String(m.fileName || m.file_name || "evidence"),
        mimeType: String(m.mimeType || m.mime_type || "application/octet-stream"),
        sizeBytes: Number(m.sizeBytes ?? m.size_bytes ?? 0),
        url: resolveMobileMediaUrl(m.url),
      };
    });
}

let currentAccessToken: string | null = null;
let currentRefreshToken: string | null = null;
let currentRole: Role = "citizen";
let currentUser: UserProfile | null = null;
let refreshPromise: Promise<string> | null = null;
let connectionListeners: Array<(connected: boolean) => void> = [];
let authExpiredListeners: Array<() => void> = [];
let lastKnownConnectionState: boolean | null = null;

function notifyConnection(connected: boolean) {
  if (lastKnownConnectionState !== connected) {
    lastKnownConnectionState = connected;
    connectionListeners.forEach((l) => l(connected));
  }
}

function notifyAuthExpired() {
  authExpiredListeners.forEach((l) => {
    try {
      l();
    } catch {
      // ignore listener errors
    }
  });
}

export const mobileApi = {
  getAccessToken(): string | null {
    return currentAccessToken;
  },

  setAccessToken(token: string | null) {
    currentAccessToken = token;
  },

  getRole(): Role {
    return currentRole;
  },

  onConnectionChange(listener: (connected: boolean) => void): () => void {
    connectionListeners.push(listener);
    if (lastKnownConnectionState !== null) {
      listener(lastKnownConnectionState);
    }
    return () => {
      connectionListeners = connectionListeners.filter((l) => l !== listener);
    };
  },

  onAuthExpired(listener: () => void): () => void {
    authExpiredListeners.push(listener);
    return () => {
      authExpiredListeners = authExpiredListeners.filter((l) => l !== listener);
    };
  },

  async refreshSession(): Promise<string> {
    if (!currentRefreshToken) {
      throw new Error("No refresh token available");
    }
    if (refreshPromise) return refreshPromise;

    const tokenToUse = currentRefreshToken;
    refreshPromise = (async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ refreshToken: tokenToUse, refresh_token: tokenToUse }),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Refresh failed (${res.status})`);
        }
        const data = (await res.json()) as {
          access_token?: string;
          accessToken?: string;
          refresh_token?: string;
          refreshToken?: string;
        };
        const nextAccess = data.access_token || data.accessToken || "";
        if (!nextAccess) {
          throw new Error("Refresh response missing access token");
        }
        currentAccessToken = nextAccess;
        currentRefreshToken = data.refresh_token || data.refreshToken || tokenToUse;
        if (currentUser) {
          void savePersistedSession({
            accessToken: currentAccessToken,
            refreshToken: currentRefreshToken,
            role: currentRole,
            user: currentUser,
          });
        }
        return nextAccess;
      } finally {
        clearTimeout(timeout);
        refreshPromise = null;
      }
    })();

    return refreshPromise;
  },

  async request<T>(endpoint: string, options: RequestInit = {}, retryCount = 1): Promise<T> {
    const isPublic =
      endpoint.startsWith("/auth/login") ||
      endpoint.startsWith("/auth/register") ||
      endpoint.startsWith("/auth/refresh") ||
      endpoint === "/health";

    if (!isPublic && !currentAccessToken) {
      if (currentRefreshToken) {
        try {
          await this.refreshSession();
        } catch {
          this.logout();
          notifyAuthExpired();
          throw new Error("Session expired. Please sign in again.");
        }
      } else {
        throw new Error("Authentication required. Please sign in.");
      }
    }

    const url = `${API_BASE_URL}${endpoint}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(options.headers as Record<string, string>),
    };

    if (currentAccessToken && !headers["Authorization"]) {
      headers["Authorization"] = `Bearer ${currentAccessToken}`;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000); // 30s timeout for cold start and cellular

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        signal: controller.signal,
      });

      // Refresh only via real refresh token — never silently switch user identity to a demo account
      if (response.status === 401 && !isPublic) {
        if (retryCount > 0 && currentRefreshToken) {
          try {
            await this.refreshSession();
            return this.request<T>(endpoint, options, retryCount - 1);
          } catch {
            // Fall through to clean logout below
          }
        }
        this.logout();
        notifyAuthExpired();
        throw new Error("Session expired or unauthorized. Please sign in again.");
      }

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`API Error ${response.status}: ${errorText}`);
      }

      notifyConnection(true);
      return (await response.json()) as T;
    } catch (err: any) {
      // Retry once on network timeout/abort
      if (retryCount > 0 && (err?.name === "AbortError" || err?.message?.includes("Network request failed"))) {
        return this.request<T>(endpoint, options, retryCount - 1);
      }
      if (!err?.message?.includes("Session expired")) {
        notifyConnection(false);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  },

  // 1. Health Probe
  async checkHealth(): Promise<{ connected: boolean; status: string; database?: string; postgis?: string }> {
    try {
      const res = await this.request<{ status: string; database: string; postgis_version?: string }>("/health");
      const isHealthy = res.status === "healthy" || res.status === "ok";
      notifyConnection(isHealthy);
      return {
        connected: isHealthy,
        status: res.status,
        database: res.database,
        postgis: res.postgis_version,
      };
    } catch {
      notifyConnection(false);
      return { connected: false, status: "offline" };
    }
  },

  // 2. Authentication
  getCurrentUser(): UserProfile | null {
    return currentUser;
  },

  async login(email: string, password: string): Promise<{ accessToken: string; user: UserProfile }> {
    const res = await this.request<{
      access_token: string;
      accessToken?: string;
      refresh_token?: string;
      refreshToken?: string;
      user: any;
    }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: email.trim(), password }),
    });

    const rawUser = res.user || {};
    if (rawUser.role && rawUser.role !== "citizen" && rawUser.role !== "responder") {
      throw new Error("Mobile app supports Citizen and First Responder accounts. Use the Web Console for Operator/Admin roles.");
    }

    const token = res.access_token || res.accessToken || "";
    const refresh = res.refresh_token || res.refreshToken || null;
    currentAccessToken = token;
    currentRefreshToken = refresh;
    const parsedRole: Role = rawUser.role === "responder" ? "responder" : "citizen";
    currentRole = parsedRole;

    currentUser = {
      id: rawUser.id || "",
      email: rawUser.email || email,
      fullName: rawUser.full_name || rawUser.fullName || rawUser.name || "User",
      name: rawUser.name || rawUser.full_name || "User",
      role: parsedRole,
      phone: rawUser.phone,
      campusName: rawUser.campus_name || rawUser.campusName || "Bhopal Emergency Zone",
    };

    await savePersistedSession({
      accessToken: token,
      refreshToken: refresh,
      role: parsedRole,
      user: currentUser,
    });

    notifyConnection(true);
    return { accessToken: token, user: currentUser };
  },

  async register(payload: {
    email: string;
    password: string;
    fullName: string;
    role: Role;
    phone?: string;
    campusCode?: string;
    unitCode?: string;
    responderType?: string;
    capabilities?: string[];
  }): Promise<{ accessToken: string; user: UserProfile }> {
    const res = await this.request<{
      access_token: string;
      accessToken?: string;
      refresh_token?: string;
      refreshToken?: string;
      user: any;
    }>("/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: payload.email.trim(),
        password: payload.password,
        full_name: payload.fullName.trim(),
        fullName: payload.fullName.trim(),
        name: payload.fullName.trim(),
        role: payload.role,
        phone: payload.phone?.trim() || undefined,
        campus_code: payload.campusCode?.trim() || undefined,
        campusCode: payload.campusCode?.trim() || undefined,
        unit_code: payload.role === "responder" ? payload.unitCode?.trim() || undefined : undefined,
        unitCode: payload.role === "responder" ? payload.unitCode?.trim() || undefined : undefined,
        responder_type: payload.role === "responder" ? payload.responderType || "campus_security" : undefined,
        capabilities:
          payload.role === "responder"
            ? payload.capabilities && payload.capabilities.length > 0
              ? payload.capabilities
              : ["first_aid", "security_patrol"]
            : undefined,
      }),
    });

    const token = res.access_token || res.accessToken || "";
    const refreshTok = res.refresh_token || res.refreshToken || null;
    currentAccessToken = token;
    currentRefreshToken = refreshTok;
    currentRole = payload.role;

    const rawUser = res.user || {};
    currentUser = {
      id: rawUser.id || "",
      email: rawUser.email || payload.email,
      fullName: payload.fullName,
      name: payload.fullName,
      role: payload.role,
      phone: payload.phone,
      campusName: rawUser.campus_name || rawUser.campusName || "Bhopal Metro Grid",
    };

    await savePersistedSession({
      accessToken: token,
      refreshToken: refreshTok,
      role: payload.role,
      user: currentUser,
    });

    notifyConnection(true);
    return { accessToken: token, user: currentUser };
  },

  async requestOperatorAccess(payload: {
    email: string;
    password: string;
    fullName: string;
    phone?: string;
    campusCode?: string;
    deskCode?: string;
    inviteCode?: string;
  }): Promise<{
    ok: boolean;
    pendingApproval: boolean;
    status: string;
    message: string;
    userId?: string;
  }> {
    return this.request("/auth/operator-access-request", {
      method: "POST",
      body: JSON.stringify({
        email: payload.email.trim(),
        password: payload.password,
        fullName: payload.fullName.trim(),
        full_name: payload.fullName.trim(),
        phone: payload.phone?.trim() || undefined,
        campusCode: payload.campusCode?.trim() || undefined,
        deskCode: payload.deskCode?.trim() || undefined,
        inviteCode: payload.inviteCode?.trim() || undefined,
      }),
    });
  },

  async restoreSession(): Promise<{ accessToken: string; user: UserProfile; role: Role } | null> {
    const saved = await loadPersistedSession();
    if (!saved?.accessToken || !saved?.user) {
      return null;
    }

    currentAccessToken = saved.accessToken;
    currentRefreshToken = saved.refreshToken;
    currentRole = saved.role === "responder" ? "responder" : "citizen";
    currentUser = saved.user;

    // Validate/refresh in background so offline or cold-start devices keep their session seamlessly
    try {
      const me = await this.getMe();
      if (me && me.id) {
        const verifiedRole: Role = me.role === "responder" ? "responder" : "citizen";
        currentRole = verifiedRole;
        currentUser = {
          id: me.id,
          email: me.email || saved.user.email,
          fullName: me.full_name || me.fullName || me.name || saved.user.fullName,
          name: me.name || me.full_name || saved.user.name,
          role: verifiedRole,
          phone: me.phone ?? saved.user.phone,
          campusName: me.campus_name || me.campusName || saved.user.campusName,
        };
        await savePersistedSession({
          accessToken: currentAccessToken || saved.accessToken,
          refreshToken: currentRefreshToken,
          role: currentRole,
          user: currentUser,
        });
      }
    } catch (err: any) {
      // Clear only if backend explicitly invalidated session (`Session expired or unauthorized`)
      if (err?.message?.includes("Session expired")) {
        this.logout();
        return null;
      }
    }

    return currentAccessToken && currentUser
      ? { accessToken: currentAccessToken, user: currentUser, role: currentRole }
      : null;
  },

  logout(): void {
    currentAccessToken = null;
    currentRefreshToken = null;
    currentUser = null;
    currentRole = "citizen";
    refreshPromise = null;
    void clearPersistedSession();
  },

  async getMe(): Promise<any> {
    return this.request("/auth/me");
  },

  // 3. Citizen Reports
  async getCitizenReports(): Promise<CitizenReport[]> {
    try {
      const rawList = await this.request<any[]>("/citizen/reports");
      return (rawList || []).map((item) => {
        let lat = 23.2599;
        let lng = 77.4126;
        if (item.location) {
          const rawLat = typeof item.location.lat === "number" ? item.location.lat : lat;
          const rawLng = typeof item.location.lng === "number" ? item.location.lng : lng;
          if (rawLat >= 28.4 && rawLat <= 28.8 && rawLng >= 77.0 && rawLng <= 77.5) {
            lat = Number((rawLat - 5.2853).toFixed(6));
            lng = Number((rawLng + 0.1395).toFixed(6));
          } else {
            lat = rawLat;
            lng = rawLng;
          }
        }

        const procState = String(item.processing_state || item.processingState || "received");
        const delivState = String(item.delivery_state || item.deliveryState || "received_by_server");
        const incStatus = item.incident_status || item.incidentStatus ? String(item.incident_status || item.incidentStatus) : "";
        const isCancelled = procState === "cancelled" || Boolean(item.cancelled_reason || item.cancelledReason);
        const hasIncident = Boolean(item.incident_id || item.incidentId);

        let currentStep = 1;
        if (isCancelled) currentStep = 1;
        else if (incStatus === "resolved" || incStatus === "closed") currentStep = 4;
        else if (incStatus === "assigned" || incStatus === "en_route" || incStatus === "on_scene" || incStatus === "arrived") currentStep = 3;
        else if (incStatus === "confirmed" || incStatus === "under_review" || procState === "ai_complete") currentStep = hasIncident ? 3 : 2;
        else if (procState === "queued_for_ai") currentStep = 2;

        let derivedStatus: CitizenReport["status"] = "in_review";
        let derivedLabel = delivState === "received_by_server" ? "Received" : delivState;
        if (isCancelled) {
          derivedStatus = "false_alarm";
          derivedLabel = "Cancelled";
        } else if (incStatus === "resolved" || incStatus === "closed") {
          derivedStatus = "resolved";
          derivedLabel = "Resolved";
        } else if (incStatus === "on_scene" || incStatus === "arrived") {
          derivedStatus = "on_scene";
          derivedLabel = "On Scene";
        } else if (incStatus === "en_route") {
          derivedStatus = "dispatched";
          derivedLabel = "En Route";
        } else if (incStatus === "assigned") {
          derivedStatus = "dispatched";
          derivedLabel = "Dispatched";
        } else if (incStatus === "confirmed" || procState === "ai_complete") {
          derivedStatus = "verified";
          derivedLabel = incStatus === "confirmed" ? "Confirmed" : "In Review";
        }

        return {
          id: item.id,
          title: item.text?.slice(0, 48) || `Incident #${item.id.slice(0, 6)}`,
          category: (item.category as IncidentCategory) || "hazard",
          timestamp: new Date(item.created_at || item.createdAt || Date.now()).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
          status: derivedStatus,
          statusLabel: derivedLabel,
          currentStep,
          stepDetails: item.cancelled_reason || item.cancelledReason || item.text || "Report logged in PostGIS grid.",
          locationLabel: item.location_label || item.locationLabel || "Bhopal City Center",
          location: { lat, lng },
        };
      });
    } catch (e) {
      console.warn("Failed to fetch citizen reports from backend", e);
      return [];
    }
  },

  async previewTextTriage(text: string): Promise<{
    suggestedCategory: IncidentCategory;
    suggestedUrgency: "low" | "medium" | "high" | "critical";
    modelScore: number;
    reviewRequired: boolean;
    explanation: string;
    modelVersion: string;
  }> {
    return this.request("/citizen/triage-preview", {
      method: "POST",
      body: JSON.stringify({ text: text.trim() }),
    });
  },

  async uploadMediaAsset(file: {
    uri: string;
    name: string;
    mimeType: string;
    sizeBytes?: number;
  }): Promise<string> {
    const fileRes = await fetch(file.uri);
    const blob = await fileRes.blob();
    const sizeBytes = file.sizeBytes || blob.size || 1024;
    const presign = await this.request<{
      mediaAssetId?: string;
      media_asset_id?: string;
      uploadUrl?: string;
      upload_url?: string;
    }>("/media/upload-url", {
      method: "POST",
      body: JSON.stringify({
        fileName: file.name,
        file_name: file.name,
        mimeType: file.mimeType,
        mime_type: file.mimeType,
        fileSizeBytes: sizeBytes,
        file_size_bytes: sizeBytes,
      }),
    });
    const assetId = presign.mediaAssetId || presign.media_asset_id || "";
    const uploadUrl = resolveMobileMediaUrl(presign.uploadUrl || presign.upload_url) || "";
    if (!assetId) {
      throw new Error("Media presign failed to return mediaAssetId");
    }
    if (uploadUrl) {
      const putRes = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": file.mimeType },
        body: blob,
      });
      if (!putRes.ok) {
        throw new Error(`Media upload failed with HTTP ${putRes.status}`);
      }
    }
    await this.request(`/media/${assetId}/confirm`, { method: "POST" });
    return assetId;
  },

  async createReport(input: {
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
  }): Promise<CitizenReport> {
    const hasCoords =
      typeof input.lat === "number" &&
      typeof input.lng === "number" &&
      input.source !== "unknown";
    const normalizedCategory =
      input.category === "personal_sos" ? "personal_safety" : input.category;
    const derivedChannel =
      input.channel ||
      (input.category === "personal_sos"
        ? "sos"
        : input.voiceTranscript
        ? "voice"
        : "form");

    const payload = {
      category: normalizedCategory,
      text: input.text || input.voiceTranscript || input.title,
      location: hasCoords
        ? {
            lat: input.lat,
            lng: input.lng,
            ...(typeof input.accuracyMeters === "number"
              ? { accuracy_meters: input.accuracyMeters }
              : {}),
            source: input.source || "manual_map",
          }
        : {
            source: "unknown",
            location_unknown: true,
          },
      location_label: hasCoords
        ? input.locationLabel || "Bhopal Metro Location"
        : "LOCATION UNKNOWN — Call Citizen",
      channel: derivedChannel,
      urgency: input.category === "personal_sos" ? "critical" : "high",
      idempotency_key: `rep_${Date.now()}_${Math.random().toString(36).substring(7)}`,
      media_asset_ids: input.mediaAssetIds ?? [],
    };

    const res = await this.request<any>("/citizen/reports", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    return {
      id: res.id,
      title: input.title,
      category: normalizedCategory,
      timestamp: "Just now",
      status: "in_review",
      statusLabel: res.deliveryState === "received_by_server" ? "Received" : "Submitted",
      currentStep: 2,
      stepDetails: "Persisted in PostgreSQL PostGIS, queued for AI triage & operator review.",
      locationLabel: res.locationLabel || payload.location_label,
      voiceTranscript: input.voiceTranscript,
      ...(hasCoords ? { location: { lat: input.lat!, lng: input.lng! } } : {}),
    };
  },

  async triggerSOS(coords?: GeoPoint | null): Promise<CitizenReport> {
    const hasRealCoords =
      Boolean(coords) &&
      coords?.source !== "unknown" &&
      typeof coords?.lat === "number" &&
      typeof coords?.lng === "number" &&
      !(Math.abs(coords.lat) < 1e-6 && Math.abs(coords.lng) < 1e-6);

    const payload = {
      location: hasRealCoords
        ? {
            lat: coords!.lat,
            lng: coords!.lng,
            ...(typeof coords!.accuracyMeters === "number"
              ? { accuracy_meters: coords!.accuracyMeters }
              : {}),
            source: coords!.source || "gps",
          }
        : {
            source: "unknown",
            location_unknown: true,
          },
      location_label: hasRealCoords
        ? "Live Emergency SOS Telemetry"
        : "LOCATION UNKNOWN — Call Citizen",
      note: hasRealCoords
        ? "Urgent SOS button activated from mobile app."
        : "Urgent SOS triggered without GPS lock — call citizen immediately.",
      idempotency_key: `sos_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    };

    const res = await this.request<any>("/citizen/sos", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    return {
      id: res.id,
      title: "CRITICAL PERSONAL SOS",
      category: "personal_sos",
      timestamp: "Just now",
      status: "received",
      statusLabel: hasRealCoords
        ? "Received · Awaiting operator triage"
        : "Location Unknown · Call Expected",
      currentStep: 1,
      stepDetails: hasRealCoords
        ? "Emergency SOS transmitted to control room for immediate operator confirmation."
        : "SOS delivered without GPS fix; operators flagged to call you immediately.",
      locationLabel: res.locationLabel || payload.location_label,
      ...(hasRealCoords ? { location: { lat: coords!.lat, lng: coords!.lng } } : {}),
    };
  },

  async updateReportLocation(reportId: string, coords: GeoPoint): Promise<void> {
    await this.request(`/citizen/reports/${reportId}/location`, {
      method: "PATCH",
      body: JSON.stringify({
        location: {
          lat: coords.lat,
          lng: coords.lng,
          ...(typeof coords.accuracyMeters === "number"
            ? { accuracy_meters: coords.accuracyMeters }
            : {}),
          source: coords.source || "gps",
        },
        location_label: "Live GPS Fix Acquired",
      }),
    });
  },

  // 4. Nearby Alerts
  async getNearbyAlerts(coords?: { lat: number; lng: number }): Promise<NearbyAlert[]> {
    const lat = coords?.lat ?? 23.2599;
    const lng = coords?.lng ?? 77.4126;

    try {
      const list = await this.request<any[]>(`/citizen/alerts/nearby?lat=${lat}&lng=${lng}`);
      return (list || []).map((item, idx) => {
        let alertLat = lat + ((idx % 3) - 1) * 0.0015;
        let alertLng = lng + ((idx % 2) - 0.5) * 0.002;
        if (item.location && typeof item.location.lat === "number") {
          alertLat = item.location.lat;
          alertLng = item.location.lng;
        }

        return {
          id: item.id || `alert_${idx}`,
          title: item.title || "Bhopal Safety Notice",
          category: (item.category as IncidentCategory) || "hazard",
          distance: item.distance_label || item.distanceLabel || "150m away",
          distanceMeters: 150,
          locationLabel: item.location_label || item.locationLabel || "Bhopal Metro",
          description: item.status_label || item.statusLabel || "Active monitoring in progress",
          status: item.tone === "active" ? "active" : "in_review",
          badgeText: item.tone?.toUpperCase() || (item.status ? String(item.status).toUpperCase() : "ACTIVE"),
          coordinate: { x: 50 + ((idx * 15) % 40), y: 50 + ((idx * 20) % 40) },
          location: { lat: alertLat, lng: alertLng },
          tone: item.tone || "active",
          urgency: item.tone === "active" ? "high" : "medium",
          createdAt: "Active",
        };
      });
    } catch (e) {
      console.warn("Failed to fetch alerts from backend", e);
      return [];
    }
  },

  // 5. Trusted Contacts
  async getContacts(): Promise<TrustedContact[]> {
    try {
      const list = await this.request<any[]>("/citizen/contacts");
      return (list || []).map((c) => ({
        id: c.id,
        name: c.name,
        initials: (c.name || "EC").slice(0, 2).toUpperCase(),
        relation: c.relationship_label || c.relationshipLabel || "Emergency Contact",
        phone: c.phone,
        status: c.is_active ? "active" : "pending",
      }));
    } catch (e) {
      console.warn("Failed to fetch contacts", e);
      return [];
    }
  },

  async addContact(input: { name: string; phone: string; relation: string }): Promise<TrustedContact> {
    const res = await this.request<any>("/citizen/contacts", {
      method: "POST",
      body: JSON.stringify({
        name: input.name,
        phone: input.phone,
        relationship_label: input.relation,
      }),
    });

    return {
      id: res.id,
      name: res.name,
      initials: res.name.slice(0, 2).toUpperCase(),
      relation: res.relationship_label || res.relationshipLabel || input.relation,
      phone: res.phone,
      status: "active",
    };
  },

  async deleteContact(id: string): Promise<void> {
    await this.request(`/citizen/contacts/${id}`, { method: "DELETE" });
  },

  // 6. Responder Endpoints
  async getResponderProfile(): Promise<ResponderProfile | null> {
    try {
      const p = await this.request<any>("/responder/profile");
      let lastLoc: GeoPoint | undefined;
      if (p.lastLocation) {
        lastLoc = {
          lat: Number(p.lastLocation.lat || 23.2599),
          lng: Number(p.lastLocation.lng || 77.4126),
        };
      }
      return {
        unitCode: p.unitCode || "F-2",
        unitName: p.displayName || `Unit ${p.unitCode}`,
        station: "Bhopal Central Emergency Station",
        crewCount: 4,
        isOnDuty: Boolean(p.isOnDuty),
        availability: p.availabilityStatus || "available",
        skills: p.capabilities || ["first_aid", "firefighting", "rescue"],
        shareLiveLocation: Boolean(p.shareLocation),
        alertSound: true,
        todayJobsCount: Number(p.todayJobsCount ?? 0),
        avgArrivalMinutes: Number(p.avgArrivalMinutes ?? 0),
        acceptanceRatePct: Number(p.acceptanceRatePct ?? 100),
        lastLocation: lastLoc,
      };
    } catch (e) {
      console.warn("Failed to fetch responder profile", e);
      return null;
    }
  },

  async updateDuty(
    isOnDuty: boolean,
    availabilityStatus: string = "available",
    shareLocation?: boolean
  ): Promise<any> {
    return this.request("/responder/duty", {
      method: "PATCH",
      body: JSON.stringify({
        isOnDuty,
        availabilityStatus: isOnDuty ? availabilityStatus : "off_duty",
        ...(shareLocation !== undefined ? { shareLocation } : {}),
      }),
    });
  },

  async sendLocationPing(lat: number, lng: number): Promise<any> {
    return this.request("/responder/location", {
      method: "POST",
      body: JSON.stringify({ lat, lng, source: "gps" }),
    });
  },

  async getResponderAssignments(): Promise<ResponderJob[]> {
    try {
      const list = await this.request<any[]>("/responder/assignments");
      return (list || []).map((a, idx) => {
        const inc = a.incident || {};
        let loc: GeoPoint | undefined;
        if (inc.location && typeof inc.location.lat === "number") {
          loc = { lat: inc.location.lat, lng: inc.location.lng };
        }

        const distKm = a.distanceKm ?? a.distance_km ?? 0.45;
        const etaMin = a.etaMinutes ?? a.eta_minutes ?? 3;

        return {
          id: a.id,
          incidentNumber: idx + 101,
          incidentId: a.incidentId || a.incident_id,
          title: inc.title || a.incidentTitle || `Assignment #${a.id.slice(0, 6)}`,
          category: (inc.category as IncidentCategory) || "fire_smoke",
          urgency: (inc.urgency as any) || "high",
          locationLabel: inc.locationLabel || inc.location_label || "Bhopal Metro",
          location: loc,
          distance: `${distKm.toFixed(1)} km`,
          distanceKm: distKm,
          eta: `${etaMin} min`,
          etaMinutes: etaMin,
          timeAgo: "Live dispatch",
          offerDeadline: a.offerDeadline || a.offer_deadline,
          status: a.status || "offered",
          aiSummary: a.routeNote || a.notes || inc.description || "Immediate field response requested.",
          routeNote: a.routeNote,
          description: inc.description ? String(inc.description) : undefined,
          voiceTranscript:
            inc.voiceTranscript || inc.voice_transcript
              ? String(inc.voiceTranscript || inc.voice_transcript)
              : undefined,
          media: mapMobileMediaList(inc.media),
        };
      });
    } catch (e) {
      console.warn("Failed to fetch responder assignments", e);
      return [];
    }
  },

  async getResponderHistory(): Promise<ResponderJob[]> {
    try {
      const list = await this.request<any[]>("/responder/history");
      return (list || []).map((a, idx) => {
        const inc = a.incident || {};
        return {
          id: a.id,
          incidentNumber: idx + 201,
          incidentId: a.incidentId || a.incident_id,
          title: inc.title || `Mission #${a.id.slice(0, 6)}`,
          category: (inc.category as IncidentCategory) || "hazard",
          urgency: (inc.urgency as any) || "medium",
          locationLabel: inc.locationLabel || inc.location_label || "Bhopal Metro",
          distance: `${(a.distanceKm ?? a.distance_km ?? 0.8).toFixed(1)} km`,
          distanceKm: a.distanceKm ?? a.distance_km ?? 0.8,
          eta: a.etaMinutes ?? a.eta_minutes ? `${a.etaMinutes ?? a.eta_minutes} min` : "Resolved",
          etaMinutes: a.etaMinutes ?? a.eta_minutes,
          timeAgo: a.completedAt || a.completed_at ? "Completed" : "Closed",
          status: a.status || "completed",
          aiSummary: a.routeNote || a.notes,
          description: inc.description ? String(inc.description) : undefined,
          voiceTranscript:
            inc.voiceTranscript || inc.voice_transcript
              ? String(inc.voiceTranscript || inc.voice_transcript)
              : undefined,
          media: mapMobileMediaList(inc.media),
        };
      });
    } catch {
      return [];
    }
  },

  async respondToOffer(assignmentId: string, accept: boolean): Promise<any> {
    return this.request(`/responder/offers/${assignmentId}/respond`, {
      method: "POST",
      body: JSON.stringify({
        status: accept ? "accepted" : "declined",
        reason: accept ? "Accepted by field responder" : "Declined by field responder",
      }),
    });
  },

  async updateAssignmentStatus(assignmentId: string, status: string, reason?: string): Promise<any> {
    return this.request(`/responder/assignments/${assignmentId}/status`, {
      method: "POST",
      body: JSON.stringify({
        status,
        reason: reason || `Transitioned to ${status} from mobile console.`,
      }),
    });
  },

  async addAssignmentNotes(assignmentId: string, notes: string): Promise<any> {
    return this.request(`/responder/assignments/${assignmentId}/notes`, {
      method: "POST",
      body: JSON.stringify({ notes }),
    });
  },

  async fetchRoute(
    from: { lat: number; lng: number },
    to: { lat: number; lng: number },
    profile: "driving" | "foot" | "bike" = "driving"
  ): Promise<RoadRoutePath> {
    try {
      const qs =
        `from_lat=${encodeURIComponent(String(from.lat))}` +
        `&from_lng=${encodeURIComponent(String(from.lng))}` +
        `&to_lat=${encodeURIComponent(String(to.lat))}` +
        `&to_lng=${encodeURIComponent(String(to.lng))}` +
        `&profile=${encodeURIComponent(profile)}`;
      const res = await this.request<any>(`/routing/route?${qs}`);
      if (Array.isArray(res?.coordinates) && res.coordinates.length >= 2) {
        return {
          coordinates: res.coordinates.map((pt: any) => [Number(pt[0]), Number(pt[1])] as [number, number]),
          distanceKm: Number(res.distanceKm ?? 0),
          durationMinutes: Math.max(1, Number(res.durationMinutes ?? 1)),
          source: res.source === "osrm_baseline" ? "osrm_baseline" : "campus_graph",
          avoidsNarrowRoads: Boolean(res.avoidsNarrowRoads),
          steps: Array.isArray(res.steps) ? (res.steps as RouteStep[]) : [],
        };
      }
    } catch (e) {
      console.warn("OSRM road route lookup failed; using direct fallback:", e);
    }
    const R = 6371;
    const dLat = ((to.lat - from.lat) * Math.PI) / 180;
    const dLng = ((to.lng - from.lng) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((from.lat * Math.PI) / 180) *
        Math.cos((to.lat * Math.PI) / 180) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);
    const distKm = Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)) * 100) / 100;
    return {
      coordinates: [
        [from.lat, from.lng],
        [to.lat, to.lng],
      ],
      distanceKm: distKm,
      durationMinutes: Math.max(1, Math.round((distKm / 25) * 60)),
      source: "campus_graph",
      avoidsNarrowRoads: false,
      steps: [],
    };
  },

  // 7. Operator & Analytics Endpoints
  async getOperatorIncidents(): Promise<MapIncidentItem[]> {
    try {
      const list = await this.request<any[]>("/operator/incidents");
      return (list || []).map((item) => {
        let lat = 23.2599;
        let lng = 77.4126;
        if (item.location && typeof item.location.lat === "number") {
          lat = item.location.lat;
          lng = item.location.lng;
        }

        return {
          id: item.id,
          title: item.title || `Incident #${item.publicCode || item.id.slice(0, 6)}`,
          category: (item.category as IncidentCategory) || "hazard",
          urgency: item.urgency || "high",
          location: { lat, lng },
          locationLabel: item.locationLabel || item.location_label || "Bhopal Perimeter",
          status: item.status || "reported",
          tone: item.status === "resolved" ? "resolved" : item.urgency === "critical" ? "active" : "caution",
        };
      });
    } catch (e) {
      console.warn("Failed to fetch operator incidents", e);
      return [];
    }
  },

  async getOperatorResponders(): Promise<MapResponderItem[]> {
    try {
      const list = await this.request<any[]>("/operator/responders");
      return (list || []).map((r) => {
        let lat = 23.2599;
        let lng = 77.4126;
        if (r.location && typeof r.location.lat === "number") {
          lat = r.location.lat;
          lng = r.location.lng;
        }

        return {
          id: r.id,
          unitCode: r.unitCode || r.unit_code || "Unit",
          displayName: r.displayName || r.display_name || r.unitCode || "Responder",
          responderType: r.responderType || r.responder_type || "campus_security",
          isOnDuty: Boolean(r.isOnDuty ?? r.is_on_duty ?? true),
          availabilityStatus: r.availabilityStatus || r.availability_status || "available",
          location: { lat, lng },
        };
      });
    } catch (e) {
      console.warn("Failed to fetch operator responders", e);
      return [];
    }
  },

  async getAnalyticsSummary(): Promise<OperatorKPISummary | null> {
    try {
      return await this.request<OperatorKPISummary>("/analytics/summary");
    } catch {
      return null;
    }
  },

  async dispatchResponder(incidentId: string, responderId: string, note?: string): Promise<any> {
    return this.request("/operator/actions/dispatch", {
      method: "POST",
      body: JSON.stringify({
        incidentId,
        responderId,
        note: note || "Immediate mobile dispatch order issued.",
      }),
    });
  },

  async getWalkwayRoute(from: GeoPoint, to: GeoPoint): Promise<{ distanceKm: number; durationMinutes: number; coordinates: Array<[number, number]> }> {
    try {
      const url = `/routing/route?from_lat=${from.lat}&from_lng=${from.lng}&to_lat=${to.lat}&to_lng=${to.lng}&profile=driving`;
      return await this.request<any>(url);
    } catch {
      // Honest straight-line estimate (25 km/h) if the routing engine is unreachable
      const R = 6371;
      const dLat = ((to.lat - from.lat) * Math.PI) / 180;
      const dLng = ((to.lng - from.lng) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos((from.lat * Math.PI) / 180) * Math.cos((to.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
      const km = Math.round(2 * R * Math.asin(Math.sqrt(a)) * 100) / 100;
      return {
        distanceKm: km,
        durationMinutes: Math.max(1, Math.round((km / 25) * 60)),
        coordinates: [
          [from.lat, from.lng],
          [to.lat, to.lng],
        ],
      };
    }
  },

  async getOperatingArea(): Promise<Array<[number, number]> | null> {
    if (!currentAccessToken) return null;
    try {
      const res = await this.request<{ polygon?: number[][] }>("/operating-area");
      if (!Array.isArray(res?.polygon) || res.polygon.length < 3) return null;
      const latLngs: Array<[number, number]> = res.polygon
        .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
        .map((pt) => [Number(pt[1]), Number(pt[0])]);
      return latLngs.length >= 3 ? latLngs : null;
    } catch {
      return null;
    }
  },

  // 8. Notification Inbox, Device Tokens & Preferences
  async getNotifications(
    limit = 50,
    unreadOnly = false
  ): Promise<{ items: NotificationItem[]; unreadCount: number; total: number }> {
    try {
      const res = await this.request<{
        items?: NotificationItem[];
        unread_count?: number;
        total?: number;
      }>(`/notifications?limit=${limit}&unread_only=${unreadOnly}`);
      return {
        items: res.items || [],
        unreadCount: Number(res.unread_count ?? 0),
        total: Number(res.total ?? (res.items || []).length),
      };
    } catch {
      return { items: [], unreadCount: 0, total: 0 };
    }
  },

  async markNotificationRead(notificationId: string): Promise<number> {
    try {
      const res = await this.request<{ unread_count?: number }>(
        `/notifications/${notificationId}/read`,
        { method: "POST" }
      );
      return Number(res.unread_count ?? 0);
    } catch {
      return 0;
    }
  },

  async markAllNotificationsRead(): Promise<void> {
    try {
      await this.request("/notifications/read-all", { method: "POST" });
    } catch {
      // ignore
    }
  },

  async dismissNotification(notificationId: string): Promise<number> {
    try {
      const res = await this.request<{ unread_count?: number }>(
        `/notifications/${notificationId}`,
        { method: "DELETE" }
      );
      return Number(res.unread_count ?? 0);
    } catch {
      return 0;
    }
  },

  async registerDevicePushToken(
    token: string,
    platform = "android",
    provider = "fcm",
    deviceName?: string
  ): Promise<void> {
    if (!currentAccessToken) return;
    try {
      await this.request("/notifications/devices", {
        method: "POST",
        body: JSON.stringify({
          token,
          platform,
          provider,
          device_name: deviceName,
        }),
      });
    } catch (e) {
      console.warn("Device token registration failed:", e);
    }
  },

  async unregisterDevicePushToken(token?: string): Promise<void> {
    try {
      await this.request("/notifications/devices/unregister", {
        method: "POST",
        body: token ? JSON.stringify({ token }) : "{}",
      });
    } catch {
      // ignore during logout
    }
  },

  async getNotificationPreferences(): Promise<NotificationPreferences> {
    try {
      return await this.request<NotificationPreferences>("/notifications/preferences");
    } catch {
      return {
        push_enabled: true,
        incident_updates_enabled: true,
        nearby_alerts_enabled: true,
        trusted_contact_alerts_enabled: true,
        critical_override_locked: true,
      };
    }
  },

  async updateNotificationPreferences(
    prefs: Partial<NotificationPreferences>
  ): Promise<NotificationPreferences> {
    return this.request<NotificationPreferences>("/notifications/preferences", {
      method: "PUT",
      body: JSON.stringify(prefs),
    });
  },
};
