import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, CircleMarker, MapContainer, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { Compass, Crosshair, Radio, RefreshCw } from "lucide-react";
import { mapConfig } from "@/config/map.config";
import { api } from "@/lib/api";
import { useLiveEvents } from "@/hooks/useLiveEvents";
import { useOperatingArea } from "@/hooks/useOperatingArea";
import { sendLocationPing } from "@/features/responder/api/sendLocationPing";
import type { GeoPoint } from "@/types/common";
import type { Incident } from "@/types/incident";
import type { AssignmentIncidentSummary } from "@/types/assignment";
import type { ResponderAvailability, ResponderProfile } from "@/types/responder";
import type { RoutePath } from "@/types/geospatial";
import { Button } from "@/components/ui/button";
import { IncidentMarker } from "./IncidentMarker";
import { INTERACTIVE_MAP_PROPS } from "./mapConstants";
import { PerimeterPolygon } from "./PerimeterPolygon";
import { PinchZoomController } from "./PinchZoomController";
import { ResponderMarker } from "./ResponderMarker";
import { RoutePolyline } from "./RoutePolyline";
import {
  applyWsResponderLocation,
  buildStraightLineRoute,
  computeGeoBounds,
  formatCoordinates,
  getResponderStatusTheme,
  haversineDistanceKm,
  isResponderTrackable,
} from "./liveResponderMapUtils";

type StatusFilter = "all" | "available" | "busy";

export interface LiveResponderMapProps {
  mode: "control_room" | "responder";
  height?: number;
  responders?: ResponderProfile[];
  incidents?: Incident[];
  selectedResponderId?: string;
  onSelectResponder?: (responder: ResponderProfile) => void;
  selectedIncidentId?: string;
  onSelectIncident?: (incident: Incident) => void;
  onRespondersUpdated?: (responders: ResponderProfile[]) => void;
  selfPoint?: GeoPoint;
  selfLabel?: string;
  targetIncident?: Incident | AssignmentIncidentSummary | null;
  etaMinutes?: number;
  distanceKm?: number;
  pollIntervalMs?: number;
  enableAutoPing?: boolean;
  onLocationSynced?: (point: GeoPoint) => void;
  showPerimeter?: boolean;
}

function MapViewportSync({
  focusId,
  focusPoint,
  boundsPoints,
  fitTrigger,
  boundaryPoints,
  fitBoundaryTrigger,
}: {
  focusId?: string;
  focusPoint?: { lat: number; lng: number } | null;
  boundsPoints: Array<{ lat: number; lng: number }>;
  fitTrigger: number;
  boundaryPoints?: [number, number][];
  fitBoundaryTrigger?: number;
}) {
  const map = useMap();
  const initialFitDone = useRef(false);
  // Track the last focusId we flew to — only fly when ID actually changes
  const lastFocusedId = useRef<string | undefined>(undefined);
  const lastBoundaryFit = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      map.invalidateSize();
    }, 120);
    return () => window.clearTimeout(timer);
  }, [map]);

  // Only fly to focusPoint when the FOCUSED RESPONDER ID changes (not on coord updates)
  useEffect(() => {
    if (!focusId || !focusPoint) {
      lastFocusedId.current = undefined;
      return;
    }
    if (focusId === lastFocusedId.current) return; // already panned here — don't re-pan on coord updates
    lastFocusedId.current = focusId;
    map.flyTo([focusPoint.lat, focusPoint.lng], 17, { duration: 0.6 });
  }, [focusId, focusPoint, map]);

  // Fit the full operating boundary polygon when explicitly requested ("Bhopal Metro")
  useEffect(() => {
    if (!fitBoundaryTrigger || fitBoundaryTrigger === lastBoundaryFit.current) return;
    lastBoundaryFit.current = fitBoundaryTrigger;
    lastFocusedId.current = undefined;
    if (boundaryPoints && boundaryPoints.length >= 3) {
      map.fitBounds(boundaryPoints, { padding: [24, 24], maxZoom: 15 });
    }
  }, [fitBoundaryTrigger, boundaryPoints, map]);

  useEffect(() => {
    if (fitTrigger === 0 && initialFitDone.current) return;
    lastFocusedId.current = undefined; // reset so next focusId selection will pan
    const bounds = computeGeoBounds(boundsPoints);
    if (bounds) {
      map.fitBounds(bounds, { padding: [36, 36], maxZoom: 16 });
      initialFitDone.current = true;
    } else if (boundsPoints.length === 1 && fitTrigger > 0) {
      map.flyTo([boundsPoints[0].lat, boundsPoints[0].lng], 15, { duration: 0.5 });
    } else if ((fitTrigger > 0 || !initialFitDone.current) && boundaryPoints && boundaryPoints.length >= 3) {
      map.fitBounds(boundaryPoints, { padding: [24, 24], maxZoom: 14 });
      initialFitDone.current = true;
    } else if (fitTrigger > 0 || !initialFitDone.current) {
      map.flyTo([23.2599, 77.4126], 13, { duration: 0.5 });
      initialFitDone.current = true;
    }
  }, [boundsPoints, boundaryPoints, fitTrigger, map]);

  return null;
}

