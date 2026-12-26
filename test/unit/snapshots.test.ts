/** The public answers when many people look at once, or when a tally is large. */
import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { readyTally, move } from "../acceptance/collecting-helpers";
import { type Crew, type Json, ok, pause, registerCrew, teamFor } from "../acceptance/helpers";
import { publish, read } from "../acceptance/public-helpers";
import { snapshot } from "../../src/server/published";

const e = env as any;
let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);
const get = async (path: string) => {
  const res = await read(path);
  expect(res.status, path).toBe(200);
  return res.body as Json;
};
const address = (id: string, query = "") => `/api/public/tallies/${id}/results${query}`;

const context = { env: e, executionCtx: { waitUntil() {} } } as any;

it("a crowd arriving at once has the first answer worked out only once", async () => {
  const tally = await readyTally(crew, teamId);
  let times = 0;
  const make = async () => {
    times++;
    await pause(300);
    return { revision: 7, body: "the answer" };
  };
  const all = await Promise.all(Array.from({ length: 30 }, () => snapshot(context, { id: tally.id, revision: 7 }, "crowd", make)));
  expect(new Set(all)).toEqual(new Set(["the answer"]));
  expect(times).toBe(1);
});

it("while one works on a new answer, the others get the one from before", async () => {
  const tally = await readyTally(crew, teamId);
  const make = (revision: number, time = 0) => async () => {
    await pause(time);
    return { revision, body: `answer ${revision}` };
  };
  await snapshot(context, { id: tally.id, revision: 1 }, "next", make(1));
  await pause(2100);
  const slow = snapshot(context, { id: tally.id, revision: 2 }, "next", make(2, 800));
  await pause(200);
  expect(await snapshot(context, { id: tally.id, revision: 2 }, "next", make(2))).toBe("answer 1");
  expect(await slow).toBe("answer 2");
  expect(await snapshot(context, { id: tally.id, revision: 2 }, "next", make(2))).toBe("answer 2");
});

it("an area that does not exist leaves nothing behind", async () => {
  const tally = await readyTally(crew, teamId);
  await publish(tally);
  expect((await read(address(tally.id, "?areaId=900000"))).status).toBe(404);
  expect(await e.DB.prepare("SELECT count(*) AS n FROM snapshots WHERE tally_id = ?").bind(tally.id).first()).toEqual({ n: 0 });
});

it("another process takes over when the first one was cut off", async () => {
  const tally = await readyTally(crew, teamId);
  await publish(tally);
  await e.DB.prepare("INSERT INTO snapshots (tally_id, key, revision, busy_until, body) VALUES (?, ?, -1, ?, '')").bind(tally.id, `${tally.president.id} `, Date.now() + 600).run();
  expect((await get(address(tally.id))).tally.id).toBe(tally.id);
});

it("no answer keeps an old name or status, whenever it was asked for first", async () => {
  const tally = await readyTally(crew, teamId);
  await publish(tally);
  (await get(address(tally.id)));
  ok(await crew.owner.patch(`/api/tallies/${tally.id}`, { name: "Renamed" }));
  ok(await move(crew.owner, tally.id, "open", "closed"));
  // The server still remembers the tally from a moment ago when it adds up this area for the first time.
  const query = `?areaId=${(await get(address(tally.id))).areas[0].id}`;
  (await get(address(tally.id, query)));
  await pause(4500);
  for (const one of ["", query]) expect((await get(address(tally.id, one))).tally, one).toMatchObject({ name: "Renamed", status: "closed" });
});

it("a tally with 4,000 wards and 20 candidates fits in the database", async () => {
  const tally = await readyTally(crew, teamId);
  await publish(tally);
  const { s } = await e.DB.prepare("SELECT structure_id AS s FROM tallies WHERE id = ?").bind(tally.id).first();
  const rows = (n: number) => JSON.stringify(Array.from({ length: n }, (_, i) => i));
  await e.DB.batch([
    e.DB.prepare("INSERT INTO areas (structure_id, id, last_id, parent_id, level, name, station_count) SELECT ?1, 1000 + value, 1000 + value, NULL, 0, 'Ward ' || value, 0 FROM json_each(?2)").bind(s, rows(4000)),
    e.DB.prepare("INSERT INTO candidates (id, contest_id, position, name) SELECT 'a-long-candidate-id-' || value, ?1, 10 + value, 'Person ' || value FROM json_each(?2)").bind(tally.president.id, rows(20)),
  ]);
  const { areas } = (await get(address(tally.id)));
  expect(areas.filter((area: Json) => area.name.startsWith("Ward")).length).toBe(4000);
  const { size } = await e.DB.prepare("SELECT max(length(body)) AS size FROM snapshots WHERE tally_id = ?").bind(tally.id).first();
  expect(size).toBeGreaterThan(0);
  expect(size).toBeLessThan(1_000_000);
});
