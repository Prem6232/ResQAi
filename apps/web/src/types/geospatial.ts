export interface CampusBounds {
  name: string;
  polygon: [number, number][];
  srid: 4326;
}

export interface RoutePath {
  coordinates: [number, number][];
  durationMinutes: number;
  distanceKm: number;
  source: "osrm_baseline" | "campus_graph" | "demo_adapter";
  liveTraffic: false;
  guaranteedSafe: false;
  /** True when the route was computed with narrow lanes excluded (main roads only). */
  avoidsNarrowRoads?: boolean;
}

export interface DensityCell {
  lat: number;
  lng: number;
  weight: number;
}
