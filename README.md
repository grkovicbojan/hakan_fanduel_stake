# Odds Monitor

The signed-in home page at `/` lists the projects granted to the current account.
Each project has an independent URL and server-side permission. There is no default
BetBurger grant and loading the directory does not start client-side polling.

| Project | Page | Stored grant |
| --- | --- | --- |
| BetBurger API | `/betburger` | `betburger` |
| Sportsbook – FanDuel | `/sportsbook` | `fanduel-sportsbook` |
| Tipico – FanDuel · Phase 1 | `/tipico-phase-1` | `fanduel-tipico` |
| Tipico – FanDuel · Phase 2 | `/tipico-phase-2` | `fanduel-tipico-phase-2` |
| NBA Props – Performance Tracker | `/performance` | `nba-performance` |

**Users** (`/admin/users`): choose Edit, select any combination of the five project grants and
save. Phase 2 is opt-in, including for existing Phase 1 users. No data migration or
password reset is required. With no grants the user sees an empty directory.
**Phase 2 · Advanced model analysis** is a separate opt-in feature inside Phase 2. It requires the Phase 2 grant. The shared paper study is a separate project with no implicit grant from Phase 1, Phase 2, Premium or channel access. Only administrators change the study rules. See [Research and performance tracking](docs/collectors.md#nba-props-performance-tracker).

Channel permissions are separate from project grants. The remaining administrator pages are
**Telegram** (`/admin/telegram`) for personal, Internal, Premium and other group destinations,
**WhatsApp** (`/admin/whatsapp`) for inactive drafts, **Extensions** (`/admin/extensions`),
and **Notification History** (`/admin/notifications`) for delivery outcomes and safe retries.
See [notification setup](docs/collectors.md) for event and permission details. Sportsbook settings are also admin-only.
Previous FanDuel URLs redirect to their equivalents, preserving query strings.

## Sign in and manage sessions

Use the existing portal credentials at `/login`. The portal no longer accepts HTTP Basic
credentials. The server stores session digests in PostgreSQL, sets an HttpOnly, SameSite=Lax
cookie (Secure on HTTPS), and checks current project grants on every authenticated request.
A session lasts seven days by default (`SESSION_HOURS=168`, maximum 720 hours).
Use HTTPS for all non-local access. The extension intake continues to use its own credentials.

- **Log out** ends the current browser session, including its other tabs.
- Select your account in the header to open **Active sessions**. Log out another session
  or select **Log out all devices**. Device names are approximate browser labels.
- In **Users**, administrators can log out a user without changing their grants.
  A password reset or account deletion also ends that user's sessions.
- Phase 2 device alerts are tied to the session which enabled them. After signing in again,
  use **Alerts & rules → Enable push** to resume them. Revoking a session also closes
  its open event streams. Ordinary views recheck on focus and every 30 seconds.
- With no configured login, the loopback-only development mode has no account sessions.

## Structure

There is one Express backend and one React/Vite frontend, with matching project folders.
The existing PostgreSQL databases stay separate; no odds, history, accounts or grants
need to be copied or re-created.

```text
backend/src/
  server.js                   Entry point, route registration and lifecycle
  common/                     Authentication, accounts, config, DB pools, extension intake,
                              shared player markets, normalization and line history
  projects/
    betburger/                API poller, feeds, reports and spot checks
    sportsbook/               Stake / FanDuel jobs, workers, dashboard, settings and alerts
    tipico-phase-1/           Main-line matching and comparison endpoints
    tipico-phase-2/           Independent monitoring, alternative lines, push and evidence
    performance/              Paper entries, price history, grading and performance reporting
frontend/src/
  App.jsx                     One route map with lazy-loaded screens
  common/                     Navigation, directory, users, extensions, tables and HTTP client
  projects/
    betburger/
    sportsbook/
    tipico-phase-1/
    tipico-phase-2/
    performance/
shared/                       Project IDs, paths and pricing shared by both builds
extensions/                   FanDuel and Tipico Chrome collectors, shared controls and packager
```

## Setup

Use Node.js 22.13+ and npm, PostgreSQL with TimescaleDB for the collector database,
and Python 3 for extension packaging. From the repository root:

```bash
cp .env.example .env        # New installations only. Configure both DB connections and login.
npm run install:all
npm run migrate             # Initialize the collector DB; review the SQL before upgrading a legacy DB.
npm run build               # One Vite build plus private admin extension downloads.
npm start                   # One process: portal on 4100 and collector intake on 4000.
```

- The root .env sets DATABASE_URL (accounts and BetBurger), DB_* (collector database),
  ADMIN_USER and ADMIN_PASSWORD. A legacy installation may keep collector settings in
  backend/.env.collectors. Only collector-specific keys are read from that file; the
  root environment takes precedence. The older APP_PASSWORD mode is a shared admin
  password, not per-account access control.
- Serve the portal behind HTTPS. The portal verifies account permissions on every
  page and API request. The former /fanduel-api prefix is now routed in-process.
  The separate intake listener serves only the extension POST endpoints /api/health,
  /api/scrape, /lines/collect and /ext/heartbeat. Do not expose a second web UI.
- Run exactly one backend instance. On the existing host, the PM2 name
  `betburger-test` is retained for compatibility; it starts all five modules.
  Do not run the retired collector service alongside it. Web Push uses the same
  account service as the website, not a second login or a local HTTP callback.
- During development use `npm run dev:backend` and `npm run dev:frontend`. The Vite
  server proxies API requests to the authenticated backend. Use `npm run pack:extensions`
  to refresh private packages under backend/data/extension-pack. Never publish that
  directory: the administrator-only bundles include collector keys.
- For BetBurger development, MOCK_BETBURGER=1 uses a generated API and isolated mock
  schema. It does not put the other collectors into test mode.

## Tests

`npm test` runs unit tests and portal integration tests using TEST_DATABASE_URL
(database name ending in _test, disposable schemas). The collector DB tests use
a separate disposable DB_* connection: e.g. `DB_NAME=sportbet_lines_test npm run test:db`.
Those tests truncate their own tables and refuse database names not ending in _test.
Never use the operating databases for tests.

See the [BetBurger guide](docs/betburger.md) and [Sportsbook and Tipico guide](docs/collectors.md).
