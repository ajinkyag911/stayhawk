import { useMemo } from "react";
import type { FinderData } from "../lib/types";
import { addDays, ago, fmtDate, fmtShortDay, inr, localDate, monthName, plural, stayRange, todayIso } from "../lib/format";
import { flightsUrl, mapUrl, nearbyUrl } from "../lib/maps";
import { fareEstimate, fareKey, planPlace, visaFor, weatherIn, type PlacePlan, type Trip } from "../lib/plan";
import { isNew } from "../lib/stays";
import { useTrip } from "../lib/trip";
import { usePlace } from "../lib/usePlace";
import { DateChart } from "../components/Charts";
import { HotelTile } from "../components/HotelCard";
import { Out } from "../components/MapLinks";
import { IconCompass, IconFood, IconMap, IconPlane } from "../components/Icons";
import { Delta, Empty, Fact, Facts, SectionHead } from "../components/ui";

const VISA = { none: "Not needed", arrival: "On arrival", evisa: "E-visa", visa: "Needed" };

export function PlacePage({ data, id }: { data: FinderData; id: string }) {
  const place = data.places.find((p) => p.id === id);
  const { trip, overrides } = useTrip();
  const { detail } = usePlace(place?.id);
  const band = useMemo(() => (place?.usual ? Object.entries(detail?.levels ?? {}).map(([d, l]) => ({ d, mid: place.usual! * l })) : []), [detail, place]);
  const best = useMemo(() => (place ? planPlace(data, place, { ...trip, month: "any" }, overrides, todayIso()) : null), [data, place, trip, overrides]);
  const asked = useMemo(() => (place && trip.month !== "any" ? planPlace(data, place, trip, overrides, todayIso()) : null), [data, place, trip, overrides]);
  const plan = asked ?? best;
  if (!place) {
    return (
      <div className="page">
        <Empty title="We don't cover this place">
          <a href="#/">See the places we do</a>
        </Empty>
      </div>
    );
  }
  const costs = data.costs.places[place.id];
  const start = addDays(data.from, 7).slice(0, 7); // skip a month that is all but over
  const months = Array.from({ length: 12 }, (_, i) => addDays(`${start}-01`, i * 30.44 + 5).slice(0, 7)).filter((m, i, all) => all.indexOf(m) === i);
  const cheapest = Object.entries(place.months).sort((a, b) => a[1] - b[1])[0];
  const visa = visaFor(data.costs, place, addDays(data.from, 14));
  const ownFare = overrides.fare[fareKey(trip.from, place, plan?.month ?? start)];
  const fare = ownFare ?? fareEstimate(data.costs, trip.from, place, plan?.month ?? start);
  const city = data.costs.origins.find((o) => o.id === trip.from)?.city;
  const name = `${place.name}, ${place.country}`;
  const top = data.hotels.filter((h) => h.loc === place.id && h.best).slice(0, 8);
  const since = data.hotels.reduce<string | null>((a, h) => (h.loc === place.id && h.since && (!a || h.since < a) ? h.since : a), null);
  const out = plan?.option.date ?? addDays(data.from, 30);
  const totals = new Map(plan?.months.map((m) => [m.month, m.total]));

  return (
    <div className="page">
      <nav className="crumbs" aria-label="You are here">
        <a href="#/">Places</a> <span aria-hidden="true">/</span> {place.country}
      </nav>
      <header>
        <h1>{place.name}</h1>
        <p className="lede">
          {!plan && `We have only just started checking hotels in ${place.name}.`}
          {plan && asked && `${stayDates(asked, trip)} for ${plural(trip.people, "person", "people")} comes to about ${inr(asked.option.total)}, ${against(asked, trip)}. Expect it ${asked.weather.text.toLowerCase()}.`}
          {plan && !asked && best && (
            <>
              {trip.month !== "any" && `No prices for ${monthName(trip.month)} here yet. `}
              {`${monthName(best.month)} looks best: ${best.weather.text.toLowerCase()}, and about ${inr(best.option.total)} in all for ${plural(trip.people, "person", "people")}, ${stayDates(best, trip)}. That is ${against(best, trip)}.`}
            </>
          )}
          {asked && best && best.month !== asked.month && best.score > asked.score && ` ${monthName(best.month)} looks better: ${best.weather.text.toLowerCase()}, about ${inr(best.option.total)}.`}
        </p>
        <div className="map-buttons">
          <Out className="btn" href={mapUrl(name)}>
            <IconMap size={18} /> Google Maps
          </Out>
          <Out className="btn" href={nearbyUrl("things to do", name)}>
            <IconCompass size={18} /> Things to do
          </Out>
          <Out className="btn" href={nearbyUrl("restaurants", name)}>
            <IconFood size={18} /> Restaurants
          </Out>
          {costs && (
            <Out className="btn" href={flightsUrl(trip.from, costs.airport, out, addDays(out, trip.nights))}>
              <IconPlane size={18} /> Live fares
            </Out>
          )}
        </div>
      </header>

      <Facts>
        <Fact label="Typical hotel" note={place.week ? <>Last 7 days: {Math.abs(place.week.pct) < 0.05 ? "no change" : <Delta pct={place.week.pct} />}</> : "a night, two people"}>
          {inr(place.usual)}
        </Fact>
        {fare != null && (
          <Fact label={`Flight from ${city}`} note={ownFare != null ? "return, your figure" : "return, our estimate"}>
            {inr(fare)}
          </Fact>
        )}
        {costs && (
          <Fact label="Daily spending" note="each, careful to comfortable">
            {inr(costs.daily[0])} to {inr(costs.daily[1])}
          </Fact>
        )}
        {visa && (
          <Fact label="Visa, Indian passport" note={visa.fee ? `about ${inr(visa.fee)} each` : "for a short holiday"}>
            {VISA[visa.need]}
          </Fact>
        )}
      </Facts>

      {band.length > 1 && (
        <section aria-labelledby="season">
          <SectionHead
            id="season"
            title="When hotels are cheap"
            sub={
              cheapest && cheapest[1] < 0.97
                ? `${monthName(cheapest[0])} is the cheapest month we have prices for, about ${Math.round((1 - cheapest[1]) * 100)}% below typical.`
                : "Prices stay fairly level across the months we have checked."
            }
          />
          <DateChart
            band={band}
            events={place.events}
            ariaLabel={`Typical hotel price a night in ${place.name} by check-in date`}
            tooltip={(d) => {
              const b = band.find((x) => x.d === d)!;
              const event = place.events.find((e) => e.start <= d && e.end >= d);
              return (
                <>
                  <span>{fmtShortDay.format(localDate(d))}</span>
                  <strong>{inr(Math.round(b.mid / 50) * 50)} a night</strong>
                  {event && <span>{event.name}</span>}
                </>
              );
            }}
          />
          {place.events.length > 0 && (
            <ul className="events">
              {place.events
                .filter((e) => e.end >= data.from)
                .slice(0, 8)
                .map((e) => (
                  <li key={e.name + e.start}>
                    <strong>{e.name}</strong> <span className="muted">{e.start === e.end ? fmtDate.format(localDate(e.start)) : stayRange(e.start, e.end)}</span>
                    {e.level != null && Math.abs(e.level - 1) >= 0.05 && (
                      <span className="muted">
                        , {Math.round(Math.abs(e.level - 1) * 100)}% {e.level > 1 ? "above" : "below"} typical
                      </span>
                    )}
                  </li>
                ))}
            </ul>
          )}
        </section>
      )}

      {costs && (
        <section aria-labelledby="months">
          <SectionHead id="months" title="Month by month" sub="Weather is a ten-year average. Trip totals are for the trip you set on the first page." />
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Weather</th>
                  <th scope="col" className="num hide-sm">Day / night</th>
                  <th scope="col" className="num hide-sm">Rainy days</th>
                  <th scope="col" className="num">Hotel a night</th>
                  <th scope="col" className="num">Your trip</th>
                </tr>
              </thead>
              <tbody>
                {months.map((m) => {
                  const w = weatherIn(costs, m);
                  const level = place.months[m];
                  return (
                    <tr key={m} className={plan?.month === m ? "on" : ""}>
                      <th scope="row">{monthName(m)}</th>
                      <td>{w.text}</td>
                      <td className="num hide-sm">
                        {w.hi}° / {w.lo}°
                      </td>
                      <td className="num hide-sm">{w.wet}</td>
                      <td className="num">{level && place.usual ? <span className={level <= 0.95 ? "save" : ""}>{inr(Math.round((place.usual * level) / 50) * 50)}</span> : <span className="muted">Not yet</span>}</td>
                      <td className="num">{totals.has(m) ? inr(totals.get(m)) : <span className="muted">Not yet</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {visa && visa.need !== "none" && (
        <section aria-labelledby="visa">
          <SectionHead id="visa" title="Visa" />
          <p className="prose">
            {visa.text} {costs?.visa_note} {visa.source && <Out href={visa.source}>{visa.official ? "Official page" : "Source"}</Out>}
          </p>
        </section>
      )}

      {top.length > 0 && (
        <section aria-labelledby="hotels">
          <SectionHead id="hotels" title={`Hotels in ${place.name}`} action={<a className="more" href={`#/stays/${place.id}`}>All {place.priced} hotels</a>} />
          <ul className="tiles">
            {top.map((h) => (
              <HotelTile key={h.key} hotel={h} place={place} nights={data.nights} />
            ))}
          </ul>
        </section>
      )}
      {place.updated && (
        <p className="muted small">
          Hotel prices in {place.name} last checked {ago(place.updated)}.
          {since && isNew(since) && ` We only started on ${fmtDate.format(localDate(since))}, so these are early figures.`}
        </p>
      )}
    </div>
  );
}

const stayDates = ({ option, month }: PlacePlan, trip: Trip) =>
  option.date ? stayRange(option.date, addDays(option.date, trip.nights)) : `${plural(trip.nights, "night")} in ${monthName(month)}`;
const against = ({ left }: PlacePlan, trip: Trip) => (left >= 0 ? `within your budget of ${inr(trip.budget)}` : `${inr(-left)} over your budget of ${inr(trip.budget)}`);
