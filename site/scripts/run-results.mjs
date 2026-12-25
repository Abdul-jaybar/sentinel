// Rebuilds src/results.json from the current engine: `npm run results`
import { build } from "esbuild";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = new URL("..", import.meta.url).pathname;
const out = join(await mkdtemp(join(tmpdir(), "sentinel-")), "results.mjs");
await build({ entryPoints: [join(root, "src/results-run.ts")], bundle: true, platform: "node", format: "esm", outfile: out, tsconfig: join(root, "../tsconfig.json"), logLevel: "error" });

const ids = ["alt-beta", "levered-major", "hedged", "spot-hodl"];
const books = await Promise.all(ids.map(async (id) => JSON.parse((await run(process.execPath, [out, id], { maxBuffer: 1e8 })).stdout)));
await writeFile(join(root, "src/results.json"), JSON.stringify(books, (k, v) => (typeof v === "number" && !Number.isInteger(v) ? Number(v.toPrecision(8)) : v)) + "\n");
for (const b of books) {
  console.log(b.id, new Date(b.firstDay).toISOString().slice(0, 10), `${b.zero.origins} starts, forecast ${(b.zero.meanPredicted * 100).toFixed(1)}%, actual ${(b.zero.observedRate * 100).toFixed(1)}%, skill ${b.zero.brierSkillScore.toFixed(3)} (with trend ${b.sample.brierSkillScore.toFixed(3)}), windows ${b.windows.map((w) => `${w.days}:${w.skill.toFixed(3)}`).join(" ")}`);
  for (const t of b.tests["99"]) console.log("   99%", t.estimator, `${t.exceptions}/${t.observations}`, `${(t.exceptionRate * 100).toFixed(2)}%`, t.verdict, t.conditionalCoverageP.toFixed(4));
}
