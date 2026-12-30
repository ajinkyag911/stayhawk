// How a stay's price is described in words.

import type { Abouts, BestStay, FewSites, FinderData, FinderHotel, LowRule, Place, Stay } from "./types";
import { DAY, ago, inr, monthName, plural } from "./format";
import { hotelsIn, isRough, monthPrice } from "./months";
import { isSearch, matcher } from "./search";

export const STALE_DAYS = 7;
export const ageDays = (seen: string) => (Date.now() - Date.parse(seen)) / DAY;

/** The stronger of the two measures: against the usual price, or against earlier checks. */
export function saving(b: BestStay): number {
  return Math.max(b.under ?? 0, b.fall ?? 0);
}

/** The one test for calling a price low, and for showing it in green: under the range the hotel
 *  normally moves in, by enough to matter, with enough dates behind that range. */
export const isLow = (price: number, usual: { mid: number; lo: number } | null, dates: number | null, rule: LowRule) =>
  usual != null && price < usual.lo && price <= usual.mid * (1 - rule.pct / 100) && (dates == null || dates >= rule.dates);

export const isDeal = (b: BestStay) => b.deal && ageDays(b.seen) <= STALE_DAYS;

/** With fewer priced dates than this, a usual price is a first estimate and says how many it has. */
export const FEW_DATES = 8;
export const isEarly = (dates: number | null): dates is number => dates != null && dates < FEW_DATES;

const near = (v: number) => inr(Math.round(v / 100) * 100);
export const between = (lo: number, hi: number) => (near(lo) === near(hi) ? `about ${near(lo)}` : `${near(lo)} to ${near(hi)}`);
const checks = (dates: number | null) => (dates == null ? "" : `, from ${plural(dates, "check")}`);

/** "Usually ₹6,200 to ₹9,800 a night, from 3 checks". `level` is how dear the month is there. */
export function usualText(h: Pick<FinderHotel, "usual" | "range" | "dates">, level = 1): string | null {
  if (!h.usual) return null;
  const mid = h.usual * level;
  return `Usually ${between(mid * (h.range?.[0] ?? 1), mid * (h.range?.[1] ?? 1))} a night${checks(h.dates)}`;
}

/** Often a members-only price or another room, so never called a saving. */
export const fewNote = ([some, all]: FewSites) =>
  `${all === 1 ? "Only one site lists it" : `Only ${some} of ${all} sites ${some === 1 ? "has" : "have"} this price`}. Check the room and terms before booking.`;

/** Said of a price worked out from what the hotel usually charges. There may have been one that no
 *  second site came near, so it never says that we saw none. A null `level` means we don't know how
 *  dear the month is, and then the price is only a guess. */
export function estimateText(h: Pick<FinderHotel, "usual" | "range" | "dates">, month: string | null, level: number | null = 1): string {
  const usual = usualText(h, level ?? 1);
  return `No reliable price ${month ? `for ${monthName(month)} yet` : "lately"}.${usual ? ` ${usual}${level == null ? ", but a busy month can cost far more" : ""}.` : ""}`;
}

/** Percent below usual from which a price would be called low, if enough checks stood behind it. */
const LOOKS_LOW = 25;

export function verdict(b: BestStay, dates: number | null, nights: number): { text: string; save: boolean } {
  if (b.few) return { text: fewNote(b.few), save: false };
  if (isDeal(b)) {
    const pct = Math.round(saving(b));
    return (b.fall ?? 0) > (b.under ?? 0)
      ? { text: `${pct}% below earlier checks of this stay`, save: true }
      : { text: `${pct}% below its usual price for these dates`, save: true };
  }
  if (ageDays(b.seen) > STALE_DAYS) return { text: "Seen over a week ago, so it may have changed", save: false };
  if (b.thin) return { text: "Too few hotels checked around these dates to say what’s usual", save: false };
  if (isEarly(dates) && !b.label && b.trust !== "low" && (b.under ?? 0) >= LOOKS_LOW) return { text: `Looks low, but ${plural(dates!, "check")} ${dates === 1 ? "is" : "are"} too few to be sure`, save: false };
  if (isEarly(dates) && b.lo != null && b.hi != null) return { text: `Usually ${between(b.lo / nights, b.hi / nights)} a night${checks(dates)}`, save: false };
  if (b.label === "high") return { text: "Dearer than usual for these dates", save: false };
  if (b.label && b.lo != null && b.p < b.lo) return { text: "Somewhat below its usual price for these dates", save: false };
  if (b.label && (b.under ?? 0) >= 10) return { text: "Within its usual range for these dates", save: false };
  if (b.label) return { text: "About its usual price for these dates", save: false };
  return { text: "Not enough to judge this price yet", save: false };
}

