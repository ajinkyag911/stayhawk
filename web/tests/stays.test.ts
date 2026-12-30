import { describe, expect, it } from "vitest";
import { cheapTiers } from "../src/components/Charts";
import { NO_FILTER, filterHash, filterStays, isDeal, isLow, isNew, moveText, noReliablePrice, readFilter, siteNotes, verdict } from "../src/lib/stays";
import { parseRoute } from "../src/lib/hooks";
import type { BestStay, FinderHotel, Stay } from "../src/lib/types";

const best = (o: Partial<BestStay> = {}): BestStay => ({
  d: "2027-02-10", p: 16000, site: "Agoda", seen: new Date().toISOString(), usual: 20000, lo: 17000, hi: 24000,
  under: 20, fall: null, label: "good", trust: "medium", ...o,
});
const hotel = (key: string, o: Partial<FinderHotel> = {}) =>
  ({ key, loc: "goa", name: key, rating: 4.5, reviews: 500, score: 50, best: best(), months: { "2027-02": [16000, "2027-02-10", 1] }, ...o }) as FinderHotel;
const keys = (hs: FinderHotel[], f = {}) => filterStays(hs, { ...NO_FILTER, ...f }, 4).map((r) => r.hotel.key);

describe("hotel list", () => {
  const cheap = hotel("cheap", { score: 10, rating: 4.3, best: best({ p: 8000, usual: 8200, lo: 7000, label: "typical", under: 2 }), months: { "2027-03": [8000, null, 0] } });
  const deal = hotel("deal", { score: 90 });
  const phuket = hotel("phuket", { loc: "phuket", score: 70, rating: 4.9 });
  const unpriced = hotel("unpriced", { best: null, months: {} });
  const all = [cheap, deal, phuket, unpriced];
  it("leaves out hotels with no price and orders by deal", () => expect(keys(all)).toEqual(["deal", "phuket", "cheap"]));
  it("orders by price and rating", () => {
    expect(keys(all, { sort: "price" })[0]).toBe("cheap");
    expect(keys(all, { sort: "rating" })[0]).toBe("phuket");
  });
  it("applies place, price a night, rating and savings", () => {
    expect(keys(all, { place: "phuket" })).toEqual(["phuket"]);
    expect(keys(all, { max: 2000 })).toEqual(["cheap"]);
    expect(keys(all, { rating: 4.5 })).toEqual(["deal", "phuket"]);
    expect(keys(all, { belowUsual: true })).toEqual(["deal", "phuket"]);
  });
  it("uses the month's own price and says when it is an estimate", () => {
    const rows = filterStays(all, { ...NO_FILTER, month: "2027-03" }, 4);
    expect(rows.map((r) => [r.hotel.key, r.total, r.seen, r.isBest])).toEqual([["cheap", 8000, false, false]]);
  });
});

describe("dates few hotels were checked on", () => {
  const thin = best({ thin: 1, label: null });
  it("are never a deal, however low the price looks", () => {
    expect(isDeal(best())).toBe(true);
    expect(isDeal(thin)).toBe(false);
    expect(keys([hotel("thin", { best: thin }), hotel("deal")], { belowUsual: true })).toEqual(["deal"]);
  });
  it("say why", () => expect(verdict(thin)).toEqual({ text: "Too few hotels checked around these dates to say what’s usual", save: false }));
});

describe("filters in the address", () => {
  const months = ["2027-02", "2027-03"];
  const read = (hash: string) => {
    const route = parseRoute(hash);
    return route.page === "stays" ? readFilter(route.query, route.place, months) : null;
  };
  it("survive a round trip", () => {
    const f = { place: "goa", month: "2027-03", max: 5000, rating: 4.5, belowUsual: true, sort: "price" as const };
    expect(read(filterHash(f))).toEqual(f);
    expect(filterHash(NO_FILTER)).toBe("#/stays");
    expect(read("#/stays/kyoto")).toEqual({ ...NO_FILTER, place: "kyoto" });
  });
  it("ignore nonsense", () => expect(read("#/stays?month=2031-01&max=-5&rating=99&low=yes&sort=up")).toEqual(NO_FILTER));
});

describe("wording", () => {
  it("names the stronger of the two savings", () => {
    expect(verdict(best()).text).toBe("20% below its usual price for these dates");
    expect(verdict(best({ fall: 35, label: "great" })).text).toBe("35% below earlier checks of this stay");
  });
  it("claims no saving without a judgement", () => {
    expect(verdict(best({ trust: "low", label: null })).save).toBe(false);
    expect(verdict(best({ usual: null, lo: null, hi: null, under: null, label: null })).save).toBe(false);
  });
  it("calls a price low only when it is under the usual range by enough to matter", () => {
    expect(verdict(best({ p: 17500, under: 12.5, label: "typical" }))).toEqual({ text: "About its usual price for these dates", save: false });
    expect(verdict(best({ p: 26000, under: -30, label: "high" })).text).toContain("Dearer");
    expect(isLow(9800, { mid: 10000, lo: 9900 })).toBe(false);
    expect(isLow(9400, { mid: 10000, lo: 9900 })).toBe(true);
    expect(isLow(9400, null)).toBe(false);
  });
  it("says so when a price is old, however low it was", () => expect(verdict(best({ seen: "2026-01-01T00:00:00Z" })).text).toContain("Not checked again"));
  it("flags hotels followed for under three weeks", () => {
    const now = new Date("2027-01-10T00:00:00Z");
    expect(isNew("2026-12-29", now)).toBe(true);
    expect(isNew("2026-11-14", now)).toBe(false);
    expect(isNew(null, now)).toBe(false);
  });
});

