/**
 * Every sentence on the page that carries a number, written from a result.
 * The build runs this once on the default portfolio, so the numbers are in the
 * HTML before any script loads, and the page runs it again on every change.
 */
import type { SurvivalCalibration, VarExceptionTest } from "@/lib/risk/backtest";
import type { Book, Futures, FullReport, Settings } from "./bridge";
import { cap, date, list, pct, short, signed, usd, word } from "./format";

export interface BookResult {
  id: string;
  firstDay: number;
  lastDay: number;
  days: number;
  zero: SurvivalCalibration;
  sample: SurvivalCalibration;
  windows: { days: number; skill: number }[];
  probability: number[];
  ruined: number[];
  tests: { "99": VarExceptionTest[]; "95": VarExceptionTest[] };
}

export const NAMES: Record<string, string> = {
  "alt-beta": "Six altcoins",
  "levered-major": "BTC, ETH and SOL",
  hedged: "Long alts, short BTC",
  "spot-hodl": "No borrowing",
  custom: "Your positions",
};

export const ruinWord = (s: Settings) => (s.ruin === 0.5 ? "half" : pct(s.ruin, 0));
export const accountLeverage = (b: Book) =>
  b.holdings.reduce((a, h) => a + h.money * h.leverage, 0) / b.holdings.reduce((a, h) => a + h.money, 0);
const own = (b: Book) => b.holdings.reduce((a, h) => a + h.money, 0);

export function levText(b: Book): string {
  const same = b.holdings.every((h) => h.leverage === b.holdings[0].leverage);
  return same ? `${short(b.holdings[0].leverage)}x` : `${short(accountLeverage(b))}x on average`;
}

export function heroValues(b: Book, s: Settings, f: Pick<Futures, "report">): Record<string, string> {
  const r = f.report;
  const count = Math.round(r.ruinProbability * r.paths);
  return {
    ruinCount: count.toLocaleString("en-US"),
    ruinPct: r.ruinProbability > 0 && r.ruinProbability < 0.001 ? "<0.1%" : pct(r.ruinProbability),
    ruinWord: ruinWord(s),
    levText: levText(b),
    bookName: NAMES[b.id],
    lookback: s.lookback.toLocaleString("en-US"),
    heroSub:
      count === 0
        ? `None of them, starting from ${usd(own(b))} and looking ${s.horizon} days out. That's a floor, not a promise.`
        : `That's a ${pct(r.ruinProbability)} chance within ${s.horizon} days, starting from ${usd(own(b))}${s.ruin === 0.5 ? "" : ` and counting a ${pct(s.ruin, 0)} loss`}.`,
    mcError: `With ${r.paths.toLocaleString("en-US")} paths and an estimate of ${pct(r.ruinProbability)}, the standard error <tex>\\sqrt{\\hat p(1-\\hat p)/N}</tex> is ${pct(Math.sqrt((r.ruinProbability * (1 - r.ruinProbability)) / r.paths), 2)}. That only covers the noise from running a finite number of futures. The error from the model being wrong is bigger, and the proof section measures that one.`,
  };
}

