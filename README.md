# YouTube Hawaii Morning News

Pi-hosted YouTube news curator built with Fastify, React, SQLite, and the YouTube Data API. It runs a daily batch in `Pacific/Honolulu`, creates one playlist per enabled topic on each run, and exposes a LAN-only admin UI for topic management, source management, account connection, settings, and run history.

## What It Does
- Connects one YouTube account with OAuth and stores refresh tokens encrypted at rest.
- Lets you manage named topics, then assign channel sources and saved search feeds to a topic.
- Runs a scheduled 24-hour lookback batch at `05:00` HST by default.
- Creates one immutable playlist per successful topic run and records published/skipped items.
- Supports both batch "run all topics" execution and manual reruns for a single topic.
- Exposes health and admin API endpoints from a single Fastify service.

## Stack
- Backend: Fastify + TypeScript
- Frontend: React + Vite
- Storage: SQLite via `better-sqlite3`
- Scheduling: `node-cron`
- YouTube API: `googleapis`
- Deployment: Docker Compose

## Required Environment
Copy `.env.example` to `.env` and set:

- `APP_BASE_URL`: the Pi URL that users will open. Use `https://...` for Google OAuth unless you are running on localhost, for example `https://3.pi/ytnews`
- `HOST_PORT`: host port exposed on the Pi, for example `3001`
- `GOOGLE_CLIENT_ID`
- `GOOGLE_CLIENT_SECRET`
- `TOKEN_ENCRYPTION_KEY_BASE64`

Generate the encryption key with a 32-byte base64 value, for example:

```bash
openssl rand -base64 32
```

## Google OAuth Setup
1. Create a Google Cloud project.
2. Enable the YouTube Data API v3.
3. Create an OAuth client ID for a web application.
4. Put the app behind HTTPS unless you are running it on localhost. Google rejects non-HTTPS redirect URIs for non-localhost web apps.
5. Add this redirect URI:

```text
https://3.pi/ytnews/api/youtube/oauth/callback
```

6. Put the client ID and client secret into `.env`.
7. In the app's `YouTube` tab, verify that the displayed redirect URI exactly matches the Google Cloud OAuth client before connecting the account.

## Local Development
Install dependencies:

```bash
npm install
```

Run the client and server in separate terminals:

```bash
npm run dev:client
npm run dev:server
```

The production build is:

```bash
npm run build
npm test
```

## Docker Compose
Build and run:

```bash
docker compose up --build -d
```

The SQLite database lives in `./data`, mounted into `/app/data` in the container.

## LAN-Only Exposure
This app has no built-in login in v1. Keep it on a trusted private network and do not expose it directly to the public internet unless you add a separate auth layer in front of it.

## API Surface
- `GET /health`
- `GET /api/dashboard`
- `GET/POST/PATCH/DELETE /api/topics`
- `GET/POST/PATCH/DELETE /api/sources`
- `POST /api/sources/:id/test`
- `GET/PATCH /api/settings`
- `GET /api/youtube/connection`
- `GET /api/youtube/oauth/setup`
- `POST /api/youtube/oauth/start`
- `GET /api/youtube/oauth/callback`
- `DELETE /api/youtube/connection`
- `POST /api/runs/execute`
- `GET /api/runs`
- `GET /api/runs/:id`
