import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { Hono, type MiddlewareHandler } from "hono";
import { checkFigures, sum, turnoutOf } from "../shared/checks";
import { asFigures, type FormFigures } from "../shared/compare";
import { csvRow } from "../shared/csv";
import { foldCase } from "../shared/text";
import { throttle } from "./auth";
import { ApiError, type App, type Ctx, invalid, notFound, readBody } from "./http";
import { areaPaths, byName } from "./tallies";
import { oneOf, queryNumber, text } from "./validate";

/**
 * What anyone can see of a published tally. A crowd may be watching, so finished answers are shared: each
 * server process keeps them for a moment, and the database keeps them until something changes.
 */
export interface Published {
  id: string; structureId: string; name: string; country: string; electionDate: string; levels: string; status: string; team: string; stationCount: number; revision: number;
}
export interface Contest { id: string; name: string; areaId: number | null; lastId: number | null; stations: number; officialPublic: number }
interface Kept { until: number; value: unknown }

/** An answer is at most this old, plus the time between two rounds of adding up. */
const MOMENT = 2000;
const kept = new Map<string, Kept>();
/** A process has 128 MB for everything it does, so only this many characters of answers stay in it. */
const ROOM = 20_000_000;
let used = 0;
export function keep<T>(key: string, value: T, { moment = MOMENT, size = 1000 } = {}): T {
  used += size;
  if (used > ROOM) {
    kept.clear();
    used = size;
  }
  kept.set(key, { until: Date.now() + moment, value });
  return value;
}
export const fresh = <T>(key: string) => {
  const found = kept.get(key);
  return found && found.until > Date.now() ? (found.value as T) : undefined;
};

const PUBLISHED = `SELECT t.id, t.structure_id AS structureId, t.name, t.country, t.election_date AS electionDate, s.levels, t.status, m.name AS team,
    s.station_count AS stationCount, t.revision
  FROM tallies t JOIN structures s ON s.id = t.structure_id JOIN teams m ON m.id = t.team_id
  WHERE t.id = ? AND t.visibility = 'public' AND t.suspended IS NULL AND t.status IN ('open', 'closed')`;
async function published(c: Ctx): Promise<Published> {
  const id = c.req.param("tallyId")!;
  if (!/^[\w-]{1,40}$/.test(id)) throw notFound();
  const key = `tally ${id}`;
  let tally = fresh<Published | null>(key);
  if (tally === undefined) {
    tally = keep(key, await c.env.DB.prepare(PUBLISHED).bind(id).first<Published>());
  }
  if (!tally) throw notFound();
  return tally;
}

export const contestsQuery = (c: Ctx, tally: { id: string; structureId: string }) =>
  c.env.DB.prepare(
    `SELECT k.id, k.name, k.area_id AS areaId, a.last_id AS lastId, coalesce(a.station_count, s.station_count) AS stations, k.official_public AS officialPublic
     FROM contests k JOIN structures s ON s.id = ?1 LEFT JOIN areas a ON a.structure_id = ?1 AND a.id = k.area_id WHERE k.tally_id = ?2 ORDER BY k.seq`,
  ).bind(tally.structureId, tally.id);
async function contestsOf(c: Ctx, tally: Published): Promise<Contest[]> {
  const key = `contests ${tally.id} ${tally.revision}`;
  return fresh<Contest[]>(key) ?? keep(key, (await contestsQuery(c, tally).all<Contest>()).results);
}
/** The published tally and the contest that a visitor asks for. */
export async function publicContest(c: Ctx) {
  const tally = await published(c);
  const contests = await contestsOf(c, tally);
  const id = c.req.query("contestId");
  const contest = id === undefined ? contests[0] : contests.find((one) => one.id === id);
  if (!contest) throw notFound();
  return { tally, contests, contest };
}
interface Area { id: number; lastId: number; stations: number }
/** The areas, as a range of ids, where the contest and the chosen area overlap. */
async function rangeOf(c: Ctx, tally: Published, contest: Contest): Promise<{ from: number; to: number; stations: number; area: Area | null }> {
  const whole = contest.areaId === null ? { from: 0, to: Number.MAX_SAFE_INTEGER, stations: contest.stations } : { from: contest.areaId, to: contest.lastId!, stations: contest.stations };
  const areaId = queryNumber(c.req.query("areaId"), "areaId", 0, Number.MAX_SAFE_INTEGER);
  if (areaId === undefined) return { ...whole, area: null };
  const area = await c.env.DB.prepare("SELECT id, last_id AS lastId, station_count AS stations FROM areas WHERE structure_id = ? AND id = ?").bind(tally.structureId, areaId).first<Area>();
  if (!area || area.lastId < whole.from || area.id > whole.to) throw notFound();
  // Areas are inside one another or apart, so the smaller of the two is where they overlap.
  return area.id >= whole.from && area.lastId <= whole.to ? { from: area.id, to: area.lastId, stations: area.stations, area } : { ...whole, area };
}

