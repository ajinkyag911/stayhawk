// Finding hotels by name or area, however the words are written.

import type { Abouts, FinderData } from "./types";

/** Letters that do not come apart into a plain one and an accent. */
const LETTERS: Record<string, string> = { đ: "d", ð: "d", ø: "o", ł: "l", ı: "i", ß: "ss", æ: "ae", œ: "oe", þ: "th" };

/** "Đà Nẵng" is "da nang", "St. Régis" is "st regis", "L'Hôtel" is "lhotel". */
export const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}|['’‘`´.]/gu, "")
    .replace(/[đðøłıßæœþ]/g, (c) => LETTERS[c])
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Words that say nothing about which hotel is meant. "&" is gone already, so "and" must go too. */
const SMALL = new Set(["and", "in", "the", "at", "of", "by", "near", "hotel", "hotels"]);

const wordsOf = (query: string) => fold(query).split(" ").filter(Boolean);

/** Whether there is anything to search for: not in "", and not in "!!!". */
export const isSearch = (query: string) => wordsOf(query).length > 0;

type Index = Map<string, string>;
const names = new WeakMap<FinderData, Index>();
const areas = new WeakMap<Abouts, Index>();

const nameIndex = (data: FinderData) => {
  if (!names.has(data)) {
    const place = new Map(data.places.map((p) => [p.id, fold(`${p.name} ${p.country}`)]));
    names.set(data, new Map(data.hotels.map((h) => [h.key, ` ${fold(h.name)} | ${place.get(h.loc) ?? ""}`])));
  }
  return names.get(data)!;
};
const areaIndex = (about: Abouts) => {
  if (!areas.has(about)) areas.set(about, new Map([...about].map(([key, a]) => [key, ` ${fold(a.area)}`])));
  return areas.get(about)!;
};

/** Whether a hotel is one someone searched for: every word that tells hotels apart starts a word of its name, area or place,
 *  or the whole query does with the spaces put elsewhere ("sea view" and "Seaview"). Null when there
 *  is nothing to search for. */
export function matcher(data: FinderData, about: Abouts | null | undefined, query: string): ((key: string) => boolean) | null {
  const typed = wordsOf(query);
  if (!typed.length) return null;
  const telling = typed.filter((w) => !SMALL.has(w));
  const words = telling.length ? telling : typed;
  const inName = nameIndex(data);
  const inArea = about ? areaIndex(about) : null;
  const whole = new RegExp(` ${[...words.join("")].join(" ?")}`, "u");
  return (key) => {
    const name = inName.get(key) ?? "";
    const area = inArea?.get(key) ?? "";
    return words.every((w) => name.includes(` ${w}`) || area.includes(` ${w}`)) || whole.test(name) || whole.test(area);
  };
}
