from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import field_validator
from typing import List, Any, Optional, Union, Dict, Tuple
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse
import json
import uuid


def _unique_prepared_stmt_name() -> str:
    return f"__asyncpg_{uuid.uuid4().hex}__"


def is_cloud_pooler_url(raw_url: str) -> bool:
    parsed = urlparse(raw_url)
    hostname = (parsed.hostname or "").lower()
    return parsed.port == 6543 or "pooler" in hostname or any(
        suffix in hostname for suffix in (".supabase.co", ".supabase.com", ".neon.tech")
    )


def normalize_asyncpg_url_and_connect_args(raw_url: str) -> Tuple[str, Dict[str, Any]]:
    """
    Prepare DATABASE_URL for SQLAlchemy asyncpg on both local Docker and cloud
    providers (Neon / Supabase / Render) by translating psycopg-style URL params
    (sslmode, channel_binding) into asyncpg connect_args.

    For Supabase Supavisor hosts (`*.pooler.supabase.*:5432`, which enforce a strict
    15-client session cap), automatically promote to Supavisor Transaction Mode (:6543)
    with prepared statement caching disabled so zero-downtime deploys never deadlock on
    EMAXCONNSESSION.
    """
    parsed = urlparse(raw_url)
    query_items = dict(parse_qsl(parsed.query, keep_blank_values=True))
    sslmode = (query_items.pop("sslmode", "") or "").lower()
    ssl_param = (query_items.pop("ssl", "") or "").lower()
    query_items.pop("channel_binding", None)

    hostname = (parsed.hostname or "").lower()
    netloc = parsed.netloc
    effective_port = parsed.port
    if "pooler.supabase." in hostname and effective_port in (None, 5432):
        auth_part, sep, _ = netloc.rpartition("@")
        bracketed_host = f"[{parsed.hostname}]" if ":" in (parsed.hostname or "") else (parsed.hostname or "")
        new_host_port = f"{bracketed_host}:6543"
        netloc = f"{auth_part}{sep}{new_host_port}" if sep else new_host_port
        effective_port = 6543

    clean_query = urlencode(query_items)
    clean_url = urlunparse(parsed._replace(netloc=netloc, query=clean_query))

    connect_args: Dict[str, Any] = {}
    is_cloud_pg = any(
        suffix in hostname for suffix in (".neon.tech", ".supabase.co", ".supabase.com", ".render.com")
    )
    if sslmode in {"require", "verify-ca", "verify-full"} or ssl_param in {"require", "true"} or (
        is_cloud_pg and sslmode != "disable"
    ):
        connect_args["ssl"] = "require"

    # Transaction poolers (e.g. Supabase :6543 or Neon -pooler) fail on prepared statements unless disabled
    if effective_port == 6543 or "pooler" in hostname:
        connect_args["statement_cache_size"] = 0
        connect_args["prepared_statement_cache_size"] = 0
        connect_args["prepared_statement_name_func"] = _unique_prepared_stmt_name

    return clean_url, connect_args