const STATES = ["verified", "disputed", "checking", "partly", "no_form", "not_reported"] as const;
type State = (typeof STATES)[number];
/** What is known about each station for one contest. Its parameters are the tally and the contest. */
export const reported = (stations = "") => `SELECT station_id, count(*) FILTER (WHERE status = 'verified' AND kind = 'result') AS done, max(status = 'disputed') AS disputed,
    max(status = 'waiting') AS waiting, max(status = 'verified' AND kind <> 'result') AS none
  FROM submissions WHERE tally_id = ?1 AND (contest_id = ?2 OR contest_id IS NULL) AND status <> 'rejected' ${stations && `AND station_id IN (${stations})`} GROUP BY station_id`;
export const STATE = `CASE WHEN r.disputed THEN 'disputed' WHEN r.done >= t.streams THEN 'verified' WHEN r.waiting THEN 'checking' WHEN r.done THEN 'partly'
  WHEN r.none THEN 'no_form' ELSE 'not_reported' END`;
const VERIFIED = "s.tally_id = ?1 AND s.contest_id = ?2 AND s.status = 'verified' AND s.kind = 'result'";
const CORRECTED = "EXISTS (SELECT 1 FROM decisions d WHERE d.submission_id = s.id AND d.action = 'correct')";

const feedQuery = (c: Ctx, tally: Published, contest: Contest, limit: number, before?: [string, number]) =>
  c.env.DB.prepare(
    `SELECT s.seq, t.id, t.code, t.name, s.stream, s.verified_at AS verifiedAt, ${CORRECTED} AS corrected
     FROM submissions s JOIN stations t ON t.structure_id = ?3 AND t.id = s.station_id
     WHERE ${VERIFIED} ${before ? "AND (s.verified_at, s.seq) < (?5, ?6)" : ""} ORDER BY s.verified_at DESC, s.seq DESC LIMIT ?4`,
  ).bind(tally.id, contest.id, tally.structureId, limit, ...(before ?? []));
const feedEntry = ({ id, code, name, stream, verifiedAt, corrected }: any) => ({ station: { id, code, name }, stream, verifiedAt, corrected: Boolean(corrected) });

export const candidatesOf = (c: Ctx, contest: Contest) =>
  c.env.DB.prepare("SELECT id, name, party FROM candidates WHERE contest_id = ? ORDER BY position").bind(contest.id);
export interface Candidate { id: string; name: string; party: string | null }

