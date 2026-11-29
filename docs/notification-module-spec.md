# ResQAI Notification Module — Finalized Role, Event & Architecture Spec

> **Status:** Ready to Build (Updated from discussion — Admin alerts removed, Registered Trusted Contact SOS alerts confirmed, $0 Locked-Screen/App-Closed Push + Logged-In Session lifecycle confirmed)  
> **Scope:** Cross-platform notifications across **Backend (`services/api`)**, **Mobile App (`apps/mobile`, `com.resqai.mobile`)**, and **Operator Web Command Center (`apps/web`)**.

---

## 1. Agreed Product Decisions

1. **$0 Free Service — Screen-Off & App-Closed Delivery While Logged In:**
   - Mobile registers an OS device push token on login/app startup and **deactivates/unregisters that token on logout** (`POST /api/v1/auth/logout` or explicit unregister), ensuring pushes are delivered **only while the user is logged in**.
   - **Direct Firebase Cloud Messaging (FCM HTTP v1)** (`$0` free forever on Firebase Spark plan — no billing required) via `expo-notifications` (`getDevicePushTokenAsync`) wakes Android even when the screen is off or the app is swiped closed.
   - **Web Push / Browser Notification + Audio Siren** for logged-in Operators in `apps/web`, plus WebSocket live toasts & persistent In-App Inbox across Mobile & Web.
   - Graceful degradation: If FCM credentials (`google-services.json` / `FCM_SERVICE_ACCOUNT_JSON`) are not yet configured in the environment, the backend still persists every notification in DB, fans out via WebSocket, and mobile schedules local OS notifications when active/syncing.
2. **Registered Trusted Contacts (`trusted_contact` -> In-App User Match):**
   - When a Citizen triggers SOS (`POST /api/v1/citizen/sos`), the backend normalizes saved `TrustedContact.phone` numbers (handling `+91`, spaces, dashes, and 10-digit suffix matching) and matches active registered `users.phone` records (excluding self).
   - Matched users receive a **Critical SOS Emergency Alert (`sos.trusted_contact`)** in their **Notification Inbox + Background Push** showing who triggered SOS, timestamp, and location label/link.
3. **No Dedicated Admin Notifications:**
   - Dedicated Admin alerts (onboarding vetting requests, audit/compliance notifications, AI override digests) are **excluded** per user decision.
4. **Urgent Sound, Vibration & Bypass-Priority Channels:**
   - High-priority Android notification channels (`resqai_critical` / `resqai_dispatch`) trigger sound + vibration for **90-second Responder Dispatch Offers**, **Operator SOS & Mission Failed/Expired**, **Citizen Critical Evacuation/Nearby Alerts**, and **Trusted Contact SOS**.
5. **Persistent Inbox & User Preferences:**
   - Full unread badge, notification drawer/screen, "Mark as Read", "Mark All Read", tap-to-open target incident/offer, and per-user preferences (users can mute non-critical updates/nearby notices; Critical SOS & active Dispatch Offers stay enabled for safety).

---

## 2. Final Role-by-Role Notification Matrix

### 2.1 Recipient Role: `citizen`
*(Strict isolation: personal report notifications go ONLY to the submitting reporter(s); nearby public alerts use privacy-coarsened coordinates and suppress `personal_safety` precise locations.)*

