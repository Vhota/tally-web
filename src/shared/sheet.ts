import { tidy } from "./text";

/** One line of the spreadsheet. `row` is the number the person sees at its left edge. */
export interface Line {
  row: number;
  cells: string[];
}
/** Which column holds what. Null means the spreadsheet does not have it. */
export interface Mapping {
  areas: (number | null)[];
  code: number | null;
  name: number | null;
  registeredVoters: number | null;
  latitude: number | null;
  longitude: number | null;
  streams: number | null;
}

/**
 * "12,345", "12 345" and "12.345" are all ways to write twelve thousand, and nobody registers part of a
 * voter. Anything unclear stays text, so that the check reports it.
 */
export function readWhole(cell: string): number | string | null {
  const text = tidy(cell);
  if (text === "") return null;
  if (/^\d+$/.test(text)) return Number(text);
  if (/^\d{1,3}([ ,.'’])\d{3}(\1\d{3})*$/.test(text)) return Number(text.replace(/\D/g, ""));
  if (/^\d+\.0{1,2}$/.test(text)) return Number(text);
  return text;
}
export function readDecimal(cell: string): number | string | null {
  const text = tidy(cell).replace("−", "-");
  if (text === "") return null;
  return /^-?\d+([.,]\d+)?$/.test(text) ? Number(text.replace(",", ".")) : text;
}

export function toRows(lines: Line[], mapping: Mapping) {
  const cell = (line: Line, column: number | null) => (column === null ? "" : (line.cells[column] ?? ""));
  return lines.map((line) => ({
    row: line.row,
    areas: mapping.areas.map((column) => cell(line, column)),
    code: cell(line, mapping.code),
    name: cell(line, mapping.name),
    registeredVoters: readWhole(cell(line, mapping.registeredVoters)),
    latitude: readDecimal(cell(line, mapping.latitude)),
    longitude: readDecimal(cell(line, mapping.longitude)),
    streams: readWhole(cell(line, mapping.streams)),
  }));
}

/**
 * Only the letters and numbers, so that spelling matters and punctuation does not. Latin letters lose their
 * accents. In other scripts the marks can be vowels, and without them two names can look the same.
 */
export const plain = (text: string) => tidy(text).toLowerCase().normalize("NFD").replace(/(\p{Script=Latin})\p{M}+/gu, "$1").replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** The column whose heading fits the first pattern that fits any, unless it fits several headings. */
export function findColumn(headings: string[], used: Set<number>, ...patterns: RegExp[]): number | null {
  const names = headings.map(plain);
  for (const pattern of patterns) {
    const found = names.flatMap((name, i) => (name !== "" && !used.has(i) && pattern.test(name) ? [i] : []));
    if (found.length > 1) return null;
    if (found.length === 1) {
      used.add(found[0]!);
      return found[0]!;
    }
  }
  return null;
}
export const exactly = (text: string) => new RegExp(`^${text}$`, "u");

/**
 * A first guess from the headings, for the person to correct. A column is only chosen when exactly one
 * heading fits, because a blank choice is noticed and a wrong one may not be.
 */
export function guessMapping(headings: string[], areaLevels: string[]): Mapping {
  const used = new Set<number>();
  const take = (...patterns: RegExp[]) => findColumn(headings, used, ...patterns);
  const areas = areaLevels.map((level) => {
    const name = plain(level);
    return name === "" ? null : take(exactly(name), exactly(`${name}name`), exactly(`nameof${name}`));
  });
  const place = "(polling|voting)?(station|centre|center)";
  return {
    areas,
    code: take(exactly(`${place}(code|id|number|no)`), /^code$/, /^id$/),
    registeredVoters: take(/^(total|number)?(of)?registered(voters)?(total)?$/, /^(total)?voters$/, /registered/),
    latitude: take(/^latitude$/, /^(gps)?lat$/),
    longitude: take(/^longitude$/, /^(gps)?(lon|lng|long)$/),
    streams: take(/^(number|no)?(of)?streams$/),
    name: take(exactly(`${place}name`), exactly(`nameof${place}`), exactly(place), /^name$/),
  };
}
