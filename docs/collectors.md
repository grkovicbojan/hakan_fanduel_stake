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

### Input validation and start times

- Phase 1 and Phase 2 share the normalized fixture matcher. A team pairing must be unambiguous, published start times must be within one hour and player aliases must be unique in both directions. A live marker closes the fixture. No ordinary line-gap or odds-gap filter is applied.
- NBA main-line values of 60 or more are a review trigger, not a replacement formula. An unusually high Tipico line requires a fresh, unique FanDuel reference for the same matchup and player within a factor of two. If it fails, quarantine both sides of that player, not the other players. The source label, observed prices, comparison line and time are retained in line_reviews for investigation. Never guess the missing decimal or rewrite old observations. Both comparison paths also reject extreme conflicts on read.
- The optional ESPN public NBA scoreboard supplements bookmaker status near tip-off (NBA_SCOREBOARD=0 disables it). Use only a unique matching team pair, New York calendar day and start within one hour. Scheduled and live signals are not price retrievals. A stale, missing or ambiguous feed cannot extend a deadline. The short pre-game lease is renewed from current observations. A live/finished signal stops collection; a verified opening jump-ball wall clock can tighten the history boundary. It cannot recover missed quotes. No monitoring on mock servers.
- Sportsbook uses only active numeric markets and decimal prices above one. Full snapshot timestamps follow the source, not the worker execution time. A withdrawn category, changed odds, expired event or missing matchup is not a current dashboard comparison. The FanDuel collection list remains independent of Stake.
- Details includes separate, filterable MAIN, ALT, milestone, double-double and triple-double histories. Player watches can opt into these markets individually. A favorited line moving or disappearing notifies only subscribed owners. Replacing its main comparison with the same bet's ALT is not a withdrawal.
- Accuracy includes a historical replay using only observations at or before each recorded prediction and one prediction per later quote. Compare absolute error on the same observations, split by model and side. It is not a live validation of unobserved markets.

### Phase 2 Model Comparison (research only)

Open **Model Comparison** or `/tipico-phase-2?view=models`. This is a blinded same-time test, not the **Accuracy** replay against later prices. No estimates from this tab feed the live board or notifications. Only Phase 2 viewers can read it. The first visit after an hour refreshes a private, compressed snapshot in `backend/data/experiments`; administrators can use **Run again**. A worker uses one read-only, repeatable-read transaction and replaces the snapshot atomically. An unsuccessful rebuild does not overwrite the previous result.

- Use pre-match NBA Player Points. Withhold both sides of the ALT. Require both MAIN sides and the entire open milestone ladder at the same FanDuel timestamp as the benchmark. Skip thresholds already priced by MAIN or an equivalent milestone. Never interpolate integer push lines or extrapolate. Counting the same fixture, player, market and threshold twice does not advance the 1,000-line goal.
- Compare one observation per selection (including side), preferring four surrounding milestones, then matching Tipico coverage, then the earliest timestamp. Benchmarks are posted ALT decimal odds multiplied by 1.07. **Current** calls production logit interpolation. **Local** takes the two nearest milestones on each side; **Complete** takes all. Both fit a quadratic in logit space with the normalized MAIN and weights of 1 / (1 + absolute distance). No ALT odds are fitted.
- Overall and grouped errors use the common sample, not each model's easiest cases. Inspect insufficient inputs under **Coverage**. **Under proxy** complements adjusted Over probabilities; it is never a posted Under test. Only a matching, unambiguous Tipico MAIN from the same game, side and threshold, checked at or before the observation and less than ten minutes old, qualifies for Value scoring. The experiment cutoff affects only diagnostic counts. **Export CSV** exports the filtered observation set, including timestamps, inputs, benchmark and errors.

**Users → Edit → Phase 2 · Advanced model analysis** unlocks the expanded analysis separately. Existing Phase 2 grants retain the original points-only experiment. Advanced controls persist the experimental margin and boundaries per account in this browser, independently of the production engine. The error histogram, paired Tipico benchmark (fixed +2% signal test), market/date filters and outlier flags all use the same eligible observations. A flag is a review prompt, not a proven cause. A zero-size category has no measured accuracy. FanDuel 1.6.0 rotates a single temporary inactive research tab for player rebounds, assists and combos. Only explicitly recognized full-game markets are parsed. The existing Tipico extension sends the expanded groups, including any supported additional markets actually offered.

### NBA Props Performance Tracker

