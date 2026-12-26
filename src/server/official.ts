import { createHash } from "node:crypto";
import { Hono } from "hono";
import { TOTALS } from "../shared/compare";
import { foldCase } from "../shared/text";
import { commit, tallyFor, type TallyRow } from "./access";
import { signedIn } from "./auth";
import { newId } from "./crypto";
import { type App, ApiError, type Ctx, IMPORT_BODY, invalid, notFound, readBody } from "./http";
import { note } from "./log";
import { type Candidate, candidatesOf, type Contest, contestsQuery, forEveryone, fresh, keep, publicContest, type Published, reported, snapshot, STATE } from "./published";
import { jsonChunks } from "./structures";
import { areaPaths } from "./tallies";
import { date, oneOf, queryNumber, text, wholeNumber } from "./validate";

const LEADERS = ["owner", "manager"] as const;
const MAX_ROWS = 100_000;
const MAX_FIGURE = 1_000_000_000;
const MAX_UPLOADS = 50;
const LISTED = 100;
const STATES = ["same", "different", "not_comparable"] as const;

type Figure = number | null;
type Reason = "unknown_place" | "outside_contest" | "unknown_stream" | "repeated" | "no_figures";
interface Place { row: Row; stationId: number | null; stream: number | null; areaId: number | null; first: number | null; last: number | null }
interface Upload {
  seq: number; id: string; source: string; url: string | null; publishedOn: string; level: number | null; places: number; problems: string; problemCount: number;
  fingerprint: string; uploadedAt: string; userId: string; displayName: string;
}
const SELECT_UPLOAD = `SELECT o.seq, o.id, o.source, o.url, o.published_on AS publishedOn, o.level, o.places, o.problems, o.problem_count AS problemCount, o.fingerprint,
    o.uploaded_at AS uploadedAt, o.user_id AS userId, u.display_name AS displayName
  FROM official_uploads o JOIN users u ON u.id = o.user_id WHERE o.contest_id = ? ORDER BY o.seq DESC`;
const latest = (c: Ctx, contestId: string) => c.env.DB.prepare(`${SELECT_UPLOAD} LIMIT 1`).bind(contestId).first<Upload>();
const show = (upload: Upload, showSender: boolean) => ({
  id: upload.id, source: upload.source, url: upload.url, publishedOn: upload.publishedOn, level: upload.level ?? "station", places: upload.places,
  problems: JSON.parse(upload.problems), problemCount: upload.problemCount, uploadedAt: upload.uploadedAt,
  uploadedBy: showSender ? { id: upload.userId, displayName: upload.displayName } : null,
});

/** The team's side of what a public visitor's `publicContest` gives. */
async function teamContest(c: Ctx, tally: TallyRow): Promise<{ contest: Contest; shown: boolean }> {
  const found = (await contestsQuery(c, tally).all<Contest & { officialPublic: number }>()).results.find((one) => one.id === c.req.param("contestId"));
  if (!found) throw notFound();
  return { contest: found, shown: Boolean(found.officialPublic) };
}

/* Uploading */

const badRows = (message: string) => invalid("rows", message);
interface Row { row: number; code: string; stream: number | null; areas: string[]; figures: Figure[] }

