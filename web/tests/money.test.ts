import { describe, expect, it } from "vitest";
import { BUDGET_STEPS, COST_STEPS, amountAt, edit, groupDigits, parseAmount, positionOf, snap, stepFrom, tidy } from "../src/lib/money";

/** "1,2|0,000" is a text with the caret where the bar is. */
const read = (s: string) => ({ text: s.replace("|", ""), caret: s.indexOf("|") });
const show = ({ text, caret }: { text: string; caret: number }) => `${text.slice(0, caret)}|${text.slice(caret)}`;

/** What the browser does before we see the edit. */
const press = (from: string, key: string) => {
  const { text, caret } = read(from);
  if (key === "Backspace") return show(edit(text, text.slice(0, Math.max(0, caret - 1)) + text.slice(caret), Math.max(0, caret - 1), "deleteContentBackward"));
  if (key === "Delete") return show(edit(text, text.slice(0, caret) + text.slice(caret + 1), caret, "deleteContentForward"));
  return show(edit(text, text.slice(0, caret) + key + text.slice(caret), caret + key.length, "insertText"));
};

describe("reading an amount", () => {
  it.each([
    ["120000", 120000], ["1,20,000", 120000], ["120,000", 120000], ["₹1,20,000", 120000], ["Rs. 1,20,000/-", 120000], ["INR 80000", 80000], [" 80 000 ", 80000],
    ["80k", 80000], ["80K", 80000], ["80 thousand", 80000], ["1.5 lakh", 150000], ["1.5L", 150000], [".5 lac", 50000], ["2 lakhs", 200000], ["1.25 crore", 12500000], ["0", 0],
    ["1200.6", 1201],
  ])("%s", (text, n) => expect(parseAmount(text)).toBe(n));
  it.each(["", "₹", "lakh", "80x", "1.2.3", "-5000", "80k 5", "constructor", "1constructor", "1e5"])("not an amount: %s", (text) => expect(parseAmount(text)).toBeNull());
});

describe("typing in the middle of an amount", () => {
  it.each([
    ["1,|20,000", "5", "15|,20,000"],
    ["1,2|0,000", "7", "12,7|0,000"],
    ["|1,20,000", "3", "3|1,20,000"],
    ["1,20,000|", "0", "12,00,000|"],
    ["|", "8", "8|"],
    ["0|", "5", "5|"],
  ])("%s, then %s", (from, key, to) => expect(press(from, key)).toBe(to));

  it.each([
    ["1,2|0,000", "1|0,000"],
    ["1,20,|000", "12|,000"], // over a comma: the digit before it goes
    ["1,|20,000", "|20,000"],
    ["1,20,000|", "12,000|"],
    ["|1,20,000", "|1,20,000"],
    ["5|", "|"],
  ])("backspace at %s", (from, to) => expect(press(from, "Backspace")).toBe(to));

  it.each([
    ["1|,20,000", "1|0,000"], // the digit after the comma goes
    ["1,|20,000", "1|0,000"],
    ["1,20,000|", "1,20,000|"],
  ])("delete at %s", (from, to) => expect(press(from, "Delete")).toBe(to));

  it("types a whole number from nothing, digit by digit", () => {
    let s = "|";
    for (const d of "175000") s = press(s, d);
    expect(s).toBe("1,75,000|");
    for (let i = 0; i < 6; i++) s = press(s, "Backspace");
    expect(s).toBe("|");
  });
  it("changes one digit and nothing else, wherever it is", () => {
    const text = groupDigits(1234567);
    for (let i = 1; i <= text.length; i++) {
      if (text[i - 1] === ",") continue;
      const gone = press(`${text.slice(0, i)}|${text.slice(i)}`, "Backspace");
      const back = press(gone, text[i - 1]);
      expect(back.replace("|", "")).toBe(text);
      expect(back.replace(/,/g, "")).toBe(`${text.slice(0, i)}|${text.slice(i)}`.replace(/,/g, ""));
    }
  });
  it("leaves shorthand alone while it is typed", () => {
    let s = "|";
    for (const c of "1.5 lakh") s = press(s, c);
    expect(s).toBe("1.5 lakh|");
  });
  it("drops leading zeros and digits past any real amount", () => {
    expect(tidy("007500", 6)).toEqual({ text: "7,500", caret: 5 });
    expect(parseAmount(tidy("9".repeat(30), 30).text)).toBe(999_999_999_999);
  });
});

describe("steps", () => {
  it("go to the next round amount", () => {
    expect(stepFrom(120000, 1, BUDGET_STEPS)).toBe(125000);
    expect(stepFrom(123400, 1, BUDGET_STEPS)).toBe(125000);
    expect(stepFrom(123400, -1, BUDGET_STEPS)).toBe(120000);
    expect(stepFrom(0, -1, COST_STEPS)).toBe(0);
  });
  it.each([["budget", BUDGET_STEPS, 5000, 5_000_000], ["cost", COST_STEPS, 0, 1_000_000]] as const)("lead up and back down through the same %s amounts", (_, steps, from, to) => {
    const up = [from as number];
    while (up[up.length - 1] < to) up.push(stepFrom(up[up.length - 1], 1, steps));
    const down = [up[up.length - 1]];
    while (down[down.length - 1] > from) down.push(stepFrom(down[down.length - 1], -1, steps));
    expect(down.reverse()).toEqual(up);
    for (const v of up) expect(snap(v, steps)).toBe(v);
  });
});

describe("the slider's scale", () => {
  it("runs from end to end, always upwards, and back to the same amount", () => {
    expect(positionOf(5000)).toBe(0);
    expect(positionOf(5_000_000)).toBe(1);
    expect(positionOf(1)).toBe(0);
    let last = -1;
    for (let v = 5000; v <= 5_000_000; v = stepFrom(v, 1, BUDGET_STEPS)) {
      expect(positionOf(v)).toBeGreaterThan(last);
      last = positionOf(v);
      expect(amountAt(last)).toBeCloseTo(v, 4);
    }
  });
});