- **Users → Edit → NBA Props – Performance Tracker** grants access to the shared study and manual recording. It is not a separate study per user. Access is checked on the HTML route and every API request. Track Bet in Phase 2 requires both project grants. The tracker is also usable by itself. No sportsbook orders, messages, payments or account credentials are involved.
- Live recording uses eligible pre-game prices. A separately labeled historical import can add qualifying entries from games before the first live entry. A global study row lock and unique FanDuel event/player constraint enforce the 100,000-entry cap and one entry per player per game, across markets, sides, manual clicks and restarts. At a simultaneous first trigger the highest qualifying Value wins (stable selection ID breaks ties). The automatic selection must persist for one second. Manual tracking revalidates the selected price and can include below-minimum entries.
- Admin defaults: minimum +2%, margin 7%, one simulated unit, all supported full-game markets, sources and sides. A setting change does not reprice entries. Filters use UTC entry dates; ranges include the lower bound and have an unbounded final interval. The original Tipico price, line, direction, market and entry margin stay fixed. History follows subsequent price and MAIN changes even when Tipico moves away. Repeated identical prices update confirmation time rather than creating duplicate observations.
- Closing uses the last observed matching posted MAIN or ALT price strictly before tip-off. No substitution of another line, inferred Under or fitted milestone for an actual close. A missing posted close is excluded from mean CLV. Estimated and derived indications are shown separately. Prices at least ten minutes old are flagged. Scheduled and live-detection cutoffs are provisional; the ESPN opening jump ball can correct them. Missed source updates cannot be recreated.
- The existing ESPN scoreboard and summary integration matches both teams, date and a unique start within one hour. Final box scores include overtime; PRA is points plus total rebounds plus assists. A push, explicitly reported DNP, confirmed cancellation or an entry at or after verified tip-off is void. Missing or ambiguous data remains pending. Results retry and are rechecked for corrections for 48 hours. The mock server and NBA_SCOREBOARD=0 disable external grading. This is a statistical simulation, not bookmaker settlement.
- One unit per entry. Turnover counts all entries; ROI divides net profit by settled stakes, including returned units on voids. Win rate excludes voids. Cumulative profit uses the UTC game date for archived bets and settlement date for live bets. Study tables in the collector database are paper_study, paper_bets, paper_ticks and paper_replays. The separate tracker queue never waits on a result provider in the production comparison path.

### Historical replay in Performance Tracker

Use **Recorded by** to separate **Historical replay only**, **Live study only**, manual and automatic entries. The historical ledger opens at `/performance?mode=history`. **Replay audit** counts player-games in all scanned games, including non-qualifiers, independently of the ledger filters. Only simulated entries affect performance and the 100,000-entry counter.

- From the repository root run `node --env-file-if-exists=.env backend/src/projects/performance/archive.js` for a preview, or add `--apply` for the offline import. This is not a web write endpoint or a recurring job. Use the current study rules for pre-study Tipico MAIN points only. A repeat import skips the existing game audit, including games with no entries. Transactions lock the study counter only during the per-game write, check settings and capacity, and never update previous bets or send messages.
- Only uniquely paired fixtures with verified final results and a first-quarter jump-ball time enter the replay. An inconsistent schedule requires exact team order and overlapping coverage. Apply all changes at a timestamp together, stopping before the earlier of a live marker and actual tip-off. Section updates renew still-open prices from the same section; last-seen confirmations only apply at their own time, never retroactively. Expire prices after ten minutes. Reconstruct the first qualifying selection stable for one second and track that fixed line and side thereafter.
- The source is a change ledger, not continuous coverage. Gaps, price changes not recorded and unavailable closing lines cannot be reconstructed. A low-support estimate is not a posted close. Older closing observations are flagged. Check **Outside rules**, **No price**, **Unmatched** and **Not confirmed** before interpreting the sample. No outcome data enters selection. Missing player details stay pending unless confirmed inactive; optional `REVIEWED_INACTIVE` is a private path to a JSON array of individually verified event IDs (`event`), player names (`name`) and final report URLs (`evidence`). An existing player row cannot be overridden.

### Phase 2 monitoring and comparison rules

