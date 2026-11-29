# Builds the ResQAi responder routing graph (car profile + excludable "narrow" class).
# Usage:  .\prepare.ps1 [-Pbf F:\bus_man\osrm\central-zone-latest.osm.pbf]
param(
  [string]$Pbf = "F:\bus_man\osrm\central-zone-latest.osm.pbf"
)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$data = Join-Path $here "data"
New-Item -ItemType Directory -Force -Path $data | Out-Null
if (-not (Test-Path $Pbf)) { throw "OSM extract not found: $Pbf (download a Geofabrik .osm.pbf covering your city)" }
Copy-Item $Pbf (Join-Path $data "region.osm.pbf") -Force

$img = "osrm/osrm-backend"
docker run --rm -v "${data}:/data" -v "$here\profiles:/profiles" $img osrm-extract -p /profiles/responder_car.lua /data/region.osm.pbf
docker run --rm -v "${data}:/data" $img osrm-partition /data/region.osrm
docker run --rm -v "${data}:/data" $img osrm-customize /data/region.osrm
Write-Host "Done. Start with: docker compose -f $here\docker-compose.yml up -d"
