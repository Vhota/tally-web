import { Hono } from "hono";
import { commit, tallyFor, type TallyRow } from "./access";
import { signedIn } from "./auth";
import { note } from "./log";
import { type App, type Ctx, invalid, notFound, readBody } from "./http";

/** SQL that picks the chosen stations, and its values. Fails when any of them is not in this tally. */
async function chosenStations(c: Ctx, tally: TallyRow, body: Record<string, unknown>) {
  const db = c.env.DB;
  if ((body.stationIds === undefined) === (body.areaId === undefined)) {
    throw invalid("stationIds", "Choose either stations or an area.");
  }
  if (body.areaId !== undefined) {
    const area =
      Number.isSafeInteger(body.areaId) &&
      (await db
        .prepare("SELECT id, last_id AS lastId FROM areas WHERE structure_id = ? AND id = ?")
        .bind(tally.structureId, body.areaId)
        .first<{ id: number; lastId: number }>());
    if (!area) throw invalid("areaId", "Choose an area in this tally.");
    return {
      sql: "SELECT id FROM stations WHERE structure_id = ? AND area_id BETWEEN ? AND ?",
      values: [tally.structureId, area.id, area.lastId],
    };
  }
  const ids = body.stationIds;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 5000 || !ids.every(Number.isSafeInteger)) {
    throw invalid("stationIds", "Choose 1 to 5,000 stations.");
  }
  const unique = [...new Set(ids as number[])];
  const chosen = {
    sql: "SELECT id FROM stations WHERE structure_id = ? AND id IN (SELECT value FROM json_each(?))",
    values: [tally.structureId, JSON.stringify(unique)],
  };
  const found = await db.prepare(`SELECT count(*) AS n FROM (${chosen.sql})`).bind(...chosen.values).first<{ n: number }>();
  if (found!.n !== unique.length) throw invalid("stationIds", "Some of these stations are not in this tally.");
  return chosen;
}

const LEADERS = ["owner", "manager"] as const;
const IS_COLLECTOR = "SELECT 1 FROM members WHERE team_id = ? AND user_id = ? AND role = 'collector'";
async function collector(c: Ctx, tally: TallyRow, userId: unknown): Promise<string> {
  if (typeof userId !== "string" || !(await c.env.DB.prepare(IS_COLLECTOR).bind(tally.teamId, userId).first())) {
    throw invalid("userId", "Choose a collector in this team.");
  }
  return userId;
}

export const assignments = new Hono<App>()
  .use(signedIn)
  .get("/", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const db = c.env.DB;
    const people = await db
      .prepare(
        `SELECT m.user_id AS userId, u.display_name AS displayName,
           (SELECT count(*) FROM assignments a WHERE a.tally_id = ? AND a.user_id = m.user_id) AS stationCount
         FROM members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ? AND m.role = 'collector' ORDER BY u.display_name, u.username`,
      )
      .bind(tally.id, tally.teamId)
      .all();
    const covered = await db
      .prepare("SELECT count(DISTINCT station_id) AS n FROM assignments WHERE tally_id = ?")
      .bind(tally.id)
      .first<{ n: number }>();
    return c.json({ assignments: people.results, unassignedStations: tally.stationCount - covered!.n });
  })
  .get("/:userId", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const userId = c.req.param("userId");
    if (!(await c.env.DB.prepare(IS_COLLECTOR).bind(tally.teamId, userId).first())) throw notFound();
    const found = await c.env.DB.prepare("SELECT station_id AS id FROM assignments WHERE tally_id = ? AND user_id = ? ORDER BY station_id")
      .bind(tally.id, userId)
      .all<{ id: number }>();
    return c.json({ stationIds: found.results.map((row) => row.id) });
  })
  .post("/", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const body = await readBody(c);
    const userId = await collector(c, tally, body.userId);
    const chosen = await chosenStations(c, tally, body);
    // Checked again inside the statement: the person may have just left, or the stations been replaced.
    const statement = c.env.DB.prepare(
      `INSERT OR IGNORE INTO assignments (tally_id, user_id, station_id) SELECT ?, ?, id FROM (${chosen.sql})
       WHERE EXISTS (${IS_COLLECTOR}) AND EXISTS (SELECT 1 FROM tallies WHERE id = ? AND structure_id = ?)`,
    ).bind(tally.id, userId, ...chosen.values, tally.teamId, userId, tally.id, tally.structureId);
    const [added] = await commit(c, tally.teamId, LEADERS, [
      statement,
      note(c, tally.teamId, tally.id, "assignment.add", { userId }, true),
    ]);
    return c.json({ added: added!.meta.changes });
  })
  .post("/remove", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const body = await readBody(c);
    const userId = await collector(c, tally, body.userId);
    const db = c.env.DB;
    if (body.all !== undefined) {
      if (body.all !== true || body.stationIds !== undefined || body.areaId !== undefined) throw invalid("all", "Choose stations, an area or everything.");
      const [removed] = await commit(c, tally.teamId, LEADERS, [
        db.prepare("DELETE FROM assignments WHERE tally_id = ? AND user_id = ?").bind(tally.id, userId),
        note(c, tally.teamId, tally.id, "assignment.remove", { userId }, true),
      ]);
      return c.json({ removed: removed!.meta.changes });
    }
    const chosen = await chosenStations(c, tally, body);
    const [removed] = await commit(c, tally.teamId, LEADERS, [
      db
        .prepare(`DELETE FROM assignments WHERE tally_id = ? AND user_id = ? AND station_id IN (${chosen.sql})`)
        .bind(tally.id, userId, ...chosen.values),
      note(c, tally.teamId, tally.id, "assignment.remove", { userId }, true),
    ]);
    return c.json({ removed: removed!.meta.changes });
  });
