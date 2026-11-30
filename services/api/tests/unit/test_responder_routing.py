from unittest.mock import patch

import pytest

from app.routing.engine import OSRMProvider


class _DummyClient:
    """Stands in for httpx.AsyncClient so no sockets/SSL are touched; _fetch is mocked per test."""

    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


@pytest.fixture(autouse=True)
def _no_real_http():
    with patch("httpx.AsyncClient", _DummyClient):
        yield


def _route(dist_km, minutes, narrow=False):
    return {
        "coordinates": [[23.2599, 77.4126], [23.2332, 77.4343]],
        "distanceKm": dist_km,
        "durationMinutes": minutes,
        "source": "osrm_baseline",
        "liveTraffic": False,
        "guaranteedSafe": False,
        "avoidsNarrowRoads": narrow,
    }


def _drive(coro):
    # Same approach as the other unit suites: step the coroutine manually (no event loop needed).
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def _run(provider):
    return _drive(provider.calculate_path(23.2599, 77.4126, 23.2332, 77.4343))


def _provider(**kw):
    return OSRMProvider("http://osrm.test", **kw)


def test_main_road_route_preferred_when_detour_is_reasonable():
    calls = []

    async def fake_fetch(self, client, profile, *a, exclude=None):
        calls.append((profile, exclude))
        return _route(5.0, 9) if exclude is None else _route(5.6, 10, narrow=True)

    with patch.object(OSRMProvider, "_fetch", fake_fetch):
        path = _run(_provider(avoid_narrow=True, max_detour_ratio=1.5))

    assert path["avoidsNarrowRoads"] is True
    assert path["distanceKm"] == 5.6
    assert ("driving", "narrow") in calls
    # Responders are vehicles: never request foot/bike graphs.
    assert all(p == "driving" for p, _ in calls)


def test_shortest_route_used_when_main_road_detour_is_too_long():
    async def fake_fetch(self, client, profile, *a, exclude=None):
        return _route(5.0, 9) if exclude is None else _route(14.0, 25, narrow=True)

    with patch.object(OSRMProvider, "_fetch", fake_fetch):
        path = _run(_provider(avoid_narrow=True, max_detour_ratio=1.5))

    assert path["avoidsNarrowRoads"] is False
    assert path["distanceKm"] == 5.0


def test_falls_back_to_shortest_when_no_main_road_route_or_exclude_unsupported():
    async def no_route(self, client, profile, *a, exclude=None):
        if exclude:
            return None  # NoRoute, e.g. incident on a lane
        return _route(3.2, 6)

    async def unsupported(self, client, profile, *a, exclude=None):
        if exclude:
            raise RuntimeError("InvalidValue: exclude=narrow")  # public demo server
        return _route(3.2, 6)

    for fetch in (no_route, unsupported):
        with patch.object(OSRMProvider, "_fetch", fetch):
            path = _run(_provider(avoid_narrow=True))
        assert path["source"] == "osrm_baseline"
        assert path["distanceKm"] == 3.2
        assert path["avoidsNarrowRoads"] is False


def test_narrow_avoidance_can_be_disabled_and_outage_degrades_to_straight_line():
    calls = []

    async def fake_fetch(self, client, profile, *a, exclude=None):
        calls.append(exclude)
        return _route(5.0, 9)

    with patch.object(OSRMProvider, "_fetch", fake_fetch):
        path = _run(_provider(avoid_narrow=False))
    assert calls == [None]
    assert path["distanceKm"] == 5.0

    async def down(self, client, profile, *a, exclude=None):
        raise ConnectionError("OSRM down")

    with patch.object(OSRMProvider, "_fetch", down):
        path = _run(_provider(avoid_narrow=True))
    assert path["source"] == "campus_graph"


def test_public_demo_osrm_skips_unsupported_narrow_roundtrip_and_formats_steps():
    from app.routing.engine import _format_osrm_steps

    calls = []

    async def fake_fetch(self, client, profile, *a, exclude=None):
        calls.append(exclude)
        route = _route(4.4, 7)
        route["coordinates"] = [[23.2599, 77.4126], [23.255, 77.418], [23.2332, 77.4343]]
        route["steps"] = _format_osrm_steps(
            [
                {
                    "steps": [
                        {
                            "name": "Hamidia Road",
                            "distance": 420.4,
                            "duration": 36.2,
                            "maneuver": {"type": "depart", "modifier": "south"},
                        },
                        {
                            "name": "Link Road No. 1",
                            "distance": 1200.0,
                            "duration": 95.0,
                            "maneuver": {"type": "turn", "modifier": "left"},
                        },
                    ]
                }
            ]
        )
        return route

    with patch.object(OSRMProvider, "_fetch", fake_fetch):
        path = _run(OSRMProvider("https://router.project-osrm.org", avoid_narrow=True))

    assert calls == [None]
    assert path["source"] == "osrm_baseline"
    assert len(path["coordinates"]) == 3
    assert path["steps"][0]["instruction"] == "Head south onto Hamidia Road"
    assert path["steps"][0]["distanceMeters"] == 420
    assert path["steps"][1]["instruction"] == "Turn left onto Link Road No. 1"
    assert path["distanceKm"] > 0
