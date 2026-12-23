# Sportsbook and Tipico

The [Odds Monitor portal](../README.md) serves Sportsbook and the two Tipico views
in the same backend and frontend as BetBurger. Source paths below are relative to
the repository root. The FanDuel and Tipico extensions keep their existing URLs and
do not need to be reinstalled for this reorganization.

Earlier fixes (2026-12-02):
- `backend/src/server.js`: an API website that was never scraped is now fetched. Before, it was skipped
  forever, so Stake (API mode) never started.
- `backend/src/projects/sportsbook/extractors/stake.js`: Stake markets use FanDuel's names (`Points`, `Points+Rebounds+Assists`,
  `Rebounds+Assists`), and "LA Clippers" is matched to "Los Angeles Clippers", so the same market can be compared.
- `backend/src/projects/sportsbook/extractors/stake.js`: Stake's game total ("Total (Incl. Overtime)") is saved as FanDuel's
  `AlternateTotalPoints`, so every game can be compared, not only player bets.

Cleanup and fixes (2026-12-05):
- The server listens on 127.0.0.1 only. The pages reach it through the portal gateway (`/fanduel-api`, behind
  its login). The separate intake port accepts extension requests only.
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

## FanDuel / Tipico versions

The local Git tag `phase-1` pins the original checkout at `03bc0c4`. The existing route and
comparison endpoint retain their Phase 1 rules. Phase 2 is an additional route at
`/tipico-phase-2`, with a separate `fanduel-tipico-phase-2` permission. The original
`fanduel-tipico` grant only allows Phase 1. Both use the authenticated portal gateway.
Web Push verifies recipient access directly with the account store before delivery. Phase 2 tables use the
`p2_` prefix and are created on server startup. Run one FanDuel ingestion process: the
post-commit event stream and refresh queue are process-local.

### Phase 2 acceptance notes

1. Each result tracks first detection, current continuous availability and last change. New or changed rows are highlighted for five minutes. Clocks start when Phase 2 detects the result, not when a bookmaker first published it.
2. Default order is newest update first. Initial detection, start, absolute line and price gaps and signed EV can also be sorted in either direction. The history dialog shows every threshold chronologically.
3. An actual same-side FanDuel ALT at the Tipico main threshold gets its own row. The original different-main comparison stays in the feed.
4. Comparisons retains the Phase 1 direction rule, adds better-priced identical mains and never applies an odds-gap threshold. All main lines also shows unmatched prices and both sides. Conflicting fixtures are not paired.
5. The screen stacks prices below lines and uses cards on phones. Check the original route and the new one at desktop and narrow mobile widths.
6. Adjusted odds are actual FanDuel prices multiplied once by 1.07. Model fair prices are not adjusted again.
7. In **Alerts & rules**, an administrator must verify matching NBA Player Points settlement before EV is published. Uncheck if either book changes its rules. EV is (Tipico / adjusted price − 1) × 100 without intermediate rounding. Different thresholds never receive EV. EV is estimated, not guaranteed.
8. The experimental model uses at least three monotone full-game milestone prices. It interpolates adjusted survival probabilities in logit space or uses an exact milestone, with strict neighbors no more than ten points apart. It complements the probability for Under. No extrapolation, no whole-number push lines. The displayed sensitivity range comes from the two neighboring milestones, not a confidence interval. Predictions are stored and matched against subsequently observed ALT prices, even after Tipico withdraws. Check errors in Details. For future AI review, compare a versioned read-only plausibility classifier on anonymized curves against held-out later quotes by player/game, separately for Over and Under. Do not send user data or screenshots, replace posted prices, or use unvalidated model output as a betting signal. No external AI service is called.
9. Hiding is per account. Manual restoration and automatic restoration after a detected line or odds change do not stop monitoring.
10. Phase 2 opens FanDuel's Player Points tab with a game-bound player, market, threshold and side in the URL fragment. The site may change tabs or remove the fragment. The original game URL remains available. See the player finder below.
11. Phase 2 reads the shared ledger only up to the earlier of scheduled tip-off or observed live status. The legacy ledger is untouched. FanDuel extension 1.3.0 forwards a recognized live scoreboard even without an open market. The schedule is a fallback, not proof of actual tip-off; a delayed start may be excluded early and an early start needs a visible live marker. Historical games without any reliable cutoff or Phase 2 observation are not inferred to be pre-match.
12. Every detected FanDuel threshold change, including reversals, is recorded at ingestion and sent independently of comparison matching. The stream refreshes open pages; history remains available for completed games. No collector can recover unseen moves between snapshots.
13. Enable Web Push per browser in **Alerts & rules**. Six categories: movement, new, odds, line, alt, restored. VAPID keys are generated once and persisted privately. Delivery depends on browser permission, connection and push provider. No subscription is needed for history.
14. Internal Telegram: use **Users → Telegram** next to an account or **Users → My Telegram** for the administrator. Enter a BotFather token and a chat ID. For a private chat the recipient must start the bot first. For a group, add the bot and allow it to post. For a new bot, **Find chat ID** provides a command to send in the target chat. **Check chat ID** looks only for that command in recent pending updates, without acknowledging updates. Enter the ID manually when using a webhook or another consumer. Save, then confirm **Send test** for one test message. Automatic alerts are off by default; select events and enable them separately. Tokens are never shown again. An empty token field keeps the existing one; **Remove settings** deletes the destination.
    - These rules apply only to Phase 2 and are independent of device push and browser sessions. A regular account needs a password and Phase 2 access. Revoking access pauses delivery; deleting the user deletes the destination. The administrator can explicitly share to **my bot**; other users' chats are not manual share targets.
    - Back up the private server key `backend/data/telegram.key` securely and separately from the database. It is created on first save. Never place this file or tokens in a frontend build or extension package.
    - Existing shared internal channels can still use P2_INTERNAL_BOT_TOKEN, P2_INTERNAL_CHAT_ID and P2_INTERNAL_EVENTS in the server environment. Comma-separated categories opt in; empty lists disable automatic delivery. Restart the server after changing environment settings, not after editing a user.
