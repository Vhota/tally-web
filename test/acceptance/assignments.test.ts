import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, allStations, areaNamed, assign, codes, createTally, createTeam, Crew, fails, ok, registerCrew, row, stationIds,
  tallyWithStations, teamFor, User,
} from "./helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 120_000);

const path = (tallyId: string, rest = "") => `/api/tallies/${tallyId}/assignments${rest}`;
const give = (tallyId: string, body: object, by: User = crew.manager) => by.post(path(tallyId), body);
const take = (tallyId: string, body: object, by: User = crew.manager) => by.post(path(tallyId, "/remove"), body);
const idsOf = async (tallyId: string, user: User) =>
  ok(await crew.owner.get(path(tallyId, `/${user.id}`))).stationIds.sort((a: number, b: number) => a - b);
const setUp = async () => {
  const tallyId = await tallyWithStations(crew.owner, teamId);
  return { tallyId, ids: await stationIds(crew.owner, tallyId) };
};

describe("what a collector sees", () => {
  it("is nothing before anything is assigned", async () => {
    const { tallyId } = await setUp();
    expect(await allStations(crew.collector, tallyId)).toEqual([]);
    expect(ok(await crew.collector.get(`/api/tallies/${tallyId}`))).toMatchObject({ tally: { stationCount: 0 }, role: "collector" });
  });

  it("is only their own stations, however they ask", async () => {
    const { tallyId, ids } = await setUp();
    await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.S1!]);
    await assign(crew.owner, tallyId, crew.collector2.id, [ids.N2!, ids.S1!]);
    const [north, south] = [await areaNamed(crew.owner, tallyId, "North"), await areaNamed(crew.owner, tallyId, "South")];
    expect(await codes(crew.collector, tallyId)).toEqual(["N1", "S1"]);
    expect(await codes(crew.collector2, tallyId)).toEqual(["N2", "S1"]);
    expect(await codes(crew.collector, tallyId, { limit: "1" })).toEqual(["N1", "S1"]);
    expect(await codes(crew.collector, tallyId, { areaId: String(north.id) })).toEqual(["N1"]);
    expect(await codes(crew.collector, tallyId, { areaId: String(south.id) })).toEqual(["S1"]);
    expect(await codes(crew.collector, tallyId, { q: "N2" })).toEqual([]);
    expect(await codes(crew.collector, tallyId, { q: "school" })).toEqual(["N1", "S1"]);
  });

  it("does not include the size of the whole tally", async () => {
    const { tallyId, ids } = await setUp();
    await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.S1!]);
    const listed = async (who: User) =>
      ok(await who.get(`/api/teams/${teamId}`)).tallies.find((tally: any) => tally.id === tallyId).stationCount;
    expect(ok(await crew.collector.get(`/api/tallies/${tallyId}`)).tally.stationCount).toBe(2);
    expect(await listed(crew.collector)).toBe(2);
    expect(await listed(crew.collector2)).toBe(0);
    expect(await listed(crew.checker)).toBe(6);
    fails(await crew.collector.get(`/api/tallies/${tallyId}/areas`), 403, "forbidden");
  });

  it("does not spill into another tally whose stations have the same IDs", async () => {
    const [one, two] = [await setUp(), await setUp()];
    await assign(crew.owner, one.tallyId, crew.collector.id, Object.values(one.ids));
    expect(await allStations(crew.collector, two.tallyId)).toEqual([]);
    expect(await idsOf(two.tallyId, crew.collector)).toEqual([]);
    expect(ok(await crew.owner.get(path(two.tallyId))).unassignedStations).toBe(6);
  });

  it("ends as soon as a station is taken away", async () => {
    const { tallyId, ids } = await setUp();
    await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.N2!]);
    expect(ok(await take(tallyId, { userId: crew.collector.id, stationIds: [ids.N1] }))).toEqual({ removed: 1 });
    expect(await codes(crew.collector, tallyId)).toEqual(["N2"]);
  });
});

