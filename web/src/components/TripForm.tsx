import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import type { FinderData } from "../lib/types";
import { inr, monthYear, plural } from "../lib/format";
import { BUDGET_STEPS } from "../lib/money";
import { isStill } from "../lib/motion";
import { monthsAhead } from "../lib/months";
import { LIMITS, cheapestTotals, readTrip, type Choice, type Style } from "../lib/plan";
import { useTrip } from "../lib/trip";
import { BudgetSlider, MoneyInput } from "./Money";
import { Amount } from "./Motion";
import { Segmented, Select, Stepper } from "./ui";

const [MIN, MAX] = LIMITS.budget;

/** The question the page answers, and everything that changes the answer. The amount shown here follows
 *  the hand; the list below follows once it rests. */
/** The planner's heading before the prices are here, with the budget it will open with. */
export function PlanTitle({ query }: { query: URLSearchParams }) {
  const { trip } = useTrip();
  return <>Where can {inr(readTrip({ ...trip, ...Object.fromEntries(query) }).budget)} take you?</>;
}

export function PlanHead({ data, picks }: { data: FinderData; picks: Record<string, Choice> }) {
  const { trip, setTrip, overrides } = useTrip();
  // The least each place could cost, for the slider. The list comes first; this may follow a moment later.
  const asked = useDeferredValue(useMemo(() => ({ trip, overrides, picks }), [trip.from, trip.people, trip.nights, trip.month, trip.style, overrides, picks]));
  const marks = useMemo(() => cheapestTotals(data, asked.trip, asked.overrides, asked.picks), [data, asked]);
  const months = useMemo(() => monthsAhead(data), [data]);
  const [open, setOpen] = useState(false); // on phones the rest of the form folds away under one line
  const [live, setLive] = useState<number | null>(null);
  const budget = live ?? trip.budget;
  const setBudget = (v: number) => {
    setLive(null);
    setTrip({ budget: v });
  };
  const city = data.costs.origins.find((o) => o.id === trip.from)?.city;
  const form = useRef<HTMLFormElement>(null);
  const away = useAway(form);
  const field = { value: budget, min: MIN, max: MAX, steps: BUDGET_STEPS, noun: "budget", onPreview: setLive, onChange: setBudget };
  // The budget can be changed from the bar itself, so this is for the rest.
  const editTrip = () => {
    flushSync(() => setOpen(true));
    form.current?.scrollIntoView({ block: "center", behavior: isStill() ? "auto" : "smooth" });
    form.current?.querySelector("select")?.focus({ preventScroll: true });
  };
  return (
    <header className="plan-head">
      <h1>
        Where can <Amount value={budget} quiet={live != null} /> take you?
      </h1>
      <p className="lede">
        The whole holiday from {city}: flights, a well-rated hotel, visa, food and getting around.
      </p>
      <form ref={form} className={open ? "trip-form open" : "trip-form"} onSubmit={(e) => e.preventDefault()} aria-label="Your trip">
        <MoneyInput className="f-budget" label="Budget for everyone" {...field} />
        <div className="field f-slider">
          <span className="field-label">Each mark is a place, at the least it would cost</span>
          <BudgetSlider value={budget} min={MIN} max={MAX} marks={marks} onPreview={setLive} onChange={setBudget} />
        </div>
        <button type="button" className="trip-summary" aria-expanded={open} aria-controls="trip-more" onClick={() => setOpen(!open)}>
          <span>
            {plural(trip.people, "person", "people")}, {plural(trip.nights, "night")} from {city}, {trip.month === "any" ? "any month" : monthYear(trip.month)}
          </span>
          <span className="more">{open ? "Done" : "Change"}</span>
        </button>
        <div className="fold" id="trip-more">
          <div>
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
            <div className="field f-style">
              <span className="field-label" aria-hidden="true">
                Spending
              </span>
              <Segmented<Style>
                label="Spending"
                value={trip.style}
                onChange={(style) => setTrip({ style })}
                options={[
                  { value: "careful", label: "Careful" },
                  { value: "comfortable", label: "Comfortable" },
                ]}
              />
            </div>
          </div>
        </div>
      </form>
      <InTopBar>
        <div className={away ? "trip-bar on" : "trip-bar"} role="group" aria-label="Your trip, in brief">
          <MoneyInput label="Budget" hideLabel {...field} />
          <span>{plural(marks.filter((m) => m <= budget).length, "place")}</span>
          <button type="button" className="link" onClick={editTrip}>
            Edit trip
          </button>
        </div>
      </InTopBar>
    </header>
  );
}

/** Whether the element has been scrolled out of sight above the page. */
function useAway(ref: RefObject<HTMLElement>): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const io = new IntersectionObserver(([e]) => setAway(!e.isIntersecting && e.boundingClientRect.top < 0), { rootMargin: "-64px 0px 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref]);
  return away;
}

/** Renders into the free space of the bar at the top of the page. */
function InTopBar({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("top-slot")), []);
  return slot && createPortal(children, slot);
}