/** Adds everything up in one read of the database, so that all the parts of the answer fit together. */
async function addUp(c: Ctx, tally: Published, contests: Contest[], contest: Contest, { from, to, stations: total, area }: Awaited<ReturnType<typeof rangeOf>>) {
  const db = c.env.DB;
  const parent = area ? area.id : contest.areaId;
  // The area just below the chosen one that holds the station.
  const below = "(SELECT max(a.id) FROM areas a WHERE a.structure_id = ?3 AND a.parent_id IS ?6 AND a.id <= t.area_id)";
  // For a part of the country, the database starts from its stations, and not from every result there is.
  const part = to < Number.MAX_SAFE_INTEGER;
  const within = "t.structure_id = ?3 AND t.area_id BETWEEN ?4 AND ?5";
  const inside = part ? `stations t CROSS JOIN submissions s ON ${within} AND s.station_id = t.id` : `submissions s JOIN stations t ON ${within} AND t.id = s.station_id`;
  const values = [tally.id, contest.id, tally.structureId, from, to, parent];
  const [now, candidates, areas, states, votes, sums, latest, compared] = await db.batch<any>([
    db.prepare(PUBLISHED).bind(tally.id),
    candidatesOf(c, contest),
    db.prepare("SELECT id, name, level, station_count AS total FROM areas WHERE structure_id = ? AND parent_id IS ? AND last_id >= ? AND id <= ?").bind(tally.structureId, parent, from, to),
    db.prepare(`SELECT ${below} AS area, ${STATE} AS state, count(*) AS n FROM (${reported(part ? `SELECT t.id FROM stations t WHERE ${within}` : "")}) r
      JOIN stations t ON ${within} AND t.id = r.station_id GROUP BY 1, 2`).bind(...values),
    db.prepare(`SELECT ${below} AS area, v.key AS candidate, sum(v.value) AS votes FROM ${inside}, json_each(s.counted, '$.votes') v WHERE ${VERIFIED} GROUP BY 1, 2`).bind(...values),
    db.prepare(`SELECT count(*) AS forms, coalesce(sum(s.counted ->> 'valid'), 0) AS valid, coalesce(sum(s.counted ->> 'rejected'), 0) AS rejected,
      coalesce(sum(s.counted ->> 'cast'), 0) AS cast, count(DISTINCT s.station_id) AS stations, count(*) - count(s.counted ->> 'valid') AS noValid,
      count(*) - count(s.counted ->> 'rejected') AS noRejected, count(*) - count(s.counted ->> 'cast') AS noCast FROM ${inside} WHERE ${VERIFIED}`).bind(...values.slice(0, 5)),
    feedQuery(c, tally, contest, 10),
    // Read together with the revision, because the contests in memory can be a moment older.
    db.prepare("SELECT 1 FROM contests k WHERE k.id = ? AND k.official_public AND EXISTS (SELECT 1 FROM official_uploads WHERE contest_id = k.id)").bind(contest.id),
  ]);
  const current = now!.results[0] as Published | undefined;
  if (!current) throw notFound();
  const people = candidates!.results as Candidate[];
  const votesIn = (id?: number) => {
    const found: Record<string, number> = Object.fromEntries(people.map((candidate) => [candidate.id, 0]));
    for (const row of votes!.results) if (id === undefined || row.area === id) found[row.candidate] = (found[row.candidate] ?? 0) + row.votes;
    return found;
  };
  const stations = Object.fromEntries([["total", total], ...STATES.map((state) => [state, 0])]) as Record<State | "total", number>;
  const verified = new Map<number, number>();
  for (const row of states!.results) {
    stations[row.state as State] += row.n;
    if (row.state === "verified") verified.set(row.area, row.n);
  }
  stations.not_reported = total - STATES.slice(0, -1).reduce((sum, state) => sum + stations[state], 0);
  const path = area ? await pathTo(c, tally, area.id) : [];
  const { noValid, noRejected, noCast, ...totals } = sums!.results[0];
  const body = {
    tally: aboutTally(current),
    contests: contests.map(({ id, name }) => ({ id, name })),
    contest: { id: contest.id, name: contest.name, candidates: people },
    path,
    stations,
    totals: { votes: votesIn(), ...totals, missing: { valid: noValid, rejected: noRejected, cast: noCast } },
    areasLevel: areas!.results.length ? (JSON.parse(current.levels) as string[])[areas!.results[0].level] : null,
    areas: areas!.results
      .map((one) => ({ id: one.id, name: one.name, total: Math.min(one.total, total), verified: verified.get(one.id) ?? 0, votes: votesIn(one.id) }))
      .sort((a, b) => byName(a.name, b.name) || a.id - b.id),
    latest: latest!.results.map(feedEntry),
    official: compared!.results.length > 0,
  };
  return { revision: current.revision, body: JSON.stringify(body) };
}
const aboutTally = ({ id, name, country, electionDate, levels, status, team }: Published) => ({ id, name, country, electionDate, levels: JSON.parse(levels) as string[], status, team });
const pathTo = async (c: Ctx, tally: Published, areaId: number) =>
  (await c.env.DB.prepare("SELECT id, name FROM areas WHERE structure_id = ? AND id <= ? AND last_id >= ? ORDER BY id").bind(tally.structureId, areaId, areaId).all<{ id: number; name: string }>()).results;

interface Made { revision: number; body: string }
/** Longer than adding up takes. When a process is cut off in the middle, another one takes over after this. */
const BUSY = 10_000;
const pause = (time: number) => new Promise((resolve) => setTimeout(resolve, time));
/**
 * One process at a time works an answer out. Until it is done, and for a moment after, the others give the
 * answer from before, or wait for the first one.
 */
