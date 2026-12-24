import assert from "node:assert/strict";
import test from "node:test";
import { extractFanduelSportbookMatches } from "../src/projects/sportsbook/extractors/fanduel.js";

const root = "https://sportsbook.fanduel.com";
const extract = html => extractFanduelSportbookMatches(html, root + "/navigation/nba");
const first = "/basketball/nba/warriors-@-clippers-101";
const second = "/basketball/nba/spurs-@-knicks-102";
const third = "/basketball/nba/heat-@-celtics-103";
const early = "2026-12-24T03:40:00.000Z";
const late = "2026-12-25T17:00:00.000Z";
const link = path => `<a href="${path}">Game</a>`;
const time = date => `<time datetime="${date}"></time>`;
const starts = html => extract(html).map(r => r.startTime);

test("FanDuel: long cards with two links use their own kickoff, not the previous fixture's", () => {
  // The first anchor is over 7 KB before its own time but close to the preceding time.
  const card = (path, date) => `<li>${link(path)}<div>${"x".repeat(7500)}</div>${time(date)}${link(path)}</li>`;
  assert.deepEqual(extract(`<ul>${card(first,early)}${card(second,late)}</ul>`), [
    { matchName: "clippers-warriors", matchUrl: root + first, startTime: early },
    { matchName: "knicks-spurs", matchUrl: root + second, startTime: late }
  ]);
});

test("FanDuel: missing, invalid and ambiguous times never borrow from another card", () => {
  assert.deepEqual(starts(`<ul>
    <li>${time(early)}${link(first)}</li>
    <li>${link(second)}</li>
    <li>${link(third)}${time(late)}</li>
  </ul>`), [early, null, late]);
  assert.deepEqual(starts(`<li>${link(first)}${time("unknown")}</li>
    <li>${link(second)}${time(late)}${time(early)}</li>`), [null, null]);
  assert.deepEqual(starts(`<li>${link(first)}${link(second)}${time(early)}</li>`), [null, null]);
  assert.deepEqual(starts(`${time(late)}${link(first)}`), [null]);
});

test("FanDuel: isolate nested list items, ignore comments and merge canonical duplicates", () => {
  const html = `<li>${link(first)}<!-- ${time(late)} -->
    <ul><li>${link(second)}${time(late)}</li></ul>
    <time datetime='2026-12-23T22:40:00-05:00'></time>${link(first + "?tab=player-points")}
  </li><li>${link(third)}</li><li>${link(third)}${time(late)}</li>`;
  assert.deepEqual(starts(html), [early, late, late]);
});

test("FanDuel: preserve explicit JSON dates and fill missing dates from the same HTML fixture", () => {
  const data = JSON.stringify([
    { name: "Warriors @ Clippers", url: root + first, startDate: early },
    { name: "Spurs @ Knicks", url: root + second }
  ]);
  assert.deepEqual(starts(data), [early, null]);
  assert.deepEqual(starts(`<script type="application/ld+json">${data}</script>
    <li>${link(first)}${time(late)}</li><li>${link(second)}${time(late)}</li>`), [early, late]);
});