const TRUST = {
  high: "Several sites agree on this price",
  medium: "At least two sites list a price close to this",
  low: "No second site lists a price close to this, or the check is old",
};
/** Said wherever a price is quoted, unless it is from the last day or so. */
export const ageNote = (b: BestStay) => (ageDays(b.seen) > 1.5 ? `Checked ${ago(b.seen)}` : null);
export const trustText = (b: BestStay) => TRUST[b.trust];

/** One company, and mostly one price, so they count as one site. */
const TWINS = ["Expedia.com", "Hotels.com"];
const TWIN_NOTE = `${TWINS.join(" and ")} are one company, so we count them as one site.`;

/** What the table of sites leaves unexplained about the price we go by. */
export function siteNotes({ p, site, sites, ok, few, dummies = {} }: Stay): string[] {
  if (p == null) return [];
  const notes: string[] = [];
  const cheapest = Object.keys(sites).sort((a, b) => sites[a] - sites[b])[0];
  const isTwin = (s: string) => TWINS.includes(s) && TWINS.every((t) => sites[t] <= sites[s] * 1.05);
  if (sites[cheapest] < p) {
    notes.push(isTwin(cheapest) ? `${TWIN_NOTE} No other is near their price, so we go by ${site}.` : `${cheapest} is lower, but no other site is near it, so we go by ${site}.`);
  }
  if (ok === 0) notes.push(`${site && isTwin(site) ? `${TWIN_NOTE} ` : ""}No second site is close to this price. Check it before you rely on it.`);
  else if (few) notes.push(fewNote(few));
  const left = Object.keys(dummies);
  if (left.length) {
    const who = left.length > 2 ? plural(left.length, "site") : left.join(" and ");
    notes.push(`We left out ${who}, asking ${inr(Math.min(...Object.values(dummies)))} or more, far above what this hotel charges.`);
  }
  return notes;
}

/** Every price the sites gave was one we don't believe. */
export const noReliablePrice = (s: Stay | undefined) => s != null && s.p == null && Object.keys(s.dummies ?? {}).length > 0;

/** "16% dearer": how a stay's price moved between two checks. */
export function moveText(pct: number | null): string {
  if (pct == null) return "Too few sites in common";
  const n = Math.round(Math.abs(pct));
  return n === 0 ? "No change" : `${n}% ${pct < 0 ? "cheaper" : "dearer"}`;
}

const NEW_DAYS = 21;
/** Followed for so short a time that "usual" is only a first estimate. */
export const isNew = (since: string | null, today = new Date()) => since != null && (today.getTime() - Date.parse(since)) / DAY < NEW_DAYS;

export const perNight = (total: number, nights: number) => Math.round(total / nights);

export interface StayFilter {
  place: string;
  month: string;
  /** Part of a hotel's name or area. */
  search: string;
  max: number | null;
  rating: number;
  belowUsual: boolean;
  sort: "deal" | "price" | "rating" | "reviews";
}

const SORTS = ["deal", "price", "rating", "reviews"] as const;

