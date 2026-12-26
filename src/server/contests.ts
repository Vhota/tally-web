import { Hono } from "hono";
import { foldCase } from "../shared/text";
import { commit, duringSetup, tallyFor, type TallyRow } from "./access";
import { signedIn } from "./auth";
import { newId } from "./crypto";
import { type App, ApiError, type Ctx, invalid, notFound, readBody } from "./http";
import { note } from "./log";
import { text } from "./validate";

const LEADERS = ["owner", "manager"] as const;

interface Row {
  id: string;
  name: string;
  areaId: number | null;
  areaName: string | null;
  candidates: string;
}

async function list(c: Ctx, tally: TallyRow, contestId?: string) {
  const found = await c.env.DB.prepare(
    `SELECT k.id, k.name, k.area_id AS areaId, a.name AS areaName,
       (SELECT json_group_array(json_object('id', d.id, 'name', d.name, 'party', d.party) ORDER BY d.position)
        FROM candidates d WHERE d.contest_id = k.id) AS candidates
     FROM contests k LEFT JOIN areas a ON a.structure_id = ? AND a.id = k.area_id
     WHERE k.tally_id = ? ${contestId === undefined ? "" : "AND k.id = ?"} ORDER BY k.seq`,
  )
    .bind(tally.structureId, tally.id, ...(contestId === undefined ? [] : [contestId]))
    .all<Row>();
  return found.results.map((row) => ({ ...row, candidates: JSON.parse(row.candidates) }));
}

async function readContest(c: Ctx, tally: TallyRow) {
  const body = await readBody(c);
  const name = text(body.name, "name");
  const areaId = body.areaId ?? null;
  if (areaId !== null) {
    const area =
      Number.isSafeInteger(areaId) &&
      (await c.env.DB.prepare("SELECT 1 FROM areas WHERE structure_id = ? AND id = ?").bind(tally.structureId, areaId).first());
    if (!area) throw invalid("areaId", "Choose an area in this tally.");
  }
  if (!Array.isArray(body.candidates) || body.candidates.length < 1 || body.candidates.length > 200) {
    throw invalid("candidates", "A contest has 1 to 200 candidates.");
  }
  const seen = new Set<string>();
  const candidates = body.candidates.map((entry: { name?: unknown; party?: unknown } | null) => {
    const candidate = {
      id: newId(),
      name: text(entry?.name, "candidates"),
      party: (entry?.party ?? null) === null ? null : text(entry!.party, "candidates"),
    };
    const key = foldCase(JSON.stringify([candidate.name, candidate.party]));
    if (seen.has(key)) throw invalid("candidates", `${candidate.name} is listed twice.`);
    seen.add(key);
    return candidate;
  });
  return { name, areaId: areaId as number | null, candidates };
}

const describe = (contestId: string, { name, areaId, candidates }: Awaited<ReturnType<typeof readContest>>) => ({
  contestId, name, areaId, candidates: candidates.map((candidate) => ({ name: candidate.name, party: candidate.party })),
});

const insertCandidates = (c: Ctx, contestId: string, candidates: { id: string; name: string; party: string | null }[]) =>
  c.env.DB.prepare(
    `INSERT INTO candidates (id, contest_id, position, name, party)
     SELECT value ->> 'id', k.id, key, value ->> 'name', value ->> 'party' FROM json_each(?), contests k WHERE k.id = ?`,
  ).bind(JSON.stringify(candidates), contestId);

/** An area id means something else after the stations are replaced, so the change only lands on the same set. */
const SAME_STATIONS = "EXISTS (SELECT 1 FROM tallies WHERE id = ? AND structure_id = ?)";
const stale = () => new ApiError("conflict", "The stations were just replaced. Reload and try again.");

export const contests = new Hono<App>()
  .use(signedIn)
  .get("/", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!);
    return c.json({ contests: await list(c, tally) });
  })
  .post("/", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const contest = await readContest(c, tally);
    const id = newId();
    const db = c.env.DB;
    const [created] = await commit(c, tally.teamId, LEADERS, [
      db
        .prepare(`INSERT INTO contests (id, tally_id, area_id, name) SELECT ?, ?, ?, ? WHERE ${SAME_STATIONS}`)
        .bind(id, tally.id, contest.areaId, contest.name, tally.id, tally.structureId),
      note(c, tally.teamId, tally.id, "contest.create", describe(id, contest)),
      insertCandidates(c, id, contest.candidates),
    ], duringSetup(tally.id));
    if (!created!.meta.changes) throw stale();
    return c.json({ contest: (await list(c, tally, id))[0] }, 201);
  })
  .put("/:id", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const id = c.req.param("id");
    if (!(await list(c, tally, id)).length) throw notFound();
    const contest = await readContest(c, tally);
    const db = c.env.DB;
    const [changed] = await commit(c, tally.teamId, LEADERS, [
      db
        .prepare(`UPDATE contests SET name = ?, area_id = ? WHERE id = ? AND tally_id = ? AND ${SAME_STATIONS}`)
        .bind(contest.name, contest.areaId, id, tally.id, tally.id, tally.structureId),
      note(c, tally.teamId, tally.id, "contest.edit", describe(id, contest)),
      db.prepare(`DELETE FROM candidates WHERE contest_id = ? AND ${SAME_STATIONS}`).bind(id, tally.id, tally.structureId),
      db
        .prepare(
          `INSERT INTO candidates (id, contest_id, position, name, party)
           SELECT value ->> 'id', k.id, key, value ->> 'name', value ->> 'party' FROM json_each(?), contests k WHERE k.id = ? AND ${SAME_STATIONS}`,
        )
        .bind(JSON.stringify(contest.candidates), id, tally.id, tally.structureId),
    ], duringSetup(tally.id));
    if (!changed!.meta.changes) throw stale();
    return c.json({ contest: (await list(c, tally, id))[0] });
  })
  .delete("/:id", async (c) => {
    const { tally } = await tallyFor(c, c.req.param("tallyId")!, "owner", "manager");
    const [deleted] = await commit(c, tally.teamId, LEADERS, [
      c.env.DB.prepare("DELETE FROM contests WHERE id = ? AND tally_id = ?").bind(c.req.param("id"), tally.id),
      note(c, tally.teamId, tally.id, "contest.delete", { contestId: c.req.param("id") }),
    ], duringSetup(tally.id));
    if (!deleted!.meta.changes) throw notFound();
    return c.body(null, 204);
  });
