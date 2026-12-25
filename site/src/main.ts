import type { ReliabilityBin } from "@/lib/risk/backtest";
import type { PrescribedAction } from "@/lib/risk/prescribe";
import { BOOKS, COINS, DEFAULTS, type Book, type Holding, type Settings } from "./books";
import type { FullReport, Futures, VarStrip } from "./bridge";
import { bar, C, drawField, hideTip, hover, limit, line, rule, scale, showTip, svg, text, type FieldBox, type FieldData } from "./draw";
import { date, list, pct, short, signed, usd } from "./format";
import results from "./results.json";
import { heroValues, NAMES, proofValues, reportValues, ruinWord, type BookResult } from "./values";

const RESULTS = results as unknown as BookResult[];
const $ = <T extends HTMLElement = HTMLElement>(s: string, from: ParentNode = document) => from.querySelector(s) as T;
const $$ = <T extends HTMLElement = HTMLElement>(s: string, from: ParentNode = document) => [...from.querySelectorAll(s)] as T[];
const calm = matchMedia("(prefers-reduced-motion: reduce)");

/* ------------------------------------------------------------ worker */
const worker = new Worker("/worker.js");
let nextId = 1;
const waiting = new Map<number, { ok(v: unknown): void; no(e: Error): void; progress?(m: { progress: number; probability: number[]; ruined: number[] }): void }>();
worker.onmessage = ({ data }) => {
  const w = waiting.get(data.id);
  if (!w) return;
  if ("progress" in data) return w.progress?.(data);
  waiting.delete(data.id);
  if (data.error) w.no(new Error(data.error));
  else w.ok(data.ok);
};
function ask<T>(kind: string, extra: object, progress?: (m: { progress: number; probability: number[]; ruined: number[] }) => void): Promise<T> {
  const id = nextId++;
  return new Promise<T>((ok, no) => {
    waiting.set(id, { ok: ok as (v: unknown) => void, no, progress });
    worker.postMessage({ kind, id, ...extra });
  });
}

/* ------------------------------------------------------------- state */
interface Touch { symbol: string; side: string; leverage: number; price: number; liquidationPrice: number; distance: number; dailyVol: number; touch: number[] }
type Report = FullReport & { touch: Touch[] };

let book: Book = structuredClone(BOOKS[0]);
let settings: Settings = { ...DEFAULTS };
let fut: Futures | null = null;
let rep: Report | null = null;
let fix: { baseline: number; actions: PrescribedAction[]; paths: number } | null = null;
let strip: VarStrip | null = null;
/** The stock portfolio the current one started from, while it is still unchanged. */
const stock = () => {
  const b = BOOKS.find((x) => x.id === book.id);
  return b && JSON.stringify(b.holdings) === JSON.stringify(book.holdings) ? RESULTS.find((r) => r.id === b.id)! : null;
};
const money = () => book.holdings.reduce((a, h) => a + h.money, 0);

const fill = (values: Record<string, string>) => {
  for (const [k, v] of Object.entries(values)) for (const el of $$(`[data-v="${k}"]`)) {
    const html = v.replace(/<tex>.*?<\/tex>/g, () => el.querySelector(".katex")?.outerHTML ?? "");
    if (el.innerHTML !== html) el.innerHTML = html;
  }
};

/* ----------------------------------------------------------- hero */
const heroCanvas = $<HTMLCanvasElement>("#field canvas");
const heroBox = (): FieldBox => {
  const wide = heroCanvas.clientWidth > 760;
  return { left: wide ? $(".hero-panel").offsetLeft + $(".hero-panel").offsetWidth + 26 : 16, right: wide ? 24 : 12, top: wide ? 64 : 8, bottom: wide ? 40 : 30, max: 2, hist: wide ? 96 : 44, alpha: wide ? 0.11 : 0.045 };
};
const fieldData = (f: Futures): FieldData => ({
  steps: f.steps, count: f.ruinDay.length, money: money(),
  value: (p, s) => f.equity[p * f.steps + s], ruin: (p) => f.ruinDay[p],
  ruinAt: 1 - settings.ruin, ruinLabel: `${usd(money() * (1 - settings.ruin))}, ${ruinWord(settings)} gone`,
});
let sweep = 0;
function paintHero(animate: boolean) {
  if (!fut) return;
  cancelAnimationFrame(sweep);
  const d = fieldData(fut);
  if (!animate || calm.matches) return drawField(heroCanvas, d, heroBox());
  const t0 = performance.now();
  const tick = (t: number) => {
    const k = Math.min(1, (t - t0) / 1500);
    drawField(heroCanvas, d, heroBox(), k < 1 ? 1 - (1 - k) ** 2 : 1);
    if (k < 1) sweep = requestAnimationFrame(tick);
  };
  sweep = requestAnimationFrame(tick);
}

/* --------------------------------------------------------- recompute */
let running = false;
let again: { animate: boolean } | null = null;
let settle = 0;
let epoch = 0;

/** Futures first, as fast as the worker can go. The rest follows once things stop moving. */
async function update(animate = false) {
  clearTimeout(settle);
  epoch++;
  if (running) { again = { animate }; return; }
  running = true;
  try {
    fut = await ask<Futures>("futures", { holdings: book.holdings, settings });
    fill(heroValues(book, settings, fut));
    $(".answer strong").classList.toggle("none", !fut.ruinDay.some(Boolean));
    paintHero(animate);
    paintFutures();
  } catch (e) {
    console.error(e);
  } finally {
    running = false;
  }
  if (again) { const a = again; again = null; return update(a.animate); }
  settle = window.setTimeout(updateRest, 160);
}

async function updateRest() {
  const mine = epoch;
  const holdings = structuredClone(book.holdings);
  const r = await ask<Report>("report", { holdings, settings });
  if (mine !== epoch) return;
  rep = r;
  fill(reportValues(book, rep));
  paintReport();
  $("#fixes").setAttribute("aria-busy", "true");
  const x = await ask<typeof fix>("fixes", { holdings, settings });
  if (mine !== epoch) return;
  fix = x;
  paintFixes();
  const s = await ask<VarStrip>("strip", { holdings });
  if (mine !== epoch) return;
  strip = s;
  paintVar();
  swept = null;
  await pickOrigin(Math.min(originIndex, origins().length - 1));
  paintTimeline();
  paintRerun();
}

function setBook(b: Book, animate = false) {
  book = b;
  syncControls();
  void update(animate);
}

/* ----------------------------------------------------------- controls */
const lev = $<HTMLInputElement>("#lev");
const track = (el: HTMLInputElement) => el.style.setProperty("--p", `${((+el.value - +el.min) / (+el.max - +el.min)) * 100}%`);
function syncControls() {
  const avg = book.holdings.reduce((a, h) => a + h.money * h.leverage, 0) / money();
  if (document.activeElement !== lev) lev.value = String(Math.round(avg * 2) / 2);
  track(lev);
  for (const b of $$<HTMLButtonElement>("#book-chips button")) b.setAttribute("aria-pressed", String(b.value === book.id));
  for (const g of $$(".lab .seg")) for (const b of $$<HTMLButtonElement>("button", g))
    b.setAttribute("aria-pressed", String(String(settings[g.dataset.set as "drift" | "blockLength"]) === b.value));
}
lev.addEventListener("input", () => {
  const v = +lev.value;
  book = { id: book.id, holdings: book.holdings.map((h) => ({ ...h, leverage: v })) };
  syncControls();
  void update();
});
const chips = (host: HTMLElement, onPick: (b: Book) => void) => {
  host.innerHTML = BOOKS.map((b) => `<button type="button" value="${b.id}">${NAMES[b.id]}</button>`).join("");
  host.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (b) onPick(structuredClone(BOOKS.find((x) => x.id === b.value)!));
  });
};
chips($("#book-chips"), (b) => setBook(b, true));
for (const g of $$(".lab .seg")) g.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  if (g.dataset.set === "drift") settings.drift = b.value as Settings["drift"];
  else settings.blockLength = +b.value;
  syncControls();
  void update();
});

