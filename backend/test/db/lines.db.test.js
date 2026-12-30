// Saving and reading lines against a real PostgreSQL database.
// Run with: npm run test:db  (uses the database sportbet_lines_test; refuses any name not ending in _test).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

process.env.TIPICO_COLLECTOR_KEY = "test-collector-key"; // before env.js loads .env (which does not override)
const { env } = await import("../../src/common/config/env.js");
if (!/_test$/.test(env.dbName)) throw new Error(`Refusing to run: database "${env.dbName}" does not end in _test`);
const { pool } = await import("../../src/common/db/pool.js");
const store = await import("../../src/common/lines/store.js");
const { createLinesRouter } = await import("../../src/projects/tipico-phase-1/router.js");
const { createTipicoCollector, ingestFanduelScrape } = await import("../../src/common/lines/collect.js");
const express = (await import("express")).default;

const T0 = Date.now() - 5 * 60_000;
const at = (min) => new Date(T0 + min * 60_000);
const game = { book: "fanduel", gameId: "1", teamsKey: "bostonceltics-detroitpistons", gameName: "Boston Celtics @ Detroit Pistons", pageUrl: "https://x/1" };
const row = (section, source, market, side, line, odds, name) => ({
  section, source, market, side, line, odds, playerName: name, playerKey: name.toLowerCase().replace(/[^a-z]/g, "")
});
const mainA = (line, over, under) => [row("main", "main", "points", "over", line, over, "Al A"), row("main", "main", "points", "under", line, under, "Al A")];
const page = (min, rows) => store.ingestPage({ ...game, at: at(min), sections: [...new Set(rows.map((r) => r.section))], rows });

before(async () => {
  await store.ensureLineSchema();
  await pool.query("TRUNCATE line_games, line_odds, line_odds_history, line_mainline_history");
  await pool.query("CREATE TABLE IF NOT EXISTS match_website_infos (name TEXT, url TEXT, start_time TIMESTAMPTZ)");
  await pool.query("TRUNCATE match_website_infos");
});
after(() => pool.end());

const events = async () =>
  (await pool.query("SELECT player_key, side, line, source, event FROM line_odds_history ORDER BY id")).rows.map(
    (r) => `${r.player_key} ${r.source} ${r.side} ${r.line} ${r.event}`
  );
const mainline = async (player) =>
  (await pool.query("SELECT line, is_opening FROM line_mainline_history WHERE player_key = $1 ORDER BY at, id", [player])).rows;

test("new, unchanged, moved, partial page, older page, moved back", async () => {
  const altA = row("alt:ala", "alt", "points", "over", 20.5, 1.3, "Al A");
  const ddA = row("double_double", "combo", "double_double", "yes", 0, 2.2, "Al A");

  // 1) first page: everything new; Al A was already listed, so this is not the real opening line
  assert.deepEqual(await page(0, [...mainA(24.5, 1.9, 1.9), altA, ddA]), { inserted: 4, changed: 0, gone: 0, mainlineChanges: 1 });
  // 2) same prices again, plus Bo B appearing on a watched page → his first line is the opening line
  const mainB = [row("main", "main", "points", "over", 10.5, 1.8, "Bo B"), row("main", "main", "points", "under", 10.5, 2.0, "Bo B")];
  assert.deepEqual(await page(1, [...mainA(24.5, 1.9, 1.9), altA, ddA, ...mainB]), { inserted: 2, changed: 0, gone: 0, mainlineChanges: 1 });
  assert.deepEqual(await mainline("ala"), [{ line: 24.5, is_opening: false }]);
  assert.deepEqual(await mainline("bob"), [{ line: 10.5, is_opening: true }]);

  // 3) Al A's line moves to 25.5, his whole alt market disappears, double double price changes.
  //    The alt market is not on the page, so its line is not marked gone, but it is no longer active (checked below).
  assert.deepEqual(await page(2, [...mainA(25.5, 1.85, 1.95), { ...ddA, odds: 2.4 }, ...mainB]), {
    inserted: 2, changed: 1, gone: 2, mainlineChanges: 1
  });
  // 4) a page where the markets did not load: nothing is marked gone
  assert.deepEqual(await page(3, []), { inserted: 0, changed: 0, gone: 0, mainlineChanges: 0 });
  // 5) an older page arriving late is ignored
  assert.deepEqual(await page(1.5, mainA(30.5, 2, 2)), { skipped: "older than the last saved page" });
  // 6) back to 24.5: old rows come back, history keeps every step
  assert.deepEqual(await page(4, [...mainA(24.5, 1.9, 1.9), { ...ddA, odds: 2.4 }, ...mainB]), {
    inserted: 0, changed: 2, gone: 2, mainlineChanges: 1
  });
  assert.deepEqual((await mainline("ala")).map((r) => r.line), [24.5, 25.5, 24.5]);
  assert.deepEqual(await events(), [
    "ala main over 24.5 new", "ala main under 24.5 new", "ala alt over 20.5 new", "ala combo yes 0 new",
    "bob main over 10.5 new", "bob main under 10.5 new",
    "ala main over 25.5 new", "ala main under 25.5 new", "ala combo yes 0 change",
    "ala main over 24.5 gone", "ala main under 24.5 gone",
    "ala main over 24.5 back", "ala main under 24.5 back",
    "ala main over 25.5 gone", "ala main under 25.5 gone"
  ]);
  const active = await store.activeLines();
  assert.deepEqual(active.map((r) => `${r.player_key} ${r.side} ${r.line}`).sort(), [
    "ala over 24.5", "ala under 24.5", "ala yes 0", "bob over 10.5", "bob under 10.5"
  ]);
});

