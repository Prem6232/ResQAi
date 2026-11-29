import json
import logging
import os
import time
from typing import Any, Dict, List, Optional, Tuple
import httpx
from jose import jwt
from app.core.config import settings

logger = logging.getLogger("sentinelgrid.notifications.push")

_GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
_FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
_EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send"

_cached_token: Optional[str] = None
_cached_token_expiry: float = 0.0
_cached_service_account: Optional[Dict[str, Any]] = None


def _reset_push_cache_for_tests() -> None:
    global _cached_token, _cached_token_expiry, _cached_service_account
    _cached_token = None
    _cached_token_expiry = 0.0
    _cached_service_account = None


def _load_service_account() -> Optional[Dict[str, Any]]:
    """Load Firebase service account credentials from raw JSON string or file path."""
    global _cached_service_account
    if _cached_service_account is not None:
        return _cached_service_account

    raw = (settings.FCM_SERVICE_ACCOUNT_JSON or "").strip()
    if not raw:
        return None
    try:
        if raw.startswith("{"):
            parsed = json.loads(raw)
        elif os.path.isfile(raw):
            with open(raw, "r", encoding="utf-8") as fh:
                parsed = json.load(fh)
        else:
            logger.warning("FCM_SERVICE_ACCOUNT_JSON is neither valid JSON nor an existing file path.")
            return None
        if not parsed.get("project_id") or not parsed.get("client_email") or not parsed.get("private_key"):
            logger.warning("FCM_SERVICE_ACCOUNT_JSON is missing required Firebase keys.")
            return None
        _cached_service_account = parsed
        return parsed
    except Exception as exc:
        logger.warning("Failed to parse FCM_SERVICE_ACCOUNT_JSON: %s", exc)
        return None


async def _get_fcm_access_token(service_account: Dict[str, Any]) -> Optional[str]:
    """Mint and cache a short-lived Google OAuth2 bearer token using RS256 service-account JWT."""
    global _cached_token, _cached_token_expiry
    now = time.time()
    if _cached_token and now < (_cached_token_expiry - 60):
        return _cached_token

    assertion = jwt.encode(
        {
            "iss": service_account["client_email"],
            "sub": service_account["client_email"],
            "aud": _GOOGLE_TOKEN_URL,
            "iat": int(now),
            "exp": int(now + 3500),
            "scope": _FCM_SCOPE,
        },
        service_account["private_key"],
        algorithm="RS256",
    )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(
                _GOOGLE_TOKEN_URL,
                data={
                    "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                    "assertion": assertion,
                },
            )
            if resp.status_code != 200:
                logger.warning("FCM OAuth2 token exchange failed (%s): %s", resp.status_code, resp.text[:240])
                return None
            payload = resp.json()
            _cached_token = payload.get("access_token")
            expires_in = int(payload.get("expires_in", 3600))
            _cached_token_expiry = now + expires_in
            return _cached_token
    except Exception as exc:
        logger.warning("FCM OAuth2 request failed: %s", exc)
        return None


def android_channel_for_notification(priority: str, category: str) -> str:
    if category == "dispatch" or priority == "critical":
        return "resqai_critical" if priority == "critical" else "resqai_dispatch"
    return "resqai_updates"


async def send_push_notifications(
    messages: List[Dict[str, Any]],
) -> List[str]:
    """
    Deliver background/locked-screen push notifications via direct FCM HTTP v1
    and/or Expo Push API ($0). Returns list of stale/unregistered tokens to deactivate.
    Each item in `messages`: {token, provider, title, body, priority, category, data}
    """
    if not messages:
        return []

    invalid_tokens: List[str] = []
    expo_msgs: List[Dict[str, Any]] = []
    fcm_msgs: List[Dict[str, Any]] = []

    for msg in messages:
        tok = (msg.get("token") or "").strip()
        if not tok:
            continue
        if tok.startswith("ExponentPushToken[") or tok.startswith("ExpoPushToken[") or msg.get("provider") == "expo":
            expo_msgs.append(msg)
        else:
            fcm_msgs.append(msg)

    if expo_msgs:
        invalid_tokens.extend(await _send_via_expo_push(expo_msgs))
    if fcm_msgs:
        invalid_tokens.extend(await _send_via_fcm_v1(fcm_msgs))
    return invalid_tokens


