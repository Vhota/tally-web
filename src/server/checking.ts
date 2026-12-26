import { createHash } from "node:crypto";
import { Hono } from "hono";
import { checkFigures, type Flag, MAX_VOTES, turnoutOf } from "../shared/checks";
import { asFigures, compare, figureOf, figuresText, type FormFigures, TOTALS } from "../shared/compare";
import { commit, tallyFor } from "./access";
import { signedIn } from "./auth";
import { type App, ApiError, type Env, forbidden, invalid, isUniqueViolation, notFound, readBody } from "./http";
import { note } from "./log";
import { oneOf, text, wholeNumber } from "./validate";

export const CHECK_STATES = ["waiting", "verified", "repeated", "disputed", "rejected"] as const;
export type CheckState = (typeof CHECK_STATES)[number];
const CHECKERS = ["owner", "manager", "checker"] as const;
const LEADERS = ["owner", "manager"] as const;
/** Counting further would cost more than it tells. */
const COUNTED = 1000;
const KEPT_FOR = 10 * 60_000;

/** Which states each action starts from, and where it leads. */
const ACTIONS = {
  confirm: { from: ["waiting", "disputed"], to: "verified" },
  correct: { from: ["waiting", "disputed", "verified", "repeated"], to: "waiting" },
  dispute: { from: ["waiting"], to: "disputed" },
  reject: { from: ["waiting", "disputed", "verified", "repeated"], to: "rejected" },
} as const satisfies Record<string, { from: readonly CheckState[]; to: CheckState }>;

/** Reading that will not happen, because it is switched off, is the same as none. */
export const readingState = (env: Env, state: string | null) => (state === null || (state === "waiting" && !env.AI) ? "off" : state);
export const versionOf = (env: Env, decisions: number, reading: string | null) => `${decisions}.${readingState(env, reading)}`;

/** Shows later whether figures were altered, without giving them away. */
export const fingerprint = (salt: string, figures: FormFigures | null) =>
  createHash("sha256")
    .update(JSON.stringify([salt, figures && Object.entries(figures.votes).sort(([a], [b]) => (a < b ? -1 : 1)), figures?.valid, figures?.rejected, figures?.cast]))
    .digest("hex");

export function readVotes(value: unknown, candidateIds: string[]): Record<string, number> {
  const votes = value as Record<string, unknown> | null;
  const complete =
    typeof votes === "object" && votes !== null && !Array.isArray(votes) &&
    Object.keys(votes).length === candidateIds.length && candidateIds.every((id) => Object.hasOwn(votes, id));
  if (!complete) throw invalid("votes", "Enter the votes for every candidate.");
  return Object.fromEntries(candidateIds.map((id) => [id, wholeNumber(votes[id], "votes", 0, MAX_VOTES)]));
}

interface Row {
  userId: string; kind: string; stationId: number; contestId: string | null; stream: number | null; status: CheckState; decisions: number; votes: string | null;
  valid: number | null; rejected: number | null; castVotes: number | null; standing: string | null; correctedBy: string | null; flags: string;
  reading: string | null; figures: string | null; salt: string;
}

const otherCounts = () =>
  new ApiError("conflict", "Another report of this form is already verified, and it says something else. Send this one to a manager, who then corrects or rejects one of the two.");