describe("assigning", () => {
  it("reports every collector, and the stations nobody has", async () => {
    const { tallyId, ids } = await setUp();
    await assign(crew.manager, tallyId, crew.collector.id, [ids.N1!, ids.N2!]);
    const body = ok(await crew.manager.get(path(tallyId)));
    expect(body.unassignedStations).toBe(4);
    expect(body.assignments).toHaveLength(2);
    expect(body.assignments).toEqual(expect.arrayContaining([
      { userId: crew.collector.id, displayName: crew.collector.displayName, stationCount: 2 },
      { userId: crew.collector2.id, displayName: crew.collector2.displayName, stationCount: 0 },
    ]));
  });

  it("counts a shared station once, and an existing assignment not at all", async () => {
    const { tallyId, ids } = await setUp();
    expect(await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.N2!])).toBe(2);
    expect(await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.N2!])).toBe(0);
    expect(await assign(crew.owner, tallyId, crew.collector.id, [ids.N2!, ids.N3!])).toBe(1);
    expect(await assign(crew.owner, tallyId, crew.collector2.id, [ids.N1!])).toBe(1);
    expect(await idsOf(tallyId, crew.collector)).toEqual([ids.N1, ids.N2, ids.N3].sort((a, b) => a! - b!));
    expect(ok(await crew.owner.get(path(tallyId))).unassignedStations).toBe(3);
  });

  it("gives and takes a whole area, with everything below it", async () => {
    const { tallyId, ids } = await setUp();
    const userId = crew.collector.id;
    const [north, beta] = [await areaNamed(crew.owner, tallyId, "North"), await areaNamed(crew.owner, tallyId, "North", "Beta")];
    await assign(crew.owner, tallyId, userId, [ids.N1!, ids.S1!]);
    expect(ok(await give(tallyId, { userId, areaId: north.id }))).toEqual({ added: 2 });
    expect(await codes(crew.collector, tallyId)).toEqual(["N1", "N2", "N3", "S1"]);
    expect(ok(await take(tallyId, { userId, areaId: beta.id }))).toEqual({ removed: 1 });
    expect(ok(await take(tallyId, { userId, areaId: beta.id }))).toEqual({ removed: 0 });
    expect(await codes(crew.collector, tallyId)).toEqual(["N1", "N2", "S1"]);
  });

  it("takes everything from one person in one tally only", async () => {
    const [one, two] = [await setUp(), await setUp()];
    for (const { tallyId, ids } of [one, two]) {
      await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.N2!]);
      await assign(crew.owner, tallyId, crew.collector2.id, [ids.N1!]);
    }
    expect(ok(await take(one.tallyId, { userId: crew.collector.id, all: true }))).toEqual({ removed: 2 });
    expect(await codes(crew.collector, one.tallyId)).toEqual([]);
    expect(await codes(crew.collector2, one.tallyId)).toEqual(["N1"]);
    expect(await codes(crew.collector, two.tallyId)).toEqual(["N1", "N2"]);
  });

  it("refuses anyone who is not a collector in this team", async () => {
    const { tallyId, ids } = await setUp();
    // The outsider is a collector, but in somebody else's team.
    await addMember(crew.checker, await createTeam(crew.checker), crew.outsider, "collector");
    for (const userId of [crew.owner.id, crew.manager.id, crew.checker.id, crew.outsider.id, "nobody"]) {
      fails(await give(tallyId, { userId, stationIds: [ids.N1] }), 400, "invalid");
    }
    expect(ok(await crew.owner.get(path(tallyId))).unassignedStations).toBe(6);
    fails(await crew.outsider.get(`/api/tallies/${tallyId}/stations`), 404, "not_found");
  });

  it("does all or nothing when one station is not in the tally", async () => {
    const { tallyId, ids } = await setUp();
    const userId = crew.collector.id;
    fails(await give(tallyId, { userId, stationIds: [ids.N1, 999_999_999] }), 400, "invalid");
    fails(await give(tallyId, { userId, areaId: 999_999_999 }), 400, "invalid");
    expect(await idsOf(tallyId, crew.collector)).toEqual([]);
    await assign(crew.owner, tallyId, userId, [ids.N1!]);
    fails(await take(tallyId, { userId, stationIds: [ids.N1, 999_999_999] }), 400, "invalid");
    fails(await take(tallyId, { userId, areaId: 999_999_999 }), 400, "invalid");
    expect(await idsOf(tallyId, crew.collector)).toEqual([ids.N1]);
    // A real ID from a full tally means nothing in an empty one.
    const empty = await createTally(crew.owner, teamId);
    fails(await give(empty.id, { userId, stationIds: [ids.N1] }), 400, "invalid");
  });

  it("refuses a malformed request", async () => {
    const { tallyId, ids } = await setUp();
    const userId = crew.collector.id;
    for (const body of [
      { userId }, { userId, stationIds: [] }, { userId, stationIds: "all" }, { userId, stationIds: [1.5] },
      { userId, stationIds: [null] }, { stationIds: [ids.N1] },
    ]) {
      fails(await give(tallyId, body), 400, "invalid");
    }
    // Forgetting to say what to remove must not remove everything.
    await assign(crew.owner, tallyId, userId, [ids.N1!]);
    for (const body of [{ userId }, { userId, all: false }, { userId, stationIds: [] }]) {
      fails(await take(tallyId, body), 400, "invalid");
    }
    expect(await idsOf(tallyId, crew.collector)).toEqual([ids.N1]);
  });

  it("takes 5,000 stations at a time and no more", async () => {
    const stations = Array.from({ length: 5001 }, (_, i) => row(i, ["North", "Alpha"], `C${i}`));
    const tallyId = await tallyWithStations(crew.owner, teamId, stations);
    const all = Object.values(await stationIds(crew.owner, tallyId));
    const userId = crew.collector.id;
    fails(await give(tallyId, { userId, stationIds: all }), 400, "invalid");
    expect(ok(await give(tallyId, { userId, stationIds: all.slice(0, 5000) }))).toEqual({ added: 5000 });
    expect(await allStations(crew.collector, tallyId)).toHaveLength(5000);
    expect(ok(await take(tallyId, { userId, stationIds: all.slice(0, 5000) }))).toEqual({ removed: 5000 });
  }, 120_000);
});
