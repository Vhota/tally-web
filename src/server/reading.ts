import { MAX_VOTES } from "../shared/checks";
import { TOTALS } from "../shared/compare";
import type { Env } from "./http";

/**
 * Reads the figures in the photos of a results form with Clairic on Workers AI, which says how sure it is of
 * each number and keeps nothing it is sent. It is only told what to look for, never what the collector typed.
 */
const MODEL = "@cf/cloudflare/clairic";
/** Below this, a figure counts as unread, and the checker compares it by eye. */
const SURE = 0.9;
const LARGEST_PHOTO = 4 * 1024 * 1024;
const ATTEMPTS = 3;
/** An attempt right after a result arrives is cut off soon by Cloudflare. A later one may take longer. */
const FIRST_TRY = 25_000;
const LATER_TRY = 90_000;
/** Longer than any attempt can run. */
const PATIENCE = 2 * 60_000;
/** A scheduled run is cut off after 15 minutes, so it stops starting new work well before that. */
const RUN = 10 * 60_000;

/** The part of the Workers AI binding that is used. */
export interface Reader {
  run(model: string, input: object, options?: { signal?: AbortSignal }): Promise<any>;
}
interface Contest {
  name: string;
  candidates: { id: string; name: string; party: string | null }[];
}
type Figures = Record<string, number | null>;

async function readPhoto(reader: Reader, photo: ArrayBuffer, contest: Contest, signal: AbortSignal): Promise<Figures> {
  const number = (instructions: string) => ({ type: "number", integer: true, minimum: 0, maximum: MAX_VOTES, instructions });
  // Field names have to be plain, so each candidate is c1, c2 and so on.
  const fields = Object.fromEntries([
    ...contest.candidates.map(({ name, party }, i) => [
      `c${i + 1}`,
      number(`The votes written for ${JSON.stringify(name)}${party ? ` of ${JSON.stringify(party)}` : ""}, number ${i + 1} in the list of candidates.`),
    ]),
    ["valid", number("The total number of valid votes.")],
    ["rejected", number("The number of rejected, spoilt or invalid ballots.")],
    ["cast", number("The total number of votes cast, valid and rejected together.")],
  ]);
  const answer = await reader.run(
    MODEL,
    {
      model: "clairic",
      state: `A photo of the results form of one polling station, for the contest ${JSON.stringify(contest.name)}. The figures are often written by hand.`,
      images: [{ content_type: "image/jpeg", base64: Buffer.from(photo).toString("base64") }],
      fields,
    },
    { signal },
  );
  if (typeof answer?.answers !== "object" || answer.answers === null) throw new Error("The reader gave no answers");
  const read = (field: string) => {
    const { value, confidence } = answer.answers[field] ?? {};
    return Number.isInteger(value) && value >= 0 && value <= MAX_VOTES && confidence >= SURE ? (value as number) : null;
  };
  return Object.fromEntries([...contest.candidates.map(({ id }, i) => [id, read(`c${i + 1}`)]), ...TOTALS.map((total) => [total, read(total)])]);
}

/** A form can have several pages, and each figure stands on one of them. Two different answers are no answer. */
export function joinPages(pages: Figures[]): Figures {
  const joined: Figures = {};
  for (const field of Object.keys(pages[0] ?? {})) {
    const found = new Set(pages.map((page) => page[field]).filter((value) => value !== null && value !== undefined));
    joined[field] = found.size === 1 ? [...found][0]! : null;
  }
  return joined;
}

/** Reads one submission, unless someone else is doing that or it has been tried too often. */
export async function readSubmission(env: Env, id: string, allowed = FIRST_TRY) {
  if (!env.AI) return;
  const db = env.DB;
  const now = Date.now();
  const mine = await db
    .prepare(
      `UPDATE readings SET attempts = attempts + 1, tried_at = ? WHERE submission_id = ? AND state = 'waiting' AND attempts < ${ATTEMPTS}
       AND (tried_at IS NULL OR tried_at < ?) RETURNING attempts`,
    )
    .bind(new Date(now).toISOString(), id, new Date(now - PATIENCE).toISOString())
    .first<{ attempts: number }>();
  if (!mine) return;
  try {
    const [contests, candidates, photos] = await db.batch<any>([
      db.prepare("SELECT k.name FROM submissions s JOIN contests k ON k.id = s.contest_id WHERE s.id = ?").bind(id),
      db.prepare("SELECT d.id, d.name, d.party FROM submissions s JOIN candidates d ON d.contest_id = s.contest_id WHERE s.id = ? ORDER BY d.position").bind(id),
      db.prepare("SELECT storage_key AS key FROM photos WHERE submission_id = ? ORDER BY position").bind(id),
    ]);
    if (!contests!.results.length) return; // Deleted meanwhile, with its practice round.
    const contest = { name: contests!.results[0].name, candidates: candidates!.results };
    const signal = AbortSignal.timeout(allowed);
    const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("The reader took too long"))));
    late.catch(() => {});
    const pages: Figures[] = [];
    // Leaving out a page would hide what stands on it, so then nothing is read.
    const sizes = await Promise.all(photos!.results.map(async ({ key }) => (await env.PHOTOS.head(key))?.size ?? 0));
    if (sizes.some((size) => size > LARGEST_PHOTO)) throw new Error("A photo is too large to read");
    // One at a time: a Worker has little memory, and several photos at once could fill it.
    for (const { key } of photos!.results) {
      const file = await env.PHOTOS.get(key);
      if (!file) throw new Error("A photo is missing");
      pages.push(await Promise.race([readPhoto(env.AI, await file.arrayBuffer(), contest, signal), late]));
    }
    await db
      .prepare("UPDATE readings SET state = 'done', figures = ?, read_at = ? WHERE submission_id = ? AND state = 'waiting'")
      .bind(JSON.stringify(joinPages(pages)), new Date().toISOString(), id)
      .run();
  } catch (error) {
    console.error(`Reading a photo failed: ${(error as Error).name}`);
    if (mine.attempts >= ATTEMPTS) await db.prepare("UPDATE readings SET state = 'failed' WHERE submission_id = ? AND state = 'waiting'").bind(id).run();
  }
}

/** Runs every few minutes, for readings that failed or were cut off. */
export async function readWaiting(env: Env) {
  if (!env.AI) return;
  const until = Date.now() + RUN;
  const before = new Date(Date.now() - PATIENCE).toISOString();
  await env.DB.prepare(`UPDATE readings SET state = 'failed' WHERE state = 'waiting' AND attempts >= ${ATTEMPTS} AND tried_at < ?`).bind(before).run();
  const found = await env.DB.prepare("SELECT submission_id AS id FROM readings WHERE state = 'waiting' AND (tried_at IS NULL OR tried_at < ?) ORDER BY tried_at LIMIT 40")
    .bind(before)
    .all<{ id: string }>();
  for (let i = 0; i < found.results.length && Date.now() < until; i += 4) {
    await Promise.all(found.results.slice(i, i + 4).map(({ id }) => readSubmission(env, id, LATER_TRY)));
  }
}
