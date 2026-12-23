import labels from "../src/common/data/tipico-labels.json" with { type: "json" };
// Pure-function tests for the line comparison. No database.
import assert from "node:assert/strict";
import test from "node:test";
import { compareMainLines } from "../src/projects/tipico-phase-1/compare.js";
import { parseTipicoGameList, parseTipicoPlayers, tipicoGameId } from "../src/common/lines/tipico.js";
import { parseFanduelProps } from "../src/common/lines/fanduelProps.js";
import { americanToDecimal, fanduelNbaGame, matchPlayerKeys, playerKey, teamsKey } from "../src/common/lines/normalize.js";

const point = (line, odds, side = "over", source = "main") => ({
  player_key: "ala", player_name: "Al A", market: "points", side, line, odds, source
});

for (const [side, lines] of [["over", [14.5, 15.5, 16.5]], ["under", [18.5, 19.5, 20.5]]]) {
  test(`FanDuel 17.5: show only ${side} for Tipico ${lines.join(", ")}, regardless of price`, () => {
    const opposite = side === "over" ? "under" : "over";
    const fd = point(17.5, 1.9, side);
    const fdOpposite = point(17.5, 2.05, opposite);
    for (const line of lines) {
      const otherOpposite = point(line, 3, opposite);
      for (const odds of [1.2, 1.8, 1.89, 1.9, 1.91, 2, 4.5]) {
        const other = point(line, odds, side);
        assert.deepEqual(compareMainLines([fdOpposite, fd], [other, otherOpposite]), [
          { fd, other, lineDiff: line - 17.5, oddsDiff: odds - 1.9 }
        ]);
      }
      assert.deepEqual(compareMainLines([fdOpposite], [point(line, 2, side), otherOpposite]), []);
      assert.deepEqual(compareMainLines([fd, fdOpposite], [otherOpposite]), []);
    }
  });
}

test("equal thresholds never qualify, even when the prices differ", () => {
  for (const price of [1.4, 1.9, 5]) {
    assert.deepEqual(compareMainLines([point(19.5, 1.9)], [point(19.5, price)]), []);
  }
});

test("no alternate, milestone, mixed legacy, ambiguous, calculated or combo prices from either book", () => {
  const valid = point(19.5, 1.9);
  const excluded = [
    ...["alt", "milestone", "line", "ambiguous"].map(source => point(21.5, 3, "over", source)),
    { ...point(21.5, 2), calculated: true },
    { ...point(21.5, 2), market: "double_double" }, { ...point(21.5, 2), market: "triple_double" }
  ];
  for (const row of excluded) {
    assert.deepEqual(compareMainLines([valid], [row]), []);
    assert.deepEqual(compareMainLines([row], [valid]), []);
  }
});

test("main lines compare only the same player and side, without calculating missing odds", () => {
  const fd = point(19.5, 1.9);
  assert.deepEqual(compareMainLines([fd], [point(20.5, 2, "under")]), []);
  assert.deepEqual(compareMainLines([fd], [{ ...point(20.5, 2), player_key: "other", player_name: "Other Name" }]), []);
  const cam = { ...fd, player_key: "camjohnson", player_name: "Cam Johnson" };
  const cameron = { ...point(18.5, 1.9), player_key: "cameronjohnson", player_name: "Cameron Johnson" };
  assert.equal(compareMainLines([cam], [cameron]).length, 1);
  assert.equal(compareMainLines([cam], [cameron, { ...cam, line: 17.5 }])[0].other.player_key, "camjohnson");
});

test("conflicting main thresholds never produce a cross product", () => {
  const ambiguous = [point(20.5, 2), point(22.5, 1.8)];
  assert.deepEqual(compareMainLines(ambiguous, [point(19.5, 1.8)]), []);
  assert.deepEqual(compareMainLines([point(19.5, 1.8)], ambiguous), []);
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

test("whole-game milestones and explicit alts remain separate from main points", () => {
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
  assert.ok(rows.every(r => r.source !== "main"));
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

test("Tipico game list (JSON-LD) and player section (German labels, + / - / J buttons)", () => {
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
  assert.deepEqual(sections.sort(), ["double_double", "main", "milestone", "triple_double"]);
  assert.deepEqual(rows.map(r => r.source), ["main", "main", "main", "milestone", "line", "line"]);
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

test("Tipico separates main O/U, alternate headings, same-threshold milestones and ambiguous offers", () => {
  const market = (title, sign = "+") =>
    `<span>Al A (Home) ${title}</span><div data-testid="odds-row"><button><div title="${sign}">${sign}</div><div>1,90</div></button></div>`;
  const group = (name, title, content) =>
    `<div data-testid="${name}-expanded"><div data-testid="market-grouping-category-header"><div>${title}</div></div>${content}</div>`;
  const regular = market("Over/Under 19.5 Points");
  const page = group("player", "Players", regular + market("20+ Points", "Yes")) +
    group("alt-player", "Players", market("Over/Under 21.5 Points")) +
    group("more", "Alternate player lines", market("Over/Under 16.5 Points"));
  assert.deepEqual(parseTipicoPlayers(page).rows.map(r => [r.source, r.line]), [
    ["main", 19.5], ["milestone", 19.5], ["alt", 21.5], ["alt", 16.5]
  ]);
  const duplicates = parseTipicoPlayers(regular + market("Over/Under 22.5 Points"));
  assert.deepEqual(duplicates.rows.map(r => r.source), ["ambiguous", "ambiguous"]);
});
