import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FinderData } from "../lib/types";
import { inr, monthName, monthYear, plural } from "../lib/format";
import { useAbouts } from "../lib/about";
import { replaceHash, useKept } from "../lib/history";
import { monthsAhead } from "../lib/months";
import { NO_FILTER, filterHash, filterStays, readFilter, type StayFilter } from "../lib/stays";
import { HotelRow } from "../components/HotelCard";
import { IconFilter } from "../components/Icons";
import { Reorder } from "../components/Motion";
import { Check, Empty, SearchField, Select, ShowMore } from "../components/ui";

const FIRST = 20;
const MORE = 40;
const CAPS = [2000, 3000, 5000, 7500, 10000, 15000, 20000];
const RATINGS = [4.3, 4.5, 4.7];

/** How far down the window the filters, which come right after this mark, stay put. */
const stickAt = (mark: HTMLElement) => parseFloat(getComputedStyle(mark.nextElementSibling!).top) || 0;

/** How many prices were seen, when some are not. */
function counted(seen: number, all: number, month: string, guess: boolean) {
  const what = month === "any" ? "recent price" : `price for ${monthName(month)}`;
  const rest = guess ? "guesses from what each one usually charges" : "our estimates";
  if (!seen) return `None has a reliable ${what} yet, so these are ${rest}`;
  return `${seen.toLocaleString("en-IN")} ${seen === 1 ? "has" : "have"} a ${what}, and ${all - seen === 1 ? `one is ${guess ? "a guess from what it usually charges" : "our estimate"}` : `the rest are ${rest}`}`;
}

