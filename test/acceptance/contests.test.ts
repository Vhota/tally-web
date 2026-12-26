import { beforeAll, describe, expect, it } from "vitest";
import { areaNamed, createTally, Crew, fails, ok, registerCrew, tallyWithStations, teamFor } from "./helpers";

let crew: Crew;
let teamId: string;
let tallyId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  tallyId = await tallyWithStations(crew.owner, teamId);
}, 120_000);

const path = (id = "") => `/api/tallies/${tallyId}/contests${id && `/${id}`}`;
const add = (body: object, by = crew.owner) => by.post(path(), { name: "President", candidates: [{ name: "Ama" }], ...body });
const list = async (id = tallyId) => ok(await crew.checker.get(`/api/tallies/${id}/contests`)).contests;
const people = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `Candidate ${i}` }));

describe("contests", () => {
  it("keeps the candidates in the order of the results form", async () => {
    const candidates = [{ name: "Zuri", party: "Unity" }, { name: "Ama", party: null }, { name: "Musa" }];
    const { contest } = ok(await add({ candidates }, crew.manager), 201);
    expect(contest).toEqual({
      id: expect.any(String), name: "President", areaId: null, areaName: null,
      candidates: [
        { id: expect.anything(), name: "Zuri", party: "Unity" }, { id: expect.anything(), name: "Ama", party: null },
        { id: expect.anything(), name: "Musa", party: null },
      ],
    });
    expect((await list()).find((other: any) => other.id === contest.id)).toEqual(contest);
  });

  it("can be held in one area", async () => {
    const north = await areaNamed(crew.owner, tallyId, "North");
    expect(ok(await add({ areaId: north.id }), 201).contest).toMatchObject({ areaId: north.id, areaName: "North" });
  });

  it("refuses an area that is not in this tally", async () => {
    for (const areaId of [999_999_999, -1, 1.5]) fails(await add({ areaId }), 400, "invalid");
    // Area IDs are only unique within a tally, so an empty tally has none of them.
    const north = await areaNamed(crew.owner, tallyId, "North");
    const empty = await createTally(crew.owner, teamId);
    const res = await crew.owner.post(`/api/tallies/${empty.id}/contests`, {
      name: "Governor", areaId: north.id, candidates: [{ name: "Ama" }],
    });
    fails(res, 400, "invalid");
    expect(await list(empty.id)).toEqual([]);
  });

  it.each([
    ["1 candidate", { candidates: people(1) }],
    ["200 candidates", { candidates: people(200) }],
    ["a party of 120", { candidates: [{ name: "Ama", party: "p".repeat(120) }] }],
    ["the same name in two parties", { candidates: [{ name: "Ama", party: "One" }, { name: "Ama", party: "Two" }] }],
    ["a name of 120", { name: "n".repeat(120) }],
  ])("accepts %s", async (_name, body: { name?: string; candidates?: object[] }) => {
    const { contest } = ok(await add(body), 201);
    if (body.candidates) expect(contest.candidates).toHaveLength(body.candidates.length);
  });

  it.each([
    ["no candidates", { candidates: [] }],
    ["candidates left out", { candidates: undefined }],
    ["201 candidates", { candidates: people(201) }],
    ["a party of 121", { candidates: [{ name: "Ama", party: "p".repeat(121) }] }],
    ["a candidate without a name", { candidates: [{ name: " ", party: "One" }] }],
    ["a candidate name of 121", { candidates: [{ name: "n".repeat(121) }] }],
    ["the same name and party twice", { candidates: [{ name: "Ama", party: "One" }, { name: "AMA", party: "one" }] }],
    ["the same name twice without a party", { candidates: [{ name: "Ama" }, { name: " ama ", party: null }] }],
    ["a blank name", { name: " " }],
    ["a name of 121", { name: "n".repeat(121) }],
  ])("refuses %s", async (_name, body) => {
    const before = await list();
    fails(await add(body), 400, "invalid");
    expect(await list()).toEqual(before);
  });

  it("is replaced as a whole, keeping its place in the list", async () => {
    const north = await areaNamed(crew.owner, tallyId, "North");
    const first = ok(await add({ areaId: north.id, candidates: people(3) }), 201).contest;
    const second = ok(await add({ name: "Mayor" }), 201).contest;
    const { contest } = ok(await crew.manager.put(path(first.id), { name: "Senate", candidates: [{ name: "Zuri" }, { name: "Ama" }] }));
    expect(contest).toMatchObject({ id: first.id, name: "Senate", areaId: null, areaName: null });
    expect(contest.candidates.map((candidate: any) => candidate.name)).toEqual(["Zuri", "Ama"]);
    const listed = await list();
    expect(listed.slice(-2)).toEqual([contest, second]);
  });

  it("changes nothing when the replacement is bad", async () => {
    const { contest } = ok(await add({ candidates: people(3) }), 201);
    fails(await crew.owner.put(path(contest.id), { name: "Senate", candidates: [] }), 400, "invalid");
    fails(await crew.owner.put(path(contest.id), { name: "Senate", areaId: 999_999_999, candidates: people(1) }), 400, "invalid");
    expect((await list()).find((other: any) => other.id === contest.id)).toEqual(contest);
  });

  it("is deleted", async () => {
    const { contest } = ok(await add({}), 201);
    ok(await crew.manager.delete(path(contest.id)), 204);
    expect((await list()).map((other: any) => other.id)).not.toContain(contest.id);
    fails(await crew.owner.delete(path(contest.id)), 404, "not_found");
  });

  it("cannot be reached through another tally, even in the same team", async () => {
    const { contest } = ok(await add({}), 201);
    const other = await tallyWithStations(crew.owner, teamId);
    const wrong = `/api/tallies/${other}/contests/${contest.id}`;
    fails(await crew.owner.put(wrong, { name: "Taken", candidates: people(1) }), 404, "not_found");
    fails(await crew.owner.delete(wrong), 404, "not_found");
    expect((await list()).find((item: any) => item.id === contest.id)).toEqual(contest);
  });
});
