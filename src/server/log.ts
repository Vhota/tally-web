import { createHash } from "node:crypto";
import { Hono } from "hono";
import { teamRole } from "./access";
import { signedIn } from "./auth";
import type { App, Ctx, Env } from "./http";
import { queryNumber } from "./validate";

export type Action =
  | "team.create" | "team.rename" | "member.join" | "member.role" | "member.remove" | "member.sign_out" | "invitation.create" | "invitation.cancel"
  | "tally.create" | "tally.edit" | "tally.delete" | "tally.status" | "tally.visibility" | "tally.suspend" | "template.publish" | "template.delete" | "stations.import"
  | "contest.create" | "contest.edit" | "contest.delete" | "assignment.add" | "assignment.remove" | "submission.receive" | "submission.decide" | "submission.photos"
  | "official.upload" | "official.visibility";

/**
 * Notes a change in the same transaction. It must come right after the statement that makes the change: when
 * that one changed nothing, nothing is noted. With `count`, the number of changed rows is added to the detail.
 */
export function note(c: Ctx, teamId: string, tallyId: string | null, action: Action, detail: object, count = false): D1PreparedStatement {
  c.set("logged", teamId);
  return c.env.DB.prepare(
    `INSERT INTO log (team_id, at, user_id, tally_id, action, detail) SELECT ?, ?, ?, ?, ?, ${count ? "json_insert(?, '$.count', changes())" : "?"} WHERE changes() > 0`,
  ).bind(teamId, new Date().toISOString(), c.get("user").id, tallyId, action, JSON.stringify(detail));
}

interface Entry {
  id: number; position: number | null; at: string; userId: string; tallyId: string | null; action: string; detail: string; previousHash: string | null; hash: string | null;
}
const SELECT_ENTRY = `SELECT l.id, l.position, l.at, l.user_id AS userId, l.tally_id AS tallyId, l.action, l.detail, l.previous_hash AS previousHash, l.hash FROM log l`;
const START = "0".repeat(64);
const hashOf = (previousHash: string, position: number, entry: Entry) =>
  createHash("sha256")
    .update(JSON.stringify([previousHash, position, entry.at, entry.userId, entry.tallyId, entry.action, JSON.parse(entry.detail)]))
    .digest("hex");

/** Gives new entries their place in the chain. When two requests do this at once, one of them does the work. */
export async function linkLog(env: Env, teamId: string) {
  for (let round = 0; round < 50; round++) {
    const [last, fresh] = await env.DB.batch<any>([
      env.DB.prepare("SELECT position, hash FROM log WHERE team_id = ? AND position IS NOT NULL ORDER BY position DESC LIMIT 1").bind(teamId),
      env.DB.prepare(`${SELECT_ENTRY} WHERE l.team_id = ? AND l.hash IS NULL ORDER BY l.id LIMIT 500`).bind(teamId),
    ]);
    if (!fresh!.results.length) return;
    let { position, hash } = (last!.results[0] as { position: number; hash: string } | undefined) ?? { position: 0, hash: START };
    const links = (fresh!.results as Entry[]).map((entry) => {
      const previousHash = hash;
      hash = hashOf(previousHash, ++position, entry);
      return [entry.id, position, previousHash, hash];
    });
    try {
      await env.DB.prepare(
        `UPDATE log SET position = j.value ->> 1, previous_hash = j.value ->> 2, hash = j.value ->> 3 FROM json_each(?) j WHERE log.id = j.value ->> 0`,
      )
        .bind(JSON.stringify(links))
        .run();
    } catch {
      // Someone else linked these a moment ago. The next round looks at what is left.
    }
  }
}

/** Links what a request left behind, for example because it was cut off. */
export async function linkAll(env: Env) {
  const teams = await env.DB.prepare("SELECT DISTINCT team_id AS id FROM log WHERE hash IS NULL LIMIT 100").all<{ id: string }>();
  for (const team of teams.results) await linkLog(env, team.id).catch(() => console.error("Linking a log failed"));
}

const PAGE = 2000;
async function checkLog(env: Env, teamId: string) {
  let entries = 0;
  let lastHash = START;
  for (;;) {
    const page = await env.DB.prepare(`${SELECT_ENTRY} WHERE l.team_id = ? AND l.position > ? ORDER BY l.position LIMIT ${PAGE}`).bind(teamId, entries).all<Entry>();
    for (const entry of page.results) {
      if (entry.position !== entries + 1 || entry.previousHash !== lastHash || entry.hash !== hashOf(lastHash, entries + 1, entry)) {
        return { ok: false, entries, lastHash, brokenAt: entries + 1 };
      }
      entries++;
      lastHash = entry.hash;
    }
    if (page.results.length < PAGE) return { ok: true, entries, lastHash, brokenAt: null };
  }
}

export const log = new Hono<App>()
  .use(signedIn)
  .get("/", async (c) => {
    const teamId = c.req.param("teamId")!;
    await teamRole(c, teamId, "owner", "manager");
    const limit = queryNumber(c.req.query("limit"), "limit", 1, 100) ?? 50;
    const cursor = queryNumber(c.req.query("cursor"), "cursor", 0, Number.MAX_SAFE_INTEGER) ?? Number.MAX_SAFE_INTEGER;
    const tallyId = c.req.query("tallyId");
    const found = await c.env.DB.prepare(
      `SELECT e.*, u.display_name AS displayName, p.display_name AS person FROM (${SELECT_ENTRY} WHERE l.team_id = ? AND l.id < ? ${tallyId === undefined ? "" : "AND l.tally_id = ?"}
       ORDER BY l.id DESC LIMIT ?) e JOIN users u ON u.id = e.userId LEFT JOIN users p ON p.id = e.detail ->> 'userId' ORDER BY e.id DESC`,
    )
      .bind(teamId, cursor, ...(tallyId === undefined ? [] : [tallyId]), limit + 1)
      .all<Entry & { displayName: string; person: string | null }>();
    const page = found.results.slice(0, limit);
    return c.json({
      entries: page.map(({ id: _, userId, displayName, detail, ...entry }) => ({ ...entry, by: { id: userId, displayName }, detail: JSON.parse(detail) })),
      nextCursor: found.results.length > limit ? page.at(-1)!.id : null,
    });
  })
  .get("/check", async (c) => {
    const teamId = c.req.param("teamId")!;
    await teamRole(c, teamId, "owner", "manager");
    await linkLog(c.env, teamId);
    return c.json(await checkLog(c.env, teamId));
  });