export async function snapshot(c: Pick<Ctx, "env" | "executionCtx">, tally: Pick<Published, "id" | "revision">, key: string, make: () => Promise<Made>): Promise<string> {
  const memory = `snapshot ${tally.id} ${key}`;
  const remember = (made: Made) => keep(memory, made, { moment: 60_000, size: made.body.length }).body;
  const db = c.env.DB;
  const claim = async (busyUntil?: number) => {
    const until = Date.now() + BUSY;
    const claimed = await (busyUntil === undefined
      ? db.prepare("INSERT INTO snapshots (tally_id, key, revision, busy_until, body) SELECT id, ?2, -1, ?3, '' FROM tallies WHERE id = ?1 ON CONFLICT DO NOTHING").bind(tally.id, key, until)
      : db.prepare("UPDATE snapshots SET busy_until = ?3 WHERE tally_id = ?1 AND key = ?2 AND busy_until = ?4").bind(tally.id, key, until, busyUntil)
    ).run();
    return claimed.meta.changes > 0;
  };
  let claimed = false;
  for (let tries = 0; !claimed; tries++) {
    const held = fresh<Made>(memory);
    if (held && held.revision >= tally.revision) return held.body;
    const before = fresh<string>(`${memory} before`);
    if (before) return before;
    const saved = await db.prepare("SELECT revision, body, busy_until AS busyUntil FROM snapshots WHERE tally_id = ? AND key = ?").bind(tally.id, key).first<Made & { busyUntil: number }>();
    const body = saved?.body ? gunzipSync(Buffer.from(saved.body, "base64")).toString() : undefined;
    if (body && saved!.revision >= tally.revision) return remember({ revision: saved!.revision, body });
    claimed = (!saved || saved.busyUntil <= Date.now()) && (await claim(saved?.busyUntil));
    if (claimed) break;
    // Nobody starts on a new answer before that time, so most of the crowd need not ask the database.
    if (body) return keep(`${memory} before`, body, { moment: Math.min(500, saved!.busyUntil - Date.now()), size: body.length });
    if (tries === 40) throw new ApiError("busy", "Many people are looking at this right now. Try again in a moment.");
    await pause(250);
  }
  const save = (made?: Made) =>
    db
      .prepare(`UPDATE snapshots SET busy_until = ?3${made ? ", revision = ?4, body = ?5" : ""} WHERE tally_id = ?1 AND key = ?2${made ? " AND revision < ?4" : ""}`)
      .bind(tally.id, key, made ? Date.now() + MOMENT : 0, ...(made ? [made.revision, gzipSync(made.body).toString("base64")] : []))
      .run()
      // Visitors still get their answer. It is only not shared.
      .catch((error: Error) => console.error(`Saving a public answer failed: ${error.name}`));
  const work = (async () => {
    try {
      const made = await make();
      await save(made);
      return remember(made);
    } catch (error) {
      await save();
      throw error;
    }
  })();
  // Others wait for this answer, so it is finished even when the visitor who asked for it has left.
  c.executionCtx.waitUntil(work.catch(() => {}));
  return work;
}

const errorsOf = (figures: FormFigures, registeredVoters: number | null) => checkFigures(asFigures(figures), registeredVoters);
const inOrder = (candidates: Candidate[], votes: Record<string, number>) => Object.fromEntries(candidates.map(({ id }) => [id, votes[id] ?? 0]));

