/**
 * Everything the site asks of the engine, in one place.
 *
 * The page never calculates risk itself. The worker and the results script both
 * go through these functions, and these functions call the same engine code the
 * app uses (`../../src/lib/risk`). Two things here are not part of the engine and
 * say so: `constantLinkCorrelation` and `worstDayCorrelation`, which exist to
 * show where the correlation split can mislead.
 */
import { datasetFullHistory } from "@/lib/market/dataset";
import { backtestVar, realisedRuin, type VarExceptionTest } from "@/lib/risk/backtest";
import { buildReport, pricePositions, type SentinelReport } from "@/lib/risk/engine";
import { correlationMatrix, covarianceMatrix, symmetricEigenvalues } from "@/lib/risk/matrix";
import { computeLiquidationRisk, drawdownSeries } from "@/lib/risk/performance";
import { prescribeActions, type PrescribedAction } from "@/lib/risk/prescribe";
import { rollingVolatility } from "@/lib/risk/regime";
import { alignSeries, portfolioPnlSeries } from "@/lib/risk/returns";
import { beta, quantile, stdev } from "@/lib/risk/stats";
import { simulateSurvival, withoutDrift, type SurvivalReport } from "@/lib/risk/survival";
import { computeVar } from "@/lib/risk/var";
import type { Position, PricedPosition, PriceSeries } from "@/lib/types";
import { BACKTEST_PATHS, BENCHMARK, HORIZON, PATHS, STRIDE, TRAIN_WINDOW, type Holding, type Settings } from "./books";

export * from "./books";

export interface Market {
  /** Price series trimmed to the days on which every coin in the book exists. */
  series: PriceSeries[];
  timestamps: number[];
  returns: Record<string, number[]>;
  lastPrice: Record<string, number>;
}

const marketCache = new Map<string, Market>();

export function marketFor(holdings: Holding[]): Market {
  const ids = [...new Set([BENCHMARK, ...holdings.map((h) => h.coinId)])].sort();
  const key = ids.join();
  const cached = marketCache.get(key);
  if (cached) return cached;

  const full = datasetFullHistory(ids);
  // Start at the newest coin's first day, or after a gap longer than a week
  // (Coinbase had XRP delisted for two years).
  const start = Math.max(
    ...full.map((s) => {
      let first = s.timestamps[0];
      for (let i = 1; i < s.timestamps.length; i++) {
        if (s.timestamps[i] - s.timestamps[i - 1] > 7 * 86_400_000) first = s.timestamps[i];
      }
      return first;
    }),
  );
  const series = full.map((s) => {
    const from = s.timestamps.findIndex((t) => t >= start);
    return { ...s, timestamps: s.timestamps.slice(from), prices: s.prices.slice(from) };
  });
  const aligned = alignSeries(series);
  const lastPrice: Record<string, number> = {};
  for (const s of series) lastPrice[s.coinId] = s.prices[s.prices.length - 1];
  const market = { series, timestamps: aligned.timestamps, returns: aligned.returns, lastPrice };
  marketCache.set(key, market);
  return market;
}

export function toPositions(holdings: Holding[], lastPrice: Record<string, number>): Position[] {
  return holdings.map((h, i) => ({
    id: `p${i}`,
    coinId: h.coinId,
    symbol: h.symbol,
    quantity: ((h.side === "short" ? -1 : 1) * h.money * h.leverage) / lastPrice[h.coinId],
    entryPrice: lastPrice[h.coinId],
    leverage: h.leverage,
    venue: h.leverage > 1 ? "perp" : "spot",
  }));
}

export interface Setup {
  market: Market;
  positions: Position[];
  priced: PricedPosition[];
  /** Full-history daily returns, one row per position. */
  matrix: number[][];
}

export function setup(holdings: Holding[]): Setup {
  const market = marketFor(holdings);
  const positions = toPositions(holdings, market.lastPrice);
  const priced = pricePositions(positions, market.lastPrice);
  return { market, positions, priced, matrix: priced.map((p) => market.returns[p.coinId]) };
}

const tail = (rows: number[][], n: number) => rows.map((r) => r.slice(-n));

/* ---------------------------------------------------------------- futures */

export interface Futures {
  report: SurvivalReport;
  steps: number;
  /** paths * (horizon + 1) equity fractions, row by row. */
  equity: Float32Array;
  /** First ruined day per path, 0 when it survives. */
  ruinDay: Uint8Array;
  /** paths * horizon indexes into `days`. */
  source: Uint16Array;
  /** Timestamps of the history the futures were cut from. */
  days: number[];
  /** Portfolio return on each of those days, on the simulated (mean-removed) history. */
  dayReturn: number[];
  closed: { path: number; day: number; symbol: string }[];
}

