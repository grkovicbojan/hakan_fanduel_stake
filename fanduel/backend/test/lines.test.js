import labels from "../src/data/tipico-labels.json" with { type: "json" };
// Pure-function tests for the line comparison. No database.
import assert from "node:assert/strict";
import test from "node:test";
import { calculatedOpposite, classify, compareOffers, fanduelOffers, lineDifference } from "../src/lines/compare.js";
import { parseFanduelProps } from "../src/lines/fanduelProps.js";
import { americanToDecimal, fanduelNbaGame, matchPlayerKeys, playerKey, teamsKey } from "../src/lines/normalize.js";

const pts = (side, line, odds) => ({ market: "points", side, line, odds });

test("calculated opposite odds: the client's example, no rounding", () => {
  const under = calculatedOpposite(2.0);
  const fair = 2.0 * 1.07;
  assert.equal(under, fair / (fair - 1));
  assert.equal(under.toFixed(4), "1.8772");
});

test("requirements section 11, every row", () => {
  const fd = pts("over", 24.5, 1.9);
  assert.equal(classify(fd, pts("over", 24.5, 2.05)), "same_higher"); // same line, higher odds
  assert.equal(classify(fd, pts("over", 24.5, 1.9)), null); // same line, identical odds
  assert.equal(classify(fd, pts("over", 24.5, 1.85)), null); // same line, lower odds
  assert.equal(classify(fd, pts("over", 22.5, 1.9)), "better_similar"); // better line, identical odds
  assert.equal(classify(fd, pts("over", 22.5, 1.8)), "better_similar"); // better line, exactly 0.10 lower
  assert.equal(classify(fd, pts("over", 22.5, 1.85)), "better_similar"); // better line, up to 0.10 lower
  assert.equal(classify(fd, pts("over", 22.5, 5.0)), "better_higher"); // better line, higher odds, no limit
  assert.equal(classify(fd, pts("over", 22.5, 1.79)), "better_lower");
  assert.equal(classify(fd, pts("over", 26.5, 3.0)), null); // worse line
});

test("under: a higher line is better", () => {
  const fd = pts("under", 24.5, 1.9);
  assert.equal(classify(fd, pts("under", 26.5, 1.85)), "better_similar");
  assert.equal(classify(fd, pts("under", 26.5, 1.8)), "better_similar");
  assert.equal(classify(fd, pts("under", 26.5, 1.79)), "better_lower");
  assert.equal(classify(fd, pts("under", 26.5, 2.0)), "better_higher");
  assert.equal(classify(fd, pts("under", 22.5, 2.5)), null);
  assert.equal(lineDifference(fd, pts("under", 26.5, 2)), 2);
  assert.equal(lineDifference(pts("over", 24.5, 1.85), pts("over", 22.5, 2)), 2);
});

test("odds from American odds do not flip the 0.10 rule", () => {
  // FanDuel -110 = 1.909090…; 1.81 is similar, 1.80 is more than 0.10 lower.
  const fd = pts("over", 24.5, americanToDecimal("-110"));
  assert.equal(classify(fd, pts("over", 23.5, 1.81)), "better_similar");
  assert.equal(classify(fd, pts("over", 23.5, 1.8)), "better_lower");
});

test("double double / triple double: higher odds only, same market", () => {
  const fd = { market: "double_double", side: "yes", line: 0, odds: 2.24 };
  assert.equal(classify(fd, { ...fd, odds: 2.3 }), "combo_higher");
  assert.equal(classify(fd, { ...fd, odds: 2.24 }), null);
  assert.equal(classify(fd, { ...fd, market: "triple_double", odds: 9 }), null);
});

test("FanDuel offers: best price per line, missing side calculated and marked", () => {
  const p = { playerKey: "jaysontatum", playerName: "Jayson Tatum" };
  const offers = fanduelOffers([
    { ...p, ...pts("over", 25.5, 1.8475), source: "main" },
    { ...p, ...pts("under", 25.5, 1.8929), source: "main" },
    { ...p, ...pts("over", 25.5, 1.86), source: "alt" },
    { ...p, ...pts("over", 26.5, 2.04), source: "alt" }
  ]);
  const find = (side, line) => offers.filter((o) => o.side === side && o.line === line);
  assert.equal(find("over", 25.5).length, 1);
  assert.equal(find("over", 25.5)[0].odds, 1.86);
  assert.equal(find("under", 25.5)[0].calculated, false);
  assert.equal(find("under", 26.5)[0].calculated, true);
  assert.equal(find("under", 26.5)[0].odds, calculatedOpposite(2.04));
});

