// A small made-up world for the tests: three places and what a trip to them costs.

import type { Costs, FinderData, FinderHotel, Place } from "../src/lib/types";

const climate = (hi: number, wet: number) => Array.from({ length: 12 }, () => [hi, hi - 8, wet] as [number, number, number]);

export const costs: Costs = {
  checked: "2026-12-29",
  passport: "Indian",
  origins: [{ id: "DEL", city: "Delhi", lat: 28.57, lng: 77.1 }],
  flights: { base: 5000, per_km: 10, months: { "12": 1.2, "2": 0.8 }, europe_months: { "7": 1.5 }, error_pct: 20, note: "" },
  hotel_tax_pct: 10,
  visas: {
    TH: { need: "none", fee: 0, text: "" },
    MY: { need: "visa", fee: 3500, text: "", lead_days: 14, from: "2027-01-01" },
    GB: { need: "visa", fee: 16000, text: "", lead_days: 30 },
  },
  places: {
    phuket: { airport: { code: "HKT", name: "Phuket", lat: 8.11, lng: 98.31 }, daily: [1000, 3000], climate: climate(31, 2) },
    langkawi: { airport: { code: "LGK", name: "Langkawi", lat: 6.33, lng: 99.73 }, daily: [1000, 3000], transfer: 500, climate: climate(31, 20) },
    london: { airport: { code: "LHR", name: "Heathrow", lat: 51.47, lng: -0.45 }, daily: [4000, 9000], climate: climate(8, 6) },
  },
  sources: [],
};

export const place = (id: string, code: string, months: Record<string, number> = {}): Place => ({
  id, code, name: id, country: code, hotels: 3, priced: 3, updated: null, usual: 5000, months, levels: null, events: [], recent: null, month: null, since: null, lengths: {},
});

let n = 0;
export const hotel = (loc: string, nightly: number, extra: Partial<FinderHotel> = {}): FinderHotel => ({
  key: `h${n++}`, loc, name: `Hotel ${n}`, rating: 4.5, reviews: 500,
  usual: nightly, dates: null, range: null, best: null, months: { "2027-02": { d: "2027-02-10", p: nightly * 4 } }, score: 0, ...extra,
});

export const make = (places: Place[], hotels: FinderHotel[]): FinderData => ({
  generated_at: "", bar: { rating: 4.3, reviews: 200 }, low: { pct: 25, dates: 8 }, nights: 4, adults: 2, from: "2026-12-30", to: "2027-04-28", far: "2027-10-25", checks: 0, places, hotels, drops: [], lead: [],
  waiting: { since: null, windows: 0, needed: 10, ready_on: null, ready: false, stays: 0, hotels: 0, windows_with_signal: 0, windows_won: 0, saved_pct: null },
  costs,
});
