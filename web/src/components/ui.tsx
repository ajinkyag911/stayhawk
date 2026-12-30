import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { pctText, photo } from "../lib/format";
import { useNudge } from "../lib/motion";
import { IconChevronDown, IconClose, IconMinus, IconPlus, IconSearch, IconStar } from "./Icons";

/** A price change. Cheaper is the only thing on this site that is green. */
export function Delta({ pct, className = "" }: { pct: number | null | undefined; className?: string }) {
  if (pct == null || !isFinite(pct) || Math.abs(pct) < 0.05) return null;
  return <span className={`delta ${pct < 0 ? "down" : "up"} ${className}`}>{pctText(pct)}</span>;
}

/** Moves smaller than this are as likely chance as news: they rest on a dozen hotels a place. */
const NEWS = 3;
export const isSteady = (pct: number) => Math.abs(pct) < NEWS;

/** How a place's prices moved, in words when it is too little to make anything of. */
export function Move({ pct, same = "About the same" }: { pct: number; same?: string }) {
  return isSteady(pct) ? <span className="muted">{same}</span> : <Delta pct={pct} />;
}

export function Tag({ tone = "plain", children }: { tone?: "plain" | "save" | "warn"; children: ReactNode }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

/** Label and value pairs in a ruled row, for the handful of figures that sum a page up. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="facts">{children}</dl>;
}

export function Fact({ label, children, note }: { label: ReactNode; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="fact">
      <dt>{label}</dt>
      <dd>
        <span className="fact-value">{children}</span>
        {note && <span className="fact-note">{note}</span>}
      </dd>
    </div>
  );
}

/** A few choices side by side, with the marker sliding to the chosen one. */
export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [spot, setSpot] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>("[aria-pressed=true]");
      if (on) setSpot((s) => (s?.x === on.offsetLeft && s.w === on.offsetWidth ? s : { x: on.offsetLeft, w: on.offsetWidth }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  return (
    <div className="seg" role="group" aria-label={label} ref={box}>
      {spot && <span className="seg-mark" style={{ width: spot.w, transform: `translateX(${spot.x}px)` }} />}
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Select({ label, value, onChange, children, hideLabel, className = "" }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode; hideLabel?: boolean; className?: string }) {
  return (
    <label className={`field ${className}`}>
      <span className={hideLabel ? "sr-only" : "field-label"}>{label}</span>
      <span className="select">
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {children}
        </select>
        <IconChevronDown size={16} />
      </span>
    </label>
  );
}

export function Stepper({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const id = useId();
  const shown = useNudge<HTMLOutputElement>(value);
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span className="field-label" id={id}>
        {label}
      </span>
      <span className="stepper">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
          <IconMinus size={16} />
        </button>
        <output aria-live="polite" ref={shown}>
          {value}
        </output>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          <IconPlus size={16} />
        </button>
      </span>
    </div>
  );
}

const REST = 160; // ms without a key before the list answers, so typing never waits for it

/** Words to look for. The list follows once the typing pauses, or at once with Enter. */
export function SearchField({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null); // as typed, until the field is left
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const send = (v: string) => {
    window.clearTimeout(timer.current);
    if (v.trim() !== value) onChange(v.trim());
  };
  const type = (v: string) => {
    setDraft(v);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => send(v), REST);
  };
  const clear = () => {
    setDraft("");
    send("");
    input.current?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      send(e.currentTarget.value);
      if (matchMedia("(pointer: coarse)").matches) e.currentTarget.blur(); // puts a phone's keyboard away
    } else if (e.key === "Escape" && e.currentTarget.value) {
      e.preventDefault();
      clear();
    }
  };
  const shown = draft ?? value;
  return (
    <div className="search" role="search">
      <IconSearch size={20} />
      <input
        ref={input} type="text" inputMode="search" enterKeyHint="search" autoComplete="off" autoCorrect="off" spellCheck={false}
        aria-label={label} placeholder={placeholder} value={shown}
        onChange={(e) => type(e.target.value)} onKeyDown={onKey}
        onBlur={(e) => {
          send(e.target.value);
          setDraft(null);
        }}
      />
      {shown && (
        <button type="button" aria-label="Clear the search" onPointerDown={(e) => e.preventDefault()} onClick={clear}>
          <IconClose size={18} />
        </button>
      )}
    </div>
  );
}

/** Opens more of a list. From the keyboard, focus moves on to the first item that came in. */
export function ShowMore({ list, onMore, className = "btn wide", children }: { list: RefObject<HTMLElement>; onMore: () => void; className?: string; children: ReactNode }) {
  const more = (e: MouseEvent) => {
    const had = list.current?.children.length ?? 0;
    if (e.detail) return onMore();
    flushSync(onMore);
    list.current?.children[had]?.querySelector<HTMLElement>("a:not([tabindex='-1'])")?.focus();
  };
  return (
    <button type="button" className={className} onClick={more}>
      {children}
    </button>
  );
}

const grouped = new Intl.NumberFormat("en-IN");

export function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

export function Rating({ value, count }: { value: number; count?: number }) {
  return (
    <span className="rating">
      <IconStar size={13} />
      <span className="sr-only">Rated </span>
      {value.toFixed(1)}
      <span className="sr-only"> out of 5 on TripAdvisor,</span>
      {count != null && <span className="muted"> {grouped.format(count)} reviews</span>}
    </span>
  );
}

export function SectionHead({ title, sub, action, id }: { title: ReactNode; sub?: ReactNode; action?: ReactNode; id?: string }) {
  return (
    <div className="section-head" data-move={id && `head-${id}`}>
      <div>
        <h2 id={id}>{title}</h2>
        {sub && <p>{sub}</p>}
      </div>
      {action}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}

/** Stands in for a page whose prices are on their way, in roughly the shape it will have. */
/** Holds the page's shape while prices load. What we can already say, its title, is there from the start. */
export function Loading({ title, form }: { title?: ReactNode; form?: boolean }) {
  return (
    <div className="page loading">
      {title ? (
        <header className={form ? "plan-head" : undefined}>
          <h1>{title}</h1>
          <p className="lede" role="status">Getting the latest hotel prices.</p>
          {form && <div className="skeleton loading-form" />}
        </header>
      ) : (
        <>
          <span className="sr-only" role="status">Getting the latest hotel prices.</span>
          <div className="skeleton" style={{ height: 56, width: "min(620px, 85%)" }} />
        </>
      )}
      <div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="loading-row">
            <div className="skeleton" />
            <div>
              <div className="skeleton" style={{ height: 24, width: "min(260px, 70%)" }} />
              <div className="skeleton" style={{ height: 16, width: "min(380px, 90%)" }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** A hotel photo from TripAdvisor at the size it is shown, or a plain block if it will not load. */
export function Photo({ src, alt = "", width = 600, eager }: { src: string | null; alt?: string; width?: number; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const url = photo(src, width);
  return (
    <span className="photo">
      {url && !failed && (
        <img
          src={url} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" className={ready ? "ready" : undefined}
          ref={(el) => {
            if (el?.complete && el.naturalWidth) setReady(true); // already in the cache: no fade
          }}
          onLoad={() => setReady(true)} onError={() => setFailed(true)}
        />
      )}
    </span>
  );
}
