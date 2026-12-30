// Where a hotel is, in a few words.

import type { HotelAbout, Place } from "./types";

/** TripAdvisor writes a locality and then every larger area around it: "Seminyak Kuta District Badung
 *  Regency Bali". The first of these with something before it is where the locality ends, so names
 *  that were cut short on the way work too. */
const LARGER = [
  "(North|South) Goa", "Bardez", "Salcette", "Canacona", "Panjim", "Idukki", "Cochin", "Ernakulam", "Kerala", "Vypin Island",
  "Kathu", "Karon", "Rawai", "Sakhu", "Choeng Thale", "Thalang", "Mueang", "Chonburi", "Kedah",
  "Quang Nam", "Kien Giang", "Son Tra Peninsula", "Duong To", "Duong Dong", "Wilayah",
  "Kuta Kuta District", "Kuta District", "Benoa South Kuta", "(North|South) Kuta", "Canggu", "Badung", "Gianyar", "Karangasem", "Tabanan", "Buleleng", "Klungkung", "Bangli", "Jembrana",
  "Denpasar", "Bukit Peninsula", "Nusa Dua Peninsula", "Kediri", "Gerokgak", "Tegall?alang", "Tampaksiring", "Payangan",
  "Chuo", "Minato", "Chiyoda", "Taito", "Shinjuku", "Shibuya", "Toshima", "Shinagawa", "Sumida", "Koto", "Bunkyo", "Meguro", "Ota", "\\d+ Chome", "\\S+ Prefecture",
  "Greater London", "England", "Ile.de.France", "Lazio", "Bohemia", "Attica", "North Holland", "Eastern Norway",
];
/** Villages of a town people know better than them. */
const HUBS = /^.+ (Ubud|Amed|Lovina Beach|Nusa Penida|Nusa Lembongan|Baga)\b.*$/;
/** Districts that nobody goes by. */
const UNKNOWN = /^(Bardez|Salcette|Mueang|Kien Giang)$/;
const LONGEST = 26;

const larger = new Map<string, RegExp>();
/** Everything from the first larger area on, the names of the place itself among them. */
function after(names: string[]): RegExp {
  const key = names.join();
  if (!larger.has(key)) larger.set(key, new RegExp(` (${[...LARGER, ...names].join("|")})(?= |$).*$`));
  return larger.get(key)!;
}

/** "Calangute, Goa": the locality and the place, without the districts and without repeats. */
export function where({ area }: Pick<HotelAbout, "area">, place?: Pick<Place, "name">): string {
  if (!place) return area;
  const names = place.name.split(" & ");
  area = area.replace("Fort Kochi", "Fort\u00a0Kochi"); // one name, not a fort in Kochi
  if (/^(North|South) Goa\b/.test(area)) return area.slice(0, 9); // all the link says, and enough
  const town = names.length > 1 ? (names.reduce((last, n) => (` ${area} `.lastIndexOf(` ${n} `) > ` ${area} `.lastIndexOf(` ${last} `) ? n : last), names[0])) : place.name;
  const inTown = ` ${area} `.includes(` ${town} `);
  const spot = area.replace(HUBS, "$1").replace(after(names), "").replace(/ (District|Regency|Province)$/, "");
  if (names.length > 1 && names.includes(spot)) return spot; // "Hoi An" says more than the pair
  const known = spot && spot.length <= LONGEST && !UNKNOWN.test(spot) && !place.name.startsWith(spot) && spot !== `${town} Island`;
  return [known ? spot : "", inTown ? town : place.name].filter(Boolean).join(", ");
}
