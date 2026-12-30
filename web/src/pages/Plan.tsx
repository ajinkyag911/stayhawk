import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { replaceHash, useKept } from "../lib/history";
import type { FinderData } from "../lib/types";
import { addDays, inr, monthName, monthYear, plural, stayRange, todayIso } from "../lib/format";
import { useAbout } from "../lib/about";
import { flightsUrl, mapUrl, photosUrl } from "../lib/maps";
import { hotelsIn } from "../lib/months";
import { CLOSE, fareKey, holdOrder, listHotels, rankPlaces, readPicks, readTrip, writePicks, type Choice, type Option, type PlacePlan, type Ranking, type SortBy, type Trip } from "../lib/plan";
import { ageDays, fewNote, isDeal, saving, usualText } from "../lib/stays";
import { useTrip } from "../lib/trip";
import { CostBar, CostSources, CostTable } from "../components/Costs";
import { HotelTile, stayHref } from "../components/HotelCard";
import { MapLinks, Out } from "../components/MapLinks";
import { IconAlert, IconChevronDown, IconExternal, IconMap, IconPhoto, IconPlane } from "../components/Icons";
import { Amount, Reorder, Reveal } from "../components/Motion";
import { PlanHead } from "../components/TripForm";
import { Photo, Rating, SectionHead, Segmented, ShowMore } from "../components/ui";

/** What each order means. One line each, so choosing another doesn't shift the list. */
const ORDERED: Record<SortBy, string> = {
  match: "Best match weighs the weather, what you'd have left and how cheap hotels are then.",
  cost: "The cheapest whole trip first, with everything counted.",
  weather: "The most pleasant weather first.",
};
const DEFAULT_SHOWN = 6;

const dates = (o: Option, month: string, nights: number) => (o.date ? stayRange(o.date, addDays(o.date, nights)) : `Any time in ${monthName(month)}`);