/* --------------------------------------------------- leverage primer */
const lLev = $<HTMLInputElement>("#l-lev");
const lDrop = $<HTMLInputElement>("#l-drop");
const mmr = (l: number) => (l >= 50 ? 0.004 : l >= 20 ? 0.005 : l >= 10 ? 0.0075 : l >= 5 ? 0.01 : 0.005);
function paintLeverage() {
  const L = +lLev.value;
  const drop = +lDrop.value / 100;
  const worth = 100 * L * (1 - drop);
  const left = 100 - 100 * L * drop;
  const closeAt = L > 1 ? 1 - (1 - 1 / L) / (1 - mmr(L)) : 1;
  const closed = L > 1 && left <= mmr(L) * worth;
  const host = $("#rig-leverage");
  const full = 100 * L;
  $(".lent", host).style.flexBasis = `${((full - 100) / full) * 100}%`;
  $(".yours", host).style.flexBasis = `${(Math.max(0, closed ? 0 : left) / full) * 100}%`;
  $(".gone", host).style.flexBasis = `${((closed ? 100 : 100 - left) / full) * 100}%`;
  host.classList.toggle("closed", closed);
  $("[data-l=lev]").textContent = `${L}x`;
  $("[data-l=drop]").textContent = `${short(drop * 100)}%`;
  $("[data-l=say]").innerHTML = closed
    ? `<b>Closed out.</b> At ${L}x, a fall of ${pct(closeAt)} is enough, and your $100 is gone.`
    : L === 1
      ? `Nothing borrowed. Your $100 is now <b>${usd(left)}</b>, and nobody can close you out.`
      : `You control ${usd(full)}. Your $100 is now <b>${usd(left)}</b>. A fall of ${pct(closeAt)} closes you out.`;
  track(lLev);
  track(lDrop);
}
lLev.addEventListener("input", paintLeverage);
lDrop.addEventListener("input", paintLeverage);

