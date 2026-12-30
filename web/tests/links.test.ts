import { describe, expect, it } from "vitest";
import { directionsUrl, flightsUrl, hotelQuery, mapUrl, photosUrl } from "../src/lib/maps";
import { inrCompact } from "../src/lib/format";
import { where } from "../src/lib/area";
import { parseRoute } from "../src/lib/hooks";
import { ago, fmtShortDay, localDate, monthName, pctText, shortDay, stayRange, todayIso } from "../src/lib/format";

const goa = { name: "Goa", country: "India" };

describe("map links", () => {
  it("searches for the hotel with its area and country, without repeating words", () => {
    expect(hotelQuery({ name: "Bloom Hotel - Calangute", area: "Calangute North Goa District Goa" }, goa)).toBe(
      "Bloom Hotel - Calangute, Goa, India",
    );
    expect(hotelQuery({ name: "Hotel Goa", area: "" }, goa)).toBe("Hotel Goa, India");
    expect(hotelQuery({ name: "Sea View", area: "" }, goa)).toBe("Sea View, Goa, India");
  });
  it("escapes names", () => {
    const url = new URL(mapUrl("Fish & Chips Inn, Pune #2"));
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/search/");
    expect(url.searchParams.get("query")).toBe("Fish & Chips Inn, Pune #2");
    expect(url.searchParams.get("api")).toBe("1");
    expect(new URL(photosUrl("A & B")).searchParams.get("q")).toBe("A & B");
    expect(new URL(directionsUrl("Airport", "A & B")).searchParams.get("destination")).toBe("A & B");
  });
  it("asks for flights on the trip's dates", () => {
    const to = { code: "HKT", name: "Phuket", lat: 0, lng: 0 };
    expect(new URL(flightsUrl("DEL", to, "2027-02-02", "2027-02-07")).searchParams.get("q")).toBe("Flights from DEL to HKT on 2027-02-02 through 2027-02-07");
  });
});

describe("routes", () => {
  it("reads every kind of address, old ones included", () => {
    expect(parseRoute("")).toMatchObject({ page: "plan" });
    expect(parseRoute("#/?budget=50000")).toMatchObject({ page: "plan" });
    expect(parseRoute("#/stays")).toMatchObject({ page: "stays", place: null });
    expect(parseRoute("#/deals/goa")).toMatchObject({ page: "stays", place: "goa" });
    expect(parseRoute("#/stay/g1-d2/2027-03-18")).toEqual({ page: "stay", key: "g1-d2", when: "2027-03-18" });
    expect(parseRoute("#/stay/g1-d2/2027-03")).toEqual({ page: "stay", key: "g1-d2", when: "2027-03" });
    expect(parseRoute("#/deal/g1-d2")).toEqual({ page: "stay", key: "g1-d2", when: undefined });
    expect(parseRoute("#/place/da-nang")).toEqual({ page: "place", id: "da-nang" });
    expect(parseRoute("#/hotel/Palm%20Beach/x/2027-01-01")).toEqual({ page: "hotel", key: "Palm Beach", item: "x", date: "2027-01-01" });
    expect(parseRoute("#/hotel/100%")).toMatchObject({ page: "hotel", key: "100%" });
    expect(parseRoute("#/nope")).toEqual({ page: "missing" });
  });
});

describe("words", () => {
  it("writes dates, changes and ages plainly", () => {
    expect(stayRange("2027-02-02", "2027-02-07")).toBe("2 to 7 Feb");
    const far = `${new Date().getFullYear() + 1}-12-30`; // almost a year off at the least, on any day this runs
    expect(shortDay(far)).toBe(`${fmtShortDay.format(localDate(far))} ${far.slice(0, 4)}`);
    expect(stayRange(far, far)).toMatch(/^30 to 30 Dec \d{4}$/);
    expect(shortDay(todayIso())).not.toMatch(/\d{4}/);
    expect(stayRange("2027-02-26", "2027-03-03")).toBe("26 Feb to 3 Mar");
    expect(monthName("2027-03")).toBe("March");
    expect(pctText(-28.31)).toBe("−28%");
    expect(pctText(3.42)).toBe("+3.4%");
    expect(ago(new Date(Date.now() - 3 * 3600e3).toISOString())).toBe("3 hours ago");
    expect(ago(new Date(Date.now() - 86400e3).toISOString())).toBe("1 day ago");
  });
});