15. Premium distribution has separate P2_PREMIUM_* settings. Use separate bots and private groups with controlled membership. Only administrators can share manually. Private restoration events and model-only rows are not broadcast automatically. Media is never sent automatically.
16. On a smartphone, open Details and attach an original PNG/JPEG screenshot. Confirm the local capture time, game or open slip and quoted price. No desktop capture, no automatic control of other apps.
17. Use the phone's native screen recorder for scrolling and the actual process, then import MP4, MOV or WebM (up to 500 MiB per file). Private originals are linked to a quote snapshot. The browser uploads 768 KiB chunks and can retry interrupted transfers while the dialog stays open. Completed files stream from storage; legacy originals remain readable. Telegram bot sharing is limited to 50 MB separately. SHA-256 identifies stored bytes, not the origin or authenticity of an uploaded file. Device detection and owner confirmation are not hardware attestation. Share only after checking the original for personal information.
18. Evidence ingestion has no wager, account login or device-control interface. Any future execution adapter needs separate legal and sportsbook terms review, isolated credentials, explicit per-action authorization, limits and audit logging. No such adapter is enabled or implemented.

Tests: `backend/test/phase2.test.js` and `backend/test/db/phase2.db.test.js` cover the engine,
private storage and mocked notifications. Use an isolated disposable PostgreSQL database
whose name ends in `_test` for database tests. The root gateway tests use a separate
TEST_DATABASE_URL. Do not run these tests on the operational database.

### Player finder and phone evidence

- Open Details to see the exact source: MAIN is Player Points, ALT is the named player's Alt Points market. A model estimate is not a FanDuel offer; only its reference main is linked. All FanDuel lines lists the latest active main and alternate prices for that game and player, never milestones. Prices appear in decimal and American format.
- On desktop Chrome, install FanDuel 1.4.1 or later in the Chrome profile that opens the link and reload the portal. Check the finder version in Details. The helper reads the target before the market page can remove the link fragment. The finder only runs on tagged links. It opens the tab and matching accordion, repeats Show more, and scrolls to an exact matching selection without clicking any price. On iPhone, use Details → Automatic player search → Setup to create a Safari webpage shortcut once. Run it from Safari's Share sheet after opening the link. The shortcut and Chrome content script use the same local source, with no server requests.
- Without a helper, the link requests the tab and uses browser text navigation for already visible content. Browser and native app support varies. Use Copy player name and the named market if the sportsbook does not preserve the link. Never substitute a milestone or an opposite side.
- Verify the actual posted quote before capturing. Let the temporary finder message disappear. Game is an event page; Open bet slip is the selection summary before a wager is placed. Use the phone's native screenshot control, then return to Details → Original file → Store original. The website cannot take screenshots of a different app.

### Deferred: automatic video compression (Phase 2, item 17)

Deferred on 2026-12-23. Keep the current 500 MiB upload limit and unaltered originals.
No compression or higher upload limit has been approved.

