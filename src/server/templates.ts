import { note } from "./log";
import { Hono } from "hono";
import { commit, tallyFor } from "./access";
import { signedIn } from "./auth";
import { newId } from "./crypto";
import { ApiError, type App, type Ctx, forbidden, notFound, readBody } from "./http";
import { copyStructure } from "./structures";
import { country, date, text } from "./validate";

const MAX_PER_TEAM = 20;

interface TemplateRow {
  teamId: string;
  id: string;
  name: string;
  levels: string;
  mine: number;
}
/** Its one parameter is the caller's user id. */
const SELECT_TEMPLATE = `
  SELECT p.id, p.team_id AS teamId, p.name, p.country, p.source, p.source_date AS sourceDate, t.name AS author, s.levels, s.station_count AS stationCount,
    p.published_at AS publishedAt,
    EXISTS (SELECT 1 FROM members m WHERE m.team_id = p.team_id AND m.user_id = ? AND m.role IN ('owner', 'manager')) AS mine
  FROM templates p JOIN teams t ON t.id = p.team_id JOIN structures s ON s.id = p.structure_id`;
const show = ({ teamId: _, ...row }: TemplateRow) => ({ ...row, levels: JSON.parse(row.levels) as string[], mine: Boolean(row.mine) });

const findRow = async (c: Ctx, id: string) => {
  const row = await c.env.DB.prepare(`${SELECT_TEMPLATE} WHERE p.id = ?`).bind(c.get("user").id, id).first<TemplateRow>();
  if (!row) throw notFound();
  return row;
};
const find = async (c: Ctx, id: string) => show(await findRow(c, id));

export async function publishTemplate(c: Ctx) {
  const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner");
  const body = await readBody(c);
  const name = text(body.name, "name");
  const source = text(body.source, "source", 1, 300);
  const sourceDate = date(body.sourceDate, "sourceDate");
  const empty = () => new ApiError("conflict", "Import the polling stations before publishing a template.");
  if (!tally.stationCount) throw empty();
  const db = c.env.DB;
  const published = await db.prepare("SELECT count(*) AS n FROM templates WHERE team_id = ?").bind(tally.teamId).first<{ n: number }>();
  if (published!.n >= MAX_PER_TEAM) throw new ApiError("conflict", `A team can share ${MAX_PER_TEAM} lists. Delete one first.`);
  const id = newId();
  const structureId = newId();
  const results = await commit(c, tally.teamId, ["owner"], [
    ...copyStructure(db, tally.structureId, structureId),
    db
      .prepare(
        `INSERT INTO templates (id, team_id, structure_id, name, country, source, source_date, published_at)
         SELECT ?, ?, id, ?, ?, ?, ?, ? FROM structures WHERE id = ?`,
      )
      .bind(id, tally.teamId, name, tally.country, source, sourceDate, new Date().toISOString(), structureId),
    note(c, tally.teamId, tally.id, "template.publish", { templateId: id, name, source, sourceDate }),
  ]);
  if (!results.at(-2)!.meta.changes) throw new ApiError("conflict", "The stations were just replaced. Try again.");
  return c.json({ template: await find(c, id) }, 201);
}

export const templates = new Hono<App>()
  .use(signedIn)
  .get("/", async (c) => {
    const place = c.req.query("country");
    const statement = c.env.DB.prepare(
      `${SELECT_TEMPLATE} ${place === undefined ? "" : "WHERE p.country = ?"} ORDER BY p.published_at DESC, p.rowid DESC LIMIT 500`,
    );
    const userId = c.get("user").id;
    const found = await (place === undefined ? statement.bind(userId) : statement.bind(userId, country(place))).all<TemplateRow>();
    return c.json({ templates: found.results.map(show) });
  })
  .get("/:id", async (c) => c.json({ template: await find(c, c.req.param("id")) }))
  .delete("/:id", async (c) => {
    const template = await findRow(c, c.req.param("id"));
    if (!template.mine) throw forbidden();
    const db = c.env.DB;
    await commit(c, template.teamId, ["owner", "manager"], [
      db.prepare("DELETE FROM templates WHERE id = ?").bind(template.id),
      note(c, template.teamId, null, "template.delete", { templateId: template.id, name: template.name }),
      db.prepare(
        `DELETE FROM structures WHERE id NOT IN (SELECT structure_id FROM templates) AND id NOT IN (SELECT structure_id FROM tallies)`,
      ),
    ]);
    return c.body(null, 204);
  });