describe("where a hotel is", () => {
  const at = (area: string, name: string) => where({ area }, { name });
  it("keeps the locality and drops districts, regions and repeats", () => {
    expect(at("Calangute North Goa District Goa", "Goa")).toBe("Calangute, Goa");
    expect(at("Candolim Bardez North Goa District Go", "Goa")).toBe("Candolim, Goa");
    expect(at("Karon Beach Karon Phuket", "Phuket")).toBe("Karon Beach, Phuket");
    expect(at("Karon Phuket", "Phuket")).toBe("Karon, Phuket");
    expect(at("Hoi An Quang Nam Province", "Da Nang & Hoi An")).toBe("Hoi An");
    expect(at("Asakusa Taito Tokyo Tokyo Prefecture Ka", "Tokyo")).toBe("Asakusa, Tokyo");
    expect(at("Kyoto Kyoto Prefecture Kinki", "Kyoto")).toBe("Kyoto");
    expect(at("Pantai Cenang Langkawi Langkawi District Kedah", "Langkawi")).toBe("Pantai Cenang, Langkawi");
    expect(at("Ho Chi", "Ho Chi Minh City")).toBe("Ho Chi Minh City");
    expect(at("Kuala Lumpur Wilayah Persekutuan", "Kuala Lumpur")).toBe("Kuala Lumpur");
    expect(at("", "Goa")).toBe("Goa");
    expect(at("London England", "London")).toBe("London");
    expect(at("Bayan Lepas Penang Island Pen", "Penang")).toBe("Bayan Lepas, Penang");
    expect(at("Penang Island Penang", "Penang")).toBe("Penang");
    expect(at("Phu Quoc Island Kien Giang Province", "Phu Quoc")).toBe("Phu Quoc");
    expect(at("Nong Thale Krabi Town Krabi Province", "Krabi")).toBe("Nong Thale, Krabi");
    expect(at("Phuoc My Son Tra Peninsula Da Nang", "Da Nang & Hoi An")).toBe("Phuoc My, Da Nang");
    expect(at("Da Nang", "Da Nang & Hoi An")).toBe("Da Nang");
    expect(at("An Hoi Hoi An Quang Nam Province", "Da Nang & Hoi An")).toBe("An Hoi, Hoi An");
    expect(at("Mai Khao Thalang District Phuket", "Phuket")).toBe("Mai Khao, Phuket");
    expect(at("Thalang District Phuket", "Phuket")).toBe("Thalang, Phuket");
    expect(at("Phuket Town Phuket", "Phuket")).toBe("Phuket Town, Phuket");
    expect(at("Bang Tao Beach Choeng Thale Thalang District Phuket", "Phuket")).toBe("Bang Tao Beach, Phuket");
    expect(at("North Goa District Goa", "Goa")).toBe("North Goa");
    expect(at("Bardez North Goa District Goa", "Goa")).toBe("Goa");
  });
});

describe("short amounts", () => {
  it("keeps enough digits to tell lakhs apart", () => {
    expect([8112, 83400, 99_990, 100_000, 125_000, 150_000].map(inrCompact)).toEqual(["₹8.1K", "₹83.4K", "₹1L", "₹1L", "₹1.25L", "₹1.5L"]);
    expect([0, 640, 999.6, 10_000, 99_949, 9_994_000, 9_999_000, 12_500_000].map(inrCompact)).toEqual(["₹0", "₹640", "₹1K", "₹10K", "₹99.9K", "₹99.94L", "₹1Cr", "₹1.25Cr"]);
    expect(inrCompact(null)).toBe("—");
  });
});

describe("localities in Bali", () => {
  const at = (area: string) => where({ area }, { name: "Bali" });
  it("drops the regency and keeps the town", () => {
    expect(at("Ubud Gianyar Regency Bali")).toBe("Ubud, Bali");
    expect(at("Tanjung Benoa Nusa Dua Peninsula Bali")).toBe("Tanjung Benoa, Bali");
    expect(at("Sidemen Karangasem Bali")).toBe("Sidemen, Bali");
    expect(at("Puhu Payangan Gianyar Regency Bali")).toBe("Puhu, Bali");
    expect(at("Seminyak Bali")).toBe("Seminyak, Bali");
    expect(at("Kuta Kuta District Badung Regency Bali")).toBe("Kuta, Bali");
    expect(at("Seminyak Kuta District Badung Regency Bali")).toBe("Seminyak, Bali");
    expect(at("Nusa Dua Benoa South Kuta Badung Regency Bali")).toBe("Nusa Dua, Bali");
    expect(at("Gianyar Gianyar Regency Bali")).toBe("Gianyar, Bali");
    expect(at("Kedewatan Ubud Gianyar Regency Bali")).toBe("Ubud, Bali"); // the town people know
    expect(at("Bali")).toBe("Bali");
  });
});

describe("localities in Kerala, Amsterdam and Oslo", () => {
  const at = (area: string, name = "Kochi & Alappuzha") => where({ area }, { name });
  it("drops the district, even when the name was cut short", () => {
    expect(at("Fort Kochi Kochi Cochin Ernakulam District Kerala")).toBe("Fort\u00a0Kochi, Kochi");
    expect(at("Fort Kochi Kochi Cochin Ernakulam")).toBe("Fort\u00a0Kochi, Kochi");
    expect(at("Kochi Cochin Ernakulam District Kerala")).toBe("Kochi");
    expect(at("Ernakulam Kochi Cochin Ernakulam District Kerala")).toBe("Ernakulam, Kochi");
    expect(at("Cherai Beach Vypin Island Kochi Cochin Ernakul")).toBe("Cherai Beach, Kochi");
    expect(at("Alappuzha Alappuzha District Kerala")).toBe("Alappuzha");
    expect(at("Chithirapuram Munnar Idukki District Kerala", "Munnar")).toBe("Chithirapuram, Munnar");
    expect(at("Munnar Idukki District Kerala", "Munnar")).toBe("Munnar");
  });
  it("shows a city hotel under the city's name alone", () => {
    expect(at("Amsterdam North Holland Provin", "Amsterdam")).toBe("Amsterdam");
    expect(at("Oslo Eastern Norway", "Oslo")).toBe("Oslo");
  });
});
