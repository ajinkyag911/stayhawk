// The planner takes short cuts to stay quick with thousands of hotels. Here it is held against a
// plain version that prices every hotel in full, on made-up data.

import { describe, expect, it } from "vitest";
import { monthsAhead, monthsCovered } from "../src/lib/months";
import { DEFAULT_TRIP, cheapestTotals, fareKey, listHotels, planPlace, priceOption, rankPlaces, readPicks, writePicks, type Choice, type Option, type Overrides, type Trip } from "../src/lib/plan";
import { NO_FILTER, filterStays } from "../src/lib/stays";
import type { FinderData, FinderHotel, Place } from "../src/lib/types";
import { hotel, make, place } from "./fixtures";

const TODAY = "2026-12-29";

/** The same numbers on every run. */
function dice(seed: number) {
  const next = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const whole = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  return { chance: (p: number) => next() < p, whole, pick: <T,>(xs: T[]) => xs[whole(0, xs.length - 1)] };
}

const CODES: [string, string][] = [["phuket", "TH"], ["langkawi", "MY"], ["london", "GB"]];
const day = (month: string, d: number) => `${month}-${String(d).padStart(2, "0")}`;

function world(seed: number, most: number): FinderData {
  const { chance, whole, pick } = dice(seed);
  const months = [...monthsAhead(make([], [])), "2028-01"]; // the data runs on a little past the year we offer
  const places: Place[] = CODES.map(([id, code]) => ({
    ...place(id, code, Object.fromEntries(months.filter(() => chance(0.7)).map((m) => [m, whole(600, 1900) / 1000]))),
    levels: chance(0.8) ? { from: "2026-12-31", v: Array.from({ length: whole(20, 300) }, () => (chance(0.05) ? null : whole(50, 200) / 100)) } : null,
    lengths: chance(0.5) ? { "7": 0.93 } : ({} as Record<string, number>),
  }));
  const hotels = places.flatMap((p) =>
    Array.from({ length: whole(0, most) }, (_, i): FinderHotel => {
      const usual = chance(0.97) ? whole(7, 200) * 100 : null;
      const seen = months.filter(() => chance(0.3)).map((m) => [m, { d: day(m, whole(1, 28)), p: whole(20, 900) * 100, ...(chance(0.1) && { few: [2, 9] as [number, number] }) }]);
      return hotel(p.id, 0, { key: `${p.id}${i}`, name: `${p.id} ${i}`, usual, rating: whole(40, 50) / 10, dates: pick([null, 1, 3, 9, 30]), months: Object.fromEntries(seen) });
    }),
  );
  const data = make(places, hotels);
  // A visa fee that starts in the middle of a month, so a dearer room can make the cheaper trip.
  const visas = { ...data.costs.visas, MY: { ...data.costs.visas.MY, from: "2027-03-12" } };
  return { ...data, bar: { rating: pick([4, 4.3]), reviews: 200 }, costs: { ...data.costs, visas } };
}

function journey(seed: number, data: FinderData) {
  const { chance, whole, pick } = dice(seed);
  const month = pick(["any", "any", ...monthsAhead(data)]);
  const trip: Trip = { ...DEFAULT_TRIP, people: whole(1, 5), nights: whole(2, 21), month, style: pick(["careful", "comfortable"]), budget: whole(2, 60) * 10000 };
  const picks: Record<string, Choice> = {};
  for (const p of data.places) if (chance(0.3)) picks[p.id] = { hotel: chance(0.7) ? pick(data.hotels)?.key : undefined, month: chance(0.5) ? pick(monthsAhead(data)) : undefined };
  const over: Overrides = { fare: {}, daily: chance(0.3) ? { phuket: whole(0, 9000) } : {} };
  if (chance(0.3)) over.fare[fareKey(trip.from, data.places[0], pick(monthsAhead(data)))] = whole(0, 90000);
  return { trip, picks, over };
}

// ---- the plain version ----

/** Every hotel in full for a month, from the cheapest room up, and whether they are mostly guesses. */
function priced(data: FinderData, p: Place, trip: Trip, month: string, over: Overrides) {
  const here = data.hotels.filter((h) => h.loc === p.id);
  const known = here.map((h) => priceOption(data, p, h, trip, month, over)).filter((o) => o != null);
  const rough = p.months[month] == null || known.length < Math.max(1, Math.min(5, here.length));
  const all = rough ? here.map((h) => priceOption(data, p, h, trip, month, over, true)).filter((o) => o != null) : known;
  return { rough, all: all.sort((a, b) => a.room - b.room || (a.hotel.name < b.hotel.name ? -1 : 1)) };
}

const cheapFirst = (a: Option, b: Option) => a.total - b.total || a.room - b.room || (a.hotel.name < b.hotel.name ? -1 : 1);

