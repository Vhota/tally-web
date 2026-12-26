import { Hono } from "hono";
import type { Flag } from "../shared/checks";
import { tallyFor, type TallyRow } from "./access";
import { signedIn } from "./auth";
import { compare, type FormFigures } from "../shared/compare";
import { CHECK_STATES, type CheckState, readingState, versionOf } from "./checking";
import { type App, type Ctx, invalid, notFound } from "./http";
import { areaPaths } from "./tallies";
import { oneOf, queryNumber } from "./validate";

/** These depend on other submissions, so they are worked out when someone looks. */
const REPORTED_AGAIN = `EXISTS (SELECT 1 FROM submissions o WHERE o.tally_id = s.tally_id AND o.station_id = s.station_id AND o.id <> s.id
  AND (o.contest_id IS NULL OR s.contest_id IS NULL OR (o.contest_id = s.contest_id AND o.stream = s.stream)))`;
const SAME_FORM = "o.tally_id = s.tally_id AND o.station_id = s.station_id AND o.contest_id = s.contest_id AND o.status <> 'rejected' AND s.status <> 'rejected'";
const REPORTS_DIFFER = `EXISTS (SELECT 1 FROM submissions o WHERE ${SAME_FORM} AND o.stream = s.stream AND o.id <> s.id AND o.standing IS NOT s.standing)`;
const STATION_OVER = `(s.kind = 'result' AND t.registered_voters < s.turnout + (SELECT sum(n) FROM (
  SELECT coalesce(max(o.turnout) FILTER (WHERE o.status = 'verified'), max(o.turnout)) AS n FROM submissions o
  WHERE ${SAME_FORM} AND o.stream <> s.stream AND o.kind = 'result' GROUP BY o.stream)))`;
const sameBy = (column: "sha256" | "source") => `EXISTS (SELECT 1 FROM photos p JOIN photos q ON q.tally_id = p.tally_id AND q.${column} = p.${column}
  JOIN submissions o ON o.id = q.submission_id WHERE p.submission_id = s.id AND o.station_id <> s.station_id)`;
const PHOTO_REUSED = `(${sameBy("sha256")} OR ${sameBy("source")})`;

const SELECT = `SELECT s.seq, s.id, s.kind, s.station_id AS stationId, t.code, t.name AS stationName, t.registered_voters AS registeredVoters, t.area_id AS areaId,
    s.contest_id AS contestId, k.name AS contestName, s.stream, s.flags, ${REPORTED_AGAIN} AS again, ${PHOTO_REUSED} AS reused, ${REPORTS_DIFFER} AS differs, ${STATION_OVER} AS stationOver,
    s.user_id AS userId, u.display_name AS displayName, s.received_at AS receivedAt, s.votes, s.valid, s.rejected, s.cast_votes AS castVotes, s.note,
    s.distance, s.captured_at AS capturedAt, s.status, s.counted, s.decisions, s.standing, s.corrected_by AS correctedBy, s.photos_public AS photosPublic
  FROM submissions s JOIN stations t ON t.structure_id = ? AND t.id = s.station_id JOIN users u ON u.id = s.user_id LEFT JOIN contests k ON k.id = s.contest_id
  WHERE s.tally_id = ?`;
interface Row {
  seq: number; id: string; kind: string; stationId: number; code: string; stationName: string; registeredVoters: number | null; areaId: number;
  contestId: string | null; contestName: string | null; stream: number | null; flags: string; again: number; reused: number; differs: number; stationOver: number | null;
  userId: string; displayName: string; receivedAt: string; votes: string | null; valid: number | null; rejected: number | null; castVotes: number | null;
  note: string | null; distance: number | null; capturedAt: string | null; status: CheckState; counted: string | null; decisions: number;
  standing: string | null; correctedBy: string | null; photosPublic: number;
}

const entry = (row: Row, showSender: boolean) => ({
  id: row.id,
  kind: row.kind,
  station: { id: row.stationId, code: row.code, name: row.stationName },
  contest: row.contestId === null ? null : { id: row.contestId, name: row.contestName },
  stream: row.stream,
  flags: [
    ...(JSON.parse(row.flags) as Flag[]), ...(row.stationOver ? ["station_more_votes_than_voters"] : []), ...(row.reused ? ["photo_reused"] : []),
    ...(row.again ? ["reported_again"] : []), ...(row.differs ? ["reports_differ"] : []),
  ],
  sentBy: showSender ? { id: row.userId, displayName: row.displayName } : null,
  receivedAt: row.receivedAt,
  status: row.status,
});

async function open(c: Ctx): Promise<{ tally: TallyRow; showSender: boolean }> {
  const { tally, role } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager", "checker");
  return { tally, showSender: role !== "checker" };
}

