import { beforeAll, describe, expect, it } from "vitest";
import {
  allStations, areaNamed, areas, assign, Client, codes, createTally, createTeam, Crew, fails, importStations, LEVELS, ok, register,
  registerCrew, Res, Row, row, sixStations, stationIds, tallyWithStations, teamFor,
} from "./helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 120_000);

const emptyTally = async () => (await createTally(crew.owner, teamId)).id as string;
const tallyOf = async (tallyId: string) => ok(await crew.owner.get(`/api/tallies/${tallyId}`)).tally;

function rejected(res: Res, count: number) {
  fails(res, 422, "import_errors");
  expect(res.body.errorCount).toBe(count);
  for (const error of res.body.errors) {
    expect(error).toEqual({
      row: expect.any(Number), field: expect.any(String), code: expect.any(String), message: expect.any(String),
    });
  }
  return res.body.errors as { row: number; field: string; code: string; message: string }[];
}

async function expectEmpty(tallyId: string) {
  expect((await tallyOf(tallyId)).stationCount).toBe(0);
  expect(await areas(crew.owner, tallyId)).toEqual([]);
  expect(await allStations(crew.owner, tallyId)).toEqual([]);
}

describe("SET-1: a new user creates a team and a tally, and imports 50,000 stations", () => {
  const TOTAL = 50_000;
  const LEVELS4 = ["Province", "District", "Ward", "Station"];
  let owner: Client;
  let team: string;
  let tallyId: string;

  it("imports them all, and reads every one back", async () => {
    owner = await register("national");
    team = await createTeam(owner);
    tallyId = (await createTally(owner, team, { levels: LEVELS4 })).id;
    // 10 provinces, 100 districts and 1,000 wards of 50 stations.
    const stations: Row[] = Array.from({ length: TOTAL }, (_, i) => ({
      row: i + 2,
      areas: [`Province ${i % 10}`, `District ${i % 100}`, `Ward ${i % 1000}`],
      code: `ST-${String(i).padStart(6, "0")}`,
      name: `Primary School ${i}`,
      registeredVoters: i % 3000,
      latitude: -30 + (i % 100) / 100,
      longitude: 25 + (i % 100) / 100,
      streams: (i % 5) + 1,
    }));
    const body = ok(await importStations(owner, tallyId, stations, { levels: LEVELS4 }));
    expect(body).toEqual({ imported: TOTAL, areas: 1110, dryRun: false });

    const { tally } = ok(await owner.get(`/api/tallies/${tallyId}`));
    expect(tally).toMatchObject({ stationCount: TOTAL, levels: LEVELS4 });
    const provinces = await areas(owner, tallyId);
    expect(provinces).toHaveLength(10);
    expect(provinces.every((area) => area.stationCount === TOTAL / 10)).toBe(true);

    const seen = await allStations(owner, tallyId);
    expect(seen).toHaveLength(TOTAL);
    expect(new Set(seen.map((station) => station.id)).size).toBe(TOTAL);
    expect(new Set(seen.map((station) => station.code)).size).toBe(TOTAL);
    const byCode = new Map(seen.map((station) => [station.code, station]));
    for (const i of [0, 1, 999, 25_001, TOTAL - 1]) {
      const { row: _row, areas: areaPath, ...rest } = stations[i]!;
      expect(byCode.get(rest.code)).toEqual({ id: expect.any(Number), areaId: expect.any(Number), ...rest, areaPath });
    }
  }, 300_000);

  it("can be published and copied at that size", async () => {
    const { template } = ok(
      await owner.post(`/api/tallies/${tallyId}/template`, { name: "All of it", source: "The commission", sourceDate: "2026-11-01" }),
      201,
    );
    expect(template.stationCount).toBe(TOTAL);
    const copy = await createTally(owner, team, { levels: undefined, templateId: template.id });
    expect(copy.stationCount).toBe(TOTAL);
    expect(await areas(owner, copy.id)).toHaveLength(10);
  }, 300_000);
});

