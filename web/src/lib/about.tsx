import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { loadDetails } from "./data";
import type { Abouts, HotelAbout } from "./types";

/** undefined while on its way, null when it could not be loaded. */
type Loaded = Abouts | null | undefined;

const Ctx = createContext<Loaded>(undefined);

/** Photos, links and areas. Kept apart from the prices, so that filling them in disturbs neither the
 *  plans worked out from those nor anything on screen that doesn't show them. */
export function AboutProvider({ wait, inline, page, children }: { /** The prices are not here yet. */ wait: boolean; inline: Abouts | null; /** What is on screen. Another page is another chance to load what failed. */ page: unknown; children: ReactNode }) {
  const [fetched, setFetched] = useState<Loaded>(undefined);
  const busy = useRef(false);
  // In an effect, so the prices are painted first.
  useEffect(() => {
    if (wait || inline || fetched || busy.current) return;
    busy.current = true;
    loadDetails()
      .then(setFetched, () => setFetched(null))
      .finally(() => (busy.current = false));
  }, [wait, inline, page]);
  return <Ctx.Provider value={inline ?? fetched}>{children}</Ctx.Provider>;
}

export const useAbouts = () => useContext(Ctx);

/** What we can say about a hotel before its details arrive, or without them. */
const unknown = (key: string): HotelAbout => ({ type: "Hotel", area: "", url: `https://www.tripadvisor.com/Hotel_Review-${key}`, image: null, since: null });

export function useAbout(key: string): HotelAbout {
  return useAbouts()?.get(key) ?? unknown(key);
}
