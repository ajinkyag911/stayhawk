// How a stay's price is described in words.

import type { BestStay, FewSites, FinderHotel, Place, Stay } from "./types";
import { DAY, ago, inr, plural } from "./format";

// TripAdvisor writes a locality with every district and region above it, sometimes cut short.
const REGIONS = [
  / North Holland.*$/, / Eastern Norway.*$/, / Kochi Cochin.*$/, / (Cochin|Trivandrum) .*$/, / District Kerala$/,
  / (Ernakulam|Idukki|Thiruvananthapuram|Kottayam|Wayanad|Kozhikode|Kasaragod|Alappuzha|Thrissur|Palakkad|Kannur|Kollam)( Dis.*)?$/,
  / (North|South) Goa Dis.*$/, / \S+ Pref.*$/, / Langkawi Dis.*$/, / (Quang Nam|\S+) Prov.*$/, / Wilayah.*$/, /(^| )(Greater )?London England.*$/,
  / Ile.de.France.*$/i, / Lazio.*$/, / Bohemia.*$/, / Attica.*$/, /(^| )Penang Island.*$/, /(^| )Phu Quoc Island.*$/, / Krabi Town.*$/,
  / Nusa Dua Peninsula.*$/, / (Gianyar|Badung|Karangasem|Tabanan|Buleleng|Klungkung|Bangli|Jembrana)( Reg.*| Bali)?$/,
];
const DISTRICTS = /\b(Kathu|Bardez|Salcette|Canacona|Mueang|Kien Giang)\b/g;

/** "Calangute, Goa": the locality and the place, without the districts and without repeats. */
export function where(h: Pick<FinderHotel, "area">, place?: Pick<Place, "name">): string {
  let area = h.area;
  for (const r of REGIONS) area = area.replace(r, "");
  area = area.replace(DISTRICTS, "").replace(/\s+/g, " ").trim();
  if (!place) return area;
  const names = place.name.split(" & ");
  if (names.length > 1 && names.includes(area)) return area; // "Hoi An" says more than the pair
  let town = place.name;
  for (const n of names) while (area.endsWith(n)) [area, town] = [area.slice(0, -n.length).trim(), n];
  const words = area.split(" ");
  if (words.length > 1 && words.indexOf(words[words.length - 1]) < words.length - 1) area = words.slice(0, -1).join(" ");
  if (area.length > 26 || place.name.startsWith(area)) area = "";
  return [area, town].filter(Boolean).join(", ");
}

export const STALE_DAYS = 7;
export const ageDays = (seen: string) => (Date.now() - Date.parse(seen)) / DAY;

/** The stronger of the two measures: against the usual price, or against earlier checks. */
export function saving(b: BestStay): number {
  return Math.max(b.under ?? 0, b.fall ?? 0);
}

/** The one test for calling a price low, and for showing it in green: under the range the hotel
 *  normally moves in, by enough to matter. */
export const isLow = (price: number, usual: { mid: number; lo: number } | null) => usual != null && price < usual.lo && price <= usual.mid * 0.95;

export const isDeal = (b: BestStay) => !b.few && !b.thin && b.trust !== "low" && ageDays(b.seen) <= STALE_DAYS && b.usual != null && b.lo != null && isLow(b.p, { mid: b.usual, lo: b.lo });

/** Often a members-only price or another room, so never called a saving. */
export const fewNote = ([some, all]: FewSites) => `Only ${some} of ${all} sites have this price. Check the room and terms before booking.`;

export function verdict(b: BestStay): { text: string; save: boolean } {
  if (b.few) return { text: fewNote(b.few), save: false };
  if (isDeal(b)) {
    const pct = Math.round(saving(b));
    return (b.fall ?? 0) > (b.under ?? 0)
      ? { text: `${pct}% below earlier checks of this stay`, save: true }
      : { text: `${pct}% below its usual price for these dates`, save: true };
  }
  if (ageDays(b.seen) > STALE_DAYS) return { text: `Not checked again since ${ago(b.seen)}`, save: false };
  if (b.thin) return { text: "Too few hotels checked around these dates to say what’s usual", save: false };
  if (b.label === "typical" || b.label === "good" || b.label === "great") return { text: "About its usual price for these dates", save: false };
  if (b.label === "high") return { text: "Dearer than usual for these dates", save: false };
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
  max: number | null;
  rating: number;
  belowUsual: boolean;
  sort: "deal" | "price" | "rating";
}

const SORTS = ["deal", "price", "rating"] as const;

/** Filters live in the address, so a link to all hotels in a place really shows all of them. */
export function readFilter(query: URLSearchParams, place: string | null, months: string[]): StayFilter {
  const max = Number(query.get("max"));
  const rating = Number(query.get("rating"));
  const month = query.get("month") ?? "";
  return {
    place: place ?? "all",
    month: months.includes(month) ? month : "any",
    max: max > 0 ? max : null,
    rating: rating > 0 && rating <= 5 ? rating : 0,
    belowUsual: query.get("low") === "1",
    sort: SORTS.find((s) => s === query.get("sort")) ?? "deal",
  };
}

export function filterHash(f: StayFilter): string {
  const q = new URLSearchParams();
  if (f.month !== "any") q.set("month", f.month);
  if (f.max != null) q.set("max", String(f.max));
  if (f.rating > 0) q.set("rating", String(f.rating));
  if (f.belowUsual) q.set("low", "1");
  if (f.sort !== "deal") q.set("sort", f.sort);
  return `#/stays${f.place === "all" ? "" : `/${f.place}`}${q.size ? `?${q}` : ""}`;
}

export const NO_FILTER: StayFilter = { place: "all", month: "any", max: null, rating: 0, belowUsual: false, sort: "deal" };

export interface StayRow {
  hotel: FinderHotel;
  /** Total for the standard stay, and when. */
  total: number;
  date: string | null;
  /** The month asked for, if one was. */
  month: string | null;
  /** False when the month's price is worked out from the season, not seen on a site. */
  seen: boolean;
  few?: FewSites;
  /** True when this is the hotel's overall best stay, so its verdict applies. */
  isBest: boolean;
}

export function filterStays(hotels: FinderHotel[], f: StayFilter, nights: number): StayRow[] {
  const rows: StayRow[] = [];
  for (const h of hotels) {
    if (f.place !== "all" && h.loc !== f.place) continue;
    if (h.rating < f.rating) continue;
    let row: StayRow | null = null;
    if (f.month === "any") {
      if (h.best) row = { hotel: h, total: h.best.p, date: h.best.d, month: null, seen: true, few: h.best.few, isBest: true };
    } else {
      const m = h.months[f.month];
      if (m) row = { hotel: h, total: m[0], date: m[1], month: f.month, seen: m[2] === 1, few: m[3], isBest: m[1] != null && m[1] === h.best?.d };
    }
    if (!row || (f.max != null && row.total / nights > f.max)) continue;
    if (f.belowUsual && !(row.isBest && h.best && isDeal(h.best))) continue;
    rows.push(row);
  }
  const by = {
    deal: (a: StayRow, b: StayRow) => Number(b.isBest) - Number(a.isBest) || b.hotel.score - a.hotel.score || a.total - b.total,
    price: (a: StayRow, b: StayRow) => a.total - b.total,
    rating: (a: StayRow, b: StayRow) => b.hotel.rating - a.hotel.rating || b.hotel.reviews - a.hotel.reviews,
  }[f.sort];
  return rows.sort(by);
}
