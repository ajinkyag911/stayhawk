import { describe, expect, it } from "vitest";
import { costs, hotel, make, place } from "./fixtures";
import type { FinderHotel } from "../src/lib/types";
import { monthsAhead, monthsCovered } from "../src/lib/months";
import { DEFAULT_TRIP, NO_OVERRIDES, cheapestTotals, fareEstimate, holdOrder, kilometres, lengthFactor, levelOn, planPlace, priceOption, rankPlaces, readTrip, roomsFor, usualRange, visaFor, weatherIn, type Choice, type Trip } from "../src/lib/plan";

const TODAY = "2026-12-29";
const trip: Trip = { from: "DEL", people: 2, nights: 4, month: "any", budget: 200000, style: "careful" };

describe("fares", () => {
  it("measures the distance between two airports", () => {
    expect(kilometres(costs.origins[0], costs.places.london.airport)).toBeGreaterThan(6600);
    expect(kilometres(costs.origins[0], costs.places.london.airport)).toBeLessThan(6800);
  });
  it("grows with distance and follows the season", () => {
    const phuket = place("phuket", "TH", { "2027-02": 1 });
    const usual = fareEstimate(costs, "DEL", phuket, "2027-05")!;
    expect(usual % 500).toBe(0);
    expect(fareEstimate(costs, "DEL", phuket, "2027-12")!).toBeGreaterThan(usual);
    expect(fareEstimate(costs, "DEL", phuket, "2027-02")!).toBeLessThan(usual);
    expect(fareEstimate(costs, "DEL", place("london", "GB"), "2027-07")!).toBeGreaterThan(fareEstimate(costs, "DEL", place("london", "GB"), "2027-05")!);
    expect(fareEstimate(costs, "DEL", phuket, "2027-07")).toBe(usual); // the summer peak is Europe's only
    expect(fareEstimate(costs, "XXX", phuket, "2027-05")).toBeNull();
    const cheaper = { ...costs, places: { ...costs.places, phuket: { ...costs.places.phuket, fare_factor: 0.5 } } };
    expect(Math.abs(fareEstimate(cheaper, "DEL", phuket, "2027-05")! - usual / 2)).toBeLessThanOrEqual(500);
  });
});

describe("trip cost", () => {
  const phuket = place("phuket", "TH", { "2027-02": 1 });
  const data = make([phuket], [hotel("phuket", 5000)]);
  it("adds up its own lines", () => {
    const o = priceOption(data, phuket, data.hotels[0], trip, "2027-02", NO_OVERRIDES)!;
    expect(o.lines.reduce((s, l) => s + l.total, 0)).toBe(o.total);
    expect(o.room).toBe(20000);
    expect(o.lines.find((l) => l.id === "stay")!.total).toBe(22000); // 10% tax
    expect(o.lines.find((l) => l.id === "spending")!.total).toBe(1000 * 2 * 4);
    expect(o.lines.find((l) => l.id === "entry")!.total).toBe(0);
  });
  it("needs a second room from the third person on", () => {
    expect([1, 2, 3, 4, 5].map(roomsFor)).toEqual([1, 1, 2, 2, 3]);
    const o = priceOption(data, phuket, data.hotels[0], { ...trip, people: 3 }, "2027-02", NO_OVERRIDES)!;
    expect(o.lines.find((l) => l.id === "stay")!.total).toBe(44000);
  });
  it("uses the person's own figures over ours", () => {
    const o = priceOption(data, phuket, data.hotels[0], trip, "2027-02", { fare: { "DEL-phuket-2027-02": 12345, "DEL-phuket-2027-03": 1 }, daily: { phuket: 100 } })!;
    expect(o.lines.find((l) => l.id === "flights")!.total).toBe(24700);
    expect(o.lines.find((l) => l.id === "spending")!.total).toBe(800);
  });
  it("charges the visa and the airport transfer per person", () => {
    const langkawi = place("langkawi", "MY");
    const d = make([langkawi], [hotel("langkawi", 5000)]);
    const o = priceOption(d, langkawi, d.hotels[0], trip, "2027-02", NO_OVERRIDES)!;
    expect(o.lines.find((l) => l.id === "entry")!.total).toBe((3500 + 500) * 2);
    expect(o.lines.find((l) => l.id === "entry")!.label).toBe("Visa and airport transfer");
    const free = priceOption(d, { ...langkawi, code: "TH" }, d.hotels[0], trip, "2027-02", NO_OVERRIDES)!;
    expect(free.lines.find((l) => l.id === "entry")).toMatchObject({ label: "Airport transfer", total: 500 * 2 });
  });
  it("warns when only a few sites have the hotel's price", () => {
    const few = hotel("phuket", 5000, { months: { "2027-02": { d: "2027-02-10", p: 20000, few: [3, 9] } } });
    const d = make([phuket], [few]);
    const o = priceOption(d, phuket, few, trip, "2027-02", NO_OVERRIDES)!;
    expect(o.lines.find((l) => l.id === "stay")!.detail).toContain("Only 3 of 9 sites have this price.");
    // Between two equal hotels, the one more sites agree on is suggested first.
    const sure = hotel("phuket", 5000);
    expect(planPlace(make([phuket], [few, sure]), phuket, trip, NO_OVERRIDES, TODAY)!.option.hotel).toBe(sure);
  });
  it("applies a visa rule only from the day it starts", () => {
    const langkawi = place("langkawi", "MY");
    expect(visaFor(costs, langkawi, "2026-12-31")).toMatchObject({ need: "none", fee: 0 });
    expect(visaFor(costs, langkawi, "2027-01-01")).toMatchObject({ need: "visa", fee: 3500 });
  });
  it("prices longer stays with the measured discount, between and beyond the lengths we know", () => {
    const p = { ...phuket, lengths: { "2": 1.1, "7": 0.88 } };
    expect(lengthFactor(p, 4, 4)).toBe(1);
    expect(lengthFactor(p, 7, 4)).toBeCloseTo(0.88);
    expect(lengthFactor(p, 3, 4)).toBeCloseTo(1.05);
    expect(lengthFactor(p, 14, 4)).toBeCloseTo(0.88);
    expect(lengthFactor(phuket, 9, 4)).toBe(1);
  });
});