class Settings(BaseSettings):
    PROJECT_NAME: str = "SENTINELGRID"
    VERSION: str = "1.0.0"
    API_V1_PREFIX: str = "/api/v1"
    ENVIRONMENT: str = "development"
    
    # PostgreSQL + PostGIS (asyncpg)
    DATABASE_URL: str = "postgresql+asyncpg://sentinel_user:sentinel_password_dev_123@localhost:5432/sentinelgrid_db"
    DB_POOL_SIZE: Optional[int] = None
    DB_MAX_OVERFLOW: Optional[int] = None
    
    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"
    
    # MinIO / S3 / R2 / Supabase Storage
    S3_ENDPOINT_URL: str = "http://localhost:9000"
    S3_PUBLIC_ENDPOINT_URL: str = ""
    S3_REGION: str = "us-east-1"
    S3_ACCESS_KEY: str = "minioadmin"
    S3_SECRET_KEY: str = "minioadminpassword123"
    S3_BUCKET_NAME: str = "sentinelgrid-evidence"
    S3_ADDRESSING_STYLE: str = "path"

    # Geospatial / Routing
    OSRM_BASE_URL: str = "https://router.project-osrm.org"
    # Prefer main roads for responders (needs the ResQAi OSRM profile in infra/osrm).
    OSRM_AVOID_NARROW_ROADS: bool = True
    # Use the main-road route unless it is longer than shortest * ratio (+0.3 km).
    OSRM_MAX_DETOUR_RATIO: float = 1.5
    NORMALIZE_LEGACY_SEED_COORDS: Union[bool, None] = None

    # Security / JWT
    JWT_SECRET: str = "dev_jwt_secret_sentinelgrid_supersecure_32chars_min"
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60  # 1 hour access token TTL
    REFRESH_TOKEN_EXPIRE_DAYS: int = 7
    OPERATOR_INVITE_CODE: str = ""

    # Mobile OTA Updates (Expo Updates Protocol v1 backed by GitHub Releases)
    MOBILE_OTA_MANIFEST_URL: str = "https://github.com/Prem6232/ResQAi/releases/download/ota-latest/ota-manifest.json"
    MOBILE_OTA_BUNDLE_URL: str = "https://github.com/Prem6232/ResQAi/releases/download/ota-latest/ota-bundle-android.zip"
    MOBILE_APK_DOWNLOAD_URL: str = "https://github.com/Prem6232/ResQAi/releases/download/latest/ResQAi-mobile.apk"
    MOBILE_APK_VERSION_URL: str = "https://github.com/Prem6232/ResQAi/releases/download/latest/apk-version.json"

    # Push Notifications ($0 Firebase Cloud Messaging HTTP v1 + optional Expo Push token)
    FCM_SERVICE_ACCOUNT_JSON: str = ""
    EXPO_PUSH_ACCESS_TOKEN: str = ""

    # CORS (explicit allowlist in production; localhost regex added in development middleware)
    CORS_ORIGINS: Union[List[str], str] = [
        "https://res-q-ai-coral.vercel.app",
        "http://localhost:5173",
        "http://localhost:3000",
        "http://127.0.0.1:5173",
    ]
    CORS_ORIGIN_REGEX: str = ""

    # Celery & Worker
    CELERY_BROKER_URL: str = "redis://localhost:6379/0"
    CELERY_RESULT_BACKEND: str = "redis://localhost:6379/0"

    # AI Pipeline & Adapters
    AI_ADAPTER_MODE: str = "live" # "live" or "mock"
    AI_PRELOAD_ON_STARTUP: bool = False
    AI_INLINE_OUTBOX_POLL_SECONDS: float = 0.0
    AI_MODELS_ROOT: str = ""
    HF_MODEL_REPO_ID: str = ""
    HF_MODEL_REVISION: str = "main"
    HF_TOKEN: str = ""
    TEXT_CLASSIFIER_MODEL_DIR: str = ""
    TEXT_CLASSIFIER_ONNX_FILE: str = "model_fp32.onnx"
    VOICE_TRANSCRIBER_MODEL_DIR: str = ""
    VOICE_TRANSCRIBER_DEVICE: str = "cpu"
    VOICE_TRANSCRIBER_COMPUTE_TYPE: str = "int8"
    DUPLICATE_MATCHER_MODEL_DIR: str = ""
    DUPLICATE_MATCHER_ONNX_FILE: str = "model_int8.onnx"
    VISION_DETECTOR_MODEL_DIR: str = ""
    VISION_DETECTOR_ONNX_FILE: str = "model_fp32.onnx"
    GEMINI_API_KEY: str = ""
    ML_INFERENCE_BASE_URL: str = ""
    ML_INFERENCE_API_KEY: str = ""
    ML_REMOTE_TIMEOUT_SECONDS: float = 25.0
    TEXT_INFERENCE_URL: str = ""
    VOICE_INFERENCE_URL: str = ""
    DUPLICATE_INFERENCE_URL: str = ""
    VISION_INFERENCE_URL: str = ""

    @field_validator("DATABASE_URL", mode="before")
    @classmethod
    def assemble_db_connection(cls, v: Any) -> Any:
        if isinstance(v, str):
            if v.startswith("postgres://"):
                return v.replace("postgres://", "postgresql+asyncpg://", 1)
            elif v.startswith("postgresql://") and not v.startswith("postgresql+asyncpg://"):
                return v.replace("postgresql://", "postgresql+asyncpg://", 1)
        return v

    @field_validator("CORS_ORIGINS", mode="after")
    @classmethod
    def assemble_cors_origins(cls, v: Any) -> List[str]:
        if isinstance(v, list):
            return v
        if isinstance(v, str):
            v = v.strip()
            if v.startswith("[") and v.endswith("]"):
                try:
                    parsed = json.loads(v)
                    if isinstance(parsed, list):
                        return parsed
                except Exception:
                    pass
            return [x.strip() for x in v.split(",") if x.strip()]
        return ["*"]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=True,
        extra="ignore"
    )

settings = Settings()


def resolve_db_pool_settings(cfg: Settings = settings) -> Tuple[int, int]:
    """Keep connection pools small for cloud/Supabase session poolers (15-client cap)."""
    is_limited = (cfg.ENVIRONMENT or "").lower() == "production" or is_cloud_pooler_url(cfg.DATABASE_URL)
    pool_size = cfg.DB_POOL_SIZE if cfg.DB_POOL_SIZE is not None else (3 if is_limited else 10)
    max_overflow = cfg.DB_MAX_OVERFLOW if cfg.DB_MAX_OVERFLOW is not None else (2 if is_limited else 5)
    return max(1, int(pool_size)), max(0, int(max_overflow))
