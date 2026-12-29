# StoreGuard AI — Backend + Preserved Frontend

StoreGuard AI is an AI-assisted supermarket CCTV incident detection and human-review web application.
An AI-generated alert is a prompt for human review, never proof of wrongdoing.

## What Is Included
- **Node.js Backend (`server.js`, `src/`)** using `node:http`, `node:sqlite`, `node:crypto`, `node:net`, `firebase-admin`, and `nodemailer`.
- **Firebase & SMTP Integrations (`src/services/firebase.js`, `src/services/mailer.js`):** Google Sign-In + Firebase ID token verification, optional Firestore incident sync, and SMTP email delivery for staff invites, password resets, 2FA codes, email verification, and incident alerts (configured via `.env`).
- **Persistent SQLite Database (`data/storeguard.db`)** storing stores, users, sessions, two-step challenges, password reset tokens, email verifications, staff invitations, AES-256-GCM encrypted camera credentials, camera settings, notification settings, incidents, human reviews, and notifications.
- **Preserved Frontend (`public/`)** based on `StoreGuard-AI-Profile-Staff-Subpage (1)` with sign-in entry protection, persistent backend sessions, role-based access control, and full API integration.
- **AI Detection Workers (`src/services/aiWorker.js`, `src/services/yoloBridge.js`, `ai-worker/yolo_worker.py`, `ai-worker/pose_lstm_worker.py`):** Built-in motion/frame-change monitoring, **5-class YOLOv8-Pose + LSTM retail behavior detection** (`normal_browsing`, `putting_in_basket`, `bag_concealment`, `opening_wrapper`, `pocket_theft`), browser webcam live analysis, and uploaded MP4 clip checking.

## Requirements
- Node.js 22.5+ (tested on Node.js v26.13.1)
- FFmpeg (auto-detected from `PATH` or WinGet `Gyan.FFmpeg`) for live RTSP stream/frame decoding and MP4 clip recording
- Python 3.12 + PyTorch + Ultralytics (`ai-worker/.venv`) for YOLOv8-Pose + LSTM AI behavior detection

## How to Run Locally
1. Extract the ZIP file.
2. Either double-click **`start.bat`** (Windows), **or** open a terminal inside the extracted `storeguard-ai` folder and run:
   ```bash
   npm start
   ```
   (or `node server.js`)
3. Open `http://localhost:3000` in your browser.
   *(If you open the HTML files via VS Code Live Server on another port while `server.js` is running, the frontend automatically connects to `http://127.0.0.1:3000` via CORS, as long as the backend server is started.)*

## API Overview
- `GET /api/health` — Health check
- `POST /api/auth/signup` — Owner signup (or staff signup when email has a pending invitation)
- `POST /api/auth/login` & `POST /api/auth/verify-two-step` — Session login (+ 2FA verification)
- `GET /api/auth/me`, `POST /api/auth/logout`, `POST /api/auth/logout-others`
- `POST /api/auth/change-password`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `DELETE /api/auth/account`
- `GET /api/store`, `PUT /api/store` (owner only)
- `GET /api/staff`, `POST /api/staff/invite` (owner only), `DELETE /api/staff/:id` (owner only)
- `GET /api/cameras`, `POST /api/cameras`, `POST /api/cameras/discover` (owner ONVIF scan), `POST /api/cameras/:id/test`, `POST /api/cameras/:id/ptz`, `POST /api/cameras/:id/stream-token`, `GET /api/cameras/:id/snapshot`, `GET /api/cameras/:id/stream`, `POST /api/cameras/:id/frame`, `DELETE /api/cameras/:id` (owner only)
- `GET /api/worker/status`, `POST /api/worker/start` (owner only), `POST /api/worker/mode` (owner only: `'motion'` | `'yolo'`), `POST /api/worker/stop` (owner only), `POST /api/worker/analyze-frame`, `POST /api/worker/test-video`
- `GET /api/settings/camera`, `PUT /api/settings/camera` (owner only)
- `GET /api/incidents`, `GET /api/incidents/:id`, `POST /api/incidents/:id/review`
- `POST /api/pipeline/incidents` — Incident ingestion for AI/video-processing workers (`X-Pipeline-Key`)
- `POST /api/events/token`, `GET /api/events` — Real-time SSE live alert stream
- `GET /api/notifications`, `POST /api/notifications/read-all`, `POST /api/notifications/fcm-token`
- `POST /api/account/verify-email`, `POST /api/account/confirm-email`, `POST /api/account/verify-phone`, `POST /api/account/confirm-phone`
- `GET /api/evidence/:filename` — Store-scoped authenticated evidence file access

## Security & Scope Notes
- Camera passwords are encrypted at rest with AES-256-GCM and never sent back to the frontend.
- Protected pages redirect unauthenticated users to `login.html`.
- Staff members cannot invite/remove other staff or modify store/camera settings (enforced on the backend with `403 Forbidden`).
- Auth endpoints enforce sliding-window rate limiting and per-email brute-force login lockout (`429 Too Many Requests`).
- Google Sign-In, Firestore sync, FCM push, SMTP email, and Twilio SMS OTP activate automatically when configured in `.env`.

## Closed-Tab Push Notifications (FCM Web Push)
1. In **Firebase Console → Project Settings → Cloud Messaging → Web configuration**, generate or copy your **Web Push certificate key pair** (VAPID key).
2. Paste it into `.env` as `FIREBASE_VAPID_KEY=...` and restart StoreGuard AI.
3. Open **Profile → Settings → Notification settings** and click **Allow** (or **Save preferences**). StoreGuard registers `/firebase-messaging-sw.js` and saves your browser's FCM token so alerts arrive even when the StoreGuard tab is closed.

## Installable Web App (PWA) & Cloud Hosting
- StoreGuard AI includes `public/manifest.webmanifest` and app icons (`public/icons/icon-192.png`, `public/icons/icon-512.png`), so when opened over `https://` or `http://localhost:3000` you can install it directly as a standalone desktop or mobile Web App (**Install StoreGuard AI** / **Add to Home screen**).
- **24/7 Cloud Deployment (Docker):** A production `Dockerfile` is included for Docker hosts such as Hugging Face Spaces (Docker SDK, `port 7860`, 2+ GB RAM), Render, or Railway directly from GitHub. Set your environment secrets (Firebase, SMTP, `COOKIE_SECURE=true`, `TRUST_PROXY=true`) in your host's Secrets/Environment Variables panel.

## Firestore Sync & Public HTTPS Access
1. **Cloud backup (optional):** Enable **Cloud Firestore** in Firebase Console, then set `FIREBASE_SYNC_FIRESTORE=true` in `.env`.
2. **SMS OTP (optional):** Add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` in `.env`.
3. **Access outside your LAN over HTTPS:** Run `start.bat`, then run `start-tunnel.bat` (requires `winget install Cloudflare.cloudflared`). Update `APP_BASE_URL`, `TRUST_PROXY=true`, and `COOKIE_SECURE=true` in `.env` with the tunnel URL and add the hostname under **Firebase Console → Authentication → Settings → Authorized domains**.
