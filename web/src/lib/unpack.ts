// Turns docs/data/finder.json and details.json into the shapes the app works with. Two formats are
// about: the first wrote every hotel out in full, the second packs each into a row and leaves what is
// only for show to details.json. The app and the data are published apart, so both must work.

import type {
  Abouts, BestStay, Costs, DealLabel, Drop, FewSites, FinderData, FinderHotel, HotelAbout, LeadRow, LowRule, Place, SeenStay, Trust, WaitingTest,
} from "./types";
import { isLow } from "./stays";

/** What every format has. */
interface Shared {
  generated_at: string;
  nights: number;
  adults: number;
  from: string;
  to: string;
  far: string;
  checks: number;
  drops: Drop[];
  lead: LeadRow[];
  waiting: WaitingTest;
  costs: Costs;
}

export interface FirstHotel extends HotelAbout {
  key: string;
  loc: string;
  name: string;
  rating: number;
  reviews: number;
  usual: number | null;
  best: Omit<BestStay, "deal"> | null;
  /** [total, check-in or null, 1 when seen on a site and 0 when estimated, few sites]. */
  months: Record<string, [number, string | null, 0 | 1, FewSites?]>;
  score: number;
}

export interface FirstFormat extends Shared {
  format?: undefined;
  places: (Omit<Place, "recent" | "since"> & { week: Place["recent"] })[];
  hotels: FirstHotel[];
}

/** [check-in, total, site, seen, usual total, label, trust, fall, few sites, thin], cut short after the last that says something. */
type BestRow = [string, number, string, string, (number | null)?, (DealLabel | null)?, (Trust | null)?, (number | null)?, (FewSites | null)?, (0 | 1)?];
/** [key, name, rating, reviews, usual a night, dates behind it, spread, score, peers, best, months]. */
type HotelRow = [string, string, number, number, number, number, number | null, number, number | null, BestRow | null, [string, number, (FewSites | null)?][]];

export interface SecondFormat extends Shared {
  format: 2;
  bar: FinderData["bar"];
  places: (Place & { range: [number, number] })[];
  hotels: Record<string, HotelRow[]>;
}

/** [type, link, image, latitude, longitude, first check]. */
export interface DetailsFile {
  generated_at: string;
  hotels: Record<string, [string, string, string | null, number | null, number | null, string | null]>;
}

const FIRST_BAR = { rating: 4.3, reviews: 200 };
/** The first format's hotels had dozens of dates each, so a small gap already meant something. */
const FIRST_LOW: LowRule = { pct: 5, dates: 0 };
/** With a few dates behind it, "usual" is off by about 15%, so it takes more of both. */
const SECOND_LOW: LowRule = { pct: 25, dates: 8 };

/** `about` is null when it has to come from details.json. */
export function unpackFinder(raw: FirstFormat | SecondFormat): { data: FinderData; about: Abouts | null } {
  return raw.format === 2 ? { data: fromSecond(raw), about: null } : fromFirst(raw);
}

function fromFirst(raw: FirstFormat): { data: FinderData; about: Abouts } {
  const about: Abouts = new Map();
  const since = new Map<string, string>();
  const hotels = raw.hotels.map(({ key, loc, name, rating, reviews, usual, best: b, months, score, type, area, url, image, since: first }): FinderHotel => {
    about.set(key, { type, area, url, image, since: first });
    if (first && first < (since.get(loc) ?? "9")) since.set(loc, first);
    const seen: Record<string, SeenStay> = {};
    for (const [m, [p, d, , few]] of Object.entries(months)) if (d) seen[m] = few ? { d, p, few } : { d, p };
    const judged = b?.usual != null && b.lo != null && b.hi != null;
    const deal = judged && !b.few && !b.thin && b.trust !== "low" && isLow(b.p, { mid: b.usual!, lo: b.lo! }, null, FIRST_LOW);
    return {
      key, loc, name, rating, reviews, usual, score, dates: null, months: seen,
      range: judged ? [b.lo! / b.usual!, b.hi! / b.usual!] : null,
      best: b && { ...b, deal },
    };
  });
  const places = raw.places.map(({ week, ...p }): Place => ({ ...p, recent: week, since: since.get(p.id) ?? null }));
  return { data: { ...raw, bar: FIRST_BAR, low: FIRST_LOW, places, hotels }, about };
}

function fromSecond(raw: SecondFormat): FinderData {
  const ranges = new Map(raw.places.map((p) => [p.id, p.range]));
  const hotels = Object.entries(raw.hotels).flatMap(([loc, rows]) => {
    const ends = ranges.get(loc);
    return rows.map(([key, name, rating, reviews, usual, dates, spread, score, , best, months]): FinderHotel => {
      const range: FinderHotel["range"] = spread && ends ? [Math.exp(ends[0] * spread), Math.exp(ends[1] * spread)] : null;
      const seen: Record<string, SeenStay> = {};
      for (const [d, p, few] of months) seen[d.slice(0, 7)] = few ? { d, p, few } : { d, p };
      return { key, loc, name, rating, reviews, usual, dates, range, score, months: seen, best: best && unpackBest(best, range) };
    });
  });
  return { ...raw, low: SECOND_LOW, hotels };
}

function unpackBest([d, p, site, seen, usual = null, label = null, trust, fall = null, few, thin]: BestRow, range: FinderHotel["range"]): BestStay {
  return {
    d, p, site, seen, usual, label, fall,
    trust: trust ?? "low",
    deal: label === "great" || label === "good",
    lo: usual && range && Math.round(usual * range[0]),
    hi: usual && range && Math.round(usual * range[1]),
    under: usual && Math.round((1 - p / usual) * 1000) / 10,
    ...(few && { few }),
    ...(thin && { thin }),
  };
}

const LOCALITY = /-Reviews-.*-([^-]+)\.html$/;
/** The locality in a TripAdvisor link: "...-Hoi_An_Quang_Nam_Province.html" is "Hoi An Quang Nam Province". */
export const areaOf = (url: string) => LOCALITY.exec(url)?.[1].replace(/_/g, " ").trim() ?? "";

export function unpackDetails(raw: DetailsFile): Abouts {
  return new Map(Object.entries(raw.hotels).map(([key, [type, url, image, , , since]]) => [key, { type, url, image, since, area: areaOf(url) }]));
}
