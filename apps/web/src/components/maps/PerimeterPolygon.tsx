import { Polygon } from "react-leaflet";
import { useOperatingArea } from "@/hooks/useOperatingArea";

export function PerimeterPolygon({ positions }: { positions?: [number, number][] }) {
  const { positions: livePositions } = useOperatingArea(positions);

  return (
    <Polygon
      positions={livePositions}
      pathOptions={{ color: "#0F8A7A", weight: 2.5, fillOpacity: 0.06 }}
    />
  );
}
