/** Helpers for the tests of the comparison with the official results. They rely only on the contract, docs/OFFICIAL.md. */
import { expect } from "vitest";
import { type Client, type Crew, type Json, LEVELS, ok, pause, type Res, row, type Row, unique } from "./helpers";
import { type OpenTally, openTally, publicPath, read } from "./public-helpers";

/** The votes of the two candidates, then valid, rejected and cast. */
export type Line = (number | null)[];
export type State = "same" | "different" | "not_comparable";

export const officialPath = (tally: { id: string }, contest: Json, rest = "") => `/api/tallies/${tally.id}/contests/${contest.id}/official${rest}`;

/* What a team uploads */

const line = ([a = null, b = null, valid = null, rejected = null, cast = null]: Line) => ({ votes: [a, b], valid, rejected, cast });
export const stationRow = (number: number, code: string, figures: Line, stream: number | null = null): Json => ({ row: number, code, stream, areas: null, ...line(figures) });
export const areaRow = (number: number, areas: string[], figures: Line): Json => ({ row: number, code: null, stream: null, areas, ...line(figures) });

/** Every body has another source, so that no two are the same by accident. */
export const file = (contest: Json, level: unknown, rows: unknown, change: object = {}): Json => ({
  source: unique("Commission"),
  url: "https://commission.example/results",
  publishedOn: "2027-05-14",
  level,
  candidates: contest.candidates.map((candidate: Json) => candidate.id),
  rows,
  dryRun: false,
  ...change,
});

export const send = (by: Client, tally: { id: string }, contest: Json, body: unknown): Promise<Res> => by.post(officialPath(tally, contest), body);
/** An upload that must be saved. */
export const uploaded = async (by: Client, tally: { id: string }, contest: Json, level: unknown, rows: Json[], change: object = {}): Promise<Json> =>
  ok(await send(by, tally, contest, file(contest, level, rows, change)), 201).official;
export const overview = async (by: Client, tally: { id: string }, contest: Json): Promise<Json> => ok(await by.get(officialPath(tally, contest)));
export const show = (by: Client, tally: { id: string }, contest: Json, value: unknown) => by.post(officialPath(tally, contest, "/visibility"), { public: value });

/* What the comparison answers */

/** Every page. A page can be short, or even empty, before the last one. */
async function follow(ask: (query: string) => Promise<Res>, query: Record<string, string>): Promise<Json[][]> {
  const found: Json[][] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page: Json = ok(await ask(`?${new URLSearchParams({ ...query, ...(cursor === null ? {} : { cursor }) })}`));
    expect(Object.keys(page).sort()).toEqual(["entries", "nextCursor"]);
    expect(page.entries.length).toBeLessThanOrEqual(Number(query.limit ?? 50));
    found.push(page.entries);
    cursor = page.nextCursor;
    if (cursor !== null && seen.has(cursor)) throw new Error("the same cursor came twice");
    if (cursor !== null) seen.add(cursor);
  } while (cursor !== null);
  return found;
}
export const comparison = async (by: Client, tally: { id: string }, contest: Json, query: Record<string, string> = {}): Promise<Json[]> =>
  (await follow((text) => by.get(officialPath(tally, contest, "/comparison") + text), query)).flat();
export const publicComparison = async (tally: { id: string }, contest: Json, query: Record<string, string> = {}): Promise<Json[]> =>
  (await follow((text) => read(publicPath(tally.id, "/official/comparison") + text), { contestId: contest.id, ...query })).flat();

export const figures = (contest: Json, ours: Line, official: Line): Json[] =>
  [...contest.candidates.map((candidate: Json) => candidate.id), "valid", "rejected", "cast"].map((field, i) => {
    const [a, b] = [ours[i] ?? null, official[i] ?? null];
    return { field, ours: a, official: b, difference: a === null || b === null ? null : a - b };
  });
export const NOTHING: Line = [null, null, null, null, null];

export const placeName = ({ place }: Json): string =>
  place.station ? place.station.code + (place.stream === null ? "" : `/${place.stream}`) : [...place.path, ...(place.area ? [place.area.name] : [])].join("/");
/** `{"N1": "same"}` */
export const states = (entries: Json[]): Record<string, State> => Object.fromEntries(entries.map((entry) => [placeName(entry), entry.state]));

/** Asks the team's summary again until it is as expected, because it can be a few seconds old. */
export async function summaryBecomes(by: Client, tally: { id: string }, contest: Json, expected: object) {
  const end = Date.now() + 7_000;
  for (;;) {
    const { summary } = await overview(by, tally, contest);
    if (Date.now() > end || JSON.stringify(sorted(summary)) === JSON.stringify(sorted(expected))) return expect(summary).toEqual(expected);
    await pause(250);
  }
}
const sorted = (value: object | null) => Object.entries(value ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));

/* Tallies */

export const STATIONS: Row[] = [
  row(0, ["North", "Alpha"], "N1"),
  row(1, ["North", "Alpha"], "N2", { streams: 2 }),
  row(2, ["North", "Beta"], "N3"),
  row(3, ["South", "Delta"], "S1", { streams: 3 }),
  row(4, ["South", "Gamma"], "S2"),
  row(5, ["South", "Gamma"], "S3"),
];
/** The president everywhere, the mayor in North, and the ward in South/Gamma. */
export const officialTally = (crew: Crew, teamId: string, stations = STATIONS): Promise<OpenTally> =>
  openTally(crew, teamId, LEVELS, stations, [{ name: "President" }, { name: "Mayor", area: ["North"] }, { name: "Ward", area: ["South", "Gamma"] }]);
/** One station with one stream, and one contest. */
export const smallTally = (crew: Crew, teamId: string): Promise<OpenTally> =>
  openTally(crew, teamId, LEVELS, [row(0, ["North", "Alpha"], "N1")], [{ name: "President" }]);
