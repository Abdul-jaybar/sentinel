export const usd = (x: number) => `${x < 0 ? "-" : ""}$${Math.abs(Math.round(x)).toLocaleString("en-US")}`;
export const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`;
/** Drops a trailing .0, for round inputs like leverage and price falls. */
export const short = (x: number, d = 1) => String(Number(x.toFixed(d)));
export const signed = (x: number, d = 3) => `${x < 0 ? "-" : "+"}${Math.abs(x).toFixed(d)}`;
export const date = (t: number, withDay = true) =>
  new Date(t).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: withDay ? "short" : "long", ...(withDay ? { day: "numeric" } : {}) });
export const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const word = (n: number) => WORDS[n] ?? String(n);
export const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
