/** Small SVG and canvas helpers. No chart library, same as the engine. */
export const C = {
  ice: "#2fa6ba", iceText: "#9adbe6", ember: "#f0532d", emberText: "#ff9474",
  ink: "#edf2ea", ink2: "#aac3bf", ink3: "#7fa09d", grid: "#1a444a", mute: "#5b7f7f", ground: "#062024",
};

export type Scale = ((x: number) => number) & { invert(y: number): number };
export function scale(d0: number, d1: number, r0: number, r1: number): Scale {
  const f = ((x: number) => r0 + ((x - d0) / (d1 - d0 || 1)) * (r1 - r0)) as Scale;
  f.invert = (y) => d0 + ((y - r0) / (r1 - r0 || 1)) * (d1 - d0);
  return f;
}

export const n1 = (x: number) => (Math.round(x * 10) / 10).toString();
export const line = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? "L" : "M"}${n1(x)} ${n1(y)}`).join("");
export const text = (x: number, y: number, s: string, o: { a?: "start" | "middle" | "end"; c?: string; w?: number } = {}) =>
  `<text x="${n1(x)}" y="${n1(y)}" text-anchor="${o.a ?? "start"}" fill="${o.c ?? C.ink2}"${o.w ? ` font-weight="${o.w}"` : ""}>${s}</text>`;
export const rule = (x1: number, y1: number, x2: number, y2: number, c: string = C.grid, extra = "") =>
  `<line x1="${n1(x1)}" y1="${n1(y1)}" x2="${n1(x2)}" y2="${n1(y2)}" stroke="${c}" ${extra}/>`;
export const limit = (x1: number, y1: number, x2: number, y2: number) => rule(x1, y1, x2, y2, C.ink2, 'stroke-width="1.5" stroke-dasharray="6 4"');
/** A bar with a rounded data end and a square baseline. */
export function bar(x: number, y: number, w: number, h: number, c: string, end: "right" | "top" | "bottom") {
  if (w <= 0 || h <= 0) return "";
  const r = Math.min(4, end === "right" ? w : h, (end === "right" ? h : w) / 2);
  const d = end === "right"
    ? `M${x} ${y}h${w - r}q${r} 0 ${r} ${r}v${h - 2 * r}q0 ${r} ${-r} ${r}h${-(w - r)}z`
    : end === "top"
      ? `M${x} ${y + h}v${-(h - r)}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}v${h - r}z`
      : `M${x} ${y}v${h - r}q0 ${r} ${r} ${r}h${w - 2 * r}q${r} 0 ${r} ${-r}v${-(h - r)}z`;
  return `<path d="${d}" fill="${c}"/>`;
}

export function svg(host: HTMLElement, label: string, body: (w: number, h: number) => string): SVGSVGElement {
  const w = Math.max(240, host.clientWidth);
  const h = host.clientHeight;
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label.replace(/"/g, "&quot;").replace(/<[^>]+>/g, "")}">${body(w, h)}</svg>`;
  return host.firstElementChild as SVGSVGElement;
}

/* ---- tooltip: one element, shared ---- */
const tip = () => document.getElementById("tip")!;
export function showTip(html: string, x: number, y: number) {
  const t = tip();
  t.innerHTML = html;
  t.hidden = false;
  const r = t.getBoundingClientRect();
  t.style.left = `${Math.max(8, Math.min(innerWidth - r.width - 8, x + 14))}px`;
  t.style.top = `${y - r.height - 12 < 8 ? y + 18 : y - r.height - 12}px`;
}
export const hideTip = () => { tip().hidden = true; };

/** Crosshair for a plot: calls back with the svg x, wants the tooltip html and a snapped x. */
export function hover(host: HTMLElement, plot: { x0: number; x1: number; y0: number; y1: number }, at: (x: number) => { x: number; html: string } | null) {
  const el = host.firstElementChild as SVGSVGElement;
  const ns = "http://www.w3.org/2000/svg";
  const cross = document.createElementNS(ns, "line");
  cross.setAttribute("stroke", C.ink3);
  cross.setAttribute("y1", String(plot.y0));
  cross.setAttribute("y2", String(plot.y1));
  cross.style.display = "none";
  el.append(cross);
  const move = (e: PointerEvent) => {
    const box = el.getBoundingClientRect();
    const x = e.clientX - box.left;
    const hit = x >= plot.x0 - 6 && x <= plot.x1 + 6 ? at(Math.max(plot.x0, Math.min(plot.x1, x))) : null;
    if (!hit) return leave();
    cross.style.display = "";
    cross.setAttribute("x1", String(hit.x));
    cross.setAttribute("x2", String(hit.x));
    showTip(hit.html, box.left + hit.x, e.clientY);
  };
  const leave = () => { cross.style.display = "none"; hideTip(); };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerdown", move);
  el.addEventListener("pointerleave", leave);
}

/* ---- the field of futures ---- */
export interface FieldData {
  steps: number;
  count: number;
  value(path: number, step: number): number;
  /** First ruined step, 0 if it survives. */
  ruin(path: number): number;
  ruinAt: number;
  actual?: number[];
  money: number;
  ruinLabel: string;
}
export interface FieldBox { left: number; right: number; top: number; bottom: number; max: number; hist: number; alpha: number }

