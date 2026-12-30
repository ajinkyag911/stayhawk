import { useEffect, useMemo, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useWidth } from "../lib/hooks";
import { useDraw, useRefresh } from "../lib/motion";
import { DAY, addDays, clamp, fmtDate, fmtMonth, fmtMonthShort, inrCompact, isoDay, localDate } from "../lib/format";
import { IconArrowLeft } from "./Icons";

// ---------- scales ----------

export function niceTicks(min: number, max: number, count = 4) {
  if (!isFinite(min) || !isFinite(max)) return [];
  if (min === max) {
    const pad = Math.max(1, Math.abs(min) * 0.05);
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const ticks = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(Math.round(v));
  return ticks;
}

function timeTicks(t0: number, t1: number, width: number) {
  const n = Math.max(2, Math.min(6, Math.floor(width / 110)));
  const span = t1 - t0;
  if (span <= 0) return [t0];
  const step = span / n;
  return Array.from({ length: n + 1 }, (_, i) => t0 + i * step);
}

// ---------- line chart (price over time) ----------

export interface LinePoint {
  time: number;
  value: number | null;
  label?: ReactNode;
}

interface LineChartProps {
  points: LinePoint[];
  height?: number;
  alertBelow?: number | null;
  format?: (v: number) => string;
  ariaLabel: string;
  tooltip?: (p: LinePoint) => ReactNode;
}

export function LineChart({ points, height = 240, alertBelow, format = inrCompact, ariaLabel, tooltip }: LineChartProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const priced = points.filter((p) => p.value != null) as (LinePoint & { value: number })[];

  const geom = useMemo(() => {
    if (!width || !priced.length) return null;
    const m = { t: 14, r: 16, b: 28, l: 56 };
    const t0 = points[0].time;
    const t1 = points[points.length - 1].time;
    const vals = priced.map((p) => p.value);
    if (alertBelow != null) vals.push(alertBelow);
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const pad = Math.max((hi - lo) * 0.12, hi * 0.03);
    lo -= pad;
    hi += pad;
    const ticks = niceTicks(lo, hi, 4);
    lo = Math.min(lo, ticks[0] ?? lo);
    hi = Math.max(hi, ticks[ticks.length - 1] ?? hi);
    const sx = (t: number) => (t1 === t0 ? (m.l + width - m.r) / 2 : m.l + ((t - t0) / (t1 - t0)) * (width - m.l - m.r));
    const sy = (v: number) => m.t + (1 - (v - lo) / (hi - lo)) * (height - m.t - m.b);
    // Break the line where the room was unavailable.
    let d = "";
    let open = false;
    for (const p of points) {
      if (p.value == null) {
        open = false;
        continue;
      }
      d += `${open ? "L" : "M"}${sx(p.time).toFixed(1)},${sy(p.value).toFixed(1)}`;
      open = true;
    }
    return { m, t0, t1, sx, sy, ticks, d, xt: timeTicks(t0, t1, width - m.l - m.r) };
  }, [width, points, priced, alertBelow, height]);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!geom) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    let bd = Infinity;
    points.forEach((p, i) => {
      const dd = Math.abs(geom.sx(p.time) - x);
      if (dd < bd) {
        bd = dd;
        best = i;
      }
    });
    setHover(best);
  };
  const drawn = useDraw(geom != null, `${points[0]?.time} ${points.length}`);

  const hp = hover != null ? points[hover] : null;
  const last = priced[priced.length - 1];

  return (
    <div className="chart" ref={ref}>
      {geom && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={ariaLabel}
          onPointerDown={onMove}
          onPointerMove={onMove}
          onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)}
        >
          {geom.ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={geom.m.l} x2={width - geom.m.r} y1={geom.sy(t)} y2={geom.sy(t)} />
              <text className="axis" x={geom.m.l - 10} y={geom.sy(t)} dy="0.32em" textAnchor="end">
                {format(t)}
              </text>
            </g>
          ))}
          {geom.xt.map((t, i) => (
            <text
              key={i}
              className="axis"
              x={geom.sx(t)}
              y={height - 8}
              textAnchor={i === 0 ? "start" : i === geom.xt.length - 1 ? "end" : "middle"}
            >
              {fmtDate.format(new Date(t))}
            </text>
          ))}
          {alertBelow != null && (
            <g className="alert-line">
              <line x1={geom.m.l} x2={width - geom.m.r} y1={geom.sy(alertBelow)} y2={geom.sy(alertBelow)} />
              <text x={width - geom.m.r} y={geom.sy(alertBelow) - 6} textAnchor="end">
                Alert below {format(alertBelow)}
              </text>
            </g>
          )}
          <g ref={drawn}>
            <path className="line" d={geom.d} />
            {last && <circle className="end-dot" cx={geom.sx(last.time)} cy={geom.sy(last.value)} r={4.5} />}
          </g>
          {hp && (
            <g>
              <line className="crosshair" x1={geom.sx(hp.time)} x2={geom.sx(hp.time)} y1={geom.m.t} y2={height - geom.m.b} />
              {hp.value != null && <circle className="hover-dot" cx={geom.sx(hp.time)} cy={geom.sy(hp.value)} r={5} />}
            </g>
          )}
        </svg>
      )}
      {geom && hp && (
        <div
          className="tooltip"
          style={{
            left: Math.min(Math.max(geom.sx(hp.time), 90), width - 90),
            top: hp.value != null ? geom.sy(hp.value) - 12 : geom.m.t,
          }}
        >
          {tooltip ? tooltip(hp) : hp.value != null ? format(hp.value) : "Unavailable"}
        </div>
      )}
    </div>
  );
}

