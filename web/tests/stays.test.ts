import { describe, expect, it } from "vitest";
import { cheapTiers } from "../src/components/Charts";
import { NO_FILTER, estimateText, fewNote, filterHash, filterStays, isDeal, isLow, isNew, moveText, noReliablePrice, readFilter, siteNotes, usualText, verdict as judge, type StayFilter } from "../src/lib/stays";
import { parseRoute } from "../src/lib/hooks";
import type { Abouts, BestStay, FinderHotel, Stay } from "../src/lib/types";
import { make, place } from "./fixtures";

const best = (o: Partial<BestStay> = {}): BestStay => ({
  d: "2027-02-10", p: 16000, site: "Agoda", seen: new Date().toISOString(), usual: 20000, lo: 17000, hi: 24000,
  under: 20, fall: null, label: "good", deal: true, trust: "medium", ...o,
});
const verdict = (b: BestStay, dates: number | null = null) => judge(b, dates, 4);
const hotel = (key: string, o: Partial<FinderHotel> = {}): FinderHotel => ({
  key, loc: "goa", name: key, rating: 4.5, reviews: 500, score: 50, usual: 5000, dates: null, range: [0.8, 1.2],
  best: best(), months: { "2027-02": { d: "2027-02-10", p: 16000 } }, ...o,
});
const places = [place("goa", "IN", { "2027-03": 0.9 }), place("phuket", "TH")];
const list = (hs: FinderHotel[], f: Partial<StayFilter> = {}, about: Abouts | null = null) => filterStays(make(places, hs), about, { ...NO_FILTER, ...f });
const keys = (hs: FinderHotel[], f?: Partial<StayFilter>, about?: Abouts) => list(hs, f, about).map((r) => r.hotel.key);

describe("hotel list", () => {
  const cheap = hotel("cheap", { score: 10, rating: 4.3, usual: 2050, best: best({ p: 8000, usual: 8200, lo: 7000, label: "typical", deal: false, under: 2 }), months: {} });
  const deal = hotel("deal", { score: 90 });
  const phuket = hotel("phuket", { loc: "phuket", score: 70, rating: 4.9 });
  const unpriced = hotel("unpriced", { usual: null, best: null, months: {} });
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
  it("uses the month's own price, or an estimate marked as one where the month's level is known", () => {
    const march = hotel("march", { months: { "2027-03": { d: "2027-03-05", p: 30000 } } });
    const rows = list([...all, march], { month: "2027-03", place: "goa" }).map((r) => [r.hotel.key, r.total, r.date, r.seen, r.isBest]);
    expect(rows).toEqual([["march", 30000, "2027-03-05", true, false], ["deal", 18000, null, false, false], ["cheap", 2050 * 4 * 0.9, null, false, false]]);
  });
  it("lists every hotel as a guess in a month we know nothing about", () => {
    const rows = list(all, { month: "2027-08", place: "goa" }).map((r) => [r.hotel.key, r.total, r.seen, r.level]);
    expect(rows).toEqual([["deal", 20000, false, null], ["cheap", 8200, false, null]]);
    expect(estimateText(deal, "2027-08", null)).toBe("No reliable price for August yet. Usually ₹4,000 to ₹6,000 a night, but a busy month can cost far more.");
    // Phuket has no level for March, so its hotel is a guess there, next to Goa's estimates.
    expect(list([deal, phuket], { month: "2027-03" }).map((r) => [r.hotel.key, r.level])).toEqual([["deal", 0.9], ["phuket", null]]);
    expect(estimateText(deal, "2027-03", 0.9)).toBe("No reliable price for March yet. Usually ₹3,600 to ₹5,400 a night.");
  });
  it("shows a hotel without any recent price at what it usually charges, after the others", () => {
    const quiet = hotel("quiet", { best: null, months: {}, score: 99 });
    expect(list([quiet, cheap]).map((r) => [r.hotel.key, r.total, r.seen])).toEqual([["cheap", 8000, true], ["quiet", 20000, false]]);
    expect(keys([quiet, cheap], { belowUsual: true })).toEqual([]);
  });
  it("orders by the number of reviews", () => {
    expect(keys([hotel("few", { reviews: 210 }), hotel("most", { reviews: 9000 }), hotel("some", { reviews: 700 })], { sort: "reviews" })).toEqual(["most", "some", "few"]);
  });
});