test("compareOffers: sort better lines with lower prices after the original results", () => {
  const p = { playerKey: "x", playerName: "X" };
  const fd = fanduelOffers([
    { ...p, ...pts("over", 24.5, 1.9), source: "main" },
    { ...p, ...pts("under", 24.5, 1.9), source: "main" }
  ]);
  const res = compareOffers(fd, [
    { ...p, ...pts("over", 24.5, 1.95) },
    { ...p, ...pts("over", 22.5, 1.85) },
    { ...p, ...pts("under", 26.5, 1.7) }
  ]);
  assert.deepEqual(res.map((r) => [r.type, r.other.line]), [
    ["better_similar", 22.5], ["same_higher", 24.5], ["better_lower", 26.5]
  ]);
});

test("same line only matches points on the same side, including lower and equal Tipico prices", () => {
  const options = { sameLineOnly: true };
  const fd = pts("under", 22.5, 2.02);
  assert.equal(classify(fd, pts("under", 22.5, 1.95), options), "same_lower");
  assert.equal(classify(fd, pts("under", 22.5, 2.02), options), "same_equal");
  assert.equal(classify(fd, pts("under", 22.5, 2.05), options), "same_higher");
  assert.equal(classify(fd, pts("under", 23.5, 2.05), options), null);
  assert.equal(classify(fd, pts("over", 22.5, 2.05), options), null);
  const dd = { market: "double_double", side: "yes", line: 0, odds: 2 };
  assert.equal(classify(dd, { ...dd, odds: 3 }, options), null);
});

test("all lines retains both price directions without mixing markets, sides or exact-line filters", () => {
  const fd = pts("over", 24.5, 1.9);
  const all = { allLines: true };
  assert.equal(classify(fd, pts("over", 24.5, 1.9), all), "same_equal");
  assert.equal(classify(fd, pts("over", 24.5, 1.6), all), "same_lower");
  assert.equal(classify(fd, pts("over", 25.5, 2.1), all), "worse");
  assert.equal(classify(fd, pts("under", 24.5, 2.1), all), null);
  assert.equal(classify(fd, pts("over", 25.5, 2.1), { ...all, sameLineOnly: true }), null);
  const dd = { market: "double_double", side: "yes", line: 0, odds: 2 };
  assert.equal(classify(dd, dd, all), "combo_equal");
  assert.equal(classify(dd, { ...dd, odds: 1.7 }, all), "combo_lower");
  assert.equal(classify(dd, { ...dd, market: "triple_double" }, all), null);
});

test("main line only chooses the posted main price before merging duplicates and calculating sides", () => {
  const offers = fanduelOffers([
    { ...pts("over", 25.5, 2.1), source: "alt" },
    { ...pts("over", 25.5, 1.88), source: "main" },
    { ...pts("over", 44.5, 31), source: "milestone" },
    { ...pts("under", 25.5, 1.95), source: "alt" }
  ], { mainLineOnly: true });
  assert.deepEqual(offers, [{ ...pts("over", 25.5, 1.88), source: "main", calculated: false }]);
});

test("FanDuel page: main, alt, double double, triple double", () => {
  const li = (title, labels) =>
    `<li><div aria-label="${title}" role="button" aria-expanded="true" tabindex="0"></div>` +
    labels.map((l) => `<div aria-label="${l}" role="button" aria-selected="false" tabindex="0"></div>`).join("") +
    `<div aria-label="selection unavailable" role="button" aria-disabled="true" tabindex="0"></div></li>`;
  const html =
    "<ul>" +
    li("Player Points", ["Jayson Tatum, Over 25.5, -118 Odds", "Jayson Tatum, Under 25.5, -112 Odds"]) +
    li("Jayson Tatum - Alt Points", ["Jayson Tatum - Alt Points, 24.5 Over, -148 Odds"]) +
    li("Player Double Double", ["Jayson Tatum, +124"]) +
    li("Player Triple Double", ["Nikola Joki&#x107;, +150"]) +
    li("Player Rebounds", ["Jayson Tatum, Over 7.5, -110 Odds"]) +
    li("Paul George - Alt Points", []) +
    "</ul>";
  const { sections, rows } = parseFanduelProps(html);
  assert.deepEqual(sections.sort(), ["alt:jaysontatum", "double_double", "main", "triple_double"]);
  assert.deepEqual(
    rows.map((r) => [r.source, r.market, r.side, r.line, r.playerKey]),
    [
      ["main", "points", "over", 25.5, "jaysontatum"],
      ["main", "points", "under", 25.5, "jaysontatum"],
      ["alt", "points", "over", 24.5, "jaysontatum"],
      ["combo", "double_double", "yes", 0, "jaysontatum"],
      ["combo", "triple_double", "yes", 0, "nikolajokic"]
    ]
  );
  assert.equal(rows[0].odds, 1 + 100 / 118);
  assert.equal(rows[3].odds, 2.24);
});