/* ---------------------------------------------------------- futures */
let spliceAt = 0;
function paintFutures() {
  if (!fut) return;
  const f = fut;
  const r = f.report;
  spliceAt = Math.min(spliceAt, f.ruinDay.length - 1);
  paintSplice();

  // Fan
  svg($("#fan"), `Range of account values over ${settings.horizon} days`, (w, h) => {
    const top = Math.max(1.4, Math.min(3, Math.ceil(r.curve[r.curve.length - 1].p95 * 5) / 5));
    const x = scale(0, settings.horizon, 58, w - 12);
    const y = scale(0, top, h - 28, 10);
    const area = (a: "p05" | "p25", b: "p95" | "p75") => `${line(r.curve.map((p) => [x(p.day), y(Math.min(top, p[b]))]))}${line(r.curve.slice().reverse().map((p) => [x(p.day), y(p[a])])).replace("M", "L")}Z`;
    const ticks = [0, 0.5, 1, 1.5, 2, 2.5, 3].filter((t) => t <= top);
    return ticks.map((t) => rule(58, y(t), w - 12, y(t)) + text(50, y(t) + 4, usd(t * money()), { a: "end", c: C.ink3 })).join("") +
      `<path d="${area("p05", "p95")}" fill="${C.ice}" opacity=".2"/><path d="${area("p25", "p75")}" fill="${C.ice}" opacity=".42"/>` +
      `<path d="${line(r.curve.map((p) => [x(p.day), y(p.p50)]))}" fill="none" stroke="${C.ink}" stroke-width="2"/>` +
      limit(58, y(1 - settings.ruin), w - 12, y(1 - settings.ruin)) + dayTicks(x, h);
  });
  hover($("#fan"), { x0: 58, x1: $("#fan").clientWidth - 12, y0: 10, y1: 292 }, (px) => {
    const w = $("#fan").clientWidth;
    const x = scale(0, settings.horizon, 58, w - 12);
    const p = r.curve[Math.round(x.invert(px))];
    const m = money();
    return p && { x: x(p.day), html: `<b>Day ${p.day}</b><br>middle ${usd(p.p50 * m)}<br>half between ${usd(p.p25 * m)} and ${usd(p.p75 * m)}<br>nine in ten between ${usd(p.p05 * m)} and ${usd(p.p95 * m)}` };
  });

  // Survival
  svg($("#surv"), `Chance of not having lost ${ruinWord(settings)}, by day`, (w, h) => {
    const x = scale(0, settings.horizon, 46, w - 54);
    const y = scale(0, 1, h - 28, 10);
    const end = r.curve[r.curve.length - 1];
    let d = "";
    r.curve.forEach((p, i) => (d += i ? `H${x(p.day).toFixed(1)}V${y(p.survival).toFixed(1)}` : `M${x(0)} ${y(1)}`));
    return [0, 0.25, 0.5, 0.75, 1].map((t) => rule(46, y(t), w - 54, y(t)) + text(38, y(t) + 4, pct(t, 0), { a: "end", c: C.ink3 })).join("") +
      `<path d="${d}V${y(0)}H${x(0)}Z" fill="${C.ice}" opacity=".12"/><path d="${d}" fill="none" stroke="${C.ice}" stroke-width="2"/>` +
      `<circle cx="${x(end.day)}" cy="${y(end.survival)}" r="5" fill="${C.ice}" stroke="${C.ground}" stroke-width="2"/>` +
      text(x(end.day) + 10, y(end.survival) + 5, pct(end.survival, 0), { c: C.ink, w: 600 }) + dayTicks(x, h);
  });
  hover($("#surv"), { x0: 46, x1: $("#surv").clientWidth - 54, y0: 10, y1: 292 }, (px) => {
    const x = scale(0, settings.horizon, 46, $("#surv").clientWidth - 54);
    const p = r.curve[Math.round(x.invert(px))];
    return p && { x: x(p.day), html: `<b>Day ${p.day}</b><br>${pct(p.survival)} still fine` };
  });

  const never = "never here";
  $("#fut-stats").innerHTML = [
    [`lose ${ruinWord(settings)}`, pct(r.ruinProbability)],
    ["at least one liquidation", pct(r.liquidationProbability)],
    ["everything liquidated", pct(r.totalWipeoutProbability)],
    [`typical day it happens`, r.medianDaysToRuin === null ? never : `day ${Math.round(r.medianDaysToRuin)}`],
    ["average worst dip", pct(r.expectedMaxDrawdown, 0)],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("");
  const plain = settings.drift === "zero" && settings.blockLength === 5;
  $("[data-v=labSay]").innerHTML = `Chance of losing ${ruinWord(settings)} with these settings: <b>${pct(r.ruinProbability)}</b>. ${plain ? "This is the engine's default, and the page uses it everywhere." : "The whole page is running on this now."}`;
}
const dayTicks = (x: ReturnType<typeof scale>, h: number) => {
  const H = settings.horizon;
  return [0, H / 3, (2 * H) / 3, H].map((d, i) => text(x(d), h - 8, i ? `day ${Math.round(d)}` : "today", { a: i === 3 ? "end" : i ? "middle" : "start", c: C.ink3 })).join("");
};

/** One future, and the real days it was cut from. */
function paintSplice() {
  if (!fut) return;
  const f = fut;
  const H = settings.horizon;
  const src = [...f.source.subarray(spliceAt * H, (spliceAt + 1) * H)];
  const runs: { from: number; at: number; n: number }[] = [];
  src.forEach((s, i) => {
    const last = runs[runs.length - 1];
    if (last && s === last.from + last.n) last.n++;
    else runs.push({ from: s, at: i, n: 1 });
  });
  const ruin = f.ruinDay[spliceAt];
  const end = f.equity[spliceAt * f.steps + H];
  const longest = runs.slice().sort((a, b) => b.n - a.n)[0];
  const span = (r: { from: number; n: number }) => (r.n === 1 ? date(f.days[r.from]) : `${date(f.days[r.from])} to ${date(f.days[r.from + r.n - 1])}`);
  const T = f.days.length;
  $("#splice-say").innerHTML = `Future ${(spliceAt + 1).toLocaleString("en-US")} is joined from ${runs.length} runs. The longest is ${span(longest)}. ${ruin ? `It loses ${ruinWord(settings)} on <b>day ${ruin}</b>.` : `The account ends at <b>${usd(end * money())}</b>.`}`;

  svg($("#splice"), "Real days cut into runs and joined into one possible month", (w, h) => {
    const x0 = 2;
    const cell = (w - 4) / T;
    const slot = (w - 4) / H;
    const midA = 74, amp = 34, midB = 232;
    const peak = Math.max(...f.dayReturn.map(Math.abs)) || 1;
    const col = (r: number) => (r < 0 ? C.ember : C.ice);
    const bars = (mid: number, step: number, values: number[], dim: (i: number) => boolean) => values.map((r, i) => {
      const hh = Math.max(1, (Math.abs(r) / peak) * amp);
      return `<rect x="${(x0 + i * step).toFixed(1)}" y="${(r < 0 ? mid : mid - hh).toFixed(1)}" width="${Math.max(0.8, step - (step > 6 ? 2 : 0.6)).toFixed(1)}" height="${hh.toFixed(1)}" fill="${col(r)}" ${dim(i) ? 'opacity=".32"' : ""}/>`;
    }).join("");
    const used = new Set(src);
    const ribbons = runs.map((r) => {
      const a = x0 + r.from * cell, b = a + r.n * cell, c = x0 + r.at * slot, d = c + r.n * slot - 2;
      return `<path d="M${a} 112L${b} 112C${b} 156 ${d} 150 ${d} 194L${c} 194C${c} 150 ${a} 156 ${a} 112Z" fill="${C.ink}" opacity=".1" data-run="${r.from},${r.n}"/>`;
    }).join("");
    const row = Array.from({ length: f.steps }, (_, s) => f.equity[spliceAt * f.steps + s]);
    const y = scale(Math.max(0, Math.min(1 - settings.ruin, ...row) - 0.06), Math.max(1.12, ...row), h - 34, 296);
    const pts = row.map((v, s) => [x0 + s * slot, y(v)] as [number, number]);
    const cut = ruin || H;
    return text(x0, 18, `${T} real days, ${date(f.days[0])} to ${date(f.days[T - 1])}`, { c: C.ink, w: 600 }) +
      bars(midA, cell, f.dayReturn, (i) => !used.has(i)) + ribbons +
      bars(midB, slot, src.map((s) => f.dayReturn[s]), () => false) +
      limit(x0, y(1 - settings.ruin), w - 2, y(1 - settings.ruin)) +
      `<path d="${line(pts.slice(0, cut + 1))}" fill="none" stroke="${ruin ? C.ember : C.ink}" stroke-width="2"/>` +
      (ruin ? `<path d="${line(pts.slice(cut))}" fill="none" stroke="${C.ember}" stroke-width="2" opacity=".35"/><circle cx="${pts[cut][0]}" cy="${pts[cut][1]}" r="5" fill="${C.ember}" stroke="${C.ground}" stroke-width="2"/>` : "") +
      text(x0, h - 6, "The new month: day 1", { c: C.ink3 }) + text(w - 2, h - 6, `day ${H}`, { a: "end", c: C.ink3 }) +
      text(w - 2, y(1 - settings.ruin) - 8, `${ruinWord(settings)} gone`, { a: "end" });
  });
  for (const p of $$("#splice [data-run]")) {
    const [from, n] = p.dataset.run!.split(",").map(Number);
    const move = (e: PointerEvent) => showTip(`<b>${n === 1 ? "1 day" : `${n} days in a row`}</b><br>${span({ from, n })}`, e.clientX, e.clientY);
    p.addEventListener("pointermove", move);
    p.addEventListener("pointerdown", move);
    p.addEventListener("pointerleave", hideTip);
  }
}
$("#sp-next").addEventListener("click", () => { if (fut) { spliceAt = (spliceAt + 1) % fut.ruinDay.length; paintSplice(); } });
$("#sp-bad").addEventListener("click", () => {
  if (!fut) return;
  const n = fut.ruinDay.length;
  for (let k = 1; k <= n; k++) if (fut.ruinDay[(spliceAt + k) % n]) { spliceAt = (spliceAt + k) % n; return paintSplice(); }
  $("#splice-say").innerHTML = `None of these ${n.toLocaleString("en-US")} futures lose ${ruinWord(settings)}. Raise the leverage and try again.`;
});

/* ----------------------------------------------------------- report */
function heat(host: HTMLElement, symbols: string[], m: number[][]) {
  const cell = (v: number) => {
    const k = Math.max(0, Math.min(1, v));
    return `background:color-mix(in oklab, #f0532d ${Math.round(k * k * 100)}%, #0f343a);color:${k > 0.86 ? "#160603" : "#edf2ea"}`;
  };
  host.innerHTML = `<table class="heat" style="--n:${symbols.length}"><thead><tr><td></td>${symbols.slice(0, -1).map((s) => `<th scope="col">${s}</th>`).join("")}</tr></thead><tbody>${symbols.slice(1).map((s, i) =>
    `<tr><th scope="row">${s}</th>${symbols.slice(0, -1).map((_, j) => (j <= i ? `<td style="${cell(m[i + 1][j])}">${m[i + 1][j].toFixed(2).replace("0.", ".")}</td>` : "<td></td>")).join("")}</tr>`).join("")}</tbody></table>`;
}

function paintReport() {
  if (!rep) return;
  const R = rep.report;
  const g = R.regimes;
  const n = book.holdings.length;

  // Together
  $("#rig-together").hidden = n < 2 || !rep.detail;
  if (n > 1 && rep.detail) {
    const pip = (label: string, v: number, hot: boolean) =>
      `<div><span>${label}</span><div class="slots${hot ? " hot" : ""}">${Array.from({ length: n }, (_, i) => `<i style="--f:${Math.max(0, Math.min(1, v - i)) * 100}%"></i>`).join("")}</div><b>${v.toFixed(1)}</b></div>`;
    $("#pips").innerHTML = pip("Coins you hold", n, false).replace(`<b>${n}.0</b>`, `<b>${n}</b>`) + pip("Bets on calm days", g.effectiveBetsCalm, false) + pip("Bets on rough days", g.effectiveBetsStressed, true);
    heat($("#heat-calm"), g.symbols, g.calm);
    heat($("#heat-stress"), g.symbols, g.stressed);
    const { vol, regime } = rep.detail;
    const days = rep.days;
    svg($("#vol-strip"), "Bitcoin's 7-day volatility per day, split into calm and rough days", (w, h) => {
      const y = scale(0, Math.max(...vol), h - 20, 6);
      const step = w / vol.length;
      return vol.map((v, i) => `<rect x="${(i * step).toFixed(1)}" y="${y(v).toFixed(1)}" width="${Math.max(0.7, step - (step > 4 ? 1 : 0.2)).toFixed(1)}" height="${(h - 20 - y(v)).toFixed(1)}" fill="${[C.ice, C.ember, C.mute][regime[i]]}"/>`).join("") +
        text(0, h - 4, date(days[0]), { c: C.ink3 }) + text(w, h - 4, date(days[days.length - 1]), { a: "end", c: C.ink3 });
    });
    hover($("#vol-strip"), { x0: 0, x1: $("#vol-strip").clientWidth, y0: 6, y1: 76 }, (px) => {
      const w = $("#vol-strip").clientWidth;
      const i = Math.min(vol.length - 1, Math.floor((px / w) * vol.length));
      return { x: ((i + 0.5) / vol.length) * w, html: `<b>${date(days[i])}</b><br>Bitcoin moving about ${pct(vol[i])} a day<br>${["calm", "rough", "left out"][regime[i]]}` };
    });
  }

  paintLadder();
  paintStress();

  // Damage
  svg($("#damage-chart"), "Share of size against share of worst-day losses, per position", (w, h) => {
    const rows = R.contributions;
    const band = Math.min(64, h / rows.length);
    const top = Math.max(...rows.flatMap((r) => [r.exposureShare, r.esShare]), 0.1);
    const x = scale(0, top, 0, w - 56 - 48);
    return rows.map((r, i) => {
      const y = i * band + (band - 30) / 2;
      const over = r.esShare > r.exposureShare + 0.012;
      return text(0, y + 20, r.symbol, { c: C.ink, w: 600 }) +
        bar(56, y, Math.max(1, x(r.exposureShare)), 12, C.mute, "right") + text(56 + x(r.exposureShare) + 8, y + 10, pct(r.exposureShare, 0), { c: C.ink3 }) +
        bar(56, y + 16, Math.max(1, x(Math.max(0, r.esShare))), 14, over ? C.ember : C.ice, "right") + text(56 + x(Math.max(0, r.esShare)) + 8, y + 28, pct(r.esShare, 0), { c: C.ink });
    }).join("");
  });

  // Bad day
  const pnl = R.historicalPnl.map((p) => p.pnl);
  svg($("#hist"), "Daily profit and loss, with three one-in-a-hundred limits", (w, h) => {
    const limits = [["historical", R.var99.historical], ["normal", R.var99.parametric], ["fat-tail", R.var99.cornishFisher]] as [string, number][];
    const reach = Math.max(...pnl.map(Math.abs), ...limits.map((l) => l[1])) * 1.06;
    const x = scale(-reach, reach, 4, w - 4);
    const k = w < 460 ? 25 : 33;
    const counts = new Array<number>(k).fill(0);
    for (const p of pnl) counts[Math.min(k - 1, Math.floor(((p + reach) / (2 * reach)) * k))]++;
    const y = scale(0, Math.max(...counts), h - 26, 92);
    const cw = (w - 8) / k;
    const order = limits.slice().sort((a, b) => b[1] - a[1]);
    return counts.map((c, i) => (c ? bar(4 + i * cw + 1, y(c), cw - 2, h - 26 - y(c), (i + 0.5) / k < 0.5 ? C.ember : C.ice, "top") : "")).join("") +
      rule(4, h - 26, w - 4, h - 26, C.ink3) +
      order.map(([name, v], i) => {
        const ly = 16 + i * 24;
        return `<path d="M${x(-v).toFixed(1)} ${h - 26}V${ly - 4}H${(x(-v) + 10).toFixed(1)}" fill="none" stroke="${C.ink2}" stroke-width="1.5"/>` + text(x(-v) + 15, ly, `${name}: lose ${usd(v)}`, { c: C.ink });
      }).join("") +
      text(4, h - 7, `${usd(-reach)} in a day`, { c: C.ink3 }) + text(w / 2, h - 7, "$0", { a: "middle", c: C.ink3 }) + text(w - 4, h - 7, `+${usd(reach)}`, { a: "end", c: C.ink3 });
  });

  // Touch
  const tc = $("#touch-chips");
  tc.innerHTML = rep.touch.map((t) => `<button type="button" value="${t.symbol}">${t.symbol}</button>`).join("");
  if (!rep.touch.some((t) => t.symbol === touchSymbol)) touchSymbol = rep.touch.slice().sort((a, b) => b.touch[29] - a.touch[29])[0]?.symbol ?? "";
  paintTouch();
}

let touchSymbol = "";
$("#touch-chips").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (b) { touchSymbol = b.value; paintTouch(); }
});
function paintTouch() {
  const t = rep?.touch.find((x) => x.symbol === touchSymbol);
  for (const b of $$<HTMLButtonElement>("#touch-chips button")) b.setAttribute("aria-pressed", String(b.value === touchSymbol));
  $("#touch").closest<HTMLElement>(".rig")!.hidden = !t;
  if (!t) {
    $("#touch-say").textContent = "Nothing here is borrowed, so there's no liquidation price to touch.";
    $("#touch").innerHTML = "";
    return;
  }
  $("#touch-say").innerHTML = `${t.symbol} at ${short(t.leverage)}x closes if it ${t.side === "long" ? "falls" : "rises"} ${pct(t.distance)}. Chance of touching that in 30 days: <b>${pct(t.touch[29])}</b>. Chance of still being there on day 30: ${pct(t.touch[29] / 2)}.`;
  svg($("#touch"), `Chance of ${t.symbol} touching its liquidation price, by days ahead`, (w, h) => {
    const top = Math.max(0.05, Math.ceil(t.touch[89] * 10) / 10);
    const x = scale(0, 90, 40, w - 46);
    const y = scale(0, top, h - 26, 10);
    const pts = (k: number) => [[x(0), y(0)], ...t.touch.map((v, i) => [x(i + 1), y(v / k)])] as [number, number][];
    return [0, top / 2, top].map((v) => rule(40, y(v), w - 46, y(v)) + text(32, y(v) + 4, `${short(v * 100)}%`, { a: "end", c: C.ink3 })).join("") +
      `<path d="${line(pts(2))}" fill="none" stroke="${C.ice}" stroke-width="2"/><path d="${line(pts(1))}" fill="none" stroke="${C.ember}" stroke-width="2"/>` +
      ([[1, C.ember], [2, C.ice]] as const).map(([k, c]) => `<circle cx="${x(90)}" cy="${y(t.touch[89] / k)}" r="4.5" fill="${c}" stroke="${C.ground}" stroke-width="2"/>` + text(x(90) + 9, y(t.touch[89] / k) + 5, pct(t.touch[89] / k, 0), { c: C.ink })).join("") +
      [0, 30, 60, 90].map((d) => text(x(d), h - 7, d ? `day ${d}` : "today", { a: d ? "middle" : "start", c: C.ink3 })).join("");
  });
  hover($("#touch"), { x0: 40, x1: $("#touch").clientWidth - 46, y0: 10, y1: 220 }, (px) => {
    const x = scale(0, 90, 40, $("#touch").clientWidth - 46);
    const d = Math.max(1, Math.min(90, Math.round(x.invert(px))));
    return { x: x(d), html: `<b>Within ${d} days</b><br>touches it ${pct(t.touch[d - 1])}<br>past it at the end ${pct(t.touch[d - 1] / 2)}` };
  });
}