describe("dates few hotels were checked on", () => {
  const thin = best({ thin: 1, label: null, deal: false });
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
    const f = { place: "goa", month: "2027-03", search: "Đà Nẵng & co", max: 5000, rating: 4.3, belowUsual: true, sort: "reviews" as const };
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
    expect(verdict(best({ trust: "low", label: null, deal: false })).save).toBe(false);
    expect(verdict(best({ usual: null, lo: null, hi: null, under: null, label: null, deal: false })).save).toBe(false);
  });
  it("calls a price low only when it is under the usual range by enough to matter", () => {
    expect(verdict(best({ p: 19000, under: 5, label: "typical", deal: false }))).toEqual({ text: "About its usual price for these dates", save: false });
    expect(verdict(best({ p: 26000, under: -30, label: "high", deal: false })).text).toContain("Dearer");
    expect(verdict(best({ p: 16500, under: 17.5, label: "typical", deal: false })).text).toContain("Somewhat below");
    const [before, now] = [{ pct: 5, dates: 0 }, { pct: 25, dates: 8 }];
    expect(isLow(9800, { mid: 10000, lo: 9900 }, null, before)).toBe(false);
    expect(isLow(9400, { mid: 10000, lo: 9900 }, null, before)).toBe(true);
    expect(isLow(9400, null, null, before)).toBe(false);
    expect([7600, 7500].map((p) => isLow(p, { mid: 10000, lo: 8000 }, 8, now))).toEqual([false, true]);
    expect(isLow(5000, { mid: 10000, lo: 8000 }, 7, now)).toBe(false); // too few dates to say
  });
  it("says so when a price is old, however low it was", () => expect(verdict(best({ seen: "2026-01-01T00:00:00Z" })).text).toContain("may have changed"));
  it("says so when a price looks low but few checks stand behind it", () => {
    const low = best({ p: 13000, under: 35, label: null, deal: false });
    expect(verdict(low, 3)).toEqual({ text: "Looks low, but 3 checks are too few to be sure", save: false });
    expect(verdict(low, 1).text).toBe("Looks low, but 1 check is too few to be sure");
    expect(verdict({ ...low, trust: "low" }, 3).text).not.toContain("Looks low"); // one site alone
    expect(verdict(low, 20).text).toBe("Not enough to judge this price yet");
  });
  it("doesn't call a price usual when it is well below the middle of its range", () => {
    expect(verdict(best({ p: 16800, lo: 15000, under: 16, label: "typical", deal: false }), 20).text).toBe("Within its usual range for these dates");
    expect(verdict(best({ p: 19000, lo: 15000, under: 5, label: "typical", deal: false }), 20).text).toBe("About its usual price for these dates");
  });
  it("says how many sites have a price that few do", () => {
    expect(fewNote([1, 1])).toBe("Only one site lists it. Check the room and terms before booking.");
    expect(fewNote([1, 3])).toBe("Only 1 of 3 sites has this price. Check the room and terms before booking.");
    expect(fewNote([2, 9])).toBe("Only 2 of 9 sites have this price. Check the room and terms before booking.");
  });
  it("says how many checks a usual price rests on", () => {
    const h = { usual: 8000, range: [0.775, 1.225] as [number, number], dates: 3 };
    expect(usualText(h)).toBe("Usually ₹6,200 to ₹9,800 a night, from 3 checks");
    expect(usualText({ ...h, dates: 1 }, 1.5)).toBe("Usually ₹9,300 to ₹14,700 a night, from 1 check");
    expect(usualText({ ...h, range: null, dates: null })).toBe("Usually about ₹8,000 a night");
    expect(usualText({ ...h, usual: null })).toBeNull();
    const early = best({ usual: 32000, lo: 24800, hi: 39200, label: "typical", deal: false });
    expect(verdict(early, 3)).toEqual({ text: "Usually ₹6,200 to ₹9,800 a night, from 3 checks", save: false });
    expect(verdict(early, 8).text).not.toContain("check");
  });
  it("flags hotels followed for under three weeks", () => {
    const now = new Date("2027-01-10T00:00:00Z");
    expect(isNew("2026-12-29", now)).toBe(true);
    expect(isNew("2026-11-14", now)).toBe(false);
    expect(isNew(null, now)).toBe(false);
  });
});

