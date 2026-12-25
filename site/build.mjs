// Builds the site into dist/. The engine comes straight from ../src/lib/risk.
import { build } from "esbuild";
import katex from "katex";
import { execFileSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname;
const repo = join(here, "..");
const src = join(here, "src");
const dist = join(here, "dist");
const engine = join(repo, "src/lib/risk");
// Pinned to the commit being built, so the line numbers always match the code shown.
const GITHUB = `https://github.com/Abdul-jaybar/sentinel/blob/${process.env.VERCEL_GIT_COMMIT_SHA || "main"}/src/lib/risk`;

await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, "fonts"), { recursive: true });

const shared = { bundle: true, minify: true, tsconfig: join(repo, "tsconfig.json"), logLevel: "error", legalComments: "none" };
await Promise.all([
  build({ ...shared, entryPoints: [join(src, "main.ts")], outfile: join(dist, "main.js"), format: "esm", target: "es2022" }),
  build({ ...shared, entryPoints: [join(src, "worker.ts")], outfile: join(dist, "worker.js"), format: "iife", target: "es2022" }),
  build({ ...shared, entryPoints: [join(src, "bake.ts")], outfile: join(dist, ".bake.mjs"), format: "esm", platform: "node" }),
]);
const values = JSON.parse(execFileSync(process.execPath, [join(dist, ".bake.mjs")], { maxBuffer: 1e8 }).toString());
await rm(join(dist, ".bake.mjs"));

/* ---- html ---- */
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const files = Object.fromEntries(await Promise.all((await readdir(engine)).map(async (f) => [f, await readFile(join(engine, f), "utf8")])));

/** The source of an exported function, from its declaration to the closing brace in column 0. */
function source(file, fn) {
  const text = files[file];
  const start = text.indexOf(`export function ${fn}(`);
  if (start < 0) throw new Error(`${fn} is not in ${file}`);
  const end = text.indexOf("\n}\n", start) + 2;
  return { code: text.slice(start, end), line: text.slice(0, start).split("\n").length, last: text.slice(0, end).split("\n").length };
}
function range(file, from, to) {
  const text = files[file];
  const start = text.indexOf(from);
  const end = text.indexOf(to, start) + to.length;
  if (start < 0 || end < start) throw new Error(`Snippet moved in ${file}`);
  return { code: text.slice(start, end).replace(/^ {6}/gm, ""), line: text.slice(0, start).split("\n").length, last: text.slice(0, end).split("\n").length };
}
const paint = (code) => escape(code).replace(/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|\b(const|let|for|if|else|return|continue|export|function|new|of|number|boolean|null)\b/g, (_, c, k) => (c ? `<i>${c}</i>` : `<b>${k}</b>`));

let html = await readFile(join(src, "index.html"), "utf8");
const attr = (tag, name) => tag.match(new RegExp(`${name}="([^"]*)"`))?.[1];
html = html.replace(/<code-view ([^>]*)><\/code-view>/g, (tag) => {
  const file = attr(tag, "file");
  const s = attr(tag, "fn") ? source(file, attr(tag, "fn")) : range(file, unescape(attr(tag, "from")), unescape(attr(tag, "to")));
  return `<figure class="code"><figcaption>${attr(tag, "caption") ?? "The code"} <a href="${GITHUB}/${file}#L${s.line}-L${s.last}">${file}, line ${s.line}</a></figcaption><pre tabindex="0"><code>${paint(s.code)}</code></pre></figure>`;
});
html = html.replace(/<source-link ([^>]*)><\/source-link>/g, (tag) => {
  const file = attr(tag, "file");
  const s = source(file, attr(tag, "fn"));
  return `<p><a href="${GITHUB}/${file}#L${s.line}-L${s.last}"><code>${attr(tag, "fn")}</code></a></p>`;
});

