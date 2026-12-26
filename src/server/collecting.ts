import { createECDH, createHash, hkdfSync } from "node:crypto";
import { Hono } from "hono";
import { checkFigures, MAX_VOTES, turnoutOf } from "../shared/checks";
import { asFigures, figuresText } from "../shared/compare";
import { foldCase } from "../shared/text";
import { fromBase64Url, SEAL_BYTES, toBase64Url, unseal } from "../shared/seal";
import { commit, showTally, type Status, tallyFor } from "./access";
import { signedIn } from "./auth";
import { newId } from "./crypto";
import { type App, ApiError, type Ctx, type Env, invalid, isUniqueViolation, readBody, readBytes } from "./http";
import { note } from "./log";
import { fingerprint } from "./checking";
import { readSubmission } from "./reading";
import { cleanJpeg, emptyTrash } from "./photos";
import { areaPaths } from "./tallies";
import { oneOf, text, wholeNumber } from "./validate";

const conflict = (message: string) => new ApiError("conflict", message);

/** Each tally has its own key pair, made from the site's secret, so there is no private key to store or lose. */
async function tallyKey(env: Env, tallyId: string) {
  const pair = createECDH("prime256v1");
  // About 1 in 4 billion random numbers is too large to be a private key. Then the next one is used.
  for (let attempt = 0; ; attempt++) {
    try {
      pair.setPrivateKey(Buffer.from(hkdfSync("sha256", env.APP_SECRET, tallyId, `seal ${attempt}`, 32)));
      break;
    } catch (error) {
      if (attempt > 8) throw error;
    }
  }
  const publicKey = new Uint8Array(pair.getPublicKey());
  const part = (from: number, to: number) => toBase64Url(publicKey.slice(from, to));
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", d: toBase64Url(padded(pair.getPrivateKey())), x: part(1, 33), y: part(33, 65) },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return { publicKey, privateKey };
}
const padded = (key: Buffer) => Buffer.concat([Buffer.alloc(32 - key.length), key]);

async function open(c: Ctx, tallyId: string, id: string, sealed: Uint8Array<ArrayBuffer>, field: string) {
  const { publicKey, privateKey } = await tallyKey(c.env, tallyId);
  try {
    return await unseal(privateKey, publicKey, `${tallyId}|${c.get("user").id}|${id}`, sealed);
  } catch {
    throw invalid(field, "This was not sealed for this tally and account.");
  }
}

function clientId(value: unknown, field = "id"): string {
  if (typeof value !== "string" || !/^[\w-]{22}$/.test(value)) throw invalid(field, "This id is not valid.");
  return value;
}

const PHOTO_BYTES = 6 * 1024 * 1024;
const WAITING = 50;
const REPEATS = 20;
const collectingNow = (status: Status) => status === "practice" || status === "open";
const notNow = (status: Status) =>
  conflict(status === "closed" ? "This tally is closed. Ask the owner if it should be opened again." : "This tally is not collecting results yet.");

interface Report {
  round: "practice" | "open";
  stationCode: string;
  contestId: string | null;
  stream: number | null;
  kind: "result" | "no_form" | "access_refused" | "not_opened";
  votes: Record<string, number> | null;
  valid: number | null;
  rejected: number | null;
  cast: number | null;
  photos: { id: string; source: string | null }[];
  location: { latitude: number; longitude: number; accuracy: number } | null;
  note: string | null;
  capturedAt: string | null;
}

const optional = <T>(value: unknown, read: (value: unknown) => T): T | null => (value === undefined || value === null ? null : read(value));
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const inRange = (value: unknown, field: string, limit: number) => {
  if (typeof value !== "number" || !(Math.abs(value) <= limit)) throw invalid("location", `The ${field} is not valid.`);
  return value;
};