describe("a price only a cheap few sites have", () => {
  const few = best({ p: 19636, usual: 36300, lo: 30000, hi: 44000, under: 46, few: [3, 9], label: null, deal: false });
  const note = "Only 3 of 9 sites have this price. Check the room and terms before booking.";
  it("is no deal, and says why", () => {
    expect(isDeal(few)).toBe(false);
    expect(verdict(few)).toEqual({ text: note, save: false });
  });
  it("stays out of the list of hotels below their usual price", () => {
    const h = hotel("few", { best: few, months: { "2027-02": { d: "2027-02-10", p: 19636, few: [3, 9] } } });
    expect(keys([h])).toEqual(["few"]);
    expect(keys([h], { belowUsual: true })).toEqual([]);
    expect(list([h], { month: "2027-02" })[0].few).toEqual([3, 9]);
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

describe("search", () => {
  const about: Abouts = new Map([["vinpearl", "Ngũ Hành Sơn Da Nang"], ["royal", "Grünerløkka Oslo Eastern Norway"], ["regis", "Patong Kathu Phuket"]].map(([k, area]) => [k, { type: "Hotel", area, url: "", image: null, since: null }]));
  const all = [
    hotel("vinpearl", { name: "Vinpearl Resort & Spa Đà Nẵng" }), hotel("royal", { name: "Hôtel Royal Østlandet" }),
    hotel("regis", { name: "The St. Regis Seaview", loc: "phuket" }), hotel("obrien", { name: "O’Brien’s J.W. House", rating: 4.9 }),
  ];
  const find = (search: string, a?: Abouts) => keys(all, { search }, a).sort();
  it("ignores accents, case and punctuation", () => {
    expect(find("da nang")).toEqual(["vinpearl"]);
    expect(find("HOTEL ostlandet")).toEqual(["royal"]);
    expect(find("Hôtél Østl")).toEqual(["royal"]);
    expect(find("st regis")).toEqual(["regis"]);
    expect(find("obriens jw")).toEqual(["obrien"]);
  });
  it("takes the words in any order, from the start of a word, spaced either way", () => {
    expect(find("spa vinp")).toEqual(["vinpearl"]);
    expect(find("sea view")).toEqual(["regis"]);
    expect(find("vin pearl")).toEqual(["vinpearl"]);
    expect(find("pearl")).toEqual([]);
    expect(find("regis royal")).toEqual([]);
  });
  it("finds areas once the details are here, and names before that", () => {
    expect(find("patong")).toEqual([]);
    expect(find("patong", about)).toEqual(["regis"]);
    expect(find("regis patong", about)).toEqual(["regis"]);
    expect(find("grunerlokka", about)).toEqual(["royal"]);
    expect(find("regis")).toEqual(["regis"]);
  });
  it("finds places by name, and works along with the other filters", () => {
    expect(find("phuket")).toEqual(["regis"]);
    expect(keys(all, { search: "hotel", rating: 4.6 })).toEqual([]);
    expect(keys(all, { search: "house", rating: 4.6 })).toEqual(["obrien"]);
  });
  it("looks past small words, unless there is nothing else", () => {
    expect(find("resort and spa")).toEqual(find("resort & spa"));
    expect(find("resort and spa")).toEqual(["vinpearl"]);
    const near = hotel("near", { name: "Best Resorts Patong" }); // "resorts pa": the spaces alone differ
    expect(keys([...all, near], { search: "resort and spa" })).toEqual(keys([...all, near], { search: "resort & spa" }));
    expect(find("the hotel in phuket")).toEqual(["regis"]);
    expect(find("hotels near da nang")).toEqual(["vinpearl"]);
    expect(find("hotel")).toEqual(["royal"]);
    expect(find("the")).toEqual(["regis"]);
  });
  it("takes marks alone for no search at all", () => {
    expect(readFilter(new URLSearchParams("q=!!!"), null, []).search).toBe("");
    expect(filterHash({ ...NO_FILTER, search: " !!! " })).toBe("#/stays");
  });
  it("shows everything for an empty or wordless search", () => {
    expect(find("  ")).toHaveLength(4);
    expect(find("- & .")).toHaveLength(4);
  });
});
