import { describe, expect, it } from "vitest";
import { areaOf, unpackDetails, unpackFinder, type FirstFormat, type SecondFormat } from "../src/lib/unpack";
import { isDeal } from "../src/lib/stays";
import { make, place } from "./fixtures";

const { places: _, hotels: __, bar: ___, low: ____, ...shared } = make([], []);
const seen = new Date().toISOString();
const link = (name: string, area: string) => `https://www.tripadvisor.com/Hotel_Review-g1-d2-Reviews-${name}-${area}.html`;
const week = { days: 7, pct: -1.2, up: 10, down: 20, stays: 100, hotels: 12 };
const { recent: _r, since: _s, ...oldPlace } = place("goa", "IN", { "2027-02": 1.1 });

const first: FirstFormat = {
  ...shared,
  places: [{ ...oldPlace, week }],
  hotels: [
    {
      key: "g1-d2", loc: "goa", name: "Sea View", area: "Calangute Goa", type: "Resort", rating: 4.8, reviews: 3101, url: link("Sea_View", "Calangute_Goa"), image: "https://x/y.jpg", since: "2026-11-14",
      usual: 5000, score: 90, months: { "2027-02": [14180, "2027-02-13", 1, [3, 9]], "2027-03": [20000, null, 0] },
      best: { d: "2027-02-13", p: 14180, site: "Agoda.com", seen, usual: 20000, lo: 16000, hi: 25000, under: 29.1, fall: null, label: "good", trust: "high" },
    },
    {
      key: "g1-d3", loc: "goa", name: "Quiet", area: "", type: "Hotel", rating: 4.4, reviews: 400, url: "", image: null, since: "2026-11-02",
      usual: null, score: 0, months: {}, best: null,
    },
  ],
};

const second: SecondFormat = {
  ...shared,
  format: 2,
  bar: { rating: 4.0, reviews: 200 },
  places: [{ ...place("goa", "IN", { "2027-02": 1.1 }), range: [-1.5, 2], recent: { ...week, days: 14 }, since: "2026-11-14" }, { ...place("oslo", "NO"), range: [0, 0] }],
  hotels: {
    goa: [
      ["g1-d2", "Sea View", 4.8, 3101, 5000, 23, 0.1, 90, 6000, ["2027-02-13", 14180, "Agoda.com", seen, 20000, "good", "high"], [["2027-02-13", 14180, [3, 9]], ["2027-05-02", 19000]]],
      ["g1-d4", "Few Checks", 4.1, 210, 3000, 1, 0.3, 4, null, ["2027-03-01", 9000, "Trip.com", seen, 12000, "typical", "medium", null, null, 1], [["2027-03-01", 9000]]],
      ["g1-d5", "No Best", 4.0, 200, 2000, 2, null, 0, null, null, []],
      ["g1-d6", "No Usual Total", 4.0, 200, 2000, 2, null, 0, null, ["2027-03-01", 9000, "Trip.com", seen, null, null, "low"], [["2027-03-01", 9000]]],
    ],
    oslo: [],
  },
};

describe("the first format", () => {
  const { data, about } = unpackFinder(first);
  const [sea, quiet] = data.hotels;
  it("keeps the prices that were seen and drops our old estimates", () => {
    expect(sea.months).toEqual({ "2027-02": { d: "2027-02-13", p: 14180, few: [3, 9] } });
    expect(sea).toMatchObject({ usual: 5000, dates: null, range: [0.8, 1.25], score: 90 });
    expect(quiet).toMatchObject({ usual: null, range: null, best: null, months: {} });
  });
  it("brings the details along, and the bar and names of its own time", () => {
    expect(about!.get("g1-d2")).toEqual({ type: "Resort", area: "Calangute Goa", url: link("Sea_View", "Calangute_Goa"), image: "https://x/y.jpg", since: "2026-11-14" });
    expect(data.bar).toEqual({ rating: 4.3, reviews: 200 });
    expect(data.places[0]).toMatchObject({ recent: week, since: "2026-11-02" });
  });
  it("judges a deal by the rule it was made for", () => {
    const deal = (o: object) => unpackFinder({ ...first, hotels: [{ ...first.hotels[0], best: { ...first.hotels[0].best!, ...o } }] }).data.hotels[0].best!;
    expect(isDeal(deal({}))).toBe(true);
    expect(isDeal(deal({ p: 15900, label: "typical" }))).toBe(true); // under the range is enough
    for (const no of [{ p: 16500 }, { few: [3, 9] }, { thin: 1 }, { trust: "low" }, { usual: null, lo: null, hi: null }]) expect(isDeal(deal(no))).toBe(false);
    expect(isDeal(deal({ seen: "2026-01-01T00:00:00Z" }))).toBe(false);
  });
});

describe("the second format", () => {
  const { data, about } = unpackFinder(second);
  const [sea, few, none, bare] = data.hotels;
  it("rebuilds every field of a row", () => {
    expect(about).toBeNull();
    expect(data.hotels.map((h) => [h.key, h.loc])).toEqual([["g1-d2", "goa"], ["g1-d4", "goa"], ["g1-d5", "goa"], ["g1-d6", "goa"]]);
    expect(sea).toMatchObject({ name: "Sea View", rating: 4.8, reviews: 3101, usual: 5000, dates: 23, score: 90 });
    expect(sea.months).toEqual({ "2027-02": { d: "2027-02-13", p: 14180, few: [3, 9] }, "2027-05": { d: "2027-05-02", p: 19000 } });
    expect(data).toMatchObject({ bar: { rating: 4.0, reviews: 200 }, nights: 4 });
    expect(data.places[0].recent!.days).toBe(14);
  });
  it("works out the usual range and the saving", () => {
    expect(sea.range).toEqual([Math.exp(-0.15), Math.exp(0.2)]);
    expect(sea.best).toEqual({
      d: "2027-02-13", p: 14180, site: "Agoda.com", seen, usual: 20000, label: "good", trust: "high", fall: null, deal: true,
      lo: Math.round(20000 * Math.exp(-0.15)), hi: Math.round(20000 * Math.exp(0.2)), under: 29.1,
    });
  });
  it("copes with whatever was cut off or never known", () => {
    expect(few.best).toMatchObject({ thin: 1, fall: null, deal: false, under: 25 });
    expect(few.best).not.toHaveProperty("few");
    expect(none).toMatchObject({ best: null, range: null, months: {} });
    expect(bare.best).toMatchObject({ usual: null, lo: null, hi: null, under: null, label: null, deal: false, trust: "low" });
  });
});

describe("details", () => {
  it("unpacks a row and reads the area from the link", () => {
    const about = unpackDetails({ generated_at: "", hotels: { "g1-d2": ["Hotel", link("Sea_View", "Hoi_An_Quang_Nam_Province"), null, 15.5, 73.7, "2026-12-30"] } });
    expect(about.get("g1-d2")).toEqual({ type: "Hotel", url: link("Sea_View", "Hoi_An_Quang_Nam_Province"), image: null, since: "2026-12-30", area: "Hoi An Quang Nam Province" });
    expect(areaOf("https://www.tripadvisor.com/Hotel_Review-g1-d2")).toBe("");
  });
});
