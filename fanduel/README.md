# SportBet Odds Comparator

**This is the 10 May 2026 version (`ef0855d` on `main`), before SEO pages and Google Ads.**
The ads script line was removed. It runs as a sub-project of the BetBurger test tool: its pages are
served at https://sport.weienwong.online/fanduel/ (Vite `base: "/fanduel/"`), and its server is pm2
`start_hakan_fanduel_stake`. `npm run build:frontend` also packs the Chrome extension into
`frontend/dist/extension-pack/` for the Extension page. The newer version is on `main`.

Fixes made on top of that version (2026-12-02):
- `backend/src/server.js`: an API website that was never scraped is now fetched. Before, it was skipped
  forever, so Stake (API mode) never started.
- `backend/src/extractors/stake.js`: Stake markets use FanDuel's names (`Points`, `Points+Rebounds+Assists`,
  `Rebounds+Assists`), and "LA Clippers" is matched to "Los Angeles Clippers", so the same market can be compared.
- `backend/src/extractors/stake.js`: Stake's game total ("Total (Incl. Overtime)") is saved as FanDuel's
  `AlternateTotalPoints`, so every game can be compared, not only player bets.

Cleanup and fixes (2026-12-05):
- The server listens on 127.0.0.1 only. The pages reach it through the BetBurger server (`/fanduel-api`, behind
  its login); nginx makes only the extension's `POST /api/scrape` and `/api/health` public on api.weienwong.online.
- The WebSocket (port 4001) was removed. It never worked through nginx, and the dashboard reloads every 5 s.
- Fixed:
  - The Sportsbook table showed the comparison value under "BaselineTime" and the baseline time under
    "ComparisonValue".
  - The trend arrow showed 🔽 when nothing had changed.
  - The broken "Sync NBA fixtures" button was removed (the game list is fetched automatically).
  - `STAKE_ODDS_API_KEY` is now read.
  - A failing alert insert can no longer crash the server.
  - A crashed worker is replaced.
  - The extension finds the market list even if FanDuel changes its class names.
  - The popup's wait time text now says the real limit (30 s).
  - Log files older than `LOG_KEEP_DAYS` (14) are deleted, and the trace logs that made about 95% of the volume
    are gone.
- Removed unused code: functions with no callers, copied helpers (now in `extractors/common.js`), two unused
  Settings endpoints, `scripts/sync-extension-config.mjs` (it overwrote the production extension address) and
  `scripts/extract-fanduel-odds-to-csv.mjs`. The page readers give byte-identical output on 25 saved games.

## Tipico page: FanDuel vs Tipico by line (started 2026-12-05)

Page: `/fanduel/tipico`. The comparison endpoint (`GET /lines/compare?book=tipico`) shows
different full-game Player Points main lines only, matching game and player. Line diff is Tipico
minus FanDuel. Show only Over for a negative difference and only Under for a positive difference.
Both books must quote the selected side. Never substitute the opposite side. Equal lines are
excluded, but both posted prices are displayed regardless of the odds difference, even if zero.

- **FanDuel:** only the “Player Points” market is compared. A closed or truncated main market
  can't replace a complete snapshot. An incomplete optional market doesn't block a complete main.
- **Tipico:** the regular player Over/Under points market is tagged as `main`. Explicit alternate
  groups, milestones and combo markets are not main lines. If several unmarked thresholds exist for
  one player, they are retained as ambiguous, not chosen by price. Legacy `line` records mix market
  types and are excluded until the next page refresh supplies the new source tags.
- **Matching:** old query flags cannot enable other markets, calculated prices or equal thresholds.
  A missing side isn't synthesized. Conflicting active game IDs for the same teams are not mixed.
- **Storage:** new tables only, created on start: `line_games`, `line_odds` (current prices),
  `line_odds_history` and `line_mainline_history` (append-only, never deleted).
- **Opening line:** marked as the opening line only when the tool saw it appear on a game page it was already
  watching (within 15 minutes). Otherwise the page says "first recorded".