// ---------- sparkline ----------

export function Sparkline({ values, width = 120, height = 36, className = "" }: { values: (number | null)[]; width?: number; height?: number; className?: string }) {
  const pts = values.map((v, i) => ({ v, i })).filter((p) => p.v != null) as { v: number; i: number }[];
  if (pts.length < 2) return <svg className={`spark ${className}`} width={width} height={height} aria-hidden="true" />;
  const lo = Math.min(...pts.map((p) => p.v));
  const hi = Math.max(...pts.map((p) => p.v));
  const n = values.length - 1 || 1;
  const sx = (i: number) => 3 + (i / n) * (width - 6);
  const sy = (v: number) => (hi === lo ? height / 2 : 4 + (1 - (v - lo) / (hi - lo)) * (height - 8));
  const d = pts.map((p, k) => `${k ? "L" : "M"}${sx(p.i).toFixed(1)},${sy(p.v).toFixed(1)}`).join("");
  const lastP = pts[pts.length - 1];
  const trend = lastP.v < pts[0].v ? "down" : lastP.v > pts[0].v ? "up" : "flat";
  return (
    <svg className={`spark spark-${trend} ${className}`} width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={d} />
      <circle cx={sx(lastP.i)} cy={sy(lastP.v)} r={2.6} />
    </svg>
  );
}

// ---------- step chart for one check-in date's history ----------

