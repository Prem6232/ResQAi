import logging
import time
from typing import Any, Dict, List, Optional, Tuple
from app.common.spatial import haversine_distance

logger = logging.getLogger("sentinelgrid.routing")

_OSRM_ROUTE_CACHE: Dict[Tuple[float, float, float, float, str], Tuple[float, float, int]] = {}
_OSRM_CACHE_TTL_SECONDS = 60.0

class StraightLineProvider:
    """
    Straight-line geodesic routing provider fallback.
    Estimates emergency response travel time across campus paths and roads
    assuming an average speed of 25 km/h.
    """
    AVERAGE_CAMPUS_SPEED_KMH = 25.0

    @classmethod
    def calculate(cls, lat1: float, lng1: float, lat2: float, lng2: float) -> Tuple[float, int]:
        """
        Calculate distance in kilometers and estimated travel time in minutes.
        Returns: (distance_km, eta_minutes)
        """
        dist_km = haversine_distance(lat1, lng1, lat2, lng2)
        dist_km = round(dist_km, 2)

        # Calculate ETA minutes, minimum 1 minute if distance > 0
        hours = dist_km / cls.AVERAGE_CAMPUS_SPEED_KMH
        eta_minutes = max(1, round(hours * 60))
        return dist_km, eta_minutes

    @classmethod
    def calculate_path(cls, lat1: float, lng1: float, lat2: float, lng2: float) -> Dict[str, Any]:
        dist_km, eta_minutes = cls.calculate(lat1, lng1, lat2, lng2)
        return {
            "coordinates": [[lat1, lng1], [lat2, lng2]],
            "distanceKm": dist_km,
            "durationMinutes": eta_minutes,
            "source": "campus_graph",
            "liveTraffic": False,
            "guaranteedSafe": False,
            "steps": [],
        }