- **Active results:** a line counts only if it was on the latest complete page of its game, at most 10 minutes
  old. Started games are hidden (start time from Stake's API, which this server already polls).
- **Comparison rules:** `lines/compare.js`, pure functions.
- **Tipico:** collected by its own extension, `extension-tipico/` (separate from the FanDuel Sportsbook extension), which
  must run on a computer in Germany or Austria (Tipico blocks other countries, this server included). Every few
  minutes (`TIPICO_ROUND_MINUTES` in `lines/tipico.js`, sent to the extension) it opens the NBA list in a pinned tab,
  then each game page, and posts to `POST /lines/collect` on
  api.weienwong.online with the key `TIPICO_COLLECTOR_KEY` (fanduel/.env; written into the zip by
  `npm run pack:extension`, the copy in git stays empty).
  - List page: the games come from its JSON-LD (`lines/tipico.js` `parseTipicoGameList`).
  - Game page: the extension locates player markets. The server reads player points, double-doubles
    and triple-doubles. It converts a 25+ points milestone to Over 24.5. The external labels required
    for the German feed are kept in `backend/src/data/tipico-labels.json` and are not UI strings.
  - Tipico 1.4.0 reports games without a player section, empty player sections and pages with odds rows but
    no parsed prices separately. A page with no markets loaded counts as a load failure.
  - Tipico 1.5.0 also checks rendered labels in other market groups for a player name followed by a team
    in parentheses. Diagnostic messages report counts in English. The Tipico page shows the latest recorded
    player price time separately from the latest page check when no prices are active.

  - Tipico **1.6.0** uses a 30-second watchdog to repair missing alarms, a single active round with
    cancellation on Stop/Restart, and recovery after worker interruption, reconnect or ten minutes
    without a completed round. A page visit is bounded to 60 seconds and a failed visit gets one new
    collector tab, except for a No Service response. Only the extension's own pinned, inactive collector
    tab may be closed. A late player section has a separate eight-second discovery window.
  - Heartbeat and collection POSTs time out after 10 seconds per attempt. A network error, timeout or
    server failure gets one retry after one second; authorization failures and 429 are not retried.
    The popup shows progress, last error-free round and last prices. The admin card separates lost
    heartbeats, stale rounds, missing sections, parse failures and received prices. The server's existing
    latest-log field holds up to ten recent lines plus ten recent incidents (UTC), not an unlimited archive.
    Recovery requires Chrome to be running and able to execute extension events. A running extension
    cannot guarantee that the bookmaker has posted player prices.

After updating the packages, download the new ZIPs from the admin Extension page. Replace the files in each
existing unpacked extension folder, reload it at `chrome://extensions` and reload the open game tabs.
Check the reported extension versions and running status on the admin page.

## Remote control of the extensions (admin)

The admin starts and stops every extension from the Extension page (`/fanduel/extension`, admin only), and
chooses the FanDuel Sportsbook extension's main address (only addresses from Settings that the extension scrapes).
- Every 30 s each extension posts its state to `POST /ext/heartbeat` on api.weienwong.online, with the key
  `EXTENSION_CONTROL_KEY` (fanduel/.env, written into each zip by `npm run pack:extension`). The answer carries
  the admin's latest command; the extension carries it out once and reports its id back as done.
- Shared code: `extension-common/remote.js` (copied into each zip). Server: `backend/src/extensions/router.js`,
  table `ext_clients` (created on start). The admin routes (`/ext/clients…`) are reached only through the
  BetBurger server's login (`/fanduel-api/ext/…`, admin only).

Tests: `cd backend && npm test` (rules and page reader, no database) and `npm run test:db`
(saving and the API, against the separate database `sportbet_lines_test`; it refuses any database whose
name doesn't end in `_test`).

Monorepo with 3 parts:
- `backend`: Express + TimescaleDB + Worker Threads + WebSocket
- `frontend`: React + Vite dashboard/settings/alert pages
- `extension`: Chrome MV3 extension for periodic HTML scraping

## 1) Global Environment

Create root `.env` from `.env.example`:

```bash
cp .env.example .env
```

All services use this one file.

For frontend, Vite reads root `.env` (`envDir: ".."`).
The extension's server address is in `extension/config.js` (https://api.weienwong.online).

## 2) Install

```bash
npm install
```

## 3) Database

TimescaleDB must be installed in PostgreSQL.

```bash
npm --workspace backend run migrate
```

## 4) Run

Backend:

```bash
npm run dev:backend
```

Frontend:

```bash
npm run dev:frontend
```

Extension:
- Open `chrome://extensions`
- Enable Developer mode
- Load unpacked extension from `extension/`

## API Summary

- `POST /api/health`
  - req: `{ data: "<main website url>" }`
  - res: `{ data: "ok" }`

- `POST /api/scrape`
  - req: `{ type: "M"|"S", url, data, timestamp }`
  - res (M): `{ result, intervals: { scrapeInterval, refreshInterval }, urls: [] }`
  - res (S): `{ result }`

- `GET/POST/PUT/DELETE /setting`
- `GET /dashboard`
- `GET /alert`