export function StaysPage({ data, place, query }: { data: FinderData; place: string | null; query: URLSearchParams }) {
  const [shown, setShown] = useKept("shown", FIRST);
  const [more, setMore] = useState(false); // on phones only place and month show at first
  const months = useMemo(() => monthsAhead(data), [data]);
  const here = data.places.find((p) => p.id === place);
  const filter = useMemo(() => readFilter(query, here?.id ?? null, months), [query, here, months]);
  const about = useAbouts();
  const rows = useMemo(() => filterStays(data, about, filter), [data, filter, filter.search && about]);
  const seen = useMemo(() => rows.filter((r) => r.seen).length, [rows]);
  const places = useMemo(() => new Map(data.places.map((p) => [p.id, p])), [data]);
  const countries = useMemo(() => [...new Set(data.places.map((p) => p.country))], [data]);
  const top = useRef<HTMLDivElement>(null); // just above the filters, so it shows whether they are stuck
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    if (!top.current) return;
    const line = -stickAt(top.current) - 1;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < 200), { rootMargin: `${line}px 0px 0px` });
    io.observe(top.current);
    return () => io.disconnect();
  }, []);
  // A new list is read from its first hotel, with the filters left where they are under the hand.
  const changed = useRef(false);
  useLayoutEffect(() => {
    if (!changed.current) return;
    changed.current = false;
    const above = top.current!.getBoundingClientRect().top - stickAt(top.current!);
    if (above < 0) window.scrollBy(0, above);
  }, [filter]);
  const set = (change: Partial<StayFilter>) => {
    changed.current = true;
    setShown(FIRST);
    replaceHash(filterHash({ ...filter, ...change }));
  };
  const extra = [filter.max != null, filter.rating > 0].filter(Boolean).length; // set, but folded away on phones
  const guess = useMemo(() => rows.some((r) => r.level == null), [rows]); // for some, we don't know how dear the month is
  const list = useRef<HTMLUListElement>(null);
  const filtered = filter.search !== "" || filter.month !== "any" || filter.max != null || filter.rating > 0 || filter.belowUsual;

  return (
    <div className="page">
      <header>
        <h1>{here ? `Hotels in ${here.name}` : "Hotels"}</h1>
        <p className="lede">
          Rated {data.bar.rating.toFixed(1)} or better by at least {data.bar.reviews} guests. Prices are for {data.nights} nights, two people. {here && <a href={`#/place/${here.id}`}>About {here.name}</a>}
        </p>
      </header>

      <section className="results" aria-label="Hotels">
      <SearchField label="Search hotels" placeholder="Hotel or area" value={filter.search} onChange={(search) => set({ search })} />
      <div ref={top} className="stick" />
      <form className={`filters${more ? " open" : ""}${stuck ? " stuck" : ""}`} onSubmit={(e) => e.preventDefault()} aria-label="Filter hotels">
        <Select label="Place" value={here?.id ?? "all"} onChange={(place) => set({ place })}>
          <option value="all">Everywhere</option>
          {countries.map((c) => (
            <optgroup key={c} label={c}>
              {data.places
                .filter((p) => p.country === c)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </optgroup>
          ))}
        </Select>
        <Select label="Month" value={filter.month} onChange={(month) => set({ month })}>
          <option value="any">Cheapest dates</option>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthYear(m)}
            </option>
          ))}
        </Select>
        <button type="button" className="filters-more" aria-expanded={more} aria-controls="more-filters" aria-label={`${more ? "Fewer" : "More"} filters${extra ? `, ${extra} on` : ""}`} onClick={() => setMore(!more)}>
          <IconFilter size={20} />
          {extra > 0 && <span className="filters-on">{extra}</span>}
        </button>
        <div className="fold" id="more-filters">
          <div>
            <Select label="Price a night" value={String(filter.max ?? "")} onChange={(v) => set({ max: v ? Number(v) : null })}>
              <option value="">Any price</option>
              {CAPS.map((c) => (
                <option key={c} value={c}>
                  Up to {inr(c)}
                </option>
              ))}
            </Select>
            <Select label="Guest rating" value={String(filter.rating)} onChange={(v) => set({ rating: Number(v) })}>
              <option value="0">{data.bar.rating.toFixed(1)} and up</option>
              {RATINGS.filter((r) => r > data.bar.rating).map((r) => (
                <option key={r} value={r}>
                  {r} and up
                </option>
              ))}
            </Select>
            <Select label="Order" value={filter.sort} onChange={(sort) => set({ sort: sort as StayFilter["sort"] })}>
              <option value="deal">Best deals first</option>
              <option value="price">Lowest price first</option>
              <option value="rating">Best rated first</option>
              <option value="reviews">Most reviewed first</option>
            </Select>
          </div>
        </div>
      </form>

      <div className="results-head">
        <p className="count" role="status">
          <span>
            {plural(rows.length, "hotel")}
            {filtered && (rows.length === 1 ? " matches" : " match")}
            {rows.length > seen && `. ${counted(seen, rows.length, filter.month, guess)}`}
          </span>
          {filtered && (
            <button type="button" className="link" onClick={() => set({ ...NO_FILTER, place: filter.place, sort: filter.sort })}>
              Clear filters
            </button>
          )}
        </p>
        <Check checked={filter.belowUsual} onChange={(belowUsual) => set({ belowUsual })}>
          Below usual price only
        </Check>
      </div>
      {filter.search && about === null && <p className="small muted">Areas couldn't load, so this looks at names only.</p>}
      {rows.length === 0 ? (
        filter.search && about === undefined ? (
          <Empty title="Still looking">Areas are on their way.</Empty>
        ) : filter.search ? (
          <Empty title={`Nothing found for “${filter.search}”`}>
            {here ? (
              <button type="button" className="link" onClick={() => set({ ...NO_FILTER, search: filter.search, sort: filter.sort })}>
                Search every place
              </button>
            ) : (
              "Try part of the hotel's name, or its area."
            )}
          </Empty>
        ) : (
          <Empty title="No hotel matches">{here && here.priced === 0 ? `We have no prices for ${here.name} yet.` : "Try a higher price, another month or a lower rating."}</Empty>
        )
      ) : (
        <Reorder order={rows.slice(0, shown).map((r) => r.hotel.key).join()} className="hotel-list">
          <ul ref={list}>
            {rows.slice(0, shown).map((r) => (
              <HotelRow key={r.hotel.key} row={r} place={places.get(r.hotel.loc)} nights={data.nights} />
            ))}
          </ul>
        </Reorder>
      )}
      {rows.length > shown && (
        <ShowMore list={list} onMore={() => setShown(shown + MORE)}>
          Show {Math.min(MORE, rows.length - shown)} more hotels
        </ShowMore>
      )}
      </section>
    </div>
  );
}
