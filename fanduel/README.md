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
For extension, run config sync:

```bash
npm run sync:extension-config
```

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