const about = {
  "engine.ts": "runs everything in order and builds the report", "returns.ts": "lines up price histories by day, profit and loss", "stats.ts": "mean, quantiles, skew, kurtosis, normal distribution and its inverse",
  "matrix.ts": "covariance, correlation, Jacobi eigenvalues, Cholesky", "regime.ts": "calm and stressed correlation, independent bets", "survival.ts": "the block bootstrap simulation", "cascade.ts": "liquidation prices and the ladder",
  "stress.ts": "real and what-if crashes", "var.ts": "three value-at-risk models, expected shortfall split", "performance.ts": "drawdown, Sharpe, Sortino, touch probability", "prescribe.ts": "searches for the cheapest fix",
  "backtest.ts": "Kupiec, Christoffersen, Brier and the walk-forward test", "alerts.ts": "warning rules with their thresholds", "narrate.ts": "the app's written summary, no AI involved",
};
const count = (f) => files[f].split("\n").length - 1;
for (const f of Object.keys(files)) if (!about[f]) throw new Error(`Describe ${f} in build.mjs`);
html = html.replace("<module-table></module-table>", `<div class="scroll"><table class="files"><thead><tr><th scope="col">File</th><th scope="col">What it does</th><th scope="col">Lines</th></tr></thead><tbody>${Object.keys(about).map((f) => `<tr><th scope="row"><a href="${GITHUB}/${f}"><code>${f}</code></a></th><td>${about[f]}</td><td>${count(f)}</td></tr>`).join("")}</tbody></table></div>`);
const tests = (await Promise.all((await readdir(join(repo, "tests"))).map((f) => readFile(join(repo, "tests", f), "utf8")))).join("\n").match(/^\s*it\(/gm).length;
const lines = Object.keys(files).reduce((a, f) => a + count(f), 0);
// Some tests are generated in loops, so the source only gives a lower bound.
html = html.replace('<build-count what="tests"></build-count>', `${Math.floor(tests / 50) * 50}+`).replace('<build-count what="lines"></build-count>', lines.toLocaleString("en-US"));

for (const [k, v] of Object.entries(values)) html = html.replaceAll(new RegExp(`(<([a-z0-9]+)[^>]*data-v="${k}"[^>]*>)(</\\2>)`, "g"), (_, open, __, close) => open + v + close);
const missing = [...html.matchAll(/data-v="(\w+)"/g)].map((m) => m[1]).filter((k) => !(k in values) && !["labSay", "fixNoise"].includes(k));
if (missing.length) throw new Error(`No value for ${missing}`);

const tex = (code, display) => katex.renderToString(unescape(code), { displayMode: display, output: "htmlAndMathml", strict: "error" });
html = html.replace(/<texd>([\s\S]*?)<\/texd>/g, (_, c) => `<div class="eq">${c.split(/\s*\\qquad\s*/).map((part) => tex(part, true)).join("")}</div>`).replace(/<tex>([\s\S]*?)<\/tex>/g, (_, c) => tex(c, false));
await writeFile(join(dist, "index.html"), html);

/* ---- css and fonts ---- */
const modules = join(here, "node_modules");
let math = await readFile(join(modules, "katex/dist/katex.min.css"), "utf8");
const wanted = new Set();
math = math.replace(/src:url\(fonts\/([\w-]+)\.woff2\) format\("woff2"\)[^;}]*/g, (_, f) => { wanted.add(f); return `src:url(/fonts/${f}.woff2) format("woff2")`; });
for (const f of wanted) await cp(join(modules, "katex/dist/fonts", `${f}.woff2`), join(dist, "fonts", `${f}.woff2`));
for (const [name, out] of [["hubot-sans", "hubot"], ["mona-sans", "mona"]]) await cp(join(modules, `@fontsource-variable/${name}/files/${name}-latin-standard-normal.woff2`), join(dist, "fonts", `${out}.woff2`));
const css = await build({ stdin: { contents: math + (await readFile(join(src, "site.css"), "utf8")), loader: "css" }, minify: true, write: false, target: ["chrome111", "safari16.4", "firefox113"] });
await writeFile(join(dist, "site.css"), css.outputFiles[0].text);
await cp(join(src, "favicon.svg"), join(dist, "favicon.svg"));
console.log(`Built. At least ${tests} tests, ${lines} engine lines.`);