describe("stays longer or shorter than the ones we check", () => {
  // Dear from 14 February on: typical until then, twice that afterwards.
  const v = Array.from({ length: 28 }, (_, i) => (i < 13 ? 1 : 2));
  const phuket = { ...place("phuket", "TH"), levels: { from: "2027-02-01", v } };
  const h = hotel("phuket", 5000, { months: { "2027-02": { d: "2027-02-10", p: 16000 } } }); // a 20% bargain
  const d = make([phuket], [h]);
  const plan = (nights: number) => priceOption(d, phuket, h, { ...trip, nights }, "2027-02", NO_OVERRIDES)!;
  it("counts extra nights at the usual price on their own dates", () => {
    expect(plan(4).room).toBe(16000);
    expect(plan(6).room).toBe(16000 + 2 * 10000);
  });
  it("adds up those nights day by day, over gaps and past the last day it knows", () => {
    const gaps = { ...phuket, months: { "2027-02": 1.25, "2027-03": 0.8 }, levels: { from: "2027-02-01", v: v.map((l, i) => (i % 5 === 3 ? null : l + i / 100)) } };
    const late = hotel("phuket", 5000, { months: { "2027-02": { d: "2027-02-20", p: 16000 } } });
    for (const nights of [5, 8, 12, 21]) {
      const extra = Array.from({ length: nights - 4 }, (_, i) => levelOn(gaps, `2027-02-${20 + 4 + i}`.replace(/02-(29|3\d|4\d)$/, (_, n) => `03-${String(n - 28).padStart(2, "0")}`)));
      const want = 16000 + 5000 * extra.reduce((x, l) => x + l, 0);
      expect(Math.abs(priceOption(make([gaps], [late]), gaps, late, { ...trip, nights }, "2027-02", NO_OVERRIDES)!.room - want)).toBeLessThanOrEqual(1);
    }
  });
  it("scales shorter stays down", () => expect(plan(2).room).toBe(8000));
  it("says which part is an estimate", () => {
    const note = (n: number) => plan(n).lines.find((l) => l.id === "stay")!.detail;
    expect(note(4)).toContain("4 nights, at a price we checked");
    expect(note(6)).toContain("4 at a price we checked and 2 at its usual price");
    expect(note(2)).toContain("estimated from a price for 4");
  });
  it("falls back to the month's level past the last day it knows", () => {
    expect(levelOn({ ...phuket, months: { "2027-03": 1.3 } }, "2027-03-04")).toBe(1.3);
    expect(levelOn(place("phuket", "TH"), "2027-03-04")).toBe(1);
  });
});