test("/lines/compare: FanDuel against Tipico, start time from Stake, started games hidden", async () => {
  await store.ingestPage({
    book: "tipico", gameId: "t1", teamsKey: game.teamsKey, gameName: "Detroit Pistons - Boston Celtics", pageUrl: "https://t/1", at: at(4),
    sections: ["main", "double_double"],
    rows: [
      row("main", "main", "points", "over", 22.5, 1.9, "Al A"), // equal price, different threshold
      row("main", "main", "points", "under", 22.5, 1.6, "Al A"), // opposite side → excluded
      row("main", "main", "points", "over", 10.5, 1.85, "Bo B"), // same line → excluded
      row("double_double", "combo", "double_double", "yes", 0, 2.5, "Al A") // combo → excluded
    ]
  });
  await store.saveGames("tipico", [{
    gameId: "prior", teamsKey: game.teamsKey, gameName: game.gameName,
    url: "https://t/prior", startTime: new Date(Date.now() - 86400000)
  }], at(2));
  await pool.query("INSERT INTO match_website_infos VALUES ($1, 'https://stake.com/x', NOW() + INTERVAL '2 hours')", [game.teamsKey]);

  const app = express().use("/lines", createLinesRouter());
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/lines`;
    const body = await (await fetch(`${base}/compare?book=tipico`)).json();
    assert.deepEqual(body.rows.map(r => [r.player, r.side, r.fdLine, r.otherLine, r.fdOdds, r.otherOdds, r.lineDiff]), [
      ["Al A", "over", 24.5, 22.5, 1.9, 1.9, -2]
    ]);
    assert.ok(body.rows.every(r => r.market === "Player Points" && r.fdSource === "main" &&
      r.otherSource === "main" && !r.fdCalculated));
    const a = body.rows[0];
    assert.equal(a.otherGameId, "t1");
    assert.equal(a.otherPlayerKey, "ala");
    assert.equal(a.openingLine, 24.5);
    assert.equal(a.openingCaptured, false);
    assert.equal(a.currentMainline, 24.5);
    assert.equal(a.movement, 0);
    assert.equal(a.mainlineEntries, 3);
    assert.ok(a.startTime);
    // No Stake fixture: the current Tipico game, not the past meeting, determines start time.
    await pool.query("UPDATE line_games SET start_time = NOW() + INTERVAL '2 hours' WHERE game_id = 't1'");
    await pool.query("UPDATE match_website_infos SET start_time = NOW() - INTERVAL '7 hours'");
    assert.equal((await (await fetch(`${base}/compare?book=tipico`)).json()).rows.length, 1);
    await store.ingestPage({
      ...game, book: "tipico", gameId: "t1", at: at(4.5), sections: ["main"],
      rows: mainA(26.5, 3.5, 1.6)
    });
    const higher = await (await fetch(`${base}/compare?book=tipico`)).json();
    assert.deepEqual(higher.rows.map(r => [r.side, r.fdLine, r.otherLine, r.fdOdds, r.otherOdds, r.lineDiff]), [
      ["under", 24.5, 26.5, 1.9, 1.6, 2]
    ]);

    const hist = await (await fetch(`${base}/history?gameId=1&playerKey=ala`)).json();
    assert.deepEqual(hist.rows.map((r) => r.line), [24.5, 25.5, 24.5]);
    const mains = await (await fetch(`${base}/mainlines`)).json();
    assert.deepEqual(mains.rows.map((r) => `${r.playerKey} ${r.openingLine} ${r.currentMainline} ${r.openingCaptured}`).sort(), [
      "ala 24.5 24.5 false", "bob 10.5 10.5 true"
    ]);

    await pool.query("UPDATE match_website_infos SET start_time = NOW() - INTERVAL '1 minute'");
    assert.equal((await (await fetch(`${base}/compare?book=tipico`)).json()).rows.length, 0);
  } finally {
    server.close();
  }
});

test("/lines/collect: key required, game list saved, a game's player prices saved", async () => {
  const app = express().use(express.json({ limit: "20mb" })).use("/lines", createTipicoCollector());
  const server = app.listen(0);
  try {
    const url = `http://127.0.0.1:${server.address().port}/lines/collect`;
    const post = (body, key = "test-collector-key") =>
      fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-collector-key": key }, body: JSON.stringify(body) });
    const listUrl = "https://sports.tipico.de/de/alle/basketball/usa/nba";
    const start = new Date(Date.now() + 3 * 3600_000).toISOString();
    const ld = JSON.stringify([
      { "@type": "SportsEvent", homeTeam: "Detroit Pistons", awayTeam: "Boston Celtics", startDate: start, url: "https://sports.tipico.de/de/event/734096310" },
      { "@type": "SportsEvent", homeTeam: "Utah Jazz", awayTeam: "Milwaukee Bucks", startDate: "2020-01-01T00:00:00.000Z", url: "https://sports.tipico.de/de/event/2" }
    ]);

    assert.equal((await post({ kind: "list", url: listUrl, html: "" }, "wrong")).status, 401);
    assert.equal((await post({ kind: "list", url: "https://example.com/", html: "" })).status, 400);
    const list = await (await post({ kind: "list", url: listUrl, html: `<script type="application/ld+json">${ld}</script>` })).json();
    const {lastTipicoList} = await import("../../src/common/lines/tipicoList.js");
    const counts = lastTipicoList();
    assert.deepEqual([counts.listed,counts.upcoming,counts.past,counts.live,counts.unparsed],[2,1,1,0,0]);
    assert.deepEqual(list.games, [{ url: "https://sports.tipico.de/de/alle/basketball/usa/nba/event/734096310?t=match&eventPanelMode=2", name: "Boston Celtics @ Detroit Pistons", startTime: start }]);

    const html =
      `<div data-testid="player-collapsed"><div><div><span>Al A (Boston Celtics) Over/Under 22.5 Points</span><span></span></div>` +
      `<div><div data-testid="odds-row"><div>` +
      `<button><div data-testid="market-column"><span><div title="+">+</div></span></div><div>1.85</div></button>` +
      `<button><div data-testid="market-column"><span><div title="-">-</div></span></div><div>1.95</div></button>` +
      `</div></div></div></div></div>`;
    const game = await (await post({ kind: "game", url: "https://sports.tipico.de/de/event/734096310", html })).json();
    assert.deepEqual([game.rows, game.inserted], [2, 2]);
    const original = await store.getGame("tipico", "734096310");
    const partial = await (await post({kind:"game",url:list.games[0].url,
      html:html.replace("22.5","44.5"),scan:{complete:false}})).json();
    assert.equal(partial.rows,0);
    assert.match(partial.skipped,/Incomplete/);
    assert.deepEqual(await store.getGame("tipico","734096310"),original);
    const latest = (await store.bookStatus()).find((b) => b.book === "tipico").last_price_at;
    assert.ok(latest);
    await post({ kind: "game", url: "https://sports.tipico.de/de/event/734096310", html: "" });
    const status = (await store.bookStatus()).find((b) => b.book === "tipico");
    assert.deepEqual(status.last_price_at, latest);
    assert.ok(status.last_page_at > latest);
    const saved = await pool.query("SELECT teams_key, start_time FROM line_games WHERE book = 'tipico' AND game_id = '734096310'");
    assert.equal(saved.rows[0].teams_key, "bostonceltics-detroitpistons");
    assert.equal(saved.rows[0].start_time.toISOString(), start);
    const odds = await pool.query("SELECT side, line, odds, source FROM line_odds WHERE book = 'tipico' AND game_id = '734096310' ORDER BY side");
    assert.deepEqual(odds.rows, [{ side: "over", line: 22.5, odds: 1.85, source: "main" }, { side: "under", line: 22.5, odds: 1.95, source: "main" }]);
    assert.equal((await post({ kind: "game", url: "https://sports.tipico.de/de/event/999", html: "" })).status, 409);
  } finally {
    server.close();
  }
});

