import type { MouseEvent } from "react";
import type { FinderData, Place } from "../lib/types";
import { inr, inrCompact, plural } from "../lib/format";
import { COST_STEPS } from "../lib/money";
import { fareEstimate, fareKey, visaFor, type CostLine, type Option, type Trip } from "../lib/plan";
import { useTrip } from "../lib/trip";
import { MoneyInput } from "./Money";
import { Amount } from "./Motion";
import { Out } from "./MapLinks";

const SHORT: Record<CostLine["id"], string> = { flights: "Flights", stay: "Hotel", spending: "Spending", entry: "Visa" };

/** The parts of a trip as one bar, named and priced underneath, in the same order everywhere. Shades of
 *  ink, not colours: green is kept for savings. Each part is a full-length strip slid into place, so
 *  moving to a new total costs the browser nothing but a shift. */
export function CostBar({ option, budget }: { option: Option; budget: number }) {
  const full = Math.max(option.total, budget);
  let end = 0;
  const parts = option.lines.map((l) => ({ ...l, end: (end += l.total) / full }));
  return (
    <div className="cost-split">
      <div className="cost-bar" aria-hidden="true">
        {parts.map((l) => (
          <span key={l.id} className={`c-${l.id}`} style={{ transform: `translateX(${(l.end - 1) * 100}%)` }} title={`${l.label}: ${inr(l.total)}`} />
        ))}
      </div>
      <ul className="cost-parts">
        {parts.map(
          (l) =>
            l.total > 0 && (
              <li key={l.id}>
                <i className={`c-${l.id}`} /> {l.id === "entry" ? l.label.replace(" and airport transfer", ", transfer") : SHORT[l.id]} <span>{inrCompact(l.total)}</span>
              </li>
            ),
        )}
      </ul>
    </div>
  );
}

/** The button goes when pressed; from the keyboard, focus goes back to the box it belongs to. */
const undo = (e: MouseEvent<HTMLElement>, clear: () => void) => {
  if (e.detail === 0) e.currentTarget.closest(".cost-edit")?.querySelector("input")?.focus();
  clear();
};

/** Every part of the total, with the two biggest guesses open to correction. */
export function CostTable({ data, place, option, trip, month }: { data: FinderData; place: Place; option: Option; trip: Trip; month: string }) {
  const { overrides, setOverride } = useTrip();
  const { costs } = data;
  const key = fareKey(trip.from, place, month);
  const fareOwn = overrides.fare[key];
  const fare = fareOwn ?? fareEstimate(costs, trip.from, place, month) ?? 0;
  const dailyOwn = overrides.daily[place.id];
  const daily = dailyOwn ?? costs.places[place.id].daily[trip.style === "careful" ? 0 : 1];
  const visa = visaFor(costs, place, option.date ?? `${month}-15`);
  const note = costs.places[place.id].visa_note;
  return (
    <table className="costs">
      <caption className="sr-only">What the trip is made of</caption>
      <tbody>
        {option.lines.map((l) => (
          <tr key={l.id}>
            <th scope="row">
              <span className="cost-name">
                <i className={`c-${l.id}`} /> {l.label}
              </span>
              {l.id === "flights" && (
                <span className="cost-edit">
                  <MoneyInput label={`Return fare per person to ${place.name}`} hideLabel noun="fare" steps={COST_STEPS} value={fare} min={0} max={1000000} own={fareOwn != null} onChange={(v) => setOverride("fare", key, v)} onClear={() => setOverride("fare", key, null)} />
                  <span>{fareOwn != null ? "each, your figure" : "each, our estimate"}</span>
                  {fareOwn != null && (
                    <button type="button" className="link" onClick={(e) => undo(e, () => setOverride("fare", key, null))}>
                      Undo
                    </button>
                  )}
                </span>
              )}
              {l.id === "spending" && (
                <span className="cost-edit">
                  <MoneyInput label={`Spending per person per day in ${place.name}`} hideLabel noun="daily spending" steps={COST_STEPS} value={daily} min={0} max={100000} own={dailyOwn != null} onChange={(v) => setOverride("daily", place.id, v)} onClear={() => setOverride("daily", place.id, null)} />
                  <span>{dailyOwn != null ? "each a day, your figure" : "each a day, our estimate"}</span>
                  {dailyOwn != null && (
                    <button type="button" className="link" onClick={(e) => undo(e, () => setOverride("daily", place.id, null))}>
                      Undo
                    </button>
                  )}
                </span>
              )}
              {l.id === "stay" && <span className="cost-note">{l.detail}</span>}
              {l.id === "entry" && visa && (
                <span className="cost-note">
                  {visa.text} {note}
                  {visa.source && (
                    <>
                      {" "}
                      <Out href={visa.source}>{visa.official ? "Official page" : "Source"}</Out>
                    </>
                  )}
                </span>
              )}
            </th>
            <td>{l.total ? <Amount value={l.total} /> : "Nothing"}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">
            Total for {plural(trip.people, "person", "people")}, {plural(trip.nights, "night")}
          </th>
          <td>
            <Amount value={option.total} />
          </td>
        </tr>
      </tfoot>
    </table>
  );
}

export function CostSources({ data }: { data: FinderData }) {
  const { costs } = data;
  return (
    <details className="how">
      <summary>How these totals are worked out</summary>
      <div className="how-body">
        <p>
          <strong>Hotels</strong> are prices we saw on travel sites for {data.nights} nights and two people sharing. Where we have no reliable price for a month, we estimate it from what the hotel
          usually charges, and say so. Nights beyond {data.nights} are counted at the hotel's usual price on those dates, shorter stays are scaled down, and {costs.hotel_tax_pct}% is added because most sites leave taxes off the first price they show.
        </p>
        <p>
          <strong>Flights</strong> are our own estimate, because live fares are not free to collect. {costs.flights.note} Check a live fare before you book anything, then type it in and the totals
          follow.
        </p>
        <p>
          <strong>Visas</strong> are for {costs.passport} passports and were checked on {costs.checked.split("-").reverse().join(".")}. Rules change at short notice.
        </p>
        <ul>
          {costs.sources.map((s) => (
            <li key={s.what}>
              {s.what}: <Out href={s.url}>{s.name}</Out>. {s.note}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
