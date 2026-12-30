// Reading, writing and stepping rupee amounts. Kept apart from the field that uses it so the awkward
// parts, such as where the caret goes, can be tested on their own.

import { clamp } from "./format";

const grouped = new Intl.NumberFormat("en-IN");
export const groupDigits = (n: number) => grouped.format(n);

const UNITS = new Map([
  ["", 1],
  ...["k", "thousand"].map((u) => [u, 1e3] as const),
  ...["l", "lac", "lacs", "lakh", "lakhs"].map((u) => [u, 1e5] as const),
  ...["cr", "crore", "crores"].map((u) => [u, 1e7] as const),
]);

/** The rupees someone means by "1,20,000", "₹80k", "1.5 lakh" or "50000/-"; null if it isn't an amount. */
export function parseAmount(text: string): number | null {
  const plain = text
    .toLowerCase()
    .replace(/[,\s]/g, "")
    .replace(/^(₹|rs\.?|inr)/, "")
    .replace(/\/[-=]$/, "");
  const m = plain.match(/^(\d+\.?\d*|\.\d+)([a-z]*)$/);
  const unit = m && UNITS.get(m[2]);
  return unit ? Math.round(Number(m[1]) * unit) : null;
}

const DIGITS = 12; // far past any limit, short of where numbers lose their last digits
const onlyDigits = (s: string) => s.replace(/\D/g, "");
/** Nothing but digits and what we put between them, so it can be regrouped. */
const isPlain = (s: string) => /^[\d,\s₹]*$/.test(s);

export interface Typed {
  text: string;
  caret: number;
}

/** Groups the digits and keeps the caret beside the digit it was beside. Shorthand such as "1.5 lakh"
 *  is left exactly as typed. */
export function tidy(text: string, caret: number): Typed {
  if (!isPlain(text)) return { text, caret };
  const digits = onlyDigits(text).slice(0, DIGITS);
  if (!digits) return { text: "", caret: 0 };
  const out = grouped.format(Number(digits));
  const zeros = digits.length - onlyDigits(out).length; // leading ones, which go
  let left = Math.max(0, Math.min(onlyDigits(text.slice(0, caret)).length, digits.length) - zeros);
  let at = 0;
  while (left > 0) if (/\d/.test(out[at++])) left--;
  return { text: out, caret: at };
}

/** One edit in the field. Deleting a comma means deleting the digit beyond it: the comma would only
 *  come back, and the key would seem dead. `kind` is the browser's name for the edit. */
export function edit(before: string, after: string, caret: number, kind: string): Typed {
  const onlyComma = isPlain(after) && after.length < before.length && onlyDigits(before) === onlyDigits(after);
  if (onlyComma && kind.startsWith("delete")) {
    if (kind.endsWith("Forward")) {
      const next = after.slice(caret).search(/\d/);
      if (next >= 0) after = after.slice(0, caret + next) + after.slice(caret + next + 1);
    } else {
      const head = after.slice(0, caret).replace(/\d\D*$/, "");
      after = head + after.slice(caret);
      caret = head.length;
    }
  }
  return tidy(after, caret);
}

// ---- steps ----

/** Up to each amount, the size of one step. */
export type Steps = readonly (readonly [upTo: number, step: number])[];

export const BUDGET_STEPS: Steps = [[50_000, 2_500], [200_000, 5_000], [500_000, 10_000], [1_000_000, 25_000], [Infinity, 250_000]];
export const COST_STEPS: Steps = [[5_000, 100], [20_000, 500], [50_000, 1_000], [200_000, 5_000], [Infinity, 10_000]];

/** The next round amount above or below. From 1,23,400 that is 1,25,000 or 1,20,000. */
export function stepFrom(v: number, by: 1 | -1, steps: Steps): number {
  const step = steps.find(([top]) => (by > 0 ? v < top : v <= top))![1];
  return by > 0 ? (Math.floor(v / step) + 1) * step : Math.max(0, (Math.ceil(v / step) - 1) * step);
}

/** The nearest round amount. */
export function snap(v: number, steps: Steps): number {
  const step = steps.find(([top]) => v <= top)![1];
  return Math.round(v / step) * step;
}

// ---- the budget slider's scale ----

/** Where amounts sit along the slider. Most holidays cost ₹50,000 to ₹5,00,000, so most of the length
 *  goes to those; an even scale would squeeze them into its first tenth. */
const SCALE: [amount: number, at: number][] = [[5_000, 0], [50_000, 0.12], [100_000, 0.36], [200_000, 0.62], [500_000, 0.86], [1_000_000, 0.94], [5_000_000, 1]];

const between = (x: number, from: 0 | 1): number => {
  const to = from ? 0 : 1;
  const v = clamp(x, SCALE[0][from], SCALE[SCALE.length - 1][from]);
  const i = Math.max(1, SCALE.findIndex((s) => v <= s[from]));
  const a = SCALE[i - 1];
  const b = SCALE[i];
  return a[to] + ((v - a[from]) / (b[from] - a[from])) * (b[to] - a[to]);
};
export const positionOf = (amount: number) => between(amount, 0);
export const amountAt = (position: number) => between(position, 1);
