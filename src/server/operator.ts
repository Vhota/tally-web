import { Hono } from "hono";
import { signedIn } from "./auth";
import { type App, type Env, notFound, readBody } from "./http";
import { note } from "./log";
import { oneOf, queryNumber, text } from "./validate";

/** The people who run the site. They are named by account id, so nobody can become one by taking a free username. */
export const isOperator = (env: Env, userId: string) => (env.OPERATORS ?? "").split(",").some((id) => id.trim() === userId);

export const operator = new Hono<App>()
  .use(signedIn, async (c, next) => {
    if (!isOperator(c.env, c.get("user").id)) throw notFound();
    await next();
  })
  .get("/reports", async (c) => {
    const limit = queryNumber(c.req.query("limit"), "limit", 1, 100) ?? 50;
    const cursor = queryNumber(c.req.query("cursor"), "cursor", 0, Number.MAX_SAFE_INTEGER) ?? Number.MAX_SAFE_INTEGER;
    const found = await c.env.DB.prepare(
      `SELECT r.seq, r.reason, r.at, t.id, t.name, m.name AS team, t.visibility, t.suspended
       FROM reports r JOIN tallies t ON t.id = r.tally_id JOIN teams m ON m.id = t.team_id WHERE r.seq < ? ORDER BY r.seq DESC LIMIT ?`,
    ).bind(cursor, limit + 1).all<any>();
    const page = found.results.slice(0, limit);
    return c.json({
      reports: page.map(({ seq, reason, at, ...tally }) => ({ id: String(seq), tally, reason, at })),
      nextCursor: found.results.length > limit ? page.at(-1).seq : null,
    });
  })
  .delete("/reports/:id", async (c) => {
    const done = await c.env.DB.prepare("DELETE FROM reports WHERE seq = ?").bind(/^\d{1,15}$/.test(c.req.param("id")) ? Number(c.req.param("id")) : -1).run();
    if (!done.meta.changes) throw notFound();
    return c.body(null, 204);
  })
  .post("/tallies/:tallyId/suspension", async (c) => {
    const id = c.req.param("tallyId");
    const body = await readBody(c);
    const suspended = oneOf(body.suspended, "suspended", [true, false] as unknown as string[]) as unknown as boolean;
    const reason = suspended ? text(body.reason, "reason", 10, 500) : null;
    const db = c.env.DB;
    const tally = await db.prepare("SELECT team_id AS teamId FROM tallies WHERE id = ?").bind(id).first<{ teamId: string }>();
    if (!tally) throw notFound();
    await db.batch([
      db.prepare("UPDATE tallies SET suspended = ?1 WHERE id = ?2 AND suspended IS NOT ?1").bind(reason, id),
      note(c, tally.teamId, id, "tally.suspend", { suspended, reason }),
    ]);
    return c.json({});
  });