describe("SET-2: a bad import is rejected with its row numbers, and nothing is saved", () => {
  it("lists duplicate codes, ignoring case and spacing, and names the first row", async () => {
    const tallyId = await emptyTally();
    const stations = [
      { ...row(0, ["North", "Alpha"], "AB1"), row: 17 },
      { ...row(1, ["North", "Alpha"], "OK2"), row: 18 },
      { ...row(2, ["North", "Alpha"], "ab1"), row: 19 },
      { ...row(3, ["South", "Beta"], " AB1 "), row: 23 },
    ];
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 2);
    expect(errors.map(({ row, field, code }) => ({ row, field, code }))).toEqual([
      { row: 19, field: "code", code: "duplicate_code" }, { row: 23, field: "code", code: "duplicate_code" },
    ]);
    errors.forEach((error) => expect(error.message).toMatch(/\b17\b/));
    await expectEmpty(tallyId);
  });

  it("lists missing parent areas", async () => {
    const tallyId = await emptyTally();
    const stations = sixStations();
    stations[1]!.areas = ["", "Alpha"];
    stations[4]!.areas = ["South", "   "];
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 2);
    expect(errors.map(({ row, field, code }) => ({ row, field, code }))).toEqual([
      { row: 3, field: "areas", code: "missing_area" }, { row: 6, field: "areas", code: "missing_area" },
    ]);
    await expectEmpty(tallyId);
  });

  it("lists every kind of error together, in row order", async () => {
    const tallyId = await emptyTally();
    const stations = sixStations();
    stations[0]!.code = " ";
    stations[1]!.name = "";
    stations[2]!.areas = ["North", ""];
    stations[4]!.code = "s1";
    stations[5]!.streams = 0;
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 5);
    expect(errors.map(({ row, field, code }) => [row, field, code])).toEqual([
      [2, "code", "missing"], [3, "name", "missing"], [4, "areas", "missing_area"], [6, "code", "duplicate_code"],
      [7, "streams", "invalid"],
    ]);
    await expectEmpty(tallyId);
  });

  it("shows the first 200 errors and counts the rest", async () => {
    const tallyId = await emptyTally();
    const stations = Array.from({ length: 300 }, (_, i) => row(i, ["North", "Alpha"], `C${i}`, i < 250 ? { name: "" } : {}));
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 250);
    expect(errors.map((error) => error.row)).toEqual(Array.from({ length: 200 }, (_, i) => i + 2));
    await expectEmpty(tallyId);
  });

  it("finds one bad row at the end of a large file, and saves none of the good ones", async () => {
    const tallyId = await emptyTally();
    const stations = Array.from({ length: 20_000 }, (_, i) => row(i, [`P${i % 9}`, `D${i % 90}`], `C${i}`));
    stations.push(row(20_000, ["P0", "D0"], "c0"));
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 1);
    expect(errors[0]).toMatchObject({ row: 20_002, field: "code", code: "duplicate_code" });
    await expectEmpty(tallyId);
  }, 120_000);

  it("keeps the old stations, levels, assignments and contests when a replacement is rejected", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    const before = await allStations(crew.owner, tallyId);
    const ids = await stationIds(crew.owner, tallyId);
    await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!]);
    const north = await areaNamed(crew.owner, tallyId, "North");
    ok(await crew.owner.post(`/api/tallies/${tallyId}/contests`, {
      name: "Governor", areaId: north.id, candidates: [{ name: "A" }],
    }), 201);
    const bad = [row(0, ["New", "New"], "X1"), row(1, ["New", "New"], "X1")];
    const levels = ["State", "County", "Station"];
    rejected(await importStations(crew.owner, tallyId, bad, { replace: true, levels }), 1);
    expect(await allStations(crew.owner, tallyId)).toEqual(before);
    expect((await tallyOf(tallyId)).levels).toEqual(LEVELS);
    expect(await codes(crew.collector, tallyId)).toEqual(["N1"]);
    expect(ok(await crew.owner.get(`/api/tallies/${tallyId}/contests`)).contests).toHaveLength(1);
  });

  it.each([
    ["registeredVoters", -1], ["registeredVoters", 1_000_001], ["registeredVoters", 1.5],
    ["streams", 0], ["streams", 101], ["streams", 1.5],
    ["code", "C".repeat(61)], ["name", "N".repeat(121)],
  ])("refuses %s of %s", async (field, value) => {
    const tallyId = await emptyTally();
    const stations = [row(0, ["North", "Alpha"], "A1"), row(1, ["North", "Alpha"], "A2", { [field]: value })];
    const errors = rejected(await importStations(crew.owner, tallyId, stations), 1);
    expect(errors[0]).toMatchObject({ row: 3, field, code: "invalid" });
    await expectEmpty(tallyId);
  });

  it.each([
    ["latitude over 90", { latitude: 90.001, longitude: 0 }, "latitude"],
    ["latitude under -90", { latitude: -90.001, longitude: 0 }, "latitude"],
    ["longitude over 180", { latitude: 0, longitude: 180.001 }, "longitude"],
    ["longitude under -180", { latitude: 0, longitude: -180.001 }, "longitude"],
    ["latitude alone", { latitude: 1 }, null],
    ["longitude alone", { longitude: 1 }, null],
  ])("refuses %s", async (_name, extra, field) => {
    const tallyId = await emptyTally();
    const errors = rejected(await importStations(crew.owner, tallyId, [row(0, ["North", "Alpha"], "A1", extra)]), 1);
    expect(errors[0]).toMatchObject({ row: 2, code: "invalid" });
    if (field) expect(errors[0]!.field).toBe(field);
    await expectEmpty(tallyId);
  });
});

