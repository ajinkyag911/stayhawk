import { useEffect, useMemo, useRef, useState } from "react";
import { replaceHash, useKept } from "../lib/history";
import type { FinderData } from "../lib/types";
import { addDays, inr, monthName, monthYear, plural, stayRange, todayIso } from "../lib/format";
import { flightsUrl, mapUrl, photosUrl } from "../lib/maps";
import { CLOSE, LIMITS, fareKey, holdOrder, monthsCovered, rankPlaces, readTrip, type Choice, type Option, type PlacePlan, type Ranking, type SortBy, type Style, type Trip } from "../lib/plan";
import { ageDays, fewNote, isDeal, saving } from "../lib/stays";
import { useTrip } from "../lib/trip";
import { CostBar, CostKey, CostSources, CostTable } from "../components/Costs";
import { HotelTile, stayHref } from "../components/HotelCard";
import { MapLinks, Out } from "../components/MapLinks";
import { IconAlert, IconChevronDown, IconExternal, IconMap, IconPhoto, IconPlane } from "../components/Icons";
import { MoneyInput, Photo, Rating, SectionHead, Segmented, Select, Stepper } from "../components/ui";

const DEFAULT_SHOWN = 6;

export function TripForm({ data }: { data: FinderData }) {
  const { trip, setTrip } = useTrip();
  const months = useMemo(() => monthsCovered(data), [data]);
  const [open, setOpen] = useState(false); // on phones the rest of the form folds away under one line
  const city = data.costs.origins.find((o) => o.id === trip.from)?.city;
  return (
    <form className={open ? "trip-form open" : "trip-form"} onSubmit={(e) => e.preventDefault()} aria-label="Your trip">
      <MoneyInput className="f-budget" label="Budget for everyone" value={trip.budget} min={LIMITS.budget[0]} max={LIMITS.budget[1]} onChange={(budget) => setTrip({ budget })} />
      <button type="button" className="trip-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>
          {plural(trip.people, "person", "people")}, {plural(trip.nights, "night")} from {city}, {trip.month === "any" ? "any month" : monthYear(trip.month)}
        </span>
        <span className="more">{open ? "Done" : "Change"}</span>
      </button>
      <Select label="Flying from" value={trip.from} onChange={(from) => setTrip({ from })}>
        {data.costs.origins.map((o) => (
          <option key={o.id} value={o.id}>
            {o.city}
          </option>
        ))}
      </Select>
      <Select label="When" value={trip.month} onChange={(month) => setTrip({ month })}>
        <option value="any">Any month</option>
        {months.map((m) => (
          <option key={m} value={m}>
            {monthYear(m)}
          </option>
        ))}
      </Select>
      <Stepper label="Nights" value={trip.nights} min={LIMITS.nights[0]} max={LIMITS.nights[1]} onChange={(nights) => setTrip({ nights })} />
      <Stepper label="People" value={trip.people} min={LIMITS.people[0]} max={LIMITS.people[1]} onChange={(people) => setTrip({ people })} />
      <Select label="Spending" value={trip.style} onChange={(style) => setTrip({ style: style as Style })}>
        <option value="careful">Careful</option>
        <option value="comfortable">Comfortable</option>
      </Select>
    </form>
  );
}

const dates = (o: Option, month: string, nights: number) => (o.date ? stayRange(o.date, addDays(o.date, nights)) : `Any time in ${monthName(month)}`);

function HotelChoice({ o, plan, nights, chosen, onChoose }: { o: Option; plan: PlacePlan; nights: number; chosen: boolean; onChoose: () => void }) {
  return (
    <li className={chosen ? "choice on" : "choice"}>
      <a href={stayHref(o.hotel, o.date ?? plan.month)} tabIndex={-1} aria-hidden="true">
        <Photo src={o.hotel.image} width={300} />
      </a>
      <div>
        <a className="choice-name" href={stayHref(o.hotel, o.date ?? plan.month)}>
          {o.hotel.name}
        </a>
        <p className="small muted">
          <Rating value={o.hotel.rating} /> <span className="sep" /> {inr(Math.round(o.room / nights))} a night <span className="sep" /> {dates(o, plan.month, nights)}
        </p>
        {o.few && !chosen && <p className="small muted">{fewNote(o.few)}</p>}
        <p className="choice-links">
          <MapLinks hotel={o.hotel} place={plan.place} />
          {chosen ? (
            <span className="small muted">In the total</span>
          ) : (
            <button type="button" className="link" onClick={onChoose}>
              Use this hotel
            </button>
          )}
        </p>
      </div>
    </li>
  );
}