function readRows(body: Record<string, any>, level: number | null, candidates: Candidate[]): Row[] {
  const order = body.candidates;
  if (!Array.isArray(order) || order.length !== candidates.length || !candidates.every(({ id }) => order.includes(id))) {
    throw invalid("candidates", "List every candidate of the contest once.");
  }
  // From the order of the request to the order of the ballot.
  const columns = candidates.map(({ id }) => order.indexOf(id));
  if (!Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > MAX_ROWS) throw badRows(`An upload has 1 to ${MAX_ROWS.toLocaleString("en")} rows.`);
  const figure = (value: unknown): Figure => (value === null ? null : wholeNumber(value, "rows", 0, MAX_FIGURE));
  const rows: Row[] = body.rows.map((input: any): Row => {
    if (typeof input !== "object" || input === null) throw badRows("Every row must be an object.");
    const row = wholeNumber(input.row, "rows", 1, Number.MAX_SAFE_INTEGER);
    if (!Array.isArray(input.votes) || input.votes.length !== order.length) throw badRows(`Row ${row} needs one figure for each candidate.`);
    const place = { code: "", stream: null as number | null, areas: [] as string[] };
    if (level === null) {
      place.code = text(input.code, "rows", 1, 200);
      place.stream = (input.stream ?? null) === null ? null : wholeNumber(input.stream, "rows", 0, MAX_FIGURE);
    } else {
      if (!Array.isArray(input.areas) || input.areas.length !== level) throw badRows(`Row ${row} needs the names of ${level} levels.`);
      place.areas = input.areas.map((name: unknown) => text(name, "rows", 1, 200));
    }
    return { row, ...place, figures: [...columns.map((column) => figure(input.votes[column])), ...TOTALS.map((total) => figure(input[total]))] };
  });
  if (rows.some((row) => (row.stream === null) !== (rows[0]!.stream === null))) throw badRows("Either every row has a stream, or none has.");
  return rows;
}

/** Finds the place of every row. What does not fit exactly is listed and never guessed. */
async function matchRows(c: Ctx, tally: TallyRow, contest: Contest, level: number | null, rows: Row[]) {
  const db = c.env.DB;
  const [from, to] = contest.areaId === null ? [0, Number.MAX_SAFE_INTEGER] : [contest.areaId, contest.lastId!];
  const problems: { row: number; reason: Reason; text: string }[] = [];
  const named = (row: Row) => (level === null ? row.code + (row.stream === null ? "" : `, stream ${row.stream}`) : row.areas.join(", "));
  const refuse = (row: Row, reason: Reason) => void problems.push({ row: row.row, reason, text: named(row) });
  const found = new Map<string, Place[]>();
  const use = (row: Row, place: Omit<Place, "row">) => {
    if (row.figures.every((figure) => figure === null)) return refuse(row, "no_figures");
    const key = `${place.stationId} ${place.stream} ${place.areaId}`;
    const same = found.get(key);
    if (same) same.push({ ...place, row });
    else found.set(key, [{ ...place, row }]);
  };

  if (level === null) {
    const stations = new Map(
      (await db.prepare("SELECT id, code_key AS code, area_id AS areaId, streams FROM stations WHERE structure_id = ?").bind(tally.structureId)
        .all<{ id: number; code: string; areaId: number; streams: number }>()).results.map((station) => [station.code, station]),
    );
    for (const row of rows) {
      const station = stations.get(foldCase(row.code));
      if (!station) refuse(row, "unknown_place");
      else if (station.areaId < from || station.areaId > to) refuse(row, "outside_contest");
      else if (row.stream !== null && (row.stream < 1 || row.stream > station.streams)) refuse(row, "unknown_stream");
      else use(row, { stationId: station.id, stream: row.stream, areaId: null, first: null, last: null });
    }
  } else if (level === 0) {
    for (const row of rows) use(row, { stationId: null, stream: null, areaId: null, first: from, last: to });
  } else {
    const areas = new Map(
      (await db.prepare("SELECT id, last_id AS lastId, parent_id AS parentId, name FROM areas WHERE structure_id = ? AND level < ?").bind(tally.structureId, level)
        .all<{ id: number; lastId: number; parentId: number | null; name: string }>()).results.map((area) => [`${area.parentId} ${foldCase(area.name)}`, area]),
    );
    for (const row of rows) {
      let area: { id: number; lastId: number } | undefined;
      for (const [i, name] of row.areas.entries()) {
        area = i > 0 && !area ? undefined : areas.get(`${area?.id ?? null} ${foldCase(name)}`);
        if (!area) break;
      }
      if (!area) refuse(row, "unknown_place");
      else if (area.lastId < from || area.id > to) refuse(row, "outside_contest");
      else use(row, { stationId: null, stream: null, areaId: area.id, first: Math.max(area.id, from), last: Math.min(area.lastId, to) });
    }
  }
  const places: Place[] = [];
  for (const same of found.values()) {
    if (same.length === 1) places.push(same[0]!);
    else for (const { row } of same) refuse(row, "repeated");
  }
  places.sort((a, b) => (a.stationId ?? a.areaId ?? 0) - (b.stationId ?? b.areaId ?? 0) || (a.stream ?? 0) - (b.stream ?? 0));
  problems.sort((a, b) => a.row - b.row);
  return { places, problems };
}

