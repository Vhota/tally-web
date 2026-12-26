import { beforeAll, describe, expect, it } from "vitest";
import {
  assign, createTally, createTeam, Crew, fails, LEVELS, ok, registerCrew, stationIds, tallyBody, tallyWithStations, teamFor,
} from "./helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 120_000);

const create = (extra: object) => crew.owner.post(`/api/teams/${teamId}/tallies`, tallyBody(extra));

describe("creating a tally", () => {
  it("starts private, in setup and empty", async () => {
    const { tally } = ok(await create({ name: "General  election" }), 201);
    expect(tally).toEqual({
      id: expect.any(String), teamId, name: "General election", country: "ZA", electionDate: "2027-05-12",
      levels: LEVELS, stationCount: 0, status: "setup", visibility: "private", suspended: null, createdAt: expect.any(String),
    });
    expect(ok(await crew.checker.get(`/api/tallies/${tally.id}`))).toEqual({ tally, role: "checker" });
    expect(ok(await crew.checker.get(`/api/teams/${teamId}`)).tallies).toContainEqual(tally);
  });

  it.each([
    ["2 levels", { levels: ["Region", "Station"] }],
    ["8 levels", { levels: ["A", "B", "C", "D", "E", "F", "G", "H"] }],
    ["a level name of 40", { levels: ["L".repeat(40), "Station"] }],
    ["29 February in a leap year", { electionDate: "2028-02-29" }],
    ["a name of 120", { name: "n".repeat(120) }],
  ])("accepts %s", async (_name, extra) => {
    expect(ok(await create(extra), 201).tally).toMatchObject(extra);
  });

  it.each([
    ["1 level", { levels: ["Station"] }],
    ["9 levels", { levels: ["A", "B", "C", "D", "E", "F", "G", "H", "I"] }],
    ["levels that differ only in case", { levels: ["Ward", "ward", "Station"] }],
    ["levels that differ only in spacing", { levels: ["Ward", " Ward ", "Station"] }],
    ["a blank level", { levels: ["Province", " ", "Station"] }],
    ["a level name of 41", { levels: ["L".repeat(41), "Station"] }],
    ["levels that are not a list", { levels: "Province" }],
    ["neither levels nor a template", { levels: undefined }],
    ["29 February in an ordinary year", { electionDate: "2027-02-29" }],
    ["month 13", { electionDate: "2027-13-01" }],
    ["a short date", { electionDate: "2027-5-1" }],
    ["a date with a time", { electionDate: "2027-05-12T00:00:00Z" }],
    ["no date", { electionDate: undefined }],
    ["a three-letter country", { country: "ZAF" }],
    ["a country with a digit", { country: "Z1" }],
    ["no country", { country: undefined }],
    ["a blank name", { name: "  " }],
    ["a name of 121", { name: "n".repeat(121) }],
  ])("refuses %s", async (_name, extra) => {
    fails(await create(extra), 400, "invalid");
  });

  it("answers 404 for an unknown template", async () => {
    fails(await create({ levels: undefined, templateId: "no-such-template" }), 404, "not_found");
  });
});

describe("changing a tally", () => {
  it("changes only what is sent", async () => {
    const tally = await createTally(crew.owner, teamId);
    const renamed = ok(await crew.manager.patch(`/api/tallies/${tally.id}`, { name: "Second round" })).tally;
    expect(renamed).toEqual({ ...tally, name: "Second round" });
    const moved = ok(await crew.owner.patch(`/api/tallies/${tally.id}`, { country: "KE", electionDate: "2028-02-29" })).tally;
    expect(moved).toEqual({ ...renamed, country: "KE", electionDate: "2028-02-29" });
  });

  it("changes nothing when any field is bad", async () => {
    const tally = await createTally(crew.owner, teamId);
    fails(await crew.owner.patch(`/api/tallies/${tally.id}`, { name: "Half", electionDate: "2027-02-30" }), 400, "invalid");
    expect(ok(await crew.owner.get(`/api/tallies/${tally.id}`)).tally).toEqual(tally);
  });

  it("cannot be used to publish a tally or move it to another team", async () => {
    const tally = await createTally(crew.owner, teamId);
    const other = await createTeam(crew.owner);
    // The contract does not say whether unknown fields are ignored or refused, only which can change.
    await crew.owner.patch(`/api/tallies/${tally.id}`, {
      name: tally.name, visibility: "public", status: "closed", teamId: other, stationCount: 9, id: "x",
    });
    expect(ok(await crew.owner.get(`/api/tallies/${tally.id}`)).tally).toEqual(tally);
  });
});

describe("deleting a tally", () => {
  it("removes it for everyone and leaves the others alone", async () => {
    const [gone, kept] = [await tallyWithStations(crew.owner, teamId), await tallyWithStations(crew.owner, teamId)];
    const ids = await stationIds(crew.owner, gone);
    await assign(crew.owner, gone, crew.collector.id, [ids.N1!]);
    ok(await crew.owner.delete(`/api/tallies/${gone}`), 204);
    for (const who of [crew.owner, crew.manager, crew.collector, crew.checker]) {
      fails(await who.get(`/api/tallies/${gone}`), 404, "not_found");
      fails(await who.get(`/api/tallies/${gone}/stations`), 404, "not_found");
      const listed = ok(await who.get(`/api/teams/${teamId}`)).tallies.map((tally: any) => tally.id);
      expect(listed).not.toContain(gone);
      expect(listed).toContain(kept);
    }
    expect(ok(await crew.owner.get(`/api/tallies/${kept}`)).tally.stationCount).toBe(6);
  });
});

describe("tallies of another team", () => {
  it("look exactly like tallies that do not exist", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    await createTeam(crew.outsider);
    for (const path of ["", "/stations", "/areas", "/contests", "/assignments"]) {
      const theirs = await crew.outsider.get(`/api/tallies/${tallyId}${path}`);
      const none = await crew.outsider.get(`/api/tallies/does-not-exist${path}`);
      fails(theirs, 404, "not_found");
      expect(none.status).toBe(404);
      expect(theirs.body).toEqual(none.body);
    }
    fails(await crew.outsider.post(`/api/teams/${teamId}/tallies`, tallyBody()), 404, "not_found");
  });
});
