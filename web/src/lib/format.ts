export const DAY = 86400e3;

const nf = (currency: string, max = 0) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: 0, maximumFractionDigits: max });

const cache = new Map<string, Intl.NumberFormat>();
export const money = (currency = "INR") => {
  if (!cache.has(currency)) cache.set(currency, nf(currency));
  return cache.get(currency)!;
};
export const inr = (v: number | null | undefined) => (v == null ? "—" : money("INR").format(v));

// By hand, because browsers disagree on how to shorten Indian amounts (₹1L, ₹1.0L, ₹1T for thousands).
// Lakhs get two decimals: a tenth of a lakh is ₹10,000, too coarse for a price.
const shorten = (v: number) => {
  const [unit, letter, digits] = v >= 9_995_000 ? [1e7, "Cr", 2] : v >= 99_950 ? [1e5, "L", 2] : v >= 999.5 ? [1e3, "K", 1] : [1, "", 0];
  return `₹${Number((v / unit).toFixed(digits))}${letter}`;
};
export const inrCompact = (v: number | null | undefined) => (v == null ? "—" : v < 0 ? `−${shorten(-v)}` : shorten(v));

export const fmtDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
export const fmtDateYear = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const fmtShortDay = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
export const fmtWeekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
export const fmtMonth = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
export const fmtMonthLong = new Intl.DateTimeFormat("en-GB", { month: "long" });
export const fmtMonthShort = new Intl.DateTimeFormat("en-GB", { month: "short" });
export const fmtDateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

export const localDate = (iso: string) => new Date(iso + "T00:00:00");
export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const todayIso = () => isoDay(new Date());
export const addDays = (iso: string, n: number) => {
  const d = localDate(iso);
  d.setDate(d.getDate() + n);
  return isoDay(d);
};

export function ago(iso: string) {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 3600) return `${plural(Math.max(1, Math.round(s / 60)), "minute")} ago`;
  if (s < 86400) return `${plural(Math.round(s / 3600), "hour")} ago`;
  if (s < 14 * 86400) return `${plural(Math.round(s / 86400), "day")} ago`;
  return fmtDate.format(new Date(iso));
}

export const pctChange = (from: number | null | undefined, to: number | null | undefined) =>
  from && to != null ? ((to - from) / from) * 100 : null;

export const pctText = (pct: number) => {
  const a = Math.abs(pct);
  return `${pct < 0 ? "−" : "+"}${a < 10 ? a.toFixed(1) : Math.round(a)}%`;
};

export const basisLabel = (b: string) => (b === "after_tax" ? "incl. taxes & fees" : "before tax");

const grouped = new Intl.NumberFormat("en-IN");
export const plural = (n: number, one: string, many = one + "s") => `${grouped.format(n)} ${n === 1 ? one : many}`;

/** "week", "2 weeks", "10 days": how long a stretch was, to go after "past". */
export const stretch = (days: number) => (days === 7 ? "week" : days % 7 === 0 ? plural(days / 7, "week") : plural(days, "day"));

export const nightsLabel = (n: number) => plural(n, "night");

export const guestsLabel = (t: { adults: number; children?: number[] }) => {
  const kids = t.children?.length ?? 0;
  return `${plural(t.adults, "adult")}${kids ? ` · ${plural(kids, "child", "children")}` : ""}`;
};

/** Without its year, a date almost a year off passes for one just ahead. */
const needsYear = (d: string) => d > addDays(todayIso(), 335);

/** "Sun 9 Jan", or "Sun 9 Jan 2028" when that is a long way off. */
export const shortDay = (d: string) => `${fmtShortDay.format(localDate(d))}${needsYear(d) ? ` ${d.slice(0, 4)}` : ""}`;

/** "2 to 7 Feb", "28 Feb to 5 Mar". */
export const stayRange = (a: string, b: string) => {
  const from = localDate(a);
  const to = localDate(b);
  return `${from.getMonth() === to.getMonth() ? from.getDate() : fmtDate.format(from)} to ${fmtDate.format(to)}${needsYear(a) ? ` ${b.slice(0, 4)}` : ""}`;
};
export const monthName = (m: string) => fmtMonthLong.format(localDate(`${m}-01`));
export const monthYear = (m: string) => fmtMonth.format(localDate(`${m}-01`));
export const monthShort = (m: string) => fmtMonthShort.format(localDate(`${m.slice(0, 7)}-01`));

export const hotelKey = (name: string) => name.split(" · ")[0].trim();
export const roomTitle = (name: string) => name.split(" · ").slice(1).join(" · ") || name;

export const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** TripAdvisor's CDN resizes on the fly, but only to widths in whole hundreds (640 fails, 700
 *  works); ask for a card-sized image instead of the multi-megabyte original. */
export const photo = (url: string | null, w = 600) =>
  url ? `${url.split("?")[0]}?w=${Math.max(100, Math.ceil(w / 100) * 100)}` : null;
