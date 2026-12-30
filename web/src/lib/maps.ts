// Links that open the right thing in Google Maps (documented Maps URLs, no key needed), Google
// Images and Google Flights.

import type { FinderHotel, Place, PlaceCosts } from "./types";
import { where } from "./stays";

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();

/** What to type into a map search so it lands on this hotel and not a namesake. */
export const hotelQuery = (h: Pick<FinderHotel, "name" | "area">, place?: Pick<Place, "name" | "country">) => {
  const near = where(h, place)
    .split(", ")
    .filter((part) => part && !h.name.toLowerCase().includes(part.toLowerCase()));
  return [h.name, ...near, place?.country].filter(Boolean).join(", ");
};

/** The hotel's own page in Google Maps: location, guest photos, reviews, phone number. */
export const mapUrl = (query: string) => `https://www.google.com/maps/search/?${q({ api: "1", query })}`;

export const photosUrl = (query: string) => `https://www.google.com/search?${q({ udm: "2", q: query })}`;

export const directionsUrl = (from: string, to: string) =>
  `https://www.google.com/maps/dir/?${q({ api: "1", origin: from, destination: to })}`;

export const nearbyUrl = (what: string, query: string) => mapUrl(`${what} near ${query}`);

export const flightsUrl = (from: string, to: PlaceCosts["airport"], out: string, back: string) =>
  `https://www.google.com/travel/flights?${q({ q: `Flights from ${from} to ${to.code} on ${out} through ${back}` })}`;