async def _send_via_expo_push(messages: List[Dict[str, Any]]) -> List[str]:
    headers: Dict[str, str] = {"Content-Type": "application/json", "Accept": "application/json"}
    if settings.EXPO_PUSH_ACCESS_TOKEN:
        headers["Authorization"] = f"Bearer {settings.EXPO_PUSH_ACCESS_TOKEN}"

    batch = []
    for msg in messages:
        prio = str(msg.get("priority") or "normal").lower()
        cat = str(msg.get("category") or "incident")
        channel_id = android_channel_for_notification(prio, cat)
        batch.append(
            {
                "to": msg["token"],
                "title": msg["title"],
                "body": msg["body"],
                "sound": "default" if prio in {"critical", "high"} else None,
                "priority": "high" if prio in {"critical", "high"} else "normal",
                "channelId": channel_id,
                "data": {k: str(v) for k, v in (msg.get("data") or {}).items() if v is not None},
            }
        )

    invalid_tokens: List[str] = []
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(_EXPO_PUSH_URL, headers=headers, json=batch)
            if resp.status_code != 200:
                logger.warning("Expo Push returned %s: %s", resp.status_code, resp.text[:240])
                return []
            tickets = (resp.json() or {}).get("data") or []
            for idx, ticket in enumerate(tickets):
                if (
                    isinstance(ticket, dict)
                    and ticket.get("status") == "error"
                    and (ticket.get("details") or {}).get("error") == "DeviceNotRegistered"
                    and idx < len(messages)
                ):
                    invalid_tokens.append(messages[idx]["token"])
    except Exception as exc:
        logger.warning("Expo Push dispatch failed: %s", exc)
    return invalid_tokens


async def _send_via_fcm_v1(messages: List[Dict[str, Any]]) -> List[str]:
    service_account = _load_service_account()
    if not service_account:
        return []

    access_token = await _get_fcm_access_token(service_account)
    if not access_token:
        return []

    project_id = service_account["project_id"]
    endpoint = f"https://fcm.googleapis.com/v1/projects/{project_id}/messages:send"
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json"}
    invalid_tokens: List[str] = []

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            for msg in messages:
                prio = str(msg.get("priority") or "normal").lower()
                cat = str(msg.get("category") or "incident")
                channel_id = android_channel_for_notification(prio, cat)
                data_strings = {
                    k: str(v)
                    for k, v in (msg.get("data") or {}).items()
                    if v is not None
                }
                body = {
                    "message": {
                        "token": msg["token"],
                        "notification": {
                            "title": msg["title"],
                            "body": msg["body"],
                        },
                        "data": data_strings,
                        "android": {
                            "priority": "HIGH" if prio in {"critical", "high"} else "NORMAL",
                            "ttl": "120s" if cat == "dispatch" else "3600s",
                            "notification": {
                                "channel_id": channel_id,
                                "sound": "default" if prio in {"critical", "high"} else None,
                                "notification_priority": (
                                    "PRIORITY_MAX" if prio == "critical" else "PRIORITY_HIGH"
                                ),
                                "default_vibrate_timings": prio in {"critical", "high"},
                            },
                        },
                        "apns": {
                            "headers": {"apns-priority": "10" if prio in {"critical", "high"} else "5"},
                            "payload": {
                                "aps": {
                                    "sound": "default" if prio in {"critical", "high"} else None,
                                }
                            },
                        },
                    }
                }
                resp = await client.post(endpoint, headers=headers, json=body)
                if resp.status_code in {400, 404}:
                    txt = resp.text
                    if "UNREGISTERED" in txt or "Requested entity was not found" in txt or "registration-token-not-registered" in txt:
                        invalid_tokens.append(msg["token"])
                    else:
                        logger.warning("FCM send rejected (%s): %s", resp.status_code, txt[:200])
                elif resp.status_code >= 300:
                    logger.warning("FCM send error (%s): %s", resp.status_code, resp.text[:200])
    except Exception as exc:
        logger.warning("FCM HTTP v1 request error: %s", exc)
    return invalid_tokens
