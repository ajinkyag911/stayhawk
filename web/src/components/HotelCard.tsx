import type { FinderHotel, HotelAbout, Place } from "../lib/types";
import { where } from "../lib/area";
import { useAbout } from "../lib/about";
import { addDays, inr, plural, shortDay, stayRange } from "../lib/format";
import { ageNote, estimateText, fewNote, perNight, usualText, verdict, type StayRow } from "../lib/stays";
import { MapLinks } from "./MapLinks";
import { Photo, Rating, Tag } from "./ui";

/** A hotel's page, opened on a check-in date or a month. */
export const stayHref = (h: Pick<FinderHotel, "key">, when?: string | null) => `#/stay/${encodeURIComponent(h.key)}${when ? `/${when}` : ""}`;

/** Area and rating. The area arrives after the prices, so it keeps to one line: a longer name must
 *  not push the rest of the card down. */
function Meta({ hotel, about, place, count }: { hotel: FinderHotel; about: HotelAbout; place?: Place; count?: boolean }) {
  return (
    <p className="meta card-meta">
      <span className="area">{where(about, place)}</span> <span className="sep" /> <Rating value={hotel.rating} count={count ? hotel.reviews : undefined} />
    </p>
  );
}

/** What a row says about its price: how good it is, or that it is only an estimate. */
function priceNote({ hotel: h, isBest, seen, few, month, level }: StayRow, nights: number): { text: string | null; save?: boolean } {
  if (isBest) return verdict(h.best!, h.dates, nights);
  if (few) return { text: fewNote(few) };
  if (seen) return { text: usualText(h, level ?? 1) };
  return { text: estimateText(h, month, level) };
}

/** One hotel in a list: photo, facts, and the price on the right where prices line up. */
export function HotelRow({ row, place, nights }: { row: StayRow; place?: Place; nights: number }) {
  const h = row.hotel;
  const about = useAbout(h.key);
  const note = priceNote(row, nights);
  const href = stayHref(h, row.date ?? row.month);
  const age = row.isBest ? ageNote(h.best!) : null;
  return (
    <li className="hotel-row" data-move={h.key}>
      <a className="hotel-photo" href={href} tabIndex={-1} aria-hidden="true">
        <Photo src={about.image} width={500} />
      </a>
      <div className="hotel-main">
        <h3>
          <a href={href}>{h.name}</a>
        </h3>
        <Meta hotel={h} about={about} place={place} count />
        {note.text && <p className={note.save ? "save" : "muted"}>{note.text}</p>}
        <MapLinks hotel={h} place={place} />
      </div>
      <div className={row.seen ? "hotel-price" : "hotel-price guess"}>
        <strong>{inr(row.seen ? perNight(row.total, nights) : Math.round(perNight(row.total, nights) / 50) * 50)}</strong>
        <span className="muted">a night</span>
        {row.seen ? (
          <>
            <span className="small">
              {inr(row.total)} for {plural(nights, "night")}
            </span>
            <span className="small muted">From {shortDay(row.date!)}</span>
            {age && <span className="small muted">{age}</span>}
          </>
        ) : (
          <span className="small">
            <Tag>{row.level == null ? "Our guess" : "Our estimate"}</Tag>
          </span>
        )}
        <a className="btn btn-sm hide-sm" href={href}>
          See dates
        </a>
      </div>
    </li>
  );
}

/** A hotel in a grid: used where the photo does the work. */
export function HotelTile({ hotel: h, place, nights }: { hotel: FinderHotel; place?: Place; nights: number }) {
  const about = useAbout(h.key);
  const href = stayHref(h, h.best?.d);
  const v = h.best ? verdict(h.best, h.dates, nights) : null;
  const age = h.best ? ageNote(h.best) : null;
  return (
    <li className="hotel-tile">
      <a href={href} tabIndex={-1} aria-hidden="true">
        <Photo src={about.image} width={600} />
      </a>
      <h3>
        <a href={href}>{h.name}</a>
      </h3>
      <Meta hotel={h} about={about} place={place} />
      {h.best && (
        <p className="tile-price">
          <strong>{inr(perNight(h.best.p, nights))}</strong> a night
          <span className="muted">
            {" "}
            {stayRange(h.best.d, addDays(h.best.d, nights))}
          </span>
        </p>
      )}
      {v?.save && <p className="save">{v.text}</p>}
      {h.best?.few && <p className="small muted">{fewNote(h.best.few)}</p>}
      {age && <p className="small muted">{age}</p>}
      <MapLinks hotel={h} place={place} />
    </li>
  );
}
