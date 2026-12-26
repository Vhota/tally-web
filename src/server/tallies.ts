import { Hono } from "hono";
import { buildStructure, MAX_STATIONS } from "../shared/structure";
import { commit, duringSetup, type Role, showTally, type Status, STATUSES, tallyFor, teamRole } from "./access";
import { signedIn } from "./auth";
import { newId } from "./crypto";
import { ApiError, type App, type Ctx, IMPORT_BODY, invalid, isNotNullViolation, notFound, readBody } from "./http";
import { copyStructure, insertStructure } from "./structures";
import { note } from "./log";
import { emptyTrash } from "./photos";
import { country, date, levels, oneOf, queryNumber, text } from "./validate";

const MOVES = { setup: ["practice", "open"], practice: ["setup", "open"], open: ["closed", "setup"], closed: ["open"] } as Record<Status, Status[]>;

export async function createTally(c: Ctx) {
  const teamId = c.req.param("teamId")!;
  await teamRole(c, teamId, "owner");
  const body = await readBody(c);
  const name = text(body.name, "name");
  const place = country(body.country);
  const electionDate = date(body.electionDate, "electionDate");
  if ((body.levels === undefined) === (body.templateId === undefined)) {
    throw invalid("levels", "Choose either a template or your own levels.");
  }
  const db = c.env.DB;
  const id = newId();
  const structureId = newId();
  let setup: D1PreparedStatement[];
  if (body.templateId !== undefined) {
    if (typeof body.templateId !== "string") throw invalid("templateId", "Choose a template.");
    const template = await db.prepare("SELECT structure_id AS s FROM templates WHERE id = ?").bind(body.templateId).first<{ s: string }>();
    if (!template) throw notFound();
    setup = copyStructure(db, template.s, structureId);
  } else {
    setup = insertStructure(db, structureId, levels(body.levels), [], []);
  }
  const results = await commit(c, teamId, ["owner"], [
    ...setup,
    db
      .prepare(
        `INSERT INTO tallies (id, team_id, structure_id, name, country, election_date, created_at)
         SELECT ?, ?, id, ?, ?, ?, ? FROM structures WHERE id = ?`,
      )
      .bind(id, teamId, name, place, electionDate, new Date().toISOString(), structureId),
    note(c, teamId, id, "tally.create", { name, country: place, electionDate }),
  ]);
  if (!results.at(-2)!.meta.changes) throw notFound(); // The template was deleted a moment ago.
  return c.json({ tally: showTally((await tallyFor(c, id)).tally) }, 201);
}

const EVERYTHING_BUT_COLLECTORS: Role[] = ["owner", "manager", "checker"];
interface AreaRow {
  id: number;
  parentId: number | null;
  level: number;
  name: string;
  stationCount: number;
  lastId: number;
}
const SELECT_AREA = "SELECT id, parent_id AS parentId, level, name, station_count AS stationCount, last_id AS lastId FROM areas";
export const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;

const findArea = (c: Ctx, structureId: string, id: number) =>
  c.env.DB.prepare(`${SELECT_AREA} WHERE structure_id = ? AND id = ?`).bind(structureId, id).first<AreaRow>();

/** The names from the largest area down, for each of these areas. */
export async function areaPaths(c: Ctx, structureId: string, ids: number[]): Promise<Map<number, string[]>> {
  const found = await c.env.DB.prepare(
    `WITH RECURSIVE up(id) AS (
       SELECT value FROM json_each(?1)
       UNION SELECT a.parent_id FROM up JOIN areas a ON a.structure_id = ?2 AND a.id = up.id WHERE a.parent_id IS NOT NULL)
     SELECT a.id, a.parent_id AS parentId, a.name FROM up JOIN areas a ON a.structure_id = ?2 AND a.id = up.id`,
  )
    .bind(JSON.stringify([...new Set(ids)]), structureId)
    .all<{ id: number; parentId: number | null; name: string }>();
  const areas = new Map(found.results.map((area) => [area.id, area]));
  const path = (id: number | null): string[] => {
    const area = id === null ? undefined : areas.get(id);
    return area ? [...path(area.parentId), area.name] : [];
  };
  return new Map(ids.map((id) => [id, path(id)]));
}

