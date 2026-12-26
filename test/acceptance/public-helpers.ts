/** Helpers for the tests of public results. They rely only on the contract, docs/PUBLISHING.md. */
import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import {
  areaNamed, assign, Client, createTally, type Crew, importStations, type Json, ok, ORIGIN, pause, register, type Res, type Row, stationIds, type User,
} from "./helpers";
import { type BytesRes, collect, createContest, move, type Ready, type Round, result, sent, TWO, upload, votes } from "./collecting-helpers";
import { decided } from "./checking-helpers";

const server = (exports as any).default as { fetch(request: Request): Promise<Response> };

/* Reading without an account */

export const publicPath = (id: string, rest = "") => `/api/public/tallies/${id}${rest}`;

/**
 * One GET by someone without an account, from another website. Every answer is checked for what must hold at
 * every public address.
 */
export async function read(path: string, headers: Record<string, string> = {}, address = new Client().address): Promise<BytesRes> {
  const all = new Headers({ "CF-Connecting-IP": address, Origin: "https://news.example", ...headers });
  const response = await server.fetch(new Request(ORIGIN + path, { headers: all }));
  const bytes = new Uint8Array(await response.arrayBuffer());
  const type = response.headers.get("Content-Type") ?? "";
  // The byte order mark is part of what is tested, so it must survive.
  const text = type.startsWith("image/") ? "" : new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  if (response.status !== 304) expect(response.headers.get("Access-Control-Allow-Origin"), `CORS at ${path}`).toBe("*");
  expect(response.headers.getSetCookie(), `cookies at ${path}`).toEqual([]);
  // A browser or proxy that keeps an answer longer would break the promise of 5 seconds.
  for (const [, seconds] of (response.headers.get("Cache-Control") ?? "").matchAll(/(?:max-age|s-maxage|stale-while-revalidate)=(\d+)/g)) {
    expect(Number(seconds), `Cache-Control at ${path}`).toBeLessThanOrEqual(5);
  }
  return { status: response.status, headers: response.headers, bytes, text, body: type.includes("json") && text ? JSON.parse(text) : null };
}

/** Asks again until `done` is true, because an answer can be up to 5 seconds old. */
export async function eventually(path: string, done: (res: BytesRes) => boolean, headers: Record<string, string> = {}): Promise<BytesRes> {
  const end = Date.now() + 7_000;
  for (;;) {
    const res = await read(path, headers);
    if (done(res)) return res;
    if (Date.now() > end) throw new Error(`${path} still answers ${res.status} after 7 seconds: ${res.text.slice(0, 300)}`);
    await pause(250);
  }
}

/** Every page of a public list. */
export async function pages(path: string, key: "stations" | "entries", query: Record<string, string>): Promise<Json[][]> {
  const found: Json[][] = [];
  let cursor: string | null = null;
  do {
    const page: Json = ok(await read(`${path}?${new URLSearchParams({ ...query, ...(cursor === null ? {} : { cursor }) })}`));
    expect(Object.keys(page).sort()).toEqual([key, "nextCursor"].sort());
    found.push(page[key]);
    cursor = page.nextCursor;
    if (cursor !== null && page[key].length === 0) throw new Error("an empty page came with a cursor");
  } while (cursor !== null);
  return found;
}

/** Every kind of public address, for one tally. */
export const addresses = (id: string, stationId: number, photoId: string, contestId: string): string[] =>
  [
    "/results", `/results?contestId=${contestId}`, "/results?contestId=nothing", "/results?areaId=999999",
    "/stations", "/stations?code=N1", "/stations?limit=0", "/stations?cursor=nonsense",
    `/stations/${stationId}`, "/stations/999999",
    "/feed", "/feed?limit=101",
    `/photos/${photoId}`, "/photos/nothing",
    "/download", "/download?format=json", "/download?format=xml",
  ].map((rest) => publicPath(id, rest));