/* Comparing */

interface Compared { stationId: number | null; stream: number | null; areaId: number | null; position: number; state: (typeof STATES)[number]; ours: Figure[]; official: Figure[] }
type Tally = Pick<Published, "id" | "structureId" | "revision">;

function judge(ready: boolean, ours: Figure[], official: Figure[]): (typeof STATES)[number] {
  let state: (typeof STATES)[number] = "not_comparable";
  if (!ready) return state;
  for (const [i, figure] of official.entries()) {
    if (figure === null || ours[i] === null) continue;
    if (figure !== ours[i]) return "different";
    state = "same";
  }
  return state;
}

/** These places in order, each beside the figures that count now, or beside those of `before`. */
async function compareSome(c: Ctx, tally: Tally, contest: Contest, upload: Upload, candidates: Candidate[], positions: number[], before?: Before): Promise<Compared[]> {
  const chosen = JSON.stringify(positions);
  const db = c.env.DB;
  const width = candidates.length + TOTALS.length;
  const columns = new Map([...candidates.map(({ id }) => id), ...TOTALS].map((field, i) => [field, i]));
  const done = (place: any, ready: boolean, ours: Figure[]): Compared => {
    const official = JSON.parse(place.figures) as Figure[];
    const state = judge(ready, ours, official);
    return { ...place, state, official, ours: state === "not_comparable" ? Array(width).fill(null) : ours };
  };
  if (upload.level === null) {
    const found = await db.prepare(
      `SELECT p.position, p.station_id AS stationId, p.stream, NULL AS areaId, p.figures, p.streams,
         CASE WHEN NOT p.disputed THEN (SELECT json_group_array(json(s.counted)) FROM submissions s WHERE s.tally_id = ?1 AND s.station_id = p.station_id
           AND s.contest_id = ?2 AND s.status = 'verified' AND s.kind = 'result' AND (p.stream IS NULL OR s.stream = p.stream)) END AS forms
       FROM (SELECT f.*, t.streams, EXISTS (SELECT 1 FROM submissions d WHERE d.tally_id = ?1 AND d.station_id = f.station_id AND d.status = 'disputed'
             AND (d.contest_id IS NULL OR (d.contest_id = ?2 AND (f.stream IS NULL OR d.stream = f.stream)))) AS disputed
         FROM official_figures f JOIN stations t ON t.structure_id = ?3 AND t.id = f.station_id
         WHERE f.upload = ?4 AND f.position IN (SELECT value FROM json_each(?5))) p ORDER BY p.position`,
    ).bind(tally.id, contest.id, tally.structureId, upload.seq, chosen).all<any>();
    return found.results.map(({ forms, streams, ...place }) => {
      const list = forms === null ? [] : (JSON.parse(forms) as { votes: Record<string, number>; valid: Figure; rejected: Figure; cast: Figure }[]);
      const ready = list.length > 0 && list.length >= (place.stream === null ? streams : 1);
      const ours: Figure[] = Array(width).fill(ready ? 0 : null);
      const add = (i: number, figure: Figure) => {
        const sum = ours[i]!;
        ours[i] = sum === null || figure === null ? null : sum + figure;
      };
      if (ready) {
        for (const form of list) {
          for (const { id } of candidates) add(columns.get(id)!, form.votes[id] ?? 0);
          for (const total of TOTALS) add(columns.get(total)!, form[total]);
        }
      }
      return done(place, ready, ours);
    });
  }

  const some = "SELECT * FROM official_figures WHERE upload = ?4 AND position IN (SELECT value FROM json_each(?5))";
  if (before) {
    const places = await db.prepare("SELECT position, NULL AS stationId, NULL AS stream, area_id AS areaId, figures FROM official_figures WHERE upload = ? AND position IN (SELECT value FROM json_each(?)) ORDER BY position")
      .bind(upload.seq, chosen).all<any>();
    return places.results.map((place) => done(place, before[place.position] !== null, before[place.position] ?? Array(width).fill(null)));
  }
  const places = await db.prepare(
    `WITH f AS (${some}), t AS (SELECT f.position, t.id, t.streams FROM f JOIN stations t ON t.structure_id = ?3 AND t.area_id BETWEEN f.first_area AND f.last_area)
     SELECT f.position, NULL AS stationId, NULL AS stream, f.area_id AS areaId, f.figures, coalesce(n.ready, 0) AS ready
     FROM f LEFT JOIN (SELECT t.position, min(${STATE} = 'verified') AS ready FROM t LEFT JOIN (${reported("SELECT id FROM t")}) r ON r.station_id = t.id GROUP BY t.position) n
       ON n.position = f.position ORDER BY f.position`,
  ).bind(tally.id, contest.id, tally.structureId, upload.seq, chosen).all<any>();
  const ready = places.results.filter((place) => place.ready).map((place) => place.position as number);
  const ours = new Map(ready.map((position) => [position, Array(width).fill(0) as Figure[]]));
  if (ready.length) {
    const forms = `official_figures f CROSS JOIN stations t ON t.structure_id = ?3 AND t.area_id BETWEEN f.first_area AND f.last_area
      CROSS JOIN submissions s ON s.tally_id = ?1 AND s.station_id = t.id AND s.contest_id = ?2 AND s.status = 'verified' AND s.kind = 'result'`;
    const within = "f.upload = ?4 AND f.position IN (SELECT value FROM json_each(?5))";
    const missing = (total: string) => `CASE WHEN count(s.counted ->> '${total}') = count(*) THEN sum(s.counted ->> '${total}') END AS ${total}`;
    const [votes, totals] = await db.batch<any>([
      db.prepare(`SELECT f.position, v.key AS field, sum(v.value) AS n FROM ${forms} CROSS JOIN json_each(s.counted, '$.votes') v WHERE ${within} GROUP BY 1, 2`),
      db.prepare(`SELECT f.position, ${TOTALS.map((total) => missing(total)).join(", ")} FROM ${forms} WHERE ${within} GROUP BY 1`),
    ].map((statement) => statement.bind(tally.id, contest.id, tally.structureId, upload.seq, JSON.stringify(ready))));
    for (const { position, field, n } of votes!.results) if (columns.has(field)) ours.get(position)![columns.get(field)!] = n;
    for (const row of totals!.results) for (const total of TOTALS) ours.get(row.position)![columns.get(total)!] = row[total];
  }
  return places.results.map(({ ready, ...place }) => done(place, Boolean(ready), ours.get(place.position) ?? Array(width).fill(null)));
}

