import type { MouseEvent } from "react";
import type { FinderData, Place } from "../lib/types";
import { inr, plural } from "../lib/format";
import { fareEstimate, fareKey, visaFor, type Option, type Trip } from "../lib/plan";
import { useTrip } from "../lib/trip";
import { MoneyInput } from "./ui";
import { Out } from "./MapLinks";

/** The four parts of a trip as one bar, in the same order everywhere. Shades of ink, not colours:
 *  green is kept for savings. */
export function CostBar({ option, budget }: { option: Option; budget: number }) {
  const full = Math.max(option.total, budget);
  return (
    <div className="cost-bar" role="img" aria-label={option.lines.filter((l) => l.total > 0).map((l) => `${l.label} ${inr(l.total)}`).join(", ")}>
      {option.lines.map((l) => l.total > 0 && <span key={l.id} className={`c-${l.id}`} style={{ width: `${(l.total / full) * 100}%` }} title={`${l.label}: ${inr(l.total)}`} />)}
    </div>
  );
}

export function CostKey() {
  return (
    <p className="cost-key hide-sm">
      <span>
        <i className="c-flights" /> Flights
      </span>
      <span>
        <i className="c-stay" /> Hotel
      </span>
      <span>
        <i className="c-spending" /> Food and getting around
      </span>
      <span>
        <i className="c-entry" /> Visa and transfer
      </span>
    </p>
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
                  <MoneyInput label={`Return fare per person to ${place.name}`} hideLabel value={fare} min={0} max={1000000} onChange={(v) => setOverride("fare", key, v)} />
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
                  <MoneyInput label={`Spending per person per day in ${place.name}`} hideLabel value={daily} min={0} max={100000} onChange={(v) => setOverride("daily", place.id, v)} />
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
            <td>{l.total ? inr(l.total) : "Nothing"}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row">
            Total for {plural(trip.people, "person", "people")}, {plural(trip.nights, "night")}
          </th>
          <td>{inr(option.total)}</td>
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
          <strong>Hotels</strong> are real prices for {data.nights} nights and two people sharing, checked on travel sites. Nights beyond that are counted at the
          hotel's usual price on those dates, shorter stays are scaled down, and {costs.hotel_tax_pct}% is added because most sites leave taxes off the first price they show.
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
