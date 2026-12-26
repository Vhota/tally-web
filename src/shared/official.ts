/** Reads a spreadsheet of official results, whichever way its columns are laid out. */
import { type Total, TOTALS } from "./compare";
import { exactly, findColumn, type Line, plain, readWhole } from "./sheet";
import { foldCase, tidy } from "./text";

/** What one figure of the file belongs to: a candidate's id or the name of a total. Null leaves it out. */
export type Target = string | null;
export interface OfficialMapping {
  /** `station`, or how many levels of areas name the place of a row. */
  level: "station" | number;
  code: number | null;
  stream: number | null;
  areas: (number | null)[];
  /** Only the rows with this text in this column are read, for a file with several contests. */
  only: { column: number; value: string } | null;
  /** One row for each place, with a column for each figure. Otherwise one row for each candidate at each place. */
  wide: boolean;
  /** For wide files: the column of each candidate and total. */
  columns: Record<string, number | null>;
  /** For the others: which column names the candidate, which one has the votes, and what each name means. */
  name: number | null;
  votes: number | null;
  meaning: Record<string, Target | undefined>;
  /** For the others too: totals that are repeated on every row. */
  totals: Record<Total, number | null>;
}
export interface OfficialRow { row: number; code: string; stream: number | null; areas: string[]; votes: (number | null)[]; valid: number | null; rejected: number | null; cast: number | null }
interface Person { id: string; name: string; party: string | null }

const cell = (line: Line, column: number | null) => (column === null ? "" : tidy(line.cells[column] ?? ""));
const TOTAL_NAMES: Record<Total, RegExp[]> = {
  valid: [exactly("(total)?valid(votes|ballots)?(cast)?"), exactly("totalvalidvotes")],
  rejected: [exactly("(total)?(rejected|spoilt|spoiled|invalid)(votes|ballots|papers|ballotpapers)?")],
  // "Total votes" is not here: in many tables that is the sum of the candidates.
  cast: [exactly("(total)?votes?cast"), exactly("(ballots|votes)?cast")],
};
/** A candidate is found by name, by party or by both, when exactly one fits. */
function whoIs(text: string, people: Person[]): Target {
  const wanted = plain(text);
  if (wanted === "") return null;
  for (const total of TOTALS) if (TOTAL_NAMES[total].some((pattern) => pattern.test(wanted))) return total;
  for (const known of [(one: Person) => [one.name], (one: Person) => [one.party ?? ""], (one: Person) => [one.name + (one.party ?? ""), (one.party ?? "") + one.name]]) {
    const found = people.filter((one) => known(one).some((name) => plain(name) === wanted));
    if (found.length === 1) return found[0]!.id;
    if (found.length > 1) return null;
  }
  return null;
}

/** A first guess, for the person to correct. */
export function guessOfficial(headings: string[], levels: string[], people: Person[]): OfficialMapping {
  const used = new Set<number>();
  const take = (...patterns: RegExp[]) => findColumn(headings, used, ...patterns);
  const columns: Record<string, number | null> = Object.fromEntries([...people.map(({ id }) => id), ...TOTALS].map((field) => [field, null]));
  const twice = new Set<string>();
  headings.forEach((heading, i) => {
    const who = whoIs(heading, people);
    if (who === null) return;
    if (columns[who] !== null) twice.add(who);
    columns[who] = i;
  });
  for (const who of twice) columns[who] = null;
  const place = "((polling|voting)?(station|centre|center)|(polling|voting)district)";
  const areas = levels.slice(0, -1).map((level) => take(exactly(plain(level)), exactly(`${plain(level)}name`)));
  const code = take(exactly(`${place}(code|id|number|no)`), /^(vd|ps)(code|id|number|no)$/, /^code$/, /^id$/);
  const wide = people.some(({ id }) => columns[id] !== null);
  const name = take(/^(candidate|party)(name)?$/, /^(candidate|party)/);
  const votes = take(/^votes$/, exactly("(number|no)?(of)?(valid)?votes"), /votes/);
  return {
    level: code === null && areas.some((area) => area !== null) ? areas.findLastIndex((area) => area !== null) + 1 : "station",
    code, only: null, stream: take(/^streams?(number|no)?$/), areas, wide: wide || name === null || votes === null, columns, name, votes, meaning: {},
    totals: { valid: null, rejected: null, cast: null },
  };
}

/** The rows that are about this contest. */
export const linesOf = (lines: Line[], { only }: Pick<OfficialMapping, "only">) =>
  only ? lines.filter((line) => foldCase(cell(line, only.column)) === foldCase(only.value)) : lines;

