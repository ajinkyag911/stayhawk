import { useMemo } from "react";
import type { FinderData, FinderHotel, Stay } from "../lib/types";
import { addDays, ago, fmtDate, fmtShortDay, inr, isoDay, localDate, monthName, plural, stayRange } from "../lib/format";
import { replaceHash } from "../lib/history";
import { useRefresh } from "../lib/motion";
import { HAS_WATCHLIST, trackUrl } from "../lib/data";
import { priceOption, priceTrip, usualRange } from "../lib/plan";
import { isDeal, isLow, isNew, moveText, noReliablePrice, perNight, siteNotes, trustText, verdict, where } from "../lib/stays";
import { useTrip } from "../lib/trip";
import { usePlace } from "../lib/usePlace";
import { DateChart, PriceCalendar, RangeBar, type CalendarDay } from "../components/Charts";
import { CostTable } from "../components/Costs";
import { HotelTile, stayHref } from "../components/HotelCard";
import { MapButtons, Out } from "../components/MapLinks";
import { IconExternal } from "../components/Icons";
import { Empty, Photo, Rating, SectionHead } from "../components/ui";

const ROUGH = "That is a rough guess, as we have checked few hotels around these dates.";

function DayPrices({ stay, day, nights, usual, thin }: { stay: Stay | undefined; day: string; nights: number; usual: { mid: number; lo: number; hi: number } | null; thin: boolean }) {
  const sites = Object.entries(stay?.sites ?? {}).sort((a, b) => a[1] - b[1]);
  const moves = stay?.moves ?? [];
  const low = stay?.p != null && !stay.few && !thin && isLow(stay.p, usual);
  const usually = usual && (
    <>
      This stay usually costs about <strong>{inr(Math.round(usual.mid / 100) * 100)}</strong>.{thin && ` ${ROUGH}`}
    </>
  );
  return (
    <aside className="day" aria-live="polite" ref={useRefresh<HTMLElement>(day)}>
      <h3>
        {fmtShortDay.format(localDate(day))} to {fmtShortDay.format(localDate(addDays(day, nights)))}
      </h3>
      {stay?.p != null ? (
        <>
          <p className="day-price">
            <strong className={low ? "save" : undefined}>{inr(stay.p)}</strong> <span className="muted">{inr(perNight(stay.p, nights))} a night</span>
          </p>
          {usual && <RangeBar price={stay.p} lo={usual.lo} hi={usual.hi} save={low} />}
          {usual && <p className="small muted">The shaded part is the usual range for these dates.{thin && ` ${ROUGH}`}</p>}
          <table className="mini">
            <caption>Total by site, checked {ago(stay.seen)}</caption>
            <tbody>
              {sites.map(([site, total]) => (
                <tr key={site} className={site === stay.site ? "on" : ""}>
                  <th scope="row">{site}</th>
                  <td>{inr(total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {siteNotes(stay).map((note) => (
            <p key={note} className="small muted">
              {note}
            </p>
          ))}
          {moves.length > 0 && (
            <table className="mini">
              <caption>Change since the check before, on the sites listed both times</caption>
              <tbody>
                {moves.slice(-6).map(([when, pct]) => (
                  <tr key={when}>
                    <th scope="row">{fmtDate.format(localDate(when))}</th>
                    <td>{moveText(pct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      ) : noReliablePrice(stay) ? (
        <>
          <p>No reliable price for these dates.</p>
          <p className="small muted">
            Checked {ago(stay!.seen)}, the sites asked {inr(Math.min(...Object.values(stay!.dummies!)))} or more. That is far above what this hotel charges, so it is probably not selling these dates yet.
          </p>
          {usually && <p>{usually}</p>}
        </>
      ) : stay ? (
        <p>Nothing was on sale for these dates {ago(stay.seen)}.</p>
      ) : (
        <p>Not checked lately. {usually}</p>
      )}
    </aside>
  );
}

/** `when` is a check-in date or a month, from the address. */
export function StayPage({ data, hotelKey, when }: { data: FinderData; hotelKey: string; when?: string }) {
  const hotel = data.hotels.find((h) => h.key === hotelKey);
  if (!hotel) {
    return (
      <div className="page">
        <Empty title="We no longer follow this hotel">
          <a href="#/stays">See all hotels</a>
        </Empty>
      </div>
    );
  }
  return <HotelView data={data} hotel={hotel} when={when} />;
}

const FAR = 400;
/** A real date we could have a price for: not past, not years away, not 31 February. */
const usable = (day: string, from: string) => day.length === 10 && isoDay(localDate(day)) === day && day >= from && day <= addDays(from, FAR);

function HotelView({ data, hotel, when }: { data: FinderData; hotel: FinderHotel; when?: string }) {
  const place = data.places.find((p) => p.id === hotel.loc)!;
  const { trip, overrides } = useTrip();
  const { detail, failed } = usePlace(place.id);
  const best = hotel.best;
  // The address holds the day being looked at, so a reload or a shared link shows the same thing.
  const day = when && usable(when, data.from) ? when : null;
  const inMonth = !day && when && hotel.months[when] ? when : null;
  const picked = day ?? (inMonth ? hotel.months[inMonth][1] : (best?.d ?? null));
  const month = picked?.slice(0, 7) ?? inMonth ?? data.from.slice(0, 7);
  const setPicked = (d: string) => replaceHash(stayHref(hotel, d));
  const v = best && verdict(best);
  const full = detail?.hotels[hotel.key];
  const range = detail?.range ?? [0, 0];

  const { days, band, points, stays } = useMemo(() => {
    const stays = new Map((full?.stays ?? []).map((s) => [s.d, s]));
    const days = new Map<string, CalendarDay>();
    const band: { d: string; mid: number; lo: number; hi: number }[] = [];
    for (const [d, level] of Object.entries(detail?.levels ?? {})) {
      const u = usualRange(full?.level ?? null, full?.spread ?? null, level, detail!.range);
      if (!u) continue;
      band.push({ d, ...u });
      days.set(d, { usual: u.mid });
    }
    const usual = new Map(band.map((b) => [b.d, b]));
    const thin = new Set(detail?.thin);
    const low = (s: Stay) => s.p != null && !s.few && !thin.has(s.d) && isLow(s.p, usual.get(s.d) ?? null);
    for (const s of stays.values()) days.set(s.d, { ...days.get(s.d), price: s.p, low: low(s), unreliable: noReliablePrice(s) });
    const points = [...stays.values()].flatMap((s) => (s.p != null ? [{ d: s.d, value: s.p, low: low(s), best: s.d === hotel.best?.d }] : []));
    return { days, band, points, stays };
  }, [detail, full, hotel]);
  const last = [...days.keys()].sort().pop() ?? data.to;
  const usualOn = (d: string) => usualRange(full?.level ?? null, full?.spread ?? null, detail?.levels[d], range as [number, number]);

  // The trip follows the picked day: its checked price, or else what the stay usually costs then.
  const cost = (() => {
    if (!picked) return priceOption(data, place, hotel, trip, month, overrides);
    const stay = stays.get(picked);
    if (stay && stay.p == null) return null; // nothing on sale, or no price to believe
    const cheapest = hotel.months[month];
    const known = stay ?? (picked === best?.d ? best : picked === cheapest?.[1] ? { p: cheapest[0], few: cheapest[3] } : null);
    const price = known?.p ?? null;
    const standard = price ?? usualOn(picked)?.mid;
    return standard ? priceTrip(data, place, hotel, trip, month, { standard, date: picked, seen: price != null, few: known?.few }, overrides) : null;
  })();
  const gap = (h: FinderHotel) => Math.abs(Math.log((h.usual ?? 0) / (hotel.usual ?? 1)));
  const similar = data.hotels
    .filter((h) => h.loc === hotel.loc && h.key !== hotel.key && h.best && h.usual)
    .sort((x, y) => gap(x) - gap(y))
    .slice(0, 4);

  return (
    <div className="page">
      <nav className="crumbs" aria-label="You are here">
        <a href="#/stays">Hotels</a> <span aria-hidden="true">/</span> <a href={`#/stays/${place.id}`}>{place.name}</a>
      </nav>
      <header className="stay-head">
        <Photo src={hotel.image} width={1200} alt={`${hotel.name}`} eager />
        <div>
          <h1>{hotel.name}</h1>
          <p className="meta">
            {hotel.type} in {where(hotel, place)} <span className="sep" /> <Rating value={hotel.rating} count={hotel.reviews} />
          </p>
          {best && v ? (
            <div className="best">
              <p className="best-price">
                <strong>{inr(perNight(best.p, data.nights))}</strong> a night
              </p>
              <p>
                {inr(best.p)} for {plural(data.nights, "night")} from {fmtShortDay.format(localDate(best.d))}, found on {best.site}
              </p>
              <p className={v.save ? "save" : "muted"}>{v.text}</p>
              <p className="small muted">
                {trustText(best)}. Checked {ago(best.seen)}, for two people, usually before taxes.
                {isDeal(best) && best.label === "great" && " Prices this far below usual last a few days about half the time, so don’t count on it staying."}
              </p>
              {isNew(hotel.since) && (
                <p className="small muted">We have only followed this hotel since {fmtDate.format(localDate(hotel.since!))}, so its usual price is a first estimate from its other dates.</p>
              )}
            </div>
          ) : (
            <p className="muted">No recent price for this hotel.</p>
          )}
          <p className="actions">
            <Out className="btn btn-primary" href={hotel.url}>
              Compare on TripAdvisor <IconExternal size={15} />
            </Out>
          </p>
        </div>
      </header>
      <MapButtons hotel={hotel} place={place} airport={data.costs.places[place.id]?.airport} />

      <section aria-labelledby="dates">
        <SectionHead id="dates" title="Prices by check-in date" sub={`Total for ${plural(data.nights, "night")}, two people. Pick a day to compare sites.`} />
        {failed ? (
          <Empty title="Couldn't load the dates">Check your connection and open the page again.</Empty>
        ) : !detail ? (
          <div className="skeleton dates-wait" />
        ) : days.size === 0 ? (
          <Empty title="No prices yet">This hotel was added recently. Its first prices arrive with the next daily check.</Empty>
        ) : (
          <div className="dates">
            <div>
              <PriceCalendar from={data.from} to={last} days={days} selected={picked} onPick={setPicked} />
              {band.length > 1 && (
                <section aria-labelledby="season">
                  <h3 id="season">Against its usual price</h3>
                  <p>Dots are checked prices, green when below the usual range, unless only a few sites have that price. The shaded range holds about eight prices in ten.</p>
                  <DateChart
                    band={band}
                    points={points}
                    events={place.events}
                    selected={picked}
                    onPick={setPicked}
                    ariaLabel={`Prices at ${hotel.name} by check-in date against the usual range`}
                    tooltip={(d) => {
                      const u = usualOn(d);
                      const s = stays.get(d);
                      const event = place.events.find((e) => e.start <= d && e.end >= d);
                      return (
                        <>
                          <span>{fmtShortDay.format(localDate(d))}</span>
                          {s?.p != null && <strong>{inr(s.p)}</strong>}
                          {noReliablePrice(s) && <span>No reliable price</span>}
                          {u && (
                            <span>
                              Usually {inr(Math.round(u.lo / 100) * 100)} to {inr(Math.round(u.hi / 100) * 100)}
                            </span>
                          )}
                          {event && <span>{event.name}</span>}
                        </>
                      );
                    }}
                  />
                </section>
              )}
            </div>
            {picked && <DayPrices stay={stays.get(picked)} day={picked} nights={data.nights} usual={usualOn(picked)} thin={detail.thin?.includes(picked) ?? false} />}
          </div>
        )}
      </section>

      {cost && (
        <section aria-labelledby="trip">
          <SectionHead
            id="trip"
            title="A trip here"
            sub={
              <>
                {cost.date ? stayRange(cost.date, addDays(cost.date, trip.nights)) : `Any time in ${monthName(month)}`}
                {picked && days.size > 0 ? ", from the day picked above. " : ". "}
                <a href="#/">Change the trip</a>
              </>
            }
          />
          <CostTable data={data} place={place} option={cost} trip={trip} month={month} />
        </section>
      )}

      {similar.length > 0 && (
        <section aria-labelledby="similar">
          <SectionHead id="similar" title={`Others in ${place.name} at a similar price`} />
          <ul className="tiles">
            {similar.map((h) => (
              <HotelTile key={h.key} hotel={h} place={place} nights={data.nights} />
            ))}
          </ul>
        </section>
      )}

      {HAS_WATCHLIST && (
        <p className="muted small">
          Run this site yourself?{" "}
          <Out href={trackUrl({ key: hotel.key, name: hotel.name, url: hotel.url, location: hotel.loc }, data.nights)}>Add this hotel to the watchlist</Out> through GitHub to have it checked several
          times a day.
        </p>
      )}
    </div>
  );
}