/** Our figures of every place, or null for one that cannot be compared. */
type Before = (Figure[] | null)[];
interface Index { summary: { places: number; same: number; different: number; notComparable: number; missing: number | null }; states: string; ours: Before | null }
/** Up to this many of our own figures are kept with the states. One area can be the whole country, and adding it up again for each visitor would be slow. */
const KEPT_FIGURES = 100_000;
/** About how many figures are in memory at the same time. */
const FIGURES_AT_ONCE = 200_000;

/** Goes through every place once after each change, and everyone who asks shares the answer. In `states`, each place has one letter: the first of its state. */
async function indexOf(c: Ctx, tally: Tally, contest: Contest, upload: Upload): Promise<Index> {
  return JSON.parse(await snapshot(c, tally, `official ${upload.id}`, async () => {
    const db = c.env.DB;
    const now = await db.prepare("SELECT revision FROM tallies WHERE id = ?").bind(tally.id).first<{ revision: number }>();
    if (!now) throw notFound();
    const candidates = (await candidatesOf(c, contest).all<Candidate>()).results;
    const width = candidates.length + TOTALS.length;
    let size = 300;
    if (upload.level === null) {
      const most = await db.prepare("SELECT max(streams) AS streams FROM stations WHERE structure_id = ?").bind(tally.structureId).first<{ streams: number }>();
      size = Math.min(2000, Math.max(200, Math.floor(FIGURES_AT_ONCE / (width * (most?.streams ?? 1)))));
    }
    const count = { same: 0, different: 0, not_comparable: 0 };
    let states = "";
    const ours: Before | null = upload.level !== null && upload.places * width <= KEPT_FIGURES ? [] : null;
    for (let from = 0; from < upload.places; from += size) {
      for (const one of await compareSome(c, tally, contest, upload, candidates, range(from, Math.min(from + size, upload.places)))) {
        count[one.state]++;
        states += one.state[0];
        ours?.push(one.state === "not_comparable" ? null : one.ours);
      }
    }
    let missing: number | null = null;
    if (upload.level === null) {
      const listed = await db.prepare("SELECT count(DISTINCT station_id) AS n FROM official_figures WHERE upload = ? AND station_id IS NOT NULL").bind(upload.seq).first<{ n: number }>();
      missing = contest.stations - listed!.n;
    }
    const { same, different, not_comparable: notComparable } = count;
    return { revision: now.revision, body: JSON.stringify({ summary: { places: upload.places, same, different, notComparable, missing }, states, ours } satisfies Index) };
  }));
}
const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

