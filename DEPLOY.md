# Deploying MakeQR on the Firebase Spark (free) plan

Project: `makebytechd`  ·  Hosting site: `makeqr`  ·  URL: https://makeqr.web.app
On Spark, MakeQR runs as a static website + Firestore (no Cloud Run, no card needed).

## A. One-time console setup (console.firebase.google.com > makebytechd)
1. Build > Firestore Database > Create database > Production mode > keep the name `(default)`.
2. Build > Authentication > Get started > Sign-in method > enable **Google**.
3. Build > Authentication > Settings > Authorized domains > add `makeqr.web.app`.
4. Build > Hosting: make sure the site `makeqr` exists (or run `firebase hosting:sites:create makeqr`).
   (The web app config is already filled in `firebase-applet-config.json`.)

## B. One-time tools
```
npm install -g firebase-tools
firebase login
```

## C. Deploy (every time)
```
npm install
npm run build
firebase deploy --only hosting:makeqr,firestore
```

## What works on Spark
QR studio, all content types, design, templates, scanner, barcode, pricing, help, sign-in,
saved QR codes and coins (Firestore), PDF/PNG export.

## What needs the server (Blaze plan + Cloud Run)
- AI Brand Stylist and AI chat. They call Gemini from the server so your key stays secret. The key is already in `.env` for local use (`npm run dev`); for Cloud Run pass it with `--set-env-vars`.
- Server-side short-link redirects and server-hosted file pages (the app falls back to Firestore where it can)

To enable those later: upgrade to Blaze, then
```
gcloud config set project makebytechd
gcloud run deploy makeqr --source . --region asia-south1 --allow-unauthenticated --set-env-vars "GEMINI_API_KEY=<key>"
copy firebase.blaze.json firebase.json      (Windows)   |   cp firebase.blaze.json firebase.json   (Mac/Linux)
npm run build
firebase deploy --only hosting:makeqr,firestore
```
Note: Cloud Run's disk is wiped on restart, so file uploads saved by the server are not permanent.


## Render + Firestore (current setup)
API and site run on Render; short links, file records, uploaded files (max 5 MB, stored in
small pieces) and scan analytics are stored in Firestore (collections `srv_links`, `srv_files`,
`srv_scans`). Set these on the Render service:
- `FIREBASE_SERVICE_ACCOUNT` = contents of the service-account JSON (one line) — keep it secret
- `GEMINI_API_KEY`
After deploy the logs should say: `[store] Firestore persistence ENABLED`.
Add the Render domain to Firebase Authentication > Settings > Authorized domains.

## Bandwidth, safety and smart-link settings (optional env vars)

| Variable | Default | What it does |
| --- | --- | --- |
| `FILE_EGRESS_LIMIT_MB` | `3500` | Hosted-file downloads return 503 once this many MB were served in a calendar month, so the host's bandwidth quota (e.g. 5 GB) is never exceeded. `0` turns the cap off. |
| `SAFE_BROWSING_API_KEY` | unset | Checks destinations with Google Safe Browsing when a dynamic link is created or edited (free tier). Fails open if Google is unreachable. |
| `BLOCKED_DOMAINS` | unset | Comma-separated domains that cannot be used as a destination. |
| `REPORT_AUTO_DISABLE` | `5` | Distinct reporters needed to switch a dynamic link off automatically (minimum 2). |

Notes
- Reports are written to `data/reports.json` and logged (`[report] ...`). Admins can read them at `GET /api/reports` and re-enable a link with `POST /api/reports/:id/restore`.
- The monthly download counter is kept in `data/stats.json`. On hosts with an ephemeral disk (Render free) it resets on redeploy/restart, so keep the cap below your real quota.
- Gzip/brotli-style compression and long-lived caching for `/assets/*` are on by default. `npm install` is required once for the new `compression` dependency.
- Offline support: `public/sw.js` caches the app shell and hashed assets only (HTTPS only).

## Saving, syncing and deleting (how it works now)
- Saved QR codes live only on **My QR Codes** (the old history drawer was removed).
- A QR the cloud has never had is uploaded; one the cloud had and no longer has was deleted on another device and is removed here (never re-uploaded). Failed uploads and deletes are retried when the connection returns and every minute.
- Deleting a hosted file removes the local copy, the server record and stored bytes, the cloud copy and the short link that opened it (`DELETE /api/files/:id`). Deleting a QR code leaves its hosted file, page and short link alone, so printed codes keep working; delete those separately.