export function futures(holdings: Holding[], s: Settings, paths = PATHS): Futures {
  const { market, priced, matrix } = setup(holdings);
  const history = tail(matrix, s.lookback);
  const n = history[0].length;
  const steps = s.horizon + 1;
  const equity = new Float32Array(paths * steps);
  const ruinDay = new Uint8Array(paths);
  const source = new Uint16Array(paths * s.horizon);
  const closed: Futures["closed"] = [];
  const report = simulateSurvival(priced, history, {
    horizonDays: s.horizon,
    ruinThreshold: s.ruin,
    blockLength: s.blockLength,
    drift: s.drift,
    paths,
    onPath: (path, index) => {
      equity.set(path.equity, index * steps);
      source.set(path.sourceDays, index * s.horizon);
      ruinDay[index] = path.ruinedOnDay ?? 0;
      for (const c of path.closed) closed.push({ path: index, day: c.day, symbol: priced[c.position].symbol });
    },
  });
  const own = priced.reduce((a, p) => a + p.equity, 0);
  const used = s.drift === "zero" ? withoutDrift(history) : history;
  return {
    report, steps, equity, ruinDay, source, closed,
    days: market.timestamps.slice(-n),
    dayReturn: portfolioPnlSeries(priced.map((p) => p.notional), used).map((x) => x / own),
  };
}

/* ----------------------------------------------------------------- report */

export interface RegimeDetail {
  /** Per day: 0 calm, 1 stressed, 2 left out. */
  regime: number[];
  vol: number[];
  calmCut: number;
  stressCut: number;
  eigenCalm: number[];
  eigenStressed: number[];
  /** Average correlation on BTC's worst quarter of days: the tempting method. */
  worstDays: number;
  /** Average stressed correlation if only BTC's own swings had grown. */
  constantLink: number;
}

export interface FullReport {
  report: SentinelReport;
  detail: RegimeDetail | null;
  days: number[];
}

const pairAverage = (m: number[][], w: number[]) => {
  let num = 0;
  let den = 0;
  for (let i = 0; i < w.length; i++) {
    for (let j = i + 1; j < w.length; j++) {
      num += m[i][j] * w[i] * w[j];
      den += w[i] * w[j];
    }
  }
  return den > 0 ? num / den : 0;
};

/** Correlation measured on the benchmark's worst quarter of days. Not in the engine. */
function worstDayCorrelation(rows: number[][], bench: number[], w: number[]): number {
  const cut = quantile(bench, 0.25);
  const idx = bench.flatMap((b, t) => (b <= cut ? [t] : []));
  return pairAverage(correlationMatrix(rows.map((r) => idx.map((t) => r[t]))), w);
}

/**
 * Correlation the stressed days would show if nothing about the coins had
 * changed except the size of BTC's swings. Not in the engine.
 *
 * One-factor model: r_i = beta_i * r_btc + e_i, with beta_i and var(e_i) taken
 * from the calm days and var(r_btc) from the stressed ones. This is the effect
 * Boyer, Gibson and Loretan describe: correlation rises with the variance of the
 * shared factor even when the link between two assets is constant.
 */
function constantLinkCorrelation(
  calmRows: number[][], calmBench: number[], stressedBench: number[], w: number[],
): number {
  const factor = stdev(stressedBench) ** 2;
  const fits = calmRows.map((r) => {
    const b = beta(r, calmBench);
    return { b, noise: Math.max(0, stdev(r) ** 2 - b * b * stdev(calmBench) ** 2) };
  });
  const m = fits.map((x) =>
    fits.map((y) => (x.b * y.b * factor) / Math.sqrt((x.b ** 2 * factor + x.noise) * (y.b ** 2 * factor + y.noise))),
  );
  return pairAverage(m, w);
}

export function fullReport(holdings: Holding[], s: Settings): FullReport {
  const { market, positions, priced, matrix } = setup(holdings);
  const series = market.series.map((x) => ({
    ...x,
    timestamps: x.timestamps.slice(-(s.lookback + 1)),
    prices: x.prices.slice(-(s.lookback + 1)),
  }));
  const report = buildReport(positions, series, market.lastPrice, "live", {
    horizonDays: s.horizon,
    ruinThreshold: s.ruin,
    skipPrescription: true,
    paths: 200,
  });

  const rows = tail(matrix, s.lookback);
  const bench = market.returns[BENCHMARK].slice(-s.lookback);
  let detail: RegimeDetail | null = null;
  if (priced.length > 1 && report.regimes.calmDays > 0) {
    const vol = rollingVolatility(bench, 7);
    const stressCut = quantile(vol, 0.75);
    const calmCut = quantile(vol, 0.5);
    const regime = vol.map((v) => (v >= stressCut ? 1 : v <= calmCut ? 0 : 2));
    const pick = (r: number[], k: number) => r.filter((_, t) => regime[t] === k);
    const w = priced.map((p) => p.weight);
    detail = {
      regime, vol, calmCut, stressCut,
      eigenCalm: symmetricEigenvalues(report.regimes.calm),
      eigenStressed: symmetricEigenvalues(report.regimes.stressed),
      worstDays: worstDayCorrelation(rows, bench, w),
      constantLink: constantLinkCorrelation(rows.map((r) => pick(r, 0)), pick(bench, 0), pick(bench, 1), w),
    };
  }
  return { report, detail, days: market.timestamps.slice(-bench.length) };
}