def _format_osrm_steps(legs: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Build concise road maneuver instructions from OSRM leg steps."""
    formatted: List[Dict[str, Any]] = []
    for leg in legs or []:
        for step in leg.get("steps") or []:
            maneuver = step.get("maneuver") or {}
            m_type = str(maneuver.get("type") or "continue").replace("_", " ")
            m_mod = str(maneuver.get("modifier") or "").replace("_", " ").strip()
            road_name = str(step.get("name") or "").strip()
            dist_m = int(round(float(step.get("distance", 0.0) or 0.0)))
            dur_s = int(round(float(step.get("duration", 0.0) or 0.0)))

            if m_type == "depart":
                action = f"Head {m_mod}" if m_mod else "Depart"
            elif m_type == "arrive":
                action = "Arrive at incident location"
            elif m_mod:
                action = f"{m_type.title()} {m_mod}"
            else:
                action = m_type.title()

            instruction = f"{action} onto {road_name}" if road_name and m_type != "arrive" else action
            formatted.append({
                "instruction": instruction,
                "roadName": road_name,
                "distanceMeters": dist_m,
                "durationSeconds": dur_s,
                "maneuver": f"{m_type} {m_mod}".strip(),
            })
    return formatted


class OSRMProvider:
    """
    Open Source Routing Machine (OSRM) driving / foot profile client.
    Falls back gracefully to StraightLineProvider on timeout or connection error.
    """
    def __init__(
        self,
        base_url: Optional[str] = None,
        avoid_narrow: Optional[bool] = None,
        max_detour_ratio: Optional[float] = None,
    ):
        from app.core.config import settings

        self.base_url = (base_url or "").rstrip("/")
        self.avoid_narrow = (
            bool(getattr(settings, "OSRM_AVOID_NARROW_ROADS", True)) if avoid_narrow is None else avoid_narrow
        )
        self.max_detour_ratio = float(
            getattr(settings, "OSRM_MAX_DETOUR_RATIO", 1.5) if max_detour_ratio is None else max_detour_ratio
        )

    async def calculate(self, lat1: float, lng1: float, lat2: float, lng2: float) -> Tuple[float, int]:
        path = await self.calculate_path(lat1, lng1, lat2, lng2, profile="driving")
        return float(path["distanceKm"]), int(path["durationMinutes"])

    async def _fetch(
        self,
        client: Any,
        profile: str,
        lat1: float,
        lng1: float,
        lat2: float,
        lng2: float,
        exclude: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Single OSRM route request. Returns a route dict, or None on NoRoute / error / bad response."""
        url = (
            f"{self.base_url}/route/v1/{profile}/"
            f"{lng1},{lat1};{lng2},{lat2}?overview=full&geometries=geojson&steps=true"
        )
        if exclude:
            url += f"&exclude={exclude}"
        resp = await client.get(url)
        if resp.status_code != 200:
            return None
        routes = resp.json().get("routes", [])
        if not routes:
            return None
        primary = routes[0]
        raw_coords: List[List[float]] = primary.get("geometry", {}).get("coordinates") or []
        lat_lng_coords = [[float(pt[1]), float(pt[0])] for pt in raw_coords if len(pt) >= 2]
        if len(lat_lng_coords) < 2:
            return None
        return {
            "coordinates": lat_lng_coords,
            "distanceKm": round(float(primary.get("distance", 0.0)) / 1000.0, 2),
            "durationMinutes": max(1, round(float(primary.get("duration", 0.0)) / 60.0)),
            "source": "osrm_baseline",
            "liveTraffic": False,
            "guaranteedSafe": False,
            "avoidsNarrowRoads": exclude == "narrow",
            "steps": _format_osrm_steps(primary.get("legs") or []),
        }

    async def calculate_path(
        self,
        lat1: float,
        lng1: float,
        lat2: float,
        lng2: float,
        profile: str = "driving",
    ) -> Dict[str, Any]:
        """
        Road route for emergency vehicles.

        1. Fetch the plain shortest road route.
        2. If narrow-road avoidance is on (and not using public router.project-osrm.org
           which does not support custom `exclude=narrow`), also fetch `exclude=narrow`
           and prefer it unless it exceeds `max_detour_ratio` * shortest + 0.3 km.
        3. Any failure degrades to the shortest route, then to straight line.
        """
        if not self.base_url:
            return StraightLineProvider.calculate_path(lat1, lng1, lat2, lng2)

        # Responders are vehicles. A foot/bike path would send them down lanes they cannot drive.
        safe_profile = "driving"
        is_public_demo_osrm = "router.project-osrm.org" in self.base_url.lower()
        try:
            import httpx

            async with httpx.AsyncClient(timeout=5.0) as client:
                shortest = await self._fetch(client, safe_profile, lat1, lng1, lat2, lng2)
                if shortest is None:
                    return StraightLineProvider.calculate_path(lat1, lng1, lat2, lng2)
                if not self.avoid_narrow or is_public_demo_osrm:
                    return shortest
                try:
                    main_roads = await self._fetch(
                        client, safe_profile, lat1, lng1, lat2, lng2, exclude="narrow"
                    )
                except Exception as e:
                    logger.info(f"OSRM exclude=narrow unavailable ({e}); using shortest route.")
                    main_roads = None
                if main_roads is not None:
                    limit_km = shortest["distanceKm"] * self.max_detour_ratio + 0.3
                    if main_roads["distanceKm"] <= limit_km:
                        return main_roads
                return shortest
        except Exception as e:
            logger.warning(f"OSRM route lookup failed: {e}. Falling back to StraightLineProvider.")

        return StraightLineProvider.calculate_path(lat1, lng1, lat2, lng2)


# Default router instance
routing_engine = StraightLineProvider()

def calculate_route(lat1: float, lng1: float, lat2: float, lng2: float) -> Tuple[float, int]:
    """Calculate distance in km and ETA in minutes using configured routing engine."""
    return routing_engine.calculate(lat1, lng1, lat2, lng2)


async def calculate_route_async(
    lat1: float,
    lng1: float,
    lat2: float,
    lng2: float,
    profile: str = "driving",
) -> Tuple[float, int, str]:
    """
    Calculate road distance and ETA via OSRMProvider with TTL cache, falling back
    to StraightLineProvider on timeout/unavailability and returning route source.
    """
    from app.core.config import settings

    base_url = (getattr(settings, "OSRM_BASE_URL", "") or "").strip()
    if not base_url:
        dist_km, eta_min = StraightLineProvider.calculate(lat1, lng1, lat2, lng2)
        return dist_km, eta_min, "estimated_straight_line"

    cache_key = (
        round(lat1, 4),
        round(lng1, 4),
        round(lat2, 4),
        round(lng2, 4),
        profile,
    )
    now = time.monotonic()
    cached = _OSRM_ROUTE_CACHE.get(cache_key)
    if cached and (now - cached[0]) <= _OSRM_CACHE_TTL_SECONDS:
        return cached[1], cached[2], "osrm"

    provider = OSRMProvider(base_url=base_url)
    path = await provider.calculate_path(lat1, lng1, lat2, lng2, profile=profile)
    dist_km = float(path["distanceKm"])
    eta_min = int(path["durationMinutes"])
    if path.get("source") == "osrm_baseline":
        _OSRM_ROUTE_CACHE[cache_key] = (now, dist_km, eta_min)
        return dist_km, eta_min, "osrm"
    return dist_km, eta_min, "estimated_straight_line"