/**
 * One page of places. The team's page looks at the places themselves, and stops after a while when few fit the
 * chosen state. In public, the shared `index` says which places fit, so that a crowd costs little.
 */
async function listOf(c: Ctx, tally: Tally, contest: Contest, upload: Upload, index?: Index) {
  const query = c.req.query();
  const limit = queryNumber(query.limit, "limit", 1, 100) ?? 50;
  const cursor = query.cursor === undefined ? undefined : /^([\w-]{1,40})_(\d{1,9})$/.exec(query.cursor);
  if (cursor === null) throw invalid("cursor", "The cursor is not valid.");
  const state = query.state === undefined ? undefined : oneOf(query.state, "state", STATES);
  if (cursor && cursor[1] !== upload.id) throw new ApiError("conflict", "The team has just uploaded newer official results. Load the page again.");
  const db = c.env.DB;
  const candidates = (await candidatesOf(c, contest).all<Candidate>()).results;
  let left = range(cursor ? Number(cursor[2]) + 1 : 0, upload.places);
  if (index && state) left = left.filter((position) => index.states[position] === state[0]);
  const size = index || state === undefined ? limit : upload.level === null ? 1000 : 100;
  const found: Compared[] = [];
  let last = 0;
  for (let round = 0; round < 5 && found.length < limit && left.length; round++) {
    const some = await compareSome(c, tally, contest, upload, candidates, left.slice(0, size), index?.ours ?? undefined);
    let seen = 0;
    while (seen < some.length && found.length < limit) {
      const one = some[seen++]!;
      if (state === undefined || one.state === state) found.push(one);
    }
    left = left.slice(seen);
    last = some[seen - 1]!.position;
  }
  const stationIds = found.flatMap((one) => one.stationId ?? []);
  const areaIds = found.flatMap((one) => one.areaId ?? []);
  const stations = new Map(
    (await db.prepare("SELECT id, code, name, area_id AS areaId FROM stations WHERE structure_id = ? AND id IN (SELECT value FROM json_each(?))").bind(tally.structureId, JSON.stringify(stationIds))
      .all<{ id: number; code: string; name: string; areaId: number }>()).results.map((station) => [station.id, station]),
  );
  const paths = await areaPaths(c, tally.structureId, [...areaIds, ...[...stations.values()].map((station) => station.areaId)]);
  const fields = [...candidates.map(({ id }) => id), ...TOTALS];
  return {
    entries: found.map(({ stationId, stream, areaId, state, ours, official }) => {
      const station = stationId === null ? undefined : stations.get(stationId);
      const path = areaId === null ? [] : paths.get(areaId)!;
      return {
        place: {
          station: station ? { id: station.id, code: station.code, name: station.name } : null, stream,
          area: areaId === null ? null : { id: areaId, name: path.at(-1) }, path: station ? paths.get(station.areaId) : path.slice(0, -1),
        },
        state,
        figures: fields.map((field, i) => ({ field, ours: ours[i], official: official[i], difference: ours[i] === null || official[i] === null ? null : ours[i]! - official[i]! })),
      };
    }),
    nextCursor: left.length ? `${upload.id}_${last}` : null,
  };
}

