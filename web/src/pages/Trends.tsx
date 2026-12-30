import { useMemo } from "react";
import type { FinderData } from "../lib/types";
import { ago, fmtDateYear, inr, localDate, monthShort, plural, shortDay, stretch, todayIso } from "../lib/format";
import { monthsAhead } from "../lib/months";
import { useKept } from "../lib/history";
import { MapLinks } from "../components/MapLinks";
import { Reorder } from "../components/Motion";
import { stayHref } from "../components/HotelCard";
import { Delta, Move, SectionHead, Select, isSteady } from "../components/ui";

const DROPS_SHOWN = 10;
const level = (l: number) => {
  const pct = Math.round((l - 1) * 100);
  return `${pct < 0 ? "−" : pct > 0 ? "+" : ""}${Math.abs(pct)}%`;
};
const tint = (l: number) => (l <= 0.75 ? "t3" : l <= 0.87 ? "t2" : l <= 0.95 ? "t1" : "");

export function TrendsPage({ data }: { data: FinderData }) {
  const [where, setWhere] = useKept("where", "all");
  const [all, setAll] = useKept("all", false);
  const places = data.places.filter((p) => Object.keys(p.months).length > 0);
  const months = useMemo(() => monthsAhead(data).filter((m) => data.places.some((p) => p.months[m])), [data]);
  const names = new Map(data.places.map((p) => [p.id, p]));
  const hotels = new Map(data.hotels.map((h) => [h.key, h]));
  const ahead = data.drops.filter((d) => hotels.has(d.key) && d.check_in > todayIso()); // the data can be a day old
  const drops = ahead.filter((d) => where === "all" || hotels.get(d.key)!.loc === where);
  const dropPlaces = data.places.filter((p) => ahead.some((d) => hotels.get(d.key)!.loc === p.id));
  // Falls first, rises last. Places that hardly moved stay in their usual order between them.
  const size = (pct: number) => (isSteady(pct) ? 0 : pct);
  const moved = places.flatMap((p) => (p.recent ? [{ ...p, recent: p.recent }] : [])).sort((a, b) => size(a.recent.pct) - size(b.recent.pct));
  const w = data.waiting;

  return (
    <div className="page">
      <header>
        <h1>Price trends</h1>
        <p className="lede">
          Worked out from {data.checks.toLocaleString("en-IN")} price checks at {plural(data.hotels.length, "hotel")}. The same stay is always compared with itself, on the same sites, so a sold-out
          room never looks like a rise.
        </p>
      </header>

      <section aria-labelledby="when">
        <SectionHead id="when" title="When each place is cheap" sub="Hotel prices each month against the place's own typical price. Green is cheaper." />
        <div className="scroll">
          <table className="data levels">
            <thead>
              <tr>
                <th scope="col">Place</th>
                <th scope="col" className="num hide-sm">Typical night</th>
                {months.map((m) => (
                  <th key={m} scope="col" className="num">
                    {monthShort(m)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {places.map((p) => (
                <tr key={p.id}>
                  <th scope="row">
                    <a href={`#/place/${p.id}`}>{p.name}</a>
                  </th>
                  <td className="num hide-sm">{inr(p.usual)}</td>
                  {months.map((m) => (
                    <td key={m} className={`num ${p.months[m] ? tint(p.months[m]) : ""}`}>
                      {p.months[m] ? level(p.months[m]) : <span className="muted" aria-label="No prices yet">·</span>}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="drops">
        <SectionHead
          id="drops"
          title="Real drops this week"
          sub="Falls of 10% or more that at least two sites show and that leave the stay below its usual price."
          action={
            dropPlaces.length > 1 && (
              <Select label="Place" hideLabel value={where} onChange={setWhere}>
                <option value="all">Everywhere</option>
                {dropPlaces.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            )
          }
        />
        {drops.length === 0 ? (
          <p className="muted">No hotel has dropped that far in the past week.</p>
        ) : (
          <Reorder order={`${where} ${all}`}>
            <ul className="drops">
              {drops.slice(0, all ? undefined : DROPS_SHOWN).map((d) => {
                const h = hotels.get(d.key)!;
                return (
                  <li key={d.key + d.check_in} data-move={d.key + d.check_in}>
                    <div>
                      <a href={stayHref(h, d.check_in)}>{h.name}</a>
                      <span className="muted small">
                        {names.get(h.loc)?.name}, {plural(data.nights, "night")} from {shortDay(d.check_in)}
                      </span>
                    </div>
                    <MapLinks hotel={h} place={names.get(h.loc)} />
                    <div className="drop-price">
                      <Delta pct={-d.pct} />
                      <strong>{inr(d.price)}</strong>
                      <span className="muted small">
                        was <s>{inr(d.before)}</s>, seen {ago(d.seen)}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Reorder>
        )}
        {drops.length > DROPS_SHOWN && (
          <button type="button" className="btn wide" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${drops.length}`}
          </button>
        )}
      </section>

      {moved.length > 0 && (
        <section aria-labelledby="week">
          <SectionHead id="week" title="What moved" sub="How the price of the same stays has changed." />
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Place</th>
                  <th scope="col" className="num">Past {stretch(moved[0].recent.days)}</th>
                  <th scope="col" className="num">Past {stretch(moved.find((p) => p.month)?.month?.days ?? 28)}</th>
                  <th scope="col" className="num">Stays compared</th>
                </tr>
              </thead>
              <tbody>
                {moved.map((p) => (
                  <tr key={p.id}>
                    <th scope="row">
                      <a href={`#/place/${p.id}`}>{p.name}</a>
                    </th>
                    <td className="num"><Move pct={p.recent.pct} /></td>
                    <td className="num">{p.month ? <Move pct={p.month.pct} /> : <span className="muted">Not yet</span>}</td>
                    <td className="num">{p.recent.stays.toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section aria-labelledby="wait">
        <SectionHead id="wait" title="Book now or wait?" />
        <div className="wait">
          <div className="prose">
            {w.ready ? (
              <p>
                Over {w.windows} separate three-week periods, waiting when a stay was priced above its own past cut the price by {w.saved_pct}% on average.
              </p>
            ) : (
              <>
                <p>
                  <strong>No advice yet.</strong> We will only say “wait” once it has been shown to save money in ten separate three-week periods. So far we have {w.windows}
                  {w.ready_on && <>, and the tenth will be scored around {fmtDateYear.format(localDate(w.ready_on))}</>}.
                </p>
                {w.saved_pct != null && (
                  <p>
                    Early result: across {plural(w.stays, "stay")} priced well above their own past, waiting three weeks {w.saved_pct >= 0 ? "saved" : "cost"} {Math.abs(w.saved_pct)}% on average. That is too little to go on.
                  </p>
                )}
                <p>Until then, book when the price is below the hotel’s usual range, and choose a rate you can cancel.</p>
              </>
            )}
            <div className="progress" role="img" aria-label={`${Math.min(w.windows, w.needed)} of ${w.needed} periods measured`}>
              {Array.from({ length: w.needed }, (_, i) => (
                <span key={i} className={i < w.windows ? "on" : ""} />
              ))}
            </div>
          </div>
          {data.lead.length > 0 && (
            <table className="data">
              <caption>What prices did next, by how far away the stay was</caption>
              <thead>
                <tr>
                  <th scope="col">Days ahead</th>
                  <th scope="col" className="num">Fell 5% or more</th>
                  <th scope="col" className="num">Rose 5% or more</th>
                </tr>
              </thead>
              <tbody>
                {data.lead.map((r) => (
                  <tr key={r.from}>
                    <th scope="row">
                      {r.from} to {r.to}
                      <span className="muted">, over {r.days === 7 ? "a week" : stretch(r.days)}</span>
                    </th>
                    <td className="num">{r.down}%</td>
                    <td className="num">{r.up}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
}