/** All of them in the order they should be offered. */
function ordered(all: Option[], trip: Trip, bar: number): Option[] {
  const [lo, hi] = trip.style === "careful" ? [0, 0.45] : [0.35, 0.8];
  const start = Math.floor(all.length * lo);
  const band = all.slice(start, Math.max(start + 3, Math.ceil(all.length * hi)));
  const middle = band[(band.length - 1) >> 1]?.room;
  const worth = (o: Option) =>
    (o.hotel.rating - bar) / 0.7 - 0.6 * Math.max(o.room / middle, 0.6) + (o.seen && !o.few ? 0.6 : 0) + (0.15 * Math.min(o.hotel.dates ?? 8, 8)) / 8;
  const fits = (o: Option) => o.total <= trip.budget;
  const ranked = (os: Option[]) => os.filter(fits).sort((a, b) => worth(b) - worth(a) || all.indexOf(a) - all.indexOf(b));
  const lead = ranked(band).length >= 3 ? ranked(band).slice(0, 3) : [];
  return [...lead, ...ranked(all).filter((o) => !lead.includes(o)), ...all.filter((o) => !fits(o)).sort(cheapFirst)];
}

describe("the quick planner against a plain one", () => {
  const cases = Array.from({ length: 400 }, (_, i) => {
    const data = world(i + 1, i % 4 ? 12 : 80);
    return { data, ...journey(i + 7000, data) };
  });

  it("offers the same hotels in the same order, with the same totals and counts", () => {
    let compared = 0;
    for (const { data, trip, over, picks } of cases) {
      for (const p of data.places) {
        const plan = planPlace(data, p, trip, over, TODAY, monthsCovered(data), picks[p.id]);
        const any = trip.month === "any";
        const months = monthsCovered(data).filter((m) => !priced(data, p, trip, m, over).rough);
        expect(plan?.months.map((m) => m.month) ?? months).toEqual(months);
        if (!plan) {
          for (const m of any ? months : [trip.month]) expect(priced(data, p, trip, m, over).all).toEqual([]);
          continue;
        }
        expect(monthsAhead(data)).toContain(plan.month);
        const { all, rough } = priced(data, p, trip, plan.month, over);
        const order = ordered(all, trip, data.bar.rating);
        const wanted = all.find((o) => o.hotel.key === picks[p.id]?.hotel);
        const three = order.slice(0, 3);
        const options = wanted && !three.includes(wanted) ? [wanted, ...three.slice(0, 2)] : three;
        expect(plan.options).toEqual(options);
        expect(plan.option).toEqual(wanted ?? order[0]);
        expect([plan.hotels, plan.within, plan.rough]).toEqual([all.length, all.filter((o) => o.total <= trip.budget).length, rough]);
        expect(plan.fits).toBe(plan.option.total <= trip.budget);
        const list = listHotels(data, plan, trip, over);
        expect([list.count, list.within]).toEqual([plan.hotels, plan.within]);
        expect(list.first(1000)).toEqual(order);
        if (wanted) expect(listHotels(data, plan, trip, over, wanted.hotel.key).first(1000)).toEqual([wanted, ...order.filter((o) => o !== wanted)]);
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(500);
  });

  it("marks each place at exactly the budget from which the list says it fits", () => {
    for (const { data, trip, over, picks } of cases) {
      const marks = cheapestTotals(data, trip, over, picks);
      for (const budget of [trip.budget, ...marks, ...marks.map((m) => m - 1)]) {
        const { fits, close, over: dear } = rankPlaces(data, { ...trip, budget }, over, TODAY, "match", picks);
        expect(fits).toHaveLength(marks.filter((m) => m <= budget).length);
        expect(fits.length + close.length + dear.length).toBe(marks.length);
      }
      // A place that doesn't fit is shown at the least it could cost, unless its hotel was chosen.
      if (!Object.keys(picks).length && trip.month !== "any") {
        const poor = rankPlaces(data, { ...trip, budget: 1 }, over, TODAY);
        expect([...poor.close, ...poor.over].map((p) => p.option.total).sort((a, b) => a - b)).toEqual([...marks].sort((a, b) => a - b));
      }
    }
  });

  it("is right again after the number of nights has gone back and forth", () => {
    const { data, trip, over } = cases[0];
    const at = (nights: number) => rankPlaces(data, { ...trip, nights }, over, TODAY);
    const before = at(3);
    for (const n of [4, 9, 14, 21, 2]) at(n);
    expect(at(3)).toEqual(before);
  });
});

describe("the planner and the list of hotels", () => {
  it("offer the same hotels for a month, at the same price, and guess in the same places", () => {
    let rough = 0;
    for (let i = 0; i < 60; i++) {
      const data = world(i + 1, 40);
      const trip: Trip = { ...DEFAULT_TRIP, nights: data.nights };
      for (const month of monthsAhead(data)) {
        for (const p of data.places) {
          const rows = filterStays(data, null, { ...NO_FILTER, place: p.id, month });
          const plan = planPlace(data, p, { ...trip, month }, { fare: {}, daily: {} }, TODAY);
          expect(plan?.hotels ?? 0).toBe(rows.length);
          if (!plan) continue;
          const listed = listHotels(data, plan, { ...trip, month }, { fare: {}, daily: {} }).first(1000);
          const sorted = (xs: (string | number | boolean)[][]) => xs.map((x) => x.join()).sort();
          expect(sorted(listed.map((o) => [o.hotel.key, o.room, o.seen]))).toEqual(sorted(rows.map((r) => [r.hotel.key, r.total, r.seen])));
          if (p.months[month] == null) {
            rough++;
            expect(plan.rough).toBe(true);
            expect(rows.every((r) => r.level == null)).toBe(true);
          }
        }
      }
    }
    expect(rough).toBeGreaterThan(100);
  });
});

describe("speed", () => {
  it("ranks 29 places with 5,400 hotels well within a frame or two", () => {
    const { chance, whole } = dice(5);
    const months = monthsAhead(make([], []));
    const base = make([], []);
    const ids = Array.from({ length: 29 }, (_, i) => `p${i}`);
    const places = ids.map((id) => ({ ...place(id, "TH", Object.fromEntries(months.map((m) => [m, whole(700, 1500) / 1000]))), levels: { from: "2026-12-31", v: Array.from({ length: 365 }, () => whole(60, 170) / 100) } }));
    const hotels = places.flatMap((p) => Array.from({ length: 186 }, () => hotel(p.id, whole(10, 200) * 100, { rating: whole(40, 50) / 10, dates: whole(1, 30), months: Object.fromEntries(months.filter(() => chance(0.4)).map((m) => [m, { d: day(m, whole(1, 28)), p: whole(40, 900) * 100 }])) })));
    const data = { ...make(places, hotels), costs: { ...base.costs, places: Object.fromEntries(ids.map((id) => [id, base.costs.places.phuket])) } };
    const trip: Trip = { ...DEFAULT_TRIP, nights: 7 };
    const time = (run: () => unknown) => {
      const t = performance.now();
      run();
      return performance.now() - t;
    };
    const first = time(() => rankPlaces(data, trip, { fare: {}, daily: {} }, TODAY));
    const later = Array.from({ length: 30 }, (_, i) => time(() => rankPlaces(data, { ...trip, budget: 60000 + i * 7000 }, { fare: {}, daily: {} }, TODAY))).sort((a, b) => a - b);
    const marks = time(() => cheapestTotals(data, trip, { fare: {}, daily: {} }));
    console.log(`${hotels.length} hotels: first ranking ${first.toFixed(0)} ms, later ones ${later[15].toFixed(1)} ms (slowest ${later[29].toFixed(1)}), marks ${marks.toFixed(1)} ms`);
    expect(later[15]).toBeLessThan(30);
  });
});

describe("chosen hotels in the address", () => {
  const data = make([place("phuket", "TH"), place("langkawi", "MY")], [hotel("phuket", 5000, { key: "g1-d1" }), hotel("langkawi", 5000, { key: "g2-d2" })]);
  it("survive a round trip", () => {
    const picks = { phuket: { hotel: "g1-d1", month: "2027-02" }, langkawi: { hotel: "g2-d2" } };
    expect(writePicks(picks)).toEqual(["g1-d1.2027-02", "g2-d2"]);
    expect(readPicks(data, writePicks(picks))).toEqual(picks);
    expect(writePicks({ phuket: { month: "2027-02" } })).toEqual([]);
  });
  it("never lead to a month past the coming year", () => {
    const next = { d: "2028-01-05", p: 4000 };
    const d = make([place("phuket", "TH", { "2027-02": 1, "2028-01": 0.5 })], [hotel("phuket", 5000, { key: "g1-d1", months: { "2027-02": { d: "2027-02-10", p: 20000 }, "2028-01": next } })]);
    expect(monthsAhead(d).slice(-1)).toEqual(["2027-12"]);
    expect(monthsCovered(d)).toEqual(["2027-02"]);
    expect(planPlace(d, d.places[0], DEFAULT_TRIP, { fare: {}, daily: {} }, TODAY)!.months.map((m) => m.month)).toEqual(["2027-02"]);
    expect(readPicks(d, ["g1-d1.2028-01"])).toEqual({ phuket: { hotel: "g1-d1" } });
  });
  it("ignore hotels and months we don't have", () => {
    expect(readPicks(data, ["nope.2027-02", "", "g1-d1.2031-01"])).toEqual({ phuket: { hotel: "g1-d1" } });
  });
});