export const results = new Hono<App>()
  .get("/submissions", signedIn, async (c) => {
    const { tally, showSender } = await open(c);
    const query = c.req.query();
    const limit = queryNumber(query.limit, "limit", 1, 100) ?? 50;
    const cursor = queryNumber(query.cursor, "cursor", 0, Number.MAX_SAFE_INTEGER);
    const stationId = queryNumber(query.stationId, "stationId", 0, Number.MAX_SAFE_INTEGER);
    if (query.flagged !== undefined && query.flagged !== "1") throw invalid("flagged", "flagged can only be 1.");
    let where = "";
    const values: unknown[] = [];
    if (cursor !== undefined) {
      where += " AND s.seq < ?";
      values.push(cursor);
    }
    if (stationId !== undefined) {
      where += " AND s.station_id = ?";
      values.push(stationId);
    }
    if (query.status !== undefined) {
      where += " AND s.status = ?";
      values.push(oneOf(query.status, "status", CHECK_STATES));
    }
    if (query.flagged) where += ` AND (s.flags <> '[]' OR ${REPORTED_AGAIN} OR ${PHOTO_REUSED} OR ${STATION_OVER})`;
    const found = await c.env.DB.prepare(`${SELECT}${where} ORDER BY s.seq DESC LIMIT ?`)
      .bind(tally.structureId, tally.id, ...values, limit + 1)
      .all<Row>();
    const page = found.results.slice(0, limit);
    const reported = await c.env.DB.prepare(
      `SELECT count(DISTINCT station_id) AS reported, count(*) FILTER (WHERE status = 'verified') AS verified, count(*) FILTER (WHERE status = 'repeated') AS repeated,
         count(*) FILTER (WHERE status = 'waiting') AS waiting, count(*) FILTER (WHERE status = 'disputed') AS disputed FROM submissions WHERE tally_id = ?`,
    ).bind(tally.id).first();
    return c.json({
      submissions: page.map((row) => entry(row, showSender)),
      nextCursor: found.results.length > limit ? page.at(-1)!.seq : null,
      progress: { stations: tally.stationCount, ...reported },
    });
  })

  .get("/submissions/:id", signedIn, async (c) => {
    const { tally, showSender } = await open(c);
    const db = c.env.DB;
    const row = await db.prepare(`${SELECT} AND s.id = ?`).bind(tally.structureId, tally.id, c.req.param("id")).first<Row>();
    if (!row) throw notFound();
    const candidates = await db
      .prepare("SELECT id, name, party FROM candidates WHERE contest_id = ? ORDER BY position")
      .bind(row.contestId)
      .all<{ id: string; name: string; party: string | null }>();
    const photos = await db.prepare("SELECT id FROM photos WHERE submission_id = ? ORDER BY position").bind(row.id).all<{ id: string }>();
    const [reading, decisions, others] = await db.batch<any>([
      db.prepare("SELECT state, figures, read_at AS readAt FROM readings WHERE submission_id = ?").bind(row.id),
      db
        .prepare(
          `SELECT d.action, d.reason, d.changes, d.at, d.user_id AS userId, u.display_name AS displayName
           FROM decisions d JOIN users u ON u.id = d.user_id WHERE d.submission_id = ? ORDER BY d.seq`,
        )
        .bind(row.id),
      db
        .prepare(
          `SELECT id, kind, status, user_id AS userId, standing FROM submissions
           WHERE tally_id = ? AND station_id = ? AND contest_id = ? AND stream = ? AND id <> ? AND status <> 'rejected' ORDER BY seq`,
        )
        .bind(tally.id, row.stationId, row.contestId, row.stream, row.id),
    ]);
    const read = reading!.results[0] as { state: string; figures: string | null; readAt: string | null } | undefined;
    const typed: FormFigures | null = row.votes === null ? null : { votes: JSON.parse(row.votes), valid: row.valid, rejected: row.rejected, cast: row.castVotes };
    const votes = row.votes === null ? null : (JSON.parse(row.votes) as Record<string, number>);
    const base = entry(row, showSender);
    return c.json({
      submission: {
        ...base,
        station: { ...base.station, registeredVoters: row.registeredVoters, areaPath: (await areaPaths(c, tally.structureId, [row.areaId])).get(row.areaId) },
        votes: votes ? candidates.results.map(({ id, name, party }) => ({ candidateId: id, name, party, votes: votes[id] })) : [],
        valid: row.valid,
        rejected: row.rejected,
        cast: row.castVotes,
        note: row.note,
        capturedAt: row.capturedAt,
        distance: row.distance,
        photos: photos.results,
        version: versionOf(c.env, row.decisions, read?.state ?? null),
        mine: row.userId === c.get("user").id,
        myCorrection: row.correctedBy === c.get("user").id,
        photosPublic: Boolean(row.photosPublic),
        others: others!.results.map(({ id, kind, status, userId, standing }) => ({
          id, kind, status, mine: userId === c.get("user").id, ...(standing ? JSON.parse(standing) : { votes: null, valid: null, rejected: null, cast: null }),
          sameFigures: standing !== null && standing === row.standing,
        })),
        reading: { state: readingState(c.env, read?.state ?? null), readAt: read?.readAt ?? null },
        comparison: typed ? compare(candidates.results.map((candidate) => candidate.id), typed, JSON.parse(row.standing!), read?.figures ? JSON.parse(read.figures) : null) : [],
        counted: row.counted === null ? null : JSON.parse(row.counted),
        decisions: decisions!.results.map(({ action, reason, changes, at, userId, displayName }) => ({
          action, reason, changes: JSON.parse(changes), at, by: showSender ? { id: userId, displayName } : null,
        })),
      },
    });
  })

  .get("/photos/:id", signedIn, async (c) => {
    const { tally } = await open(c);
    const photo = await c.env.DB.prepare("SELECT storage_key AS key FROM photos WHERE id = ? AND tally_id = ? AND submission_id IS NOT NULL")
      .bind(c.req.param("id"), tally.id)
      .first<{ key: string }>();
    const file = photo && (await c.env.PHOTOS.get(photo.key));
    if (!file) throw notFound();
    return c.body(file.body, 200, { "Content-Type": "image/jpeg", "Content-Length": String(file.size), "X-Content-Type-Options": "nosniff" });
  });
