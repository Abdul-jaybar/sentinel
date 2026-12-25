import { describe, expect, it } from "vitest";
import { calibrateSurvival } from "@/lib/risk/backtest";
import { BOOKS, DEFAULTS, fullReport, futures, setup, varStrip } from "../site/src/bridge";
import results from "../site/src/results.json";

describe("the numbers printed on the website", () => {
  it("match the engine: value-at-risk tests, every portfolio", () => {
    for (const saved of results) {
      const book = BOOKS.find((b) => b.id === saved.id)!;
      const now = varStrip(book.holdings).tests;
      for (const c of ["99", "95"] as const) {
        expect(now[c].map((t) => [t.estimator, t.exceptions, t.observations, t.verdict])).toEqual(
          saved.tests[c].map((t) => [t.estimator, t.exceptions, t.observations, t.verdict]),
        );
      }
    }
  });

  it("match the engine: survival forecasts for the alt book", () => {
    const saved = results.find((r) => r.id === "alt-beta")!;
    const su = setup(BOOKS.find((b) => b.id === "alt-beta")!.holdings);
    const now = calibrateSurvival(su.priced, su.matrix)!;
    expect(now.meanPredicted).toBeCloseTo(saved.zero.meanPredicted, 6);
    expect(now.observedRate).toBeCloseTo(saved.zero.observedRate, 6);
    expect(now.brierSkillScore).toBeCloseTo(saved.zero.brierSkillScore, 6);
  }, 60_000);

  it("draws the same futures the report counts", () => {
    const f = futures(BOOKS[0].holdings, DEFAULTS);
    const plain = futures(BOOKS[0].holdings, DEFAULTS).report;
    expect(f.report).toEqual(plain);
    const ruined = f.ruinDay.filter((d) => d > 0).length;
    expect(ruined / f.report.paths).toBe(f.report.ruinProbability);
    for (let p = 0; p < f.report.paths; p++) {
      const row = f.equity.subarray(p * f.steps, (p + 1) * f.steps);
      const first = row.findIndex((v) => v <= 0.5);
      expect(first < 0 ? 0 : first).toBe(f.ruinDay[p]);
    }
  });

  it("opens every portfolio healthy, at the last close", () => {
    for (const book of BOOKS) {
      const { positions, exposure } = fullReport(book.holdings, DEFAULTS).report;
      for (const p of positions) expect(p.equity).toBeGreaterThan(0);
      expect(exposure.equity).toBeGreaterThan(9_990);
      expect(exposure.equity).toBeLessThan(10_010);
    }
  });
});
