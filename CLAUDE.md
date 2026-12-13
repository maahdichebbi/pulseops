# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

PulseOps is an HTTP/HTTPS endpoint monitoring platform: users register URLs, a scheduler probes them, results are stored, incidents open/resolve based on consecutive failures, and email alerts go out. Spring Boot 4 (Java 21) + PostgreSQL 16 + Flyway backend, React 19 + TypeScript + Vite frontend. It is a portfolio project by a student targeting Cloud/DevOps roles.

### How to work with the owner (from `docs/PROJECT_CONTEXT.md`)
- Act as a senior engineer/mentor: explain design decisions **before** implementing, challenge bad ideas, and explain important code so the owner can defend it in an interview.
- Don't overengineer; prefer small incremental changes over module rewrites.
- Run the tests (or say how to run them) — never assume code works.
- Proactively flag security and reliability risks.
- Don't move to the next phase/milestone without the owner's approval.

Further design docs: `docs/01-mvp-spec.md`, `docs/02-database-design.md`, `docs/03-api-design.md`, `docs/progress-report.md`.

## Commands

Backend (Maven wrapper; the dev machine is Windows, so `mvnw.cmd` / `run-local.ps1` are used there; `./mvnw` works on Linux/CI):

```bash
./mvnw verify                                   # all tests (unit + Testcontainers integration); needs Docker running
./mvnw test -Dtest=IncidentServiceTest          # single test class
./mvnw test -Dtest=SsrfValidatorTest#methodName # single test method
./mvnw spring-boot:run -Dspring-boot.run.profiles=local   # run API on :8080
```

- `run-local.ps1` calls the wrapper-downloaded `mvn.cmd` directly to avoid `mvnw.cmd` batch quirks: `.\run-local.ps1 spring-boot:run "-Dspring-boot.run.profiles=local"`.
- `mvn-run.bat` wraps `mvnw.cmd` with Windows Docker-pipe / Testcontainers env vars (Ryuk disabled) for running tests on Windows.
- Outside the `local`/`test` profiles, `JWT_SECRET` (≥32 chars) must be set or startup fails. CI uses a dummy one.

Frontend (`frontend/`):

```bash
npm --prefix frontend run dev     # Vite on :5173, proxies /api -> http://localhost:8080
npm --prefix frontend run lint    # oxlint
npm --prefix frontend run build   # tsc -b && vite build (this is the type check)
```

There are no frontend tests.

Local infra:

```bash
cp .env.example .env
docker compose up -d postgres mailpit     # dev mode: DB + SMTP catcher only
docker compose up -d --build              # full stack: web :3001, API :8080, Mailpit UI :8026
```

CI (`.github/workflows/ci.yml`) runs `./mvnw verify` and frontend `lint` + `build` on every push; pushes to `master`/`main` also build/push Docker images to Docker Hub and deploy `docker-compose.prod.yml` to an Azure VM over SSH (Caddy for TLS → Nginx serving the SPA and proxying `/api` → Spring Boot).

## Backend architecture

Package-by-feature under `src/main/java/com/pulseops/`: `auth`, `user`, `monitor`, `incident`, `config`, `exception`, `health`. It's a modular monolith; the scheduler runs in the same process as the API.

**Schema is owned by Flyway** (`src/main/resources/db/migration/V*__*.sql`), and Hibernate runs with `ddl-auto: validate`. Any entity change needs a new migration file; never edit an applied one. `open-in-view` is disabled, so lazy loading outside service transactions will fail.

**Check pipeline** (`monitor/MonitorScheduler`) is the core piece and spans several classes:
1. `tick()` every 10s → `claimDueMonitors()` uses `MonitorRepository.findClaimCandidates` (native `FOR UPDATE SKIP LOCKED`) to claim IDLE-and-due monitors **plus RUNNING monitors whose lease (`claimed_until`, 90s) expired**, which is how a crashed worker is recovered. Claimed rows get `check_status=RUNNING` + `claim_token`.
2. Checks run on a bounded 10-thread pool via `HttpCheckExecutor`, which disables automatic redirects and follows them manually (max 5) so `SsrfValidator` can validate the resolved IPs of **every hop** (blocks loopback/private/link-local/multicast/IPv4-mapped IPv6, which also covers DNS rebinding).
3. `runCheck()` → `complete()`: in one `TransactionTemplate` transaction (programmatic, because `@Transactional` is ignored on self-invocation), it saves the `CheckResult` and calls `MonitorRepository.releaseWithResult`, a native UPDATE guarded by `WHERE claim_token = :token` that writes the snapshot (`lastStatus`, `lastResponseMs`, `consecutive_failures` computed in SQL), clears the lease and sets `next_check_at`. If the token no longer matches (lease expired and another worker re-claimed it, or the monitor was paused/edited mid-check), the stale result is discarded instead of overwriting newer state. **Never `save()` a claimed `Monitor` entity back**: always write through the token-guarded `@Modifying` queries (`claimById`, `releaseWithResult`, `release`, `backfillGeo`).
   Incident handling runs **after** that commit, and GeoIP backfill runs outside any transaction; their failures can't block the lease release (`releaseQuietly` is the fallback).
4. `IncidentService`: opens an incident when `consecutiveFailures >= failureThreshold`, resolves on any single success. At most one OPEN incident per monitor (app check + DB unique index). `NotificationService` sends SMTP mail with retries and writes `notification_log`.

On-demand "Check now" (`MonitorService.checkNow`, `POST /monitors/{id}/check`) returns 404 for unknown/foreign monitors, then claims the row via `claimForImmediateCheck`; if a check is already running it throws `CheckInProgressException` (409). The HTTP call itself runs outside any transaction. Keep slow network I/O out of transactions.