/* ----------------------------------------------------------- ladder */
const btc = $<HTMLInputElement>("#btc");
btc.addEventListener("input", paintLadder);
function paintLadder() {
  track(btc);
  if (!rep) return;
  const L = rep.report.cascade;
  const at = Math.round((+btc.value / 100) / 0.005);
  const rung = L.ladder[at];
  $("#btc-out").textContent = `${short(+btc.value)}%`;
  const gone = new Map<string, number>();
  for (const p of L.points) p.symbols.forEach((s) => gone.set(s, p.benchmarkMove));
  const dead = [...gone].filter(([, m]) => m >= rung.benchmarkMove - 1e-9).map(([s]) => s);
  const left = money() * Math.max(0, rung.equityPct);
  $("#ladder-say").innerHTML = `${dead.length === 0 ? "Nothing has been liquidated yet." : dead.length === book.holdings.length ? "<b>Everything is gone.</b>" : `<b>${list(dead)}</b> ${dead.length === 1 ? "is" : "are"} gone.`} ${usd(money())} is now <b>${usd(left)}</b>.${L.firstLiquidationMove === null ? " Nothing here can be liquidated, because nothing is borrowed or it all bets the other way." : ""}`;

  svg($("#ladder"), "Account value as Bitcoin falls", (w, h) => {
    const top = Math.max(1.05, ...L.ladder.map((r) => r.equityPct * 1.04));
    const x = scale(0, -0.6, 58, w - 14);
    const y = scale(0, top, h - 30, 26);
    const pts = L.ladder.map((r) => [x(r.benchmarkMove), y(Math.max(0, r.equityPct))] as [number, number]);
    const ticks = [0, 0.5, 1, 1.5, 2].filter((t) => t <= top);
    let lastX = -99, row = 0;
    const marks = L.points.map((p) => {
      const px = x(p.benchmarkMove);
      row = px - lastX < 46 ? row + 1 : 0;
      lastX = px;
      const i = Math.round(-p.benchmarkMove / 0.005);
      const hit = p.benchmarkMove >= rung.benchmarkMove - 1e-9;
      return `<g opacity="${hit ? 1 : 0.55}">${rule(px, 26 + (row % 3) * 16, px, pts[i][1], hit ? C.ember : C.mute)}<circle cx="${px}" cy="${pts[i][1]}" r="5" fill="${hit ? C.ember : C.mute}" stroke="${C.ground}" stroke-width="2"/>${text(px, 20 + (row % 3) * 16, p.symbols.join(" + "), { a: "middle", c: hit ? C.emberText : C.ink2, w: 600 })}</g>`;
    }).join("");
    return ticks.map((t) => rule(58, y(t), w - 14, y(t)) + text(50, y(t) + 4, usd(t * money()), { a: "end", c: C.ink3 })).join("") +
      `<path d="${line(pts)}L${x(-0.6)} ${y(0)}L${x(0)} ${y(0)}Z" fill="${C.ice}" opacity=".12"/>` +
      `<path d="${line(pts)}" fill="none" stroke="${C.ice}" stroke-width="2" stroke-linejoin="round"/>` + marks +
      `${rule(x(rung.benchmarkMove), 26, x(rung.benchmarkMove), h - 30, C.ink, 'stroke-width="2"')}<circle cx="${pts[at][0]}" cy="${pts[at][1]}" r="7" fill="${C.ink}" stroke="${C.ground}" stroke-width="3"/>` +
      [0, -0.15, -0.3, -0.45, -0.6].map((m) => text(x(m), h - 9, m ? pct(m, 0) : w < 460 ? "now" : "Bitcoin now", { a: m ? (m === -0.6 ? "end" : "middle") : "start", c: C.ink3 })).join("");
  });
  $("#hulls").innerHTML = book.holdings.map((p) => {
    const m = gone.get(p.symbol);
    const off = dead.includes(p.symbol);
    const life = m === undefined ? 1 : Math.max(0, 1 - rung.benchmarkMove / m);
    return `<li class="${off ? "off" : ""}"><b>${p.symbol}</b> <span>${short(p.leverage)}x${p.side === "short" ? " short" : ""}</span><i style="--f:${(off ? 0 : life) * 100}%"></i><em>${m === undefined ? "holds to -60%" : off ? "liquidated" : `goes at ${pct(m)}`}</em></li>`;
  }).join("");
}