export function LiveResponderMap({
  mode,
  height,
  responders: externalResponders,
  incidents = [],
  selectedResponderId,
  onSelectResponder,
  selectedIncidentId,
  onSelectIncident,
  onRespondersUpdated,
  selfPoint,
  selfLabel = "Your live unit",
  targetIncident = null,
  etaMinutes,
  distanceKm,
  pollIntervalMs = 5000,
  enableAutoPing = false,
  onLocationSynced,
  showPerimeter = true,
}: LiveResponderMapProps) {
  const { events, connected } = useLiveEvents();
  const { positions: operatingPolygon, refresh: refreshOperatingArea } = useOperatingArea();
  const [internalResponders, setInternalResponders] = useState<ResponderProfile[]>(
    externalResponders ?? []
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [focusId, setFocusId] = useState<string | undefined>(selectedResponderId);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [fitBoundaryTrigger, setFitBoundaryTrigger] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string | null>(null);

  const [liveSelfPoint, setLiveSelfPoint] = useState<GeoPoint>(
    selfPoint ?? {
      lat: mapConfig.campusCenter.lat,
      lng: mapConfig.campusCenter.lng,
      source: "unknown",
    }
  );
  const [gpsWarning, setGpsWarning] = useState<string | null>(null);
  const [autoPing, setAutoPing] = useState(enableAutoPing);
  const lastEventIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const liveSelfPointRef = useRef(liveSelfPoint);
  const onLocationSyncedRef = useRef(onLocationSynced);
  const onRespondersUpdatedRef = useRef(onRespondersUpdated);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    liveSelfPointRef.current = liveSelfPoint;
  }, [liveSelfPoint]);

  useEffect(() => {
    onLocationSyncedRef.current = onLocationSynced;
  }, [onLocationSynced]);

  useEffect(() => {
    onRespondersUpdatedRef.current = onRespondersUpdated;
  }, [onRespondersUpdated]);

  useEffect(() => {
    if (externalResponders) {
      setInternalResponders(externalResponders);
    }
  }, [externalResponders]);

  useEffect(() => {
    setFocusId(selectedResponderId);
  }, [selectedResponderId]);

  useEffect(() => {
    setAutoPing(enableAutoPing);
  }, [enableAutoPing]);

  useEffect(() => {
    if (selfPoint && selfPoint.source !== "unknown" && Number.isFinite(selfPoint.lat) && Number.isFinite(selfPoint.lng)) {
      liveSelfPointRef.current = selfPoint;
      setLiveSelfPoint(selfPoint);
    }
  }, [selfPoint]);

  const fetchControlRoomRoster = useCallback(async () => {
    if (mode !== "control_room") return;
    setSyncing(true);
    try {
      const [fresh] = await Promise.all([api.responders(), refreshOperatingArea()]);
      if (!mountedRef.current) return;
      setInternalResponders(fresh);
      onRespondersUpdatedRef.current?.(fresh);
      setLastUpdatedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }, [mode, refreshOperatingArea]);

  const hasExternalResponders = Boolean(externalResponders);

  // Initial fetch (if control room did not pass responders) + polling interval
  useEffect(() => {
    if (mode !== "control_room") return;
    if (!hasExternalResponders) {
      void fetchControlRoomRoster();
    } else {
      setLastUpdatedAt((prev) =>
        prev ?? new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
      );
    }

    const timer = window.setInterval(() => {
      void fetchControlRoomRoster();
    }, pollIntervalMs);

    return () => window.clearInterval(timer);
  }, [mode, hasExternalResponders, fetchControlRoomRoster, pollIntervalMs]);

  // Apply real-time WebSocket responder telemetry / assignment events
  useEffect(() => {
    if (events.length === 0) return;
    const latest = events[0];
    if (latest.id === lastEventIdRef.current) return;
    lastEventIdRef.current = latest.id;

    if (mode === "control_room") {
      setInternalResponders((prev) => {
        const updated = applyWsResponderLocation(prev, latest);
        if (updated !== prev) {
          onRespondersUpdatedRef.current?.(updated);
          setLastUpdatedAt(
            new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
          );
        }
        return updated;
      });
      if (latest.type === "assignment.updated" || latest.type === "assignment.offered") {
        void fetchControlRoomRoster();
      }
    }
  }, [events, mode, fetchControlRoomRoster]);

  // Watch browser geolocation in responder mode
  useEffect(() => {
    if (mode !== "responder" || typeof navigator === "undefined" || !navigator.geolocation) {
      return;
    }
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        setGpsWarning(null);
        const gpsPoint: GeoPoint = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyMeters: pos.coords.accuracy,
          source: "gps",
        };
        liveSelfPointRef.current = gpsPoint;
        setLiveSelfPoint(gpsPoint);
      },
      () => {
        setGpsWarning("GPS signal unavailable — using last known Bhopal coordinates.");
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 8000 }
    );
    return () => navigator.geolocation.clearWatch(watchId);
  }, [mode]);

  const sendManualPing = useCallback(async () => {
    if (mode !== "responder") return;
    const point = liveSelfPointRef.current;
    setSyncing(true);
    try {
      await sendLocationPing(point);
      if (!mountedRef.current) return;
      setLastUpdatedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      onLocationSyncedRef.current?.(point);
    } catch {
      if (mountedRef.current) {
        setGpsWarning("Could not sync location ping to dispatch server.");
      }
    } finally {
      if (mountedRef.current) setSyncing(false);
    }
  }, [mode]);

  // Optional 15s automatic GPS ping streaming in responder mode
  useEffect(() => {
    if (mode !== "responder" || !autoPing) return;
    void sendManualPing();
    const timer = window.setInterval(() => {
      void sendManualPing();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [mode, autoPing, sendManualPing]);

  const filteredResponders = useMemo(() => {
    if (statusFilter === "all") return internalResponders;
    return internalResponders.filter((r) => r.status === statusFilter);
  }, [internalResponders, statusFilter]);

  const trackableResponders = useMemo(
    () => filteredResponders.filter(isResponderTrackable),
    [filteredResponders]
  );

  const selectedResponder = useMemo(
    () => internalResponders.find((r) => r.id === focusId),
    [internalResponders, focusId]
  );

  const focusPoint = useMemo(() => {
    if (mode === "control_room") {
      return selectedResponder?.lastLocation
        ? { lat: selectedResponder.lastLocation.lat, lng: selectedResponder.lastLocation.lng }
        : null;
    }
    return null;
  }, [mode, selectedResponder]);

  const boundsPoints = useMemo(() => {
    if (mode === "control_room") {
      const pts: Array<{ lat: number; lng: number }> = [];
      for (const r of trackableResponders) {
        if (r.lastLocation) pts.push({ lat: r.lastLocation.lat, lng: r.lastLocation.lng });
      }
      for (const inc of incidents) {
        if (inc.location.source !== "unknown") {
          pts.push({ lat: inc.location.lat, lng: inc.location.lng });
        }
      }
      return pts;
    }
    const pts: Array<{ lat: number; lng: number }> = [
      { lat: liveSelfPoint.lat, lng: liveSelfPoint.lng },
    ];
    if (targetIncident?.location) {
      pts.push({ lat: targetIncident.location.lat, lng: targetIncident.location.lng });
    }
    return pts;
  }, [mode, trackableResponders, incidents, liveSelfPoint, targetIncident]);

  const [osrmRoute, setOsrmRoute] = useState<RoutePath | null>(null);
  const snappedLat = Math.round(liveSelfPoint.lat * 5000) / 5000;
  const snappedLng = Math.round(liveSelfPoint.lng * 5000) / 5000;
  const targetLat = targetIncident?.location?.lat;
  const targetLng = targetIncident?.location?.lng;

  useEffect(() => {
    if (mode !== "responder" || typeof targetLat !== "number" || typeof targetLng !== "number") {
      setOsrmRoute(null);
      return;
    }
    let active = true;
    api
      .fetchRoute({ lat: snappedLat, lng: snappedLng }, { lat: targetLat, lng: targetLng }, "driving")
      .then((route) => {
        if (active) setOsrmRoute(route);
      });
    return () => {
      active = false;
    };
  }, [mode, snappedLat, snappedLng, targetLat, targetLng]);

  const responderRoute: RoutePath | null = useMemo(() => {
    if (mode !== "responder" || !targetIncident?.location) return null;
    if (osrmRoute) return osrmRoute;
    return buildStraightLineRoute(liveSelfPoint, targetIncident.location, etaMinutes, distanceKm);
  }, [mode, targetIncident, osrmRoute, liveSelfPoint, etaMinutes, distanceKm]);

  const resolvedHeight = height ?? (mode === "control_room" ? 480 : 280);
  const initialCenter: [number, number] =
    mode === "responder" && targetIncident?.location
      ? [targetIncident.location.lat, targetIncident.location.lng]
      : mode === "responder"
        ? [liveSelfPoint.lat, liveSelfPoint.lng]
        : [23.2599, 77.4126];

  return (
    <div className="space-y-2.5 rounded-3xl border border-slate-200/80 bg-white p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-[11px] font-bold text-emerald-800 ring-1 ring-inset ring-emerald-600/20">
            <Radio className={`h-3 w-3 text-emerald-600 ${connected ? "animate-pulse" : ""}`} />
            {mode === "control_room"
              ? `Live Fleet · ${trackableResponders.length}/${internalResponders.length} units online`
              : "Live GPS Telemetry"}
          </span>
          {lastUpdatedAt ? (
            <span className="text-[11px] font-medium text-slate-500">Updated {lastUpdatedAt}</span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {mode === "control_room" ? (
            <>
              {(["all", "available", "busy"] as StatusFilter[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`rounded-full px-2.5 py-1 text-[11px] font-semibold capitalize transition ${
                    statusFilter === key
                      ? "bg-slate-900 text-white shadow-xs"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {key}
                </button>
              ))}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-700 border-emerald-200 hover:bg-emerald-100 hover:text-emerald-800"
                onClick={() => {
                  setFocusId(undefined);
                  setFitBoundaryTrigger((n) => n + 1);
                }}
              >
                <Compass className="mr-1 h-3 w-3 text-emerald-600" />
                Bhopal Metro
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                disabled={syncing}
                onClick={() => void fetchControlRoomRoster()}
              >
                <RefreshCw className={`mr-1 h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
                Sync
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant={autoPing ? "duty" : "outline"}
                className="h-7 rounded-full px-2.5 text-[11px]"
                onClick={() => setAutoPing((prev) => !prev)}
              >
                {autoPing ? "Auto-ping ON" : "Auto-ping 15s"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full px-2.5 text-[11px]"
                disabled={syncing}
                onClick={() => void sendManualPing()}
              >
                <Crosshair className="mr-1 h-3 w-3" />
                {syncing ? "Syncing…" : "Ping GPS"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 rounded-full px-2.5 text-[11px]"
                onClick={() => setFitTrigger((n) => n + 1)}
              >
                <Compass className="mr-1 h-3 w-3" />
                Re-center
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="relative z-0 isolate overflow-hidden rounded-2xl border border-black/5" style={{ height: resolvedHeight }}>
        <MapContainer
          {...INTERACTIVE_MAP_PROPS}
          center={initialCenter}
          zoom={mode === "control_room" ? 15 : mapConfig.defaultZoom}
          className="h-full w-full"
        >
          <TileLayer url={mapConfig.tileUrl} attribution={mapConfig.attribution} />
          <PinchZoomController />
          <MapViewportSync
            focusId={focusId}
            focusPoint={focusPoint}
            boundsPoints={boundsPoints}
            fitTrigger={fitTrigger}
            boundaryPoints={operatingPolygon}
            fitBoundaryTrigger={fitBoundaryTrigger}
          />
          {showPerimeter ? <PerimeterPolygon positions={operatingPolygon} /> : null}

          {mode === "control_room" ? (
            <>
              {incidents
                .filter((inc) => inc.location.source !== "unknown")
                .map((inc) => (
                  <IncidentMarker
                    key={inc.id}
                    incident={inc}
                    selected={selectedIncidentId === inc.id}
                    onSelect={onSelectIncident}
                  />
                ))}
              {trackableResponders.map((resp) => (
                <ResponderMarker
                  key={resp.id}
                  responder={resp}
                  selected={focusId === resp.id}
                  onSelect={(selected) => {
                    setFocusId(selected.id);
                    onSelectResponder?.(selected);
                  }}
                />
              ))}
            </>
          ) : (
            <>
              {liveSelfPoint.accuracyMeters ? (
                <Circle
                  center={[liveSelfPoint.lat, liveSelfPoint.lng]}
                  radius={Math.min(120, Math.max(12, liveSelfPoint.accuracyMeters))}
                  pathOptions={{ color: "#1D4ED8", weight: 1, fillColor: "#3B82F6", fillOpacity: 0.12 }}
                />
              ) : null}
              <CircleMarker
                center={[liveSelfPoint.lat, liveSelfPoint.lng]}
                radius={14}
                pathOptions={{ color: "#1D4ED8", weight: 1.5, fillColor: "#3B82F6", fillOpacity: 0.18 }}
              />
              <CircleMarker
                center={[liveSelfPoint.lat, liveSelfPoint.lng]}
                radius={7}
                pathOptions={{ color: "#FFFFFF", weight: 2.5, fillColor: "#1D4ED8", fillOpacity: 1 }}
              >
                <Tooltip direction="top" offset={[0, -6]} permanent>
                  {selfLabel}
                </Tooltip>
                <Popup>
                  <div className="text-xs">
                    <p className="font-semibold">{selfLabel}</p>
                    <p className="text-ink-700/70">
                      {formatCoordinates(liveSelfPoint.lat, liveSelfPoint.lng)} ({liveSelfPoint.source})
                    </p>
                  </div>
                </Popup>
              </CircleMarker>

              {targetIncident?.location ? (
                <>
                  <CircleMarker
                    center={[targetIncident.location.lat, targetIncident.location.lng]}
                    radius={11}
                    pathOptions={{ color: "#C81E1E", weight: 2, fillColor: "#E23B3B", fillOpacity: 0.35 }}
                  >
                    <Tooltip direction="top" offset={[0, -6]}>
                      {targetIncident.title} · {targetIncident.locationLabel}
                    </Tooltip>
                    <Popup>
                      <div className="text-xs">
                        <p className="font-semibold">{targetIncident.title}</p>
                        <p className="text-ink-700/70">{targetIncident.locationLabel}</p>
                      </div>
                    </Popup>
                  </CircleMarker>
                  {responderRoute ? <RoutePolyline route={responderRoute} /> : null}
                </>
              ) : null}
            </>
          )}
        </MapContainer>
      </div>

      {mode === "control_room" && trackableResponders.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            {trackableResponders.map((r) => {
              const theme = getResponderStatusTheme(r.status);
              const isSelected = focusId === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setFocusId(r.id);
                    onSelectResponder?.(r);
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-medium transition ${
                    isSelected
                      ? "border-command-500 bg-command-50 text-command-600"
                      : "border-black/5 bg-paper-50 text-ink-700 hover:bg-paper-100"
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: theme.fillColor }}
                  />
                  {r.unitCode}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-3 text-ink-700/60">
            {(["available", "busy", "off_duty"] as ResponderAvailability[]).map((st) => {
              const t = getResponderStatusTheme(st);
              return (
                <span key={st} className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.fillColor }} />
                  {t.label}
                </span>
              );
            })}
          </div>
        </div>
      ) : null}

      {mode === "responder" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-ink-700/65">
          <span>
            Coords: {formatCoordinates(liveSelfPoint.lat, liveSelfPoint.lng)}
            {responderRoute
              ? ` · ${responderRoute.source === "osrm_baseline" ? (responderRoute.avoidsNarrowRoads ? "Main-road route" : "Road route") : "Direct"} ${responderRoute.durationMinutes}m (${responderRoute.distanceKm} km)`
              : targetIncident?.location
                ? ` · Target ${distanceKm ?? haversineDistanceKm(liveSelfPoint, targetIncident.location)} km`
                : ""}
            {responderRoute?.steps?.[0]?.instruction ? ` · ${responderRoute.steps[0].instruction}` : ""}
          </span>
          {gpsWarning ? <span className="text-amber-700">{gpsWarning}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
