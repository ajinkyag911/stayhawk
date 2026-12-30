import { useMemo } from "react";
import type { Target } from "../lib/types";
import { DAY, basisLabel, fmtDateTime, fmtDateYear, guestsLabel, inr, money, nightsLabel, pctChange, stayRange } from "../lib/format";
import { isOtaSource } from "../lib/data";
import { LineChart } from "./Charts";
import { IconExternal } from "./Icons";
import { Out } from "./MapLinks";
import { Delta, Fact, Facts, Tag } from "./ui";

export type Range = "7" | "30" | "90" | "all";

export const inRange = (t: number, range: Range) => range === "all" || t >= Date.now() - Number(range) * DAY;

/** One exact stay on the watchlist: price now, price history, and every plan or site. */
export function StayCard({ t, range }: { t: Target; range: Range }) {
  const s = t.stats;
  const native = t.currency && t.currency !== "INR";
  const readings = useMemo(() => t.readings.filter((r) => inRange(Date.parse(r.t), range)), [t.readings, range]);
  const latest = t.readings[t.readings.length - 1];
  const vsFirst = s.first != null && s.current != null ? pctChange(s.first, s.current) : null;
  const ota = isOtaSource(t);

  return (
    <article className="followed" id={`stay-${t.id}`}>
      <header className="followed-head">
        <div>
          <h3>{stayRange(t.check_in, t.check_out)}</h3>
          <p className="meta">
            {ota ? "Cheapest room on travel sites" : t.room} <span className="sep" /> {nightsLabel(t.nights)}, {guestsLabel(t)}
            {t.rate_plan ? `, ${t.rate_plan} plans` : ""} <span className="sep" /> {basisLabel(t.price_basis)}
          </p>
        </div>
        <Out className="btn btn-sm" href={t.url}>
          {ota ? "TripAdvisor" : "Hotel's own site"} <IconExternal size={14} />
        </Out>
      </header>

      <Facts>
        <Fact
          label={s.current == null || s.available ? "Price now" : "Last seen price"}
          note={
            s.current != null && (
              <>
                {native && s.current_native != null ? `${money(t.currency).format(s.current_native)}. ` : ""}
                {s.current_plan ?? ""} {s.below_alert && <Tag tone="save">Below your alert</Tag>} {!s.available && <Tag>Not on sale now</Tag>}
              </>
            )
          }
        >
          {s.current == null ? <span className="muted">{t.readings.length ? "Not on sale" : "Not checked yet"}</span> : inr(s.current)} <Delta pct={s.change_pct_vs_prev} />
        </Fact>
        <Fact label="Lowest seen" note={s.lowest_at ? fmtDateYear.format(new Date(s.lowest_at)) : undefined}>
          {inr(s.lowest)}
        </Fact>
        <Fact label="Since the first check" note={s.first != null ? `then ${inr(s.first)}` : undefined}>
          {vsFirst == null ? "—" : Math.abs(vsFirst) < 0.05 ? "No change" : <Delta pct={vsFirst} />}
        </Fact>
        <Fact label="Alert" note={t.alert_below != null && s.current != null ? `${inr(Math.abs(s.current - t.alert_below))} ${s.current < t.alert_below ? "under it" : "to go"}` : undefined}>
          {t.alert_below != null ? `Below ${inr(t.alert_below)}` : <span className="muted">Not set</span>}
        </Fact>
      </Facts>

      {t.readings.length === 1 ? (
        <p className="muted">First checked {fmtDateTime.format(new Date(t.readings[0].t))}. The chart starts with the next check.</p>
      ) : readings.length > 0 ? (
        <LineChart
          ariaLabel={`Total price for ${t.room}, ${stayRange(t.check_in, t.check_out)}`}
          alertBelow={t.alert_below}
          points={readings.map((r) => ({ time: Date.parse(r.t), value: r.price }))}
          tooltip={(p) => {
            const r = readings.find((x) => Date.parse(x.t) === p.time)!;
            return (
              <>
                <span>{fmtDateTime.format(new Date(r.t))}</span>
                <strong>{r.price != null ? inr(r.price) : "Not on sale"}</strong>
                {r.price != null && native && r.native != null && <span>{money(t.currency).format(r.native)}</span>}
                {r.plan && <span>{r.plan}</span>}
                {t.price_basis !== "after_tax" && r.after_tax != null && <span>{inr(r.after_tax)} with tax</span>}
              </>
            );
          }}
        />
      ) : (
        <p className="muted">No checks in this period.</p>
      )}

      {latest?.plans?.length > 0 && (
        <details>
          <summary>{latest.plans.length > 1 ? `All ${latest.plans.length} ${ota ? "travel sites" : "rates"} at the last check` : "The last check in full"}</summary>
          <div className="scroll">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">{ota ? "Site" : "Rate"}</th>
                  <th scope="col" className="num">Total</th>
                  {!ota && <th scope="col" className="num">With tax</th>}
                  {!ota && <th scope="col">Refundable</th>}
                  {!ota && <th scope="col">Offer</th>}
                </tr>
              </thead>
              <tbody>
                {[...latest.plans]
                  .sort((a, b) => (a.before_tax ?? Infinity) - (b.before_tax ?? Infinity))
                  .map((p, i) => (
                    <tr key={i}>
                      <th scope="row">{p.name}</th>
                      <td className="num">{inr(p.before_tax)}</td>
                      {!ota && <td className="num">{inr(p.after_tax)}</td>}
                      {!ota && <td>{p.refundable ? "Yes" : "No"}</td>}
                      {!ota && <td>{p.promo ?? "—"}</td>}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </details>
      )}

      {t.readings.length > 0 && (
        <details>
          <summary>All {t.readings.length} checks</summary>
          <div className="scroll tall">
            <table className="data">
              <thead>
                <tr>
                  <th scope="col">Checked</th>
                  <th scope="col" className="num">Total</th>
                  {native && <th scope="col" className="num">{t.currency}</th>}
                  <th scope="col">{ota ? "Site" : "Rate"}</th>
                  <th scope="col">Offer</th>
                </tr>
              </thead>
              <tbody>
                {[...t.readings].reverse().map((r) => (
                  <tr key={r.t}>
                    <th scope="row">{fmtDateTime.format(new Date(r.t))}</th>
                    <td className="num">{r.price != null ? inr(r.price) : <span className="muted">Not on sale</span>}</td>
                    {native && <td className="num">{r.native != null ? money(t.currency).format(r.native) : "—"}</td>}
                    <td>{r.plan ?? "—"}</td>
                    <td>{r.promo ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </article>
  );
}