function HotelChoice({ o, plan, trip, chosen, onChoose }: { o: Option; plan: PlacePlan; trip: Trip; chosen: boolean; onChoose: () => void }) {
  const { place, month } = plan;
  const { image } = useAbout(o.hotel.key);
  const nightly = o.room / trip.nights;
  const over = o.total - trip.budget;
  return (
    <li className={chosen ? "choice on" : "choice"}>
      <a href={stayHref(o.hotel, o.date ?? month)} tabIndex={-1} aria-hidden="true">
        <Photo src={image} width={300} />
      </a>
      <div>
        <a className="choice-name" href={stayHref(o.hotel, o.date ?? month)}>
          {o.hotel.name}
        </a>
        <p className="small muted">
          <Rating value={o.hotel.rating} /> <span className="sep" /> {o.seen ? inr(Math.round(nightly)) : `about ${inr(Math.round(nightly / 50) * 50)}`} a night <span className="sep" /> {dates(o, month, trip.nights)}
        </p>
        {!o.seen && (
          <p className="small muted">
            {plan.rough ? "Our guess" : "Our estimate"}. {usualText(o.hotel, place.months[month])}.
          </p>
        )}
        {o.few && !chosen && <p className="small muted">{fewNote(o.few)}</p>}
        <p className="small">
          {inr(o.total)} for the whole trip{over > 0 && <span className="muted">, {inr(over)} over your budget</span>}
        </p>
        <p className="choice-links">
          <MapLinks hotel={o.hotel} place={place} />
          {chosen ? (
            <span className="small muted appear">In the total</span>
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

/** A place's list of hotels, opened past the first few. */
interface Opened {
  shown: number;
  /** The hotel that stood first when it was opened. It keeps its spot while others are tried. */
  first?: string;
}

const STEPS = [10, 25, 50];
const nextStep = (shown: number) => STEPS.find((n) => n > shown) ?? shown + 50;

/** The hotels to choose from: three that suit the trip, and as many more as someone asks for. */
function HotelChoices({ data, plan, trip, opened, onOpened, onChoose }: Pick<RowProps, "data" | "plan" | "trip" | "opened" | "onOpened" | "onChoose">) {
  const { place, month, option } = plan;
  const { overrides } = useTrip();
  const head = useRef<HTMLHeadingElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(() => (opened ? listHotels(data, { place, month }, trip, overrides, opened.first) : null), [data, place, month, trip, overrides, opened]);
  const some = useMemo(() => all?.first(opened!.shown) ?? plan.options, [all, opened, plan]);
  const chosen = option.hotel.key;
  // The hotel in the total is always in sight, even when a new trip has moved it far down the list.
  const shown = some.some((o) => o.hotel.key === chosen) ? some : [option, ...some];
  const more = () => onOpened({ first: opened ? opened.first : plan.options[0].hotel.key, shown: nextStep(opened?.shown ?? plan.options.length) });
  const fewer = () => {
    flushSync(() => onOpened(null));
    // The rows under the reader are gone, and so is the button. Go back to the list and its other button.
    if (head.current!.getBoundingClientRect().top < 80) head.current!.scrollIntoView();
    list.current!.nextElementSibling?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  };
  return (
    <>
      <h4 ref={head}>Hotels that suit this trip</h4>
      <p className="small muted choices-count" role="status">
        {fitting(plan)}
        {opened && `, ${!plan.within ? "cheapest first" : `best matches first${plan.within < plan.hotels ? " and the rest from the cheapest up" : ""}`}`}.
        {plan.rough && ` Few have a price for ${monthName(month)} yet, and a busy month can cost far more than our guesses.`}
      </p>
      <ul className="choices" ref={list}>
        {shown.map((o) => (
          <HotelChoice key={o.hotel.key} o={o} plan={plan} trip={trip} chosen={o.hotel.key === chosen} onChoose={() => onChoose(o.hotel.key)} />
        ))}
      </ul>
      <div className="choices-more">
        {plan.hotels > some.length && (
          <ShowMore list={list} className="btn" onMore={more}>
            Show more hotels
          </ShowMore>
        )}
        {opened && (
          <button type="button" className="link" onClick={fewer}>
            Show fewer
          </button>
        )}
        <a className="more" href={`#/stays/${place.id}`}>
          All {plural(hotelsIn(data, place.id).length, "hotel")} in {place.name}
        </a>
      </div>
    </>
  );
}

const fitting = ({ hotels, within }: PlacePlan) =>
  hotels === 1 ? `One hotel to choose from${within ? "" : ", over your budget"}` : within === hotels ? `All ${hotels} hotels fit your budget` : within ? `${within} of ${plural(hotels, "hotel")} fit${within === 1 ? "s" : ""} your budget` : `None of ${plural(hotels, "hotel")} fits your budget`;

interface RowProps {
  data: FinderData;
  plan: PlacePlan;
  trip: Trip;
  open: boolean;
  opened: Opened | null;
  onOpened: (o: Opened | null) => void;
  onToggle: () => void;
  onChoose: (hotel: string) => void;
  onTyping: (on: boolean) => void;
}

function PlaceRow({ data, plan, trip, open, opened, onOpened, onToggle, onChoose, onTyping }: RowProps) {
  const { place, month, weather, below, option } = plan;
  const left = trip.budget - option.total;
  const airport = data.costs.places[place.id].airport;
  const { image } = useAbout(option.hotel.key);
  const out = option.date ?? `${month}-10`;
  const id = `costs-${place.id}`;
  // The empty parts of a row open it as well; links and buttons in it keep their own jobs.
  const onRow = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as Element).closest("a, button") || getSelection()?.toString()) return;
    onToggle();
  };
  return (
    <li
      className={`place-row${open ? " open" : ""}`}
      id={`plan-${place.id}`}
      data-move={place.id}
      onKeyDown={(e) => e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.blur()} // the figure is done, so the row may settle
      onFocus={(e) => e.target instanceof HTMLInputElement && onTyping(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && onTyping(false)}
    >
      <div className="place-head" onClick={onRow}>
        <a className="place-photo" href={`#/place/${place.id}`} tabIndex={-1} aria-hidden="true">
          <Photo src={image} width={500} />
        </a>
        <div className="place-main">
          <h3>
            <a href={`#/place/${place.id}`}>{place.name}</a> {place.country !== place.name && <span className="muted">{place.country}</span>}
          </h3>
          <p>
            {dates(option, month, trip.nights)} <span className="sep" /> {weather.text}, {weather.hi}° by day
          </p>
          {below != null && below >= 5 && <p className="save">Hotels about {below}% below their typical price</p>}
          {below != null && below <= -10 && <p className="muted">A dear month: hotels about {-below}% above typical</p>}
          {!option.seen && <p className="muted small">Hotel price {plan.rough ? "guessed from its usual rate" : "estimated"}, as we have no reliable one for {monthName(month)} yet</p>}
          {plan.events.length > 0 && <p className="muted small">During {plan.events.join(" and ")}, so expect crowds or closures</p>}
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
          <strong>
            <Amount value={option.total} />
          </strong>
          <span className={left >= 0 ? "muted" : "over"}>{left >= 0 ? `${inr(left)} to spare` : `${inr(-left)} over`}</span>
        </div>
        <CostBar option={option} budget={trip.budget} />
        <button type="button" className="place-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
          {open ? "Hide the costs" : "Costs and hotels"} <IconChevronDown size={16} />
        </button>
      </div>
      <Reveal open={open} id={id}>
        {() => (
          <div className="place-body">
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
              <HotelChoices data={data} plan={plan} trip={trip} opened={opened} onOpened={onOpened} onChoose={onChoose} />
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
      </Reveal>
    </li>
  );
}

/** Distance from the top of the page, leaving out any movement still under way. */
const pageTop = (el: HTMLElement | null): number => (el ? el.offsetTop + pageTop(el.offsetParent as HTMLElement | null) : 0);

const toQuery = (t: Trip, picks: Record<string, Choice>) => new URLSearchParams([...Object.entries(t).map(([k, v]) => [k, String(v)]), ...writePicks(picks).map((h) => ["hotel", h])]).toString();

export function PlanPage({ data, query }: { data: FinderData; query: URLSearchParams }) {
  const { trip, setTrip, overrides } = useTrip();
  const [sort, setSort] = useKept<SortBy>("sort", "match");
  const shared = useMemo(() => readPicks(data, query.getAll("hotel")), []);
  const gone = useMemo(() => query.getAll("hotel").filter((h) => h && !Object.keys(readPicks(data, [h])).length).length, []);
  const [open, setOpen] = useKept<string[]>("opened", Object.keys(shared));
  const [all, setAll] = useKept("all", false);
  const [picks, setPicks] = useKept<Record<string, Choice>>("picks", shared);
  const [hotels, setHotels] = useKept<Record<string, Opened | null>>("hotels", {});

  // A shared link carries the trip and the hotels chosen for it; afterwards the address follows whatever is on screen.
  const incoming = useRef(query.toString());
  const current = toQuery(trip, picks);
  useEffect(() => {
    let shown = current;
    if (incoming.current) {
      const asked = Object.fromEntries(new URLSearchParams(incoming.current));
      incoming.current = "";
      setTrip(asked);
      shown = toQuery(readTrip({ ...trip, ...asked }, data), picks);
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
    // While a row is open its month stays put, whatever fare is typed or hotel chosen.
    if (!open.includes(id)) next[id] = { hotel: picks[id]?.hotel, month: p.month };
    else if (!settledOn(id)) next[id] = {};
    setPicks(next);
    setHotels({ ...hotels, [id]: null });
    setOpen(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);
  };
  // Choosing a hotel can move the place up or down the list, or to another group; keep it in view.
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
    el.querySelector<HTMLElement>(".choice.on .choice-name")?.focus({ preventScroll: true }); // its button went when pressed
    const top = pageTop(el) - window.scrollY; // where it is going, not where it is sliding from
    const bottom = top + el.offsetHeight;
    if (bottom < 120 || top > window.innerHeight - 120) el.scrollIntoView({ block: "start" });
  }, [picks]);

  const { fits, close, over, missing } = ranking;
  const shown = all || fits.length <= DEFAULT_SHOWN + 2 ? fits : fits.filter((p, i) => i < DEFAULT_SHOWN || open.includes(p.place.id) || picks[p.place.id]?.hotel);
  const guessed = fits.some((p) => p.rough && !p.option.seen);
  const far = close.some((p) => p.option.total > trip.budget * CLOSE);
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
  const row = (p: PlacePlan) => <PlaceRow key={p.place.id} data={data} plan={p} trip={trip} open={open.includes(p.place.id)} opened={hotels[p.place.id] ?? null} onOpened={(o) => setHotels({ ...hotels, [p.place.id]: o })} onToggle={() => toggle(p)} onChoose={(hotel) => choose(p, hotel)} onTyping={onTyping} />;

  return (
    <div className="page">
      <PlanHead data={data} picks={picks} />
      {gone > 0 && (
        <p className="warn">
          <IconAlert size={16} /> {gone === 1 ? "A hotel in this link is gone, so we show another." : `${gone} hotels in this link are gone, so we show others.`}
        </p>
      )}

      <Reorder order={[shown, close].map((g) => g.map((p) => p.place.id).join()).join("|")} hold={() => follow.current}>
        <section aria-labelledby="fits">
          <SectionHead
            id="fits"
            title={fits.length ? `${plural(fits.length, "place")} within your budget` : "Nothing fits this budget yet"}
            sub={fits.length ? (guessed ? `Few hotels have prices for ${monthYear(trip.month)} yet, so most of these are guesses from what each one usually charges. High season can cost much more.` : ORDERED[sort]) : close.length || over.length ? "Fewer nights, another month or a slightly higher budget will help. The nearest places are below." : undefined}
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
      </Reorder>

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
