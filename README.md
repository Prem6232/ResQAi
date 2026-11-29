# 🛡️ ResQAi / SENTINELGRID

<div align="center">

**Next-Generation Indian Urban & Campus Emergency Response, Multimodal AI Triage, and Human-in-the-Loop Dispatch Platform**

*Supports English, Romanized Hinglish, and Devanagari Hindi emergency workflows across Web PWA, Native Android, FastAPI + PostGIS, and 4 Open-Weight ONNX / CTranslate2 Models*

**Co-developed & maintained by [@Prem6232](https://github.com/Prem6232) & [@yuvrajkhonde](https://github.com/yuvrajkhonde)**

[![Live Web Portal](https://img.shields.io/badge/Web_Portal-res--q--ai--coral.vercel.app-0284c7?style=for-the-badge&logo=vercel&logoColor=white)](https://res-q-ai-coral.vercel.app)
[![Render API](https://img.shields.io/badge/API-resqai--6s8c.onrender.com-46E3B7?style=for-the-badge&logo=render&logoColor=black)](https://resqai-6s8c.onrender.com/health)
[![Android APK](https://img.shields.io/badge/Android_APK-v1.0.1_Latest-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://github.com/Prem6232/ResQAi/releases/latest/download/ResQAi-mobile.apk)
[![HF Model Hub](https://img.shields.io/badge/HF_Models-Yuv0801%2Fresqai-FFD21E?style=for-the-badge&logo=huggingface&logoColor=black)](https://huggingface.co/Yuv0801/resqai-indian-emergency-models)

[![FastAPI](https://img.shields.io/badge/FastAPI-0.115.8-009688?style=for-the-badge&logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-PostGIS_3.3%2F3.4-336791?style=for-the-badge&logo=postgresql&logoColor=white)](https://postgis.net)
[![React](https://img.shields.io/badge/React_18-Vite_PWA-61DAFB?style=for-the-badge&logo=react&logoColor=black)](https://react.dev)
[![React Native](https://img.shields.io/badge/React_Native_0.86-Expo_57-000020?style=for-the-badge&logo=expo&logoColor=white)](https://expo.dev)
[![CI Checks](https://github.com/Prem6232/ResQAi/actions/workflows/ci.yml/badge.svg)](https://github.com/Prem6232/ResQAi/actions/workflows/ci.yml)
[![Build APK](https://github.com/Prem6232/ResQAi/actions/workflows/build-apk.yml/badge.svg)](https://github.com/Prem6232/ResQAi/actions/workflows/build-apk.yml)

</div>

---

## 📖 Table of Contents

- [Executive Overview](#-executive-overview)
- [Live Deployment & Direct Downloads](#-live-deployment--direct-downloads)
- [System Architecture (Cloud & Local)](#-system-architecture-cloud--local)
- [Monorepo Structure](#-monorepo-structure)
- [Multimodal Indian-Emergency AI Suite](#-multimodal-indian-emergency-ai-suite)
- [Core Architectural Guarantees](#-core-architectural-guarantees)
- [Role-Based Workspaces](#-role-based-workspaces)
- [Automated Verification & CI](#-automated-verification--ci)
- [Local Development Quickstart](#-local-development-quickstart)
- [24/7 Cloud Deployment Architecture](#-247-cloud-deployment-architecture)
- [Demo Credentials](#-demo-credentials-synthetic-fixtures)
- [API & WebSocket Reference](#-api--websocket-reference)
- [Security & Privacy Controls](#-security--privacy-controls)
- [Maintainers](#-maintainers)

---

## 🚨 Executive Overview

**ResQAi (SENTINELGRID)** is an end-to-end emergency reporting, triage, and dispatch coordination platform built for campuses, gated complexes, and urban response zones. It connects citizens, dispatch operators, field responders, and administrators on a unified geospatial backbone backed by PostGIS, S3-compatible media storage, real-time isolated WebSockets, and four domain-trained Indian-emergency ML models.

### Core Principle
> **AI assists with rapid multimodal triage; vetted human operators retain exclusive dispatch authority.** Automated pipelines can score text, transcribe audio, detect fire/smoke hazards, and surface nearby duplicates, but physical unit dispatch always requires explicit operator confirmation (`HTTP 403 Forbidden` for unauthorized actors or unapproved responders).

---

## 🌐 Live Deployment & Direct Downloads

| Component | Endpoint / Resource | Notes |
| :--- | :--- | :--- |
| **Web Portal (PWA)** | [`https://res-q-ai-coral.vercel.app`](https://res-q-ai-coral.vercel.app) | Hosted on Vercel with SPA routing ([`vercel.json`](apps/web/vercel.json)) and interactive **Get APK** modal + QR download |
| **Backend API & WS** | [`https://resqai-6s8c.onrender.com/health`](https://resqai-6s8c.onrender.com/health) | FastAPI + inline outbox relay hosted on Render, wired to Supabase PostGIS & S3 |
| **Android App (APK)** | [`ResQAi-mobile.apk` (Latest Release)](https://github.com/Prem6232/ResQAi/releases/latest/download/ResQAi-mobile.apk) | Standalone JS-bundled APK (`v1.0.1`, auto-built via GitHub Actions on [`apps/mobile/**`](apps/mobile/)) |
| **ML Model Hub** | [`Yuv0801/resqai-indian-emergency-models`](https://huggingface.co/Yuv0801/resqai-indian-emergency-models) | 4 lean ONNX / CTranslate2 models (`1,903.94 MiB`, 21 serving files) |

---

## 🏛️ System Architecture (Cloud & Local)

ResQAi supports both **Docker Compose local execution** (PostGIS + Redis + MinIO + Celery + API) and **$0 cloud microservice execution** (Vercel + Render Free API + Supabase PostGIS/S3 + remote [`ml/server.py`](ml/server.py) on Modal or GPU host):

```text
                        ┌──────────────────────────────────────────────┐
                        │             Client Applications              │
                        └──────────────────────┬───────────────────────┘
                                               │
                 ┌─────────────────────────────┴─────────────────────────────┐
                 ▼                                                           ▼
   🖥️ Web PWA (`apps/web` / Vercel)                          📱 Android App (`apps/mobile` / Expo 57)
   • React 18 + Vite + Tailwind + Leaflet                    • React Native 0.86 + Embedded Hermes JS
   • Citizen SOS, Operator Map, Admin Audit                  • Citizen SOS Radar, Report Wizard, Responder Nav
                 │                                                           │
                 └─────────────────────────────┬─────────────────────────────┘
                                               │ HTTPS + WSS (`/api/v1/*`, `/ws`)
                                               ▼
                        ┌──────────────────────────────────────────────┐
                        │     FastAPI Gateway (`services/api`)         │
                        │  Render Free (`AI_INLINE_OUTBOX_POLL=2.0`)   │
                        │  or Docker API + Celery Worker (`redis`)     │
                        └──────┬───────────────┬───────────────┬───────┘
                               │               │               │
         ┌─────────────────────┘               │               └──────────────────────┐
         ▼                                     ▼                                      ▼
┌──────────────────────┐           ┌───────────────────────┐              ┌───────────────────────────┐
│ Supabase PostgreSQL  │           │  Supabase S3 Storage  │              │  Remote 4-Model ML Server │
│   + PostGIS (IPv4    │           │  (`sentinelgrid-      │              │  (`ml/server.py`)         │
│   Session Pooler)    │           │   evidence` bucket)   │              │  Modal / GPU + ngrok      │
├──────────────────────┤           ├───────────────────────┤              ├───────────────────────────┤
│ • Spatial Clustering │           │ • Presigned PUT/GET   │              │ • POST /classify-text     │
│ • Outbox Event Table │           │ • Evidence Photos     │              │ • POST /transcribe-voice  │
│ • Append-Only Audit  │           │ • Voice Emergency Mem │              │ • POST /detect            │
└──────────────────────┘           └───────────────────────┘              │ • POST /match-duplicates  │
                                                                          └───────────────────────────┘
```

---

## 📦 Monorepo Structure

```text
ResQAi/
├── .github/workflows/
│   ├── ci.yml                     # Web lint/unit/build + FastAPI syntax/pytest CI
│   └── build-apk.yml              # Automated Android APK build & GitHub Release uploader
├── docker-compose.yml             # Local PostGIS 16-3.4, Redis 7, MinIO S3, API & Celery worker
├── render.yaml                    # Render Blueprint for production FastAPI container
│
├── apps/
│   ├── web/                       # React 18 + TypeScript + Vite PWA + Tailwind + Leaflet
│   │   ├── vercel.json            # SPA fallback rewrites (`/(.*) -> /index.html`)
│   │   └── src/
│   │       ├── config/            # Backend URL switching, Leaflet tile config, routes, RBAC
│   │       ├── context/           # Auth, IndexedDB offline draft sync, WebSocket store
│   │       ├── features/          # Domain hooks/UI (`citizen`, `operator`, `responder`, `admin`, `auth`)
│   │       ├── components/        # Command shells, Leaflet maps, AI evidence cards, `GetApkModal`
│   │       ├── pages/             # Role pages (`/citizen/*`, `/operator/*`, `/responder/*`, `/admin/*`)
│   │       └── tests/             # Vitest unit, integration, system, and UAT suites (71 tests)
│   │
│   └── mobile/                    # React Native 0.86 + Expo 57 Native Android Project (`v1.0.1`)
│       ├── android/               # Gradle native Android build (standalone embedded JS bundle)
│       ├── __tests__/             # Jest unit & component tests (11 tests)
│       └── src/
│           ├── config/api.ts      # Production/local host resolver + demo quick credentials
│           ├── services/          # `api.ts` REST/S3 upload, `realtime.ts` WS, `mlBridge.ts`, `location.ts`
│           ├── screens/           # Citizen (`Home`, `Alerts`, `MyReports`, `Contacts`) & Responder views
│           └── components/        # SOS radar button, report wizard, WebView Leaflet tactical map
│
├── services/api/                  # FastAPI + SQLAlchemy 2.0 Async + GeoAlchemy2 + Alembic
│   ├── Dockerfile                 # Slim API image (`hf_bootstrap` + `alembic` + `uvicorn`; prod seeding disabled)
│   ├── .dockerignore              # Prevents local `.env` / `models/` overrides inside cloud builds
│   ├── migrations/                # Alembic revisions (`0001_initial_postgis_schema`, `0002_media_asset_nullable_report`)
│   ├── scripts/seed.py            # Synthetic Bhopal demo users, geofences, responders & incidents (dev-only by default)
│   ├── tests/                     # Pytest unit, integration, ASGI & E2E T1–T25 suites (140 tests)
│   └── app/
│       ├── main.py                # FastAPI ASGI entrypoint, lifespan preload & inline outbox poller
│       ├── core/                  # DB SSL/pooler normalizer, Redis TLS, Argon2/JWT security, outbox
│       ├── models/                # User, Report, Incident, Assignment, MediaAsset, AIAssessment, AuditLog
│       ├── ai/                    # Orchestration pipeline, HF bootstrap, remote HTTP client & 4 adapters
│       ├── routing/               # OSRM route lookup with Haversine geodesic fallback
│       └── modules/               # `auth`, `citizen`, `media`, `operator`, `responder`, `admin`, `analytics`, `geospatial`, `realtime`
│
├── ml/                            # Zero-runtime-cost Open-Weight ML Training, Eval, Hub & Inference Server
│   ├── server.py                  # Standalone authenticated FastAPI inference server for all 4 models
│   ├── scripts/upload_to_hf_hub.py# Stages & uploads the 4 lean serving bundles to Hugging Face Hub
│   ├── text_classifier/           # MuRIL-base-cased multilingual dual-head ONNX classifier
│   ├── voice_transcriber/         # Faster-Whisper Small CTranslate2 INT8 + PyAV 16 kHz decoder
│   ├── vision_detector/           # FCOS-ResNet50-FPN fire/smoke ONNX object detector
│   └── duplicate_matcher/         # Contrastive + CoSENT fine-tuned Multilingual-E5-Small QInt8 ONNX
│
├── deploy/                        # Cloud hosting recipes (`DEPLOY_FREE_24x7.md`, `modal/modal_app.py`, `hf_space/`)
└── docs/                          # OpenAPI contracts, verification reports & engineering guides
```

---

## 🤖 Multimodal Indian-Emergency AI Suite

All four models are open-weight (`$0` API fees), support English, Romanized Hinglish, and Devanagari Hindi emergency traffic, and run locally via ONNX Runtime / CTranslate2 or remotely over authenticated HTTP via [`ml/server.py`](ml/server.py) (`Authorization: Bearer` / `X-ML-API-Key`).

| Pipeline | Base Model & Serving Artifact | Dataset / Evaluation Split | Observed OOD Benchmark Results |
| :--- | :--- | :--- | :--- |
| **1. Text Triage** ([`ml/text_classifier/`](ml/text_classifier/README.md)) | `google/muril-base-cased` (Apache-2.0) → Dual-head **FP32 ONNX** (`948.13 MB`) | `4,613` train / `733` val / `270` OOD Indian benchmark (`QCRI/HumAID`, `CrisisBench`, Hinglish/Hindi/IN-EN) | **87.04%** Category Acc (`0.8746` Macro-F1) · **97.14%** Hinglish · **95.24%** Hindi · **94.23%** Indian EN · **90.48%** false-alarm rejection · `65.09 ms` CPU p50 |
| **2. Voice ASR** ([`ml/voice_transcriber/`](ml/voice_transcriber/README.md)) | `Systran/faster-whisper-small` (MIT) → **CTranslate2 INT8** (`486.22 MB`, PyAV decoding, Silero VAD) | `51` clips (`30` real Hindi Kathbath + `21` Indian emergency memos) | **3.09% WER / 0.75% CER** on emergency memos · **100.0% (`21/21`)** end-to-end Voice → MuRIL category accuracy (`2383.7 ms` CPU / `307.4 ms` GPU p50) |
| **3. Fire/Smoke Vision** ([`ml/vision_detector/`](ml/vision_detector/README.md)) | `fcos_resnet50_fpn` (BSD-3-Clause) → **FP32 ONNX** (`128.57 MB`, `384×384`) | `4,903` train / `884` val / **`1,620`** OOD (`1,435` D-Fire + `185` real Indian Traffic hard negatives) | **0.6545 mAP@0.5** (`0.7639` smoke / `0.5451` active flame) · **0.9364** Image ROC-AUC · **91.36%** triage acc · `162.89 ms` CPU p50 |
| **4. Duplicate Matcher** ([`ml/duplicate_matcher/`](ml/duplicate_matcher/README.md)) | `intfloat/multilingual-e5-small` (MIT) → **QInt8 ONNX** (`406.86 MB`) + `300m` PostGIS gating | `1,997` train / `177` val / `40` cross-lingual unseen Bhopal OOD pairs | **0.9675 OOD ROC-AUC** · **97.50% accuracy** @ `0.45` (vs `0.5425` AUC untuned) · **0.552** margin · `18.51 ms` CPU pair p50 |

- **Live Triage Preview**: Citizens typing a report in Web or Mobile immediately receive calibrated MuRIL category + urgency suggestions via `POST /api/v1/citizen/triage-preview`.
- **Calibrated Oversight**: MuRIL flags `reviewRequired=True` when confidence drops below `0.72` (yielding `92.34%` category accuracy across the `77.41%` confident slice).
- **Zero-Crash Failure Isolation**: If any AI adapter fails or times out, [`pipeline.py`](services/api/app/ai/pipeline.py) marks `processingState="ai_failed"`, preserves `reviewRequired=True`, and routes the report safely to human operators.

---

## 🔒 Core Architectural Guarantees

1. **Transactional Outbox Ingestion**: `POST /api/v1/citizen/sos` and `POST /api/v1/citizen/reports` commit reports and `OutboxEvent` rows atomically (`HTTP 201`), preventing dropped emergencies even when AI workers are offline. Events drain either through Celery + Redis or Render's lightweight inline poller (`AI_INLINE_OUTBOX_POLL_SECONDS=2.0`).
2. **Geo-Spatial Auto-Clustering**: `cluster_report_to_incident` groups incoming reports with known GPS coordinates within `150m`, matching category, urgency compatibility (`personal_safety` & critical SOS stay isolated), and `10 minutes` into a single active incident to prevent control-room alert storms.
3. **Human-in-the-Loop Dispatch & 90s Auto-Rollover**: Only vetted, available responders (`is_approved = true`) appear in ranked dispatch recommendations (`OSRM` road ETA + Haversine fallback). Sent offers enforce a `90s` acceptance countdown expired automatically by both Celery Beat and the inline outbox loop before reopening the incident.
4. **Dual-Channel Isolated WebSockets**: `/ws?token=<jwt>` (and `/api/v1/ws?token=<jwt>`) delivers operator/responder live updates, supports reconnect replay via `?since=<iso8601>`, and isolates private tactical channels from citizen broadcasts (nearby alerts coarsen public coordinates, quantize distances to `0.5km` steps, and omit pins/distances for `personal_safety`). Works with Redis Pub/Sub or in-memory single-container broadcast when `REDIS_URL=""` (with DB-backed refresh rotation fallback).
5. **Immutable Audit Ledger**: Operational actions, logins, overrides, vetting approvals, and manual deletion-review requests append to `audit_logs` with zero edit or delete endpoints (`HTTP 405 Method Not Allowed`).
6. **Cloud Database & Storage Resilience**: [`config.py`](services/api/app/core/config.py) automatically converts `postgres://` / `?sslmode=require` into `asyncpg` TLS settings, disables statement caching on PgBouncer transaction poolers (`:6543` / `-pooler`), and supports MinIO, Supabase S3, Cloudflare R2 (`S3_ADDRESSING_STYLE`), and AWS S3.

---

## 👥 Role-Based Workspaces

| Role | Surfaces | Capabilities |
| :--- | :--- | :--- |
| **Citizen** | Web (`/citizen*`) + Android APK | Sub-second SOS radar button (with unknown-GPS fallback & follow-up fix), guided report wizard (text, voice recording, camera/photo upload, live MuRIL preview), offline draft queue (`idb-keyval`), report receipt timeline & cancel guard, privacy-coarsened nearby alerts, saved emergency contacts directory (up to 3; SMS/push dispatch not active), manual privacy deletion request. |
| **Responder** | Web (`/responder*`) + Android APK | On-duty toggle, 90-second incoming dispatch offer modal with sound alerts, mission state progression (`en_route` → `on_scene` → `resolved`), operational notes, route map guidance, live GPS coordinate telemetry (`POST /api/v1/responder/location`). |
| **Operator** | Web (`/operator*`) | Live Leaflet command map with operating-area perimeter, triage report queue, AI evidence breakdown (transcript, bounding boxes, duplicate scores), side-by-side duplicate merge/split review, ranked responder dispatch recommendations, manual urgency/category override. |
| **Admin** | Web (`/admin*`) | Responder onboarding approval/vetting table, GeoJSON polygon operating-area editor (`PUT /api/v1/admin/operating-area`), drill mode toggle, operational analytics charts, append-only audit log explorer. |

---

## 🧪 Automated Verification & CI

Every layer of ResQAi is backed by automated test suites and GitHub Actions workflows:

| Layer | Command | Latest Observed Result |
| :--- | :--- | :--- |
| **Backend API (`services/api`)** | `pytest -q` | **`140 passed`** in `88.86s` (unit, ASGI integration, live ONNX/Whisper pipeline, WebSockets, & E2E `T1–T25`) |
| **Web PWA (`apps/web`)** | `npm run lint && npx tsc --noEmit && npm test && npm run build` | **`71 passed`** across `16` Vitest files, ESLint (`0` warnings), TypeScript & Vite PWA build clean |
| **Mobile App (`apps/mobile`)** | `npx tsc --noEmit && npx jest --ci` | **`11 passed`** across `2` Jest suites (`mobileApiAndRealtime`, `mobileScreensAndApp`), TypeScript clean |
| **GitHub CI & Release** | [`.github/workflows/ci.yml`](.github/workflows/ci.yml) & [`build-apk.yml`](.github/workflows/build-apk.yml) | Automated Web + FastAPI checks on every push to `main` and automated Android APK builds on `apps/mobile/**` changes |

---

## ⚡ Local Development Quickstart

### 1. Start Local Infrastructure (PostGIS, Redis, MinIO)
```powershell
docker compose up -d
docker compose ps
```
> Or run the entire local backend + Celery worker + infra via Docker Compose (`docker compose up --build -d`). Note that `docker-compose.yml` mounts `./ml/*/artifacts/*` directly into `/models/*`.

### 2. Backend FastAPI Service (`services/api`)
```powershell
cd services/api
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# Configure local .env from .env.example (or set AI_ADAPTER_MODE=mock without model weights)
copy .env.example .env

alembic upgrade head
python scripts/seed.py
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
- **API Health:** `http://localhost:8000/health` (or `/api/v1/health`)
- **Swagger UI / ReDoc:** `http://localhost:8000/api/v1/docs` · `http://localhost:8000/api/v1/redoc`

### 3. Web Frontend (`apps/web`)
```powershell
cd apps/web
npm install
npm run dev
```
Open **`http://localhost:3000`** in your browser (Vite proxies `/api/v1` and `/ws` to `http://127.0.0.1:8000` automatically).

### 4. Standalone ML Inference Server (`ml/server.py`, optional remote host)
```powershell
cd f:\ResQAi
$env:ML_INFERENCE_API_KEY="your-shared-secret"
.\services\api\.venv\Scripts\python.exe ml\server.py
```
Listens on `PORT=8080` and exposes `/health`, `/classify-text`, `/transcribe-voice`, `/detect`, and `/match-duplicates`.

### 5. Mobile App (`apps/mobile`)
```powershell
cd apps/mobile
npm install --legacy-peer-deps
npm run start       # Metro / Expo Go
npm run android     # Build & run on USB device / emulator
npm run build:apk   # Build debug APK with embedded JS bundle via Gradle
```
> By default, [`apps/mobile/src/config/api.ts`](apps/mobile/src/config/api.ts) targets `resqai-6s8c.onrender.com` (`https`/`wss`). Set `EXPO_PUBLIC_USE_LOCAL=true` (or `EXPO_PUBLIC_API_URL`) to point mobile builds at a local backend.

---

## ☁️ 24/7 Cloud Deployment Architecture

To stay within Render Free's 512 MB RAM ceiling while running all 4 real neural models (`~1.9 GB` total artifacts), ResQAi uses **split cloud inference** documented in [`deploy/DEPLOY_FREE_24x7.md`](deploy/DEPLOY_FREE_24x7.md):

1. **Models Storage (`Hugging Face Hub`)**: [`ml/scripts/upload_to_hf_hub.py`](ml/scripts/upload_to_hf_hub.py) uploads only the 21 lean runtime weights & configs (`1,903.94 MiB`) to `Yuv0801/resqai-indian-emergency-models`.
2. **PostgreSQL + PostGIS & Media Storage (`Supabase`)**: Uses Supabase's IPv4 Session Pooler (`?sslmode=require`) + S3-compatible private bucket (`S3_ADDRESSING_STYLE=path`).
3. **API & Inline Outbox Relay (`Render`)**: Defined in [`render.yaml`](render.yaml) (`ENVIRONMENT=production`, `AI_ADAPTER_MODE=live`, `AI_PRELOAD_ON_STARTUP=false`, `AI_INLINE_OUTBOX_POLL_SECONDS=2.0`, `REDIS_URL=""`). Requires explicit `JWT_SECRET` (>=32 chars), `ML_INFERENCE_BASE_URL`, and `ML_INFERENCE_API_KEY` environment variables in Render. Note that Render Free spins down after 15 minutes of inactivity (cold starts apply) and runs single-instance inline outbox + offer rollover + DB-backed refresh tokens. [`services/api/.dockerignore`](services/api/.dockerignore) ensures local `.env` files are never baked into Docker images.
4. **Remote ML Host (`Modal` or `GPU PC + ngrok`)**:
   - **24/7 Serverless Scale-to-Zero:** Deploy [`deploy/modal/modal_app.py`](deploy/modal/modal_app.py) (`modal deploy deploy/modal/modal_app.py`), baking all 4 models from Hugging Face Hub into a 4 GB RAM container.
   - **Workstation GPU / Quick Demo:** Run `python ml/server.py` + `ngrok http 8080` and point Render's `ML_INFERENCE_BASE_URL` to the HTTPS tunnel.
5. **Frontend (`Vercel`)**: Root `apps/web` with [`apps/web/vercel.json`](apps/web/vercel.json) SPA rewrites and explicit `CORS_ORIGINS` configured on the API.

---

## 🔑 Demo Credentials (Synthetic Fixtures)

Pre-seeded by [`services/api/scripts/seed.py`](services/api/scripts/seed.py) with password **`demo1234`**:

| Role | Email | Password | Workspace |
| :--- | :--- | :--- | :--- |
| **Citizen** | `citizen@campus.demo` | `demo1234` | Citizen SOS, reporting wizard, receipts, nearby alerts, trusted contacts |
| **Responder** | `responder@campus.demo` | `demo1234` | Field responder duty toggle, dispatch offers, GPS telemetry, navigation |
| **Operator** | `operator@campus.demo` | `demo1234` | Live command center map, report queue, AI evidence, dispatch & merge |
| **Admin** | `admin@campus.demo` | `demo1234` | Responder vetting, operating-area geofence editor, drill mode, audit logs |

---

## 📡 API & WebSocket Reference

| Domain | Method | Path | Summary |
| :--- | :---: | :--- | :--- |
| **Health** | `GET` | `/health` · `/api/v1/health` | API, AI mode, PostGIS version, and Redis status |
| **Auth** | `POST` | `/api/v1/auth/register` · `/login` · `/refresh` · `/logout` | Registration, JWT pair issuance, rotation, and revocation |
| **Auth** | `GET` | `/api/v1/auth/me` | Active authenticated profile & role |
| **Citizen** | `POST` | `/api/v1/citizen/sos` | Rapid sub-second SOS beacon ingestion |
| **Citizen** | `POST` | `/api/v1/citizen/triage-preview` | Live MuRIL category & urgency preview before submission |
| **Citizen** | `GET` / `POST` | `/api/v1/citizen/reports` | List own reports / submit structured report with idempotency key |
| **Citizen** | `GET` / `POST` | `/api/v1/citizen/reports/{id}` · `/cancel` | Report receipt timeline / pre-dispatch cancellation |
| **Citizen** | `GET` | `/api/v1/citizen/alerts/nearby` | Privacy-coarsened (~100m) nearby incident advisories |
| **Citizen** | `GET` / `POST` / `DELETE` | `/api/v1/citizen/contacts` · `/{id}` | Manage trusted emergency contacts |
| **Citizen** | `POST` | `/api/v1/citizen/privacy/deletion-request` | Persist audited citizen data deletion request |
| **Media** | `POST` / `GET` | `/api/v1/media/upload-url` · `/{id}/confirm` · `/{id}/url` | Presigned S3 upload, DB confirmation, and temporary download URL |
| **Operator** | `GET` | `/api/v1/operator/reports/queue` · `/incidents` · `/duplicates` | Unreviewed report triage queue, active incidents & duplicate pairs |
| **Operator** | `GET` | `/api/v1/operator/incidents/{id}` · `/evidence` · `/recommendations` | Full incident detail, multimodal AI breakdown & ranked dispatch candidates |
| **Operator** | `POST` | `/api/v1/operator/actions/dispatch` · `/override` · `/state` · `/merge` · `/split` | HITL dispatch confirmation, overrides, state transitions & clustering actions |
| **Operator** | `GET` / `PUT` | `/api/v1/operator/responders` · `/settings` | Fleet roster status & operational settings |
| **Responder**| `GET` / `PATCH` | `/api/v1/responder/profile` · `/duty` · `/assignments` · `/history` | Profile, duty status toggle, active assignments & mission history |
| **Responder**| `POST` | `/api/v1/responder/offers/{id}/respond` · `/assignments/{id}/status` · `/notes` · `/location` | Accept/decline 90s offers, progress status, add field notes & ping GPS |
| **Admin** | `GET` / `POST` / `PUT` | `/api/v1/admin/responders` · `/{id}/approve` · `/operating-area` · `/drill-mode` · `/audit-logs` | Responder vetting, GeoJSON perimeter updates, drill toggles & immutable audit logs |
| **Analytics** | `GET` | `/api/v1/analytics/summary` · `/hotspots` · `/by-category` · `/response-times` | Command KPIs, spatial hotspots & response time metrics |
| **Geospatial** | `GET` | `/api/v1/operating-area` · `/api/v1/routing/route` | Operating boundary polygon & OSRM/Haversine turn-by-turn route |
| **Realtime** | `WS` | `/ws?token=<jwt>` · `/api/v1/ws?token=<jwt>` | Role-isolated live broadcasts & `?since=` event replay |

---

## 🛡️ Security & Privacy Controls

- **Argon2 + JWT Auth & Rate Limiting**: Password hashing via Argon2 (`passlib[argon2]`), refresh token rotation/denylist support, and login throttling.
- **No Baked Image Secrets**: [`.gitignore`](.gitignore) and [`services/api/.dockerignore`](services/api/.dockerignore) keep `.env` files, model weights, local DB caches, and Gradle artifacts out of source control and container images.
- **Strict Media & Size Validation**: Media uploads allowlist image/audio/video MIME types with a `15 MB` cap via authenticated presigned URLs (`900s`), object ownership/role authorization, and S3 `HEAD` verification.
- **Location Privacy & Anti-Trilateration**: Citizen nearby alert feeds snap public coordinates to a ~200m grid, quantize distance labels to `0.5 km` increments, rate-limit queries, and omit coordinates/distances on `personal_safety` alerts.
- **Operator-Only Dispatch Enforcement**: Unapproved responders (`is_approved=false`) and automated services cannot dispatch units.
- **Remote ML Security**: [`ml/server.py`](ml/server.py) fails closed without `ML_INFERENCE_API_KEY` in non-development mode, blocks private/link-local/metadata SSRF `media_url` destinations, and enforces a 15 MB payload limit.

---

## 👥 Maintainers

- **[@Prem6232](https://github.com/Prem6232)** — Creator & Maintainer
- **[@yuvrajkhonde](https://github.com/yuvrajkhonde)** — Collaborator & Maintainer

---

<div align="center">
<b>ResQAi / SENTINELGRID</b> • Human-in-the-Loop Multimodal Emergency Coordination
</div>
