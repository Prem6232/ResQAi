# ResQAi responder routing (OSRM)

Responders get road routes over **main roads**. The custom profile
[`profiles/responder_car.lua`](profiles/responder_car.lua) is the stock OSRM car profile plus an
excludable `narrow` class (residential, service, living_street, track, path, or `width` < 4.5 m).

The API (`app/routing/engine.py`) requests the plain shortest route and an `exclude=narrow` route,
and uses the main-road route unless it is longer than `shortest * OSRM_MAX_DETOUR_RATIO + 0.3 km`.
If no main-road route exists (e.g. the incident is inside a lane) or the server does not support
`exclude=narrow` (the public demo server), it uses the shortest route. If OSRM is down it falls back to a
straight-line estimate.

## Build and run

```powershell
cd infra\osrm
.\prepare.ps1 -Pbf F:\path\to\your-region.osm.pbf   # extract + partition + customize (slow, RAM heavy)
docker compose up -d
```

Then set `OSRM_BASE_URL=http://localhost:5000` for the API (`services/api/.env`).

`data/` is git-ignored. Regenerate the profile from a newer stock `car.lua` with `build_profile.py`.

## Deploying

The Render API cannot reach `localhost`. Host this container somewhere public (any VM with ~4 GB RAM
for a regional extract) and set `OSRM_BASE_URL` on Render to its URL.
