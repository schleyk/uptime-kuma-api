# Uptime Kuma API (Sidecar)

A small REST API that runs as its **own container next to Uptime Kuma** and gives
you a clean HTTP interface to read monitor state and control monitors.

Uptime Kuma (v2.x) has **no full REST API** — its UI talks to the server over
**Socket.IO**. This service acts as a bridge: it logs into Kuma with a normal
account, keeps a live in-memory snapshot of the pushed state (monitors,
heartbeats, uptime, average ping, server info), and exposes it as REST. It also
forwards actions (pause/resume/add/edit/delete) to Kuma over the same socket.

- **No changes to Uptime Kuma** — it runs completely separately.
- **Works with any Kuma DB backend** (SQLite / MariaDB / PostgreSQL) — it never
  touches the database.
- **Token-protected** REST API (`Authorization: Bearer <API_TOKEN>`).

## Architecture

```
your clients ──REST + Bearer token──▶  uptime-kuma-api  ──Socket.IO login──▶  uptime-kuma
                                        (this project)                        (unchanged)
```

## Quick start (docker compose)

From the repository root (`D:\uptimekuma-api`):

1. Create a `.env` file next to `docker-compose.yml`:

   ```env
   API_TOKEN=<long-random-string>
   KUMA_USERNAME=admin
   KUMA_PASSWORD=<your-kuma-password>
   ```

2. Start both containers:

   ```bash
   docker compose up -d --build
   ```

- Uptime Kuma UI: <http://localhost:3001>
- REST API: <http://localhost:8080>

> First run: open the Kuma UI and finish the initial admin setup so the
> `KUMA_USERNAME` / `KUMA_PASSWORD` account exists, then the API can log in.

### Run the API against an existing Kuma

If Kuma already runs elsewhere, just start the API container and point it at Kuma:

```bash
docker run -d --name uptime-kuma-api -p 8080:3001 \
  -e API_TOKEN=<long-random-string> \
  -e KUMA_URL=http://<kuma-host>:3001 \
  -e KUMA_USERNAME=admin \
  -e KUMA_PASSWORD=<password> \
  uptime-kuma-api
```

## Configuration

| Variable            | Default                     | Description                                                        |
| ------------------- | --------------------------- | ------------------------------------------------------------------ |
| `PORT`              | `3001`                      | Port the REST API listens on inside the container.                 |
| `API_TOKEN`         | _(empty)_                   | Bearer token clients must send. **Empty = unprotected.**           |
| `KUMA_URL`          | `http://uptime-kuma:3001`   | URL of the Kuma Socket.IO server.                                  |
| `KUMA_USERNAME`     | _(required)_                | Kuma login user.                                                   |
| `KUMA_PASSWORD`     | _(required)_                | Kuma login password.                                               |
| `KUMA_2FA_TOKEN`    | _(unset)_                   | TOTP code, only if the account has 2FA (rotates — avoid for automation). |
| `KUMA_TLS_INSECURE` | `false`                     | `true` accepts self-signed TLS when `KUMA_URL` is https.           |
| `LOG_LEVEL`         | `info`                      | `debug` \| `info` \| `warn` \| `error`.                            |

## Endpoints

Auth: send `Authorization: Bearer <API_TOKEN>` (or `X-API-Key: <API_TOKEN>`) on
everything except `/health`.

| Method   | Path                             | Description                                             |
| -------- | -------------------------------- | ------------------------------------------------------- |
| `GET`    | `/health`                        | Liveness + Kuma connection status (no auth).            |
| `GET`    | `/api/info`                      | Uptime Kuma server info.                                |
| `GET`    | `/api/status`                    | Aggregate counts (up/down/pending/maintenance).         |
| `GET`    | `/api/monitors`                  | All monitors with status, ping, uptime.                 |
| `GET`    | `/api/monitors/:id`              | One monitor (merged view).                              |
| `GET`    | `/api/monitors/:id/config`       | Full monitor config (live fetch; includes secrets).     |
| `GET`    | `/api/monitors/:id/beats?period=24` | Heartbeat history for the last `period` hours.       |
| `GET`    | `/api/monitors/:id/heartbeats`   | Cached recent + important heartbeats (no round-trip).   |
| `POST`   | `/api/monitors`                  | Create a monitor (JSON body; defaults filled).          |
| `PATCH`  | `/api/monitors/:id`              | Partial edit (merged onto current config).              |
| `POST`   | `/api/monitors/:id/pause`        | Pause a monitor.                                        |
| `POST`   | `/api/monitors/:id/resume`       | Resume a monitor.                                       |
| `DELETE` | `/api/monitors/:id?deleteChildren=true` | Delete a monitor (optionally its group children). |
| `GET`    | `/metrics`                       | Prometheus-style status/ping gauges.                    |

### Examples

```bash
TOKEN=<your-api-token>
BASE=http://localhost:8080

# Overview
curl -H "Authorization: Bearer $TOKEN" $BASE/api/status

# List monitors
curl -H "Authorization: Bearer $TOKEN" $BASE/api/monitors

# Create an HTTP monitor
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Example","type":"http","url":"https://example.com","interval":60}' \
  $BASE/api/monitors

# Pause / resume
curl -X POST -H "Authorization: Bearer $TOKEN" $BASE/api/monitors/1/pause
curl -X POST -H "Authorization: Bearer $TOKEN" $BASE/api/monitors/1/resume

# Heartbeats for the last 6 hours
curl -H "Authorization: Bearer $TOKEN" "$BASE/api/monitors/1/beats?period=6"
```

## Notes & limitations

- The cached views (`/api/monitors`, `/api/status`, uptime, avg ping) reflect
  what Kuma pushes over the socket. They populate within a moment of connecting
  and then stay live. If the socket is down, `/health` returns `503` and control
  endpoints return `503`.
- `POST /api/monitors` forwards to Kuma's `add`. Field names follow Kuma's own
  monitor schema (e.g. `type`, `url`, `hostname`, `port`, `interval`,
  `maxretries`, `accepted_statuscodes`). Unspecified required fields get sensible
  defaults.
- Prefer a **dedicated Kuma user without 2FA** for the API account, since TOTP
  codes expire and can't be stored statically.