describe("importing", () => {
  it("accepts the smallest and largest values, and fills in the defaults", async () => {
    const tallyId = await emptyTally();
    const area = ["North", "Alpha"];
    ok(await importStations(crew.manager, tallyId, [
      row(0, area, "MIN", { registeredVoters: 0, latitude: -90, longitude: -180, streams: 1 }),
      row(1, area, "MAX", { registeredVoters: 1_000_000, latitude: 90, longitude: 180, streams: 100 }),
      row(2, area, "NONE"),
      row(3, area, "NULL", { registeredVoters: null }),
      row(4, area, "Z".repeat(60), { name: "N".repeat(120) }),
    ]));
    const found = Object.fromEntries((await allStations(crew.owner, tallyId)).map((station) => [station.code, station]));
    expect(found.MIN).toMatchObject({ registeredVoters: 0, latitude: -90, longitude: -180, streams: 1 });
    expect(found.MAX).toMatchObject({ registeredVoters: 1_000_000, latitude: 90, longitude: 180, streams: 100 });
    expect(found.NONE).toMatchObject({ registeredVoters: null, latitude: null, longitude: null, streams: 1 });
    expect(found.NULL).toMatchObject({ registeredVoters: null });
    expect(found["Z".repeat(60)]).toBeDefined();
  });

  it("builds the area tree, keeping areas of the same name under different parents apart", async () => {
    const tallyId = await emptyTally();
    expect(ok(await importStations(crew.owner, tallyId, sixStations()))).toEqual({ imported: 6, areas: 6, dryRun: false });
    const top = await areas(crew.checker, tallyId);
    expect(top).toEqual([
      { id: expect.any(Number), parentId: null, level: 0, name: "North", stationCount: 3 },
      { id: expect.any(Number), parentId: null, level: 0, name: "South", stationCount: 3 },
    ]);
    const south = await areas(crew.checker, tallyId, top[1].id);
    expect(south.map(({ name, level, parentId, stationCount }) => [name, level, parentId, stationCount])).toEqual([
      ["Alpha", 1, top[1].id, 1], ["Gamma", 1, top[1].id, 2],
    ]);
  });

  it("treats two spellings of the same Unicode text as one", async () => {
    const tallyId = await emptyTally();
    const body = ok(await importStations(crew.owner, tallyId, [
      row(0, ["Que\u0301bec", "Alpha"], "A1"), row(1, [" Qu\u00e9bec ", "Alpha"], "A2"),
    ]));
    expect(body).toMatchObject({ imported: 2, areas: 2 });
    const [area] = await areas(crew.owner, tallyId);
    expect(area.name).toBe("Qu\u00e9bec");
    const clash = [row(0, ["N", "A"], "e\u0301"), row(1, ["N", "A"], "\u00e9")];
    expect(rejected(await importStations(crew.owner, await emptyTally(), clash), 1)[0]!.code).toBe("duplicate_code");
  });

  it("replaces the levels of the tally", async () => {
    const tallyId = await emptyTally();
    const levels = ["Region", "Station"];
    ok(await importStations(crew.owner, tallyId, [row(0, ["Coast"], "C1")], { levels }));
    expect(await tallyOf(tallyId)).toMatchObject({ levels, stationCount: 1 });
  });

  it("refuses a body that is not an import at all", async () => {
    const tallyId = await emptyTally();
    fails(await importStations(crew.owner, tallyId, []), 400, "invalid");
    fails(await importStations(crew.owner, tallyId, "N1"), 400, "invalid");
    fails(await importStations(crew.owner, tallyId, undefined), 400, "invalid");
    fails(await importStations(crew.owner, tallyId, sixStations(), { levels: ["Station"] }), 400, "invalid");
    fails(await importStations(crew.owner, tallyId, sixStations(), { levels: ["A", "a", "B"] }), 400, "invalid");
    fails(await crew.owner.request("POST", `/api/tallies/${tallyId}/stations/import`, { raw: "{" }), 400, "invalid");
    await expectEmpty(tallyId);
  });

  it("refuses 50,001 rows", async () => {
    const tallyId = await emptyTally();
    const stations = Array.from({ length: 50_001 }, (_, i) => ({ row: i + 2, areas: ["N", "A"], code: `C${i}`, name: "S" }));
    fails(await importStations(crew.owner, tallyId, stations), 400, "invalid");
    await expectEmpty(tallyId);
  }, 120_000);

  it("refuses a body over 30 MB", async () => {
    const tallyId = await emptyTally();
    const raw = JSON.stringify({ levels: LEVELS, stations: sixStations() }).padEnd(33_000_000, " ");
    fails(await crew.owner.request("POST", `/api/tallies/${tallyId}/stations/import`, { raw }), 413, "too_large");
    await expectEmpty(tallyId);
  }, 120_000);

  it("checks everything on a dry run and changes nothing", async () => {
    const tallyId = await emptyTally();
    const levels = ["State", "County", "Station"];
    const good = ok(await importStations(crew.owner, tallyId, sixStations(), { dryRun: true, levels }));
    expect(good).toEqual({ imported: 6, areas: 6, dryRun: true });
    const bad = [row(0, ["N", "A"], "X"), row(1, ["N", "A"], "x")];
    rejected(await importStations(crew.owner, tallyId, bad, { dryRun: true }), 1);
    await expectEmpty(tallyId);
    expect((await tallyOf(tallyId)).levels).toEqual(LEVELS);

    ok(await importStations(crew.owner, tallyId, sixStations()));
    const before = await allStations(crew.owner, tallyId);
    const other = [row(0, ["N", "A"], "NEW")];
    fails(await importStations(crew.owner, tallyId, other, { dryRun: true }), 409, "conflict");
    ok(await importStations(crew.owner, tallyId, other, { dryRun: true, replace: true }));
    expect(await allStations(crew.owner, tallyId)).toEqual(before);
  });

  it("does not overwrite stations unless told to", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    const before = await allStations(crew.owner, tallyId);
    const other = [row(0, ["New", "New"], "X1")];
    fails(await importStations(crew.owner, tallyId, other), 409, "conflict");
    fails(await importStations(crew.owner, tallyId, other, { replace: false }), 409, "conflict");
    expect(await allStations(crew.owner, tallyId)).toEqual(before);
  });

  it("replaces stations, assignments and contests tied to an area, in this tally only", async () => {
    const [tallyId, untouched] = [await tallyWithStations(crew.owner, teamId), await tallyWithStations(crew.owner, teamId)];
    for (const id of [tallyId, untouched]) {
      await assign(crew.owner, id, crew.collector.id, Object.values(await stationIds(crew.owner, id)));
      const north = await areaNamed(crew.owner, id, "North");
      const contest = (body: object) => crew.owner.post(`/api/tallies/${id}/contests`, { candidates: [{ name: "A" }], ...body });
      ok(await contest({ name: "President" }), 201);
      ok(await contest({ name: "Governor", areaId: north.id }), 201);
    }
    ok(await importStations(crew.owner, tallyId, [row(0, ["West", "Delta"], "W1"), row(1, ["West", "Delta"], "W2")], { replace: true }));
    expect(await codes(crew.owner, tallyId)).toEqual(["W1", "W2"]);
    expect((await areas(crew.owner, tallyId)).map((area) => area.name)).toEqual(["West"]);
    // Station IDs may be used again, so an assignment left behind would show the wrong station.
    expect(await codes(crew.collector, tallyId)).toEqual([]);
    const contests = async (id: string) =>
      ok(await crew.owner.get(`/api/tallies/${id}/contests`)).contests.map((contest: any) => contest.name);
    expect(await contests(tallyId)).toEqual(["President"]);
    expect(await codes(crew.collector, untouched)).toHaveLength(6);
    expect(await contests(untouched)).toEqual(["President", "Governor"]);
  });

  it("does not mix two imports made at the same moment", async () => {
    const tallyId = await emptyTally();
    const batch = (letter: string) => Array.from({ length: 500 }, (_, i) => row(i, [letter, letter], `${letter}${i}`));
    const results = await Promise.all([
      importStations(crew.owner, tallyId, batch("A")), importStations(crew.manager, tallyId, batch("B")),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    const winner = results[0]!.status === 200 ? "A" : "B";
    const found = await codes(crew.owner, tallyId);
    expect(found).toHaveLength(500);
    expect(found.every((code) => code.startsWith(winner))).toBe(true);
    expect((await areas(crew.owner, tallyId)).map((area) => area.name)).toEqual([winner]);
  });
});

describe("listing stations", () => {
  let tallyId: string;
  beforeAll(async () => {
    tallyId = await tallyWithStations(crew.owner, teamId, [
      ...sixStations(),
      row(6, ["West", "Delta"], "P%1", { name: "Half_way O'Brien Hall" }),
    ]);
  });
  const list = (query: string, by: Client = crew.checker) => by.get(`/api/tallies/${tallyId}/stations${query}`);

  it("pages through every station once, sorted by id", async () => {
    const seen: any[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: any = ok(await list(`?limit=3${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`));
      seen.push(...page.stations);
      cursor = page.nextCursor;
      pages++;
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(3);
    const ids = seen.map((station) => station.id);
    expect(new Set(ids).size).toBe(7);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  it("has no next page when the last page is exactly full", async () => {
    const page = ok(await list("?limit=7"));
    expect(page.stations).toHaveLength(7);
    expect(page.nextCursor).toBeNull();
  });

  it("checks the limit", async () => {
    expect(ok(await list("?limit=1")).stations).toHaveLength(1);
    ok(await list("?limit=200"));
    for (const limit of ["0", "201", "-1", "x"]) fails(await list(`?limit=${limit}`), 400, "invalid");
  });

  it("filters by area, including everything below it", async () => {
    const north = await areaNamed(crew.owner, tallyId, "North");
    const alpha = await areaNamed(crew.owner, tallyId, "South", "Alpha");
    expect(await codes(crew.checker, tallyId, { areaId: String(north.id) })).toEqual(["N1", "N2", "N3"]);
    expect(await codes(crew.checker, tallyId, { areaId: String(alpha.id) })).toEqual(["S3"]);
    expect(await codes(crew.checker, tallyId, { areaId: String(north.id), q: "s3" })).toEqual([]);
    const [station] = await allStations(crew.checker, tallyId, { areaId: String(alpha.id) });
    expect(station).toEqual({
      id: expect.any(Number), areaId: alpha.id, code: "S3", name: "School S3", registeredVoters: null,
      latitude: null, longitude: null, streams: 1, areaPath: ["South", "Alpha"],
    });
  });

  it.each([
    ["n1", ["N1"]], ["SCHOOL S", ["S1", "S2", "S3"]], ["%", ["P%1"]], ["_", ["P%1"]], ["o'brien", ["P%1"]], ["nowhere", []],
  ])("searches for %s as plain text", async (q, expected) => {
    expect(await codes(crew.checker, tallyId, { q })).toEqual(expected);
  });
});
