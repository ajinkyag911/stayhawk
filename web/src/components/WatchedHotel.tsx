import type { HotelGroup, Target } from "../lib/types";
import { hotelHash, isOtaSource, priceText, scanRows } from "../lib/data";
import { fmtShortDay, inr, localDate, stayRange } from "../lib/format";
import { mapUrl, photosUrl } from "../lib/maps";
import { Sparkline } from "./Charts";
import { IconMap, IconPhoto } from "./Icons";
import { Out } from "./MapLinks";
import { Delta, Tag } from "./ui";

const source = (x: Target) => (isOtaSource(x) ? "Travel sites, any room" : x.room);

export function NameLinks({ name }: { name: string }) {
  return (
    <span className="map-links">
      <Out href={mapUrl(name)} label={`${name} in Google Maps`}>
        <IconMap size={16} /> Map
      </Out>
      <Out href={photosUrl(name)} label={`Photos of ${name}`}>
        <IconPhoto size={16} /> Photos
      </Out>
    </span>
  );
}

/** One watched hotel with every stay and date range followed there. */
export function WatchedHotel({ g }: { g: HotelGroup }) {
  const main = g.targets.find((t) => t.readings.length && !isOtaSource(t)) ?? g.targets.find((t) => t.readings.length);
  return (
    <li className="watched">
      <div className="watched-head">
        <h2>
          <a href={hotelHash(g.key)}>{g.name}</a>
        </h2>
        <NameLinks name={g.name} />
        {main && <Sparkline values={main.readings.map((r) => r.price)} width={120} height={32} />}
      </div>
      <table className="mini">
        <tbody>
          {g.targets.map((t) => {
            const s = t.stats;
            return (
              <tr key={t.id}>
                <th scope="row">
                  <a href={`${hotelHash(g.key)}/${encodeURIComponent(t.id)}`}>{stayRange(t.check_in, t.check_out)}</a>
                  <span className="muted small">{source(t)}</span>
                </th>
                <td>
                  {s.current == null ? (
                    <span className="muted">{t.readings.length ? "Not on sale" : "Not checked yet"}</span>
                  ) : (
                    <>
                      <Delta pct={s.change_pct_vs_prev} /> <strong>{inr(s.current)}</strong>
                      {s.below_alert && <Tag tone="save">Below your alert</Tag>}
                      {!s.available && <Tag>Last seen price</Tag>}
                    </>
                  )}
                </td>
              </tr>
            );
          })}
          {g.scans.map((scan) => {
            const priced = scanRows(scan).filter((r) => r.now != null);
            const best = priced.length ? priced.reduce((a, b) => (b.now! < a.now! ? b : a)) : null;
            return (
              <tr key={scan.id}>
                <th scope="row">
                  <a href={`${hotelHash(g.key)}/${encodeURIComponent(scan.id)}`}>
                    Any {scan.nights === 1 ? "night" : `${scan.nights} nights`}, {stayRange(scan.from, scan.to)}
                  </a>
                  <span className="muted small">{isOtaSource(scan) ? "Travel sites, any room" : scan.room}</span>
                </th>
                <td>
                  {best ? (
                    <>
                      <span className="muted small">from {fmtShortDay.format(localDate(best.date))}</span> <strong>{priceText(best.now, scan.fx_rate, scan.currency || "INR")}</strong>
                    </>
                  ) : (
                    <span className="muted">Nothing on sale</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </li>
  );
}
