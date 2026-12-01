import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { mobileApi } from "../services/api";
import { mobileRealtime } from "../services/realtime";

export const DEFAULT_BHOPAL_BOUNDARY: Array<[number, number]> = [
  [23.16, 77.3],
  [23.16, 77.53],
  [23.35, 77.53],
  [23.35, 77.3],
];

let cachedMobileBoundary: Array<[number, number]> | null = null;

function convertLngLatRing(polygon?: unknown): Array<[number, number]> | null {
  if (!Array.isArray(polygon) || polygon.length < 3) return null;
  const ring = polygon
    .filter(
      (pt): pt is [number, number] =>
        Array.isArray(pt) &&
        pt.length >= 2 &&
        Number.isFinite(Number(pt[0])) &&
        Number.isFinite(Number(pt[1]))
    )
    .map((pt) => [Number(pt[1]), Number(pt[0])] as [number, number]);
  return ring.length >= 3 ? ring : null;
}

/**
 * Keeps mobile maps aligned with Admin-configured PostGIS operating boundaries.
 * Fetches `/operating-area` on mount and foreground resume, and updates live via WS.
 */
export function useOperatingArea(explicitBoundary?: Array<[number, number]>): Array<[number, number]> {
  const [boundary, setBoundary] = useState<Array<[number, number]>>(
    () => explicitBoundary ?? cachedMobileBoundary ?? DEFAULT_BHOPAL_BOUNDARY
  );

  useEffect(() => {
    if (explicitBoundary && explicitBoundary.length >= 3) {
      setBoundary(explicitBoundary);
      return;
    }

    let mounted = true;
    const loadBoundary = async () => {
      const next = await mobileApi.getOperatingArea();
      if (mounted && next && next.length >= 3) {
        cachedMobileBoundary = next;
        setBoundary(next);
      }
    };

    void loadBoundary();

    const unsubscribe = mobileRealtime.subscribe((event) => {
      if (!event) return;
      if (event.type === "operating_area.updated") {
        const ring = convertLngLatRing(event.payload?.polygon);
        if (ring) {
          cachedMobileBoundary = ring;
          if (mounted) setBoundary(ring);
        } else {
          void loadBoundary();
        }
      } else if (event.type === "ws.reconnected") {
        void loadBoundary();
      }
    });

    const appSub = AppState.addEventListener?.("change", (state) => {
      if (state === "active") {
        void loadBoundary();
      }
    });

    const intervalId = setInterval(() => {
      void loadBoundary();
    }, 30_000);
    if (typeof intervalId === "object" && intervalId !== null && "unref" in intervalId) {
      (intervalId as { unref: () => void }).unref();
    }

    return () => {
      mounted = false;
      unsubscribe();
      appSub?.remove?.();
      clearInterval(intervalId);
    };
  }, [explicitBoundary]);

  return explicitBoundary && explicitBoundary.length >= 3 ? explicitBoundary : boundary;
}
