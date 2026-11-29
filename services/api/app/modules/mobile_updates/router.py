import json
import logging
import mimetypes
import re
import time
import uuid
import zipfile
from pathlib import Path
from typing import Any, Dict, Optional

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse

from app.core.config import settings

logger = logging.getLogger("sentinelgrid.mobile_updates")
router = APIRouter()

_OTA_CACHE_DIR = Path("/tmp/resqai_ota")
_MANIFEST_TTL_SECONDS = 60.0
_MANIFEST_CACHE: Dict[str, Any] = {"fetched_at": 0.0, "data": None}
_APK_VERSION_CACHE: Dict[str, Any] = {"fetched_at": 0.0, "data": None}
_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9._-]{4,80}$")


def _reset_ota_cache_for_tests() -> None:
    _MANIFEST_CACHE["fetched_at"] = 0.0
    _MANIFEST_CACHE["data"] = None
    _APK_VERSION_CACHE["fetched_at"] = 0.0
    _APK_VERSION_CACHE["data"] = None


def _public_base_url(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "https").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc).split(",")[0].strip()
    if host:
        return f"{proto}://{host}".rstrip("/")
    return str(request.base_url).rstrip("/")


def _multipart_response(part_name: str, payload: Dict[str, Any]) -> Response:
    boundary = f"resqai-ota-{uuid.uuid4().hex}"
    body_json = json.dumps(payload, separators=(",", ":"))
    raw = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{part_name}"\r\n'
        "Content-Type: application/json; charset=utf-8\r\n"
        "\r\n"
        f"{body_json}\r\n"
        f"--{boundary}--\r\n"
    ).encode("utf-8")
    return Response(
        content=raw,
        media_type=f"multipart/mixed; boundary={boundary}",
        headers={
            "expo-protocol-version": "1",
            "expo-sfv-version": "0",
            "cache-control": "private, max-age=0",
        },
    )


async def _fetch_cached_json(
    cache: Dict[str, Any],
    url: str,
    required_keys: tuple[str, ...],
) -> Optional[Dict[str, Any]]:
    now = time.monotonic()
    cached = cache.get("data")
    if cached is not None and (now - float(cache.get("fetched_at", 0.0))) < _MANIFEST_TTL_SECONDS:
        return cached

    clean_url = (url or "").strip()
    if not clean_url:
        return None
    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
            resp = await client.get(clean_url)
            if resp.status_code == 200:
                data = resp.json()
                if isinstance(data, dict) and all(data.get(k) for k in required_keys):
                    cache["data"] = data
                    cache["fetched_at"] = now
                    return data
    except Exception as exc:
        logger.debug("Remote JSON fetch skipped for %s: %s", clean_url, exc)
    return cached


async def _fetch_latest_manifest() -> Optional[Dict[str, Any]]:
    return await _fetch_cached_json(
        _MANIFEST_CACHE,
        settings.MOBILE_OTA_MANIFEST_URL,
        ("id", "launchAsset"),
    )


async def _fetch_latest_apk_version() -> Optional[Dict[str, Any]]:
    return await _fetch_cached_json(
        _APK_VERSION_CACHE,
        settings.MOBILE_APK_VERSION_URL,
        ("runtimeVersion",),
    )


async def _ensure_bundle_extracted(update_id: str, bundle_url: str) -> Path:
    if not _SAFE_ID_RE.match(update_id):
        raise HTTPException(status_code=400, detail="Invalid update identifier")

    target_dir = _OTA_CACHE_DIR / update_id
    marker = target_dir / ".ready"
    if marker.is_file():
        return target_dir

    target_dir.mkdir(parents=True, exist_ok=True)
    zip_path = _OTA_CACHE_DIR / f"{update_id}.zip"
    try:
        async with httpx.AsyncClient(timeout=30.0, follow_redirects=True) as client:
            resp = await client.get(bundle_url)
            if resp.status_code != 200:
                raise HTTPException(status_code=502, detail="Could not download OTA bundle archive")
            zip_path.write_bytes(resp.content)

        resolved_root = target_dir.resolve()
        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                dest = (target_dir / member.filename).resolve()
                if not dest.is_relative_to(resolved_root):
                    raise HTTPException(status_code=400, detail="Unsafe OTA archive path")
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member, "r") as src, open(dest, "wb") as dst:
                    dst.write(src.read())
        marker.write_text("ok", encoding="utf-8")
    finally:
        zip_path.unlink(missing_ok=True)

    return target_dir


