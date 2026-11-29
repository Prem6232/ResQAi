import io
import json
import zipfile
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import HTTPException

from app.modules.mobile_updates import router as ota_router


def _drive(coro):
    try:
        while True:
            coro.send(None)
    except StopIteration as exc:
        return exc.value


def _sample_manifest(update_id: str = "11111111-1111-4111-8111-111111111111", runtime_version: str = "1.0.1"):
    return {
        "id": update_id,
        "createdAt": "2026-11-29T19:00:00.000Z",
        "platform": "android",
        "runtimeVersion": runtime_version,
        "bundleUrl": "https://github.com/Prem6232/ResQAi/releases/download/ota-latest/ota-bundle-android.zip",
        "launchAsset": {
            "hash": "abc123",
            "key": "bundlekey",
            "contentType": "application/javascript",
            "fileExtension": ".bundle",
            "relativePath": "_expo/static/js/android/index-abc.hbc",
        },
        "assets": [
            {
                "hash": "def456",
                "key": "logo.png",
                "contentType": "image/png",
                "fileExtension": ".png",
                "relativePath": "assets/logo",
            }
        ],
        "extra": {
            "versionName": "1.0.1",
            "releaseNotes": "OTA delta test release",
        },
    }


def _fake_request(headers=None):
    hdrs = {k.lower(): v for k, v in (headers or {}).items()}
    return SimpleNamespace(
        headers=hdrs,
        url=SimpleNamespace(scheme="https", netloc="resqai-6s8c.onrender.com"),
        base_url="https://resqai-6s8c.onrender.com/",
    )


def test_mobile_version_detects_matching_and_incompatible_runtime():
    ota_router._reset_ota_cache_for_tests()
    manifest = _sample_manifest(runtime_version="1.0.2")

    with (
        patch.object(ota_router, "_fetch_latest_apk_version", return_value=None),
        patch.object(ota_router, "_fetch_latest_manifest", return_value=manifest),
    ):
        same = _drive(ota_router.get_mobile_version(platform="android", runtimeVersion="1.0.2"))
        older = _drive(ota_router.get_mobile_version(platform="android", runtimeVersion="1.0.1"))

    assert same["requiresApkUpgrade"] is False
    assert same["otaUpdateId"] == manifest["id"]
    assert older["requiresApkUpgrade"] is True
    assert "releases/download/latest/ResQAi-mobile.apk" in older["apkDownloadUrl"]

    # While APK build is still in flight, apk-version.json stays at 1.0.1 so older phones don't redirect early
    with (
        patch.object(ota_router, "_fetch_latest_apk_version", return_value={"runtimeVersion": "1.0.1", "versionName": "1.0.1"}),
        patch.object(ota_router, "_fetch_latest_manifest", return_value=manifest),
    ):
        pending_apk = _drive(ota_router.get_mobile_version(platform="android", runtimeVersion="1.0.1"))
    assert pending_apk["requiresApkUpgrade"] is False


def test_expo_updates_protocol_returns_manifest_or_no_update_directive():
    manifest = _sample_manifest()

    with patch.object(ota_router, "_fetch_latest_manifest", return_value=manifest):
        # 1. Client on embedded/older update gets multipart manifest with rewritten HTTPS asset URLs
        resp_new = _drive(
            ota_router.get_expo_update_manifest(
                _fake_request(
                    {
                        "expo-platform": "android",
                        "expo-runtime-version": "1.0.1",
                        "x-forwarded-proto": "https",
                        "x-forwarded-host": "resqai-6s8c.onrender.com",
                    }
                )
            )
        )
        assert resp_new.headers["expo-protocol-version"] == "1"
        assert "multipart/mixed; boundary=" in resp_new.headers["content-type"]
        body_text = resp_new.body.decode("utf-8")
        assert 'name="manifest"' in body_text
        assert (
            f"https://resqai-6s8c.onrender.com/api/v1/mobile/updates/assets/{manifest['id']}/_expo/static/js/android/index-abc.hbc"
            in body_text
        )

        # 2. Client already running latest update ID gets noUpdateAvailable directive
        resp_same = _drive(
            ota_router.get_expo_update_manifest(
                _fake_request(
                    {
                        "expo-platform": "android",
                        "expo-runtime-version": "1.0.1",
                        "expo-current-update-id": manifest["id"],
                    }
                )
            )
        )
        same_body = resp_same.body.decode("utf-8")
        assert 'name="directive"' in same_body
        assert json.loads('{"type":"noUpdateAvailable"}')["type"] in same_body

        # 3. Client on mismatched runtimeVersion gets noUpdateAvailable (requires APK upgrade instead)
        resp_mismatch = _drive(
            ota_router.get_expo_update_manifest(
                _fake_request({"expo-platform": "android", "expo-runtime-version": "0.9.0"})
            )
        )
        assert "noUpdateAvailable" in resp_mismatch.body.decode("utf-8")


def test_ota_asset_extraction_and_path_traversal_guard(tmp_path, monkeypatch):
    monkeypatch.setattr(ota_router, "_OTA_CACHE_DIR", tmp_path)
    update_id = "22222222-2222-4222-8222-222222222222"

    # Prepare local extracted bundle directory & zip test
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("_expo/static/js/android/index-test.hbc", b"hermes-bytecode-bytes")
    zip_bytes = buf.getvalue()

    class _FakeResp:
        status_code = 200
        content = zip_bytes

    class _FakeHttpClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

        async def get(self, _url):
            return _FakeResp()

    with (
        patch("app.modules.mobile_updates.router.httpx.AsyncClient", _FakeHttpClient),
        patch.object(ota_router, "_fetch_latest_manifest", return_value=_sample_manifest(update_id=update_id)),
    ):
        resp = _drive(ota_router.get_ota_asset(update_id, "_expo/static/js/android/index-test.hbc"))
        assert resp.media_type == "application/javascript"
        assert (tmp_path / update_id / "_expo/static/js/android/index-test.hbc").read_bytes() == b"hermes-bytecode-bytes"

        with pytest.raises(HTTPException) as exc_info:
            _drive(ota_router.get_ota_asset(update_id, "../../etc/passwd"))
        assert exc_info.value.status_code == 404
