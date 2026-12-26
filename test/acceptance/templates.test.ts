import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, allStations, areaNamed, areas, assign, codes, createTally, createTeam, Crew, fails, importStations, LEVELS, ok, pause,
  registerCrew, row, stationIds, tallyBody, tallyWithStations, teamFor, unique,
} from "./helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 120_000);

const details = (extra: object = {}) => ({
  name: unique("Stations"), source: "Electoral commission website", sourceDate: "2026-11-30", ...extra,
});
const publish = async (tallyId: string, extra: object = {}) =>
  ok(await crew.owner.post(`/api/tallies/${tallyId}/template`, details(extra)), 201).template;
const copyAsOutsider = async (templateId: string) => {
  const theirTeam = await createTeam(crew.outsider);
  return (await createTally(crew.outsider, theirTeam, { levels: undefined, templateId })).id as string;
};
/** What a template promises to carry over, without IDs, which belong to each tally. */
const contents = async (by: Crew["owner"], tallyId: string) =>
  (await allStations(by, tallyId))
    .map(({ id: _id, areaId: _areaId, ...rest }) => rest)
    .sort((a, b) => (a.code < b.code ? -1 : 1));

describe("SET-3: a copied template can be changed without affecting the original", () => {
  it("copies the levels, areas and stations, but no contests, people or assignments", async () => {
    const original = await tallyWithStations(crew.owner, teamId);
    const ids = await stationIds(crew.owner, original);
    await assign(crew.owner, original, crew.collector.id, [ids.N1!]);
    ok(await crew.owner.post(`/api/tallies/${original}/contests`, { name: "President", candidates: [{ name: "A" }] }), 201);
    const template = await publish(original);
    const copy = await copyAsOutsider(template.id);
    expect(ok(await crew.outsider.get(`/api/tallies/${copy}`)).tally).toMatchObject({
      levels: LEVELS, stationCount: 6, visibility: "private", status: "setup",
    });
    expect(await contents(crew.outsider, copy)).toEqual(await contents(crew.owner, original));
    expect((await areas(crew.outsider, copy)).map((area) => [area.name, area.stationCount])).toEqual([["North", 3], ["South", 3]]);
    expect((await areaNamed(crew.outsider, copy, "South", "Gamma")).stationCount).toBe(2);
    expect(ok(await crew.outsider.get(`/api/tallies/${copy}/contests`)).contests).toEqual([]);
    expect(ok(await crew.outsider.get(`/api/tallies/${copy}/assignments`))).toEqual({ assignments: [], unassignedStations: 6 });
    // A copy is not a way in to the team that published.
    fails(await crew.outsider.get(`/api/tallies/${original}`), 404, "not_found");
    fails(await crew.owner.get(`/api/tallies/${copy}`), 404, "not_found");
  });

  it("keeps the original and the template as they were when the copy changes", async () => {
    const original = await tallyWithStations(crew.owner, teamId);
    const before = await contents(crew.owner, original);
    const template = await publish(original);
    const copy = await copyAsOutsider(template.id);
    ok(await importStations(crew.outsider, copy, [row(0, ["Elsewhere"], "E1")], { replace: true, levels: ["Zone", "Station"] }));
    ok(await crew.outsider.patch(`/api/tallies/${copy}`, { name: "Changed", country: "KE" }));

    expect(await contents(crew.owner, original)).toEqual(before);
    expect(ok(await crew.owner.get(`/api/tallies/${original}`)).tally).toMatchObject({ levels: LEVELS, country: "ZA", stationCount: 6 });
    expect(ok(await crew.outsider.get(`/api/templates/${template.id}`)).template).toMatchObject({
      name: template.name, country: "ZA", levels: LEVELS, stationCount: 6,
    });
    expect(await contents(crew.outsider, await copyAsOutsider(template.id))).toEqual(before);
  });

  it("keeps the template as published when the original changes", async () => {
    const original = await tallyWithStations(crew.owner, teamId);
    const before = await contents(crew.owner, original);
    const template = await publish(original);
    ok(await importStations(crew.owner, original, [row(0, ["New", "New"], "X1")], { replace: true }));
    expect(ok(await crew.owner.get(`/api/templates/${template.id}`)).template.stationCount).toBe(6);
    expect(await contents(crew.outsider, await copyAsOutsider(template.id))).toEqual(before);
  });

  it("keeps the copies when the template and the original are deleted", async () => {
    const original = await tallyWithStations(crew.owner, teamId);
    const template = await publish(original);
    const copy = await copyAsOutsider(template.id);
    ok(await crew.owner.delete(`/api/tallies/${original}`), 204);
    ok(await crew.outsider.get(`/api/templates/${template.id}`));
    const second = await copyAsOutsider(template.id);
    ok(await crew.owner.delete(`/api/templates/${template.id}`), 204);
    fails(await crew.outsider.get(`/api/templates/${template.id}`), 404, "not_found");
    for (const id of [copy, second]) expect(await codes(crew.outsider, id)).toHaveLength(6);
  });
});