/** Filters live in the address, so a link to all hotels in a place really shows all of them. */
export function readFilter(query: URLSearchParams, place: string | null, months: string[]): StayFilter {
  const max = Number(query.get("max"));
  const rating = Number(query.get("rating"));
  const month = query.get("month") ?? "";
  const search = (query.get("q") ?? "").trim();
  return {
    place: place ?? "all",
    month: months.includes(month) ? month : "any",
    search: isSearch(search) ? search : "",
    max: max > 0 ? max : null,
    rating: rating > 0 && rating <= 5 ? rating : 0,
    belowUsual: query.get("low") === "1",
    sort: SORTS.find((s) => s === query.get("sort")) ?? "deal",
  };
}

export function filterHash(f: StayFilter): string {
  const q = new URLSearchParams();
  if (isSearch(f.search)) q.set("q", f.search.trim());
  if (f.month !== "any") q.set("month", f.month);
  if (f.max != null) q.set("max", String(f.max));
  if (f.rating > 0) q.set("rating", String(f.rating));
  if (f.belowUsual) q.set("low", "1");
  if (f.sort !== "deal") q.set("sort", f.sort);
  return `#/stays${f.place === "all" ? "" : `/${f.place}`}${q.size ? `?${q}` : ""}`;
}

export const NO_FILTER: StayFilter = { place: "all", month: "any", search: "", max: null, rating: 0, belowUsual: false, sort: "deal" };

export interface StayRow {
  hotel: FinderHotel;
  /** Total for the standard stay, and when. */
  total: number;
  date: string | null;
  /** The month asked for, if one was. */
  month: string | null;
  /** How dear that month is in this place, 1 being typical; null when we don't know. */
  level: number | null;
  /** False when no site was seen with a price, so the total is worked out from what the hotel usually charges. */
  seen: boolean;
  few?: FewSites;
  /** True when this is the hotel's overall best stay, so its verdict applies. */
  isBest: boolean;
}

/** One hotel as the list shows it: its best stay, or its cheapest in the month asked for. The month's
 *  price is the one the planner goes by. */
function stayRow(data: FinderData, h: FinderHotel, place: Place, month: string, rough: boolean): StayRow | null {
  if (month === "any") {
    const at = { hotel: h, month: null, level: 1 };
    if (h.best) return { ...at, total: h.best.p, date: h.best.d, seen: true, few: h.best.few, isBest: true };
    return h.usual ? { ...at, total: Math.round(h.usual * data.nights), date: null, seen: false, isBest: false } : null;
  }
  const price = monthPrice(data, place, h, month, rough);
  if (!price) return null;
  const { standard, date, seen, few } = price;
  return { hotel: h, month, level: place.months[month] ?? null, total: Math.round(standard), date, seen, few, isBest: seen && date === h.best?.d };
}

const ORDER: Record<StayFilter["sort"], (a: StayRow, b: StayRow) => number> = {
  deal: (a, b) => Number(b.isBest) - Number(a.isBest) || Number(b.seen) - Number(a.seen) || b.hotel.score - a.hotel.score || b.hotel.reviews - a.hotel.reviews,
  price: (a, b) => a.total - b.total,
  rating: (a, b) => b.hotel.rating - a.hotel.rating || b.hotel.reviews - a.hotel.reviews,
  reviews: (a, b) => b.hotel.reviews - a.hotel.reviews,
};

export function filterStays(data: FinderData, about: Abouts | null | undefined, f: StayFilter): StayRow[] {
  const found = matcher(data, about, f.search);
  const rows: StayRow[] = [];
  for (const place of data.places) {
    if (f.place !== "all" && place.id !== f.place) continue;
    const rough = f.month !== "any" && isRough(data, place, f.month);
    for (const h of hotelsIn(data, place.id)) {
      if (h.rating < f.rating || (found && !found(h.key))) continue;
      const row = stayRow(data, h, place, f.month, rough);
      if (!row || (f.max != null && row.total / data.nights > f.max)) continue;
      if (f.belowUsual && !(row.isBest && isDeal(h.best!))) continue;
      rows.push(row);
    }
  }
  return rows.sort(ORDER[f.sort]);
}
