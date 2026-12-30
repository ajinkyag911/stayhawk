// The trip planner: what a holiday in each place would cost, and which places fit a budget.
// Hotel prices are measured; flights, daily spending and tax are estimates, and every estimate can
// be replaced by the person planning.

import type { Costs, FewSites, FinderData, FinderHotel, Place, PlaceCosts, Visa } from "./types";
import { DAY, addDays, clamp } from "./format";
import { fewNote } from "./stays";

export type Style = "careful" | "comfortable";
export type SortBy = "match" | "cost" | "weather";

export interface Trip {
  from: string;
  people: number;
  nights: number;
  /** "any" or a month such as "2027-03". */
  month: string;
  budget: number;
  style: Style;
}

/** Figures the person typed in, used instead of ours. */
export interface Overrides {
  /** Return fare per person, keyed by fareKey(). */
  fare: Record<string, number>;
  /** Spending per person per day, keyed by place. */
  daily: Record<string, number>;
}

export const DEFAULT_TRIP: Trip = { from: "DEL", people: 2, nights: 5, month: "any", budget: 120000, style: "careful" };
export const NO_OVERRIDES: Overrides = { fare: {}, daily: {} };
export const LIMITS = { people: [1, 8], nights: [2, 21], budget: [5000, 5000000] } as const;

const PEOPLE_PER_ROOM = 2;
const EUROPE = new Set(["GB", "FR", "IT", "CZ", "GR", "AT", "NL", "NO", "SE"]);
export const CLOSE = 1.25; // "a little over" reaches this far past the budget

const round = (v: number, to: number) => Math.round(v / to) * to;

export function readTrip(raw: Partial<Record<keyof Trip, unknown>>, data?: FinderData): Trip {
  const num = (v: unknown, [lo, hi]: readonly [number, number], fallback: number) => {
    const n = Math.round(Number(v));
    return v != null && v !== "" && Number.isFinite(n) ? clamp(n, lo, hi) : fallback;
  };
  const from = String(raw.from ?? "");
  const month = String(raw.month ?? "");
  const months = data ? monthsAhead(data) : null;
  return {
    from: !data || data.costs.origins.some((o) => o.id === from) ? from || DEFAULT_TRIP.from : DEFAULT_TRIP.from,
    people: num(raw.people, LIMITS.people, DEFAULT_TRIP.people),
    nights: num(raw.nights, LIMITS.nights, DEFAULT_TRIP.nights),
    month: /^\d{4}-\d{2}$/.test(month) && (!months || months.includes(month)) ? month : "any",
    budget: num(raw.budget, LIMITS.budget, DEFAULT_TRIP.budget),
    style: raw.style === "comfortable" ? "comfortable" : "careful",
  };
}

const MIN_HOTELS = 5;

/** A month with one or two hotels priced says nothing about a place, so it takes five (or all of
 *  them, where we follow fewer). */
const enough = (priced: number, followed: number) => priced > 0 && priced >= Math.min(MIN_HOTELS, followed);

const coveredBy = new WeakMap<FinderData, string[]>(); // asked for on every change, and the same each time

/** Months in which at least one place has enough hotels priced, soonest first. */
export function monthsCovered(data: FinderData): string[] {
  if (!coveredBy.has(data)) coveredBy.set(data, findCovered(data));
  return coveredBy.get(data)!;
}

/** The first month worth offering: nobody plans for one that is all but over. */
const firstMonth = (data: FinderData) => addDays(data.from, 7).slice(0, 7);

/** The next twelve months, all of which can be planned for. Where hotels have no prices yet, the plan
 *  says that it is guessing. */
