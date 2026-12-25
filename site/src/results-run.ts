/** Produces results.json: every backtest number printed on the site. */
import { calibrateSurvival } from "@/lib/risk/backtest";
import { BOOKS, forecastAt, originsFor, setup, TRAIN_WINDOW, varStrip } from "./bridge";

function assert(ok: boolean, what: string) {
  if (!ok) throw new Error(`Site and engine disagree: ${what}`);
}

const book = BOOKS.find((b) => b.id === process.argv[2])!;
const su = setup(book.holdings);
const origins = originsFor(su.matrix[0].length);
const calibrate = (drift: "zero" | "sample", trainWindow = TRAIN_WINDOW) =>
  calibrateSurvival(su.priced, su.matrix, { drift, trainWindow })!;
const zero = calibrate("zero");
const sample = calibrate("sample");
const zero60 = calibrate("zero", 60);
const zero250 = calibrate("zero", 250);

// The time machine redraws single forecasts, so they have to be the same ones.
const forecasts = origins.map((t) => forecastAt(su, t));
assert(origins.length === zero.origins, "number of starting dates");
const avg = forecasts.reduce((a, f) => a + f.probability, 0) / forecasts.length;
assert(Math.abs(avg - zero.meanPredicted) < 1e-12, "average forecast");

const strip = varStrip(book.holdings);
for (const c of ["99", "95"] as const) {
  for (const test of strip.tests[c]) {
    const misses = strip.limits[c][test.estimator].filter((v, i) => v > 0 && -strip.pnl[i] > v).length;
    assert(misses === test.exceptions, `${test.estimator} ${c}% misses`);
  }
}

console.log(JSON.stringify({
  id: book.id,
  firstDay: su.market.timestamps[0],
  lastDay: su.market.timestamps[su.market.timestamps.length - 1],
  days: su.matrix[0].length,
  zero, sample,
  windows: [
    { days: 60, skill: zero60.brierSkillScore },
    { days: 120, skill: zero.brierSkillScore },
    { days: 250, skill: zero250.brierSkillScore },
  ],
  probability: forecasts.map((f) => Math.round(f.probability * 1e4) / 1e4),
  ruined: forecasts.map((f) => (f.ruined ? 1 : 0)),
  tests: strip.tests,
}));
