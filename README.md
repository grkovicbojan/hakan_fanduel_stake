# BetBurger API test

A tool for the test phase (milestones M1–M3). It answers one question with measurements:
can the BetBurger API reliably deliver the opportunities where Betano/Stoiximan beats Pinnacle?

It polls BetBurger's API, keeps every response as evidence, and reports:

- **Delivery completeness**: did each search receive everything BetBurger had for the filter? The API has no page
  parameter and returns at most 30 results per request. When a page comes back full, the tool asks again with
  `excluded_bets[]`, and uses BetBurger's own `totalByFilter` (surebets) to tell whether anything was left.
- **Timing**: API response time; how old an opportunity was when first received (from BetBurger's `created_at`); how
  long opportunities last; how many were seen in a single request only.
- **Reliability**: success rate, errors by type (401/402/429/5xx/timeouts), gaps, duplicates, invalid records, and
  a check of each surebet's and valuebet's percent against its own odds.
- **Spot checks**: a person compares Pinnacle (or Sportmarket) with Betano/Stoiximan on the websites. The tool
  computes Pinnacle's fair price and records whether BetBurger showed the opportunity. This gives an estimated miss rate.

What it cannot do: prove that BetBurger receives 100% of Pinnacle's odds. That needs Pinnacle's own data feed
(the optional M7). The report says so rather than estimating.

The old SportBet code (FanDuel/Stake scraper) is on the `main` branch. This tool lives on the `betburger-test` branch.

## Requirements

- Node.js 22.13 or newer.
- PostgreSQL, with a login and two databases for the tool (`betburger`, and `betburger_test` for `npm test`); see `.env.example`.
- A BetBurger account with API access, an API token (My Account → API), and filters made in BetBurger's Multifilters.

## Setup

```bash
cp .env.example .env          # then edit it
npm run install:all
npm run build                 # builds the web UI into frontend/dist
npm start                     # http://127.0.0.1:4100
```

Try it first without BetBurger: set `MOCK_BETBURGER=1` in `.env`. All data then comes from a built-in fake API,
the UI shows a "MOCK MODE" banner, every name says "Mock", and it uses its own database schema (`mock`).

To keep it running: `pm2 start npm --name betburger-test -- start` (from this folder).

To open it from another computer, either use an SSH tunnel (`ssh -L 4100:127.0.0.1:4100 server`) or put it
behind nginx with HTTPS and set `ADMIN_USER` and `ADMIN_PASSWORD` (the browser asks for both). The older
`APP_PASSWORD` (any user name) is used only when those two are not set. The server refuses to listen on a
public address without a login.

## Running the test

1. On betburger.com, create the filters:
   - **Valuebets V2**: Reference Odds = Pinnacle (no-vig); bookmaker = the client's Betano or Stoiximan. One filter for prematch, one for live.
   - **Surebets**: Pinnacle with Betano/Stoiximan. Prematch and live.
2. In the tool: **Settings** → enter each filter ID, enable the feeds, and set the request budget.
   - Use 800/hour (Prematch plan) or 2,000/hour (Live plan), from BetBurger's terms 2.13, unless BetBurger confirms
     another limit in writing. Exceeding it can get the account blocked with no refund.
3. **Status** → paste the API token, then **Start polling**.
   - The token changes with every BetBurger session. If the banner says the token was rejected, paste the new one.
4. Over the 7 days, do spot checks on the **Spot checks** page, at different times and in different sports, prematch and live.
5. **Report** → choose the period, read the numbers, and download the JSON/CSV files for the written report.
   "How each number is measured" in the report lists every definition.

BetBurger's terms allow API data for the account holder's own use only. Don't pass raw data to anyone else without
BetBurger's written permission.

## Layout

```
backend/   Express API, poller, PostgreSQL storage, mock BetBurger
  src/db.js          tables (created on start) and query helpers
  src/poller.js      polling, follow-ups, completeness, error handling
  src/budget.js      request and result limits
  src/normalize.js   BetBurger response → opportunity (per the public OpenAPI spec)
  src/report.js      metrics and their definitions
  src/mock.js        fake BetBurger API for trying the tool
  src/data/betburger-entities.json   bookmaker/sport/market names (npm --prefix backend run update-entities)
  test/              npm test
frontend/  React UI (Vite)
fanduel/   the old SportBet (FanDuel/Stake) project, a separate app; see below
```

## FanDuel project (`fanduel/`)

The old SportBet project, as it was on 10 May 2026 (`ef0855d` on `main`, before SEO pages and Google
Ads; the ads line is removed). It has no login. The BetBurger server shows its pages at `/fanduel/`
(behind the same password). The menu "Fanduel Comparing" links to its two pages: **Sportsbook**
(`/fanduel/`, FanDuel vs Stake) and **Tipico** (`/fanduel/tipico`, FanDuel vs Tipico by line). Its own server is pm2
`start_hakan_fanduel_stake` (ports 4000/4001, reached as https://api.weienwong.online). It has its own
`fanduel/.env` and uses the `sportbet` database.

```bash
cd fanduel
npm ci
npm run build:frontend      # pages + the extension download (menu: Extension)
pm2 restart start_hakan_fanduel_stake
```

The API reference is public: https://rest-api-pr.betburger.com/v3/api-docs (prematch) and
https://rest-api-lv.betburger.com/v3/api-docs (live).
