import assert from "node:assert/strict";
import test from "node:test";
import { passesOddsGap } from "../src/lib/oddsGap.js";

test("absolute odds gap keeps both boundaries and either direction without display rounding", () => {
  for (const sign of [-1, 1]) {
    for (const gap of [0, 0.09, 0.09999, 1.81 - (1 + 100 / 110)]) {
      assert.equal(passesOddsGap(sign * gap), false);
    }
    for (const gap of [0.10, 1.90 - 1.80, 0.11, 1.25]) {
      assert.equal(passesOddsGap(sign * gap), true);
    }
  }
});