const revisionOf = async (c: Ctx, tally: TallyRow): Promise<Tally> => ({
  id: tally.id, structureId: tally.structureId, revision: (await c.env.DB.prepare("SELECT revision FROM tallies WHERE id = ?").bind(tally.id).first<{ revision: number }>())?.revision ?? 0,
});

export const official = new Hono<App>()
  .use(signedIn)
  .get("/", async (c) => {
    const { tally, role } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager", "checker");
    const { contest, shown } = await teamContest(c, tally);
    const uploads = (await c.env.DB.prepare(SELECT_UPLOAD).bind(contest.id).all<Upload>()).results;
    const now = await revisionOf(c, tally);
    const summary = uploads[0] ? (await indexOf(c, now, contest, uploads[0])).summary : null;
    return c.json({ uploads: uploads.map((upload) => show(upload, role !== "checker")), public: shown, summary, revision: now.revision });
  })

  .get("/comparison", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager", "checker");
    const { contest } = await teamContest(c, tally);
    const upload = await latest(c, contest.id);
    if (!upload) throw notFound();
    return c.json(await listOf(c, { ...tally, revision: 0 }, contest, upload));
  })

  .post("/visibility", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner");
    const { contest } = await teamContest(c, tally);
    const body = await readBody(c);
    if (typeof body.public !== "boolean") throw invalid("public", "Say whether everyone can see the comparison.");
    if (tally.status !== "open" && tally.status !== "closed") throw tooEarly();
    await commit(c, tally.teamId, ["owner"], [
      c.env.DB.prepare("UPDATE contests SET official_public = ?1 WHERE id = ?2 AND official_public <> ?1").bind(Number(body.public), contest.id),
      note(c, tally.teamId, tally.id, "official.visibility", { contestId: contest.id, public: body.public }),
    ], { tallyId: tally.id, status: tally.status, message: MOVED });
    return c.json({ public: body.public });
  })

  .post("/", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, ...LEADERS);
    const { contest } = await teamContest(c, tally);
    if (tally.status !== "open" && tally.status !== "closed") throw tooEarly();
    const body = await readBody(c, IMPORT_BODY);
    const source = text(body.source, "source", 1, 200);
    const url = (body.url ?? null) === null ? null : webAddress(text(body.url, "url", 1, 500));
    const publishedOn = date(body.publishedOn, "publishedOn");
    const level = body.level === "station" ? null : wholeNumber(body.level, "level", 0, (JSON.parse(tally.levels) as string[]).length - 1);
    if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw invalid("dryRun", "dryRun must be true or false.");
    const candidates = (await candidatesOf(c, contest).all<Candidate>()).results;
    const rows = readRows(body, level, candidates);
    const { places, problems } = await matchRows(c, tally, contest, level, rows);
    const about = { source, url, publishedOn, level: level ?? "station", places: places.length, problems: problems.slice(0, LISTED), problemCount: problems.length };
    if (body.dryRun) return c.json({ official: { id: null, ...about, uploadedAt: null, uploadedBy: null } });
    if (!places.length) throw badRows("No row fits this tally. Check that the right column holds the station codes or the names of the areas.");

    const fingerprint = createHash("sha256").update(JSON.stringify([
      source, url, publishedOn, level, rows.map((row) => JSON.stringify([foldCase(row.code), row.stream, row.areas.map(foldCase), row.figures])).sort(),
    ])).digest("hex");
    const db = c.env.DB;
    const id = newId();
    const list = places.map((place, i) => [i, place.stationId, place.stream, place.areaId, place.first, place.last, JSON.stringify(place.row.figures)]);
    const [added] = await commit(c, tally.teamId, LEADERS, [
      db.prepare(
        `INSERT INTO official_uploads (id, tally_id, contest_id, source, url, published_on, level, places, problems, problem_count, fingerprint, user_id, uploaded_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13 WHERE (SELECT count(*) FROM official_uploads WHERE contest_id = ?3) < ${MAX_UPLOADS}
           AND (SELECT fingerprint FROM official_uploads WHERE contest_id = ?3 ORDER BY seq DESC LIMIT 1) IS NOT ?11`,
      ).bind(id, tally.id, contest.id, source, url, publishedOn, level, places.length, JSON.stringify(about.problems), problems.length, fingerprint, c.get("user").id, new Date().toISOString()),
      note(c, tally.teamId, tally.id, "official.upload", { contestId: contest.id, uploadId: id, source, publishedOn, places: places.length, problemCount: problems.length, fingerprint }),
      ...jsonChunks(list).map((json) =>
        db.prepare(
          `INSERT INTO official_figures (upload, position, station_id, stream, area_id, first_area, last_area, figures)
           SELECT o.seq, ${list[0]!.map((_, i) => `j.value ->> ${i}`).join(", ")} FROM json_each(?) j CROSS JOIN official_uploads o WHERE o.id = ?`,
        ).bind(json, id),
      ),
    ], { tallyId: tally.id, status: tally.status, message: MOVED });
    const now = await latest(c, contest.id);
    if (!added!.meta.changes && now?.fingerprint !== fingerprint) throw new ApiError("conflict", `A contest can have ${MAX_UPLOADS} uploads.`);
    return c.json({ official: show(now!, true) }, added!.meta.changes ? 201 : 200);
  });