describe("a price only a cheap few sites have", () => {
  const few = best({ p: 19636, usual: 36300, lo: 30000, hi: 44000, under: 46, few: [3, 9], label: null });
  const note = "Only 3 of 9 sites have this price. Check the room and terms before booking.";
  it("is no deal, and says why", () => {
    expect(isDeal(few)).toBe(false);
    expect(verdict(few)).toEqual({ text: note, save: false });
    expect(isDeal({ ...few, few: undefined })).toBe(true); // the same price on most sites
  });
  it("stays out of the list of hotels below their usual price", () => {
    const h = hotel("few", { best: few, months: { "2027-02": [19636, "2027-02-10", 1, [3, 9]] } });
    expect(keys([h])).toEqual(["few"]);
    expect(keys([h], { belowUsual: true })).toEqual([]);
    expect(filterStays([h], { ...NO_FILTER, month: "2027-02" }, 4)[0].few).toEqual([3, 9]);
  });
});

describe("notes under the sites", () => {
  const stay = (o: Partial<Stay>): Stay => ({ d: "2027-02-10", p: 100, site: "A", ok: 1, seen: "", sites: { A: 100, B: 102 }, ...o });
  it("has nothing to add when sites agree", () => expect(siteNotes(stay({}))).toEqual([]));
  it("explains a lone low site", () => {
    expect(siteNotes(stay({ sites: { Z: 60, A: 100, B: 102 } }))).toEqual(["Z is lower, but no other site is near it, so we go by A."]);
  });
  it("counts Expedia.com and Hotels.com as one site", () => {
    const lower = siteNotes(stay({ sites: { "Expedia.com": 60, "Hotels.com": 60, A: 100, B: 102 } }));
    expect(lower).toHaveLength(1);
    expect(lower[0]).toContain("one company");
    const alone = siteNotes(stay({ p: 43000, site: "Expedia.com", ok: 0, sites: { "Agoda.com": 36168, "Expedia.com": 43000, "Hotels.com": 43000 } }));
    expect(alone).toHaveLength(2);
    expect(alone[0]).toBe("Agoda.com is lower, but no other site is near it, so we go by Expedia.com.");
    expect(alone[1]).toContain("one company");
    // Far apart, they are only two sites that disagree.
    expect(siteNotes(stay({ sites: { "Expedia.com": 60, A: 100, B: 102, "Hotels.com": 110 } }))[0]).toContain("Expedia.com is lower");
  });
  it("names the prices left out", () => {
    const notes = siteNotes(stay({ dummies: { "Agoda.com": 190000, "Trip.com": 220000 } }));
    expect(notes).toEqual(["We left out Agoda.com and Trip.com, asking ₹1,90,000 or more, far above what this hotel charges."]);
  });
  it("tells a price we don't believe from nothing on sale", () => {
    expect(noReliablePrice(stay({ p: null, sites: {}, dummies: { "Agoda.com": 1467056 } }))).toBe(true);
    expect(noReliablePrice(stay({ p: null, sites: {} }))).toBe(false);
    expect(noReliablePrice(undefined)).toBe(false);
  });
});

describe("price history", () => {
  it("says how the price moved, or that it can't be told", () => {
    expect([16.1, -9.6, 0.3, -0.4, null].map(moveText)).toEqual(["16% dearer", "10% cheaper", "No change", "No change", "Too few sites in common"]);
  });
});

describe("calendar shading", () => {
  it("shades the cheapest tenth, and quarter", () => {
    const t = cheapTiers(Array.from({ length: 20 }, (_, i) => 100 + i));
    expect([100, 101, 102, 104, 105, 119].map(t)).toEqual([2, 2, 1, 1, 0, 0]);
  });
  it("doesn't call the commonest price cheap", () => {
    const t = cheapTiers([80, 81, ...Array(28).fill(83), ...Array(13).fill(90)]);
    expect([80, 81, 83, 90].map(t)).toEqual([2, 2, 0, 0]);
  });
  it("shades nothing when every date costs the same or there are too few", () => {
    expect(cheapTiers([5, 5, 5, 5, 5])(5)).toBe(0);
    expect(cheapTiers([1, 2, 3])(1)).toBe(0);
  });
});
