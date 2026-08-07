# Uptime Kuma API

A small **REST API sidecar for [Uptime Kuma](https://github.com/louislam/uptime-kuma) 2.x**.
It runs as its own container next to Uptime Kuma and gives you a clean, token-protected
HTTP interface to read monitor state and manage monitors and tags.

Uptime Kuma has **no full REST API** — its UI talks to the server over **Socket.IO**.
This service bridges that gap: it logs into Kuma with a normal account, keeps a live
in-memory snapshot of the pushed state (monitors, heartbeats, uptime, average ping,
server info), and exposes it as REST. Actions (create/edit/pause/resume/delete, tags)
are forwarded to Kuma over the same socket.

- **No changes to Uptime Kuma** — it runs completely separately.
- **Works with any Kuma DB backend** (SQLite / MariaDB / PostgreSQL) — the database is never touched.
- **Token-protected** REST API (`Authorization: Bearer <API_TOKEN>`).

## Architecture

```
your clients ──REST + Bearer token──▶  uptime-kuma-api  ──Socket.IO login──▶  uptime-kuma
                                        (this project)                        (unchanged)
```

## Repository layout

```
.
├─ docker-compose.yml     # Uptime Kuma + API sidecar on a shared network
├─ .env.example           # env template for docker-compose (copy to .env)
├─ api/                   # the API sidecar (Node.js / Express / socket.io-client)
│  ├─ src/                # source code
│  ├─ Dockerfile
│  └─ README.md           # detailed API docs & full endpoint reference
└─ uptime-kuma/           # Uptime Kuma source, kept locally as analysis reference
                          # (git-ignored — NOT part of this project)
```

> The `uptime-kuma/` folder is only a local reference copy used to analyse the
> Socket.IO contract. It is git-ignored and never modified by this project.

## Quick start

From this directory:

1. Create your `.env`:

   ```bash
   cp .env.example .env
   ```

   Fill in `API_TOKEN`, `KUMA_USERNAME`, `KUMA_PASSWORD`.

2. Start both containers:

   ```bash
   docker compose up -d --build
   ```

- Uptime Kuma UI: <http://localhost:3001>
- REST API: <http://localhost:8080>

> First run: open the Kuma UI and finish the initial admin setup so the
> `KUMA_USERNAME` / `KUMA_PASSWORD` account exists, then the API can log in.

## Endpoints (overview)

Auth: send `Authorization: Bearer <API_TOKEN>` on everything except `/health`.

| Method   | Path                                    | Description                                   |
| -------- | --------------------------------------- | --------------------------------------------- |
| `GET`    | `/health`                               | Liveness + Kuma connection status (no auth).  |
| `GET`    | `/api/info`                             | Uptime Kuma server info.                      |
| `GET`    | `/api/status`                           | Aggregate up/down/pending/maintenance counts. |
| `GET`    | `/api/monitors`                         | All monitors with status, ping, uptime.       |
| `GET`    | `/api/monitors/:id`                     | One monitor (merged view).                    |
| `GET`    | `/api/monitors/:id/config`              | Full monitor config (live fetch).             |
| `GET`    | `/api/monitors/:id/beats?period=24`     | Heartbeat history (last N hours).             |
| `GET`    | `/api/monitors/:id/heartbeats`          | Cached recent + important heartbeats.         |
| `POST`   | `/api/monitors`                         | Create a monitor (optional `tags`).           |
| `PATCH`  | `/api/monitors/:id`                     | Partial edit.                                 |
| `POST`   | `/api/monitors/:id/pause` \| `/resume`  | Pause / resume.                               |
| `DELETE` | `/api/monitors/:id`                     | Delete a monitor.                             |
| `GET`    | `/api/tags`                             | List tag definitions.                         |
| `POST`   | `/api/tags`                             | Create a tag (`{ name, color }`).             |
| `DELETE` | `/api/tags/:tagId`                      | Delete a tag definition.                      |
| `POST`   | `/api/monitors/:id/tags`                | Assign a tag to a monitor (`{ tagId, value }`). |
| `DELETE` | `/api/monitors/:id/tags/:tagId`         | Remove a tag from a monitor.                  |
| `GET`    | `/metrics`                              | Prometheus-style status/ping gauges.          |

See [`api/README.md`](api/README.md) for configuration, examples and details.

## Example

```bash
TOKEN=<your-api-token>
BASE=http://localhost:8080

# Create an HTTP monitor and tag it in one call
curl -X POST $BASE/api/monitors \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"type":"http","name":"My HTTP Sensor","url":"http://example.com","tags":[{"tagId":1,"value":""}]}'
```

## License

MIT.
