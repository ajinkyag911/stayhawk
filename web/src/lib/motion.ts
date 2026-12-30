// Script-driven motion. Durations and curves live in the stylesheet, so there is one set of them, and
// anyone who asks for reduced motion gets none of this. Everything here can be interrupted: a new
// change starts from wherever the last one had got to, and the page always holds the final figures.

import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Whether motion should be left out. Asked each time, because the setting can change. */
export const isStill = () => typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

const known = new Map<string, string>();
const token = (name: string) => {
  if (!known.has(name)) known.set(name, getComputedStyle(document.documentElement).getPropertyValue(name).trim());
  return known.get(name)!;
};
const ms = (name: string) => {
  const v = token(name);
  return parseFloat(v) * (v.endsWith("ms") ? 1 : 1000);
};

const running = new WeakMap<Element, Animation>();
export const stop = (el: Element) => running.get(el)?.cancel();

/** Animate to how the element already is. */
export function play(el: Element, from: Keyframe, speed: "--fast" | "--base" | "--slow" | "--draw" = "--base", curve: "--ease" | "--ease-in" = "--ease-in", to?: Keyframe): Animation | null {
  stop(el);
  if (isStill()) return null;
  const a = el.animate(to ? [from, to] : [from, {}], { duration: ms(speed), easing: token(curve) });
  running.set(el, a);
  return a;
}

/** Marks a figure that has just changed: it slides in from below when it went up, from above when it
 *  went down. The text itself is right from the first frame. */
export function useNudge<T extends HTMLElement>(value: number | null | undefined, quiet = false): RefObject<T> {
  const ref = useRef<T>(null);
  const was = useRef(value);
  useLayoutEffect(() => {
    const before = was.current;
    was.current = value;
    if (before === value || quiet || !ref.current) return;
    play(ref.current, { opacity: 0.1, transform: `translateY(${(value ?? 0) > (before ?? 0) ? "0.28em" : "-0.28em"})` });
  }, [value, quiet]);
  return ref;
}

/** Fades new content in where old content was, without remounting it. */
export function useRefresh<T extends HTMLElement>(key: unknown): RefObject<T> {
  const ref = useRef<T>(null);
  const was = useRef(key);
  useLayoutEffect(() => {
    if (was.current === key) return;
    was.current = key;
    if (ref.current) play(ref.current, { opacity: 0.25 });
  }, [key]);
  return ref;
}

/** Draws a chart from left to right the first time it is on screen, and again when it shows something
 *  else (`key`). It is complete before that and after, so nothing depends on the drawing. */
export function useDraw(ready: boolean, key = ""): RefObject<SVGGElement> {
  const ref = useRef<SVGGElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!ready || !el) return;
    const io = new IntersectionObserver((seen) => {
      if (!seen.some((e) => e.isIntersecting)) return;
      io.disconnect();
      play(el, { clipPath: "inset(-10px 100% -10px -10px)" }, "--draw", "--ease", { clipPath: "inset(-10px -10px -10px -10px)" });
    });
    io.observe(el.ownerSVGElement!);
    return () => io.disconnect();
  }, [ready, key]);
  return ref;
}