test("partial FanDuel pages preserve previous prices, expiry and main-line history", async () => {
  const url = "https://sportsbook.fanduel.com/basketball/nba/utah-jazz-@-chicago-bulls-888";
  const main = '<li><div aria-label="Player Points" role="button" aria-expanded="true"></div>' +
    '<div aria-label="Al A, Over 24.5, -110 Odds" role="button" aria-selected="false"></div>';
  const second = '<div aria-label="Bo B, Over 15.5, -110 Odds" role="button" aria-selected="false"></div>';
  const extra = '<li><div aria-label="25+ Points" role="button" aria-expanded="true"></div>' +
    '<div aria-label="Al A, +150" role="button" aria-selected="false"></div></li>';
  const saved = await ingestFanduelScrape(url, main + second + "</li>" + extra);
  assert.equal(saved.inserted, 3);
  assert.equal(saved.mainlineChanges, 2);
  const snapshot = async () => (await pool.query(
    "SELECT player_key, source, line, gone_at, last_seen_at FROM line_odds WHERE game_id='888' ORDER BY player_key, source"
  )).rows;
  const before = await snapshot();
  await ingestFanduelScrape(url, main.replace("24.5", "25.5") + '<button aria-label="Show more"></button></li>');
  assert.deepEqual(await snapshot(), before);
  assert.equal((await store.activeLines()).filter((r) => r.game_id === "888").length, 3);
  assert.equal((await store.mainlineHistory("fanduel", "888", "ala")).length, 1);
  assert.equal((await pool.query("SELECT * FROM line_odds_history WHERE game_id='888'")).rowCount, 3);
});

