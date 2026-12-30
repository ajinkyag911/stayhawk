import { useEffect, useMemo, useRef } from "react";
import type { Scan, ScanRow } from "../lib/types";
import { isOtaSource, priceText, scanRows, toInr } from "../lib/data";
import { ago, basisLabel, fmtDateTime, fmtShortDay, guestsLabel, inr, inrCompact, localDate, median, money, nightsLabel, pctChange, stayRange } from "../lib/format";
import { cameBack, useKept } from "../lib/history";
import { useRefresh } from "../lib/motion";
import { usePref } from "../lib/hooks";
import { LineChart, PriceCalendar, Sparkline, StepChart, type CalendarDay } from "./Charts";
import { IconCalendar, IconChevronDown, IconExternal, IconList } from "./Icons";
import { Out } from "./MapLinks";
import { inRange, type Range } from "./StayCard";
import { Check, Delta, Fact, Facts, Segmented, Select, Tag } from "./ui";

type Sort = "date" | "price" | "drop" | "recent";
const SORTS: Record<Sort, (a: ScanRow, b: ScanRow) => number> = {
  date: (a, b) => a.date.localeCompare(b.date),
  price: (a, b) => (a.now ?? Infinity) - (b.now ?? Infinity) || a.date.localeCompare(b.date),
  drop: (a, b) => (a.pct ?? Infinity) - (b.pct ?? Infinity) || a.date.localeCompare(b.date),
  recent: (a, b) => (b.changedAt ?? -Infinity) - (a.changedAt ?? -Infinity) || a.date.localeCompare(b.date),
};

const PREFS = { view: "calendar" as "list" | "calendar", sort: "date" as Sort, changedOnly: false, hideSoldOut: false };