export function drawField(canvas: HTMLCanvasElement, d: FieldData, b: FieldBox, progress = 1) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const x1 = w - b.right - b.hist;
  const x = scale(0, d.steps - 1, b.left, x1);
  const y = scale(b.max, 0, b.top, h - b.bottom);
  const until = progress * (d.steps - 1);
  const font = getComputedStyle(document.body).fontFamily;

  const trace = (path: number, last: number) => {
    g.beginPath();
    g.moveTo(x(0), y(d.value(path, 0)));
    const stop = Math.min(last, until);
    for (let s = 1; s <= Math.floor(stop); s++) g.lineTo(x(s), y(d.value(path, s)));
    const part = stop - Math.floor(stop);
    if (part > 0) {
      const a = d.value(path, Math.floor(stop));
      g.lineTo(x(stop), y(a + (d.value(path, Math.floor(stop) + 1) - a) * part));
    }
    g.stroke();
  };

  g.save();
  g.beginPath();
  g.rect(b.left, 0, x1 - b.left + 1, h - b.bottom + 1);
  g.clip();
  g.globalCompositeOperation = "lighter";
  g.lineWidth = 1;
  g.lineJoin = "round";
  g.strokeStyle = `rgba(58,176,198,${b.alpha})`;
  for (let p = 0; p < d.count; p++) if (!d.ruin(p)) trace(p, d.steps - 1);
  g.strokeStyle = `rgba(255,86,44,${Math.min(0.5, b.alpha * 1.7)})`;
  for (let p = 0; p < d.count; p++) if (d.ruin(p)) trace(p, d.ruin(p));
  g.globalCompositeOperation = "source-over";
  g.restore();

  // Ruin line and money labels.
  g.strokeStyle = C.ink2;
  g.lineWidth = 1.5;
  g.setLineDash([6, 4]);
  g.beginPath();
  g.moveTo(b.left, y(d.ruinAt));
  g.lineTo(x1, y(d.ruinAt));
  g.stroke();
  g.setLineDash([]);

  g.fillStyle = "#ff6a3d";
  for (let p = 0; p < d.count; p++) {
    const r = d.ruin(p);
    if (r && r <= until) {
      g.beginPath();
      g.arc(x(r), y(d.value(p, r)), d.count > 600 ? 1.9 : 2.6, 0, 7);
      g.fill();
    }
  }

  // Where they end: survivors only.
  if (b.hist > 0 && progress >= 1) {
    const size = 5;
    const bins = new Map<number, number>();
    let peak = 0;
    for (let p = 0; p < d.count; p++) {
      if (d.ruin(p)) continue;
      const k = Math.floor(y(d.value(p, d.steps - 1)) / size);
      const c = (bins.get(k) ?? 0) + 1;
      bins.set(k, c);
      peak = Math.max(peak, c);
    }
    g.fillStyle = C.ice;
    for (const [k, c] of bins) if (k * size >= 0) g.fillRect(x1 + 6, k * size, (c / peak) * (b.hist - 10), size - 1);
  }

  if (d.actual) {
    g.lineJoin = "round";
    for (const [c, lw] of [[C.ground, 7], [C.ink, 3]] as const) {
      g.strokeStyle = c;
      g.lineWidth = lw;
      g.beginPath();
      d.actual.forEach((v, s) => (s ? g.lineTo(x(s), y(v)) : g.moveTo(x(s), y(v))));
      g.stroke();
    }
    const s = d.actual.length - 1;
    g.fillStyle = C.ink;
    g.beginPath();
    g.arc(x(s), y(d.actual[s]), 5, 0, 7);
    g.fill();
  }

  // Labels sit on a soft plate of the ground colour so lines never run through them.
  g.font = `500 13px ${font}`;
  g.textBaseline = "middle";
  const plate = (s: string, px: number, py: number, align: CanvasTextAlign, colour: string = C.ink2) => {
    const tw = g.measureText(s).width;
    const left = align === "right" ? px - tw : align === "center" ? px - tw / 2 : px;
    g.fillStyle = "rgba(6,32,36,.82)";
    g.fillRect(left - 5, py - 10, tw + 10, 20);
    g.fillStyle = colour;
    g.textAlign = align;
    g.fillText(s, px, py + 1);
  };
  plate(d.ruinLabel, b.left + 10, y(d.ruinAt) + 15, "left", C.ink);
  g.textBaseline = "alphabetic";
  g.fillStyle = C.ink3;
  const marks = d.steps - 1 <= 14 ? [0, 7, d.steps - 1] : [0, Math.round((d.steps - 1) / 3), Math.round(((d.steps - 1) * 2) / 3), d.steps - 1];
  for (const m of new Set(marks)) {
    g.textAlign = m === 0 ? "left" : m === d.steps - 1 ? "right" : "center";
    g.fillText(m === 0 ? "today" : `day ${m}`, x(m), h - b.bottom + 20);
  }
}
