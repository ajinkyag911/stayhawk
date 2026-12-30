import { useCallback, useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type CSSProperties, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";
import { clamp, inr, inrCompact, plural } from "../lib/format";
import { BUDGET_STEPS, amountAt, edit, groupDigits, parseAmount, positionOf, snap, stepFrom, type Steps } from "../lib/money";
import { IconMinus, IconPlus } from "./Icons";

/** Long enough to type the next digit, short enough to feel like an answer. */
const PAUSE = 300;
const HOLD = 400;
const REPEAT = 90;
const NOTE = 4000;

interface MoneyProps {
  value: number;
  min: number;
  max: number;
  steps: Steps;
  /** A new amount, once it has settled. */
  onChange: (v: number) => void;
  /** Each amount passed through on the way there, for whatever should keep up. */
  onPreview?: (v: number) => void;
  /** Where the amount is a guess of ours until someone types one: takes theirs away again. */
  own?: boolean;
  onClear?: () => void;
  label: string;
  hideLabel?: boolean;
  /** What the buttons raise and lower, such as "budget". */
  noun: string;
  className?: string;
}

/** A rupee amount: type it, step it, or paste it. */
export function MoneyInput({ value, min, max, steps, onChange, onPreview, own = true, onClear, label, hideLabel, noun, className = "" }: MoneyProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null); // as typed, until the field is left
  const [ahead, setAhead] = useState<number | null>(null); // stepped to, not yet handed on
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const shown = draft ?? groupDigits(ahead ?? value);

  const latest = useRef({ onChange, onPreview });
  latest.current = { onChange, onPreview };
  const soon = useRef<{ timer: number; v: number; sent?: boolean } | null>(null);
  const noteTimer = useRef(0);
  const start = useRef({ value, own });
  const guess = useRef(!own); // an estimate nobody has clicked into yet

  const drop = () => {
    if (soon.current) window.clearTimeout(soon.current.timer);
    soon.current = null;
  };
  const hand = useCallback((v: number) => {
    drop();
    setAhead(null);
    latest.current.onChange(v);
  }, []);
  const handSoon = (v: number) => {
    drop();
    soon.current = { v, timer: window.setTimeout(() => hand(v), PAUSE) };
  };
  const say = (text: string | null, bad = false, wait = 0) => {
    window.clearTimeout(noteTimer.current);
    if (text == null) setNote(null);
    else if (wait) noteTimer.current = window.setTimeout(() => setNote({ text, bad }), wait);
    else {
      setNote({ text, bad });
      if (!bad) noteTimer.current = window.setTimeout(() => setNote(null), NOTE);
    }
  };
  // Leaving the page mid-number still counts what was typed.
  useEffect(
    () => () => {
      window.clearTimeout(noteTimer.current);
      const left = soon.current;
      drop();
      if (left && !left.sent) latest.current.onChange(left.v);
    },
    [],
  );
  // Our own estimate is back, by "Undo": forget whatever was on its way.
  useEffect(() => {
    if (own) return;
    drop();
    setDraft(null);
    setAhead(null);
    start.current = { value, own };
    guess.current = true;
  }, [own]);

  // The caret goes back beside its digit after every edit, also when the text came out the same.
  const caret = useRef<number | null>(null);
  const [, again] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (caret.current == null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });

  const onType = (e: ChangeEvent<HTMLInputElement>) => {
    const { inputType = "", data = null, isComposing = false } = e.nativeEvent as InputEvent;
    const at = e.target.selectionStart ?? e.target.value.length;
    const next = isComposing ? { text: e.target.value, caret: at } : edit(shown, e.target.value, at, inputType);
    if (!isComposing) caret.current = next.caret;
    again();
    setAhead(null);
    setDraft(next.text);
    const v = parseAmount(next.text);
    if (v != null && v >= min && v <= max) {
      say(null);
      // A pasted amount is complete; a typed one may have another digit coming.
      const whole = /^insertFrom|^$/.test(inputType) || (inputType === "insertText" && (data?.length ?? 0) > 1);
      if (whole) hand(v);
      else handSoon(v);
      return;
    }
    drop();
    if (!next.text) say(null);
    else if (v != null && v > max) say(`The highest is ${inr(max)}`, true);
    else {
      setNote(null);
      say(v == null ? "Type an amount, like 80,000 or 1.2 lakh" : `The lowest is ${inr(min)}`, true, 900); // give them time to finish
    }
  };

  /** Enter, or leaving the field. */
  const settle = (leaving: boolean) => {
    if (draft == null) return;
    const v = parseAmount(draft);
    if (v == null && !leaving && draft) {
      say("Type an amount, like 80,000 or 1.2 lakh", true);
      return;
    }
    if (v != null) {
      const kept = clamp(v, min, max);
      hand(kept);
      start.current = { value: kept, own: true };
      if (kept === v) say(null);
      else say(`Set to ${inr(kept)}, the ${kept === min ? "lowest" : "highest"} it can be`);
    } else {
      drop();
      say(null);
    }
    setDraft(null);
  };

  const step = (by: 1 | -1, times = 1): boolean => {
    let v = (draft != null ? parseAmount(draft) : null) ?? soon.current?.v ?? value;
    for (let i = 0; i < times; i++) v = stepFrom(v, by, steps);
    v = clamp(v, min, max);
    const resting = !soon.current;
    say(null);
    setDraft(null);
    setAhead(v);
    latest.current.onPreview?.(v);
    // The first press answers at once; a run of them counts when it ends.
    if (resting) {
      latest.current.onChange(v);
      const timer = window.setTimeout(() => {
        soon.current = null;
        setAhead(null);
      }, PAUSE);
      soon.current = { v, timer, sent: true };
    } else handSoon(v);
    return v > min && v < max;
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const by = { ArrowUp: 1, PageUp: 1, ArrowDown: -1, PageDown: -1 }[e.key] as 1 | -1 | undefined;
    if (by && !e.altKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      step(by, e.key.startsWith("Page") ? 5 : 1);
    } else if (e.key === "Enter") {
      settle(false);
      if (matchMedia("(pointer: coarse)").matches) e.currentTarget.blur(); // puts a phone's keyboard away
    } else if (e.key === "Escape") {
      const { value: v, own: had } = start.current;
      const changed = draft != null || ahead != null || v !== value;
      drop();
      say(null);
      setDraft(null);
      setAhead(null);
      if (!changed) return;
      e.stopPropagation();
      if (!had && onClear) onClear();
      else latest.current.onChange(v);
    }
  };

  const typed = draft == null ? null : parseAmount(draft);
  const at = ahead ?? (typed != null && typed >= min && typed <= max ? typed : value);
  return (
    <div className={`field money-field ${className}`}>
      <label className={hideLabel ? "sr-only" : "field-label"} htmlFor={id}>
        {label}
      </label>
      <div className="money">
        <Hold label={`Lower ${noun}`} disabled={at <= min} onStep={() => step(-1)}>
          <IconMinus size={16} />
        </Hold>
        <label className="money-text" htmlFor={id}>
          <span aria-hidden="true">₹</span>
          <input
            id={id}
            ref={input}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            role="spinbutton"
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={at}
            aria-valuetext={inr(at)}
            aria-invalid={note?.bad || undefined}
            aria-describedby={`${id}n`}
            value={shown}
            style={{ "--chars": Math.max(1, shown.length) } as CSSProperties}
            onFocus={() => {
              start.current = { value, own };
              guess.current = !own;
            }}
            onClick={(e) => {
              // An estimate is there to be replaced, so the first click takes all of it. Any other
              // click puts the caret where it landed, to change a single digit.
              const box = e.currentTarget;
              if (guess.current && box.selectionStart === box.selectionEnd) box.select();
              guess.current = false;
            }}
            onChange={onType}
            onBlur={() => settle(true)}
            onKeyDown={onKey}
          />
        </label>
        <Hold label={`Raise ${noun}`} disabled={at >= max} onStep={() => step(1)}>
          <IconPlus size={16} />
        </Hold>
        <span className="money-note" id={`${id}n`} role="status" data-on={note ? "" : undefined}>
          {note?.text}
        </span>
      </div>
    </div>
  );
}

