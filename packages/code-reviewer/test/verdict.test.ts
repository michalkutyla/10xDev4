import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InvalidScoreError, ruleVerdict } from "../src/verdict.ts";
import { criteria } from "./fixtures.ts";

describe("ruleVerdict", () => {
  it("passes when every score is 7", () => {
    const result = ruleVerdict(criteria([7, 7, 7, 7, 7, 7]));
    assert.equal(result.verdict, "pass");
    assert.equal(result.average, 7);
  });

  it("fails on one score below 5 even with a high average", () => {
    const result = ruleVerdict(criteria([4, 9, 9, 9, 9, 9]));
    assert.ok(result.average >= 7);
    assert.equal(result.verdict, "fail");
    assert.deepEqual(result.lowest, { name: "correctness", score: 4 });
  });

  it("fails when every score is at least 5 but the average is below 7", () => {
    // Six integer scores cannot average exactly 6.9; 41/6 ≈ 6.83 is the closest value below 7.
    const result = ruleVerdict(criteria([5, 7, 7, 7, 7, 8]));
    assert.ok(result.average < 7);
    assert.equal(result.verdict, "fail");
  });

  it("passes at the boundary: lowest exactly 5 and average exactly 7.0", () => {
    const result = ruleVerdict(criteria([5, 7, 7, 8, 8, 7]));
    assert.equal(result.average, 7);
    assert.deepEqual(result.lowest, { name: "correctness", score: 5 });
    assert.equal(result.verdict, "pass");
  });

  for (const bad of [7.5, 0, 11]) {
    it(`throws InvalidScoreError for score ${bad}`, () => {
      assert.throws(() => ruleVerdict(criteria([7, 7, bad, 7, 7, 7])), InvalidScoreError);
    });
  }
});
