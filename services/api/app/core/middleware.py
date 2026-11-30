import contextvars
import time
import uuid
from fastapi import FastAPI, Request, Response
from starlette.middleware.base import BaseHTTPMiddleware
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings

_request_public_base_url: contextvars.ContextVar[str] = contextvars.ContextVar(
    "request_public_base_url",
    default="",
)


def get_request_public_base_url() -> str:
    """Return the active HTTP request's public scheme://host base URL if inside a request."""
    return _request_public_base_url.get("")


def _extract_public_base_url(request: Request) -> str:
    proto = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip()
    host = (request.headers.get("x-forwarded-host") or request.headers.get("host") or request.url.netloc or "").split(",")[0].strip()
    if host:
        return f"{proto}://{host}".rstrip("/")
    return str(request.base_url).rstrip("/")


class RequestIdAndTimingMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next) -> Response:
        start_time = time.perf_counter()
        request_id = request.headers.get("X-Request-Id") or str(uuid.uuid4())
        request.state.request_id = request_id

        token = _request_public_base_url.set(_extract_public_base_url(request))
        try:
            response = await call_next(request)
        finally:
            _request_public_base_url.reset(token)

        process_time_ms = (time.perf_counter() - start_time) * 1000.0
        response.headers["X-Request-Id"] = request_id
        response.headers["X-Process-Time"] = f"{process_time_ms:.2f}ms"
        return response

def setup_middleware(app: FastAPI) -> None:
    # 1. Custom Request ID & timing
    app.add_middleware(RequestIdAndTimingMiddleware)

    # 2. CORS — never match wildcard Vercel previews in production unless explicitly configured
    origin_regex = (settings.CORS_ORIGIN_REGEX or "").strip() or None
    if origin_regex is None and (settings.ENVIRONMENT or "").lower() != "production":
        origin_regex = r"^http://(localhost|127\.0\.0\.1)(:\d+)?$"

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_origin_regex=origin_regex,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Accept", "X-Request-Id", "X-Idempotency-Key"],
        expose_headers=["X-Request-Id", "X-Process-Time"],
    )
