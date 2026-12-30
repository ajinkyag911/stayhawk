// The trip planner: what a holiday in each place would cost, and which places fit a budget.
// Hotel prices are measured; flights, daily spending and tax are estimates, and every estimate can
// be replaced by the person planning.

import type { Costs, FewSites, FinderData, FinderHotel, Place, PlaceCosts, Visa } from "./types";
import { DAY, addDays, clamp, plural } from "./format";
import { hotelsIn, isRough, monthPrice, monthsAhead, monthsCovered, type StayPrice } from "./months";
import { fewNote, isEarly } from "./stays";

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

const PAST_END = 30; // days beyond the last known level, more than any trip runs over
const runs = new WeakMap<Place, { first: number; sums: number[] }>();

/** Running totals of a place's daily levels, in thousandths, so that adding up the nights of
 *  thousands of stays takes one subtraction each. */
function levelRun(place: Place) {
  if (!runs.has(place)) {
    const sums = [0];
    const { from, v } = place.levels!;
    for (let i = 0; i < v.length + PAST_END; i++) sums.push(sums[i] + Math.round(1000 * (v[i] ?? levelOn(place, addDays(from, i)))));
    runs.set(place, { first: Date.parse(from) / DAY, sums });
  }
  return runs.get(place)!;
}

/** The levels of the nights `from` to `to` after a check-in, added up. */
function levelSum(place: Place, checkIn: string, from: number, to: number): number {
  if (place.levels) {
    const { first, sums } = levelRun(place);
    const i = Math.round(Date.parse(checkIn) / DAY - first);
    if (i >= 0 && i + to < sums.length) return (sums[i + to] - sums[i + from]) / 1000;
  }
  let sum = 0;
  for (let n = from; n < to; n++) sum += levelOn(place, addDays(checkIn, n));
  return sum;
}

/** What a stay costs, from the price of the standard stay. Nights beyond it are counted at the
 *  hotel's usual price on those dates: the price we found is only good for the nights we checked. */