function DateDetail({ scan, row, range }: { scan: Scan; row: ScanRow; range: Range }) {
  const rate = scan.fx_rate;
  const cur = scan.currency || "INR";
  const fmt = (v: number) => inrCompact(toInr(v, rate) ?? v);
  const t1 = Date.now();
  const first = row.h[0]?.time ?? t1;
  const t0 = range === "all" ? first : Math.max(first, t1 - Number(range) * 86400e3);
  const changes = row.h
    .map((x, i) => ({ ...x, prev: i ? row.h[i - 1].v : undefined }))
    .slice(1)
    .reverse();
  return (
    <div className="date-detail appear" ref={useRefresh<HTMLDivElement>(row.date)}>
      <p className="date-now">
        <span>
          {fmtShortDay.format(localDate(row.date))}, {nightsLabel(scan.nights)}
        </span>
        <strong>{priceText(row.now, rate, cur)}</strong>
        {row.p.plan && <span className="muted">{row.p.plan}</span>}
        {row.p.promo && <Tag>{row.p.promo}</Tag>}
      </p>
      <StepChart h={row.h} t0={t0} t1={t1} format={fmt} />
      {changes.length > 0 ? (
        <table className="mini">
          <caption>Every change for this date</caption>
          <tbody>
            {changes.map((c, i) => (
              <tr key={i}>
                <th scope="row">{fmtDateTime.format(new Date(c.t))}</th>
                <td>
                  <Delta pct={pctChange(c.prev, c.v)} /> {c.v == null ? "Sold out" : priceText(c.v, rate, cur)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="muted small">The same price since we first saw it, {fmtDateTime.format(new Date(row.h[0].t))}.</p>
      )}
    </div>
  );
}

/** Every upcoming check-in date at one watched hotel, as a calendar or a list. */
export function ScanCard({ scan, range, focusDate }: { scan: Scan; range: Range; focusDate?: string }) {
  const [prefs, setPrefs] = usePref(`sh.dates.${scan.id}`, PREFS);
  const [open, setOpen] = useKept<string | null>(`date ${scan.id}`, focusDate ?? null);
  const ref = useRef<HTMLElement>(null);
  const rows = useMemo(() => scanRows(scan), [scan]);
  const rate = scan.fx_rate;
  const cur = scan.currency || "INR";
  const ota = isOtaSource(scan);
  const priced = rows.filter((r) => r.now != null);
  const minNow = priced.length ? Math.min(...priced.map((r) => r.now!)) : null;
  const ties = priced.filter((r) => r.now === minNow);
  const med = median(priced.map((r) => r.now!));
  const latestRun = scan.latest?.run_at;
  const changed = rows.filter((r) => r.changedAt != null && latestRun && r.changedAt === Date.parse(latestRun));
  const cheaper = changed.filter((r) => r.kind === "down").length;
  const dearer = changed.filter((r) => r.kind === "up").length;
  const days = useMemo(() => new Map<string, CalendarDay>(rows.map((r) => [r.date, { price: r.now == null ? null : (toInr(r.now, rate) ?? r.now) }])), [rows, rate]);

  useEffect(() => {
    if (!focusDate || cameBack()) return;
    setOpen(focusDate);
    requestAnimationFrame(() => ref.current?.scrollIntoView({ block: "start" }));
  }, [focusDate]);

  const shown = rows
    .filter((r) => !prefs.changedOnly || r.changedAt != null)
    .filter((r) => !prefs.hideSoldOut || r.now != null)
    .sort(SORTS[prefs.sort]);
  const history = scan.history.filter((h) => inRange(Date.parse(h.t), range));
  const openRow = open ? rows.find((r) => r.date === open) : null;

  return (
    <article className="followed" ref={ref} id={`scan-${scan.id}`}>
      <header className="followed-head">
        <div>
          <h3>
            Any {scan.nights === 1 ? "night" : nightsLabel(scan.nights)}, {stayRange(scan.from, scan.to)}
          </h3>
          <p className="meta">
            {ota ? "Cheapest room on travel sites" : scan.room} <span className="sep" /> {guestsLabel(scan)}
            {scan.rate_plan ? `, ${scan.rate_plan} plans` : ""} <span className="sep" /> {basisLabel(scan.price_basis)}
          </p>
        </div>
        <Out className="btn btn-sm" href={scan.url}>
          {ota ? "TripAdvisor" : "Hotel's own site"} <IconExternal size={14} />
        </Out>
      </header>

      <Facts>
        <Fact
          label="Cheapest dates"
          note={
            minNow == null
              ? scan.latest
                ? "Nothing on sale in this period"
                : "Not checked yet"
              : `from ${fmtShortDay.format(localDate(ties[0].date))}${ties.length > 1 ? ` and ${ties.length - 1} more` : ""}${cur !== "INR" ? `, ${money(cur).format(minNow)}` : ""}`
          }
        >
          {minNow == null ? "—" : priceText(minNow, rate, cur)}
        </Fact>
        <Fact label="Middle price" note={`${priced.length} of ${rows.length} dates on sale`}>
          {med == null ? "—" : priceText(med, rate, cur)}
        </Fact>
        <Fact label="Last check" note={latestRun ? `${cheaper} cheaper, ${dearer} dearer${scan.latest?.failures ? `, ${scan.latest.failures} dates failed` : ""}` : undefined}>
          {latestRun ? ago(latestRun) : "—"}
        </Fact>
      </Facts>

      <div className="toolbar">
        <Segmented
          label="View"
          value={prefs.view === "calendar" ? "calendar" : "list"}
          onChange={(view) => setPrefs({ ...prefs, view })}
          options={[
            { value: "calendar", label: <><IconCalendar size={16} /> Calendar</> },
            { value: "list", label: <><IconList size={16} /> List</> },
          ]}
        />
        {prefs.view === "list" && (
          <>
            <Select label="Order" hideLabel value={prefs.sort} onChange={(v) => setPrefs({ ...prefs, sort: v as Sort })}>
              <option value="date">By date</option>
              <option value="price">Cheapest first</option>
              <option value="drop">Biggest drop first</option>
              <option value="recent">Latest change first</option>
            </Select>
            <Check checked={prefs.changedOnly} onChange={(changedOnly) => setPrefs({ ...prefs, changedOnly })}>
              Changed only
            </Check>
            <Check checked={prefs.hideSoldOut} onChange={(hideSoldOut) => setPrefs({ ...prefs, hideSoldOut })}>
              Hide sold out
            </Check>
          </>
        )}
      </div>

      {prefs.view === "list" ? (
        <div className="scroll tall">
          <table className="data dates-table">
            <thead>
              <tr>
                <th scope="col">Check-in</th>
                <th scope="col" className="num">Price now</th>
                <th scope="col" className="num">Last change</th>
                <th scope="col" className="hide-sm">Price so far</th>
                <th scope="col">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const isOpen = open === r.date;
                return [
                  <tr key={r.date} className={isOpen ? "on" : ""}>
                    <th scope="row">{fmtShortDay.format(localDate(r.date))}</th>
                    <td className="num">
                      {r.now == null ? <span className="muted">Sold out</span> : <strong className={r.now === minNow ? "save" : ""}>{priceText(r.now, rate, cur)}</strong>}
                    </td>
                    <td className="num small">
                      {r.kind == null ? <span className="muted">None</span> : r.kind === "soldout" ? "Sold out" : r.kind === "back" ? "Back on sale" : <Delta pct={r.pct} />}
                      {r.kind != null && <span className="muted"> {ago(r.h[r.h.length - 1].t)}</span>}
                    </td>
                    <td className="hide-sm">
                      <Sparkline values={r.h.map((x) => x.v)} width={96} height={24} />
                    </td>
                    <td className="num">
                      <button type="button" className={`icon-btn${isOpen ? " turned" : ""}`} aria-expanded={isOpen} aria-label={`Price history for ${fmtShortDay.format(localDate(r.date))}`} onClick={() => setOpen(isOpen ? null : r.date)}>
                        <IconChevronDown size={16} />
                      </button>
                    </td>
                  </tr>,
                  isOpen && (
                    <tr key={`${r.date}-d`} className="detail-row">
                      <td colSpan={5}>
                        <DateDetail scan={scan} row={r} range={range} />
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      ) : rows.length > 0 ? (
        <div className="dates">
          <PriceCalendar from={rows[0].date} to={rows[rows.length - 1].date} days={days} selected={open} onPick={(d) => setOpen(d === open ? null : d)} />
          {openRow ? <DateDetail scan={scan} row={openRow} range={range} /> : <p className="muted small">Pick a day to see how its price has changed.</p>}
        </div>
      ) : (
        <p className="muted">No upcoming dates in this period.</p>
      )}

      {history.length > 1 && (
        <details>
          <summary>How the cheapest price has moved</summary>
          <LineChart
            height={200}
            ariaLabel="Cheapest total across all dates, at each check"
            points={history.map((h) => ({ time: Date.parse(h.t), value: h.min }))}
            tooltip={(p) => {
              const h = history.find((x) => Date.parse(x.t) === p.time)!;
              return (
                <>
                  <span>{fmtDateTime.format(new Date(h.t))}</span>
                  <strong>{h.min != null ? inr(h.min) : "Nothing on sale"}</strong>
                  {h.min_date && <span>from {fmtShortDay.format(localDate(h.min_date))}</span>}
                </>
              );
            }}
          />
        </details>
      )}
    </article>
  );
}
