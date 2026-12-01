import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { AuthContext } from "@/context/authContextStore";
import { WebSocketCtx } from "@/context/webSocketStore";
import { api, type OperatingArea } from "@/lib/api";
import { polygonLngLatToLatLng, syntheticCampusPolygon } from "@/components/maps/mapConstants";

export const OPERATING_AREA_EVENT = "resqai:operating-area-updated";

let cachedBoundaryLatLng: [number, number][] | null = null;
let cachedAreaName = "Bhopal Metropolitan Safety Grid";

function extractLatLngRing(polygon?: number[][]): [number, number][] | null {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  const converted = polygonLngLatToLatLng(polygon);
  return converted.length >= 3 ? converted : null;
}

export function notifyOperatingAreaUpdated(area: OperatingArea | null | undefined) {
  if (!area) return;
  const ring = extractLatLngRing(area.polygon);
  if (ring) {
    cachedBoundaryLatLng = ring;
  }
  if (area.name) {
    cachedAreaName = area.name;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(OPERATING_AREA_EVENT, { detail: area }));
  }
}

export function useOperatingArea(explicitPositions?: [number, number][]) {
  const auth = useContext(AuthContext);
  const ws = useContext(WebSocketCtx);
  const userId = auth?.user?.id;
  const activeRole = auth?.user?.activeRole;

  const [positions, setPositions] = useState<[number, number][]>(
    () => explicitPositions ?? cachedBoundaryLatLng ?? syntheticCampusPolygon
  );
  const [areaName, setAreaName] = useState<string>(cachedAreaName);
  const [hasServerBoundary, setHasServerBoundary] = useState<boolean>(
    () => Boolean(explicitPositions || cachedBoundaryLatLng)
  );

  const refresh = useCallback(async () => {
    if (explicitPositions || !userId) return;
    const area = await api.getOperatingArea(activeRole);
    if (!area) return;
    const ring = extractLatLngRing(area.polygon);
    if (ring) {
      cachedBoundaryLatLng = ring;
      setPositions(ring);
      setHasServerBoundary(true);
    }
    if (area.name) {
      cachedAreaName = area.name;
      setAreaName(area.name);
    }
  }, [explicitPositions, userId, activeRole]);

  useEffect(() => {
    if (explicitPositions) {
      setPositions(explicitPositions);
      setHasServerBoundary(true);
      return;
    }
    if (!userId) return;
    void refresh();

    const handleCustomUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<OperatingArea>).detail;
      const ring = extractLatLngRing(detail?.polygon);
      if (ring) {
        cachedBoundaryLatLng = ring;
        setPositions(ring);
        setHasServerBoundary(true);
      }
      if (detail?.name) {
        cachedAreaName = detail.name;
        setAreaName(detail.name);
      }
    };

    const handleVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        void refresh();
      }
    };

    const handleFocus = () => {
      void refresh();
    };

    window.addEventListener(OPERATING_AREA_EVENT, handleCustomUpdate);
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    const intervalId = window.setInterval(() => {
      void refresh();
    }, 30_000);

    return () => {
      window.removeEventListener(OPERATING_AREA_EVENT, handleCustomUpdate);
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [explicitPositions, userId, refresh]);

  // Re-fetch when WebSocket transitions back to connected (avoid duplicate mount call)
  const latestEvent = ws?.events?.[0];
  const wsConnected = ws?.connected;
  const prevWsConnectedRef = useRef<boolean | undefined>(wsConnected);
  useEffect(() => {
    if (explicitPositions || !latestEvent) return;
    if (latestEvent.type === "operating_area.updated") {
      const payload = (latestEvent.payload || {}) as { polygon?: number[][]; name?: string };
      const ring = extractLatLngRing(payload.polygon);
      if (ring) {
        cachedBoundaryLatLng = ring;
        setPositions(ring);
        setHasServerBoundary(true);
      } else {
        void refresh();
      }
      if (payload.name) {
        cachedAreaName = payload.name;
        setAreaName(payload.name);
      }
    }
  }, [explicitPositions, latestEvent, refresh]);

  useEffect(() => {
    const wasConnected = prevWsConnectedRef.current;
    prevWsConnectedRef.current = wsConnected;
    if (!explicitPositions && wsConnected && wasConnected === false) {
      void refresh();
    }
  }, [explicitPositions, wsConnected, refresh]);

  return {
    positions: explicitPositions ?? positions,
    areaName,
    hasServerBoundary,
    refresh,
  };
}
