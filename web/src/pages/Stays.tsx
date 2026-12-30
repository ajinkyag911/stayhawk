import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FinderData } from "../lib/types";
import { monthYear, plural } from "../lib/format";
import { replaceHash, useKept } from "../lib/history";
import { monthsAhead, monthsCovered } from "../lib/plan";
import { NO_FILTER, filterHash, filterStays, readFilter, type StayFilter } from "../lib/stays";
import { HotelRow } from "../components/HotelCard";
import { IconFilter } from "../components/Icons";
import { Reorder } from "../components/Motion";
import { Check, Empty, Select } from "../components/ui";

const STEP = 20;
const CAPS = [3000, 5000, 7500, 10000, 15000, 20000];

/** How far down the window the filters, which come right after this mark, stay put. */
const stickAt = (mark: HTMLElement) => parseFloat(getComputedStyle(mark.nextElementSibling!).top) || 0;

export function StaysPage({ data, place, query }: { data: FinderData; place: string | null; query: URLSearchParams }) {
  const [shown, setShown] = useKept("shown", STEP);
  const [more, setMore] = useState(false); // on phones only place and month show at first
  const months = useMemo(() => monthsAhead(data), [data]);
  const here = data.places.find((p) => p.id === place);
  const filter = useMemo(() => readFilter(query, here?.id ?? null, months), [query, here, months]);
  const rows = useMemo(() => filterStays(data.hotels, filter, data.nights), [data, filter]);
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
    setShown(STEP);
    replaceHash(filterHash({ ...filter, ...change }));
  };
  const extra = [filter.max != null, filter.rating > 0].filter(Boolean).length; // set, but folded away on phones
  const early = filter.month !== "any" && !monthsCovered(data).includes(filter.month); // most hotels have no price that far off
  const filtered = filter.month !== "any" || filter.max != null || filter.rating > 0 || filter.belowUsual;

  return (
    <div className="page">
      <header>
        <h1>{here ? `Hotels in ${here.name}` : "Hotels"}</h1>
        <p className="lede">
          Rated 4.3 or better by at least 200 guests. Prices are for {data.nights} nights, two people. {here && <a href={`#/place/${here.id}`}>About {here.name}</a>}
        </p>
      </header>

      <section className="results" aria-label="Hotels">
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
                  Up to ₹{c.toLocaleString("en-IN")}
                </option>
              ))}
            </Select>
            <Select label="Guest rating" value={String(filter.rating)} onChange={(v) => set({ rating: Number(v) })}>
              <option value="0">4.3 and up</option>
              <option value="4.5">4.5 and up</option>
              <option value="4.7">4.7 and up</option>
            </Select>
            <Select label="Order" value={filter.sort} onChange={(sort) => set({ sort: sort as StayFilter["sort"] })}>
              <option value="deal">Best deals first</option>
              <option value="price">Lowest price first</option>
              <option value="rating">Best rated first</option>
            </Select>
          </div>
        </div>
      </form>

      <div className="results-head">
        <p className="count" role="status">
          {plural(rows.length, "hotel")}
          {early && rows.length > 0 && ` for ${monthYear(filter.month)} so far, with more added every day`}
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
      {rows.length === 0 ? (
        <Empty title="No hotel matches">{here && here.priced === 0 ? `We have no prices for ${here.name} yet.` : early ? `Few hotels have prices for ${monthYear(filter.month)} yet. We check more dates every day.` : "Try a higher price, another month or a lower rating."}</Empty>
      ) : (
        <Reorder order={rows.slice(0, shown).map((r) => r.hotel.key).join()} className="hotel-list">
          <ul>
            {rows.slice(0, shown).map((r) => (
              <HotelRow key={r.hotel.key} row={r} place={places.get(r.hotel.loc)} nights={data.nights} />
            ))}
          </ul>
        </Reorder>
      )}
      {rows.length > shown && (
        <button type="button" className="btn wide" onClick={() => setShown(shown + STEP)}>
          Show more hotels
        </button>
      )}
      </section>
    </div>
  );
}