describe("publishing a template", () => {
  it("credits the team and never a person", async () => {
    const publisher = await createTeam(crew.owner, "Fair Count");
    await addMember(crew.owner, publisher, crew.manager, "manager");
    await addMember(crew.owner, publisher, crew.collector, "collector");
    const template = await publish(await tallyWithStations(crew.owner, publisher), { name: "Stations 2026" });
    expect(template).toEqual({
      id: expect.any(String), name: "Stations 2026", country: "ZA", source: "Electoral commission website",
      sourceDate: "2026-11-30", author: "Fair Count", levels: LEVELS, stationCount: 6,
      publishedAt: expect.any(String), mine: true,
    });
    const get = async (who: Crew["owner"]) => {
      const res = await who.get(`/api/templates/${template.id}`);
      expect(res.text).not.toContain(crew.owner.id);
      expect(res.text).not.toContain(crew.owner.username);
      expect(res.text).not.toContain(publisher);
      return ok(res).template;
    };
    expect(await get(crew.manager)).toEqual(template);
    expect(await get(crew.collector)).toEqual({ ...template, mine: false });
    expect(await get(crew.outsider)).toEqual({ ...template, mine: false });
  });

  it("needs at least one station", async () => {
    const { id } = await createTally(crew.owner, teamId);
    fails(await crew.owner.post(`/api/tallies/${id}/template`, details()), 409, "conflict");
  });

  it("checks the name, the source and its date", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    await publish(tallyId, { source: "s".repeat(300) });
    for (const bad of [
      { source: "" }, { source: "  " }, { source: undefined }, { source: "s".repeat(301) }, { sourceDate: "2026-02-30" },
      { sourceDate: "last year" }, { sourceDate: undefined }, { name: "" }, { name: "n".repeat(121) },
    ]) {
      fails(await crew.owner.post(`/api/tallies/${tallyId}/template`, details(bad)), 400, "invalid");
    }
  });

  it("lists templates newest first, by country", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    ok(await crew.owner.patch(`/api/tallies/${tallyId}`, { country: "GH" }));
    const first = await publish(tallyId);
    await pause(1100);
    const second = await publish(tallyId);
    const listed = ok(await crew.outsider.get("/api/templates?country=GH")).templates;
    expect(listed).toEqual([{ ...second, mine: false }, { ...first, mine: false }]);
    const all = ok(await crew.outsider.get("/api/templates")).templates.map((template: any) => template.id);
    expect(all.indexOf(second.id)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(second.id)).toBeLessThan(all.indexOf(first.id));
    expect(ok(await crew.outsider.get("/api/templates?country=FR")).templates).toEqual([]);
  });

  it("refuses levels and a template together", async () => {
    const template = await publish(await tallyWithStations(crew.owner, teamId));
    const res = await crew.owner.post(`/api/teams/${teamId}/tallies`, tallyBody({ templateId: template.id }));
    fails(res, 400, "invalid");
  });
});

describe("deleting a template", () => {
  it("is not possible for an owner of another team", async () => {
    const template = await publish(await tallyWithStations(crew.owner, teamId));
    await createTeam(crew.outsider);
    fails(await crew.outsider.delete(`/api/templates/${template.id}`), 403, "forbidden");
    ok(await crew.outsider.get(`/api/templates/${template.id}`));
  });

  it("answers 404 for one that does not exist", async () => {
    fails(await crew.owner.delete("/api/templates/no-such-template"), 404, "not_found");
    fails(await crew.owner.get("/api/templates/no-such-template"), 404, "not_found");
  });
});