function paintStress() {
  if (!rep) return;
  const rows = rep.report.stress;
  $("#stress").innerHTML = `<thead><tr><th scope="col">What happened</th><th scope="col">Bitcoin</th><th scope="col">Your account</th><th scope="col">Liquidated</th><th scope="col">Where the numbers come from</th></tr></thead><tbody>${rows.map((s) => {
    const change = Math.max(-1, s.equityChangePct);
    return `<tr><th scope="row">${({ "flash-15": "What if Bitcoin fell 15% in a day", "melt-up": "What if Bitcoin jumped 25%" } as Record<string, string>)[s.id] ?? s.name}<small>${s.provenance === "measured" ? "real prices" : "rough model"}</small></th><td>${s.benchmarkShock > 0 ? "+" : ""}${pct(s.benchmarkShock, 0)}</td><td class="${change < -0.5 ? "bad" : ""}"><b>${change > 0 ? "+" : ""}${pct(change, 0)}</b></td><td>${s.liquidated.length ? s.liquidated.join(", ") : "none"}</td><td>${s.provenance === "measured" ? "measured from real prices" : "assumed, by a rough model"}</td></tr>`;
  }).join("")}</tbody>`;
}

/* ------------------------------------------------------------ fixes */
function paintFixes() {
  if (!fix) return;
  const host = $("#fixes");
  host.removeAttribute("aria-busy");
  const noise = Math.sqrt((2 * fix.baseline * (1 - fix.baseline)) / fix.paths);
  fill({ fixNoise: `Each change is rerun with ${fix.paths} paths. The random seed comes from the positions, so a changed portfolio gets different random paths from the original. That adds roughly ${pct(noise)} of noise to every difference right now, so treat fixes closer together than that as a tie.` });
  if (!fix.actions.length) {
    $("#fix-say").textContent = `The chance of losing ${ruinWord(settings)} is already ${pct(fix.baseline)}, so no single change moves it by more than half a point.`;
    host.innerHTML = "";
    return;
  }
  $("#fix-say").innerHTML = `On a quick run of ${fix.paths} futures the risk is <b>${pct(fix.baseline)}</b>. These are the changes that help most for what they cost. Press one to try it on the whole page.`;
  host.innerHTML = fix.actions.map((a, i) => {
    const cost = a.exposureClosed ? `give up ${usd(a.exposureClosed)} of position` : `add ${usd(a.capitalRequired)} of your own`;
    return `<li><button type="button" data-fix="${i}"><b>${a.label.replace(" to spot (1x)", " to no borrowing").replace(/(\d)\.0x/, "$1x")}</b><span>${cost}</span><span class="meter"><i style="--a:${a.ruinProbabilityAfter * 100}%;--b:${fix!.baseline * 100}%"></i></span><em>${pct(fix!.baseline)} to ${pct(Math.max(0, a.ruinProbabilityAfter))}</em></button></li>`;
  }).join("");
  const scaleTo = Math.max(fix.baseline, ...fix.actions.map((a) => a.ruinProbabilityAfter));
  host.style.setProperty("--max", String(scaleTo * 100));
}
$("#fixes").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-fix]");
  if (!b || !fix) return;
  const a = fix.actions[+b.dataset.fix!];
  const i = +a.id.split("-")[0].slice(1);
  const amount = +a.id.split("-").pop()!;
  const holdings = structuredClone(book.holdings);
  const h = holdings[i];
  if (a.kind === "close") holdings.splice(i, 1);
  else if (a.kind === "trim") h.money *= 1 - amount;
  else { h.money = (h.money * h.leverage) / amount; h.leverage = amount; }
  setBook({ id: "custom", holdings });
  toast(`${a.label.replace(" to spot (1x)", " to no borrowing")}. The whole page now runs on that.`);
});
let toastTimer = 0;
const before: { book: Book | null } = { book: null };
function toast(msg: string) {
  let t = $("#toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.setAttribute("role", "status"); document.body.append(t); }
  t.innerHTML = `<span>${msg}</span><button type="button">Undo</button>`;
  t.hidden = false;
  const old = before.book;
  $("button", t).onclick = () => { t.hidden = true; if (old) setBook(structuredClone(old)); };
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 9000);
}
$("#fixes").addEventListener("pointerdown", () => { before.book = structuredClone(book); });
$("#fixes").addEventListener("keydown", () => { before.book = structuredClone(book); });

/* ------------------------------------------------------------ proof */
interface OriginResult { probability: number; ruined: boolean; paths: number[][]; actual: number[]; date: number; end: number }
let originIndex = 0;
let origin: OriginResult | null = null;
let swept: { probability: number[]; ruined: number[]; done: boolean; ms?: number } | null = null;
const forecasts = () => {
  const s = stock();
  return swept ?? (s ? { probability: s.probability, ruined: s.ruined, done: true } : null);
};
/** Timestamps of every starting date for the current portfolio. */
const origins = (): number[] => {
  if (!strip) return [0];
  const days = strip.pnl.length - 30;
  const out: number[] = [];
  for (let i = 0; i <= days; i += 3) out.push(strip.timestamps[i] - 86_400_000);
  return out;
};
const time = $<HTMLInputElement>("#time");
let pickQueued = -1;
let picking = false;
async function pickOrigin(i: number) {
  originIndex = Math.max(0, i);
  time.max = String(origins().length - 1);
  time.value = String(originIndex);
  track(time);
  paintCursor();
  if (picking) { pickQueued = originIndex; return; }
  picking = true;
  try {
    origin = await ask<OriginResult>("origin", { holdings: book.holdings, index: originIndex });
    paintReplay();
  } finally { picking = false; }
  if (pickQueued >= 0) { const q = pickQueued; pickQueued = -1; await pickOrigin(q); }
}
time.addEventListener("input", () => void pickOrigin(+time.value));