export const tallies = new Hono<App>()
  .use(signedIn)
  .get("/:tallyId", async (c) => {
    const { tally, role } = await tallyFor(c, c.req.param("tallyId"));
    return c.json({ tally: showTally(tally), role });
  })
  .patch("/:tallyId", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), "owner", "manager");
    const body = await readBody(c);
    const name = body.name === undefined ? tally.name : text(body.name, "name");
    const place = body.country === undefined ? tally.country : country(body.country);
    const electionDate = body.electionDate === undefined ? tally.electionDate : date(body.electionDate, "electionDate");
    await commit(c, tally.teamId, ["owner", "manager"], [
      c.env.DB.prepare("UPDATE tallies SET name = ?1, country = ?2, election_date = ?3 WHERE id = ?4 AND (name, country, election_date) <> (?1, ?2, ?3)")
        .bind(name, place, electionDate, tally.id),
      note(c, tally.teamId, tally.id, "tally.edit", { name, country: place, electionDate }),
    ]);
    return c.json({ tally: showTally({ ...tally, name, country: place, electionDate }) });
  })
  .delete("/:tallyId", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), "owner");
    const db = c.env.DB;
    await commit(c, tally.teamId, ["owner"], [
      db.prepare("DELETE FROM tallies WHERE id = ?").bind(tally.id),
      note(c, tally.teamId, tally.id, "tally.delete", { name: tally.name }),
      db.prepare("DELETE FROM structures WHERE id = ? AND id NOT IN (SELECT structure_id FROM tallies)").bind(tally.structureId),
    ]);
    c.executionCtx.waitUntil(emptyTrash(c.env));
    return c.body(null, 204);
  })
  .post("/:tallyId/status", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), "owner");
    const body = await readBody(c);
    const from = oneOf(body.from, "from", STATUSES);
    const to = oneOf(body.to, "to", STATUSES);
    const conflict = (message: string) => new ApiError("conflict", message);
    const moved = "Someone else just changed this tally. Reload to see where it is now.";
    if (from !== tally.status) throw conflict(moved);
    if (!MOVES[from].includes(to)) throw conflict(`A tally cannot go from ${from} to ${to}.`);
    const db = c.env.DB;
    const count = (table: "contests" | "submissions") =>
      db.prepare(`SELECT count(*) AS n FROM ${table} WHERE tally_id = ?`).bind(tally.id).first<{ n: number }>().then((row) => row!.n);
    if (from === "setup" && !(tally.stationCount && (await count("contests")))) {
      throw conflict("Add the polling stations and at least one contest first.");
    }
    const needsNone = from === "open" && to === "setup";
    const wipe = from === "practice" ? [db.prepare("DELETE FROM submissions WHERE tally_id = ?").bind(tally.id)] : [];
    if (from === "practice" || needsNone) wipe.push(db.prepare("DELETE FROM photos WHERE tally_id = ? AND submission_id IS NULL").bind(tally.id));
    if (to === "setup") {
      const back = "EXISTS (SELECT 1 FROM tallies WHERE id = ?1 AND status = 'setup')";
      wipe.push(
        db.prepare(`DELETE FROM official_uploads WHERE tally_id = ?1 AND ${back}`).bind(tally.id),
        db.prepare(`UPDATE contests SET official_public = 0 WHERE tally_id = ?1 AND official_public AND ${back}`).bind(tally.id),
      );
    }
    const results = await commit(c, tally.teamId, ["owner"], [
      db
        .prepare(`UPDATE tallies SET status = ?1, visibility = CASE ?1 WHEN 'setup' THEN 'private' ELSE visibility END WHERE id = ?2 ${needsNone ? "AND NOT EXISTS (SELECT 1 FROM submissions WHERE tally_id = tallies.id)" : ""}`)
        .bind(to, tally.id),
      note(c, tally.teamId, tally.id, "tally.status", { from, to }),
      ...wipe,
    ], { tallyId: tally.id, status: from, message: moved });
    if (!results[0]!.meta.changes) throw conflict("Results have been sent, so the setup can no longer change.");
    c.executionCtx.waitUntil(emptyTrash(c.env));
    return c.json({ tally: showTally({ ...tally, status: to, visibility: to === "setup" ? "private" : tally.visibility }) });
  })
  .post("/:tallyId/visibility", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), "owner");
    const body = await readBody(c);
    const visibility = oneOf(body.visibility, "visibility", ["public", "private"] as const);
    if (visibility === "public" && body.checkedLaw !== true) throw invalid("checkedLaw", "Confirm that you have checked the law on publishing results.");
    await commit(c, tally.teamId, ["owner"], [
      c.env.DB.prepare("UPDATE tallies SET visibility = ?1 WHERE id = ?2 AND visibility <> ?1 AND (?1 = 'private' OR status IN ('open', 'closed'))").bind(visibility, tally.id),
      note(c, tally.teamId, tally.id, "tally.visibility", { visibility }),
    ]);
    const now = (await tallyFor(c, tally.id)).tally;
    if (now.visibility !== visibility) throw new ApiError("conflict", "Open the tally for real results first. Practice results are never public.");
    return c.json({ tally: showTally(now) });
  })

  .post("/:tallyId/stations/import", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), "owner", "manager");
    const body = await readBody(c, IMPORT_BODY);
    const names = levels(body.levels);
    const rows = body.stations;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_STATIONS) {
      throw invalid("stations", `An import has 1 to ${MAX_STATIONS.toLocaleString("en")} polling stations.`);
    }
    for (const row of rows) {
      if (typeof row !== "object" || row === null || !Number.isSafeInteger(row.row) || row.row < 1) {
        throw invalid("stations", "Every station needs its row number from the spreadsheet.");
      }
    }
    for (const flag of ["replace", "dryRun"]) {
      if (body[flag] !== undefined && typeof body[flag] !== "boolean") throw invalid(flag, `${flag} must be true or false.`);
    }
    const changed = () => new ApiError("conflict", "This tally already has polling stations. Choose to replace them if that is what you want.");
    if (tally.stationCount && !body.replace) throw changed();

    const built = buildStructure(names, rows);
    if (built.errorCount) {
      const message = built.errorCount === 1 ? "1 problem was found. Nothing was saved." : `${built.errorCount} problems were found. Nothing was saved.`;
      return c.json({ error: { code: "import_errors", message }, errors: built.errors, errorCount: built.errorCount }, 422);
    }
    const summary = { imported: built.stations.length, areas: built.areas.length, dryRun: body.dryRun === true };
    if (summary.dryRun) return c.json(summary);

    if (tally.status !== "setup") throw new ApiError("conflict", duringSetup(tally.id).message);
    const db = c.env.DB;
    const structureId = newId();
    try {
      await commit(c, tally.teamId, ["owner", "manager"], [
        ...insertStructure(db, structureId, names, built.areas, built.stations),
        // Setting null breaks a constraint and undoes everything, when another import got here first.
        db
          .prepare("UPDATE tallies SET structure_id = CASE WHEN structure_id = ? THEN ? END WHERE id = ?")
          .bind(tally.structureId, structureId, tally.id),
        note(c, tally.teamId, tally.id, "stations.import", { levels: names, stations: summary.imported, areas: summary.areas }),
        db.prepare("DELETE FROM assignments WHERE tally_id = ?").bind(tally.id),
        db.prepare("DELETE FROM contests WHERE tally_id = ? AND area_id IS NOT NULL").bind(tally.id),
        db.prepare("DELETE FROM structures WHERE id = ?").bind(tally.structureId),
        // Leaves nothing behind when the tally itself was deleted meanwhile.
        db.prepare("DELETE FROM structures WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM tallies WHERE structure_id = ?1)").bind(structureId),
      ], duringSetup(tally.id));
    } catch (error) {
      throw isNotNullViolation(error) ? new ApiError("conflict", "Someone else just changed the stations. Check them before importing again.") : error;
    }
    return c.json(summary);
  })

  .get("/:tallyId/areas", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId"), ...EVERYTHING_BUT_COLLECTORS);
    const parentId = queryNumber(c.req.query("parentId"), "parentId", 0, Number.MAX_SAFE_INTEGER) ?? null;
    if (parentId !== null && !(await findArea(c, tally.structureId, parentId))) throw notFound();
    const found = await c.env.DB.prepare(`${SELECT_AREA} WHERE structure_id = ? AND parent_id IS ?`)
      .bind(tally.structureId, parentId)
      .all<AreaRow>();
    const areas = found.results.map(({ lastId: _, ...area }) => area).sort((a, b) => byName(a.name, b.name) || a.id - b.id);
    return c.json({ areas });
  })

  .get("/:tallyId/stations", async (c) => {
    const { tally, role } = await tallyFor(c, c.req.param("tallyId"));
    const query = c.req.query();
    const limit = queryNumber(query.limit, "limit", 1, 200) ?? 50;
    const cursor = queryNumber(query.cursor, "cursor", 0, Number.MAX_SAFE_INTEGER) ?? 0;
    const areaId = queryNumber(query.areaId, "areaId", 0, Number.MAX_SAFE_INTEGER);
    const where = ["s.structure_id = ?", "s.id > ?"];
    const values: unknown[] = [tally.structureId, cursor];
    if (areaId !== undefined) {
      const area = await findArea(c, tally.structureId, areaId);
      if (!area) {
        if (role === "collector") return c.json({ stations: [], nextCursor: null });
        throw notFound();
      }
      where.push("s.area_id BETWEEN ? AND ?");
      values.push(area.id, area.lastId);
    }
    if (query.q?.trim()) {
      const q = text(query.q, "q");
      where.push("(instr(lower(s.code), lower(?)) OR instr(lower(s.name), lower(?)))");
      values.push(q, q);
    }
    if (role === "collector") {
      where.push("s.id IN (SELECT station_id FROM assignments WHERE tally_id = ? AND user_id = ?)");
      values.push(tally.id, c.get("user").id);
    }
    const found = await c.env.DB.prepare(
      `SELECT s.id, s.area_id AS areaId, s.code, s.name, s.registered_voters AS registeredVoters, s.latitude, s.longitude, s.streams
       FROM stations s WHERE ${where.join(" AND ")} ORDER BY s.id LIMIT ?`,
    )
      .bind(...values, limit + 1)
      .all<{ id: number; areaId: number }>();
    const page = found.results.slice(0, limit);
    const paths = await areaPaths(c, tally.structureId, page.map((station) => station.areaId));
    return c.json({
      stations: page.map((station) => ({ ...station, areaPath: paths.get(station.areaId) })),
      nextCursor: found.results.length > limit ? page.at(-1)!.id : null,
    });
  });
