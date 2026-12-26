/** Helpers for the tests of checking results and of the activity log. They rely only on the contract, docs/CHECKING.md. */
import { expect } from "vitest";
import { type Json, ok, type Res, type User } from "./helpers";
import { type BytesRes, one, type Ready, sendBytes, sendResult, submissionsPath, votes } from "./collecting-helpers";

export type Action = "confirm" | "correct" | "dispute" | "reject";
export const ACTIONS: Action[] = ["confirm", "correct", "dispute", "reject"];
export type State = "waiting" | "verified" | "repeated" | "disputed" | "rejected";
export const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

type Tally = { id: string };

/* Checking */

export const askNext = (by: User, tally: Tally) => by.post(`/api/tallies/${tally.id}/checks/next`, {});
export const next = async (by: User, tally: Tally): Promise<Json> => ok(await askNext(by, tally));

export const decisionsPath = (tally: Tally, id: string) => `${submissionsPath(tally)}/${id}/decisions`;

/** The figures of `result()` are 120, 180, 300, 4 and 304. */
export const figures = (tally: Ready, a: unknown, b: unknown, valid: unknown, rejected: unknown, cast: unknown) => ({
  votes: votes(tally.president, a, b), valid, rejected, cast,
});
export const typed = (tally: Ready) => figures(tally, 120, 180, 300, 4, 304);
export const corrected = (tally: Ready) => figures(tally, 121, 180, 301, 4, 305);

/** A decision with nothing wrong in it. The figures are sent only for a correction. */
export const decision = (tally: Ready, action: Action, version: unknown, change: object = {}): Json => ({
  action,
  version,
  reason: "Compared with the form",
  ...(action === "confirm" || action === "correct" ? { comparedByEye: true } : {}),
  ...(action === "correct" ? corrected(tally) : {}),
  ...change,
});

/** The figures that stand, as `figures()` gives them. */
export function standing(submission: Json): Json {
  const at = (field: string) => submission.comparison.find((row: Json) => row.field === field).standing;
  return {
    votes: Object.fromEntries(submission.votes.map((vote: Json) => [vote.candidateId, at(vote.candidateId)])),
    valid: at("valid"), rejected: at("rejected"), cast: at("cast"),
  };
}

/** Looks at the submission and decides at once. `reader` looks instead when the person deciding may not. */
export async function decide(by: User, tally: Ready, id: string, action: Action, change: object = {}, reader: User = by): Promise<Res> {
  const { version } = await one(reader, tally, id);
  return by.post(decisionsPath(tally, id), decision(tally, action, version, change));
}

const RESULT: Record<Action, State> = { confirm: "verified", correct: "waiting", dispute: "disputed", reject: "rejected" };
/** A decision that must be accepted. */
export async function decided(by: User, tally: Ready, id: string, action: Action, change: object = {}, status = RESULT[action]): Promise<Json> {
  const body = ok(await decide(by, tally, id, action, change), 201);
  expect(body).toEqual({ status, version: expect.any(String) });
  return body;
}

let stream = 0;
/** A result for a form that nobody has reported yet. N1 has 100 streams, so a tally has room for 100 of these. */
export const newForm = (tally: Ready, collector: User, change: Record<string, unknown> = {}) =>
  sendResult(tally, collector, "N1", { stream: (stream++ % 100) + 1, ...change });

/** Brings a new result into a state, decided by the owner. */
export async function inState(tally: Ready, collector: User, state: State): Promise<string> {
  const id = await newForm(tally, collector);
  if (state === "repeated") {
    await decided(tally.owner, tally, await sendResult(tally, collector, "N1", { stream: (await one(tally.owner, tally, id)).stream }), "confirm");
    await decided(tally.owner, tally, id, "confirm", {}, "repeated");
    return id;
  }
  const action = ({ verified: "confirm", disputed: "dispute", rejected: "reject" } as const)[state as Exclude<State, "waiting" | "repeated">];
  if (action) await decided(tally.owner, tally, id, action);
  return id;
}

/* The log. `Client` refuses every response with a key like "hash", so these requests go around it. */

export const logPath = (teamId: string) => `/api/teams/${teamId}/log`;
export const askLog = (by: User, teamId: string, query = ""): Promise<BytesRes> => sendBytes(by, "GET", logPath(teamId) + query);
export const askCheck = (by: User, teamId: string): Promise<BytesRes> => sendBytes(by, "GET", `${logPath(teamId)}/check`);

/** Every entry, oldest first. The check comes first because it links the entries that are not linked yet. */
export async function wholeLog(by: User, teamId: string, tallyId?: string): Promise<Json[]> {
  ok(await askCheck(by, teamId));
  const found: Json[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "100" });
    if (tallyId !== undefined) query.set("tallyId", tallyId);
    if (cursor !== null) query.set("cursor", cursor);
    const page: Json = ok(await askLog(by, teamId, `?${query}`));
    found.push(...page.entries);
    cursor = page.nextCursor;
    if (cursor !== null && page.entries.length === 0) throw new Error("an empty page came with a cursor");
  } while (cursor !== null);
  return found.reverse();
}

/** The entries that `work` adds, oldest first. */
export async function entriesFrom(by: User, teamId: string, work: () => Promise<unknown>): Promise<Json[]> {
  const before = ok(await askCheck(by, teamId)).entries;
  await work();
  return (await wholeLog(by, teamId)).filter((entry) => entry.position > before);
}

/** The hash as anyone with a copy of the log would work it out. */
export async function hashOf(entry: Json): Promise<string> {
  const { previousHash, position, at, by, tallyId, action, detail } = entry;
  const text = JSON.stringify([previousHash, position, at, by.id, tallyId, action, detail]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Checks the whole chain by hand, and that the server comes to the same answer. */
export async function expectSoundLog(by: User, teamId: string): Promise<Json[]> {
  const entries = await wholeLog(by, teamId);
  expect(entries.map((entry) => entry.position)).toEqual(entries.map((_, i) => i + 1));
  let previous = "0".repeat(64);
  for (const entry of entries) {
    expect(entry.previousHash, `previousHash at ${entry.position}`).toBe(previous);
    expect(entry.hash, `hash at ${entry.position}`).toBe(await hashOf(entry));
    previous = entry.hash;
  }
  expect(ok(await askCheck(by, teamId))).toEqual({ ok: true, entries: entries.length, lastHash: previous, brokenAt: null });
  return entries;
}