function paintReplay() {
  if (!origin) return;
  const o = origin;
  const f = origins();
  const end = o.actual[o.actual.length - 1];
  const day = o.actual.findIndex((v) => v <= 0.5);
  $("#time-say").innerHTML = `On ${date(f[originIndex])} it gave a <b>${pct(o.probability)}</b> chance of losing half. What happened: ${o.ruined ? `<b class="hot">it lost half by day ${day}</b>` : `the account ended ${end >= 1 ? "up" : "down"} at <b>${usd(end * money())}</b>`}.`;
  const canvas = $<HTMLCanvasElement>("#replay canvas");
  drawField(canvas, {
    steps: 31, count: o.paths.length, money: money(), ruinAt: 0.5, ruinLabel: `${usd(money() / 2)}, half gone`, actual: o.actual,
    value: (p, s) => o.paths[p][s], ruin: (p) => Math.max(0, o.paths[p].findIndex((v) => v <= 0.5)),
  }, { left: 8, right: 14, top: 10, bottom: 30, max: Math.max(2, Math.min(3, Math.max(...o.actual) * 1.05)), hist: 0, alpha: 0.17 });
}

function jumps() {
  const all = origins();
  const f = forecasts();
  const near = (iso: string) => { const t = Date.parse(`${iso}T00:00:00Z`); let i = 0; while (i + 1 < all.length && all[i + 1] <= t) i++; return all[0] <= t ? i : -1; };
  const out: [string, number][] = [["Just before LUNA", near("2022-05-05")], ["Just before FTX", near("2022-11-05")]];
  if (f?.done) {
    let miss = -1, scare = -1;
    f.probability.forEach((p, i) => {
      if (f.ruined[i] && (miss < 0 || p < f.probability[miss])) miss = i;
      if (!f.ruined[i] && (scare < 0 || p > f.probability[scare])) scare = i;
    });
    if (miss >= 0) out.push(["Its worst miss", miss]);
    if (scare >= 0 && f.probability[scare] > 0.05) out.push(["Its biggest false alarm", scare]);
  }
  const host = $("#time-jumps");
  host.innerHTML = out.filter(([, i]) => i >= 0).map(([l, i]) => `<button type="button" value="${i}">${l}</button>`).join("");
}
$("#time-jumps").addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest("button"); if (b) void pickOrigin(+b.value); });

const TL = { l: 44, r: 6 };
function paintTimeline() {
  const f = forecasts();
  const all = origins();
  jumps();
  const host = $("#timeline");
  svg(host, "Forecast chance of losing half for every starting date, with the dates it happened", (w, h) => {
    const x = scale(0, all.length - 1, TL.l, w - TL.r);
    const top = Math.max(0.1, Math.ceil(Math.max(0.05, ...(f?.probability ?? [])) * 5) / 5);
    const y = scale(0, top, h - 34, 8);
    const years: string[] = [];
    let last = 0;
    all.forEach((t, i) => { const yr = new Date(t).getUTCFullYear(); if (yr !== last) { if (last || i === 0) if (x(i) < w - 34) years.push(text(x(i), h - 4, String(yr), { c: C.ink3 })); last = yr; } });
    const grid = [0, top / 2, top].map((v) => rule(TL.l, y(v), w - TL.r, y(v)) + text(TL.l - 8, y(v) + 4, pct(v, 0), { a: "end", c: C.ink3 })).join("");
    if (!f) return grid + years.join("") + text(w / 2, y(top / 2) - 8, "Not run on these positions yet", { a: "middle", c: C.ink2 });
    const step = (w - TL.l - TL.r) / (all.length - 1);
    const hits = f.ruined.map((r, i) => (r ? `<rect x="${(x(i) - step / 2).toFixed(1)}" y="${h - 28}" width="${Math.max(1.2, step + 0.3).toFixed(1)}" height="8" fill="${C.ember}"/>` : "")).join("");
    const pts = f.probability.map((p, i) => [x(i), y(p)] as [number, number]);
    return grid + `<path d="${line(pts)}L${x(f.probability.length - 1)} ${y(0)}L${x(0)} ${y(0)}Z" fill="${C.ice}" opacity=".14"/><path d="${line(pts)}" fill="none" stroke="${C.ice}" stroke-width="1.6"/>` + hits + years.join("") +
      `<g id="tl-cursor"><line y1="4" y2="${h - 20}" stroke="${C.ink}" stroke-width="2"/></g>`;
  });
  host.onclick = (e) => {
    const box = host.getBoundingClientRect();
    void pickOrigin(Math.max(0, Math.min(all.length - 1, Math.round(scale(0, all.length - 1, TL.l, box.width - TL.r).invert(e.clientX - box.left)))));
  };
  if (f) hover(host, { x0: TL.l, x1: host.clientWidth - TL.r, y0: 4, y1: 130 }, (px) => {
    const x = scale(0, all.length - 1, TL.l, host.clientWidth - TL.r);
    const i = Math.round(x.invert(px));
    return i < f.probability.length ? { x: x(i), html: `<b>${date(all[i])}</b><br>forecast ${pct(f.probability[i])}<br>${f.ruined[i] ? "it lost half" : "it didn't lose half"}` } : null;
  });
  paintCursor();
}
function paintCursor() {
  const c = document.querySelector<SVGLineElement>("#tl-cursor line");
  if (!c) return;
  const px = scale(0, origins().length - 1, TL.l, $("#timeline").clientWidth - TL.r)(originIndex);
  c.setAttribute("x1", String(px));
  c.setAttribute("x2", String(px));
}

function paintRerun(state?: number) {
  const host = $("#rerun");
  const n = origins().length;
  const s = stock();
  if (state !== undefined) {
    host.innerHTML = `<p>Running ${n} forecasts of 400 futures each. <b>${pct(state, 0)}</b></p><progress max="1" value="${state}"></progress>`;
    return;
  }
  if (swept?.done) {
    const avg = swept.probability.reduce((a, b) => a + b, 0) / swept.probability.length;
    const hit = swept.ruined.reduce((a, b) => a + b, 0) / swept.ruined.length;
    const same = s && swept.probability.every((p, i) => Math.abs(p - s.probability[i]) < 6e-5);
    host.innerHTML = `<p>Done in ${(swept.ms! / 1000).toFixed(1)} seconds on your device. It said ${pct(avg)} on average and it happened ${pct(hit)} of the time.${same ? ` All ${n} forecasts match the saved ones.` : ""}</p>`;
    return;
  }
  host.innerHTML = `<p>${s ? `You don't have to take the saved results on trust. This runs all ${n} forecasts again in your browser.` : `These positions haven't been tested yet. This runs ${n} forecasts on them in your browser.`}</p><button type="button" class="solid">${s ? "Run the test yourself" : "Test my positions"}</button>`;
  $("button", host).onclick = async () => {
    const mine = epoch;
    paintRerun(0);
    const r = await ask<{ probability: number[]; ruined: number[]; ms: number }>("sweep", { holdings: book.holdings }, (m) => {
      if (mine !== epoch) return;
      swept = { probability: m.probability, ruined: m.ruined, done: false };
      paintTimeline();
      paintRerun(m.progress);
    });
    if (mine !== epoch) return;
    swept = { ...r, done: true };
    paintTimeline();
    paintRerun();
  };
}

