import type { FinderHotel, Place } from "../lib/types";
import { addDays, fmtShortDay, inr, localDate, plural, stayRange } from "../lib/format";
import { ageNote, fewNote, perNight, verdict, where, type StayRow } from "../lib/stays";
import { MapLinks } from "./MapLinks";
import { Photo, Rating } from "./ui";

/** A hotel's page, opened on a check-in date or a month. */
export const stayHref = (h: Pick<FinderHotel, "key">, when?: string | null) => `#/stay/${encodeURIComponent(h.key)}${when ? `/${when}` : ""}`;

/** One hotel in a list: photo, facts, and the price on the right where prices line up. */
export function HotelRow({ row, place, nights }: { row: StayRow; place?: Place; nights: number }) {
  const h = row.hotel;
  const v = row.isBest && h.best ? verdict(h.best) : null;
  const href = stayHref(h, row.date ?? row.month);
  const age = row.isBest && h.best ? ageNote(h.best) : null;
  return (
    <li className="hotel-row" data-move={h.key}>
      <a className="hotel-photo" href={href} tabIndex={-1} aria-hidden="true">
        <Photo src={h.image} width={500} />
      </a>
      <div className="hotel-main">
        <h3>
          <a href={href}>{h.name}</a>
        </h3>
        <p className="meta">
          {where(h, place)} <span className="sep" /> <Rating value={h.rating} count={h.reviews} />
        </p>
        {v ? (
          <p className={v.save ? "save" : "muted"}>{v.text}</p>
        ) : row.few ? (
          <p className="muted">{fewNote(row.few)}</p>
        ) : (
          !row.seen && <p className="muted">Estimated from this hotel’s prices in other months</p>
        )}
        <MapLinks hotel={h} place={place} />
      </div>
      <div className="hotel-price">
        <strong>{inr(perNight(row.total, nights))}</strong>
        <span className="muted">a night</span>
        <span className="small">
          {inr(row.total)} for {plural(nights, "night")}
        </span>
        <span className="small muted">{row.date ? `From ${fmtShortDay.format(localDate(row.date))}` : "Any date that month"}</span>
        {age && <span className="small muted">{age}</span>}
        <a className="btn btn-sm hide-sm" href={href}>
          See dates
        </a>
      </div>
    </li>
  );
}

/** A hotel in a grid: used where the photo does the work. */
export function HotelTile({ hotel: h, place, nights }: { hotel: FinderHotel; place?: Place; nights: number }) {
  const href = stayHref(h, h.best?.d);
  const v = h.best ? verdict(h.best) : null;
  const age = h.best ? ageNote(h.best) : null;
  return (
    <li className="hotel-tile">
      <a href={href} tabIndex={-1} aria-hidden="true">
        <Photo src={h.image} width={600} />
      </a>
      <h3>
        <a href={href}>{h.name}</a>
      </h3>
      <p className="meta">
        {where(h, place)} <span className="sep" /> <Rating value={h.rating} />
      </p>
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