/* Publishing */

export const visibility = (by: Client, id: string, value: unknown, checkedLaw: unknown = true) =>
  by.post(`/api/tallies/${id}/visibility`, { visibility: value, checkedLaw });

export async function publish(tally: { id: string; owner: User }): Promise<Json> {
  const body = ok(await visibility(tally.owner, tally.id, "public"));
  expect(body.tally).toMatchObject({ id: tally.id, visibility: "public" });
  return body.tally;
}

export const suspend = (by: Client, id: string, suspended: unknown, reason?: unknown) =>
  by.post(`/api/operator/tallies/${id}/suspension`, { suspended, reason });

/**
 * Operators are listed by user id in the settings, and ids are given out by the server. So this registers a
 * user and changes the id. Nothing else in the acceptance tests touches the database.
 */
export async function makeOperator(id: "operator-one" | "operator-two"): Promise<User> {
  const user = await register("operator");
  const { DB } = env as any;
  await DB.batch([
    DB.prepare("PRAGMA defer_foreign_keys = ON"),
    DB.prepare("UPDATE users SET id = ?1 WHERE id = ?2").bind(id, user.id),
    DB.prepare("UPDATE sessions SET user_id = ?1 WHERE user_id = ?2").bind(id, user.id),
  ]);
  user.id = id;
  return user;
}

/* Tallies of any shape */

export interface ContestPlan {
  name: string;
  /** The names from the largest area down, or nothing for a contest held everywhere. */
  area?: string[];
  candidates?: object[];
}
export type OpenTally = Ready & { contests: Json[]; teamId: string };

/** Collecting has started, and the first collector has every station. The first contest is `president`. */
export async function openTally(crew: Crew, teamId: string, levels: string[], stations: Row[], plans: ContestPlan[], round: Round = "open"): Promise<OpenTally> {
  const { owner, collector } = crew;
  const { id } = await createTally(owner, teamId, { levels });
  ok(await importStations(owner, id, stations, { levels }));
  const contests: Json[] = [];
  for (const { name, area, candidates = TWO } of plans) {
    contests.push(await createContest(owner, id, name, area ? (await areaNamed(owner, id, ...area)).id : null, candidates));
  }
  const station = await stationIds(owner, id);
  await assign(owner, id, collector.id, Object.values(station));
  ok(await move(owner, id, "setup", round));
  const { publicKey } = await collect(collector, { id });
  return { id, teamId, owner, publicKey, round, station, contests, president: contests[0], mayor: contests[1], ward: contests[2] };
}

/** The votes of the two candidates, then valid, rejected and cast. */
export type Figures = [number, number, number | null, number | null, number | null];
export const asFigures = (contest: Json, [a, b, valid, rejected, cast]: Figures) => ({ votes: votes(contest, a, b), valid, rejected, cast });

export interface Sent {
  id: string;
  photo: string;
}
export async function sendForm(tally: OpenTally, by: User, code: string, stream: number, figures: Figures, contest: Json = tally.president, change: object = {}): Promise<Sent> {
  const photo = await upload(tally, by);
  const id = await sent(tally, by, result(tally, code, [photo], { contestId: contest.id, stream, ...asFigures(contest, figures), ...change }));
  return { id, photo };
}

/** Sends a form and confirms it, with photos that anyone may see. */
export async function verifiedForm(tally: OpenTally, by: User, code: string, stream: number, figures: Figures, contest: Json = tally.president): Promise<Sent> {
  const form = await sendForm(tally, by, code, stream, figures, contest);
  await decided(tally.owner, tally, form.id, "confirm", { photosPublic: true });
  return form;
}

/** What two answers must share when nobody may tell the two apart. */
export const outside = (res: Res) => ({
  status: res.status,
  text: res.text,
  headers: Object.fromEntries([...res.headers].filter(([name]) => !["date", "age", "cf-ray", "cf-cache-status"].includes(name))),
});