const DOWNLOAD_PAGE = 1000;
async function* download(c: Ctx, tally: Published, contest: Contest, candidates: Candidate[], csv: boolean): AsyncGenerator<string> {
  const about = aboutTally(tally);
  if (csv) {
    yield "\uFEFF" + csvRow([
      ...about.levels.slice(0, -1), "Station code", "Station name", "Registered voters", "Stream",
      ...candidates.map(({ name, party }) => (party ? `${name} (${party})` : name)), "Valid", "Rejected", "Cast", "Errors on form", "Corrected", "Verified at",
    ]);
  } else {
    const notice = `An unofficial count by ${tally.team}. It is not the official result.`;
    yield `${JSON.stringify({ tally: about, contest: { id: contest.id, name: contest.name, candidates }, notice }).slice(0, -1)},"results":[`;
  }
  let after: [number, number] = [-1, 0];
  let first = true;
  for (;;) {
    const page = await c.env.DB.prepare(
      `SELECT t.id, t.area_id AS areaId, t.code, t.name, t.registered_voters AS registeredVoters, s.stream, s.counted, s.verified_at AS verifiedAt, ${CORRECTED} AS corrected
       FROM submissions s INDEXED BY submissions_one_verified JOIN stations t ON t.structure_id = ?3 AND t.id = s.station_id
       WHERE ${VERIFIED} AND s.contest_id IS NOT NULL AND (s.station_id, s.stream) > (?4, ?5) ORDER BY s.station_id, s.stream LIMIT ${DOWNLOAD_PAGE}`,
    ).bind(tally.id, contest.id, tally.structureId, ...after).all<any>();
    const paths = await areaPaths(c, tally.structureId, page.results.map((row) => row.areaId));
    let chunk = "";
    for (const row of page.results) {
      const figures = JSON.parse(row.counted) as FormFigures;
      const { valid, rejected, cast } = figures;
      const errors = errorsOf(figures, row.registeredVoters);
      const areaPath = paths.get(row.areaId)!;
      if (csv) {
        chunk += csvRow([
          ...areaPath, row.code, row.name, row.registeredVoters, row.stream, ...candidates.map(({ id }) => figures.votes[id] ?? null), valid, rejected, cast,
          errors.join(" "), row.corrected ? "yes" : "no", row.verifiedAt,
        ]);
      } else {
        chunk += (first ? "" : ",") + JSON.stringify({
          station: { code: row.code, name: row.name, registeredVoters: row.registeredVoters, areaPath }, stream: row.stream,
          votes: candidates.map(({ id, name, party }) => ({ candidate: name, party, votes: figures.votes[id] ?? 0 })),
          valid, rejected, cast, errors, corrected: Boolean(row.corrected), verifiedAt: row.verifiedAt,
        });
      }
      first = false;
    }
    if (chunk) yield chunk;
    if (page.results.length < DOWNLOAD_PAGE) break;
    const last = page.results.at(-1);
    after = [last.id, last.stream];
  }
  if (!csv) yield "]}";
}