function paintReliability() {
  const alt = RESULTS[0];
  svg($("#reliab"), "Forecast chance against how often it happened, for the six altcoins", (w, h) => {
    const size = Math.min(w - 60, h - 50);
    const x = scale(0, 0.8, 52, 52 + size);
    const y = scale(0, 0.8, 12 + size, 12);
    const dots = (bins: ReliabilityBin[], now: boolean) =>
      bins.filter((b) => b.count >= 5).map((b) => {
        const r = 5 + Math.sqrt(b.count) * 0.72;
        return `<circle cx="${x(b.meanPredicted)}" cy="${y(b.observedFrequency)}" r="${r}" ${now ? `fill="${C.ice}" stroke="${C.ground}" stroke-width="2"` : `fill="none" stroke="${C.ink2}" stroke-width="2"`} data-tip="<b>${now ? "Now" : "First version"}</b><br>said ${pct(b.meanPredicted, 0)} on ${b.count} dates<br>happened ${pct(b.observedFrequency, 0)} of the time"/>`;
      }).join("");
    return [0, 0.2, 0.4, 0.6, 0.8].map((t) => rule(52, y(t), 52 + size, y(t)) + text(44, y(t) + 4, pct(t, 0), { a: "end", c: C.ink3 }) + text(x(t), size + 32, pct(t, 0), { a: "middle", c: C.ink3 })).join("") +
      limit(x(0), y(0), x(0.8), y(0.8)) + text(x(0.66), y(0.7), "perfect", { a: "end" }) + dots(alt.sample.bins, false) + dots(alt.zero.bins, true) +
      text(52 + size, size + 48, "what it said", { a: "end", c: C.ink2 }) + text(56, 24, "what happened", { c: C.ink2 });
  });
  for (const c of $$("#reliab [data-tip]")) {
    c.addEventListener("pointermove", (e) => showTip(c.dataset.tip!, (e as PointerEvent).clientX, (e as PointerEvent).clientY));
    c.addEventListener("pointerdown", (e) => showTip(c.dataset.tip!, (e as PointerEvent).clientX, (e as PointerEvent).clientY));
    c.addEventListener("pointerleave", hideTip);
  }
}

function paintSkill() {
  const cell = (v: number, never = false) => (never ? "never happened" : signed(v, 2));
  $("#skill").innerHTML = `<caption>30-day forecasts of losing half. Skill above zero beats guessing the average.</caption><thead><tr><th scope="col">Portfolio</th><th scope="col">Dates</th><th scope="col">Said</th><th scope="col">Happened</th><th scope="col">Skill</th><th scope="col">Skill, first version</th><th scope="col">60-day window</th><th scope="col">250-day window</th></tr></thead><tbody>${RESULTS.map((r) => {
    const never = r.zero.observedRate === 0;
    return `<tr><th scope="row">${NAMES[r.id]}</th><td>${r.zero.origins}</td><td>${pct(r.zero.meanPredicted)}</td><td>${pct(r.zero.observedRate)}</td><td><b>${cell(r.zero.brierSkillScore, never)}</b></td><td>${never ? "" : cell(r.sample.brierSkillScore)}</td><td>${never ? "" : cell(r.windows[0].skill)}</td><td>${never ? "" : cell(r.windows[2].skill)}</td></tr>`;
  }).join("")}</tbody>`;
}

/* ------------------------------------------------------- daily limit */
type Model = "historical" | "parametric" | "cornish-fisher";
let model: Model = "cornish-fisher";
let conf: "99" | "95" = "99";
const MODEL: Record<Model, string> = { historical: "Historical", parametric: "Normal", "cornish-fisher": "Fat-tail" };
for (const [id, set] of [["#var-model", (v: string) => (model = v as Model)], ["#var-conf", (v: string) => (conf = v as "99" | "95")]] as const)
  $(id).addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest("button"); if (b) { set(b.value); paintVar(); } });

function paintVar() {
  for (const b of $$<HTMLButtonElement>("#var-model button")) b.setAttribute("aria-pressed", String(b.value === model));
  for (const b of $$<HTMLButtonElement>("#var-conf button")) b.setAttribute("aria-pressed", String(b.value === conf));
  $("#var-table").innerHTML = `<caption>How often the loss beat the limit. The target is ${conf === "99" ? "1%" : "5%"}.</caption><thead><tr><th scope="col">Portfolio</th>${Object.values(MODEL).map((m) => `<th scope="col">${m}</th>`).join("")}</tr></thead><tbody>${RESULTS.map((r) => `<tr><th scope="row">${NAMES[r.id]}</th>${r.tests[conf].map((t) => `<td><b>${pct(t.exceptionRate, 2)}</b> <span class="v ${t.verdict}">${t.verdict}</span></td>`).join("")}</tr>`).join("")}</tbody>`;
  if (!strip) return;
  const s = strip;
  const test = s.tests[conf].find((t) => t.estimator === model)!;
  const why = test.verdict === "pass" ? "That passes." : test.kupiecP < 0.05 && test.independenceP < 0.05 ? "Too many, and they bunch together." : test.kupiecP < 0.05 ? (test.exceptionRate > test.expectedExceptions / test.observations ? "That's too many." : "That's too few, so it's too careful.") : "The count is about right, but the misses bunch together.";
  $("#var-say").innerHTML = `${NAMES[book.id]}: ${test.observations.toLocaleString("en-US")} days scored, ${test.expectedExceptions.toFixed(0)} misses expected, <b>${test.exceptions}</b> happened. ${why} ${test.verdict === "pass" ? "" : `Verdict: ${test.verdict}.`}`;
  const lim = s.limits[conf][model];
  const host = $("#var-strip");
  const clip = Math.min(1.2, Math.max(...s.pnl.map((v) => -v)) * 1.05);
  const up = clip * 0.35;
  svg(host, `Daily result against the ${conf}% limit from the ${MODEL[model]} model`, (w, h) => {
    const x = scale(0, s.pnl.length, 44, w - 4);
    const y = scale(up, -clip, 8, h - 24);
    const step = Math.max(0.6, (w - 48) / s.pnl.length);
    let quiet = "", hot = "";
    s.pnl.forEach((v, i) => {
      const miss = lim[i] > 0 && -v > lim[i];
      const c = Math.min(up, v);
      const seg = `M${x(i).toFixed(1)} ${y(0).toFixed(1)}V${y(c).toFixed(1)}`;
      if (miss) hot += seg; else quiet += seg;
    });
    const years: string[] = [];
    let last = 0;
    s.timestamps.forEach((t, i) => { const yr = new Date(t).getUTCFullYear(); if (yr !== last) { if ((last || i === 0) && x(i) < w - 34) years.push(text(x(i), h - 5, String(yr), { c: C.ink3 })); last = yr; } });
    const ticks = [0, -0.25, -0.5, -0.75, -1].filter((t) => t >= -clip);
    return ticks.map((t) => rule(44, y(t), w - 4, y(t)) + text(36, y(t) + 4, pct(t, 0), { a: "end", c: C.ink3 })).join("") +
      `<path d="${quiet}" stroke="${C.mute}" stroke-width="${step.toFixed(2)}" opacity=".8"/>` +
      `<path d="${line(lim.map((v, i) => [x(i), y(-v)]))}" fill="none" stroke="${C.ice}" stroke-width="1.6"/>` +
      `<path d="${hot}" stroke="${C.ember}" stroke-width="${Math.max(2, step).toFixed(2)}"/>` + years.join("");
  });
  hover(host, { x0: 44, x1: host.clientWidth - 4, y0: 8, y1: 236 }, (px) => {
    const x = scale(0, s.pnl.length, 44, host.clientWidth - 4);
    const i = Math.min(s.pnl.length - 1, Math.max(0, Math.floor(x.invert(px))));
    return { x: x(i), html: `<b>${date(s.timestamps[i])}</b><br>day's result ${pct(s.pnl[i])}<br>limit was ${pct(-lim[i])}${-s.pnl[i] > lim[i] ? "<br><b>missed</b>" : ""}` };
  });
}