function readReport(bytes: Uint8Array): Report {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    body = null;
  }
  if (!isObject(body)) throw invalid("sealed", "The result could not be read.");
  const kind = oneOf(body.kind, "kind", ["result", "no_form", "access_refused", "not_opened"] as const);
  const wholeStation = kind === "access_refused" || kind === "not_opened";
  const count = (value: unknown) => wholeNumber(value, "votes", 0, MAX_VOTES);
  const { votes, contestId, stream, photos = [] } = body;

  if (wholeStation && ((contestId ?? null) !== null || (stream ?? null) !== null)) throw invalid("contestId", "This report is about the whole station.");
  if (!wholeStation && typeof contestId !== "string") throw invalid("contestId", "Choose a contest.");
  if (kind === "result" && !isObject(votes)) throw invalid("votes", "Enter the votes for every candidate.");
  if (kind !== "result" && [votes, body.valid, body.rejected, body.cast].some((value) => (value ?? null) !== null)) {
    throw invalid("votes", "Only a result has figures.");
  }
  if (!Array.isArray(photos) || photos.length > 5 || (kind === "result" && !photos.length)) {
    throw invalid("photos", kind === "result" ? "Add 1 to 5 photos of the form." : "Add up to 5 photos.");
  }
  const pictures = photos.map((photo) => {
    const source = optional(photo?.source, (value) => {
      if (typeof value !== "string" || !/^[\w-]{43}$/.test(value)) throw invalid("photos", "The photo's fingerprint is not valid.");
      return value;
    });
    return { id: clientId(photo?.id, "photos"), source };
  });
  if (new Set(pictures.map((photo) => photo.id)).size !== pictures.length) throw invalid("photos", "The same photo is listed twice.");
  return {
    kind,
    round: oneOf(body.round, "round", ["practice", "open"] as const),
    stationCode: text(body.stationCode, "stationCode", 1, 60),
    contestId: wholeStation ? null : (contestId as string),
    stream: wholeStation ? null : wholeNumber(stream, "stream", 1, Number.MAX_SAFE_INTEGER),
    votes: kind === "result" ? Object.fromEntries(Object.entries(votes as object).map(([id, value]) => [id, count(value)])) : null,
    valid: optional(body.valid, count),
    rejected: optional(body.rejected, count),
    cast: optional(body.cast, count),
    photos: pictures,
    note: optional(body.note, (value) => text(value, "note", 1, 500)),
    capturedAt: optional(body.capturedAt, (value) => {
      const time = typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) ? new Date(value) : undefined;
      if (!time || Number.isNaN(time.getTime())) throw invalid("capturedAt", "The time is not valid.");
      return time.toISOString();
    }),
    location: optional(body.location, (value) => {
      if (!isObject(value)) throw invalid("location", "The location is not valid.");
      const accuracy = inRange(value.accuracy ?? 0, "accuracy", Number.MAX_VALUE);
      if (accuracy < 0) throw invalid("location", "The accuracy is not valid.");
      return { latitude: inRange(value.latitude, "latitude", 90), longitude: inRange(value.longitude, "longitude", 180), accuracy };
    }),
  };
}

/** Metres between two places, on a round Earth. */
export function metresBetween(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = Math.PI / 180;
  const half = (degrees: number) => Math.sin((degrees * rad) / 2) ** 2;
  const h = half(b.latitude - a.latitude) + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * half(b.longitude - a.longitude);
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}
const FAR = 2000;
const TRUSTED_ACCURACY = 5000;

/** The contests held at a station: those for everywhere, and those for an area that contains it. */
const HELD_AT = `FROM contests k LEFT JOIN areas a ON a.structure_id = s.structure_id AND a.id = k.area_id
  WHERE k.tally_id = ? AND (k.area_id IS NULL OR s.area_id BETWEEN a.id AND a.last_id)`;
const IS_ASSIGNED = "SELECT 1 FROM assignments WHERE tally_id = ? AND user_id = ? AND station_id";