When revisiting, compare browser compression before upload on iPhone and Android
with accepting larger originals on the server and using FFmpeg to create a separate
sharing copy. The proposed 2 GiB intake limit and 45 MiB Telegram target are options,
not requirements. Check upload time, phone memory use, storage cost and readability
of player names, lines and odds. Never label a compressed copy as the original.

## Phase 1: FanDuel vs Tipico by line (started 2026-12-05)

Page: `/tipico-phase-1`. The comparison endpoint (`GET /lines/compare?book=tipico`) shows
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
- **Tipico:** collected by its own extension, `extensions/tipico/` (separate from the FanDuel Sportsbook extension), which
  must run on a computer in Germany or Austria (Tipico blocks other countries, this server included). Every few
  minutes (`TIPICO_ROUND_MINUTES` in `lines/tipico.js`, sent to the extension) it opens the NBA list in a pinned tab,
  then each game page, and posts to `POST /lines/collect` on
  api.weienwong.online with the key `TIPICO_COLLECTOR_KEY` (.env; written into the zip by
  `npm run pack:extensions`, the copy in git stays empty).
  - List page: the games come from its JSON-LD (`lines/tipico.js` `parseTipicoGameList`).
  - Game page: the extension locates player markets. The server reads player points, double-doubles
    and triple-doubles. It converts a 25+ points milestone to Over 24.5. The external labels required
    for the German feed are kept in `backend/src/common/data/tipico-labels.json` and are not UI strings.
  - Tipico 1.4.0 reports games without a player section, empty player sections and pages with odds rows but
    no parsed prices separately. A page with no markets loaded counts as a load failure.
  - Tipico 1.5.0 also checks rendered labels in other market groups for a player name followed by a team
    in parentheses. Diagnostic messages report counts in English. The Tipico page shows the latest recorded
    player price time separately from the latest page check when no prices are active.

  - Tipico **1.7.0** looks for market controls even when every group starts closed.
    It opens the player category despite preview prices, checks secondary groups,
    expands relevant nested controls and retries additional rows. It scrolls to
    the last rendered row, waits for the market structure to settle and keeps
    player snapshots across mutually exclusive accordions. It excludes odds
    buttons and never submits a selection. The game scan has a 25-second budget.
    The popup and **Extensions → Show log** report opening counts, point players
    before expansion and after parsing, saved prices and held snapshots.
    An incomplete scan cannot advance the price timestamp or mark players gone.
    For a smaller main roster, the server waits for another complete matching
    player/side set 1–12 minutes later; immediate network retries do not count.
    The previous snapshot still expires normally after ten minutes.
  - Tipico **1.6.0** uses a 30-second watchdog to repair missing alarms, a single active round with
    cancellation on Stop/Restart, and recovery after worker interruption, reconnect or ten minutes
    without a completed round. A page visit is bounded to 60 seconds and a failed visit gets one new
    collector tab, except for a No Service response. Only the extension's own pinned, inactive collector
    tab may be closed. A late player section has a separate eight-second discovery window.
  - Heartbeat and collection POSTs time out after 10 seconds per attempt. A network error, timeout or
    server failure gets one retry after one second; authorization failures and 429 are not retried.
    The popup shows progress, last error-free round and last prices. The admin card separates lost
    heartbeats, stale rounds, missing sections, parse failures and received prices. The server's existing
    latest-log field holds at most 20 entries (UTC), including recent incidents.
    Recovery requires Chrome to be running and able to execute extension events. A running extension
    cannot guarantee that the bookmaker has posted player prices.

After updating the packages, download the new ZIPs from the admin Extension page. Replace the files in each
existing unpacked extension folder, reload it at `chrome://extensions` and reload the open game tabs.
Check the reported extension versions and running status on the admin page.

## Remote control of the extensions (admin)

The admin starts and stops every extension from the Extension page (`/admin/extensions`, admin only), and
chooses the FanDuel Sportsbook extension's main address (only addresses from Settings that the extension scrapes).
- Every 30 s each extension posts its state to `POST /ext/heartbeat` on api.weienwong.online, with the key
  `EXTENSION_CONTROL_KEY` (.env, written into each zip by `npm run pack:extensions`). The answer carries
  the admin's latest command; the extension carries it out once and reports its id back as done.
- Shared code: `extensions/common/remote.js` (copied into each zip). Server: `backend/src/common/extensions/router.js`,
  table `ext_clients` (created on start). The admin routes (`/ext/clients…`) are reached only through the
  portal login (`/fanduel-api/ext/…`, admin only).
