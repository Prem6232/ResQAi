import { useEffect } from "react";
import { useMap } from "react-leaflet";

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

type GestureLikeEvent = Event & {
  scale?: number;
  clientX?: number;
  clientY?: number;
};

type InteractiveMapHandle = {
  touchZoom?: { enable?: () => void };
  scrollWheelZoom?: { enable?: () => void };
  dragging?: { enable?: () => void };
  getContainer?: () => HTMLElement;
  getZoom?: () => number;
  setZoom?: (zoom: number, options?: { animate?: boolean }) => void;
  setZoomAround?: (
    latlng: unknown,
    zoom: number,
    options?: { animate?: boolean }
  ) => void;
  mouseEventToContainerPoint?: (ev: MouseEvent) => unknown;
};

/**
 * Ensures Leaflet pinch/wheel handlers stay active on mount, locks CSS
 * `touch-action: none` on the map container so browsers don't hijack
 * two-finger gestures into page zoom, and bridges Safari WebKit GestureEvents.
 */
export function PinchZoomController() {
  const map = useMap() as unknown as InteractiveMapHandle | undefined;

  useEffect(() => {
    map?.touchZoom?.enable?.();
    map?.scrollWheelZoom?.enable?.();
    map?.dragging?.enable?.();

    const container = map?.getContainer?.();
    if (!container) return;

    container.style.touchAction = "none";

    let baseZoom = 0;

    const onGestureStart = (event: Event) => {
      event.preventDefault();
      baseZoom = map?.getZoom?.() ?? 13;
    };

    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as GestureLikeEvent;
      if (typeof gesture.scale !== "number" || gesture.scale <= 0) return;

      const targetZoom = baseZoom + Math.log2(gesture.scale);
      if (
        typeof gesture.clientX === "number" &&
        typeof gesture.clientY === "number" &&
        map?.mouseEventToContainerPoint &&
        map?.setZoomAround
      ) {
        const point = map.mouseEventToContainerPoint(
          gesture as unknown as MouseEvent
        );
        map.setZoomAround(point, targetZoom, { animate: false });
      } else {
        map?.setZoom?.(targetZoom, { animate: false });
      }
    };

    const onGestureEnd = (event: Event) => {
      event.preventDefault();
    };

    container.addEventListener("gesturestart", onGestureStart, { passive: false });
    container.addEventListener("gesturechange", onGestureChange, { passive: false });
    container.addEventListener("gestureend", onGestureEnd, { passive: false });

    return () => {
      container.removeEventListener("gesturestart", onGestureStart);
      container.removeEventListener("gesturechange", onGestureChange);
      container.removeEventListener("gestureend", onGestureEnd);
    };
  }, [map]);

  return null;
}
