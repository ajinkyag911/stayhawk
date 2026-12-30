import { Component, createRef, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { inr } from "../lib/format";
import { isStill, play, stop, useNudge } from "../lib/motion";

/** A rupee figure that shows when it has changed. */
export function Amount({ value, quiet }: { value: number; quiet?: boolean }) {
  const ref = useNudge<HTMLSpanElement>(value, quiet);
  return (
    <span className="amount" ref={ref}>
      {inr(value)}
    </span>
  );
}

/** Content that opens and closes in place. It is in the page, at full size, as soon as it opens; only
 *  the way there is animated. While it folds away it keeps what it last showed. */
export function Reveal({ open, id, className, children }: { open: boolean; id?: string; className?: string; children: () => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(open);
  if (open && !present) setPresent(true);
  const content = useRef<ReactNode>(null);
  if (open) content.current = children();
  const was = useRef(open);
  const move = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || was.current === open) return;
    was.current = open;
    const midway = move.current?.playState === "running";
    const start = midway ? el.getBoundingClientRect().height : open ? 0 : el.offsetHeight;
    const shade = midway ? getComputedStyle(el).opacity : open ? 0 : 1;
    move.current?.cancel();
    if (isStill()) {
      if (!open) setPresent(false);
      return;
    }
    el.style.overflow = "clip";
    const end = open ? el.offsetHeight : 0;
    const a = play(el, { height: `${start}px`, opacity: shade }, open ? "--slow" : "--base", "--ease", { height: `${end}px`, opacity: open ? 1 : 0 });
    move.current = a;
    if (a) {
      a.onfinish = () => {
        el.style.overflow = "";
        if (!open) setPresent(false);
      };
    }
  }, [open]);
  // Folding away: out of reach at once, for the keyboard as well.
  useLayoutEffect(() => {
    if (ref.current) ref.current.inert = !open;
  }, [open, present]);
  if (!present) return null;
  return (
    <div ref={ref} id={id} className={className}>
      {content.current}
    </div>
  );
}

const FAR = 280; // about one row and a half
type Spots = Map<string, { top: number; bottom: number }>;

interface ReorderProps {
  /** Changes when the order or the members do, and only then. */
  order: string;
  /** The item someone is working in, if any. The page scrolls along so that it doesn't move. */
  hold?: () => string | null;
  className?: string;
  children: ReactNode;
}

/** Lets items marked with `data-move` settle into a new order. Each starts from where it was on
 *  screen: short moves slide the whole way, long ones only the last stretch, so rows never fly past
 *  each other. New items fade in. */
export class Reorder extends Component<ReorderProps> {
  box = createRef<HTMLDivElement>();
  items = () => [...(this.box.current?.querySelectorAll<HTMLElement>("[data-move]") ?? [])];

  getSnapshotBeforeUpdate(prev: ReorderProps): Spots | null {
    if (prev.order === this.props.order || (isStill() && !this.props.hold?.())) return null;
    const spots: Spots = new Map();
    for (const el of this.items()) {
      const { top, bottom } = el.getBoundingClientRect(); // where it looks to be, even mid-move
      spots.set(el.dataset.move!, { top, bottom });
    }
    return spots;
  }

  componentDidUpdate(_: ReorderProps, __: unknown, before: Spots | null) {
    if (!before) return;
    const els = this.items();
    els.forEach(stop);
    const id = this.props.hold?.();
    const held = id && els.find((el) => el.dataset.move === id);
    const spot = id && before.get(id);
    if (held && spot) window.scrollBy({ top: held.getBoundingClientRect().top - spot.top, behavior: "instant" });
    if (isStill()) return;
    const now = els.map((el) => el.getBoundingClientRect());
    const inView = (r: { top: number; bottom: number }) => r.bottom > 0 && r.top < window.innerHeight;
    els.forEach((el, i) => {
      const old = before.get(el.dataset.move!);
      if (!inView(now[i]) && !(old && inView(old))) return;
      if (!old) {
        play(el, { opacity: 0, transform: "translateY(8px)" }, "--slow");
        return;
      }
      const by = old.top - now[i].top;
      if (Math.abs(by) < 1) return;
      if (Math.abs(by) <= FAR) play(el, { transform: `translateY(${by}px)` }, "--slow", "--ease");
      else play(el, { opacity: 0.2, transform: `translateY(${Math.sign(by) * 40}px)` }, "--slow");
    });
  }

  render() {
    return (
      <div ref={this.box} className={this.props.className ?? "contents"}>
        {this.props.children}
      </div>
    );
  }
}