/** Any website may read these answers, and nothing between here and the reader may keep an old one. */
export const forEveryone: MiddlewareHandler<App> = async (c, next) => {
  if (c.req.method === "GET") c.header("Access-Control-Allow-Origin", "*");
  c.header("Cache-Control", "no-cache");
  await next();
};
export const publicResults = new Hono<App>()
  .use(forEveryone)
  .get("/:tallyId/results", async (c) => {
    const { tally, contests, contest } = await publicContest(c);
    const areaId = queryNumber(c.req.query("areaId"), "areaId", 0, Number.MAX_SAFE_INTEGER);
    // An area that does not exist ends here, before anything is saved for it.
    const range = await rangeOf(c, tally, contest);
    const body = await snapshot(c, tally, `${contest.id} ${areaId ?? ""}`, () => addUp(c, tally, contests, contest, range));
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    c.header("ETag", etag);
    // A proxy that compresses the answer marks the tag as weak.
    if ((c.req.header("If-None-Match") ?? "").split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) return c.body(null, 304);
    return c.body(body, 200, { "Content-Type": "application/json" });
  })

  .get("/:tallyId/stations", async (c) => {
    const { tally, contest } = await publicContest(c);
    const { from, to } = await rangeOf(c, tally, contest);
    const query = c.req.query();
    const limit = queryNumber(query.limit, "limit", 1, 100) ?? 50;
    const cursor = queryNumber(query.cursor, "cursor", 0, Number.MAX_SAFE_INTEGER) ?? -1;
    const code = query.code === undefined ? undefined : foldCase(text(query.code, "code", 1, 60));
    const db = c.env.DB;
    const key = `stations ${tally.id} ${tally.revision} ${contest.id} ${from} ${to} ${cursor} ${limit} ${code ?? ""}`;
    const held = fresh<string>(key);
    if (held) return c.body(held, 200, { "Content-Type": "application/json" });
    const page = await db.prepare(
      `SELECT id, area_id AS areaId, code, name FROM stations WHERE structure_id = ? AND id > ? AND area_id BETWEEN ? AND ? ${code === undefined ? "" : "AND code_key = ?"} ORDER BY id LIMIT ?`,
    ).bind(tally.structureId, cursor, from, to, ...(code === undefined ? [] : [code]), limit + 1).all<{ id: number; areaId: number; code: string; name: string }>();
    const shown = page.results.slice(0, limit);
    const [paths, details, candidates] = await Promise.all([
      areaPaths(c, tally.structureId, shown.map((station) => station.areaId)),
      statesOf(c, tally, contest, shown.map((station) => station.id)),
      candidatesOf(c, contest).all<Candidate>(),
    ]);
    const body = JSON.stringify({
      stations: shown.map(({ id, areaId, code, name }) => {
        const { state, forms } = details.get(id)!;
        const votes = forms.length ? inOrder(candidates.results, forms.reduce((sum, form) => {
          for (const [candidate, n] of Object.entries(form.votes)) sum[candidate] = (sum[candidate] ?? 0) + n;
          return sum;
        }, {} as Record<string, number>)) : null;
        return { id, code, name, areaPath: paths.get(areaId), state, votes };
      }),
      nextCursor: page.results.length > limit ? shown.at(-1)!.id : null,
    });
    return c.body(keep(key, body, { size: body.length }), 200, { "Content-Type": "application/json" });
  })

  .get("/:tallyId/stations/:stationId", async (c) => {
    const { tally, contest } = await publicContest(c);
    const stationId = c.req.param("stationId");
    if (!/^\d{1,15}$/.test(stationId)) throw notFound();
    const db = c.env.DB;
    const { from, to } = await rangeOf(c, tally, contest);
    const station = await db.prepare(
      "SELECT id, area_id AS areaId, code, name, registered_voters AS registeredVoters FROM stations WHERE structure_id = ? AND id = ? AND area_id BETWEEN ? AND ?",
    ).bind(tally.structureId, Number(stationId), from, to).first<{ id: number; areaId: number; code: string; name: string; registeredVoters: number | null }>();
    if (!station) throw notFound();
    const answer = await snapshot(c, tally, `station ${contest.id} ${station.id}`, async () => {
      const [now, states, verified, corrections, photos, none, candidates] = await db.batch<any>([
        db.prepare("SELECT revision FROM tallies WHERE id = ?").bind(tally.id),
        stateQuery(c, tally, contest, [station.id]),
        db.prepare(`SELECT s.id, s.stream, s.counted, s.photos_public AS shown, s.verified_at AS verifiedAt FROM submissions s WHERE ${VERIFIED} AND s.station_id = ?3 ORDER BY s.stream`).bind(tally.id, contest.id, station.id),
        db.prepare(`SELECT s.id, d.changes, d.reason, d.at FROM submissions s JOIN decisions d ON d.submission_id = s.id AND d.action = 'correct' WHERE ${VERIFIED} AND s.station_id = ?3 ORDER BY d.seq`)
          .bind(tally.id, contest.id, station.id),
        db.prepare(`SELECT s.id, p.id AS photo FROM submissions s JOIN photos p ON p.submission_id = s.id WHERE ${VERIFIED} AND s.photos_public AND s.station_id = ?3 ORDER BY p.position`).bind(tally.id, contest.id, station.id),
        db.prepare(`SELECT kind FROM submissions WHERE tally_id = ? AND station_id = ? AND (contest_id = ? OR contest_id IS NULL) AND status = 'verified' AND kind <> 'result' ORDER BY verified_at DESC, seq DESC LIMIT 1`)
          .bind(tally.id, station.id, contest.id),
        candidatesOf(c, contest),
      ]);
      if (!now!.results.length) throw notFound();
      const state = states!.results[0].state as State;
      const { areaId, ...about } = station;
      const body = JSON.stringify({
        station: {
          ...about,
          areaPath: (await areaPaths(c, tally.structureId, [areaId])).get(areaId),
          state,
          errors: verified!.results.length > 1 && station.registeredVoters !== null && sum(verified!.results.map((form) => turnoutOf(asFigures(JSON.parse(form.counted))))) > station.registeredVoters
            ? ["station_more_votes_than_voters"] : [],
          noForm: state === "no_form" ? (none!.results[0]?.kind ?? null) : null,
          forms: verified!.results.map((form) => {
            const figures = JSON.parse(form.counted) as FormFigures;
            return {
              stream: form.stream, votes: inOrder(candidates!.results, figures.votes), valid: figures.valid, rejected: figures.rejected, cast: figures.cast,
              errors: errorsOf(figures, station.registeredVoters),
              corrections: corrections!.results.filter((one) => one.id === form.id).map(({ changes, reason, at }) => ({ changes: JSON.parse(changes), reason, at })),
              photos: photos!.results.filter((one) => one.id === form.id).map(({ photo }) => ({ id: photo })),
              photosWithheld: !form.shown,
              verifiedAt: form.verifiedAt,
            };
          }),
        },
      });
      return { revision: now!.results[0].revision as number, body };
    });
    return c.body(answer, 200, { "Content-Type": "application/json" });
  })

  .get("/:tallyId/feed", async (c) => {
    const { tally, contest } = await publicContest(c);
    const limit = queryNumber(c.req.query("limit"), "limit", 1, 100) ?? 50;
    const cursor = c.req.query("cursor");
    const before = cursor === undefined ? undefined : /^([\d-]{10}T[\d:.]{12}Z)_(\d{1,15})$/.exec(cursor);
    if (before === null) throw invalid("cursor", "The cursor is not valid.");
    const found = (await feedQuery(c, tally, contest, limit + 1, before && [before[1]!, Number(before[2])]).all<any>()).results;
    const last = found[limit - 1];
    return c.json({ entries: found.slice(0, limit).map(feedEntry), nextCursor: found.length > limit ? `${last.verifiedAt}_${last.seq}` : null });
  })

  .get("/:tallyId/photos/:photoId", async (c) => {
    const tally = await published(c);
    const photo = await c.env.DB.prepare(
      "SELECT p.storage_key AS key FROM photos p JOIN submissions s ON s.id = p.submission_id WHERE p.id = ? AND p.tally_id = ? AND s.status = 'verified' AND s.photos_public",
    ).bind(c.req.param("photoId"), tally.id).first<{ key: string }>();
    const file = photo && (await c.env.PHOTOS.get(photo.key));
    if (!file) throw notFound();
    return c.body(file.body, 200, { "Content-Type": "image/jpeg", "Content-Length": String(file.size), "X-Content-Type-Options": "nosniff", "Cache-Control": "public, max-age=5" });
  })

  .get("/:tallyId/download", async (c) => {
    const { tally, contest } = await publicContest(c);
    const csv = oneOf(c.req.query("format") ?? "csv", "format", ["csv", "json"] as const) === "csv";
    await throttle(c, "download", 29, 60);
    const candidates = (await candidatesOf(c, contest).all<Candidate>()).results;
    const parts = download(c, tally, contest, candidates, csv);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const { value, done } = await parts.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
      cancel: () => void parts.return(undefined),
    });
    // Only plain letters, so that no browser stumbles over the name.
    const name = `${tally.name} ${contest.name}`.normalize("NFD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "results";
    return c.body(body, 200, {
      "Content-Type": csv ? "text/csv; charset=utf-8" : "application/json", "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="${name}.${csv ? "csv" : "json"}"`,
    });
  })

  .post("/:tallyId/reports", async (c) => {
    const tally = await published(c);
    const reason = text((await readBody(c)).reason, "reason", 10, 1000);
    await throttle(c, "report", 4, 60);
    await c.env.DB.prepare("INSERT INTO reports (tally_id, reason, at) SELECT id, ?, ? FROM tallies WHERE id = ?").bind(reason, new Date().toISOString(), tally.id).run();
    return c.json({}, 201);
  });

