/** Rules that were settled after the first round of tests. */
import { beforeAll, expect, it } from "vitest";
import { type Crew, fails, importStations, ok, registerCrew, row, teamFor } from "./helpers";
import * as h from "./collecting-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

it("reports without figures are not flagged for missing totals", async () => {
  const tally = await h.readyTally(crew, teamId);
  const body = { round: "open", stationCode: "N1", contestId: null, stream: null, kind: "not_opened", photos: [] };
  const id = await h.sent(tally, crew.collector, body as any);
  expect((await h.one(crew.owner, tally, id)).flags).toEqual([]);
});

it("a repeat is answered even after the station was unassigned", async () => {
  const tally = await h.readyTally(crew, teamId);
  const id = await h.sendResult(tally, crew.collector, "N1", {});
  ok(await crew.owner.post(`/api/tallies/${tally.id}/assignments/remove`, { userId: crew.collector.id, all: true }));
  ok(await crew.collector.post(`/api/tallies/${tally.id}/submissions`, { id, sealed: "anything" }));
});

it("results stay when the collector leaves the team", async () => {
  const team = await teamFor(crew);
  const tally = await h.readyTally(crew, team);
  const id = await h.sendResult(tally, crew.collector, "N1", {});
  ok(await crew.owner.delete(`/api/teams/${team}/members/${crew.collector.id}`), 204);
  expect((await h.one(crew.owner, tally, id)).sentBy).toEqual({ id: crew.collector.id, displayName: crew.collector.displayName });
});

it("photos that no result uses cannot be opened, and none are taken outside a round", async () => {
  const tally = await h.readyTally(crew, teamId);
  const photo = await h.upload(tally, crew.collector);
  expect((await h.getPhoto(tally, crew.owner, photo)).status).toBe(404);
  ok(await h.move(crew.owner, tally.id, "open", "closed"));
  await expect(h.upload(tally, crew.collector)).rejects.toThrow(/409/);
});

it("a malformed list query is refused", async () => {
  const tally = await h.readyTally(crew, teamId);
  for (const query of ["cursor=x", "stationId=-1", "flagged=2", "limit=0", "limit=101"]) {
    fails(await crew.owner.get(`/api/tallies/${tally.id}/submissions?${query}`), 400, "invalid");
  }
});

it("a result sealed before the station list was replaced still reaches the right station", async () => {
  const tally = await h.readyTally(crew, teamId);
  const late = h.result(tally, "N1", []);
  ok(await h.move(crew.owner, tally.id, "open", "setup"));
  // A station that was forgotten now comes first, so every station gets another number.
  ok(await importStations(crew.owner, tally.id, [row(0, ["North", "Alpha"], "N0"), row(1, ["North", "Alpha"], "N1", { registeredVoters: 1000 })], { replace: true }));
  const { stations } = ok(await crew.owner.get(`/api/tallies/${tally.id}/stations`));
  ok(await crew.owner.post(`/api/tallies/${tally.id}/assignments`, { userId: crew.collector.id, stationIds: stations.map((s: any) => s.id) }));
  ok(await h.move(crew.owner, tally.id, "setup", "open"));
  const id = await h.sent(tally, crew.collector, { ...late, photos: [{ id: await h.upload(tally, crew.collector) }] });
  expect((await h.one(crew.owner, tally, id)).station.code).toBe("N1");
});

it("nobody can take a photo off a result by racing with the same id", async () => {
  const tally = await h.readyTally(crew, teamId);
  const photo = await h.upload(tally, crew.collector);
  const victim = await h.sent(tally, crew.collector, h.result(tally, "N1", [photo]));
  ok(await crew.owner.post(`/api/tallies/${tally.id}/assignments`, { userId: crew.collector2.id, stationIds: [tally.station.N1] }));
  for (let i = 0; i < 4; i++) {
    const id = h.newId();
    const own = await h.upload(tally, crew.collector2);
    await Promise.all([own, photo].map((p) => h.submit(tally, crew.collector2, h.result(tally, "N1", [p]), id)));
  }
  expect((await h.one(crew.owner, tally, victim)).photos).toEqual([{ id: photo }]);
});