/** A button that repeats while it is held. The arrow keys do the same from the field, so it is not a
 *  stop for the Tab key. */
function Hold({ label, disabled, onStep, children }: { label: string; disabled: boolean; onStep: () => boolean; children: ReactNode }) {
  const timer = useRef(0);
  const held = useRef(false);
  const go = useRef(onStep);
  go.current = onStep;
  const end = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => end, [end]);
  const repeat = () => {
    held.current = true;
    if (go.current()) timer.current = window.setTimeout(repeat, REPEAT);
  };
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      disabled={disabled}
      onPointerDown={(e) => {
        held.current = false;
        end();
        if (e.button === 0) timer.current = window.setTimeout(repeat, HOLD);
      }}
      onPointerUp={end}
      onPointerLeave={end}
      onPointerCancel={end}
      onContextMenu={(e) => e.preventDefault()} // a long press on a phone would open a menu
      onClick={() => {
        if (!held.current) go.current();
        held.current = false;
      }}
    >
      {children}
    </button>
  );
}

const NOTCHES = 1000;
const LABELS = [5_000, 50_000, 100_000, 200_000, 500_000, 5_000_000];

/** The budget as a slider, with a mark for every place at the least it would cost. */
export function BudgetSlider({ value, min, max, marks, onPreview, onChange }: { value: number; min: number; max: number; marks: number[]; onPreview: (v: number) => void; onChange: (v: number) => void }) {
  const [held, setHeld] = useState<number | null>(null); // where the thumb is while it is dragged, between round amounts
  const down = useRef(false);
  const soon = useRef(0);
  const last = useRef(value);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => () => window.clearTimeout(soon.current), []);

  const at = held ?? positionOf(value);
  const fits = marks.filter((m) => m <= value).length;
  const letGo = useCallback(() => {
    if (!down.current) return;
    down.current = false;
    window.clearTimeout(soon.current);
    window.removeEventListener("pointerup", letGo);
    window.removeEventListener("pointercancel", letGo);
    setHeld(null);
    latest.current(last.current);
  }, []);
  useEffect(() => () => letGo(), [letGo]);

  const move = (v: number) => {
    last.current = v;
    onPreview(v);
    window.clearTimeout(soon.current);
    soon.current = window.setTimeout(() => latest.current(v), PAUSE / 2);
  };
  const onKey = (e: KeyboardEvent) => {
    const by = { ArrowUp: 1, ArrowRight: 1, PageUp: 5, ArrowDown: -1, ArrowLeft: -1, PageDown: -5 }[e.key];
    let v = value;
    if (by) for (let i = 0; i < Math.abs(by); i++) v = stepFrom(v, by > 0 ? 1 : -1, BUDGET_STEPS);
    else if (e.key === "Home") v = min;
    else if (e.key === "End") v = max;
    else return;
    e.preventDefault();
    move(clamp(v, min, max));
  };
  return (
    <div className="slider" data-held={held != null ? "" : undefined} style={{ "--at": at } as CSSProperties}>
      <div className="slider-box">
        <span className="slider-marks" aria-hidden="true">
          {marks.map((m, i) => (
            <i key={i} className={m <= value ? "in" : undefined} style={{ "--at": positionOf(m) } as CSSProperties} />
          ))}
        </span>
        <span className="slider-track" />
        <span className="slider-fill" />
        <input
          type="range"
          min={0}
          max={NOTCHES}
          step={1}
          value={Math.round(at * NOTCHES)}
          aria-label="Budget, slider"
          aria-valuetext={`${inr(value)}, ${plural(fits, "place")} within it`}
          onPointerDown={() => {
            down.current = true;
            last.current = value;
            window.addEventListener("pointerup", letGo);
            window.addEventListener("pointercancel", letGo);
          }}
          onChange={(e) => {
            const to = Number(e.target.value) / NOTCHES;
            if (down.current) setHeld(to);
            const v = clamp(snap(amountAt(to), BUDGET_STEPS), min, max);
            if (v !== last.current || !down.current) move(v);
          }}
          onKeyDown={onKey}
        />
        <span className="slider-thumb" />
        <span className="slider-bubble" aria-hidden="true">
          <strong>{inr(value)}</strong> {plural(fits, "place")}
        </span>
      </div>
      <span className="slider-scale" aria-hidden="true">
        {LABELS.map((v) => (
          <span key={v} style={{ "--at": positionOf(v) } as CSSProperties}>
            {inrCompact(v)}
          </span>
        ))}
      </span>
    </div>
  );
}