| ID | Notification | Triggering Activity / Event | Triggered By (Actor) | Priority | Sound / Vibration | Channels |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **C1** | **SOS Beacon Active** | Citizen taps SOS (`POST /citizen/sos`) | **`citizen`** (self) | `CRITICAL` | Normal receipt | Inbox + Live Toast |
| **C2** | **Trusted Contact SOS Alert** | A citizen who saved this user as a `TrustedContact` triggers SOS (`sos.trusted_contact`) | **`citizen`** (contact owner) | `CRITICAL` | **Urgent Sound + Vibration** | **Background Push** + WebSocket + Inbox |
| **C3** | **Report Received** | Citizen submits report (`POST /citizen/reports`) | **`citizen`** (self) | `NORMAL` | Default | Inbox |
| **C4** | **AI Triage Complete** | AI scores severity/text/vision/voice (`ai.assessment.ready`) | **`system / ai`** | `LOW` | Silent | Inbox Update |
| **C5** | **Incident Status Updated** | Operator verifies, transitions, or resolves/closes incident (`incident.updated`, `incident.merged`, `incident.split`) | **`operator`** | `HIGH` | Default Chime | **Background Push** + WebSocket + Inbox |
| **C6** | **Responder Assigned / En Route / Arrived** | Operator dispatches or Responder updates mission state (`accepted`, `en_route`, `arrived`, `on_scene`, `completed`) | **`operator`** / **`responder`** | `HIGH` | Default Chime | **Background Push** + WebSocket + Inbox |
| **C7** | **Assignment Delayed / Reassigning** | Offer expired (`assignment.expired`) or marked failed (`assignment.failed`) | **`responder`** / **`system`** | `HIGH` | Default Chime | **Background Push** + Inbox |
| **C8** | **Report Cancelled Confirmation** | Citizen cancels pre-dispatch report (`report.cancelled`) | **`citizen`** (self) | `NORMAL` | Silent | Inbox + Toast |
| **C9** | **Nearby Critical / Evacuation Alert** | High/Critical local hazard or campus evacuation broadcast (`incident.critical_alert`, `campus.evacuation`, `alert.broadcast`) | **`citizen`** / **`operator`** / **`system`** | `CRITICAL` | **Urgent Sound + Vibration** | **Background Push** + WebSocket + Alerts |
| **C10** | **Drill Mode Active / Ended** | Admin toggles Drill Mode ON/OFF (`system.drill_mode_changed`) | **`admin`** | `HIGH` | Default Chime | Banner + **Background Push** |

---

### 2.2 Recipient Role: `responder`
*(Requires approved responder profile for operational dispatches; unapproved accounts only receive onboarding result **R1**.)*

| ID | Notification | Triggering Activity / Event | Triggered By (Actor) | Priority | Sound / Vibration | Channels |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **R1** | **Responder Account Approved / Revoked** | Admin approves or revokes responder credentials (`responder.approval_changed`) | **`admin`** | `HIGH` | Default Chime | **Background Push** + Inbox |
| **R2** | **New 90s Dispatch Offer** | Operator assigns incident to this unit (`assignment.offered` -> `responder:{id}`) | **`operator`** | `CRITICAL` | **Urgent Siren + Vibration** | **Background High-Priority Push** + WebSocket Countdown + Inbox |
| **R3** | **Dispatch Offer Timed Out (90s)** | 90-second acceptance window expires (`assignment.expired`) | **`system`** | `HIGH` | Default Chime | **Background Push** + Inbox |
| **R4** | **Active Mission Updated / New Evidence** | Assigned incident urgency/category updated or new duplicate report merged (`incident.updated`, `incident.merged`) | **`operator`** / **`citizen`** | `HIGH` | Default Chime | **Background Push** + Live Mission Banner + Inbox |
| **R5** | **Mission Stand-Down (Cancelled / Resolved)** | Citizen cancels report or Operator resolves/closes assigned incident (`report.cancelled`, `incident.updated`) | **`citizen`** / **`operator`** | `HIGH` | Default Chime | **Background Push** + WebSocket + Inbox |
| **R6** | **Nearby Critical Hazard / Evacuation** | Campus evacuation or critical safety broadcast (`incident.critical_alert`, `campus.evacuation`) | **`operator`** / **`system`** | `CRITICAL` | **Urgent Siren + Vibration** | **Background Push** + Inbox |

---

### 2.3 Recipient Role: `operator`
*(Excludes noisy `responder.location` GPS pings from persistent inbox.)*