export const checking = new Hono<App>()
  .post("/checks/next", signedIn, async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, ...CHECKERS);
    const db = c.env.DB;
    const userId = c.get("user").id;
    const now = new Date().toISOString();
    const until = new Date(Date.now() + KEPT_FOR).toISOString();
    const free = "tally_id = ?1 AND status = 'waiting' AND user_id <> ?2 AND corrected_by IS NOT ?2 AND (claimed_until IS NULL OR claimed_until <= ?3 OR claimed_by = ?2)";
    const [kept, waiting] = await commit<any>(c, tally.teamId, CHECKERS, [
      db
        .prepare(
          `UPDATE submissions SET claimed_by = ?2, claimed_until = ?4 WHERE id = coalesce(
             (SELECT id FROM submissions INDEXED BY submissions_claimed
                WHERE tally_id = ?1 AND claimed_by = ?2 AND claimed_until > ?3 AND status = 'waiting' AND user_id <> ?2 AND corrected_by IS NOT ?2 ORDER BY seq LIMIT 1),
             (SELECT id FROM submissions WHERE ${free} ORDER BY seq LIMIT 1)) RETURNING id`,
        )
        .bind(tally.id, userId, now, until),
      db.prepare(`SELECT count(*) AS n FROM (SELECT 1 FROM submissions WHERE ${free} LIMIT ${COUNTED})`).bind(tally.id, userId, now),
    ]);
    return c.json({ submissionId: kept!.results[0]?.id ?? null, waiting: waiting!.results[0].n });
  })

  .post("/submissions/:id/decisions", signedIn, async (c) => {
    const { tally, role } = await tallyFor(c, c.req.param("tallyId")!, ...CHECKERS);
    const db = c.env.DB;
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const row = await db
      .prepare(
        `SELECT s.user_id AS userId, s.kind, s.station_id AS stationId, s.contest_id AS contestId, s.stream, s.status, s.decisions, s.votes, s.valid, s.rejected, s.cast_votes AS castVotes, s.standing, s.corrected_by AS correctedBy, s.flags, s.salt,
           r.state AS reading, r.figures FROM submissions s LEFT JOIN readings r ON r.submission_id = s.id WHERE s.id = ? AND s.tally_id = ?`,
      )
      .bind(id, tally.id)
      .first<Row>();
    if (!row) throw notFound();
    if (row.userId === userId) throw new ApiError("forbidden", "You sent this result, so someone else has to check it.");

    const body = await readBody(c);
    const action = oneOf(body.action, "action", ["confirm", "correct", "dispute", "reject"] as const);
    const leads = role !== "checker";
    if (!leads && (action === "reject" || (row.status !== "waiting" && row.status !== "rejected"))) throw forbidden();
    const { from } = ACTIONS[action];
    if (typeof body.version !== "string") throw invalid("version", "Say which version you were looking at.");
    const stale = () => new ApiError("conflict", "This result changed while you were looking at it. Check it again.");
    if (body.version !== versionOf(c.env, row.decisions, row.reading)) throw stale();
    if (!(from as readonly string[]).includes(row.status)) throw new ApiError("conflict", `A ${row.status} result cannot be changed this way.`);
    const reason = action === "confirm" && (body.reason ?? null) === null ? null : text(body.reason, "reason", 3, 500);

    if (action === "confirm" && row.correctedBy === userId) throw new ApiError("forbidden", "You corrected these figures, so someone else has to confirm them.");

    let figures: FormFigures | null = null;
    let flags: string | null = null;
    let changes: { field: string; from: number | null; to: number | null }[] = [];
    let photosPublic = false;
    if (action === "correct" && row.kind !== "result") throw invalid("action", "Only a result has figures to correct.");
    if (action === "confirm" && body.photosPublic !== undefined) {
      if (typeof body.photosPublic !== "boolean") throw invalid("photosPublic", "Say whether the photos can be shown to everyone.");
      photosPublic = body.photosPublic && row.kind === "result";
    }
    if ((action === "confirm" || action === "correct") && row.kind === "result") {
      const typed: FormFigures = { votes: JSON.parse(row.votes!), valid: row.valid, rejected: row.rejected, cast: row.castVotes };
      const standing: FormFigures = JSON.parse(row.standing!);
      const candidates = await db.prepare("SELECT id FROM candidates WHERE contest_id = ? ORDER BY position").bind(row.contestId).all<{ id: string }>();
      const ids = candidates.results.map((candidate) => candidate.id);
      const compared = compare(ids, typed, standing, row.figures === null ? null : JSON.parse(row.figures));
      const different = compared.filter((entry) => entry.state === "different").map((entry) => entry.field);
      const resolved = body.resolved ?? [];
      if (!Array.isArray(resolved) || resolved.length !== different.length || !different.every((field) => resolved.includes(field))) {
        throw invalid("resolved", "Look at every figure that the photo seems to show differently.");
      }
      if (compared.some((entry) => entry.state === "unclear") && body.comparedByEye !== true) {
        throw invalid("comparedByEye", "Compare the figures that could not be read with the photo.");
      }
      figures = standing;
      if (action === "correct") {
        const total = (field: "valid" | "rejected" | "cast") => {
          if (body[field] === undefined) throw invalid(field, "Give every total, or null when the form does not show it.");
          return body[field] === null ? null : wholeNumber(body[field], field, 0, MAX_VOTES);
        };
        const after: FormFigures = { votes: readVotes(body.votes, ids), valid: total("valid"), rejected: total("rejected"), cast: total("cast") };
        figures = after;
        changes = [...ids, ...TOTALS].flatMap((field) => {
          const [before, now] = [figureOf(standing, field), figureOf(after, field)];
          return before === now ? [] : [{ field, from: before, to: now }];
        });
        if (!changes.length) throw invalid("votes", "Nothing was corrected. Confirm the result instead.");
        const station = await db.prepare("SELECT registered_voters AS voters FROM stations WHERE structure_id = ? AND id = ?").bind(tally.structureId, row.stationId).first<{ voters: number | null }>();
        const others = (JSON.parse(row.flags) as Flag[]).filter((flag) => flag === "far_from_station");
        flags = JSON.stringify([...checkFigures(asFigures(after), station!.voters), ...others]);
      }
    }
    const standsAs = figures && figuresText(figures);

    // One form counts once. A second report that says the same is right too, but adds nothing.
    let twin: string | null = null;
    if (action === "confirm" && row.contestId !== null) {
      const other = await db
        .prepare("SELECT id, kind, standing FROM submissions WHERE tally_id = ? AND station_id = ? AND contest_id = ? AND stream = ? AND status = 'verified'")
        .bind(tally.id, row.stationId, row.contestId, row.stream)
        .first<{ id: string; kind: string; standing: string | null }>();
      if (other && (other.kind !== row.kind || other.standing !== standsAs)) throw otherCounts();
      twin = other?.id ?? null;
    }
    const to: CheckState = twin === null ? ACTIONS[action].to : "repeated";
    const counts = to === "verified";

    const allowed = leads && (action === "reject" || row.status !== "waiting") ? LEADERS : CHECKERS;
    const at = new Date().toISOString();
    let results: D1Result[];
    try {
      results = await commit(c, tally.teamId, allowed, [
        db
          .prepare(
            `UPDATE submissions SET status = ?1, counted = ?2, verified_at = ?3, photos_public = ?4, decisions = decisions + 1, claimed_by = NULL, claimed_until = NULL
               ${action === "correct" ? ", standing = ?10, corrected_by = ?8, turnout = ?11, flags = ?12" : ""}
             WHERE id = ?5 AND status = ?6 AND decisions = ?7 AND user_id <> ?8 AND (SELECT state FROM readings WHERE submission_id = submissions.id) IS ?9
               ${twin === null ? "" : "AND EXISTS (SELECT 1 FROM submissions o WHERE o.id = ?10 AND o.status = 'verified' AND o.standing IS submissions.standing)"}`,
          )
          .bind(
            to, counts ? standsAs : null, counts ? at : null, Number(counts && photosPublic), id, row.status, row.decisions, userId, row.reading,
            ...(action === "correct" ? [standsAs, turnoutOf(asFigures(figures!)), flags] : twin === null ? [] : [twin]),
          ),
        db
          .prepare("INSERT INTO decisions (submission_id, user_id, action, reason, changes, at) SELECT ?, ?, ?, ?, ?, ? WHERE changes() > 0")
          .bind(id, userId, action, reason, JSON.stringify(changes), at),
        note(c, tally.teamId, tally.id, "submission.decide", { submissionId: id, decision: action, from: row.status, to, fingerprint: fingerprint(row.salt, figures) }),
        // The ones that said the same as this one have nothing to stand on any more.
        ...(row.status === "verified" && row.contestId !== null
          ? [
              db
                .prepare(
                  `UPDATE submissions SET status = 'waiting', decisions = decisions + 1
                   WHERE tally_id = ? AND station_id = ? AND contest_id = ? AND stream = ? AND status = 'repeated' AND changes() > 0`,
                )
                .bind(tally.id, row.stationId, row.contestId, row.stream),
            ]
          : []),
      ]);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Another report of this form was verified in the same moment. A second look shows whether it says the same.
      throw stale();
    }
    if (!results[0]!.meta.changes) throw stale();
    return c.json({ status: to, version: versionOf(c.env, row.decisions + 1, row.reading) }, 201);
  })

  .post("/submissions/:id/photos", signedIn, async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, ...LEADERS);
    const id = c.req.param("id");
    const userId = c.get("user").id;
    const db = c.env.DB;
    const find = () =>
      db.prepare("SELECT user_id AS userId, kind, status, photos_public AS shown FROM submissions WHERE id = ? AND tally_id = ?").bind(id, tally.id)
        .first<{ userId: string; kind: string; status: CheckState; shown: number }>();
    const row = await find();
    if (!row) throw notFound();
    const { shown } = await readBody(c);
    if (typeof shown !== "boolean") throw invalid("shown", "Say whether the photos can be shown to everyone.");
    if (shown && row.userId === userId) throw new ApiError("forbidden", "You took these photos, so someone else has to decide to show them.");
    const wrongState = () => new ApiError("conflict", "Only the photos of a verified result can be shown or hidden.");
    if (row.kind !== "result" || row.status !== "verified") throw wrongState();
    if (Boolean(row.shown) !== shown) {
      const [changed] = await commit(c, tally.teamId, LEADERS, [
        db.prepare("UPDATE submissions SET photos_public = ?1, decisions = decisions + 1 WHERE id = ?2 AND status = 'verified' AND photos_public <> ?1").bind(Number(shown), id),
        note(c, tally.teamId, tally.id, "submission.photos", { submissionId: id, shown }),
      ]);
      if (!changed!.meta.changes && (await find())?.status !== "verified") throw wrongState();
    }
    return c.json({ photosPublic: shown });
  });