const MOVED = "This tally has just moved to another round.";
const tooEarly = () => new ApiError("conflict", "Open the tally first. Official results can then be compared with the count.");
function webAddress(value: string): string {
  try {
    if (/^https?:$/.test(new URL(value).protocol)) return value;
  } catch {
    // Not an address at all.
  }
  throw invalid("url", "Enter a web address that starts with https:// or http://.");
}

/** Answers of this process are shared for a second, so that a crowd asks the database only now and then. */
async function shared(c: Ctx, make: (tally: Published, contest: Contest, upload: Upload | null) => Promise<object>) {
  const { tally, contest } = await publicContest(c);
  const { state = "", cursor = "", limit = "" } = c.req.query();
  const key = `${c.req.path} ${tally.revision} ${contest.id} ${JSON.stringify([state, cursor, limit])}`;
  let body = fresh<string>(key);
  if (body === undefined) {
    body = JSON.stringify(await make(tally, contest, contest.officialPublic ? await latest(c, contest.id) : null));
    keep(key, body, { moment: 1000, size: key.length + body.length });
  }
  return c.body(body, 200, { "Content-Type": "application/json" });
}

/** What everyone can see of it. It comes after the headers and rules that all public answers share. */
export const publicOfficial = new Hono<App>()
  .use(forEveryone)
  .get("/", (c) => shared(c, async (tally, contest, upload) => {
    if (!upload) return { official: null, summary: null, revision: tally.revision };
    const { source, url, publishedOn, level, places, uploadedAt } = upload;
    const uploads = await c.env.DB.prepare("SELECT count(*) AS n FROM official_uploads WHERE contest_id = ?").bind(contest.id).first<{ n: number }>();
    const { summary } = await indexOf(c, tally, contest, upload);
    return { official: { source, url, publishedOn, level: level ?? "station", places, uploadedAt, uploads: uploads!.n }, summary, revision: tally.revision };
  }))
  .get("/comparison", (c) => shared(c, async (tally, contest, upload) => {
    if (!upload) throw notFound();
    return listOf(c, tally, contest, upload, await indexOf(c, tally, contest, upload));
  }));