| ID | Notification | Triggering Activity / Event | Triggered By (Actor) | Priority | Sound / Vibration | Channels |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **O1** | **Incoming Emergency SOS** | Citizen triggers SOS (`OUTBOX_SOS_CREATED` / `incident.critical_alert`) | **`citizen`** | `CRITICAL` | **Command Siren + Audio Alert** | Web Push + WebSocket Alert + Inbox |
| **O2** | **New Incident Report Submitted** | Citizen submits structured incident (`report.created`) | **`citizen`** | `HIGH` | Desk Chime | WebSocket + Notification Bell Inbox |
| **O3** | **AI Triage / Duplicate Cluster Ready** | AI finishes scoring report or flags duplicate pair (`ai.assessment.ready`) | **`system / ai`** | `NORMAL` | Subtle / Silent | WebSocket + Notification Bell Inbox |
| **O4** | **Responder Accepted Offer** | Responder accepts dispatch (`assignment.updated` status=`accepted`) | **`responder`** | `NORMAL` | Subtle | WebSocket + Notification Bell Inbox |
| **O5** | **Responder Declined Offer — Re-dispatch** | Responder declines offer with reason (`assignment.updated` status=`declined`) | **`responder`** | `HIGH` | Urgent Chime | WebSocket Urgent Toast + Notification Bell Inbox |
| **O6** | **90s Dispatch Offer Expired** | Responder didn't reply in 90s; incident reopened (`assignment.expired`) | **`system`** | `CRITICAL` | **Command Siren / Alert** | Web Push + Urgent Toast + Notification Bell Inbox |
| **O7** | **Responder En Route / Arrived / Completed** | Responder advances active assignment status (`assignment.updated`) | **`responder`** | `NORMAL` | Subtle | WebSocket Timeline + Bell Inbox |
| **O8** | **Mission FAILED — Urgent Reassignment** | Responder marks mission `failed` (`assignment.failed`) | **`responder`** | `CRITICAL` | **Command Siren + Modal Alert** | Web Push + Urgent Toast + Bell Inbox |
| **O9** | **Field Notes / Follow-up GPS Added** | Responder appends mission notes or Citizen updates report GPS (`PATCH /citizen/reports/{id}/location`) | **`responder`** / **`citizen`** | `NORMAL` | Subtle | WebSocket + Bell Inbox |
| **O10** | **Citizen Cancelled Report** | Citizen cancels report before dispatch (`report.cancelled`) | **`citizen`** | `NORMAL` | Subtle | WebSocket Toast + Bell Inbox |
| **O11** | **Responder On-Duty / Off-Duty Change** | Approved responder changes duty status (`PATCH /responder/duty`) | **`responder`** | `LOW` | Silent | Roster Update + Optional Inbox |
| **O12** | **Operator Account Approved / Drill Mode Changed** | Admin approves operator access or toggles Drill Mode | **`admin`** | `HIGH` | Desk Chime | Web Push + Command Banner + Bell Inbox |

---

## 3. Database & API Architecture Plan

### 3.1 New PostgreSQL Tables (Alembic Migration)
1. **`notifications`**:
   - `id` (UUID PK), `user_id` (UUID FK -> `users.id`, indexed), `event_type` (str), `title` (str), `body` (text), `priority` (`critical | high | normal | low`), `category` (`sos | dispatch | incident | safety_alert | system`), `incident_id` (UUID nullable), `assignment_id` (UUID nullable), `data` (JSONB), `is_read` (bool, default `false`), `read_at` (DateTime nullable), `created_at` (DateTime indexed).
2. **`device_push_tokens`**:
   - `id` (UUID PK), `user_id` (UUID FK -> `users.id`, indexed), `token` (str unique), `platform` (`android | ios | web`), `provider` (`fcm | expo | webpush`), `device_name` (str nullable), `is_active` (bool, default `true`), `last_seen_at` (DateTime), `created_at` (DateTime).
   - Automatically deactivated on logout (`POST /api/v1/auth/logout`) or explicit `DELETE /api/v1/notifications/devices/{token}` so logged-out devices never receive pushes.