describe("suggestions", () => {
  const phuket = place("phuket", "TH", { "2027-02": 1 });
  const hotels = [3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 20000].map((v) => hotel("phuket", v));
  const data = make([phuket], hotels);
  const suggest = (t: Trip) => planPlace(data, phuket, t, NO_OVERRIDES, TODAY)!.options;
  it("shows careful travellers cheaper hotels than comfortable ones", () => {
    const careful = suggest(trip);
    const comfortable = suggest({ ...trip, style: "comfortable" });
    expect(careful).toHaveLength(3);
    expect(Math.max(...careful.map((o) => o.room))).toBeLessThanOrEqual(6000 * 4);
    expect(Math.min(...comfortable.map((o) => o.room))).toBeGreaterThanOrEqual(6000 * 4);
  });
  it("leads with a hotel that fits the budget when one does", () => {
    const cheapest = Math.min(...hotels.map((h) => priceOption(data, phuket, h, trip, "2027-02", NO_OVERRIDES)!.total));
    const tight = { ...trip, style: "comfortable" as const, budget: cheapest + 17000 };
    expect(suggest(tight)[0].total).toBeLessThanOrEqual(tight.budget);
  });
  const pick = (hs: FinderHotel[], t = trip) => planPlace(make([phuket], hs), phuket, t, NO_OVERRIDES, TODAY)!;
  const crowd = (more: FinderHotel[]) => [...Array.from({ length: 40 }, (_, i) => hotel("phuket", 3000 + i * 100, { rating: 4.4 })), ...more];
  it("is not led by an oddly cheap hotel when there are hundreds", () => {
    const odd = hotel("phuket", 500, { rating: 4.3 });
    expect(pick(crowd([odd])).option.hotel).not.toBe(odd);
    // It still decides what the place costs at the least, and leads when nothing else fits.
    const least = priceOption(data, phuket, odd, trip, "2027-02", NO_OVERRIDES)!.total;
    expect(cheapestTotals(make([phuket], crowd([odd])), trip, NO_OVERRIDES)).toEqual([least]);
    expect(pick(crowd([odd]), { ...trip, budget: least }).option.hotel).toBe(odd);
  });
  it("counts a price from a single site as seen, but trusts one that more sites have over it", () => {
    const lone = hotel("phuket", 4000, { months: { "2027-02": { d: "2027-02-10", p: 16000, few: [1, 1] } } });
    const backed = hotel("phuket", 4000);
    const plan = planPlace(make([phuket], [lone, backed]), phuket, trip, NO_OVERRIDES, TODAY)!;
    expect(plan.option.hotel).toBe(backed);
    const other = plan.options.find((o) => o.hotel === lone)!;
    expect([other.seen, other.date, other.few]).toEqual([true, "2027-02-10", [1, 1]]);
    expect(other.lines[1].detail).toContain("Only one site lists it");
  });
  it("prefers a price that was seen, and hotels with more dates behind them", () => {
    const priced = { ...phuket, months: { "2027-02": 1 } };
    const lead = (hs: FinderHotel[]) => planPlace(make([priced], hs), priced, trip, NO_OVERRIDES, TODAY)!.option.hotel;
    const seen = hotel("phuket", 4000, { rating: 4.5 });
    const guessed = hotel("phuket", 4000, { rating: 4.8, months: {} });
    expect(lead([guessed, seen])).toBe(seen);
    const [one, many] = [1, 12].map((dates) => hotel("phuket", 4000, { dates }));
    expect(lead([one, many])).toBe(many);
  });
  it("fills up with hotels that fit from outside the style's price band, then with the cheapest", () => {
    const comfy: Trip = { ...trip, style: "comfortable" };
    const at = (nightly: number) => priceOption(data, phuket, hotel("phuket", nightly), comfy, "2027-02", NO_OVERRIDES)!.total;
    const plan = planPlace(data, phuket, { ...comfy, budget: at(5000) }, NO_OVERRIDES, TODAY)!;
    expect(plan.options.map((o) => o.room / 4).sort((a, b) => a - b)).toEqual([3000, 4000, 5000]);
    expect(planPlace(data, phuket, { ...comfy, budget: at(3000) }, NO_OVERRIDES, TODAY)!.options.map((o) => o.room / 4)).toEqual([3000, 4000, 5000]);
  });
  it("copes with no hotels at all", () => expect(planPlace(make([phuket], []), phuket, trip, NO_OVERRIDES, TODAY)).toBeNull());
});

