import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { clamp, pctText, photo } from "../lib/format";
import { IconChevronDown, IconMinus, IconPlus, IconStar } from "./Icons";

/** A price change. Cheaper is the only thing on this site that is green. */
export function Delta({ pct, className = "" }: { pct: number | null | undefined; className?: string }) {
  if (pct == null || !isFinite(pct) || Math.abs(pct) < 0.05) return null;
  return <span className={`delta ${pct < 0 ? "down" : "up"} ${className}`}>{pctText(pct)}</span>;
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

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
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
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span className="field-label" id={id}>
        {label}
      </span>
      <span className="stepper">
        <button type="button" aria-label={`Fewer ${label.toLowerCase()}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
          <IconMinus size={16} />
        </button>
        <output aria-live="polite">{value}</output>
        <button type="button" aria-label={`More ${label.toLowerCase()}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          <IconPlus size={16} />
        </button>
      </span>
    </div>
  );
}

const grouped = new Intl.NumberFormat("en-IN");

/** A rupee amount. Takes effect while typing once it is a sensible number, and tidies up on leaving. */
export function MoneyInput({ value, min, max, onChange, label, hideLabel, className = "" }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string; hideLabel?: boolean; className?: string }) {
  const [text, setText] = useState(grouped.format(value));
  const [editing, setEditing] = useState(false);
  const typed = useRef(false);
  useEffect(() => {
    if (!editing) setText(grouped.format(value));
  }, [value, editing]);
  return (
    <label className={`field ${className}`}>
      <span className={hideLabel ? "sr-only" : "field-label"}>{label}</span>
      <span className="money">
        <span aria-hidden="true">₹</span>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={text}
          onFocus={(e) => {
            setEditing(true);
            typed.current = false;
            e.target.select();
          }}
          onChange={(e) => {
            typed.current = true;
            const digits = e.target.value.replace(/\D/g, "").slice(0, 9);
            setText(digits && grouped.format(Number(digits)));
            const n = Number(digits);
            if (digits && n >= min && n <= max) onChange(n);
          }}
          onBlur={() => {
            setEditing(false);
            const digits = text.replace(/\D/g, "");
            if (typed.current && digits) onChange(clamp(Number(digits), min, max));
          }}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      </span>
    </label>
  );
}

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
    <div className="section-head">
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

export function Loading({ label = "Loading prices" }: { label?: string }) {
  return (
    <div className="page loading" role="status">
      <span className="sr-only">{label}</span>
      <div className="skeleton" style={{ height: 44, width: "min(420px, 70%)" }} />
      <div className="skeleton" style={{ height: 72 }} />
      <div className="skeleton" style={{ height: 150 }} />
      <div className="skeleton" style={{ height: 150 }} />
    </div>
  );
}

/** A hotel photo from TripAdvisor at the size it is shown, or a plain block if it will not load. */
export function Photo({ src, alt = "", width = 600, eager }: { src: string | null; alt?: string; width?: number; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  const url = photo(src, width);
  return (
    <span className="photo">
      {url && !failed && (
        <img src={url} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      )}
    </span>
  );
}