function roomTotal(place: Place, hotel: FinderHotel, nights: number, standard: number, price: StayPrice): number {
  const nightly = price.standard / standard;
  let total = nightly * Math.min(nights, standard);
  if (nights > standard) total += price.date && hotel.usual ? hotel.usual * levelSum(place, price.date, standard, nights) : nightly * (nights - standard);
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
  /** The few to consider first, the suggested or chosen one among them. */
  options: Option[];
  /** Hotels with a price or an estimate for this month, and how many of them fit the budget. */
  hotels: number;
  within: number;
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

const each = (n: number) => (n === 1 ? "for one person" : `for ${n} people`);
/** Much of a total is estimated, so nothing is shown to the last rupee. */
const hundreds = (v: number) => round(v, 100);
const middleOf = (month: string) => `${month}-15`;

/** What a trip costs apart from the room, and what a room adds. Every total on the site is made here,
 *  so the list, the slider's marks and the cost tables cannot disagree. */
function tripCosts(data: FinderData, place: Place, trip: Trip, month: string, over: Overrides) {
  const { costs } = data;
  const pc = costs.places[place.id];
  if (!pc) return null;
  const fare = over.fare[fareKey(trip.from, place, month)] ?? fareEstimate(costs, trip.from, place, month) ?? 0;
  const daily = over.daily[place.id] ?? pc.daily[trip.style === "careful" ? 0 : 1];
  const transfer = pc.transfer ?? 0;
  const flights = hundreds(fare * trip.people);
  const spending = hundreds(daily * trip.people * trip.nights);
  const rooms = roomsFor(trip.people);
  const taxed = 1 + costs.hotel_tax_pct / 100;
  const stay = (room: number) => hundreds(Math.round(room * rooms * taxed));
  const visaFee = (day: string) => visaFor(costs, place, day)?.fee ?? 0;
  const entry = (day: string) => hundreds((visaFee(day) + transfer) * trip.people);
  const total = (room: number, day: string) => flights + stay(room) + spending + entry(day);
  return { transfer, flights, spending, rooms, stay, visaFee, entry, total };
}

/** How the hotel line was arrived at, so an estimate never passes for a checked price. */
function hotelNote(nights: number, standard: number, seen: boolean, rooms: number, tax: number, dates: number | null, few?: FewSites): string {
  const usual = `its usual price${isEarly(dates) ? `, which rests on only ${plural(dates, "check")}` : ""}`;
  const basis = !seen
    ? `estimated from ${usual}`
    : nights === standard
      ? "at a price we checked"
      : nights > standard
        ? `${standard} at a price we checked and ${nights - standard} at ${usual}`
        : `estimated from a price for ${standard}`;
  return `${rooms > 1 ? `${rooms} rooms, ` : ""}${nights} nights, ${basis}. Includes ${tax}% for taxes.${few ? ` ${fewNote(few)}` : ""}`;
}

/** The whole trip at one hotel, from its cheapest price in a month or, without one, our estimate. */
export function priceOption(data: FinderData, place: Place, hotel: FinderHotel, trip: Trip, month: string, over: Overrides, guess = false): Option | null {
  const price = monthPrice(data, place, hotel, month, guess);
  return price && priceTrip(data, place, hotel, trip, month, price, over);
}

/** The whole trip at one hotel, from the price of a particular stay. */
export function priceTrip(data: FinderData, place: Place, hotel: FinderHotel, trip: Trip, month: string, price: StayPrice, over: Overrides): Option | null {
  const costs = tripCosts(data, place, trip, month, over);
  if (!costs) return null;
  const { date, seen, few } = price;
  const { transfer, rooms } = costs;
  const room = roomTotal(place, hotel, trip.nights, data.nights, price);
  const day = date ?? middleOf(month);
  const lines: CostLine[] = [
    { id: "flights", label: "Flights", total: costs.flights, detail: `Return, ${each(trip.people)}` },
    { id: "stay", label: "Hotel", total: costs.stay(room), detail: hotelNote(trip.nights, data.nights, seen, rooms, data.costs.hotel_tax_pct, hotel.dates, few) },
    { id: "spending", label: "Food and getting around", total: costs.spending, detail: `${trip.nights} days ${each(trip.people)}` },
    { id: "entry", label: !transfer ? "Visa" : costs.visaFee(day) ? "Visa and airport transfer" : "Airport transfer", total: costs.entry(day), detail: each(trip.people) },
  ];
  return { hotel, date, seen, few, room, total: costs.total(room, day), lines };
}

// ---- a place's hotels in one month ----

/** One room for the trip's nights at one hotel, before anything that depends on who travels. */
interface Room {
  hotel: FinderHotel;
  price: StayPrice;
  total: number;
  /** The day the visa rules are read for. */
  day: string;
}

interface Shelf {
  /** Cheapest first. */
  rooms: Room[];
  /** Hardly any hotel has a price for the month, so most of these are guesses. */
  rough: boolean;
}

const KEEP_NIGHTS = 3; // the slider's marks run a step behind the list, so more than one is in use
const shelves = new WeakMap<FinderData, Map<number, Map<string, Shelf>>>();

/** What each hotel in a place charges in a month, sorted. Only the data and the number of nights
 *  decide it, so it is worked out once and every change of budget, people or fares reads it. */
function shelfOf(data: FinderData, place: Place, month: string, nights: number): Shelf {
  let kept = shelves.get(data);
  if (!kept) shelves.set(data, (kept = new Map()));
  let made = kept.get(nights);
  if (!made) {
    if (kept.size >= KEEP_NIGHTS) kept.delete(kept.keys().next().value!);
    kept.set(nights, (made = new Map()));
  }
  const id = `${place.id} ${month}`;
  let shelf = made.get(id);
  if (!shelf) {
    const hotels = hotelsIn(data, place.id);
    const rough = isRough(data, place, month);
    const rooms: Room[] = [];
    for (const hotel of hotels) {
      const price = monthPrice(data, place, hotel, month, rough);
      if (price) rooms.push({ hotel, price, total: roomTotal(place, hotel, nights, data.nights, price), day: price.date ?? middleOf(month) });
    }
    rooms.sort((a, b) => a.total - b.total || (a.hotel.name < b.hotel.name ? -1 : 1));
    made.set(id, (shelf = { rooms, rough }));
  }
  return shelf;
}

/** The part of a place's hotels, by price, that suits each way of spending. */
const BAND: Record<Style, [number, number]> = { careful: [0, 0.45], comfortable: [0.35, 0.8] };
const SUGGESTED = 3;
const ENOUGH_DATES = 8; // past this many, more dates say nothing new

/** The order hotels are offered in: rating and price together, and how sure we are of the price. The
 *  price is held against the middle of the hotels that suit the style, because the cheapest of
 *  hundreds is an oddity. For the same reason nothing is gained by costing far less than that. */
function ranker(rooms: Room[], { style }: Trip, { rating }: FinderData["bar"]) {
  const n = rooms.length;
  const start = Math.floor(n * BAND[style][0]);
  const end = Math.min(n, Math.max(start + SUGGESTED, Math.ceil(n * BAND[style][1])));
  const middle = rooms[(start + end - 1) >> 1]?.total ?? 1;
  const worth = ({ hotel, price, total }: Room) =>
    (hotel.rating - rating) / 0.7 -
    0.6 * Math.max(total / middle, 0.6) +
    (price.seen && !price.few ? 0.6 : 0) +
    (0.15 * Math.min(hotel.dates ?? ENOUGH_DATES, ENOUGH_DATES)) / ENOUGH_DATES;
  return { start, end, worth };
}

/** Positions of the hotels to suggest: the best of those that suit the style and fit the budget, or
 *  of all that fit where those are too few, and then the cheapest of the rest. So the first one fits
 *  whenever any hotel does. */
function suggest(rooms: Room[], totals: number[], trip: Trip, bar: FinderData["bar"]): number[] {
  const { start, end, worth } = ranker(rooms, trip, bar);
  const best = (from: number, to: number) => {
    const top: { i: number; worth: number }[] = [];
    for (let i = from; i < to; i++) {
      if (totals[i] > trip.budget) continue;
      const w = worth(rooms[i]);
      let at = top.length;
      while (at > 0 && w > top[at - 1].worth) at--;
      if (at < SUGGESTED) top.splice(at, 0, { i, worth: w });
      if (top.length > SUGGESTED) top.pop();
    }
    return top.map((o) => o.i);
  };
  let picks = best(start, end);
  if (picks.length < SUGGESTED) picks = best(0, rooms.length);
  if (picks.length < SUGGESTED) picks.push(...cheapest(totals).filter((i) => !picks.includes(i)).slice(0, SUGGESTED - picks.length));
  return picks;
}

/** Positions from the lowest total up. Nearly the order they are in: only a visa fee that starts
 *  mid-month can put a dearer room before a cheaper one. */
const cheapest = (totals: number[]) => totals.map((_, i) => i).sort((a, b) => totals[a] - totals[b] || a - b);

const totalsFor = (rooms: Room[], costs: NonNullable<ReturnType<typeof tripCosts>>) => rooms.map((r) => costs.total(r.total, r.day));

export interface HotelList {
  count: number;
  /** How many fit the budget. */
  within: number;
  /** The first `n`, priced in full. */
  first: (n: number) => Option[];
}

/** Every hotel that can be chosen for a plan: the suggested ones, then the others that fit from the
 *  best match down, then the rest from the cheapest up. `ahead` is a hotel to put before them all. */
export function listHotels(data: FinderData, { place, month }: Pick<PlacePlan, "place" | "month">, trip: Trip, over: Overrides, ahead?: string): HotelList {
  const { rooms } = shelfOf(data, place, month, trip.nights);
  const costs = tripCosts(data, place, trip, month, over);
  if (!costs) return { count: 0, within: 0, first: () => [] };
  const totals = totalsFor(rooms, costs);
  const { worth } = ranker(rooms, trip, data.bar);
  const front = rooms.findIndex((r) => r.hotel.key === ahead);
  const lead = [...new Set([...(front < 0 ? [] : [front]), ...suggest(rooms, totals, trip, data.bar)])];
  const others = cheapest(totals).filter((i) => !lead.includes(i));
  const fitting = others.filter((i) => totals[i] <= trip.budget).map((i) => ({ i, worth: worth(rooms[i]) }));
  fitting.sort((a, b) => b.worth - a.worth || a.i - b.i);
  const order = [...lead, ...fitting.map((o) => o.i), ...others.filter((i) => totals[i] > trip.budget)];
  return {
    count: rooms.length,
    within: totals.filter((t) => t <= trip.budget).length,
    first: (n) => order.slice(0, n).map((i) => priceTrip(data, place, rooms[i].hotel, trip, month, rooms[i].price, over)!),
  };
}

/** One month in one place, with the hotels still unwritten: most months are only compared. */
interface MonthPlan extends Omit<PlacePlan, "months" | "option" | "options"> {
  total: number;
  /** The hotel the plan is for, then the others to consider. */
  lead: Room;
  rooms: Room[];
}

/** One month in one place. Too few prices to go by means no plan, unless guessing is allowed: that is
 *  for a month someone asked for, never for picking one on their behalf. */
function planMonth(data: FinderData, place: Place, trip: Trip, month: string, over: Overrides, today: string, hotelKey?: string, guess = false): MonthPlan | null {
  const pc = data.costs.places[place.id];
  const { rooms, rough } = shelfOf(data, place, month, trip.nights);
  const costs = tripCosts(data, place, trip, month, over);
  if (!pc || !costs || !rooms.length || (rough && !guess)) return null;
  const totals = totalsFor(rooms, costs);
  let picks = suggest(rooms, totals, trip, data.bar);
  const wanted = hotelKey ? rooms.findIndex((r) => r.hotel.key === hotelKey) : -1;
  if (wanted >= 0 && !picks.includes(wanted)) picks = [wanted, ...picks.slice(0, SUGGESTED - 1)];
  const at = wanted >= 0 ? wanted : picks[0];
  const lead = rooms[at];
  const { date, seen } = lead.price;
  const total = totals[at];
  const weather = weatherIn(pc, month);
  const level = place.months[month] ?? null;
  const visa = visaFor(data.costs, place, lead.day);
  const ready = addDays(today, visa?.need === "none" ? 0 : (visa?.lead_days ?? 0));
  const tightVisa = (date ?? lastDay(month)) < ready;
  const left = trip.budget - total;
  const cheapNow = level == null ? 0.4 : clamp((1.15 - level) / 0.45, 0, 1);
  const score =
    0.4 * weather.score +
    0.3 * clamp(left / trip.budget / 0.5, 0, 1) +
    0.15 * cheapNow +
    0.15 * clamp((lead.hotel.rating - data.bar.rating) / (TOP_RATING - data.bar.rating), 0, 1) -
    (seen ? 0 : 0.1) - // a price someone can book beats one we worked out
    (tightVisa ? 0.5 : 0);
  const events = place.events
    .filter((e) => overlaps(e, date, month, trip.nights))
    .map((e) => e.name);
  return {
    place, month, total, lead, rooms: picks.map((i) => rooms[i]), hotels: rooms.length, within: totals.reduce((n, t) => n + Number(t <= trip.budget), 0),
    fits: left >= 0, left, score, weather, tightVisa, events, rough,
    below: level == null ? null : Math.round((1 - level) * 100),
  };
}

/** Prices the hotels of the month that was settled on. */
function writeOut(data: FinderData, { total: _, lead, rooms, ...plan }: MonthPlan, trip: Trip, over: Overrides, months: PlacePlan["months"]): PlacePlan {
  const options = rooms.map((r) => priceTrip(data, plan.place, r.hotel, trip, plan.month, r.price, over)!);
  return { ...plan, months, options, option: options[rooms.indexOf(lead)] };
}

const TOP_RATING = 4.9; // about as good as well-reviewed hotels get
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
  const months = plans.map((p) => ({ month: p.month, total: p.total }));
  const held = trip.month === "any" ? plans.find((p) => p.month === pick.month) : undefined;
  const asked = () => plans.find((p) => p.month === trip.month) ?? planMonth(data, place, trip, trip.month, over, today, pick.hotel, true);
  const choice = held ? held : trip.month === "any" ? plans.sort((a, b) => Number(b.fits) - Number(a.fits) || b.score - a.score)[0] : asked();
  return choice ? writeOut(data, choice, trip, over, months) : null;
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
export function cheapestTotals(data: FinderData, trip: Trip, over: Overrides, picks: Record<string, Choice> = {}): number[] {
  const covered = monthsCovered(data);
  const any = trip.month === "any";
  return data.places.flatMap((place) => {
    const pick = picks[place.id] ?? {};
    let least = Infinity;
    for (const month of any ? covered : [trip.month]) {
      const { rooms, rough } = shelfOf(data, place, month, trip.nights);
      const costs = tripCosts(data, place, trip, month, over);
      if (!costs || !rooms.length || (rough && any)) continue;
      const wanted = pick.hotel && rooms.find((r) => r.hotel.key === pick.hotel);
      const total = wanted ? costs.total(wanted.total, wanted.day) : rooms.reduce((low, r) => Math.min(low, costs.total(r.total, r.day)), Infinity);
      if (any && month === pick.month) return [total];
      least = Math.min(least, total);
    }
    return least < Infinity ? [least] : [];
  });
}

// ---- hotels someone chose, in the address ----

/** "g297604-d12288904.2027-02": a chosen hotel and the month it was chosen for. */
export const writePicks = (picks: Record<string, Choice>): string[] => Object.values(picks).flatMap(({ hotel, month }) => (hotel ? [month ? `${hotel}.${month}` : hotel] : []));

export function readPicks(data: FinderData, asked: string[]): Record<string, Choice> {
  const months = monthsAhead(data);
  const picks: Record<string, Choice> = {};
  for (const one of asked) {
    const [key, month] = one.split(".");
    const hotel = data.hotels.find((h) => h.key === key);
    if (hotel) picks[hotel.loc] = { hotel: key, ...(months.includes(month) && { month }) };
  }
  return picks;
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