export function monthsAhead(data: FinderData): string[] {
  const [y, m] = firstMonth(data).split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

function findCovered(data: FinderData): string[] {
  const followed = new Map<string, number>();
  const priced = new Map<string, number>();
  for (const h of data.hotels) {
    followed.set(h.loc, (followed.get(h.loc) ?? 0) + 1);
    for (const m of Object.keys(h.months)) priced.set(`${m} ${h.loc}`, (priced.get(`${m} ${h.loc}`) ?? 0) + 1);
  }
  const soon = firstMonth(data);
  const out = new Set<string>();
  for (const [key, n] of priced) {
    const [m, loc] = key.split(" ");
    if (m >= soon && enough(n, followed.get(loc)!)) out.add(m);
  }
  return [...out].sort();
}

export function kilometres(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** A fare someone looked up holds for one month only. */
export const fareKey = (from: string, place: Pick<Place, "id">, month: string) => `${from}-${place.id}-${month}`;

/** A return economy fare for one person, estimated from the distance and the month. */
export function fareEstimate(costs: Costs, from: string, place: Place, month: string): number | null {
  const origin = costs.origins.find((o) => o.id === from);
  const pc = costs.places[place.id];
  if (!origin || !pc) return null;
  const { base, per_km, months, europe_months } = costs.flights;
  const m = String(Number(month.slice(5)));
  const season = (EUROPE.has(place.code) ? europe_months[m] : undefined) ?? months[m] ?? 1;
  return round((base + per_km * kilometres(origin, pc.airport)) * (pc.fare_factor ?? 1) * season, 500);
}

/** Price per night for this many nights, against the standard stay the site prices. */
export function lengthFactor(place: Place, nights: number, standard: number): number {
  const known: [number, number][] = Object.entries(place.lengths ?? {}).map(([n, f]) => [Number(n), f]);
  known.push([standard, 1]);
  known.sort((a, b) => a[0] - b[0]);
  if (nights <= known[0][0]) return known[0][1];
  for (let i = 1; i < known.length; i++) {
    const [n0, f0] = known[i - 1];
    const [n1, f1] = known[i];
    if (nights <= n1) return f0 + ((f1 - f0) * (nights - n0)) / (n1 - n0);
  }
  return known[known.length - 1][1];
}

/** How dear one check-in day is in this place, 1 being typical. */
export function levelOn(place: Place, day: string): number {
  const { levels } = place;
  const i = levels ? Math.round((Date.parse(day) - Date.parse(levels.from)) / DAY) : -1;
  return levels?.v[i] ?? place.months[day.slice(0, 7)] ?? 1;
}

/** What a stay costs, from the price of the standard stay. Nights beyond it are counted at the
 *  hotel's usual price on those dates: the price we found is only good for the nights we checked. */
function roomTotal(place: Place, hotel: FinderHotel, nights: number, standard: number, price: StayPrice): number {
  let total = (price.standard / standard) * Math.min(nights, standard);
  for (let n = standard; n < nights; n++) {
    total += price.date && hotel.usual ? hotel.usual * levelOn(place, addDays(price.date, n)) : price.standard / standard;
  }
  return Math.round(total * lengthFactor(place, nights, standard));
}

export const roomsFor = (people: number) => Math.ceil(people / PEOPLE_PER_ROOM);

export function visaFor(costs: Costs, place: Place, day: string): Visa | null {
  const visa = costs.visas[place.code];
  return visa ? (visa.from && day < visa.from ? { ...visa, need: "none", fee: 0 } : visa) : null;
}

export interface CostLine {
  id: "flights" | "stay" | "spending" | "entry";
  label: string;
  total: number;
  detail: string;
}

/** The price of one standard stay. */
export interface StayPrice {
  standard: number;
  /** Check-in, or null when the price is an estimate for any date in the month. */
  date: string | null;
  /** Whether a travel site was seen offering it. */
  seen: boolean;
  few?: FewSites;
}

export interface Option {
  hotel: FinderHotel;
  /** Check-in, or null when the month's price is an estimate for any date in it. */
  date: string | null;
  seen: boolean;
  few?: FewSites;
  /** One room, whole stay, as the travel site shows it. */
  room: number;
  total: number;
  lines: CostLine[];
}

export interface PlacePlan {
  place: Place;
  month: string;
  option: Option;
  /** Hotels to consider for this month, the suggested one first. */
  options: Option[];
  fits: boolean;
  left: number;
  score: number;
  weather: Weather;
  /** % the month's hotel prices sit below (+) or above (-) the place's typical level. */
  below: number | null;
  /** Hardly any hotel has a price for this month yet, so theirs are guessed from what they usually charge. */
  rough: boolean;
  /** Totals for every month we have prices for. */
  months: { month: string; total: number }[];
  tightVisa: boolean;
  events: string[];
}

export interface Weather {
  hi: number;
  lo: number;
  wet: number;
  score: number;
  text: string;
}

export function weatherIn(costs: PlaceCosts, month: string): Weather {
  const [hi, lo, wet] = costs.climate[Number(month.slice(5)) - 1];
  const heat = hi >= 35 ? "very hot" : hi >= 29 ? "hot" : hi >= 23 ? "warm" : hi >= 16 ? "mild" : hi >= 9 ? "cool" : "cold";
  const rain = wet <= 3 ? "dry" : wet <= 8 ? "some rain" : wet <= 14 ? "often wet" : "very wet";
  const comfort = hi < 24 ? clamp((hi - 4) / 20, 0, 1) : clamp(1 - Math.max(0, hi - 31) / 8, 0, 1);
  const dry = clamp(1 - (wet - 3) / 14, 0, 1);
  return { hi, lo, wet, score: 0.65 * dry + 0.35 * comfort, text: `${heat[0].toUpperCase()}${heat.slice(1)}, ${rain}` };
}

/** Everything but the hotel, per person where it makes sense. */
function otherCosts(data: FinderData, place: Place, trip: Trip, month: string, day: string, over: Overrides) {
  const { costs } = data;
  const pc = costs.places[place.id];
  const fare = over.fare[fareKey(trip.from, place, month)] ?? fareEstimate(costs, trip.from, place, month) ?? 0;
  const daily = over.daily[place.id] ?? pc.daily[trip.style === "careful" ? 0 : 1];
  const visa = visaFor(costs, place, day);
  return { fare, daily, visaFee: visa?.fee ?? 0, transfer: pc.transfer ?? 0 };
}

const each = (n: number) => (n === 1 ? "for one person" : `for ${n} people`);

/** How the hotel line was arrived at, so an estimate never passes for a checked price. */
function hotelNote(nights: number, standard: number, seen: boolean, rooms: number, tax: number, few?: FewSites): string {
  const basis = !seen
    ? "estimated from its usual price"
    : nights === standard
      ? "at a price we checked"
      : nights > standard
        ? `${standard} at a price we checked and ${nights - standard} at its usual price`
        : `estimated from a price for ${standard}`;
  return `${rooms > 1 ? `${rooms} rooms, ` : ""}${nights} nights, ${basis}. Includes ${tax}% for taxes.${few ? ` ${fewNote(few)}` : ""}`;
}

/** The whole trip at one hotel, from its cheapest price in a month. */
export function priceOption(data: FinderData, place: Place, hotel: FinderHotel, trip: Trip, month: string, over: Overrides): Option | null {
  const price = hotel.months[month];
  return price ? priceTrip(data, place, hotel, trip, month, { standard: price[0], date: price[1], seen: price[2] === 1, few: price[3] }, over) : null;
}

/** The whole trip at one hotel, from the price of a particular stay. */
export function priceTrip(data: FinderData, place: Place, hotel: FinderHotel, trip: Trip, month: string, price: StayPrice, over: Overrides): Option | null {
  if (!data.costs.places[place.id]) return null;
  const { date, seen, few } = price;
  const rooms = roomsFor(trip.people);
  const room = roomTotal(place, hotel, trip.nights, data.nights, price);
  const day = date ?? `${month}-15`;
  const { fare, daily, visaFee, transfer } = otherCosts(data, place, trip, month, day, over);
  const stay = Math.round(room * rooms * (1 + data.costs.hotel_tax_pct / 100));
  const lines: CostLine[] = [
    { id: "flights", label: "Flights", total: fare * trip.people, detail: `Return, ${each(trip.people)}` },
    {
      id: "stay",
      label: "Hotel",
      total: stay,
      detail: hotelNote(trip.nights, data.nights, seen, rooms, data.costs.hotel_tax_pct, few),
    },
    { id: "spending", label: "Food and getting around", total: daily * trip.people * trip.nights, detail: `${trip.nights} days ${each(trip.people)}` },
    { id: "entry", label: !transfer ? "Visa" : visaFee ? "Visa and airport transfer" : "Airport transfer", total: (visaFee + transfer) * trip.people, detail: each(trip.people) },
  ];
  // Much of this is estimated, so nothing is shown to the last rupee.
  for (const l of lines) l.total = round(l.total, 100);
  return { hotel, date, seen, few, room, total: lines.reduce((s, l) => s + l.total, 0), lines };
}

/** The same for a month without a price: what the hotel usually charges, at that month's level if we
 *  know it. Holidays can cost far more, so a plan built on these says it is a guess. */
function guessOption(data: FinderData, place: Place, hotel: FinderHotel, trip: Trip, month: string, over: Overrides): Option | null {
  if (!hotel.usual) return null;
  const standard = hotel.usual * data.nights * (place.months[month] ?? 1);
  return priceTrip(data, place, hotel, trip, month, { standard, date: null, seen: false }, over);
}

/** The hotels worth suggesting: the careful traveller sees the cheaper end, the comfortable one the
 *  middle, each ordered by rating and price together. The first one that fits the budget leads. */
export function suggest(options: Option[], trip: Trip): Option[] {
  if (!options.length) return [];
  const byPrice = [...options].sort((a, b) => a.room - b.room || a.hotel.name.localeCompare(b.hotel.name));
  const n = byPrice.length;
  const [lo, hi] = trip.style === "careful" ? [0, 0.45] : [0.35, 0.8];
  let pool = byPrice.slice(Math.floor(n * lo), Math.max(Math.floor(n * lo) + 3, Math.ceil(n * hi)));
  if (!pool.some((o) => o.total <= trip.budget)) pool = byPrice.slice(0, 3);
  const cheap = pool[0].room;
  const worth = (o: Option) => (o.hotel.rating - 4.3) / 0.7 - (o.room / cheap - 1) * 0.6 + (o.seen && !o.few ? 0.25 : 0);
  return pool
    .sort((a, b) => Number(b.total <= trip.budget) - Number(a.total <= trip.budget) || worth(b) - worth(a) || a.room - b.room)
    .slice(0, 3);
}

/** One month in one place. Too few prices to go by means no plan, unless guessing is allowed: that is
 *  for a month someone asked for, never for picking one on their behalf. */
function planMonth(data: FinderData, place: Place, trip: Trip, month: string, over: Overrides, today: string, hotelKey?: string, guess = false): Omit<PlacePlan, "months"> | null {
  const pc = data.costs.places[place.id];
  const here = data.hotels.filter((h) => h.loc === place.id);
  const priced = here.filter((h) => h.months[month]).length;
  const rough = !enough(priced, here.length);
  if (!pc || (rough && !guess)) return null;
  const all = here
    .map((h) => priceOption(data, place, h, trip, month, over) ?? (rough ? guessOption(data, place, h, trip, month, over) : null))
    .filter((o): o is Option => o != null);
  if (!all.length) return null;
  let options = suggest(all, trip);
  const wanted = hotelKey ? all.find((o) => o.hotel.key === hotelKey) : undefined;
  if (wanted && !options.includes(wanted)) options = [wanted, ...options.slice(0, 2)];
  const option = wanted ?? options[0];
  const weather = weatherIn(pc, month);
  const level = place.months[month] ?? null;
  const visa = visaFor(data.costs, place, option.date ?? `${month}-15`);
  const ready = addDays(today, visa?.need === "none" ? 0 : (visa?.lead_days ?? 0));
  const tightVisa = (option.date ?? lastDay(month)) < ready;
  const left = trip.budget - option.total;
  const cheapNow = level == null ? 0.4 : clamp((1.15 - level) / 0.45, 0, 1);
  const score =
    0.4 * weather.score +
    0.3 * clamp(left / trip.budget / 0.5, 0, 1) +
    0.15 * cheapNow +
    0.15 * clamp((option.hotel.rating - 4.3) / 0.6, 0, 1) -
    (tightVisa ? 0.5 : 0);
  const events = place.events
    .filter((e) => overlaps(e, option.date, month, trip.nights))
    .map((e) => e.name);
  return {
    place, month, option, options, fits: left >= 0, left, score, weather, tightVisa, events, rough,
    below: level == null ? null : Math.round((1 - level) * 100),
  };
}

const lastDay = (month: string) => addDays(`${addDays(`${month}-28`, 4).slice(0, 7)}-01`, -1);

function overlaps(e: { start: string; end: string }, date: string | null, month: string, nights: number) {
  if (!date) return e.start.slice(0, 7) <= month && e.end.slice(0, 7) >= month;
  return e.start <= addDays(date, nights) && e.end >= date;
}

/** What someone settled on for a place while looking at it. */
export interface Choice {
  hotel?: string;
  /** Keeps the month still while they compare hotels and type in fares. */
  month?: string;
}

/** The best plan for one place: the chosen month, or the best of all months we have prices for. */
export function planPlace(
  data: FinderData, place: Place, trip: Trip, over: Overrides, today: string, covered = monthsCovered(data), pick: Choice = {},
): PlacePlan | null {
  const plans = covered.map((m) => planMonth(data, place, trip, m, over, today, pick.hotel)).filter((p) => p != null);
  const months = plans.map((p) => ({ month: p.month, total: p.option.total }));
  const held = trip.month === "any" ? plans.find((p) => p.month === pick.month) : undefined;
  const asked = () => plans.find((p) => p.month === trip.month) ?? planMonth(data, place, trip, trip.month, over, today, pick.hotel, true);
  const choice = held ? held : trip.month === "any" ? plans.sort((a, b) => Number(b.fits) - Number(a.fits) || b.score - a.score)[0] : asked();
  return choice ? { ...choice, months } : null;
}

const SORTS: Record<SortBy, (a: PlacePlan, b: PlacePlan) => number> = {
  match: (a, b) => b.score - a.score,
  cost: (a, b) => a.option.total - b.option.total,
  weather: (a, b) => b.weather.score - a.weather.score || b.score - a.score,
};

export interface Ranking {
  fits: PlacePlan[];
  close: PlacePlan[];
  over: PlacePlan[];
  /** Places with no price for the chosen month yet. */
  missing: Place[];
}

/** Places someone has opened or changed keep their full row, however far over budget they end up:
 *  otherwise the figure or hotel that put them there could not be changed back. */
function isTouched(plan: PlacePlan, trip: Trip, over: Overrides, pick: Choice = {}): boolean {
  return !!(pick.hotel || pick.month) || over.daily[plan.place.id] != null || over.fare[fareKey(trip.from, plan.place, plan.month)] != null;
}

export function rankPlaces(data: FinderData, trip: Trip, over: Overrides, today: string, sort: SortBy = "match", picks: Record<string, Choice> = {}): Ranking {
  const out: Ranking = { fits: [], close: [], over: [], missing: [] };
  const covered = monthsCovered(data);
  for (const place of data.places) {
    const plan = planPlace(data, place, trip, over, today, covered, picks[place.id]);
    if (!plan) out.missing.push(place);
    else if (plan.fits) out.fits.push(plan);
    else if (plan.option.total <= trip.budget * CLOSE || isTouched(plan, trip, over, picks[place.id])) out.close.push(plan);
    else out.over.push(plan);
  }
  out.fits.sort(SORTS[sort]);
  out.close.sort((a, b) => a.option.total - b.option.total);
  out.over.sort((a, b) => a.option.total - b.option.total);
  return out;
}

/** The least each place could cost: it fits any budget from there up. Holds to the hotel or month
 *  someone settled on, as the ranking does. */
export function cheapestTotals(data: FinderData, trip: Trip, over: Overrides, today: string, picks: Record<string, Choice> = {}): number[] {
  const covered = monthsCovered(data);
  const poor = { ...trip, budget: 1 }; // nothing fits, so the cheapest hotels are the ones suggested
  return data.places.flatMap((place) => {
    const pick = picks[place.id] ?? {};
    const all = (trip.month === "any" ? covered : [trip.month]).map((m) => planMonth(data, place, poor, m, over, today, pick.hotel, trip.month !== "any")).filter((p) => p != null);
    const held = trip.month === "any" ? all.filter((p) => p.month === pick.month) : [];
    const totals = (held.length ? held : all).flatMap((p) => (p.option.hotel.key === pick.hotel ? p.option : p.options)).map((o) => o.total);
    return totals.length ? [Math.min(...totals)] : [];
  });
}

/** The same places in the order they were in before, for while someone is typing in one of them. */
export function holdOrder(now: Ranking, before: Ranking): Ranking {
  const plans = new Map([...now.fits, ...now.close, ...now.over].map((p) => [p.place.id, p]));
  const same = (group: PlacePlan[]) => group.flatMap((p) => plans.get(p.place.id) ?? []);
  return { fits: same(before.fits), close: same(before.close), over: same(before.over), missing: now.missing };
}

// ---- the usual price range of one stay ----

export interface UsualRange {
  mid: number;
  lo: number;
  hi: number;
}

/** What a hotel usually charges for a check-in date: the hotel's own level, times how dear that date
 *  is in this place, give or take how much the hotel's prices vary. */
export function usualRange(level: number | null, spread: number | null, dateLevel: number | undefined, range: [number, number]): UsualRange | null {
  if (level == null || spread == null || dateLevel == null) return null;
  const mid = level * dateLevel;
  return { mid, lo: mid * Math.exp(range[0] * spread), hi: mid * Math.exp(range[1] * spread) };
}
