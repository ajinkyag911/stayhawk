import { useCallback, useEffect, useMemo, useState } from "react";
import { useAddress } from "./history";

// ---- hash router ----

export type Route =
  | { page: "plan"; query: URLSearchParams }
  | { page: "stays"; place: string | null; query: URLSearchParams }
  /** `when` is a check-in date or a month. */
  | { page: "stay"; key: string; when?: string }
  | { page: "place"; id: string }
  | { page: "trends" }
  | { page: "watchlist" }
  | { page: "hotel"; key: string; item?: string; date?: string }
  | { page: "activity" }
  | { page: "missing" };

const text = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function parseRoute(hash: string): Route {
  const [path, query = ""] = (hash.replace(/^#/, "") || "/").split("?");
  let m = path.match(/^\/hotel\/([^/]+)(?:\/([^/]+))?(?:\/(\d{4}-\d{2}-\d{2}))?$/);
  if (m) return { page: "hotel", key: text(m[1]), item: m[2] && text(m[2]), date: m[3] };
  // "deal" and "deals" are the old addresses, kept so shared links still work.
  m = path.match(/^\/(?:stays|deals)(?:\/([a-z0-9-]+))?$/);
  if (m) return { page: "stays", place: m[1] ?? null, query: new URLSearchParams(query) };
  m = path.match(/^\/(?:stay|deal)\/([^/]+)(?:\/(\d{4}-\d{2}(?:-\d{2})?))?$/);
  if (m) return { page: "stay", key: text(m[1]), when: m[2] };
  m = path.match(/^\/place\/([a-z0-9-]+)$/);
  if (m) return { page: "place", id: m[1] };
  if (path === "/trends") return { page: "trends" };
  if (path === "/watchlist") return { page: "watchlist" };
  if (path === "/activity") return { page: "activity" };
  if (path === "/" || path === "") return { page: "plan", query: new URLSearchParams(query) };
  return { page: "missing" };
}

export function useRoute(): { route: Route; entry: string } {
  const { hash, entry } = useAddress();
  return useMemo(() => ({ route: parseRoute(hash), entry }), [hash, entry]);
}

// ---- persisted preference ----

export function usePref<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : { ...(initial as object), ...JSON.parse(raw) } as T;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((p: T) => T)) =>
      setValue((prev) => {
        const next = typeof v === "function" ? (v as (p: T) => T)(prev) : v;
        try {
          localStorage.setItem(key, JSON.stringify(next));
        } catch {
          /* storage unavailable */
        }
        return next;
      }),
    [key],
  );
  return [value, set];
}

/** Primitive preference (string). */
export function useStringPref(key: string, initial: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: string) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* ignore */
      }
    },
    [key],
  );
  return [value, set];
}

// ---- theme ----

export type Theme = "system" | "light" | "dark";

export function useTheme(): [Theme, (t: Theme) => void, boolean] {
  const [theme, setTheme] = useStringPref("sh.theme", "system");
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.switching = ""; // everything changes colour at once, not each at its own pace
    if (theme === "system") delete root.dataset.theme;
    else root.dataset.theme = theme;
    void root.offsetHeight;
    const frame = requestAnimationFrame(() => delete root.dataset.switching);
    return () => cancelAnimationFrame(frame);
  }, [theme]);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  return [theme as Theme, setTheme as (t: Theme) => void, dark];
}

// ---- element width (charts) ----

export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    setW(Math.round(el.getBoundingClientRect().width));
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}