export const collecting = new Hono<App>()
  .get("/collect", signedIn, async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "collector");
    const db = c.env.DB;
    const userId = c.get("user").id;
    const [stations, contests, sent] = await db.batch<any>([
      db
        .prepare(
          `SELECT s.id, s.area_id AS areaId, s.code, s.name, s.registered_voters AS registeredVoters, s.latitude, s.longitude, s.streams,
             (SELECT json_group_array(id) FROM (SELECT k.id ${HELD_AT} ORDER BY k.seq)) AS contestIds
           FROM assignments x JOIN stations s ON s.structure_id = ? AND s.id = x.station_id WHERE x.tally_id = ? AND x.user_id = ? ORDER BY s.id`,
        )
        .bind(tally.id, tally.structureId, tally.id, userId),
      db
        .prepare(
          `SELECT k.id, k.name, (SELECT json_group_array(json_object('id', d.id, 'name', d.name, 'party', d.party) ORDER BY d.position)
             FROM candidates d WHERE d.contest_id = k.id) AS candidates FROM contests k WHERE k.tally_id = ? ORDER BY k.seq`,
        )
        .bind(tally.id),
      db
        .prepare(
          `SELECT id, station_id AS stationId, contest_id AS contestId, stream, kind, received_at AS receivedAt
           FROM submissions WHERE tally_id = ? AND user_id = ? ORDER BY seq`,
        )
        .bind(tally.id, userId),
    ]);
    const paths = await areaPaths(c, tally.structureId, stations!.results.map((station) => station.areaId));
    const mine = stations!.results.map((station) => ({ ...station, areaPath: paths.get(station.areaId), contestIds: JSON.parse(station.contestIds) as string[] }));
    const held = new Set(mine.flatMap((station) => station.contestIds));
    return c.json({
      tally: showTally(tally),
      publicKey: toBase64Url((await tallyKey(c.env, tally.id)).publicKey),
      contests: contests!.results.filter((contest) => held.has(contest.id)).map((contest) => ({ ...contest, candidates: JSON.parse(contest.candidates) })),
      stations: mine,
      sent: sent!.results,
    });
  })

  .put("/photos/:photoId", signedIn, async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "collector");
    const id = clientId(c.req.param("photoId"), "photo");
    const db = c.env.DB;
    const userId = c.get("user").id;
    /** Whether this photo has arrived before. */
    const arrived = async () => {
      const found = await db.prepare("SELECT tally_id AS tallyId, user_id AS userId FROM photos WHERE id = ?").bind(id).first<{ tallyId: string; userId: string }>();
      if (found && (found.tallyId !== tally.id || found.userId !== userId)) throw conflict("This id is already used.");
      return found !== null;
    };
    if (await arrived()) return c.json({ id });
    if (!collectingNow(tally.status)) throw notNow(tally.status);

    const sealed = await readBytes(c, PHOTO_BYTES + 1024 * 1024);
    const original = await open(c, tally.id, id, sealed as Uint8Array<ArrayBuffer>, "photo");
    const photo = original.length <= PHOTO_BYTES ? cleanJpeg(original) : null;
    if (!photo) throw invalid("photo", "The photo must be a JPEG of at most 6 MB.");

    const now = new Date();
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
    // A new name each time, so that a repeat can never overwrite a stored photo.
    const key = `${tally.id}/${newId()}`;
    // Noted as rubbish first, for an hour from now: if anything goes wrong from here, the file is still cleaned up.
    await db.prepare("INSERT INTO photo_trash (storage_key, delete_after) VALUES (?, ?)").bind(key, new Date(now.getTime() + 3_600_000).toISOString()).run();
    await c.env.PHOTOS.put(key, photo, { httpMetadata: { contentType: "image/jpeg" } });
    try {
      const [, added] = await commit(c, tally.teamId, ["collector"], [
        db.prepare("DELETE FROM photos WHERE tally_id = ? AND user_id = ? AND submission_id IS NULL AND created_at < ?").bind(tally.id, userId, weekAgo),
        db
          .prepare(
            `INSERT INTO photos (id, tally_id, user_id, storage_key, sha256, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6
             WHERE (SELECT count(*) FROM photos WHERE tally_id = ?2 AND user_id = ?3 AND submission_id IS NULL) < ${WAITING}`,
          )
          .bind(id, tally.id, userId, key, createHash("sha256").update(photo).digest("base64url"), now.toISOString()),
        db.prepare("DELETE FROM photo_trash WHERE storage_key = ? AND EXISTS (SELECT 1 FROM photos WHERE storage_key = photo_trash.storage_key)").bind(key),
      ], { tallyId: tally.id, status: tally.status, message: "This tally has just moved to another round." });
      if (!added!.meta.changes) throw conflict(`You already have ${WAITING} photos waiting. Send their results first.`);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      await arrived(); // The same photo was being sent twice at once.
    } finally {
      c.executionCtx.waitUntil(emptyTrash(c.env));
    }
    return c.json({ id });
  })

  .post("/submissions", signedIn, async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "collector");
    const db = c.env.DB;
    const userId = c.get("user").id;
    const body = await readBody(c);
    const id = clientId(body.id);
    const arrived = async () => {
      const found = await db
        .prepare("SELECT tally_id AS tallyId, user_id AS userId, received_at AS receivedAt FROM submissions WHERE id = ?")
        .bind(id)
        .first<{ tallyId: string; userId: string; receivedAt: string }>();
      if (found && (found.tallyId !== tally.id || found.userId !== userId)) throw conflict("This id is already used.");
      return found && { id, receivedAt: found.receivedAt };
    };
    const before = await arrived();
    if (before) return c.json(before);

    if (typeof body.sealed !== "string" || !/^[\w-]+$/.test(body.sealed) || body.sealed.length % 4 === 1 || body.sealed.length < SEAL_BYTES) {
      throw invalid("sealed", "The result could not be read.");
    }
    const report = readReport(await open(c, tally.id, id, fromBase64Url(body.sealed), "sealed"));
    const over =
      report.round === "practice"
        ? "This was saved as a practice result, and the practice round is over, so it was not counted. If it was a real result, add it again from the form."
        : "This tally is not open, so the result was not accepted. Keep it until the owner opens the tally.";
    if (!collectingNow(tally.status)) throw report.round === "practice" ? conflict(over) : notNow(tally.status);
    if (report.round !== tally.status) throw conflict(over);

    const notYours = async () => {
      await tallyFor(c, tally.id, "collector"); // The person may have been removed from the team meanwhile.
      return new ApiError("forbidden", "This station is not assigned to you. Ask a manager to assign it, then send again.");
    };
    const station = await db
      .prepare(
        `SELECT s.id, s.registered_voters AS registeredVoters, s.latitude, s.longitude, s.streams, (SELECT json_group_array(k.id) ${HELD_AT}) AS contestIds
         FROM stations s WHERE s.structure_id = ? AND s.code_key = ? AND EXISTS (${IS_ASSIGNED} = s.id)`,
      )
      .bind(tally.id, tally.structureId, foldCase(report.stationCode), tally.id, userId)
      .first<{ id: number; registeredVoters: number | null; latitude: number | null; longitude: number | null; streams: number; contestIds: string }>();
    if (!station) throw await notYours();
    if (report.contestId !== null && !(JSON.parse(station.contestIds) as string[]).includes(report.contestId)) {
      throw invalid("contestId", "This contest is not held at this station.");
    }
    if (report.stream !== null && report.stream > station.streams) throw invalid("stream", `This station has ${station.streams} streams.`);

    const flags = [];
    if (report.votes) {
      const found = await db.prepare("SELECT id FROM candidates WHERE contest_id = ?").bind(report.contestId).all<{ id: string }>();
      const votes = report.votes;
      if (found.results.length !== Object.keys(votes).length || !found.results.every((candidate) => Object.hasOwn(votes, candidate.id))) {
        throw invalid("votes", "Enter the votes for every candidate.");
      }
      flags.push(...checkFigures({ ...report, votes: Object.values(votes) }, station.registeredVoters));
    }
    let distance: number | null = null;
    if (report.location && station.latitude !== null && station.longitude !== null) {
      distance = metresBetween(report.location, { latitude: station.latitude, longitude: station.longitude });
      if (distance - Math.min(report.location.accuracy, TRUSTED_ACCURACY) > FAR) flags.push("far_from_station");
    }

    const pictures = JSON.stringify(report.photos);
    // The photos must all be the sender's own and still free, or nothing is saved.
    const free = `(SELECT count(*) FROM json_each(?) j JOIN photos p ON p.id = j.value ->> 'id' AND p.tally_id = ? AND p.user_id = ? AND p.submission_id IS NULL)`;
    const salt = newId();
    const figures = report.votes && { votes: report.votes, valid: report.valid, rejected: report.rejected, cast: report.cast };
    const receivedAt = new Date().toISOString();
    let results: D1Result[];
    try {
      results = await commit(c, tally.teamId, ["collector"], [
        db
          .prepare(
            `INSERT INTO submissions (id, tally_id, user_id, station_id, contest_id, stream, kind, votes, valid, rejected, cast_votes, note, distance, flags, captured_at, received_at, salt, standing, turnout)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (${IS_ASSIGNED} = ?) AND ${free} = ?
             AND (SELECT count(*) FROM submissions WHERE tally_id = ? AND user_id = ? AND station_id = ? AND contest_id IS ? AND stream IS ?) < ${REPEATS}`,
          )
          .bind(
            id, tally.id, userId, station.id, report.contestId, report.stream, report.kind, report.votes && JSON.stringify(report.votes),
            report.valid, report.rejected, report.cast, report.note, distance, JSON.stringify(flags), report.capturedAt, receivedAt, salt, figures && figuresText(figures), figures && turnoutOf(asFigures(figures)),
            tally.id, userId, station.id,
            pictures, tally.id, userId, report.photos.length,
            tally.id, userId, station.id, report.contestId, report.stream,
          ),
        note(c, tally.teamId, tally.id, "submission.receive", {
          submissionId: id, stationId: station.id, contestId: report.contestId, stream: report.stream, kind: report.kind,
          fingerprint: fingerprint(salt, figures),
        }),
        db
          .prepare(
            `UPDATE photos SET submission_id = ?1, position = j.key, source = j.value ->> 'source' FROM json_each(?2) j
             WHERE photos.id = j.value ->> 'id' AND photos.tally_id = ?3 AND photos.user_id = ?4 AND photos.submission_id IS NULL
             AND changes() = 1`, // Only when the result was saved and noted just before this.
          )
          .bind(id, pictures, tally.id, userId),
        ...(c.env.AI && report.kind === "result"
          ? [db.prepare("INSERT OR IGNORE INTO readings (submission_id) SELECT id FROM submissions WHERE id = ?").bind(id)]
          : []),
      ], { tallyId: tally.id, status: report.round, message: over });
    } catch (error) {
      const twin = isUniqueViolation(error) && (await arrived()); // The same result was being sent twice at once.
      if (twin) return c.json(twin);
      throw error;
    }
    if (!results[0]!.meta.changes) {
      const twin = await arrived();
      if (twin) return c.json(twin);
      if (!(await db.prepare(`${IS_ASSIGNED} = ?`).bind(tally.id, userId, station.id).first())) throw await notYours();
      const known = await db
        .prepare("SELECT count(*) AS n FROM json_each(?) j JOIN photos p ON p.id = j.value ->> 'id' AND p.tally_id = ? AND p.user_id = ?")
        .bind(pictures, tally.id, userId)
        .first<{ n: number }>();
      if (known!.n !== report.photos.length) throw invalid("photos", "Send the photos first.");
      const usable = await db.prepare(`SELECT ${free} AS n`).bind(pictures, tally.id, userId).first<{ n: number }>();
      if (usable!.n !== report.photos.length) throw conflict("One of these photos belongs to another result.");
      throw conflict(`You have already sent this form ${REPEATS} times.`);
    }
    if (report.kind === "result") c.executionCtx.waitUntil(readSubmission(c.env, id));
    return c.json({ id, receivedAt }, 201);
  });