3. **`notification_preferences`**:
   - `user_id` (UUID PK/FK -> `users.id`), `push_enabled` (bool, default `true`), `incident_updates_enabled` (bool, default `true`), `nearby_alerts_enabled` (bool, default `true`), `trusted_contact_alerts_enabled` (bool, default `true`), `quiet_hours_start` (str nullable `"HH:MM"`), `quiet_hours_end` (str nullable `"HH:MM"`), `updated_at` (DateTime). *(Critical SOS & Active Dispatch Offers ignore quiet hours/mute for life safety.)*

### 3.2 New API Endpoints (`/api/v1/notifications`)
- `GET /api/v1/notifications` — Paginated inbox + `unread_count` for current user.
- `POST /api/v1/notifications/{id}/read` — Mark a notification read.
- `POST /api/v1/notifications/read-all` — Mark all notifications read for current user.
- `DELETE /api/v1/notifications/{id}` — Dismiss single notification from user's inbox.
- `POST /api/v1/notifications/devices` — Register/refresh current device push token while logged in.
- `DELETE /api/v1/notifications/devices` — Unregister device push token (also called automatically by client before logout).
- `GET /api/v1/notifications/preferences` & `PUT /api/v1/notifications/preferences` — Read/update notification settings.

### 3.3 Delivery Pipeline (Integrated with Existing Outbox)
- Central `NotificationService.dispatch_for_outbox_event(...)` invoked alongside `broadcast_outbox_event` and lifecycle actions:
  1. Resolves recipient `user_id`s strictly by role & ownership rules (and matches registered `trusted_contacts` on SOS).
  2. Filters by `notification_preferences` (except `CRITICAL` safety/dispatch events).
  3. Persists rows in `notifications`.
  4. Pushes real-time `notification.created` over WebSocket (`user:{id}` channel) so open Mobile/Web apps update badge counts immediately.
  5. Queries active `device_push_tokens` for offline/background/screen-off users and sends asynchronously via **FCM HTTP v1** (`$0` free Spark plan, `priority: "high"` + Android `channel_id: "resqai_critical"` for screen-off wake). Invalid/expired FCM tokens (`UNREGISTERED`) are deactivated automatically.

### 3.4 Mobile (`apps/mobile`) & Web (`apps/web`) Integration
- **Mobile (`apps/mobile`):**
  - Install `expo-notifications` (`~57.x` matching Expo SDK 57).
  - Create Android notification channels (`resqai_critical`, `resqai_dispatch`, `resqai_updates`) with sound & vibration patterns.
  - Register FCM device token right after login (`App.tsx`) and unregister token on logout.
  - Handle notification tap (even from killed/cold start via `getLastNotificationResponseAsync`) to open the relevant Incident / SOS / Responder Offer modal.
  - Add Bell Icon + Unread Count Badge in Mobile headers + full **Notification Inbox & Preferences Modal**.
- **Web (`apps/web`):**
  - Add Notification Bell + Unread Count Drawer + Mark All Read + Web Notification API / audio chime for `operator` Command Center & `citizen`/`responder` web views.

---

## 4. Free ($0) Firebase Setup Note for Screen-Off / App-Closed Android Push
To deliver pushes via Google Play Services when `apps/mobile` is **completely closed or screen is off**:
- Google's **Firebase Cloud Messaging (FCM)** is **100% free (`$0`, Spark Plan, unlimited push notifications, no credit card needed)**.
- Once we implement the module, you will only need to:
  1. Create a free Firebase project -> add Android app with package name **`com.resqai.mobile`** -> download `google-services.json` (can be committed or stored in GitHub Actions secret for `build-apk.yml`).
  2. Generate a Firebase Service Account JSON -> paste it as `FCM_SERVICE_ACCOUNT_JSON` in Render Environment Variables.
- Even before adding those 2 free credentials, the entire in-app inbox, WebSocket badges, sound/vibration alerts, and preferences will work immediately.
