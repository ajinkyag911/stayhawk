import type { ReactNode } from "react";
import type { FinderHotel, Place, PlaceCosts } from "../lib/types";
import { useAbout } from "../lib/about";
import { directionsUrl, hotelQuery, mapUrl, nearbyUrl, photosUrl } from "../lib/maps";
import { IconFood, IconMap, IconPhoto, IconRoute } from "./Icons";

export function Out({ href, className, label, children }: { href: string; className?: string; label?: string; children: ReactNode }) {
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer" aria-label={label && `${label} (opens in a new tab)`}>
      {children}
    </a>
  );
}

/** Two quick links for lists: where it is, and what it looks like. */
export function MapLinks({ hotel, place }: { hotel: FinderHotel; place?: Place }) {
  const query = hotelQuery({ name: hotel.name, area: useAbout(hotel.key).area }, place);
  return (
    <span className="map-links">
      <Out href={mapUrl(query)} label={`${hotel.name} in Google Maps`}>
        <IconMap size={16} /> Map
      </Out>
      <Out href={photosUrl(query)} label={`Photos of ${hotel.name}`}>
        <IconPhoto size={16} /> Photos
      </Out>
    </span>
  );
}

/** The full set, for a hotel's own page. */
export function MapButtons({ hotel, place, airport }: { hotel: FinderHotel; place?: Place; airport?: PlaceCosts["airport"] }) {
  const query = hotelQuery({ name: hotel.name, area: useAbout(hotel.key).area }, place);
  return (
    <div className="map-buttons">
      <Out className="btn" href={mapUrl(query)}>
        <IconMap size={18} /> Google Maps
      </Out>
      <Out className="btn" href={photosUrl(query)}>
        <IconPhoto size={18} /> Photos
      </Out>
      {airport && (
        <Out className="btn" href={directionsUrl(airport.name, query)}>
          <IconRoute size={18} /> From the airport
        </Out>
      )}
      <Out className="btn" href={nearbyUrl("restaurants", query)}>
        <IconFood size={18} /> Food nearby
      </Out>
    </div>
  );
}