@router.get("/version", summary="Check latest Android/OTA version metadata")
async def get_mobile_version(
    platform: str = Query(default="android"),
    runtimeVersion: str = Query(default="1.0.1"),
) -> Dict[str, Any]:
    apk_meta = await _fetch_latest_apk_version()
    manifest = await _fetch_latest_manifest()
    latest_runtime = str(
        (apk_meta or {}).get("runtimeVersion")
        or (manifest or {}).get("runtimeVersion")
        or runtimeVersion
    )
    extra = (manifest or {}).get("extra") or {}
    notes = (
        (apk_meta or {}).get("releaseNotes")
        or extra.get("releaseNotes")
        or "Incremental OTA update system active. Only modified JS/assets download automatically."
    )
    return {
        "platform": platform,
        "runtimeVersion": latest_runtime,
        "versionName": str((apk_meta or {}).get("versionName") or extra.get("versionName") or latest_runtime),
        "otaUpdateId": (manifest or {}).get("id"),
        "createdAt": (apk_meta or {}).get("publishedAt") or (manifest or {}).get("createdAt"),
        "releaseNotes": str(notes),
        "apkDownloadUrl": settings.MOBILE_APK_DOWNLOAD_URL,
        "requiresApkUpgrade": bool((apk_meta or manifest) and latest_runtime != runtimeVersion),
    }


@router.get("/updates", summary="Expo Updates Protocol v1 manifest endpoint")
async def get_expo_update_manifest(request: Request) -> Response:
    platform = (request.headers.get("expo-platform") or "android").lower().strip()
    runtime_version = (request.headers.get("expo-runtime-version") or "").strip()
    current_update_id = (request.headers.get("expo-current-update-id") or "").strip()

    manifest = await _fetch_latest_manifest()
    if not manifest:
        return _multipart_response("directive", {"type": "noUpdateAvailable"})

    manifest_platform = str(manifest.get("platform") or "android").lower().strip()
    manifest_runtime = str(manifest.get("runtimeVersion") or "").strip()
    update_id = str(manifest.get("id") or "").strip()

    if (
        platform != manifest_platform
        or (runtime_version and manifest_runtime and runtime_version != manifest_runtime)
        or (current_update_id and current_update_id == update_id)
    ):
        return _multipart_response("directive", {"type": "noUpdateAvailable"})

    base = f"{_public_base_url(request)}{settings.API_V1_PREFIX}/mobile/updates/assets/{update_id}"

    raw_launch = dict(manifest["launchAsset"])
    launch_rel = str(raw_launch.pop("relativePath", "")).lstrip("/")
    raw_launch["url"] = f"{base}/{launch_rel}" if launch_rel else raw_launch.get("url", "")

    rewritten_assets = []
    for item in manifest.get("assets") or []:
        asset = dict(item)
        rel = str(asset.pop("relativePath", "")).lstrip("/")
        if rel:
            asset["url"] = f"{base}/{rel}"
        rewritten_assets.append(asset)

    expo_manifest = {
        "id": update_id,
        "createdAt": manifest["createdAt"],
        "runtimeVersion": manifest_runtime,
        "launchAsset": raw_launch,
        "assets": rewritten_assets,
        "metadata": manifest.get("metadata") or {},
        "extra": manifest.get("extra") or {},
    }
    return _multipart_response("manifest", expo_manifest)


@router.get("/updates/assets/{update_id}/{asset_path:path}", summary="Serve individual cached OTA bundle/asset file")
async def get_ota_asset(update_id: str, asset_path: str):
    manifest = await _fetch_latest_manifest()
    bundle_url = str((manifest or {}).get("bundleUrl") or settings.MOBILE_OTA_BUNDLE_URL or "").strip()
    if not bundle_url:
        raise HTTPException(status_code=404, detail="OTA bundle archive unavailable")

    extracted_dir = await _ensure_bundle_extracted(update_id, bundle_url)
    resolved_root = extracted_dir.resolve()
    target = (extracted_dir / asset_path).resolve()
    if not target.is_relative_to(resolved_root) or not target.is_file():
        raise HTTPException(status_code=404, detail="OTA asset not found")

    guessed, _ = mimetypes.guess_type(str(target))
    if target.suffix == ".hbc" or target.suffix == ".bundle":
        guessed = "application/javascript"
    return FileResponse(
        path=target,
        media_type=guessed or "application/octet-stream",
        headers={"cache-control": "public, max-age=31536000, immutable"},
    )