interface RowProps {
  data: FinderData;
  plan: PlacePlan;
  trip: Trip;
  open: boolean;
  onToggle: () => void;
  onChoose: (hotel: string) => void;
  onTyping: (on: boolean) => void;
}

function PlaceRow({ data, plan, trip, open, onToggle, onChoose, onTyping }: RowProps) {
  const { place, month, weather, below, option } = plan;
  const left = trip.budget - option.total;
  const airport = data.costs.places[place.id].airport;
  const out = option.date ?? `${month}-10`;
  const id = `costs-${place.id}`;
  return (
    <li
      className={`place-row${open ? " open" : ""}`}
      id={`plan-${place.id}`}
      onFocus={(e) => e.target instanceof HTMLInputElement && onTyping(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onTyping(false)}
    >
      <div className="place-head">
        <a className="place-photo" href={`#/place/${place.id}`} tabIndex={-1} aria-hidden="true">
          <Photo src={option.hotel.image} width={500} />
        </a>
        <div className="place-main">
          <h3>
            <a href={`#/place/${place.id}`}>{place.name}</a> <span className="muted">{place.country}</span>
          </h3>
          <p>
            {dates(option, month, trip.nights)} <span className="sep" /> {weather.text}, {weather.hi}° by day
          </p>
          {below != null && below >= 5 && <p className="save">Hotels about {below}% below their typical price</p>}
          {below != null && below <= -10 && <p className="muted">A dear month: hotels about {-below}% above typical</p>}
          {plan.events.length > 0 && <p className="muted small">During {plan.events.join(" and ")}, so expect crowds</p>}
          {plan.tightVisa && (
            <p className="warn">
              <IconAlert size={16} /> Little time left to get the visa
            </p>
          )}
          <span className="map-links">
            <Out href={mapUrl(`${place.name}, ${place.country}`)} label={`${place.name} in Google Maps`}>
              <IconMap size={16} /> Map
            </Out>
            <Out href={photosUrl(`${place.name} ${place.country} travel`)} label={`Photos of ${place.name}`}>
              <IconPhoto size={16} /> Photos
            </Out>
          </span>
        </div>
        <div className="place-total">
          <strong>{inr(option.total)}</strong>
          <span className={left >= 0 ? "muted" : "over"}>{left >= 0 ? `${inr(left)} to spare` : `${inr(-left)} over`}</span>
        </div>
        <CostBar option={option} budget={trip.budget} />
        <button type="button" className="place-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          {open ? "Hide the costs" : "Costs and hotels"} <IconChevronDown size={16} />
        </button>
      </div>
      {open && (
        <div className="place-body" id={id}>
          <div>
            <h4>What it costs</h4>
            <CostTable data={data} place={place} option={option} trip={trip} month={month} />
            <p className="actions">
              <Out className="btn" href={flightsUrl(trip.from, airport, out, addDays(out, trip.nights))}>
                <IconPlane size={18} /> Check live fares <IconExternal size={14} />
              </Out>
              <a className="btn" href={`#/place/${place.id}`}>
                About {place.name}
              </a>
            </p>
          </div>
          <div>
            <h4>Hotels that suit this trip</h4>
            <ul className="choices">
              {plan.options.map((o) => (
                <HotelChoice key={o.hotel.key} o={o} plan={plan} nights={trip.nights} chosen={o.hotel.key === option.hotel.key} onChoose={() => onChoose(o.hotel.key)} />
              ))}
            </ul>
            <p>
              <a className="more" href={`#/stays/${place.id}`}>
                All {place.priced} hotels in {place.name}
              </a>
            </p>
            {plan.months.length > 1 && (
              <>
                <h4>Same trip in other months</h4>
                <table className="mini">
                  <tbody>
                    {plan.months.map((m) => (
                      <tr key={m.month} className={m.month === month ? "on" : ""}>
                        <th scope="row">{monthYear(m.month)}</th>
                        <td>{inr(m.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

const toQuery = (t: Trip) => new URLSearchParams(Object.entries(t).map(([k, v]) => [k, String(v)])).toString();

export function PlanPage({ data, query }: { data: FinderData; query: URLSearchParams }) {
  const { trip, setTrip, overrides } = useTrip();
  const [sort, setSort] = useKept<SortBy>("sort", "match");
  const [open, setOpen] = useKept<string | null>("open", null);
  const [all, setAll] = useKept("all", false);
  const [picks, setPicks] = useKept<Record<string, Choice>>("picks", {});

  // A shared link carries the trip; afterwards the address follows whatever is on screen.
  const incoming = useRef(query.toString());
  const current = toQuery(trip);
  useEffect(() => {
    let shown = current;
    if (incoming.current) {
      const asked = Object.fromEntries(new URLSearchParams(incoming.current));
      incoming.current = "";
      setTrip(asked);
      shown = toQuery(readTrip({ ...trip, ...asked }, data));
    }
    replaceHash(`#/?${shown}`);
  }, [current]);

  const now = useMemo(() => rankPlaces(data, trip, overrides, todayIso(), sort, picks), [data, trip, overrides, sort, picks]);
  // While someone types a figure into a row, the rows stay where they are: moving one between groups
  // would take the box away mid-number. They settle once the row is left.
  const [typing, setTyping] = useState(false);
  const settled = useRef<Ranking>(now);
  if (!typing) settled.current = now;
  const ranking = typing ? holdOrder(now, settled.current) : now;
  const settle = useRef(0);
  const onTyping = (on: boolean) => {
    window.clearTimeout(settle.current);
    if (on) setTyping(true);
    else settle.current = window.setTimeout(() => setTyping(false), 250); // let the click that left it land first
  };
  useEffect(() => () => window.clearTimeout(settle.current), []);
  // "Undo" takes itself away when pressed, and with it the focus, without the row hearing of it.
  useEffect(() => {
    if (typing && !document.activeElement?.closest(".place-row")) onTyping(false);
  });
  // A hotel chosen or a fare typed belongs to the month it was for, so the place keeps that month.
  const settledOn = (id: string) => {
    const place = data.places.find((x) => x.id === id);
    const { hotel, month } = picks[id] ?? {};
    return hotel != null || (place != null && month != null && overrides.fare[fareKey(trip.from, place, month)] != null);
  };
  const toggle = (p: PlacePlan) => {
    setTyping(false);
    const id = p.place.id;
    const next = { ...picks };
    if (open && !settledOn(open)) next[open] = {};
    // While a row is open its month stays put, whatever fare is typed or hotel chosen.
    if (open !== id) next[id] = { hotel: picks[id]?.hotel, month: p.month };
    setPicks(next);
    setOpen(open === id ? null : id);
  };
  // Choosing a dearer hotel can move the place to another group; keep it in view.
  const follow = useRef<string | null>(null);
  const choose = (p: PlacePlan, hotel: string) => {
    follow.current = p.place.id;
    setTyping(false);
    setPicks({ ...picks, [p.place.id]: { hotel, month: p.month } });
  };
  useEffect(() => {
    if (!follow.current) return;
    const el = document.getElementById(`plan-${follow.current}`);
    follow.current = null;
    if (!el) return;
    el.querySelector<HTMLElement>(".place-toggle")?.focus({ preventScroll: true });
    const { top, bottom } = el.getBoundingClientRect();
    if (bottom < 120 || top > window.innerHeight - 120) el.scrollIntoView({ block: "start" });
  }, [picks]);

  const { fits, close, over, missing } = ranking;
  const shown = all || fits.length <= DEFAULT_SHOWN + 2 ? fits : fits.filter((p, i) => i < DEFAULT_SHOWN || p.place.id === open || picks[p.place.id]?.hotel);
  const far = close.some((p) => p.option.total > trip.budget * CLOSE);
  const city = data.costs.origins.find((o) => o.id === trip.from)?.city;
  const deals = useMemo(() => {
    const seen = new Map<string, number>();
    return data.hotels
      .filter((h) => h.best && isDeal(h.best) && saving(h.best) >= 15 && ageDays(h.best.seen) <= 2)
      .sort((a, b) => b.score - a.score || saving(b.best!) - saving(a.best!))
      .filter((h) => {
        // At most two from one place, so a single town cannot fill the row.
        const n = (seen.get(h.loc) ?? 0) + 1;
        seen.set(h.loc, n);
        return n <= 2;
      })
      .slice(0, 4);
  }, [data]);
  const row = (p: PlacePlan) => <PlaceRow key={p.place.id} data={data} plan={p} trip={trip} open={open === p.place.id} onToggle={() => toggle(p)} onChoose={(hotel) => choose(p, hotel)} onTyping={onTyping} />;

  return (
    <div className="page">
      <header className="plan-head">
        <h1>Where can {inr(trip.budget)} take you?</h1>
        <p className="lede">
          The whole holiday from {city}: flights, a well-rated hotel, visa, food and getting around.
        </p>
        <TripForm data={data} />
      </header>

      <section aria-labelledby="fits">
        <SectionHead
          id="fits"
          title={fits.length ? `${plural(fits.length, "place")} within your budget` : "Nothing fits this budget yet"}
          sub={fits.length ? (sort === "match" ? "Best match weighs the weather, what you'd have left and how cheap hotels are then." : undefined) : close.length || over.length ? "Fewer nights, another month or a slightly higher budget will help. The nearest places are below." : undefined}
          action={
            fits.length > 1 && (
              <Segmented
                label="Order places by"
                value={sort}
                onChange={setSort}
                options={[
                  { value: "match", label: "Best match" },
                  { value: "cost", label: "Lowest cost" },
                  { value: "weather", label: "Best weather" },
                ]}
              />
            )
          }
        />
        {(fits.length > 0 || close.length > 0) && <CostKey />}
        <ol className="places">{shown.map(row)}</ol>
        {fits.length > shown.length && (
          <button type="button" className="btn wide" onClick={() => setAll(true)}>
            Show {fits.length - shown.length} more
          </button>
        )}
      </section>

      {close.length > 0 && (
        <section aria-labelledby="close">
          <SectionHead id="close" title={far ? "Over your budget" : "A little over"} sub={far ? "With the hotels and figures you chose." : "Up to a quarter above your budget."} />
          <ol className="places">{close.map(row)}</ol>
        </section>
      )}

      {over.length > 0 && (
        <section aria-labelledby="over">
          <SectionHead id="over" title="Beyond this budget" />
          <ul className="over-list">
            {over.map((p) => (
              <li key={p.place.id}>
                <a href={`#/place/${p.place.id}`}>{p.place.name}</a>
                <span>from {inr(p.option.total)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {missing.length > 0 && (
        <section aria-labelledby="missing">
          <SectionHead id="missing" title={trip.month === "any" ? "Not priced yet" : `Not priced for ${monthName(trip.month)} yet`} sub="We check a few more dates every day." />
          <ul className="over-list">
            {missing.map((p) => (
              <li key={p.id}>
                <a href={`#/place/${p.id}`}>{p.name}</a>
              </li>
            ))}
          </ul>
        </section>
      )}

      <CostSources data={data} />

      {deals.length > 0 && (
        <section aria-labelledby="deals">
          <SectionHead id="deals" title="Priced below usual right now" sub="Against what each hotel normally charges for the same dates." action={<a className="more" href="#/stays">All hotels</a>} />
          <ul className="tiles">
            {deals.map((h) => (
              <HotelTile key={h.key} hotel={h} place={data.places.find((p) => p.id === h.loc)} nights={data.nights} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