export function StepChart({
  h,
  t0,
  t1,
  height = 120,
  format = inrCompact,
}: {
  h: { time: number; v: number | null }[];
  t0: number;
  t1: number;
  height?: number;
  format?: (v: number) => string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const m = { t: 12, r: 12, b: 22, l: 52 };
  let i0 = -1;
  h.forEach((x, k) => {
    if (x.time <= t0) i0 = k;
  });
  const pts = i0 >= 0 ? [{ ...h[i0], time: t0 }] : [];
  for (const x of h) if (x.time > t0 && x.time <= t1) pts.push(x);
  const vals = pts.filter((p) => p.v != null).map((p) => p.v as number);
  if (!width || !vals.length) return <div className="chart" ref={ref} style={{ height }} />;
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = Math.max(hi - lo, hi * 0.1) || 1;
  const mid = (lo + hi) / 2;
  lo = mid - span / 1.6;
  hi = mid + span / 1.6;
  const sx = (t: number) => m.l + ((t - t0) / Math.max(1, t1 - t0)) * (width - m.l - m.r);
  const sy = (v: number) => m.t + (1 - (v - lo) / (hi - lo)) * (height - m.t - m.b);
  let d = "";
  let prev = false;
  const gaps: [number, number][] = [];
  pts.forEach((p, k) => {
    const xa = sx(p.time);
    const xb = sx(k + 1 < pts.length ? pts[k + 1].time : t1);
    if (p.v == null) {
      gaps.push([xa, xb]);
      prev = false;
      return;
    }
    const y = sy(p.v).toFixed(1);
    d += `${prev ? "L" : "M"}${xa.toFixed(1)},${y}L${xb.toFixed(1)},${y}`;
    prev = true;
  });
  const ticks = niceTicks(Math.min(...vals), Math.max(...vals), 2);
  const lastV = pts[pts.length - 1]?.v;
  return (
    <div className="chart" ref={ref}>
      <svg width={width} height={height} role="img" aria-label="Price history for this check-in date">
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={m.l} x2={width - m.r} y1={sy(t)} y2={sy(t)} />
            <text className="axis" x={m.l - 8} y={sy(t)} dy="0.32em" textAnchor="end">
              {format(t)}
            </text>
          </g>
        ))}
        <text className="axis" x={m.l} y={height - 6}>{fmtDate.format(new Date(t0))}</text>
        <text className="axis" x={width - m.r} y={height - 6} textAnchor="end">Now</text>
        {gaps.map(([a, b], i) => (
          <line key={i} className="soldout-gap" x1={a} x2={b} y1={height - m.b - 1} y2={height - m.b - 1} />
        ))}
        <path className="line" d={d} />
        {lastV != null && <circle className="end-dot" cx={width - m.r} cy={sy(lastV)} r={4} />}
      </svg>
    </div>
  );
}

// ---------- prices by check-in date, against the usual range ----------

export interface DatePoint {
  d: string;
  value: number;
  /** Below the usual range. */
  low?: boolean;
  /** The hotel's cheapest date. */
  best?: boolean;
}

export interface DateBand {
  d: string;
  mid: number;
  lo?: number;
  hi?: number;
}

export interface DateSpan {
  name: string;
  start: string;
  end: string;
}

const at = (iso: string) => localDate(iso).getTime();
/** Room for a short month name and the space after it, in pixels. */
const MONTH = 32;

/** Check-in dates along the bottom, price up the side: a line for the usual price, a shaded range
 *  around it, a dot per checked price, and holidays marked under the axis. */