describe("ranking", () => {
  const phuket = place("phuket", "TH", { "2027-02": 0.8, "2027-03": 1 });
  const langkawi = place("langkawi", "MY", { "2027-02": 1 });
  const london = place("london", "GB", { "2027-02": 1 });
  const hotels = [hotel("phuket", 5000, { usual: 4500, months: { "2027-02": { d: "2027-02-10", p: 20000 } } }), hotel("langkawi", 5000), hotel("london", 15000)];
  const data = make([phuket, langkawi, london, place("rome", "IT")], hotels);
  const total = (id: string) => planPlace(data, data.places.find((p) => p.id === id)!, trip, NO_OVERRIDES, TODAY)!.option.total;

  it("sorts places into those that fit, those just over and the rest", () => {
    const budget = total("phuket") + 1;
    const r = rankPlaces(data, { ...trip, budget }, NO_OVERRIDES, TODAY);
    expect(r.fits.map((p) => p.place.id)).toEqual(["phuket"]);
    expect(r.close.map((p) => p.place.id)).toEqual(["langkawi"]);
    expect(r.over.map((p) => p.place.id)).toEqual(["london"]);
    expect(r.missing.map((p) => p.id)).toEqual(["rome"]);
    for (const p of r.fits) expect(p.left).toBeGreaterThanOrEqual(0);
  });
  it("puts dry and cheaper-than-usual places first", () => {
    const r = rankPlaces(data, { ...trip, budget: 1000000 }, NO_OVERRIDES, TODAY);
    expect(r.fits[0].place.id).toBe("phuket");
    expect(rankPlaces(data, { ...trip, budget: 1000000 }, NO_OVERRIDES, TODAY, "cost").fits.map((p) => p.option.total)).toEqual(
      [total("phuket"), total("langkawi"), total("london")].sort((a, b) => a - b),
    );
  });
  it("marks each place on the slider at the least budget that would include it", () => {
    // Several hotels a place, so the ones suggested change with the budget.
    const many = make(data.places, ["phuket", "langkawi", "london"].flatMap((loc, i) => [3000, 4000, 5000, 6500, 9000, 14000].map((p) => hotel(loc, p * (i + 1), i ? {} : { months: { "2027-02": { d: "2027-02-10", p: p * 4 }, "2027-03": { d: "2027-03-10", p: p * 3 } } }))));
    const dear = many.hotels.filter((h) => h.loc === "langkawi").pop()!.key;
    const choices: Record<string, Choice>[] = [{}, { langkawi: { hotel: dear } }, { phuket: { month: "2027-02" } }];
    for (const picks of choices) {
      for (const style of ["careful", "comfortable"] as const) {
        const t = { ...trip, style };
        const marks = cheapestTotals(many, t, NO_OVERRIDES, picks);
        expect(marks).toHaveLength(3);
        for (const budget of [...marks, ...marks.map((m) => m - 1), 40000, 90000, 150000, 400000]) {
          expect(rankPlaces(many, { ...t, budget }, NO_OVERRIDES, TODAY, "match", picks).fits).toHaveLength(marks.filter((m) => m <= budget).length);
        }
      }
    }
  });
  it("keeps to the month asked for", () => {
    expect(planPlace(data, phuket, { ...trip, month: "2027-03" }, NO_OVERRIDES, TODAY)).toMatchObject({ month: "2027-03", option: { date: null, seen: false } });
    // Langkawi has no March price: asked for by name it is a guess, and it is never picked for "any month".
    expect(planPlace(data, langkawi, { ...trip, month: "2027-03" }, NO_OVERRIDES, TODAY)).toMatchObject({ month: "2027-03", rough: true, option: { date: null, seen: false } });
    expect(planPlace(data, langkawi, trip, NO_OVERRIDES, TODAY)).toMatchObject({ month: "2027-02", rough: false });
    expect(monthsCovered(data)).toEqual(["2027-02", "2027-03"]);
  });
  it("holds a chosen hotel and its month", () => {
    const h = [hotel("phuket", 5000, { months: { "2027-02": { d: "2027-02-10", p: 20000 }, "2027-03": { d: "2027-03-03", p: 18000 } } }), hotel("phuket", 30000, { months: { "2027-02": { d: "2027-02-11", p: 120000 }, "2027-03": { d: "2027-03-11", p: 120000 } } })];
    const d = make([phuket], h);
    const best = planPlace(d, phuket, trip, NO_OVERRIDES, TODAY)!;
    const other = best.month === "2027-02" ? "2027-03" : "2027-02";
    expect(planPlace(d, phuket, trip, NO_OVERRIDES, TODAY, undefined, { month: other })!.month).toBe(other);
    const dear = planPlace(d, phuket, trip, NO_OVERRIDES, TODAY, undefined, { hotel: h[1].key, month: "2027-02" })!;
    expect(dear.option.hotel.key).toBe(h[1].key);
    expect(dear.options.map((o) => o.hotel.key)).toContain(h[1].key);
    expect(dear.months.find((m) => m.month === "2027-02")!.total).toBe(dear.option.total);
    expect(rankPlaces(d, { ...trip, budget: 100000 }, NO_OVERRIDES, TODAY, "match", { phuket: { hotel: h[1].key, month: "2027-02" } }).fits).toHaveLength(0);
  });
  it("keeps the row of a place someone changed, however far over it is", () => {
    const t = { ...trip, budget: total("phuket") - 1 };
    const groups = (over = NO_OVERRIDES, picks = {}) => {
      const r = rankPlaces(data, { ...t, budget: 20000 }, over, TODAY, "match", picks);
      return [r.fits, r.close, r.over].map((g) => g.map((p) => p.place.id));
    };
    expect(groups()[2]).toContain("phuket");
    expect(groups(NO_OVERRIDES, { phuket: { hotel: hotels[0].key } })[1]).toEqual(["phuket"]);
    expect(groups({ fare: {}, daily: { phuket: 9000 } })[1]).toEqual(["phuket"]);
    const month = planPlace(data, phuket, { ...t, budget: 20000 }, NO_OVERRIDES, TODAY)!.month;
    expect(groups({ fare: { [`DEL-phuket-${month}`]: 90000 }, daily: {} })[1]).toEqual(["phuket"]);
  });
  it("can hold its order while a figure is typed", () => {
    const before = rankPlaces(data, { ...trip, budget: 1000000 }, NO_OVERRIDES, TODAY);
    const now = rankPlaces(data, { ...trip, budget: 1000000 }, { fare: {}, daily: { phuket: 900000 } }, TODAY);
    const held = holdOrder(now, before);
    expect(now.close.map((p) => p.place.id)).toEqual(["phuket"]);
    expect(held.fits.map((p) => p.place.id)).toEqual(before.fits.map((p) => p.place.id));
    expect(held.fits.find((p) => p.place.id === "phuket")!.option.total).toBe(now.close[0].option.total);
    expect(held.close).toEqual([]);
  });
  it("counts the same places on the slider as in the list for a month it has to guess", () => {
    const t = { ...trip, month: "2027-09" };
    const marks = cheapestTotals(data, t, NO_OVERRIDES);
    expect(marks).toHaveLength(3);
    for (const budget of [...marks, ...marks.map((m) => m - 1)]) {
      expect(rankPlaces(data, { ...t, budget }, NO_OVERRIDES, TODAY).fits).toHaveLength(marks.filter((m) => m <= budget).length);
    }
  });
  it("guesses at the month's level where it is known, and not at all without a usual price", () => {
    const guess = (months: Record<string, number>, usual: number | null) => {
      const p = place("phuket", "TH", months);
      const d = make([p], [hotel("phuket", 5000, { usual, months: {} })]);
      return planPlace(d, p, { ...trip, month: "2027-09" }, NO_OVERRIDES, TODAY);
    };
    expect(guess({}, 5000)!.option.room).toBe(20000);
    expect(guess({ "2027-09": 0.5 }, 5000)!.option.room).toBe(10000);
    expect(guess({}, null)).toBeNull();
  });
  it("offers twelve months, starting with the next one that isn't all but over", () => {
    const months = monthsAhead(data);
    expect(months).toHaveLength(12);
    expect([months[0], months[11]]).toEqual(["2027-01", "2027-12"]);
  });
  const plain = place("phuket", "TH", { "2027-02": 1 });
  it("takes a month for a guess while the place has no price level for it, however many hotels have a price", () => {
    const many = Array.from({ length: 30 }, (_, i) => hotel("phuket", 4000 + i * 100, { months: i < 6 ? { "2027-12": { d: "2027-12-04", p: 12000 } } : {} }));
    const d = make([plain], many);
    expect(monthsCovered(d)).toEqual(["2027-02"]);
    const december = planPlace(d, plain, { ...trip, month: "2027-12" }, NO_OVERRIDES, TODAY)!;
    expect([december.rough, december.hotels]).toEqual([true, 30]); // all of them, not just the six
  });
  it("leaves out a month that is all but over", () => {
    const d = make([plain], [hotel("phuket", 5000, { months: { "2026-12": { d: "2026-12-30", p: 20000 }, "2027-02": { d: "2027-02-10", p: 20000 } } })]);
    expect(monthsCovered(d)).toEqual(["2027-02"]);
  });
  it("says nothing about a month until enough hotels are priced in it", () => {
    const many = Array.from({ length: 8 }, (_, i) => hotel("phuket", 4000 + i, { months: { "2027-02": { d: "2027-02-10", p: 16000 }, ...(i < 4 && { "2027-08": { d: "2027-08-03", p: 9000 } }) } }));
    const d = make([plain], many);
    expect(monthsCovered(d)).toEqual(["2027-02"]);
    expect(planPlace(d, plain, trip, NO_OVERRIDES, TODAY)!.months.map((m) => m.month)).toEqual(["2027-02"]);
  });
  it("warns when there is no time left for the visa", () => {
    const plan = (today: string) => planPlace(data, london, { ...trip, budget: 1000000 }, NO_OVERRIDES, today)!;
    expect(plan("2027-01-20").tightVisa).toBe(true);
    expect(plan(TODAY).tightVisa).toBe(false);
    expect(planPlace(data, phuket, trip, NO_OVERRIDES, "2027-02-09")!.tightVisa).toBe(false);
  });
  it("names the festivals a stay runs into", () => {
    const busy = { ...phuket, events: [{ name: "Lunar New Year", start: "2027-02-13", end: "2027-02-16", level: null }, { name: "Later", start: "2027-02-20", end: "2027-02-21", level: null }] };
    expect(planPlace({ ...data, places: [busy] }, busy, { ...trip, month: "2027-02" }, NO_OVERRIDES, TODAY)!.events).toEqual(["Lunar New Year"]);
  });
});