`HttpCheckExecutor` enforces **one overall deadline** across all redirect hops (each hop gets the remaining time) and reads the body as a stream it closes immediately: `BodyHandlers.discarding()` would wait for the whole body, and the JDK request timeout only covers headers.

Other pieces:
- `CheckResultPurgeJob` enforces 30-day result retention. `GeoIpService` resolves target location via ip-api.com (used by the frontend globe), and the scheduler backfills it for older monitors.
- Auth is stateless HS256 JWT (`JwtAuthenticationFilter`, `SecurityConfig`). Only register/login and `/api/v1/health` are public. `LoginRateLimiter` is a per-IP sliding window (429). Monitor quota is 20 per user.
- Client IP: production runs Caddy → Nginx → Spring. `server.forward-headers-strategy: native` makes Tomcat's `RemoteIpValve` read `X-Forwarded-For` right to left, trusting only internal (Docker-network) proxies, so `request.getRemoteAddr()` is the real client and a forged leftmost XFF can't dodge the rate limiter. Don't switch this to `framework` or read XFF by hand.
- Ownership: services look up by `findByIdAndUserId` and return **404, not 403**, for other users' resources. Keep that convention.
- Errors are mapped centrally in `exception/GlobalExceptionHandler` to `ApiError`. Add a custom exception + handler instead of returning ad-hoc error bodies.
- `config/DemoSeeder` seeds `demo@pulseops.dev` with sample monitors/incidents on startup (live-demo "Explore" button).

Feature flags (all default on, all turned off in `src/test/resources/application-test.yml`): `app.scheduling.enabled`, `app.demo.enabled`, `app.rate-limit.login.enabled`.

## Tests

Integration tests are `@SpringBootTest` + `@ActiveProfiles("test")` + `@Testcontainers`. Each class declares its own `PostgreSQLContainer("postgres:16-alpine")` and wires it via `@DynamicPropertySource` (no shared base class). Scheduling is disabled in tests, so scheduler/incident behavior is exercised by calling services directly. Unit tests use Mockito.

## Frontend architecture

Small SPA with no router or state library; the only UI dependency beyond React is `lucide-react` (icons). `src/api/client.ts` wraps `fetch`, stores the JWT in `localStorage` (`pulseops_token`), throws `ApiRequestError` with field errors, and dispatches `SESSION_EXPIRED_EVENT` on a 401 so `App` can return to the login screen with a notice. `src/api/types.ts` mirrors backend DTOs, so keep it in sync with backend response records.

- `App.tsx` owns data loading and polling (15s visible / 60s hidden tab, a `setTimeout` chain with a generation counter so logout or re-login never leaves a duplicate loop), connection-lost state, the dynamic favicon/title, and switches between `AuthForm`, `MonitorDashboard` (+ `GlobalGlobe`), `MonitorDetail` and `IncidentsView`.
- Shared UI: `FeedbackProvider` (`useFeedback()`: toasts + a styled `confirm()` dialog), `Tooltip` (portal-based themed tooltip, use instead of `title=`), `SelectMenu` (themed listbox replacing native `<select>`), `EmptyState`, `StatusBadge`, `MonitorFormModal` (add/edit, used by the list and the detail page), `ErrorBoundary` (whole app, and around the globe with `fallback={null}`).
- Monitor actions with their toasts live in `components/feedback-actions.ts` (`checkNowWithFeedback`, `toggleMonitorWithFeedback`, `deleteMonitorWithFeedback`); reuse them rather than calling `monitorsApi` + `toast` ad hoc. Error text from the backend goes through `utils/format.ts#humanizeCheckError` (raw text in a tooltip).
- `MonitorDetail` derives "Up/Down for…", avg/p95 latency and MTTR client-side from the latest 100 results + 20 incidents; `ResponseChart` is a hand-drawn SVG chart (time-based x, failures as markers, line broken across them).
- `GlobalGlobe` draws on `<canvas>` in a `requestAnimationFrame` loop with all per-frame state in refs (no React re-render per frame). `utils/globe.ts` holds the hand-written orthographic projection (same convention as d3's `rotate`), lifted great-circle arcs, and the land-dot grid built once by rasterising `world-atlas` to an offscreen canvas. `ServerMap` (detail page) is a static d3 Mercator SVG. The probe location is `utils/geo.ts#PROBE_COORDS`.
- All motion respects `prefers-reduced-motion` (`utils/motion.ts` + a global CSS block).
- Styling is one stylesheet, `App.css`, with design tokens in `:root` (`--control-h`, `--radius-control`, `--accent`…). Status colors (`--up/--down/--degraded`) are reserved for status.
- `oxlint` warns on `react/only-export-components`: keep non-component helpers in `utils/` or a `.ts` file, not in a component file.

In production, Nginx (`frontend/nginx.conf`) serves the build and proxies `/api`. It gzips, sends `Cache-Control: no-cache` for `index.html` and a 1-year cache for fingerprinted `/assets/`, and owns the security headers (it hides Spring's duplicates on `/api`). Security headers are declared once at server level: adding `add_header` inside a location would drop them there.

**Lockfile caveat:** running `npm install` on Windows can prune optional platform packages (`@emnapi/*`) from `package-lock.json`, which then breaks `npm ci` in the Docker build. Add dependencies from Linux (e.g. `docker run --rm -v "$PWD":/app -w /app node:24-alpine npm install <pkg> --package-lock-only`) and verify with `docker build frontend`.
