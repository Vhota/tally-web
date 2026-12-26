/** Rules that were settled after the first round of tests. */
import { beforeAll, expect, it } from "vitest";
import { type Crew, fails, ok, registerCrew, teamFor } from "./helpers";
import * as h from "./collecting-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

it("reports without figures are not flagged for missing totals", async () => {
  const tally = await h.readyTally(crew, teamId);
  const body = { round: "open", stationId: tally.station.N1, contestId: null, stream: null, kind: "not_opened", photos: [] };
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