export function fixes(holdings: Holding[], s: Settings): { baseline: number; actions: PrescribedAction[]; paths: number } {
  const { priced, matrix } = setup(holdings);
  const index: Record<string, number> = {};
  priced.forEach((p, i) => (index[p.coinId] = i));
  const r = prescribeActions(priced, tail(matrix, s.lookback), index, { horizonDays: s.horizon, ruinThreshold: s.ruin });
  return { baseline: r.baselineRuinProbability, actions: r.actions, paths: r.evaluationPaths };
}

/** Chance of touching the liquidation price within 1..90 days, per position. */
export function touchCurves(holdings: Holding[], s: Settings) {
  const { priced, matrix } = setup(holdings);
  const vol: Record<string, number> = {};
  priced.forEach((p, i) => (vol[p.coinId] = stdev(matrix[i].slice(-s.lookback))));
  const horizons = Array.from({ length: 90 }, (_, i) => i + 1);
  return priced
    .filter((p) => p.leverage > 1)
    .map((p) => {
      const at = horizons.map((h) => computeLiquidationRisk([p], vol, h)[0]);
      return {
        symbol: p.symbol, side: at[0].side, leverage: p.leverage, price: at[0].price,
        liquidationPrice: at[0].liquidationPrice, distance: at[0].distancePct,
        dailyVol: vol[p.coinId], touch: at.map((a) => a.probTouch30d),
      };
    });
}

/* ------------------------------------------------------------- validation */

export function originsFor(days: number): number[] {
  const out: number[] = [];
  for (let t = TRAIN_WINDOW; t + HORIZON <= days; t += STRIDE) out.push(t);
  return out;
}

/** One forecast from the walk-forward test, seeded exactly as the engine seeds it. */
export function forecastAt(su: Setup, origin: number, drift: "zero" | "sample" = "zero", withPaths = false) {
  const training = su.matrix.map((r) => r.slice(origin - TRAIN_WINDOW, origin));
  const paths: number[][] = [];
  const report = simulateSurvival(su.priced, training, {
    horizonDays: HORIZON, paths: BACKTEST_PATHS, ruinThreshold: 0.5, drift, seed: origin,
    onPath: withPaths ? (p) => paths.push(p.equity) : undefined,
  });
  return {
    probability: report.ruinProbability,
    ruined: realisedRuin(su.priced, su.matrix, origin, HORIZON, 0.5),
    curve: report.curve,
    paths,
  };
}

/** What the account really did over the 30 days after `origin`. */
export function actualPath(su: Setup, origin: number): number[] {
  const window = su.matrix.map((r) => r.slice(origin, origin + HORIZON));
  const series = drawdownSeries(su.market.timestamps.slice(origin), su.priced, window);
  return [1, ...series.map((d) => d.equityIndex)];
}

export interface VarStrip {
  timestamps: number[];
  /** Portfolio return each scored day, as a fraction of the account. */
  pnl: number[];
  /** The 99% and 95% limits forecast the day before, per model. */
  limits: Record<"99" | "95", Record<"historical" | "parametric" | "cornish-fisher", number[]>>;
  tests: { "99": VarExceptionTest[]; "95": VarExceptionTest[] };
}

export function varStrip(holdings: Holding[]): VarStrip {
  const { market, priced, matrix } = setup(holdings);
  const notionals = priced.map((p) => p.notional);
  const own = priced.reduce((a, p) => a + p.equity, 0);
  const pnl = portfolioPnlSeries(notionals, matrix);
  const empty = () => ({ historical: [] as number[], parametric: [] as number[], "cornish-fisher": [] as number[] });
  const limits = { "99": empty(), "95": empty() };
  for (let t = TRAIN_WINDOW; t < pnl.length; t++) {
    const train = pnl.slice(t - TRAIN_WINDOW, t);
    const cov = covarianceMatrix(matrix.map((r) => r.slice(t - TRAIN_WINDOW, t)));
    for (const c of ["99", "95"] as const) {
      const v = computeVar(train, notionals, cov, own, Number(c) / 100);
      limits[c].historical.push(v.historical / own);
      limits[c].parametric.push(v.parametric / own);
      limits[c]["cornish-fisher"].push(v.cornishFisher / own);
    }
  }
  return {
    timestamps: market.timestamps.slice(TRAIN_WINDOW + 1),
    pnl: pnl.slice(TRAIN_WINDOW).map((x) => x / own),
    limits,
    tests: {
      "99": backtestVar(priced, matrix, { confidence: 0.99, trainWindow: TRAIN_WINDOW }),
      "95": backtestVar(priced, matrix, { confidence: 0.95, trainWindow: TRAIN_WINDOW }),
    },
  };
}