test("whole-game points milestones accept both label formats and share comparison lines with explicit alts", () => {
  const market = (title, ...labels) =>
    '<li data-market="points"><div aria-label="' + title + '" role="button" aria-expanded="true"></div>' +
    labels.map((label) => '<div aria-label="' + label + '" role="button" aria-selected="false"></div>').join("") + "</li>";
  const { rows } = parseFanduelProps(
    market("25+ Points", "25+ Points, Al A, +120", "Bo B, -115", "20+ Points, Wrong Line, +110") +
    market("Al A - Alt Points", "Al A - Alt Points, 24.5 Over, +105 Odds") +
    market("1st Quarter - To Score 5+ Points", "Al A, +100") +
    market("5+ Threes", "Bo B, +500")
  );
  assert.deepEqual(rows.map((r) => [r.playerKey, r.source, r.line, r.side]), [
    ["ala", "milestone", 24.5, "over"], ["bob", "milestone", 24.5, "over"], ["ala", "alt", 24.5, "over"]
  ]);
  const offers = fanduelOffers(rows).filter((r) => r.playerKey === "ala");
  assert.equal(offers.length, 2);
  assert.equal(offers.find((r) => r.side === "over").odds, 2.2);
  assert.equal(offers.find((r) => r.side === "under").calculated, true);
});

test("only unfinished player markets invalidate the FanDuel snapshot", () => {
  const partial = '<li><div aria-label="Player Points" role="button" aria-expanded="true"></div>' +
    '<button aria-label="Al A, Over 24.5, -110 Odds" role="button" aria-selected="false"></button>' +
    '<button aria-label="Show more"></button></li>';
  assert.equal(parseFanduelProps(partial).incomplete, true);
  assert.equal(parseFanduelProps(partial.replace("Player Points", "Winning Margin")).incomplete, false);
  const expanded = partial.replace("Show more", "Show less");
  assert.equal(parseFanduelProps(expanded).rows.length, 1);
  assert.equal(parseFanduelProps(expanded.replace('aria-expanded="true"', 'aria-expanded="false"')).incomplete, true);
});

test("names: players, teams and FanDuel game URLs", () => {
  assert.equal(playerKey("Nikola Jokić"), "nikolajokic");
  assert.equal(playerKey("Jaren Jackson Jr."), "jarenjackson");
  assert.equal(teamsKey("LA Clippers", "Boston Celtics"), "bostonceltics-losangelesclippers");
  const g = fanduelNbaGame("https://sportsbook.fanduel.com/basketball/nba/boston-celtics-@-detroit-pistons-36372155");
  assert.deepEqual(g, {
    gameId: "36372155",
    away: "Boston Celtics",
    home: "Detroit Pistons",
    teamsKey: "bostonceltics-detroitpistons",
    gameName: "Boston Celtics @ Detroit Pistons"
  });
  assert.equal(fanduelNbaGame("https://sportsbook.fanduel.com/navigation/nba"), null);
});

