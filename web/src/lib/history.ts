// Remembers, for each step in the browser's history, how far down the page was and how it was set up,
// so Back returns to the same view. Opening a link always starts at the top.

import { useCallback, useState, useSyncExternalStore } from "react";

interface Entry {
  y: number;
  ui: Record<string, unknown>;
}

const STORE = "sh.history";
const KEEP = 60;
const listeners = new Set<() => void>();
let entries: Record<string, Entry> = {};
let current = "";
let returned = false;

function persist() {
  const keys = Object.keys(entries);
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP))) delete entries[k];
  try {
    sessionStorage.setItem(STORE, JSON.stringify(entries));
  } catch {
    /* storage unavailable: Back still works, it just starts at the top */
  }
}

const stateKey = () => (history.state as { k?: unknown } | null)?.k;

function adopt() {
  const known = stateKey();
  returned = typeof known === "string" && known in entries;
  current = typeof known === "string" ? known : Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  if (current !== known) history.replaceState({ k: current }, "");
  entries[current] ??= { y: 0, ui: {} };
}

const leave = () => {
  entries[current].y = window.scrollY;
  persist();
};

function start() {
  if (current) return;
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "{}");
    if (saved && typeof saved === "object") entries = saved;
  } catch {
    /* start afresh */
  }
  history.scrollRestoration = "manual";
  adopt();
  // Both events, because stepping between two entries with the same address changes no hash. Most
  // moves fire both; the second finds nothing left to do.
  const moved = () => {
    if (stateKey() !== current) {
      leave();
      adopt();
    }
    listeners.forEach((f) => f());
  };
  window.addEventListener("popstate", moved);
  window.addEventListener("hashchange", moved);
  window.addEventListener("pagehide", leave);
}

const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/** The address, and an id for this step in the history. */
export function useAddress(): { hash: string; entry: string } {
  start();
  const both = useSyncExternalStore(subscribe, () => `${current} ${location.hash}`);
  const cut = both.indexOf(" ");
  return { entry: both.slice(0, cut), hash: both.slice(cut + 1) };
}

/** Change the address without adding a step to the history. */
export function replaceHash(hash: string) {
  if (location.hash === hash) return;
  history.replaceState(history.state, "", hash);
  listeners.forEach((f) => f());
}

/** Like useState, but Back finds the value it had. */
export function useKept<T>(name: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => (entries[current]?.ui[name] as T | undefined) ?? initial);
  const set = useCallback(
    (v: T) => {
      entries[current].ui[name] = v;
      setValue(v);
    },
    [name],
  );
  return [value, set];
}

/** Whether this view was reached with Back or Forward, or a reload, rather than a link. */
export const cameBack = () => returned;

/** Top of the page for a new view; the old position when coming back, once the page is tall enough. */
export function settleScroll(): () => void {
  if (!returned) {
    window.scrollTo(0, 0);
    return () => {};
  }
  const y = entries[current].y;
  const until = performance.now() + 3000;
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    for (const e of ["wheel", "touchstart", "keydown", "pointerdown"]) window.removeEventListener(e, stop);
  };
  const go = () => {
    const room = document.documentElement.scrollHeight - window.innerHeight;
    window.scrollTo(0, Math.min(y, room));
    if (room < y && performance.now() < until) frame = requestAnimationFrame(go);
    else stop();
  };
  for (const e of ["wheel", "touchstart", "keydown", "pointerdown"]) window.addEventListener(e, stop, { passive: true });
  go();
  return stop;
}