- The collector uses the NBA fixtures on the FanDuel navigation page, not the list of matched Sportsbook pairs. A missing counterpart on another site must never unschedule an active FanDuel event. Each kickoff comes from the same fixture card; an ambiguous card does not borrow the prior game's time.
- **FanDuel moves** runs independently of Tipico. First observations, line changes (including reversals), and odds-only changes are separate categories. The recent feed is bounded: the 100 latest line moves and 100 most recent odds changes are available, along with the first observations for active fixtures. **History** includes closed games. Open a player to replay the full recorded two-sided sequence, including price withdrawals and returns. An opening label means the market was already being watched when the player appeared; otherwise it is first observed. All times are detection times, not guaranteed publication times.
- Collector machines can install FanDuel 1.5.1 for event-driven list, MAIN, ALT, milestone and combo updates on monitored tabs. Normal full reads remain the fallback. Unrendered changes between observations cannot be recovered. A live signal takes priority over a schedule, stops price ingestion and closes the pre-match views. An explicit pre-game or delay signal can extend monitoring on a delayed game for 90 seconds, renewed on further observations. If there is no reliable status, scheduled tip-off remains the conservative cutoff. Neither live betting nor automated bet placement is supported.
- Tipico 1.8.0 also checks headers without a collapsed/expanded ID and reports group, row, busy and stalled-control counts. A heartbeat is not a successful price retrieval. Expand **FanDuel** or **Tipico** to inspect retrieval, line change, odds change, and held scans separately. A missing section can indicate unpublished markets or an incomplete page. Never turn a missing section into a zero price. Quotes age out after ten minutes.
- **Alerts & rules → My comparison rules** saves a minimum Value (2%) and margin (7%) per user. Value = (Tipico / fair odds − 1) × 100. No maximum. Compare only the same player, fixture, full-game statistic, side and target. Known incompatible markets are excluded. No manual overtime, participation or refund verification is required. Value is a price comparison, not a guaranteed return.
- A quick FanDuel update can briefly show a new label with the previous line's price pair. Hold only that player's ambiguous points prices until they reprice, a matching ALT corroborates the move, or a complete read confirms it. A consistent new quote appears on the board without a fixed waiting period.
- **Comparisons** uses posted MAIN or ALT when the line and side match. Otherwise **Fair FD** and **Value** display the exact target's estimate, clearly labeled. The original MAIN gap remains visible after an ALT arrives. **Different lines** follows the lower/Over, higher/Under direction rule without any odds-gap limit and includes below-minimum values for inspection. **Below minimum** also includes estimates. Insufficient inputs never produce a synthetic price.
- **Hide player** hides the player's sides and markets for this account until **Show**. **Hide line** applies to just one result and clears on an observed change. Neither removes price history or changes shared group settings.
- With only an ALT Over for a half-point target, the fair Under is the reciprocal of the complementary probability after one margin adjustment, labeled **Derived**. For a Milestone estimate use at least three monotone full-game observations, with a coherent two-sided MAIN anchor if available. No extrapolation or integer push lines. A posted matching price replaces the calculation. **Details → Forecast history** and **Accuracy → Historical prices** preserve both timestamps, input prices, original Value, first matching ALT and signed error on the same historical reference margin.
- **Favorites** pin a game, player, market, side and Tipico line. The original saved value stays unchanged. A moved line is not silently substituted. A blank alert threshold means any change; setting a threshold alerts on crossing into eligibility. **Watchlist** tracks a player across games without needing Tipico. Enable the per-item switch and corresponding device or Telegram category. The two delivery channels are independent.
- **Users** grants project, Premium tab and channel access separately. Revoking Telegram or push pauses personal delivery without deleting credentials. The WhatsApp grant has no delivery effect until a provider is connected.
- **Telegram → Configure internal** and **Add group** link a bot to a group or channel. Use the negative group ID, not the bot username. Saving verifies its identity and membership without posting. Basic groups allow member checks; join approvals and removals are available for supergroups and channels. Automatic alerts start off. Select projects and event types explicitly. Photo and video permissions control confirmed manual sharing only, not automatic attachments.
- Choose **Value bets only** in **Telegram → Manage internal / Manage group**, on an individual destination or under **Alerts & rules → My Telegram alerts**. This replaces other Phase 2 categories for that destination only. Device push settings remain separate. Select **New qualifying estimate** for new estimates on a device. The first snapshot after restart is a baseline; no startup replay.
- Telegram Value alerts wait for one second without a pricing input change for that game, player, market, side and Tipico line. This lets separate MAIN and milestone updates settle. Only the latest version is evaluated, not the peak or first price. An unchanged scan does not extend the wait. A withdrawal, expiration or game start cancels the pending alert. This does not delay other selections, board updates, history or device push. The alert timestamp is the final observation time, not the end of the wait.
- The first alert defaults to a positive Value of at least 2%. Subsequent changes compare with the last provider-accepted notification for the same destination, game, player, side and Tipico line, not the previous scan. Default: a 1 percentage point increase, decreases off. Enable a minimum increase, an overall floor, or thresholds crossed from below and combine enabled increase tests with AND or OR. No enabled increase rules means no increases. Decreases and their minimum drop are independently selectable. Thresholds use full precision and no upper limit. A change in source alone does not reset the baseline.
- **FD History** on a Phase 2 Telegram alert shows at most four observations: the opening (or **First seen** if not verified), the two most recent intervening changes, and the current price. It only counts the relevant side's changes, including changes without a line move. No duplicate rows are added when there are fewer than four observations. The displayed MAIN price is informational and is never substituted for the fair price of a different target. EV in these alerts is the existing indicative Value, not a new model.
- **Full History** opens the exact event, player and side on the signed-in Phase 2 site. The link carries identifiers only. The page and history API require the usual current project grant, and additional research markets require the research grant. A signed-out reader returns to the same chart after login. The forwarded Telegram image remains visible to its recipients, but the link grants no access. Only verified sportsbook links are included. Buttons are native Telegram controls, not part of the picture.
- **Compact image** renders locally. **HTML text** avoids the photo upload. Both show **Alert** (when the value was detected, to the second) separately from **Game start**. Telegram times always use Europe/Berlin, including CET/CEST transitions. The alert time is not the device receipt time. Only Milestone prices are marked **Est.**; **Derived** denotes an inferred opposite side. **MAIN** and **ALT** identify actual prices. The detailed snapshot is kept under **Notification History → Prices at detection**, not printed in Telegram. Time-sensitive value messages are not replayed.
- Phase 2 emits live events. BetBurger, Sportsbook and Phase 1 compare fresh dashboard snapshots every 10 seconds only for subscribed groups. The first scan after setup, restart or rule changes establishes a baseline without sending old results. Between-scan changes can be missed. The minimum applies to BetBurger opportunity percentages, Sportsbook percentage above 100, and Phase 2 matching prices; the margin adjusts Phase 2 comparisons only.
- **Notification History** shows 30 days of provider responses, not read receipts. A failed, eligible Telegram text may be retried once per attempt to an unchanged destination (up to one minute for an alert or five minutes for a test). Push, time-sensitive value bets, private watch/favorite events and manual shares are not replayed. A timeout can still mean delivery; check before retrying.
- **WhatsApp** saves destination and routing drafts only. No API credentials, messages, provider signup or paid service are involved.
- **Telegram → My Telegram** or the **Telegram** button beside a user manages credentials. Enter the bot token and chat ID, save and confirm **Send test**. For a new bot without a known ID, use **Find chat ID**, send the displayed command to the receiving chat, then **Look up command**. For an existing webhook or poller, enter the ID manually. A blank saved token field preserves the secret. Regular users can change their own alert categories in Phase 2 but cannot read or change the token or destination. Keep the server key at `backend/data/telegram.key` private and back it up separately from the database.
- **Telegram → Configure premium** configures a separate bot or group, independent margin, minimum and alert categories. Only posted, matching, qualifying prices are eligible. The **Premium tab** grant requires a password and Phase 2 access. It controls portal visibility, not membership of the external Telegram group. For a configured supergroup or channel, administrators can check a numeric Telegram ID, approve or decline an existing join request, or explicitly remove a member. Telegram administrator rights are required. A portal grant never silently changes external membership. Premium credentials override the legacy P2_PREMIUM_* destination. Internal settings similarly override P2_INTERNAL_* when saved. Removing a website destination restores any server configuration. Automatic sending is opt-in. Private restoration events never go to shared groups. Only Telegram destinations explicitly set to value-only mode receive Milestone estimates.
- **Evidence** remains manual: link original mobile screenshots or recordings to a quote. Private chunked uploads support 500 MiB and retry. The capture time is supplied by the user; upload time is recorded separately. File digests verify stored bytes, not authenticity. Manual Telegram sharing requires administrator confirmation and is limited to 50 MB. No automatic recording, third-party device control or betting endpoint is enabled.

Use an isolated disposable PostgreSQL cluster and test-only databases for backend tests. The player change, pricing, access, live marker, history and delivery tests use local fixtures or mocked transports. Never use the production collector database for tests.

### Player finder and phone evidence

- Administrators can associate a verified FanDuel NBA Player Props page in Details. Only matching roster slugs on the official host are accepted. A player page refers to the next fixture, not necessarily the one currently inspected. Browser text links cannot expand hidden controls on another site.

- Open Details to see the exact source: MAIN is Player Points, ALT is the named player's Alt Points market. A model estimate is not a FanDuel offer; only its reference main is linked. All FanDuel lines lists the latest active main and alternate prices for that game and player, never milestones. Prices appear in decimal and American format.
- On desktop Chrome, install FanDuel 1.5.1 or later in the Chrome profile that opens the link and reload the portal. Check the finder version in Details. The helper reads the target before the market page can remove the link fragment. The finder only runs on tagged links. It opens the tab and matching accordion, repeats Show more, and scrolls to an exact matching selection without clicking any price. On iPhone, use Details → Automatic player search → Setup to create a Safari webpage shortcut once. Run it from Safari's Share sheet after opening the link. The shortcut and Chrome content script use the same local source, with no server requests.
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