test("Tipico game list (JSON-LD) and player section (German labels, + / - / J buttons)", async () => {
  const { parseTipicoGameList, parseTipicoPlayers, tipicoGameId } = await import("../src/lines/tipico.js");
  const ld = JSON.stringify([
    { "@type": "SportsEvent", homeTeam: "Detroit Pistons", awayTeam: "Boston Celtics", startDate: "2026-12-06T00:30:00.000Z", url: "https://sports.tipico.de/de/event/734096310?utm_source=x" },
    { "@type": "SportsEvent", homeTeam: "LA Clippers", awayTeam: "Utah Jazz", startDate: "2026-12-07T03:00:00.000Z", url: "https://sports.tipico.de/de/event/1" },
    { "@type": "SportsEvent", about: "Soccer", homeTeam: "1. FC Magdeburg", awayTeam: "1. FC Nuremberg", startDate: "2026-12-11T17:30:00.000Z", url: "https://sports.tipico.de/de/event/733764210" }
  ]);
  const games = parseTipicoGameList(`<script type="application/ld+json">${ld}</script>`, "https://sports.tipico.de/de/alle/basketball/usa/nba");
  assert.deepEqual(games.map((g) => [g.gameId, g.teamsKey, g.gameName, g.startTime, g.url]), [
    ["734096310", "bostonceltics-detroitpistons", "Boston Celtics @ Detroit Pistons", "2026-12-06T00:30:00.000Z", "https://sports.tipico.de/de/alle/basketball/usa/nba/event/734096310?t=match&eventPanelMode=2"],
    ["1", "losangelesclippers-utahjazz", "Utah Jazz @ LA Clippers", "2026-12-07T03:00:00.000Z", "https://sports.tipico.de/de/alle/basketball/usa/nba/event/1?t=match&eventPanelMode=2"]
  ]);
  assert.equal(tipicoGameId("https://sports.tipico.de/de/alle/basketball/usa/nba/event/734096310?t=match"), "734096310");

  // Same shape as the real page (with and without class attributes, as the extension strips them).
  const btn = (sign, odds, cls = "") => `<button type="button"${cls}><div data-testid="market-column"><span><div title="${sign}">${sign}</div></span></div><div${cls}>${odds}</div></button>`;
  const locked = `<button type="button"><div><svg data-testid="locked-icon"></svg></div></button>`;
  const market = (label, buttons, cls = "") =>
    `<div><div><span${cls}>${label}</span><span></span></div><div${cls}><div data-testid="odds-row"${cls}><div>${buttons}</div></div></div></div>`;
  const html =
    `<div data-testid="${labels.playerSection.toLowerCase()}-collapsed"><div data-testid="market-grouping-category-header"><div>${labels.playerSection}</div></div>` +
    market(`Jayson Tatum (Boston Celtics) ${labels.overUnder} 25,5 ${labels.points}`, btn("+", "1,75") + btn("-", "1,95"), ' class="x"') +
    market(`Isaiah Joe (Detroit Pistons) ${labels.overUnder} 15,5 ${labels.points}`, btn("+", "1,80") + locked) +
    market(`Jayson Tatum (Boston Celtics) 30+ ${labels.points}`, btn(labels.yes, "3,40")) +
    market(`Jayson Tatum (Boston Celtics) Double-Double ${labels.inGame}?`, btn(labels.yes, "2,55") + btn("N", "1,45")) +
    market(`Nikola Joki&#x107; (Denver Nuggets) Triple-Double ${labels.inGame}?`, btn(labels.yes, "17")) +
    market(`${labels.overUnder} 205,5 ${labels.points}`, btn("+", "1,85") + btn("-", "1,85")) +
    `</div>`;
  const { sections, rows, teams } = parseTipicoPlayers(html);
  assert.deepEqual(sections.sort(), ["double_double", "main", "triple_double"]);
  assert.deepEqual(teams.sort(), ["Boston Celtics", "Denver Nuggets", "Detroit Pistons"]);
  assert.deepEqual(rows.map((r) => [r.playerKey, r.market, r.side, r.line, r.odds]), [
    ["jaysontatum", "points", "over", 25.5, 1.75],
    ["jaysontatum", "points", "under", 25.5, 1.95],
    ["isaiahjoe", "points", "over", 15.5, 1.8],
    ["jaysontatum", "points", "over", 29.5, 3.4],
    ["jaysontatum", "double_double", "yes", 0, 2.55],
    ["nikolajokic", "triple_double", "yes", 0, 17]
  ]);
});

test("player names written differently by the two books", () => {
  const map = (o) => new Map(Object.entries(o));
  const fd = map({
    camjohnson: "Cam Johnson", adaymara: "Aday Mara", jalenwilliams: "Jalen Williams", jaylinwilliams: "Jaylin Williams",
    nikolajokic: "Nikola Jokić", tristandasilva: "Tristan da Silva"
  });
  const tip = map({
    cameronjohnson: "Cameron Johnson", adaymaragomez: "Aday Mara Gomez", jawilliams: "Ja Williams",
    nikolajokic: "Nikola Jokic", alexsarr: "Alex Sarr", tristandasilva: "Tristan Da Silva", markwilliams: "Mark Williams"
  });
  assert.deepEqual(Object.fromEntries(matchPlayerKeys(fd, tip)), { cameronjohnson: "camjohnson", adaymaragomez: "adaymara" });
  // "Jay" fits two FanDuel players (Jaylin, Jaylen): no guess. "Ja" alone is too short to match anyone.
  const twins = map({ jaylinwilliams: "Jaylin Williams", jaylenwilliams: "Jaylen Williams" });
  assert.equal(matchPlayerKeys(twins, map({ jaywilliams: "Jay Williams" })).size, 0);
  assert.equal(matchPlayerKeys(map({ jalenwilliams: "Jalen Williams" }), map({ jal: "Jal Williams" })).get("jal"), "jalenwilliams");
});
