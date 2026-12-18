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

Page: `/fanduel/tipico`. Code: `backend/src/lines/`. The comparison includes player points (main and alt lines),
Double Double and Triple Double, calculated opposite odds (× 1.07) and FanDuel's main-line history.
The page opens with **Same line only** and **Absolute odds difference ≥ 0.10** checked.
The odds filter compares the unrounded difference (Tipico minus FanDuel) in either direction.
It keeps −0.10 and +0.10, but hides −0.09, 0 and +0.09. Uncheck it to see every price matching
the other filters, without fetching a new snapshot. Uncheck **Same line only** as well to include
different lines (both better and worse) and Double/Triple Double.

The page requests `GET /lines/compare?book=tipico&allLines=1` so the API returns both price directions.
Clients omitting `allLines` keep the previous comparison rules. The two Player Points filters are independent:
- **Same line only** (`sameLineOnly=1`): match the same player, side and points threshold, even when Tipico's
  odds are equal or lower. Select “Same line, higher odds” to narrow these results.
- **FanDuel main line only** (`mainLineOnly=1`): use only posted FanDuel Player Points prices, before alternative
  or milestone offers can replace them. No calculated opposite side. With both boxes checked, compare only the
  actual main line with the matching Tipico line.

- **FanDuel:** every NBA game page the extension sends to `/api/scrape` is also read by
  `lines/fanduelProps.js` ("Player Points", "<Player> - Alt Points", "Player Double Double",
  "Player Triple Double"). The old tables and the old comparison are not changed.
  Full-game "25+ Points" offers are stored separately as `milestone` (Over 24.5). If the same price selection
  is also offered as a main or alternative line, the comparison uses the best price. Quarter markets are excluded.
  Sportsbook 1.2.0 rechecks the market list after opening it and clicks late "Show more" controls. If a supported
  section is still closed or truncated, the backend skips the player snapshot. Earlier prices keep their original
  timestamps and expire normally after 10 minutes.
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