/* --------------------------------------------- plain and technical */
const root = document.documentElement;
function setSheet(btn: HTMLElement, open: boolean) {
  const sheet = document.getElementById(btn.getAttribute("aria-controls")!)!;
  sheet.hidden = !open;
  btn.setAttribute("aria-expanded", String(open));
  btn.dataset.closed ??= btn.textContent!;
  btn.textContent = open ? btn.dataset.closed.replace("Show", "Hide") : btn.dataset.closed;
}
function setView(v: "plain" | "technical", keep = true) {
  // Hold on to whatever the reader is looking at while the sheets open or close.
  const anchor = keep ? $$(".idea h2, .hero h1").find((h) => h.getBoundingClientRect().bottom > 90) : undefined;
  const y = anchor?.getBoundingClientRect().top ?? 0;
  root.dataset.view = v;
  for (const b of $$("[data-view-set]")) b.setAttribute("aria-pressed", String(b.dataset.viewSet === v));
  for (const b of $$(".open")) setSheet(b, v === "technical");
  if (anchor) scrollBy({ top: anchor.getBoundingClientRect().top - y, behavior: "instant" });
  try { localStorage.setItem("sentinel.view", v); } catch { /* private browsing */ }
}
for (const b of $$("[data-view-set]")) b.addEventListener("click", () => setView(b.dataset.viewSet as "plain"));
for (const b of $$(".open")) b.addEventListener("click", () => setSheet(b, b.getAttribute("aria-expanded") !== "true"));

const TERMS: Record<string, string> = {
  liquidation: "When the exchange closes your position for you, because your own money in it has nearly run out.",
  var: "Value at risk, or VaR. A 99% VaR of $500 means losing more than $500 should happen on about one day in a hundred.",
};
for (const d of $$("dfn[data-term]")) {
  d.tabIndex = 0;
  d.setAttribute("role", "button");
  d.setAttribute("aria-label", `${d.textContent}: ${TERMS[d.dataset.term!]}`);
  const show = () => { const r = d.getBoundingClientRect(); showTip(TERMS[d.dataset.term!], r.left, r.top); };
  d.addEventListener("pointerenter", show);
  d.addEventListener("click", show);
  d.addEventListener("focus", show);
  d.addEventListener("pointerleave", hideTip);
  d.addEventListener("blur", hideTip);
}

/* ----------------------------------------------------------- editor */
const dialog = $<HTMLDialogElement>("#editor");
let draft: Holding[] = [];
const rowsHost = $("#ed-rows");
function paintRows() {
  rowsHost.innerHTML = draft.map((h, i) => `<fieldset data-i="${i}"><legend class="vh">Position ${i + 1}</legend>
    <label>Coin<select name="coin">${COINS.map((c) => `<option value="${c.coinId}"${c.coinId === h.coinId ? " selected" : ""}>${c.symbol} ${c.name === c.symbol ? "" : c.name}</option>`).join("")}</select></label>
    <label>Betting it goes<select name="side"><option value="long"${h.side === "long" ? " selected" : ""}>up</option><option value="short"${h.side === "short" ? " selected" : ""}>down</option></select></label>
    <label>Your money, $<input name="money" type="number" inputmode="decimal" min="1" step="any" value="${Math.round(h.money)}" required></label>
    <label>Leverage<input name="leverage" type="number" inputmode="decimal" min="1" max="100" step="any" value="${short(h.leverage, 2)}" required></label>
    <button type="button" class="ghost" data-del aria-label="Remove ${h.symbol}"${draft.length === 1 ? " disabled" : ""}>Remove</button></fieldset>`).join("");
  $<HTMLButtonElement>("#ed-add").disabled = draft.length >= COINS.length;
}
function readRows(): string | null {
  const seen = new Set<string>();
  for (const f of $$("fieldset", rowsHost)) {
    const h = draft[+f.dataset.i!];
    const v = (n: string) => $<HTMLInputElement>(`[name=${n}]`, f).value;
    const coin = COINS.find((c) => c.coinId === v("coin"))!;
    h.coinId = coin.coinId;
    h.symbol = coin.symbol;
    h.side = v("side") as Holding["side"];
    h.money = +v("money");
    h.leverage = +v("leverage");
    if (seen.has(h.coinId)) return `${coin.symbol} is in there twice. Put it in one position.`;
    seen.add(h.coinId);
    if (!(h.money > 0)) return `Enter how much of your own money is in ${coin.symbol}.`;
    if (!(h.leverage >= 1 && h.leverage <= 100)) return `Leverage on ${coin.symbol} has to be between 1 and 100.`;
  }
  return null;
}
const openEditor = () => {
  draft = structuredClone(book.holdings);
  $<HTMLSelectElement>("#ed-ruin").value = String(settings.ruin);
  $<HTMLSelectElement>("#ed-horizon").value = String(settings.horizon);
  $<HTMLSelectElement>("#ed-lookback").value = String(settings.lookback);
  $("#ed-err").textContent = "";
  paintRows();
  dialog.showModal();
};
for (const b of $$("[data-edit]")) b.addEventListener("click", openEditor);
chips($("#ed-books"), (b) => { draft = b.holdings; paintRows(); });
rowsHost.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("[data-del]");
  if (!b) return;
  readRows();
  draft.splice(+b.closest("fieldset")!.dataset.i!, 1);
  paintRows();
});
$("#ed-add").addEventListener("click", () => {
  readRows();
  const free = COINS.find((c) => !draft.some((h) => h.coinId === c.coinId));
  if (free) draft.push({ coinId: free.coinId, symbol: free.symbol, side: "long", money: 1000, leverage: 2 });
  paintRows();
  $$<HTMLSelectElement>("select[name=coin]", rowsHost).pop()?.focus();
});
function runEditor() {
  const err = readRows();
  $("#ed-err").textContent = err ?? "";
  if (err) return;
  settings = { ...settings, ruin: +$<HTMLSelectElement>("#ed-ruin").value, horizon: +$<HTMLSelectElement>("#ed-horizon").value, lookback: +$<HTMLSelectElement>("#ed-lookback").value };
  const same = BOOKS.find((b) => JSON.stringify(b.holdings) === JSON.stringify(draft));
  dialog.close();
  setBook({ id: same?.id ?? "custom", holdings: structuredClone(draft) }, true);
}
$("#ed-run").addEventListener("click", runEditor);
rowsHost.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") { e.preventDefault(); runEditor(); } });

/* ------------------------------------------------------------- frame */
const dock = $("#dock");
new IntersectionObserver(([e]) => { dock.hidden = e.isIntersecting || e.boundingClientRect.top > 0; }, { rootMargin: "-80px 0px 0px 0px" }).observe($(".hero-actions"));
const links = $$<HTMLAnchorElement>(".top nav a");
const here = new IntersectionObserver((es) => {
  for (const e of es) if (e.isIntersecting) for (const a of links) a.toggleAttribute("aria-current", a.hash === `#${e.target.id}`);
}, { rootMargin: "-30% 0px -65% 0px" });
for (const s of $$("section[id]")) here.observe(s);

let lastW = innerWidth;
let resize = 0;
addEventListener("resize", () => {
  if (innerWidth === lastW) return;
  lastW = innerWidth;
  clearTimeout(resize);
  resize = window.setTimeout(() => { paintHero(false); paintFutures(); paintReport(); paintVar(); paintTimeline(); paintReplay(); paintReliability(); }, 120);
});
addEventListener("scroll", hideTip, { passive: true });

fill(proofValues(RESULTS));
paintLeverage();
paintReliability();
paintSkill();
syncControls();
setView(root.dataset.view === "technical" ? "technical" : "plain", false);
originIndex = Math.max(0, RESULTS[0].probability.findIndex((_, i) => RESULTS[0].firstDay + (120 + 3 * (i + 1)) * 86_400_000 > Date.parse("2022-05-05T00:00:00Z")));
void document.fonts?.ready.then(() => update(true));
