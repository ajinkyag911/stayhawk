import { createContext, useCallback, useContext, useMemo, type ReactNode } from "react";
import type { FinderData } from "./types";
import { usePref } from "./hooks";
import { DEFAULT_TRIP, NO_OVERRIDES, readTrip, type Overrides, type Trip } from "./plan";

interface TripState {
  trip: Trip;
  setTrip: (change: Partial<Record<keyof Trip, unknown>>) => void;
  overrides: Overrides;
  setOverride: (kind: keyof Overrides, key: string, value: number | null) => void;
}

const Ctx = createContext<TripState | null>(null);

/** The trip being planned, shared by every page and remembered in this browser. */
export function TripProvider({ data, children }: { data: FinderData | null; children: ReactNode }) {
  const [saved, setSaved] = usePref<Trip>("sh.trip", DEFAULT_TRIP);
  const [own, setOwn] = usePref<Overrides>("sh.costs", NO_OVERRIDES);
  const trip = useMemo(() => readTrip({ ...saved }, data ?? undefined), [saved, data]);
  const setTrip = useCallback<TripState["setTrip"]>((change) => setSaved((t) => readTrip({ ...t, ...change }, data ?? undefined)), [setSaved, data]);
  const setOverride = useCallback<TripState["setOverride"]>(
    (kind, key, value) =>
      setOwn((o) => {
        const next = { ...o[kind] };
        if (value == null) delete next[key];
        else next[key] = value;
        return { ...o, [kind]: next };
      }),
    [setOwn],
  );
  const overrides = useMemo(() => ({ fare: own.fare ?? {}, daily: own.daily ?? {} }), [own]);
  const state = useMemo(() => ({ trip, setTrip, overrides, setOverride }), [trip, setTrip, overrides, setOverride]);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export function useTrip(): TripState {
  const state = useContext(Ctx);
  if (!state) throw new Error("useTrip needs a TripProvider");
  return state;
}
