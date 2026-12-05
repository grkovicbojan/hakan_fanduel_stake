// Pure-function tests for the line comparison. No database.
import assert from "node:assert/strict";
import test from "node:test";
import { calculatedOpposite, classify, compareOffers, fanduelOffers, lineDifference } from "../src/lines/compare.js";
import { parseFanduelProps } from "../src/lines/fanduelProps.js";
import { americanToDecimal, fanduelNbaGame, playerKey, teamsKey } from "../src/lines/normalize.js";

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
  assert.equal(classify(fd, pts("over", 22.5, 1.79)), null); // better line, more than 0.10 lower
  assert.equal(classify(fd, pts("over", 26.5, 3.0)), null); // worse line
});

test("under: a higher line is better", () => {
  const fd = pts("under", 24.5, 1.9);
  assert.equal(classify(fd, pts("under", 26.5, 1.85)), "better_similar");
  assert.equal(classify(fd, pts("under", 26.5, 2.0)), "better_higher");
  assert.equal(classify(fd, pts("under", 22.5, 2.5)), null);
  assert.equal(lineDifference(fd, pts("under", 26.5, 2)), 2);
  assert.equal(lineDifference(pts("over", 24.5, 1.85), pts("over", 22.5, 2)), 2);
});

test("odds from American odds do not flip the 0.10 rule", () => {
  // FanDuel -110 = 1.909090…; 1.81 is 0.0990… lower → shown; 1.80 is 0.109… lower → not shown
  const fd = pts("over", 24.5, americanToDecimal("-110"));
  assert.equal(classify(fd, pts("over", 23.5, 1.81)), "better_similar");
  assert.equal(classify(fd, pts("over", 23.5, 1.8)), null);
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

test("compareOffers: all lines against each other, better lines first", () => {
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
  assert.deepEqual(res.map((r) => [r.type, r.other.line]), [["better_similar", 22.5], ["same_higher", 24.5]]);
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