/** Every different text in a column, as it is written first. */
export function textsIn(lines: Line[], column: number): string[] {
  const names = new Map<string, string>();
  for (const line of lines) {
    const text = cell(line, column);
    if (text && !names.has(foldCase(text))) names.set(foldCase(text), text);
  }
  return [...names.values()];
}
/** Every name in the column of candidates, with a guess at what it means. */
export const namesIn = (lines: Line[], column: number, people: Person[]): Record<string, Target> =>
  Object.fromEntries(textsIn(lines, column).map((name) => [name, whoIs(name, people)]));

/** Whether the votes cast look like the valid votes: the sum of the candidates in nearly every row that has rejected votes, or does not say. */
export function castLooksValid(rows: OfficialRow[]): boolean {
  const told = rows.filter((row) => row.cast !== null && row.rejected !== 0 && row.votes.every((votes) => votes !== null));
  return told.length > 0 && told.filter((row) => row.cast === row.votes.reduce<number>((sum, votes) => sum + votes!, 0)).length >= told.length * 0.9;
}

const SHOWN = 100;
/** The rows as the server wants them, and everything that is not a clear figure. Nothing is guessed here. */
export function readOfficial(all: Line[], mapping: OfficialMapping, people: Person[]): { rows: OfficialRow[]; errors: string[]; errorCount: number } {
  const lines = linesOf(all, mapping);
  const errors: string[] = [];
  let errorCount = 0;
  const fail = (message: string) => {
    if (++errorCount <= SHOWN) errors.push(message);
  };
  const read = (line: Line, column: number | null): number | null => {
    const value = readWhole(cell(line, column));
    if (typeof value === "string" || (value !== null && !Number.isSafeInteger(value))) {
      // A dash is how many tables write that there is nothing.
      if (!/^[-–—]+$/.test(String(value))) fail(`Row ${line.row}: “${value}” is not a whole number.`);
      return null;
    }
    return value;
  };
  const start = (line: Line): OfficialRow | null => {
    const areas = mapping.level === "station" ? [] : mapping.areas.slice(0, mapping.level).map((column) => cell(line, column));
    const code = mapping.level === "station" ? cell(line, mapping.code) : "";
    if (mapping.level === "station" ? !code : areas.some((name) => !name)) {
      fail(`Row ${line.row}: the place is missing.`);
      return null;
    }
    const stream = mapping.level === "station" && mapping.stream !== null ? read(line, mapping.stream) : null;
    if (mapping.level === "station" && mapping.stream !== null && stream === null) fail(`Row ${line.row}: the stream is missing.`);
    return { row: line.row, code, stream, areas, votes: people.map(() => null), valid: null, rejected: null, cast: null };
  };

  const rows: OfficialRow[] = [];
  if (mapping.wide) {
    for (const line of lines) {
      const row = start(line);
      if (!row) continue;
      row.votes = people.map(({ id }) => read(line, mapping.columns[id] ?? null));
      for (const total of TOTALS) row[total] = read(line, mapping.columns[total] ?? null);
      rows.push(row);
    }
    return { rows, errors, errorCount };
  }

  const meaning = new Map(Object.entries(mapping.meaning).map(([name, target]) => [foldCase(name), target]));
  const position = new Map(people.map(({ id }, i) => [id, i]));
  const found = new Map<string, { row: OfficialRow; given: Set<string> }>();
  for (const line of lines) {
    // A row about another contest can have other totals, so nothing of it is read.
    const target = meaning.get(foldCase(cell(line, mapping.name)));
    if (!target) continue;
    const row = start(line);
    if (!row) continue;
    const key = JSON.stringify([foldCase(row.code), row.stream, row.areas.map(foldCase)]);
    let place = found.get(key);
    if (!place) {
      found.set(key, (place = { row, given: new Set() }));
      rows.push(row);
    }
    for (const total of TOTALS) {
      if (mapping.totals[total] === null) continue;
      const value = read(line, mapping.totals[total]);
      if (value === null) continue;
      if (place.row[total] !== null && place.row[total] !== value) fail(`Row ${line.row}: this place has two different totals.`);
      place.row[total] = value;
    }
    if (place.given.has(target)) fail(`Row ${line.row}: “${cell(line, mapping.name)}” is there twice for the same place.`);
    place.given.add(target);
    const value = read(line, mapping.votes);
    const at = position.get(target);
    if (at === undefined) place.row[target as Total] = value;
    else place.row.votes[at] = value;
  }
  return { rows, errors, errorCount };
}
