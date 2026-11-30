import type { ReactNode } from "react";
import { MapContainer, TileLayer } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { mapConfig } from "@/config/map.config";
import type { LatLngExpression } from "leaflet";
import { INTERACTIVE_MAP_PROPS } from "./mapConstants";
import { PinchZoomController } from "./PinchZoomController";

export function CampusBaseMap({
  children,
  height = 220,
  zoom = mapConfig.defaultZoom,
  center,
}: {
  children?: ReactNode;
  height?: number;
  zoom?: number;
  center?: LatLngExpression;
}) {
  return (
    <div className="relative z-0 isolate overflow-hidden rounded-3xl" style={{ height }}>
      <MapContainer
        {...INTERACTIVE_MAP_PROPS}
        center={center ?? [mapConfig.campusCenter.lat, mapConfig.campusCenter.lng]}
        zoom={zoom}
        className="h-full w-full"
      >
        <TileLayer url={mapConfig.tileUrl} attribution={mapConfig.attribution} />
        <PinchZoomController />
        {children}
      </MapContainer>
    </div>
  );
}