const CHOSEN = "SELECT value FROM json_each(?4)";
const stateQuery = (c: Ctx, tally: Published, contest: Contest, ids: number[]) =>
  c.env.DB.prepare(`SELECT t.id, ${STATE} AS state FROM stations t LEFT JOIN (${reported(CHOSEN)}) r ON r.station_id = t.id WHERE t.structure_id = ?3 AND t.id IN (${CHOSEN})`)
    .bind(tally.id, contest.id, tally.structureId, JSON.stringify(ids));

/** The state of these stations, and the figures of their verified results. */
async function statesOf(c: Ctx, tally: Published, contest: Contest, ids: number[]): Promise<Map<number, { state: State; forms: FormFigures[] }>> {
  const [states, forms] = await c.env.DB.batch<any>([
    stateQuery(c, tally, contest, ids),
    c.env.DB.prepare(`SELECT s.station_id AS id, s.counted FROM submissions s WHERE ${VERIFIED} AND s.station_id IN (SELECT value FROM json_each(?3))`).bind(tally.id, contest.id, JSON.stringify(ids)),
  ]);
  const found = new Map<number, { state: State; forms: FormFigures[] }>(states!.results.map(({ id, state }) => [id, { state, forms: [] }]));
  for (const { id, counted } of forms!.results) found.get(id)!.forms.push(JSON.parse(counted));
  return found;
}