export function DateChart({
  band, points = [], events = [], height = 300, format = inrCompact, ariaLabel, tooltip, onPick, selected,
}: {
  band: DateBand[];
  points?: DatePoint[];
  events?: DateSpan[];
  height?: number;
  format?: (v: number) => string;
  ariaLabel: string;
  tooltip: (d: string) => ReactNode;
  onPick?: (d: string) => void;
  selected?: string | null;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const days = useMemo(() => [...new Set([...band.map((b) => b.d), ...points.map((p) => p.d)])].sort(), [band, points]);
  const geom = useMemo(() => {
    if (!width || days.length < 2) return null;
    const m = { t: 12, r: 12, b: events.length ? 46 : 28, l: 52 };
    const t0 = at(days[0]);
    const t1 = at(days[days.length - 1]);
    const vals = [...band.flatMap((b) => [b.lo ?? b.mid, b.hi ?? b.mid]), ...points.map((p) => p.value)];
    const top = Math.max(...vals);
    const ticks = niceTicks(0, top, 4);
    const hi = Math.max(top * 1.04, ticks[ticks.length - 1]);
    const sx = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (width - m.l - m.r);
    const sy = (v: number) => m.t + (1 - v / hi) * (height - m.t - m.b);
    const path = (vs: [string, number][]) => vs.map(([d, v], i) => `${i ? "L" : "M"}${sx(at(d)).toFixed(1)},${sy(v).toFixed(1)}`).join("");
    const ranged = band.filter((b) => b.lo != null && b.hi != null);
    const area = ranged.length ? `${path(ranged.map((b) => [b.d, b.hi!]))}${path([...ranged].reverse().map((b) => [b.d, b.lo!])).replace("M", "L")}Z` : "";
    // Month names where there is room for them: each month, or every second or third.
    const each = Math.ceil(MONTH / (sx(t0 + 28 * DAY) - m.l));
    const months: { t: number; label: string; x: number }[] = [];
    for (let d = localDate(`${days[0].slice(0, 7)}-01`), i = 0; d.getTime() <= t1; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) {
      const x = sx(d.getTime());
      if (d.getTime() < t0 || i++ % each || x + MONTH > width) continue; // the last month may be only days long
      months.push({ t: d.getTime(), label: fmtMonthShort.format(d), x });
    }
    const spans = events
      .filter((e) => at(e.end) >= t0 && at(e.start) <= t1)
      .map((e) => ({ ...e, x0: sx(Math.max(t0, at(e.start))), x1: sx(Math.min(t1, at(e.end))) }));
    return { m, sx, sy, ticks, line: path(band.map((b) => [b.d, b.mid])), area, months, spans };
  }, [width, days, band, points, events, height]);

  const nearest = (e: MouseEvent<SVGSVGElement>) => {
    if (!geom) return null;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    days.forEach((d, i) => {
      if (Math.abs(geom.sx(at(d)) - x) < Math.abs(geom.sx(at(days[best])) - x)) best = i;
    });
    return best;
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, PageDown: 7, PageUp: -7 }[e.key];
    if (step) {
      e.preventDefault();
      setHover((h) => clamp((h ?? Math.max(0, days.indexOf(selected ?? ""))) + step, 0, days.length - 1));
    } else if (e.key === "Enter" && hover != null) onPick?.(days[hover]);
    else if (e.key === "Escape") setHover(null);
  };
  const day = hover != null ? days[hover] : null;
  const drawn = useDraw(geom != null);
  const lines = (x: number) => ({ y1: geom!.m.t, y2: height - geom!.m.b, style: { transform: `translateX(${x}px)` } });
  return (
    <div className="chart" ref={ref} style={{ minHeight: height }}>
      {geom && (
        <svg
          width={width} height={height} role="group" aria-label={`${ariaLabel}. Use the left and right arrow keys to read it${onPick ? ", and Enter to pick a day" : ""}.`}
          tabIndex={0} className={onPick ? "pickable" : undefined}
          onPointerDown={(e) => setHover(nearest(e))} onPointerMove={(e) => setHover(nearest(e))}
          onPointerLeave={(e) => e.pointerType === "mouse" && setHover(null)} onKeyDown={onKey} onBlur={() => setHover(null)}
          onClick={(e) => {
            const i = nearest(e);
            if (i != null) onPick?.(days[i]);
          }}
        >
          {geom.ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={geom.m.l} x2={width - geom.m.r} y1={geom.sy(t)} y2={geom.sy(t)} />
              <text className="axis" x={geom.m.l - 10} y={geom.sy(t)} dy="0.32em" textAnchor="end">{format(t)}</text>
            </g>
          ))}
          {geom.months.map((mo) => (
            <text key={mo.t} className="axis" x={mo.x} y={height - geom.m.b + 18}>{mo.label}</text>
          ))}
          {geom.spans.length > 0 && <text className="axis" x={0} y={height - geom.m.b + 36}>Events</text>}
          {geom.spans.map((s) => (
            <line key={`${s.name}${s.start}`} className="event" x1={s.x0} x2={Math.max(s.x1, s.x0 + 6)} y1={height - geom.m.b + 32} y2={height - geom.m.b + 32} />
          ))}
          <g ref={drawn}>
            {geom.area && <path className="band" d={geom.area} />}
            <path className={points.length ? "usual-line" : "usual-line lead"} d={geom.line} />
            {selected && days.includes(selected) && <line className="selected-day" {...lines(geom.sx(at(selected)))} />}
            {points.map((p) => (
              <circle key={p.d} className={p.low ? "dot save" : "dot"} cx={geom.sx(at(p.d))} cy={geom.sy(p.value)} r={p.best ? 6 : 4} />
            ))}
          </g>
          {day && <line className="crosshair" {...lines(geom.sx(at(day)))} />}
        </svg>
      )}
      {geom && day && (
        <div className="tooltip" role="status" style={{ left: clamp(geom.sx(at(day)), 110, Math.max(110, width - 110)), top: geom.m.t + 6 }}>
          {tooltip(day)}
        </div>
      )}
    </div>
  );
}