describe("trip settings from a link", () => {
  const data = make([place("phuket", "TH")], [hotel("phuket", 5000)]);
  it("keeps what is valid and replaces what is not", () => {
    expect(readTrip({ from: "DEL", people: "3", nights: "6", month: "2027-02", budget: "90000", style: "comfortable" }, data)).toEqual({
      from: "DEL", people: 3, nights: 6, month: "2027-02", budget: 90000, style: "comfortable",
    });
    expect(readTrip({ from: "ZZZ", people: "-4", nights: "900", month: "2031-01", budget: "abc", style: "lavish" }, data)).toEqual({
      ...DEFAULT_TRIP, people: 1, nights: 21,
    });
    expect(readTrip({}, data)).toEqual(DEFAULT_TRIP);
    expect(readTrip({ month: "2027-12" }, data).month).toBe("2027-12"); // no prices yet, but it can be asked for
    expect(readTrip({ month: "2026-12" }, data).month).toBe("any");
  });
});

describe("weather and usual range", () => {
  it("describes a month in words", () => {
    expect(weatherIn(costs.places.phuket, "2027-02").text).toBe("Hot, dry");
    expect(weatherIn(costs.places.langkawi, "2027-02").text).toBe("Hot, very wet");
    expect(weatherIn(costs.places.phuket, "2027-02").score).toBeGreaterThan(weatherIn(costs.places.langkawi, "2027-02").score);
  });
  it("matches the Python side's range", () => {
    const r = usualRange(10000, 0.1, 1.2, [-1, 2])!;
    expect(r.mid).toBeCloseTo(12000);
    expect(r.lo).toBeCloseTo(12000 * Math.exp(-0.1));
    expect(r.hi).toBeCloseTo(12000 * Math.exp(0.2));
    expect(usualRange(null, 0.1, 1, [-1, 1])).toBeNull();
    expect(usualRange(1, 0.1, undefined, [-1, 1])).toBeNull();
  });
});
