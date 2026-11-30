import { useEffect, useState } from "react";
import { mobileApi } from "../services/api";
import type { GeoPoint, RoadRoutePath } from "../types";

/**
 * Fetches real OSRM road-network geometry, distance, ETA, and turn steps between
 * responder telemetry and an incident target, snapping origin coords (~20m) so
 * small GPS jitter does not trigger redundant API requests or map flickers.
 */
export function useRoadRoute(
  fromPoint?: Pick<GeoPoint, "lat" | "lng"> | null,
  toPoint?: Pick<GeoPoint, "lat" | "lng"> | null,
  enabled = true
): { route: RoadRoutePath | null; loading: boolean } {
  const [route, setRoute] = useState<RoadRoutePath | null>(null);
  const [loading, setLoading] = useState(false);

  const hasValidFrom =
    Boolean(fromPoint) &&
    typeof fromPoint?.lat === "number" &&
    typeof fromPoint?.lng === "number";
  const hasValidTo =
    Boolean(toPoint) &&
    typeof toPoint?.lat === "number" &&
    typeof toPoint?.lng === "number" &&
    !(Math.abs(toPoint.lat) < 1e-6 && Math.abs(toPoint.lng) < 1e-6);

  const snappedFromLat = hasValidFrom ? Math.round(fromPoint!.lat * 5000) / 5000 : null;
  const snappedFromLng = hasValidFrom ? Math.round(fromPoint!.lng * 5000) / 5000 : null;
  const toLat = hasValidTo ? toPoint!.lat : null;
  const toLng = hasValidTo ? toPoint!.lng : null;

  useEffect(() => {
    if (!enabled || snappedFromLat === null || snappedFromLng === null || toLat === null || toLng === null) {
      setRoute(null);
      setLoading(false);
      return;
    }

    let active = true;
    setLoading(true);
    mobileApi
      .fetchRoute({ lat: snappedFromLat, lng: snappedFromLng }, { lat: toLat, lng: toLng }, "driving")
      .then((res) => {
        if (active) setRoute(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [enabled, snappedFromLat, snappedFromLng, toLat, toLng]);

  return { route, loading };
}