test("/lines/compare: only different main prices survive collisions, even with obsolete flags", async () => {
  const fixture = { teamsKey: "indianapacers-portlandtrailblazers", gameName: "Portland @ Indiana", at: new Date() };
  const points = (name, line, odds, source = "main") => row(source, source, "points", "over", line, odds, name);
  await store.ingestPage({
    ...fixture, book: "fanduel", gameId: "fd-portland", pageUrl: "https://x/fd-portland",
    sections: ["main", "alt", "milestone"], rows: [
      points("Deni Avdija", 25.5, 1.8772), points("Deni Avdija", 44.5, 31, "milestone"),
      points("Pascal Siakam", 22.5, 2.02), points("Pascal Siakam", 39.5, 26, "milestone"),
      points("Bo B", 15.5, 1.9), points("Bo B", 15.5, 2.1, "alt"), points("Bo B", 14.5, 1.8, "alt")
    ]
  });
  await store.ingestPage({
    ...fixture, book: "tipico", gameId: "tp-portland", pageUrl: "https://x/tp-portland",
    startTime: new Date(Date.now() + 3600000), sections: ["main"], rows: [
      points("Deni Avdija", 25.5, 1.85), points("Pascal Siakam", 22.5, 1.95),
      points("Bo B", 14.5, 1.9), points("Bo B", 14.5, 4, "milestone"), points("Bo B", 12.5, 2, "alt")
    ]
  });
  const server = express().use("/lines", createLinesRouter()).listen(0, "127.0.0.1");
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const read = async (query) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/lines/compare?book=tipico${query}`);
      assert.equal(res.status, 200);
      return (await res.json()).rows.filter((r) => r.fdGameId === "fd-portland");
    };
    const all = await read("");
    assert.deepEqual(all.map(r => [r.player, r.fdLine, r.otherLine, r.fdOdds, r.otherOdds]), [
      ["Bo B", 15.5, 14.5, 1.9, 1.9]
    ]);
    const legacy = await read("&allLines=1&sameLineOnly=1&mainLineOnly=1");
    assert.deepEqual(legacy, all);

    // A second game with the same teams must not be silently paired to the first.
    await store.ingestPage({
      ...fixture, book: "fanduel", gameId: "fd-rematch", pageUrl: "https://x/fd-rematch",
      sections: ["main"], rows: [points("Bo B", 20.5, 2)]
    });
    assert.deepEqual(await read(""), []);
  } finally {
    server.close();
  }
});

test("a closed optional market does not suppress valid main lines; a partial main stays rejected", async () => {
  const url = "https://sportsbook.fanduel.com/basketball/nba/home-@-away-777";
  const main = '<li><div aria-label="Player Points" role="button" aria-expanded="true"></div>' +
    '<div aria-label="Al A, Over 19.5, -110 Odds" role="button" aria-selected="false"></div></li>';
  const alt = '<li><div aria-label="Al A - Alt Points" role="button" aria-expanded="false"></div></li>';
  assert.equal((await ingestFanduelScrape(url, main + alt)).inserted, 1);
  assert.equal(ingestFanduelScrape(url, main.replace('expanded="true"', 'expanded="false"') + alt), null);
});

test("Tipico holds a smaller roster, ignores retries, clears on recovery and confirms a real withdrawal", async () => {
  const gameId = "tipico-confirm";
  const save = (min, rows) => store.ingestPage({ ...game, gameId, book:"tipico", confirmShrink:true,
    sections:["main"], at:at(min), rows });
  const a = mainA(15.5,1.9,1.8);
  const b = mainA(8.5,1.8,1.9).map(r=>({...r,playerKey:"bb",playerName:"Bo B"}));
  const roster = async () => (await pool.query(
    "SELECT player_key,line,last_seen_at FROM line_odds WHERE game_id=$1 AND gone_at IS NULL ORDER BY player_key,side",
    [gameId])).rows;
  await save(0,[...a,...b]);
  const original=await roster();
  assert.match((await save(0.2,a)).skipped,/Fewer/);
  assert.match((await save(0.3,a)).skipped,/Fewer/);
  assert.deepEqual(await roster(),original);
  assert.equal((await save(1,[...mainA(16.5,1.9,1.8),...b])).mainlineChanges,1);
  assert.equal((await roster())[0].line,16.5);
  assert.match((await save(2,a)).skipped,/Fewer/);
  assert.match((await save(3,b)).skipped,/Fewer/);
  assert.equal((await roster()).length,4);
  assert.equal((await save(4.5,b)).gone,2);
  assert.deepEqual((await roster()).map(r=>r.player_key),["bb","bb"]);
});

test("quarantine an extreme, unconfirmed Tipico main without losing other players or rewriting observations",async()=>{
  const code="tp-isolation", fixture={...game,book:"tipico",gameId:code,teamsKey:"okc-min",confirmShrink:true,sections:["main"]};
  const gobert=mainA(90.5,1.75,1.95).map(r=>({...r,playerKey:"gobert",rawLabel:"Rudy Gobert (Minnesota) Over/Under 90,5 Points"}));
  const other=mainA(14.5,1.81,1.91);
  const result=await store.ingestPage({...fixture,rows:[...gobert,...other],at:at(2)});
  assert.deepEqual(result.held,["gobert"]);
  assert.equal(result.inserted,2);
  const audit=await pool.query("SELECT quotes FROM line_reviews WHERE game_id=$1",[code]);
  assert.match(audit.rows[0].quotes[0].label,/90,5/);
  assert.equal((await pool.query("SELECT 1 FROM line_mainline_history WHERE game_id=$1 AND line=90.5",[code])).rowCount,0);
  const fixed=await store.ingestPage({...fixture,rows:[...gobert.map(r=>({...r,line:9.5})),...other],at:at(3)});
  assert.equal(fixed.mainlineChanges,1);
  assert.deepEqual((await pool.query("SELECT line FROM line_mainline_history WHERE game_id=$1 AND player_key='gobert'",[code])).rows,[{line:9.5}]);
});

test("NBA schedule fallback never renews a price, a withdrawn game, a live game or its own expiry", async () => {
  const { tipicoSchedule } = await import("../../src/common/lines/tipicoSchedule.js");
  const { lastTipicoList } = await import("../../src/common/lines/tipicoList.js");
  const { recordScan } = await import("../../src/common/lines/scans.js");
  const url = "https://sports.tipico.de/de/alle/basketball/usa/nba";
  const now = new Date(Date.now()+1000);
  const later = minutes => new Date(+now+minutes*60000);
  const scan = (events=[]) => ({mode:"nba-list",events});
  const game = (id,minutes) => ({"@type":"SportsEvent",homeTeam:"Boston Celtics",awayTeam:"Detroit Pistons",
    url:"/de/event/"+id, startDate:minutes == null ? undefined : later(minutes).toISOString()});
  const ld = games => '<script type="application/ld+json">'+JSON.stringify(games)+'</script>';
  const html = ld([game(771,61),game(772,52),game(773,4),game(774,60*26),game(775,null)]);
  const fixture = { gameId:"771",home:"Boston Celtics",away:"Detroit Pistons" };
  const received = await tipicoSchedule(html,url,scan([fixture]),now);
  assert.equal(received.upcoming.length,5);
  assert.equal(received.schedule.source,"JSON-LD");
  const before = await store.getGame("tipico","771");
  await recordScan("tipico","772","live",later(2));
  const lost = await tipicoSchedule("",url,scan(),later(5));
  assert.equal(lost.schedule.source,"Saved games");
  assert.deepEqual(lost.upcoming.map(g=>g.gameId),["771","774"]);
  assert.equal(lastTipicoList().listed,0);
  assert.equal(lastTipicoList().cached,2);
  assert.deepEqual(await store.getGame("tipico","771"),before);
  const partial = await tipicoSchedule(ld([{ "@type":"SportsEvent" }]),url,scan([
    fixture, { ...fixture,gameId:"780",day:"tomorrow",tomorrow:later(1300).toISOString() },
    { ...fixture,gameId:"bad" }, { ...fixture,gameId:"781" }
  ]),later(6));
  assert.equal(partial.schedule.rendered,2);
  assert.equal(partial.schedule.cached,1);
  assert.equal(partial.schedule.unparsed,3);
  assert.deepEqual(partial.upcoming.map(g=>g.gameId),["771","780","774"]);
  assert.equal(partial.upcoming[0].startTime,before.start_time.toISOString());
  assert.equal((await store.getGame("tipico","771")).main_seen_at,before.main_seen_at);
  const expired = await tipicoSchedule("",url,scan(),later(24*60+1));
  assert.equal(expired.schedule.source,"Unavailable");
  assert.deepEqual(expired.upcoming,[]);
  const live = await tipicoSchedule(ld([game(771,61)]),url,scan([{...fixture,live:true}]),later(24*60+2));
  assert.deepEqual(live.upcoming,[]);
  assert.equal(lastTipicoList().live,1);
  const withdrawn = await tipicoSchedule(ld([game(783,26*60)]),url,scan(),later(24*60+3));
  assert.equal(withdrawn.upcoming.length,1);
  await tipicoSchedule(ld([game(784,-10)]),url,scan(),later(24*60+4));
  assert.deepEqual((await tipicoSchedule("",url,scan(),later(24*60+5))).upcoming,[]);
});

test("FanDuel: a short render cannot change quotes or withdraw a roster without full confirmation",async()=>{
  const url="https://sportsbook.fanduel.com/basketball/nba/a-@-b-9451";
  const now=Date.now()-180000;
  const save=(ms,players,quick=false,odds="-122")=>ingestFanduelScrape(url,
    '<li><div aria-label="Player Points" role="button" aria-expanded="true"></div>'+
    players.flatMap(name=>["Over","Under"].map(side=>
      `<div aria-label="${name}, ${side} 21.5, ${odds} Odds" role="button" aria-selected="false"></div>`)).join("")+"</li>",
    new Date(now+ms),quick);
  const names=["Alperen Sengun","Kevin Durant","Brandin Podziemski","Gui Santos"];
  const short=names.slice(0,2);
  const history=async()=> (await pool.query("SELECT event FROM line_odds_history WHERE game_id='9451'")).rows.map(r=>r.event);
  const saved=async()=> (await pool.query("SELECT player_key,side,odds,last_seen_at,gone_at FROM line_odds WHERE game_id='9451' ORDER BY player_key,side")).rows;
  await save(0,names);
  const first=await saved();
  assert.equal(first.length,8);
  const partial=await save(1000,short,true,"-128");
  assert.equal(partial.incomplete.held,4);
  assert.ok((await save(35000,short,true)).skipped);
  assert.ok((await save(36000,short)).skipped);
  assert.ok((await save(37000,short)).skipped);
  const extrasOnly = '<li><div aria-label="20+ Points" role="button" aria-expanded="true"></div>' +
    '<div aria-label="Alperen Sengun, -155" role="button" aria-selected="false"></div></li>';
  assert.ok((await ingestFanduelScrape(url,extrasOnly,new Date(now+37500),true)).skipped);
  assert.deepEqual(await saved(),first);
  assert.equal(+((await store.getGame("fanduel","9451")).main_seen_at),now);
  assert.equal((await history()).length,8);
  await save(38000,names);
  assert.deepEqual(await history(),Array(8).fill("new"));
  assert.ok((await save(69000,[...short,"Other Player","Another Player"])).skipped);
  assert.ok((await save(101000,short)).skipped);
  assert.ok((await save(132000,short,true)).skipped);
  assert.equal((await save(133000,short)).gone,4);
  assert.equal((await history()).filter(t=>t==="gone").length,4);
});

test("FanDuel: disabled sides, including a fully suspended main section, are not vanished prices",async()=>{
  const url="https://sportsbook.fanduel.com/basketball/nba/a-@-b-9452";
  const now=Date.now()-100000;
  const disabled=text=>`<div aria-label="${text}. selection unavailable" role="button" aria-disabled="true"></div>`;
  const priced=text=>`<div aria-label="${text}" role="button" aria-selected="false"></div>`;
  const market=(name,body)=>`<li><div aria-label="${name}" role="button" aria-expanded="true"></div>${body}</li>`;
  const read=(ms,off)=>ingestFanduelScrape(url,
    market("Player Points",["Over","Under"].map(side=>off.includes(side)
      ?disabled("Alperen Sengun - Points, Alperen Sengun "+side)
      :priced("Alperen Sengun, "+side+" 21.5, -128 Odds")).join(""))+
    market("20+ Points",off.length?disabled("20+ Points, Alperen Sengun"):priced("20+ Points, Alperen Sengun, -170"))+
    market("Player Double Double",off.length?disabled("Player Double Double, Alperen Sengun"):priced("Alperen Sengun, +125")),
    new Date(now+ms),true);
  const active=async()=> (await store.activeLines()).filter(r=>r.game_id==="9452");
  await read(0,[]);
  assert.equal((await active()).length,4);
  await read(1000,["Under"]);
  assert.deepEqual((await active()).map(r=>r.side),["over"]);
  await read(2000,["Over","Under"]);
  await read(3000,["Over","Under"]);
  assert.equal((await active()).length,0);
  const paused=await pool.query("SELECT * FROM line_odds WHERE game_id='9452'");
  assert.ok(paused.rows.every(r=>!r.gone_at && r.suspended_at && +r.last_seen_at<=now+1000));
  await read(5000,[]);
  assert.equal((await active()).length,4);
  const {rows}=await pool.query("SELECT event,count(*)::int n FROM line_odds_history WHERE game_id='9452' GROUP BY event");
  assert.deepEqual(Object.fromEntries(rows.map(r=>[r.event,r.n])),{new:4,suspended:4,resumed:4});
  assert.equal((await store.mainlineHistory("fanduel","9452","alperensengun")).length,1);
});