export function reportValues(b: Book, full: FullReport): Record<string, string> {
  const { report: R, detail } = full;
  const g = R.regimes;
  const n = b.holdings.length;
  const symbols = b.holdings.map((h) => h.symbol);
  const v: Record<string, string> = {};

  // Correlation
  const one = g.effectiveBetsStressed < 1.6;
  v.togetherTitle = n < 2 ? "One coin is one bet" : one ? `${cap(word(n))} coins can turn into one bet` : `${cap(word(n))} coins aren't ${word(n)} bets`;
  if (n < 2 || !detail) {
    v.togetherSay = "Add a second coin to your positions to see how they move together.";
    v.eigen = v.worstDays = v.constantLink = v.regimeSample = "This needs at least two coins and enough days in each group.";
  } else {
    v.togetherSay = `Your ${word(n)} coins act like <b>${g.effectiveBetsCalm.toFixed(1)}</b> separate bets on calm days, and only <b>${g.effectiveBetsStressed.toFixed(1)}</b> on rough ones.`;
    const eig = (e: number[]) => e.map((x) => x.toFixed(2)).join(", ");
    v.eigen = `Right now the eigenvalues are ${eig(detail.eigenCalm)} on calm days and ${eig(detail.eigenStressed)} on stressed ones. The more the first one swallows, the closer you are to a single bet. They come from a cyclic Jacobi solver, which is slow on big matrices and very hard to break on small ones.`;
    const c = g.avgCalm.toFixed(2);
    const st = g.avgStressed.toFixed(2);
    v.worstDays = `On your positions, correlation on calm days is ${c} and on stressed days ${st}. The worst-quarter-of-days method gives ${detail.worstDays.toFixed(2)}${
      detail.worstDays < g.avgCalm
        ? ", which would say that diversification gets better in a crash."
        : `, ${detail.worstDays < g.avgStressed ? "which understates it" : "about the same here, though that isn't reliable"}.`}`;
    const rise = g.avgStressed - g.avgCalm;
    const mech = detail.constantLink - g.avgCalm;
    const share = rise > 0.02 ? mech / rise : NaN;
    v.constantLink = `Here's how much. Hold every coin's link to Bitcoin at its calm-day value, make only Bitcoin's swings as big as on stressed days, and the average correlation comes out at ${detail.constantLink.toFixed(2)}. I measured ${st}. ${
      Number.isNaN(share)
        ? "There's hardly any rise to explain in this window."
        : share > 1.15
          ? "So Bitcoin getting louder is enough to explain all of the rise, and the links between the coins look a bit weaker on rough days, not stronger."
          : share > 0.85
            ? "So nearly all of the rise is Bitcoin getting louder, not the coins changing how they behave."
            : `So Bitcoin getting louder explains about ${Math.max(0, Math.round(share * 100))}% of the rise, and the rest is something else.`}`;
    const z = Math.atanh(Math.min(0.999, Math.max(-0.999, g.avgStressed)));
    const e = 1.96 / Math.sqrt(Math.max(1, g.stressedDays - 3));
    v.regimeSample = `This split has ${g.calmDays} calm days and ${g.stressedDays} stressed ones. If two coins' real correlation were ${st}, ${g.stressedDays} days could show anything from about ${Math.tanh(z - e).toFixed(2)} to ${Math.tanh(z + e).toFixed(2)}.`;
  }

  // Futures
  const worst = Math.min(...R.historicalPnl.map((p) => p.pnl)) / R.exposure.equity;
  const worstDay = R.historicalPnl.find((p) => p.pnl / R.exposure.equity === worst);
  v.worstDay = `For your positions the worst day in the current window is ${worstDay ? date(worstDay.timestamp) : ""}, a loss of ${pct(-worst)}.`;

  // Ladder
  v.betas = `Betas on the current window: ${R.contributions.slice().sort((x, y) => symbols.indexOf(x.symbol) - symbols.indexOf(y.symbol)).map((c) => `${c.symbol} ${c.beta.toFixed(2)}`).join(", ")}.`;

  // Damage
  const byExcess = R.contributions.slice().sort((x, y) => y.esShare - y.exposureShare - (x.esShare - x.exposureShare));
  const top = byExcess[0];
  const total = R.contributions.reduce((a, c) => a + c.componentES, 0);
  v.damageSay =
    n < 2
      ? "With one position, it does all of it."
      : top.esShare - top.exposureShare < 0.02
        ? "Here the losses line up with the sizes. No position is much worse than it looks."
        : `<b>${top.symbol}</b> is ${pct(top.exposureShare, 0)} of the size and ${pct(top.esShare, 0)} of the worst-day losses.`;
  v.eulerCheck = `On your positions the parts are ${R.contributions.map((c) => usd(c.componentES)).join(" + ")}, which adds to ${usd(total)}. Computed directly, ES is ${usd(R.var95.expectedShortfall)}.`;

  // Bad day
  const q = R.var99;
  const lo = Math.min(q.historical, q.parametric, q.cornishFisher);
  const hi = Math.max(q.historical, q.parametric, q.cornishFisher);
  v.badSay = `Three methods put your one-in-a-hundred day between <b>${usd(lo)}</b> and <b>${usd(hi)}</b>, with ${usd(R.exposure.equity)} in the account.`;
  v.cfSay = `In the current window your daily returns have a skew of ${R.performance.skewness.toFixed(2)} and an excess kurtosis of ${R.performance.excessKurtosis.toFixed(2)}, where a normal distribution has zero for both. That gives ${usd(q.historical)} historical, ${usd(q.parametric)} normal and ${usd(q.cornishFisher)} Cornish-Fisher. Average loss beyond the historical limit: ${usd(q.expectedShortfall)}.`;
  return v;
}

/** Everything about the backtests, from results.json. */
export function proofValues(results: BookResult[]): Record<string, string> {
  const by = Object.fromEntries(results.map((r) => [r.id, r]));
  const alt = by["alt-beta"];
  const first = Math.min(...results.map((r) => r.firstDay)) + 120 * 86_400_000;
  const levered = results.filter((r) => r.id !== "spot-hodl");
  const better = levered.filter((r) => r.zero.brierSkillScore > 0);
  const worse = levered.filter((r) => r.zero.brierSkillScore <= 0);
  const major = by["levered-major"];
  const hedged = by.hedged;
  const cf = (r: BookResult) => r.tests["99"].find((t) => t.estimator === "cornish-fisher")!;
  const bin = alt.sample.bins[2];
  const hits = (r: BookResult) => r.ruined.reduce((a, b) => a + b, 0);
  return {
    proofStart: date(first, false),
    trendBug: `On dates where it gave the six altcoins ${pct(bin.meanPredicted, 0)} on average to lose half, that happened ${pct(bin.observedFrequency, 0)} of the time.`,
    calSay: `On the six altcoins it said <b>${pct(alt.zero.meanPredicted, 0)}</b> on average, and it happened <b>${pct(alt.zero.observedRate, 0)}</b> of the time.`,
    skillPlain: `It now beats always guessing the average on ${better.length} of the ${levered.length} portfolios that borrow. It still loses on ${list(worse.map((r) => `"${NAMES[r.id]}"`))}, where losing half happened on only ${hits(hedged)} of ${hedged.ruined.length} dates. On ${NAMES["levered-major"]} it's too gloomy: it says ${pct(major.zero.meanPredicted, 0)} and the real rate was ${pct(major.zero.observedRate, 0)}.`,
    skillTech: `The gain depends on the setup. With a 60-day training window skill on the six altcoins is ${signed(alt.windows[0].skill, 2)}, and with 250 days it's ${signed(alt.windows[2].skill, 2)}. So only one of the three settings beats guessing here. Treat the edge as thin, not as a law.`,
    overlap: `Less than it looks. Starting dates three days apart share 27 of their 30 days, so ${alt.zero.origins} forecasts on the six altcoins hold only about ${alt.zero.effectiveSampleSize} separate months. I don't quote significance for the skill numbers, because with ${alt.zero.effectiveSampleSize} real data points it wouldn't mean much.`,
    varSummary: `At one in a hundred, the plain historical and normal models let too many losses through on every portfolio. The fat-tail model passes on ${results.filter((r) => cf(r).verdict === "pass").length} of ${results.length} and is ${cf(alt).verdict} on the six altcoins, because its misses bunch together.`,
  };
}
