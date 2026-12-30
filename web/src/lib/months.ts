// Which months can be planned for, and what a hotel charges in one. The planner, the list of hotels
// and the pages of places all ask here, so they offer the same hotels at the same prices.

import type { FewSites, FinderData, FinderHotel, Place } from "./types";
import { addDays } from "./format";

const byPlace = new WeakMap<FinderData, Map<string, FinderHotel[]>>();

/** The hotels in one place, best score first. */
export function hotelsIn(data: FinderData, id: string): FinderHotel[] {
  if (!byPlace.has(data)) {
    const all = new Map<string, FinderHotel[]>();
    for (const h of data.hotels) all.get(h.loc)?.push(h) ?? all.set(h.loc, [h]);
    byPlace.set(data, all);
  }
  return byPlace.get(data)!.get(id) ?? [];
}

/** The next twelve months, the only ones ever offered: shown without a year, one further off would
 *  pass for this year's. The first is left out when it is all but over. */
export function monthsAhead(data: Pick<FinderData, "from">): string[] {
  const [y, m] = addDays(data.from, 7).slice(0, 7).split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}

const MIN_HOTELS = 5;

/** Whether we don't know how dear a month is in a place. Then only the few hotels with a price for it
 *  have one we can stand behind, and those of all the others are guesses. A level that rests on one or
 *  two hotels says nothing either, so it takes five (or all of them, where we follow fewer). */
export function isRough(data: FinderData, place: Place, month: string): boolean {
  if (place.months[month] == null) return true;
  const hotels = hotelsIn(data, place.id);
  const need = Math.max(1, Math.min(MIN_HOTELS, hotels.length));
  let priced = 0;
  for (const h of hotels) if ((h.usual || h.months[month]) && ++priced >= need) return false;
  return true;
}

const covered = new WeakMap<FinderData, string[]>(); // asked for on every change, and the same each time

/** Months in which we know our way in at least one place, soonest first. */
export function monthsCovered(data: FinderData): string[] {
  if (!covered.has(data)) covered.set(data, monthsAhead(data).filter((m) => data.places.some((p) => !isRough(data, p, m))));
  return covered.get(data)!;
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

/** What the standard stay costs in a month: the cheapest price seen, or else what the hotel usually
 *  charges at that month's level. Where the level is not known either, `guess` takes the month for a
 *  typical one. Holidays can cost far more, so whatever shows such a price says it is a guess. */
export function monthPrice(data: FinderData, place: Place, hotel: FinderHotel, month: string, guess: boolean): StayPrice | null {
  const seen = hotel.months[month];
  if (seen) return { standard: seen.p, date: seen.d, seen: true, few: seen.few };
  const level = place.months[month] ?? (guess ? 1 : null);
  return hotel.usual && level ? { standard: hotel.usual * data.nights * level, date: null, seen: false } : null;
}