// ---------- calendar of check-in dates with the price in each day ----------

export interface CalendarDay {
  /** Checked price; null when nothing was on sale, or nothing we believe. */
  price?: number | null;
  /** The sites only gave prices we don't believe. */
  unreliable?: boolean;
  /** What the stay usually costs, for days without a recent check. */
  usual?: number;
  /** Below the hotel's usual range for that date. */
  low?: boolean;
}

/** Cheapest tenth and quarter of the checked dates, deepest first. */
const SHARES = [0.1, 0.25];

/** A price is shaded by how many dates cost that much or less, so when most dates share one price
 *  that price isn't called cheap. */
export function cheapTiers(prices: number[]): (price: number) => number {
  const sorted = [...prices].sort((a, b) => a - b);
  if (sorted.length < 4) return () => 0;
  const room = SHARES.map((s) => Math.ceil(sorted.length * s));
  const atMost = new Map(sorted.map((p, i) => [p, i + 1]));
  return (p) => {
    const n = atMost.get(p) ?? sorted.length;
    return n <= room[0] ? 2 : n <= room[1] ? 1 : 0;
  };
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

interface CalendarProps {
  from: string;
  to: string;
  days: Map<string, CalendarDay>;
  selected: string | null;
  /** The month to open on while no day is selected. */
  openAt?: string | null;
  onPick: (d: string) => void;
}

export function PriceCalendar({ from, to, days, selected, openAt, onPick }: CalendarProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const months = useMemo(() => {
    const out: string[] = [];
    for (let d = localDate(`${from.slice(0, 7)}-01`); isoDay(d) <= to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) out.push(isoDay(d).slice(0, 7));
    return out;
  }, [from, to]);
  const show = width >= 700 ? 2 : 1;
  const last = Math.max(0, months.length - show);
  const [page, setPage] = useState<number | null>(null);
  const opening = useMemo(() => {
    const priced = [...days].filter(([, d]) => d.price != null).map(([d]) => d);
    return priced.length ? priced.reduce((a, b) => (a < b ? a : b)) : from;
  }, [days, from]);
  // Follow a day picked elsewhere, such as on the chart.
  useEffect(() => {
    const i = selected ? months.indexOf(selected.slice(0, 7)) : -1;
    if (i >= 0) setPage((p) => (p == null ? p : i < p ? i : i >= p + show ? i - show + 1 : p));
  }, [selected, months, show]);
  const start = Math.min(last, page ?? Math.max(0, months.indexOf((selected ?? openAt ?? opening).slice(0, 7))));
  const lows = useMemo(() => [...days.values()].some((d) => d.low), [days]);
  const unreliable = useMemo(() => [...days.values()].some((d) => d.unreliable), [days]);
  const estimates = useMemo(() => [...days.values()].some((d) => d.price === undefined && d.usual), [days]);
  const tier = useMemo(() => cheapTiers([...days.values()].flatMap((d) => (d.price != null ? [d.price] : []))), [days]);
  const turned = useRefresh<HTMLDivElement>(start);
  const pick = (d: string) => {
    if (page == null) setPage(start); // stay on the months in view
    onPick(d);
  };
  return (
    <div className="calendar" ref={ref}>
      <div className="cal-nav">
        <button type="button" className="icon-btn" aria-label="Earlier months" disabled={start === 0} onClick={() => setPage(start - 1)}>
          <IconArrowLeft size={18} />
        </button>
        <button type="button" className="icon-btn flip" aria-label="Later months" disabled={start >= last} onClick={() => setPage(start + 1)}>
          <IconArrowLeft size={18} />
        </button>
      </div>
      <div className="cal-months" ref={turned} style={{ gridTemplateColumns: `repeat(${show}, minmax(0, 1fr))` }}>
        {months.slice(start, start + show).map((m) => {
          const first = localDate(`${m}-01`);
          const lead = (first.getDay() + 6) % 7; // weeks start on Monday
          const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
          return (
            <section key={m} aria-label={fmtMonth.format(first)}>
              <h4>{fmtMonth.format(first)}</h4>
              <div className="cal-grid">
                {WEEKDAYS.map((w) => (
                  <span key={w} className="cal-wd" aria-hidden="true">{w}</span>
                ))}
                {Array.from({ length: lead }, (_, i) => <span key={`x${i}`} />)}
                {Array.from({ length: count }, (_, i) => {
                  const iso = addDays(`${m}-01`, i);
                  const c = iso >= from && iso <= to ? days.get(iso) : undefined;
                  if (!c) return <span key={iso} className="cal-day off">{i + 1}</span>;
                  const checked = c.price != null;
                  const label = checked ? `${inrCompact(c.price)}${c.low ? ", below its usual range" : ""}` : c.unreliable ? "no reliable price" : c.price === null ? "nothing on sale" : `not checked lately, usually about ${inrCompact(c.usual)}`;
                  return (
                    <button
                      key={iso} type="button" className={`cal-day${checked ? ` t${tier(c.price!)}` : " est"}${c.low ? " low" : ""}`} aria-pressed={selected === iso}
                      aria-label={`${fmtDate.format(localDate(iso))}, ${label}`} onClick={() => pick(iso)}
                    >
                      <span>{i + 1}</span>
                      <span className="cal-price">{checked ? inrCompact(c.price) : c.unreliable ? "–" : c.price === null ? "Full" : c.usual ? inrCompact(c.usual) : ""}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
      <p className="cal-key">
        <span>
          <i className="t2" /> Cheapest tenth of dates
        </span>
        <span>
          <i className="t1" /> Cheapest quarter
        </span>
        {lows && (
          <span>
            <b>₹</b> Below its usual range
          </span>
        )}
        {unreliable && <span>– No reliable price</span>}
        {estimates && <span className="est">Grey figures are the usual price for dates not checked lately.</span>}
      </p>
    </div>
  );
}

// ---------- where one price sits in its usual range ----------

export function RangeBar({ price, lo, hi, save }: { price: number; lo: number; hi: number; save: boolean }) {
  const min = Math.min(price, lo) * 0.88;
  const max = Math.max(price, hi) * 1.12;
  const x = (v: number) => ({ "--x": (v - min) / (max - min) }) as CSSProperties; // slid into place, so a new day moves it
  return (
    <div className="range" role="img" aria-label={`This price is ${inrCompact(price)}. It usually costs ${inrCompact(lo)} to ${inrCompact(hi)}.`}>
      <span className="range-band" style={{ ...x(lo), width: `${((hi - lo) / (max - min)) * 100}%` }} />
      <span className={`range-mark${save ? " save" : ""}`} style={x(price)} />
      <span className="range-end" style={x(lo)}>{inrCompact(lo)}</span>
      <span className="range-end" style={x(hi)}>{inrCompact(hi)}</span>
    </div>
  );
}
