import { mapConfig } from "@/config/map.config";

export const syntheticCampusPolygon: [number, number][] = [
  [mapConfig.campusCenter.lat + 0.05, mapConfig.campusCenter.lng - 0.06],
  [mapConfig.campusCenter.lat + 0.05, mapConfig.campusCenter.lng + 0.06],
  [mapConfig.campusCenter.lat - 0.05, mapConfig.campusCenter.lng + 0.06],
  [mapConfig.campusCenter.lat - 0.05, mapConfig.campusCenter.lng - 0.06],
];

export function polygonLatLngToLngLat(points: [number, number][]): number[][] {
  return points.map(([lat, lng]) => [Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
}

export function polygonLngLatToLatLng(points: number[][]): [number, number][] {
  return points
    .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
    .map((pt) => [Number(pt[1]), Number(pt[0])]);
}

/**
 * Shared Leaflet MapContainer props enabling smooth two-finger pinch zoom
 * across both touchscreens (`touchZoom`) and laptop trackpads (`scrollWheelZoom`
 * for `ctrl+wheel` pinch gestures), without bouncing back at zoom limits.
 */
export const INTERACTIVE_MAP_PROPS = {
  touchZoom: true,
  scrollWheelZoom: true,
  bounceAtZoomLimits: false,
  zoomSnap: 0.25,
  zoomDelta: 1,
  wheelDebounceTime: 25,
  wheelPxPerZoomLevel: 60,
  attributionControl: true,
} as const;
