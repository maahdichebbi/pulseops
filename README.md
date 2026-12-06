# PulseOps

Real-time HTTP/HTTPS endpoint monitoring, incident alerting, and latency telemetry platform.

**Live Demo:** [https://pulseops.austriaeast.cloudapp.azure.com](https://pulseops.austriaeast.cloudapp.azure.com)
Click **"Explore live demo account"** on the sign-in screen to inspect a pre-seeded dashboard immediately—no registration required.

---

## Architecture

### System & Deployment

![System Architecture](docs/images/system-architecture.png)

- **Edge & TLS:** Caddy terminates automatic HTTPS (`:443`) for `pulseops.austriaeast.cloudapp.azure.com` and forwards traffic to Nginx.
- **Web Tier:** Nginx serves the compiled React 19 + TypeScript SPA and reverse-proxies `/api/*` requests to the Spring Boot API.
- **API & Worker Tier:** Spring Boot 4.1.2 (Java 21) handles JWT auth, rate limiting, monitor CRUD, GeoIP resolution (`ip-api.com`), and scheduled HTTP checks backed by PostgreSQL 16 + Flyway.
- **CI/CD:** GitHub Actions runs `./mvnw verify` and frontend lint/build on every push, publishes multi-stage Docker images to Docker Hub, and deploys via SSH to the Azure VM.

### Check Execution Pipeline

![Check Execution Pipeline](docs/images/check-pipeline.png)

1. **Claim (`FOR UPDATE SKIP LOCKED`):** Scheduler polls due monitors without double-executing across concurrent workers.
2. **SSRF Guard:** Validates resolved IPs to block loopback, private, link-local, multicast, and IPv4-mapped IPv6 (`::ffff:`) addresses.
3. **HTTP Check:** Executes the request, records status code + latency, and persists the result to PostgreSQL.
4. **Incident State Machine:** Opens or resolves incidents based on each monitor's consecutive failure threshold and dispatches alert notifications (with 3x retry + `notification_log`).

---

## Features & Engineering Highlights

- **Uptime & Latency Monitoring:** Configurable check intervals, timeouts, and failure thresholds per endpoint, with 20-check inline heartbeat strips and p95-capped latency sparklines.
- **3D Global Probe Map:** Interactive orthographic Earth (`d3-geo` + `world-atlas`) plotting resolved server coordinates, plus a Natural Earth server map on the detail view.
- **Security & Auth:** Stateless HS256 JWT authentication, BCrypt password hashing, and per-IP sliding-window login rate limiting (`429 Too Many Requests`).
- **Data Retention:** Automated purge job keeps check history bounded (30-day retention).

---

## Tech Stack

| Layer | Technologies |
|---|---|
| **Backend** | Java 21, Spring Boot 4.1.2, Spring Security, Spring Data JPA, Flyway |
| **Database** | PostgreSQL 16 |
| **Frontend** | React 19, TypeScript, Vite, `d3-geo`, `topojson-client`, `world-atlas` |
| **Infra & CI/CD** | Docker, Docker Compose, Nginx, Caddy (TLS), GitHub Actions, Azure VM |

---

## Running Locally

### 1. Create `.env`

```bash
cp .env.example .env
```

Set a strong `JWT_SECRET` (at least 32 characters). Default Postgres and Mailpit settings work out of the box.

### Option A: Fast Dev Mode (recommended for development)

Run only Postgres and Mailpit in Docker, and run the backend + Vite frontend natively with instant reload:

```powershell
# 1. Start database and local SMTP catcher
docker compose up -d postgres mailpit

# 2. Start Spring Boot API (PowerShell)
.\run-local.ps1 spring-boot:run "-Dspring-boot.run.profiles=local"

# 3. Start Vite dev server (http://localhost:5173)
npm --prefix frontend run dev
```

### Option B: Full Docker Compose Stack

```powershell
docker compose up -d --build
```

- **Web UI:** http://localhost:3001
- **API:** http://localhost:8080
- **Mailpit UI:** http://localhost:8026

---

## Running Tests

```powershell
.\mvnw.cmd verify
```

Runs unit tests and full-stack integration tests using **Testcontainers** (requires Docker Desktop to be running).

---

## API Overview

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/v1/auth/register` | No | Create account |
| `POST` | `/api/v1/auth/login` | No | Authenticate and receive JWT |
| `GET` | `/api/v1/users/me` | Bearer JWT | Current operator profile |
| `GET` | `/api/v1/monitors` | Bearer JWT | List user monitors (paginated) |
| `POST` | `/api/v1/monitors` | Bearer JWT | Create monitor (SSRF-validated, max 20/user) |
| `PUT` | `/api/v1/monitors/{id}` | Bearer JWT | Update monitor configuration |
| `POST` | `/api/v1/monitors/{id}/pause` | Bearer JWT | Pause scheduled checks |
| `POST` | `/api/v1/monitors/{id}/resume` | Bearer JWT | Resume scheduled checks |
| `DELETE` | `/api/v1/monitors/{id}` | Bearer JWT | Delete monitor and cascaded history |
| `GET` | `/api/v1/monitors/{id}/results` | Bearer JWT | Paginated check results |
| `GET` | `/api/v1/monitors/{id}/uptime` | Bearer JWT | 24h / 7d / 30d uptime percentages |
| `GET` | `/api/v1/incidents` | Bearer JWT | List all incidents |
| `GET` | `/api/v1/monitors/{id}/incidents` | Bearer JWT | List incidents for a monitor |
| `GET` | `/api/v1/health` | No | Liveness check |
