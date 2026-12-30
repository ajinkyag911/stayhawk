import { useEffect, useState } from "react";
import { loadPlace } from "./data";
import type { PlaceDetail } from "./types";

const cache = new Map<string, Promise<PlaceDetail>>();

/** One place's full file, fetched once per visit. */
export function usePlace(id: string | undefined): { detail: PlaceDetail | null; failed: boolean } {
  const [state, setState] = useState<{ id?: string; detail: PlaceDetail | null; failed: boolean }>({ detail: null, failed: false });
  useEffect(() => {
    if (!id) return;
    let live = true;
    if (!cache.has(id)) cache.set(id, loadPlace(id));
    cache.get(id)!.then(
      (detail) => live && setState({ id, detail, failed: false }),
      () => {
        cache.delete(id); // a later visit may try again
        if (live) setState({ id, detail: null, failed: true });
      },
    );
    return () => {
      live = false;
    };
  }, [id]);
  return state.id === id ? state : { detail: null, failed: false };
}
