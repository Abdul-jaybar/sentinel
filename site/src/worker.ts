import { actualPath, fixes, forecastAt, fullReport, futures, originsFor, setup, touchCurves, varStrip, type Holding, type Settings } from "./bridge";

export type Request =
  | { kind: "futures" | "report" | "fixes"; id: number; holdings: Holding[]; settings: Settings }
  | { kind: "strip" | "sweep"; id: number; holdings: Holding[] }
  | { kind: "origin"; id: number; holdings: Holding[]; index: number };

const scope = self as unknown as { onmessage: (e: MessageEvent<Request>) => void; postMessage(m: unknown, t?: Transferable[]): void };

scope.onmessage = ({ data: q }) => {
  try {
    if (q.kind === "futures") {
      const f = futures(q.holdings, q.settings);
      scope.postMessage({ id: q.id, ok: f }, [f.equity.buffer, f.ruinDay.buffer, f.source.buffer]);
    } else if (q.kind === "report") {
      scope.postMessage({ id: q.id, ok: { ...fullReport(q.holdings, q.settings), touch: touchCurves(q.holdings, q.settings) } });
    } else if (q.kind === "fixes") {
      scope.postMessage({ id: q.id, ok: fixes(q.holdings, q.settings) });
    } else if (q.kind === "strip") {
      scope.postMessage({ id: q.id, ok: varStrip(q.holdings) });
    } else {
      const su = setup(q.holdings);
      const origins = originsFor(su.matrix[0].length);
      if (q.kind === "origin") {
        const t = origins[Math.min(q.index, origins.length - 1)];
        scope.postMessage({ id: q.id, ok: { ...forecastAt(su, t, "zero", true), actual: actualPath(su, t), date: su.market.timestamps[t], end: su.market.timestamps[t + 30] } });
      } else {
        const probability: number[] = [];
        const ruined: number[] = [];
        const started = performance.now();
        origins.forEach((t, i) => {
          const f = forecastAt(su, t);
          probability.push(f.probability);
          ruined.push(f.ruined ? 1 : 0);
          if (i % 12 === 0) scope.postMessage({ id: q.id, progress: (i + 1) / origins.length, probability: probability.slice(), ruined: ruined.slice() });
        });
        scope.postMessage({ id: q.id, ok: { probability, ruined, ms: performance.now() - started } });
      }
    }
  } catch (e) {
    scope.postMessage({ id: q.id, error: String((e as Error)?.message ?? e) });
  }
};
