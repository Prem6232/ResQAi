import { LocationPicker } from "@/components/maps/LocationPicker";
import { Button } from "@/components/ui/button";
import { useGeolocation } from "@/hooks/useGeolocation";
import { Input } from "@/components/ui/input";
import type { GeoPoint } from "@/types/common";
import { useEffect } from "react";
import { MapPin, RefreshCw } from "lucide-react";

export function StepLocationConfirm({
  label,
  onLabel,
  point,
  onPoint,
  gpsError,
  gpsLoading = false,
  onRequestGps,
}: {
  label: string;
  onLabel: (v: string) => void;
  point?: GeoPoint;
  onPoint?: (p: GeoPoint) => void;
  gpsError?: string;
  gpsLoading?: boolean;
  onRequestGps?: () => void;
}) {
  const localGeo = useGeolocation();
  const activePoint = point ?? localGeo.point;
  const activeError = gpsError ?? localGeo.error;

  useEffect(() => {
    if (!point && onPoint && localGeo.point.source === "gps") {
      onPoint(localGeo.point);
    }
  }, [point, localGeo.point, onPoint]);

  const handleRequestGps = () => {
    if (onRequestGps) {
      onRequestGps();
    } else {
      void localGeo.request();
    }
  };

  const handlePick = (next: GeoPoint) => {
    localGeo.setPoint(next);
    onPoint?.(next);
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-ink-700/70">
        Location is shared only with authorized operators and assigned responders after you confirm.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
        <span className="flex items-center gap-1.5 font-medium">
          <MapPin className="h-3.5 w-3.5 text-emerald-700" />
          {gpsLoading
            ? "Fetching your current GPS location..."
            : activePoint.source === "gps"
              ? `Current GPS: ${activePoint.lat.toFixed(4)}, ${activePoint.lng.toFixed(4)}${activePoint.accuracyMeters ? ` (±${Math.round(activePoint.accuracyMeters)} m)` : ""}`
              : activePoint.source === "manual_map"
                ? `Pinned on map: ${activePoint.lat.toFixed(4)}, ${activePoint.lng.toFixed(4)}`
                : "Current GPS unavailable — tap pin on map or retry"}
        </span>
        <Button type="button" variant="outline" size="sm" onClick={handleRequestGps} disabled={gpsLoading}>
          <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${gpsLoading ? "animate-spin" : ""}`} />
          Use current location
        </Button>
      </div>
      {activeError ? <p className="text-xs text-sos-600">{activeError}</p> : null}
      <LocationPicker value={activePoint} onChange={handlePick} />
      <Input value={label} onChange={(e) => onLabel(e.target.value)} placeholder="Building / landmark name" />
    </div>
  );
}
