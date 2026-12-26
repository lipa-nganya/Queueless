# Queueless Kenya

Skip the wait. A smarter way to move through queues across Kenya.

## Start / stop local servers

```bash
./start-servers.sh
./stop-servers.sh
```

- Admin: http://localhost:4000/
- Customer: http://localhost:3000/
- pgAdmin: http://localhost:5050/

## Local admin stack

### 1. Start Postgres + pgAdmin

```bash
docker compose up -d
```

### 2. Start API + admin UI

```bash
cd backend
npm install
npm start
```

- Admin UI: http://localhost:4000/
- API health: http://localhost:4000/health

Real SMS, WhatsApp, email and push messages are only sent by the API on Google Cloud. On your computer they are off, even with real credentials in `backend/.env`: verification codes show in Admin and invite links are shown on screen. To test real sending on purpose, start the API with `SEND_REAL_MESSAGES=1`.

### 3. Start customer app (separate URL)

```bash
cd customer
npm install
npm start
```

- Customer UI: http://localhost:3000/

### Admin login

Sign in with the `ADMIN_USERNAME` and `ADMIN_PASSWORD` set in `backend/.env`.

### pgAdmin

| Field | Value |
| --- | --- |
| URL | http://localhost:5050 |
| Email | `PGADMIN_DEFAULT_EMAIL` in `docker-compose.yml` |
| Password | `PGADMIN_DEFAULT_PASSWORD` in `docker-compose.yml` |

Register the Postgres server in pgAdmin:

| Field | Value |
| --- | --- |
| Host name/address | `db` (inside Docker network) |
| Port | `5432` |
| Maintenance database | `queueless` |
| Username | `queueless` |
| Password | `queueless_dev` |

Postgres is also exposed on the host at `localhost:5434` (mapped away from the local Homebrew Postgres on 5432).

### Customer app

- Customer UI: http://localhost:3000/ (own server — not nested under admin)
- Sign up with first name, phone, PIN, confirm PIN
- OTP is **web-only for now** (`OTP_MODE=web`) and shown in **Admin → Customers**
- After OTP verification, customers log in with **phone + PIN**

Advanta credentials are stored in `backend/.env` for when you switch `OTP_MODE=sms`.

### Backend (Google Cloud)

The develop and production APIs run on Cloud Run in the `queueless-develop` project (account wolfgangtech6@gmail.com, region `africa-south1`).

Production is the service `queueless-api-prod`, with Cloud SQL `queueless-prod-pg` and the bucket `queueless-prod-uploads`. The websites and Android apps reach it through `api.queueless.co.ke`, a Netlify proxy (`api-proxy/`). Pushing `main` updates the websites only; the production API has to be deployed to Cloud Run separately.

Develop:

| Piece | Where |
| --- | --- |
| API | Cloud Run service `queueless-api` → https://queueless-api-958382779776.africa-south1.run.app |
| Database | Cloud SQL `queueless-dev-pg` (Postgres 17), database and user `queueless` |
| Uploads | Bucket `queueless-develop-uploads`, mounted at `/app/uploads` |
| Secrets | Secret Manager (`database-url`, `jwt-secret`, `admin-password`, …), injected as env vars |
| Images | Artifact Registry `africa-south1-docker.pkg.dev/queueless-develop/queueless/api` |

`./deploy-to-development.sh` builds `backend/` from the pushed `develop` commit with Cloud Build and rolls it out to Cloud Run, then deploys the Netlify sites. Change a plain env var with `gcloud run services update queueless-api --update-env-vars KEY=value`, or a secret with `gcloud secrets versions add <name> --data-file=-` followed by a redeploy.

### Place search (Google Maps)

Place search and "use my location" in the admin, vendor web and vendor Android apps go through the API (`/places/search`, `/places/reverse`), as does geocoding a business's location. The API checks the `places` table first and only asks Google when nothing saved matches. Every Google result is saved there, so each place costs one Google call.

In `backend/.env` (and on each Cloud Run service):

```bash
# Server key with Places API (New) and Geocoding API enabled.
GOOGLE_MAPS_API_KEY=
```

Without a key, or when Google fails, Photon (OpenStreetMap) answers instead, and its results aren't saved.

### Vendor push (FCM)

Vendor activation, trial, and queue alerts prefer **device push** (Android + vendor web) instead of SMS (OTP still uses SMS).

In `backend/.env`:

```bash
# Service account JSON from Firebase Console → Project settings → Service accounts
FIREBASE_SERVICE_ACCOUNT_PATH=/absolute/path/to/firebase-adminsdk.json
# Or inline:
# FIREBASE_SERVICE_ACCOUNT_JSON={"type":"service_account",...}

# Vendor web (browser) FCM — Firebase Console → Project settings → Your apps → Web + VAPID key
# FIREBASE_WEB_CONFIG_JSON={"apiKey":"...","authDomain":"...","projectId":"...","messagingSenderId":"...","appId":"...","vapidKey":"..."}
# Or individual FIREBASE_WEB_API_KEY / FIREBASE_WEB_PROJECT_ID / FIREBASE_WEB_APP_ID /
# FIREBASE_WEB_MESSAGING_SENDER_ID / FIREBASE_WEB_VAPID_KEY

# Optional: also SMS/WhatsApp queue alerts to vendor phones when set to 1
# VENDOR_PUSH_SMS_FALLBACK=0
```

On Android, add `android-vendor/app/google-services.json` (see that folder’s README).
Vendor web registers after sign-in (custom in-app toasts when the tab is open; system notifications in the background).
CLI helpers:
- `source ./scripts/use-queueless-firebase.sh` — point `firebase` + `gcloud` at `queueless-kenya`
- `./scripts/setup-firebase-push.sh` — apps, Admin SDK key, web client env keys