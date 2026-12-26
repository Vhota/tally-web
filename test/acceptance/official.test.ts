/** Official figures beside Vhota's own count: what a team can upload, what is compared, and who sees it. */
import { beforeAll, describe, expect, it } from "vitest";
import { areaNamed, Client, type Crew, fails, type Json, LEVELS, ok, pause, registerCrew, row, teamFor, type User } from "./helpers";
import { move, refused, report as absent, sent, stalled, utf8 } from "./collecting-helpers";
import { decided, entriesFrom, expectSoundLog, ISO } from "./checking-helpers";
import {
  asFigures, eventually, makeOperator, type OpenTally, openTally, outside, publicPath, publish, read, sendForm, suspend, verifiedForm, visibility,
} from "./public-helpers";
import {
  areaRow, comparison, figures, file, type Line, NOTHING, officialPath, officialTally, overview, placeName, publicComparison, send, show, smallTally, stationRow, states,
  summaryBecomes, uploaded,
} from "./official-helpers";

let crew: Crew;
let teamId: string;
let operator: User;
/** Nobody sends results here, so any test can upload to it. */
let empty: OpenTally;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  operator = await makeOperator("operator-one");
  empty = await officialTally(crew, teamId);
}, 60_000);

const SOME: Line = [10, 20, 30, 1, 31];
const one = (figures = SOME) => [stationRow(2, "N1", figures)];
const uploads = async (tally: OpenTally, contest = tally.president) => (await overview(crew.owner, tally, contest)).uploads;
const problemsOf = (official: Json) =>
  Object.fromEntries(official.problems.map(({ row, reason }: Json) => [row, reason]));

describe("who may do what", () => {
  it("owners and managers upload, checkers only look, and others get nothing", async () => {
    const { owner, manager, checker, collector, outsider } = crew;
    const tally = await smallTally(crew, teamId);
    const { president } = tally;
    const nobody = new Client();
    const reads = [officialPath(tally, president), officialPath(tally, president, "/comparison")];

    fails(await send(checker, tally, president, file(president, "station", one())), 403, "forbidden");
    fails(await send(collector, tally, president, file(president, "station", one())), 403, "forbidden");
    fails(await send(outsider, tally, president, file(president, "station", one())), 404, "not_found");
    fails(await send(nobody, tally, president, file(president, "station", one())), 401, "unauthenticated");
    fails(await send(checker, tally, president, file(president, "station", one(), { dryRun: true })), 403, "forbidden");
    for (const headers of [{ "X-Vhota": null }, { Origin: "https://news.example" }] as Record<string, string | null>[]) {
      fails(await owner.post(officialPath(tally, president), file(president, "station", one()), { headers }), 403, "csrf");
    }
    expect(await uploads(tally)).toEqual([]);

    await uploaded(owner, tally, president, "station", one());
    await uploaded(manager, tally, president, "station", one());
    for (const path of reads) {
      for (const user of [owner, manager, checker]) ok(await user.get(path));
      fails(await collector.get(path), 403, "forbidden");
      fails(await outsider.get(path), 404, "not_found");
      fails(await nobody.get(path), 401, "unauthenticated");
    }

    for (const user of [manager, checker, collector]) fails(await show(user, tally, president, true), 403, "forbidden");
    fails(await show(outsider, tally, president, true), 404, "not_found");
    fails(await show(nobody, tally, president, true), 401, "unauthenticated");
    expect(ok(await show(owner, tally, president, true))).toEqual({ public: true });
  });

  it("only an owner or manager sees who uploaded", async () => {
    const { owner, manager, checker } = crew;
    const tally = await smallTally(crew, teamId);
    const first = await uploaded(owner, tally, tally.president, "station", one());
    const second = await uploaded(manager, tally, tally.president, "station", one());
    expect(first.uploadedBy).toEqual({ id: owner.id, displayName: owner.displayName });
    expect(second.uploadedBy).toEqual({ id: manager.id, displayName: manager.displayName });
    for (const user of [owner, manager]) expect((await overview(user, tally, tally.president)).uploads).toEqual([second, first]);
    const seen = await checker.get(officialPath(tally, tally.president));
    expect(ok(seen).uploads).toEqual([second, first].map((entry) => ({ ...entry, uploadedBy: null })));
    for (const user of [owner, manager]) expect(seen.text).not.toContain(user.id);
  });

  it("a contest must exist in this tally", async () => {
    const { owner } = crew;
    const other = await smallTally(crew, teamId);
    ok(await owner.get(officialPath(empty, empty.president)));
    for (const contest of [{ id: "nothing" }, other.president]) {
      fails(await send(owner, empty, contest, file(empty.president, "station", one())), 404, "not_found");
      fails(await owner.get(officialPath(empty, contest)), 404, "not_found");
      fails(await owner.get(officialPath(empty, contest, "/comparison")), 404, "not_found");
      fails(await show(owner, empty, contest, true), 404, "not_found");
    }
    fails(await send(owner, { id: "nothing" }, empty.president, file(empty.president, "station", one())), 404, "not_found");
  });

  it("the tally must be open or closed", async () => {
    const { owner } = crew;
    const tally = await openTally(crew, teamId, LEVELS, [row(0, ["North", "Alpha"], "N1")], [{ name: "President" }], "practice");
    const refusedNow = async () => {
      fails(await send(owner, tally, tally.president, file(tally.president, "station", one())), 409, "conflict");
      fails(await show(owner, tally, tally.president, true), 409, "conflict");
    };
    await refusedNow();
    ok(await move(owner, tally.id, "practice", "setup"));
    await refusedNow();
    ok(await move(owner, tally.id, "setup", "open"));
    expect(await overview(owner, tally, tally.president)).toEqual({ uploads: [], public: false, summary: null, revision: expect.any(Number) });
    await uploaded(owner, tally, tally.president, "station", one());
    ok(await move(owner, tally.id, "open", "closed"));
    await uploaded(owner, tally, tally.president, "station", one());
    expect(await uploads(tally)).toHaveLength(2);
  });

  it("a team goes on while its tally is suspended", async () => {
    const { owner, checker, outsider } = crew;
    const tally = await smallTally(crew, teamId);
    ok(await suspend(operator, tally.id, true, "This page copies an official one"));
    await uploaded(owner, tally, tally.president, "station", one());
    expect(await comparison(checker, tally, tally.president)).toHaveLength(1);
    for (const user of [outsider, operator]) fails(await user.get(officialPath(tally, tally.president)), 404, "not_found");
  });

  it("losing the role or the round while a file arrives stops it", async () => {
    const { owner, manager } = crew;
    const team = await teamFor(crew);
    const tally = await smallTally(crew, team);
    const body = () => utf8(JSON.stringify(file(tally.president, "station", one())));
    const path = officialPath(tally, tally.president);
    fails(await stalled(manager, "POST", path, body(), async () =>
      ok(await owner.patch(`/api/teams/${team}/members/${manager.id}`, { role: "checker" }))), 403, "forbidden");
    fails(await stalled(owner, "POST", path, body(), async () => ok(await move(owner, tally.id, "open", "setup"))), 409, "conflict");
    ok(await move(owner, tally.id, "setup", "open"));
    expect(await uploads(tally)).toEqual([]);
  });
});

describe("a file is refused", () => {
  const refuse = async (change: object, field?: string, level: unknown = "station", rows: unknown = one()) => {
    const body = file(empty.president, level, rows, change);
    const res = await send(crew.owner, empty, empty.president, body);
    expect(res.status, JSON.stringify([level, change, rows]).slice(0, 300)).toBe(400);
    const error = fails(res, 400, "invalid");
    if (field) expect(error.field, JSON.stringify([level, change, rows]).slice(0, 300)).toBe(field);
  };
  const accept = async (change: object, rows: Json[] = one(), level: unknown = "station") =>
    ok(await send(crew.owner, empty, empty.president, file(empty.president, level, rows, { dryRun: true, ...change }))).official;

  it("without a good source, address or date", async () => {
    for (const source of [undefined, null, "", "   ", 5, "x".repeat(201)]) await refuse({ source });
    expect((await accept({ source: "x".repeat(200) })).source).toBe("x".repeat(200));
    expect((await accept({ source: "  The \n commission " })).source).toBe("The commission");
    for (const url of ["", "nothing", "commission.example", "ftp://commission.example", "javascript:alert(1)", "data:text/html,x", 5, `https://commission.example/${"x".repeat(474)}`]) {
      await refuse({ url });
    }
    for (const url of [null, "http://commission.example/a", `https://commission.example/${"x".repeat(473)}`]) expect((await accept({ url })).url).toBe(url);
    for (const publishedOn of [undefined, null, "", "14/05/2027", "2027-02-30", "2027-5-14", "2027-05-14T10:00:00Z", 20270514]) await refuse({ publishedOn });
  });

  it("with a level that is not there", async () => {
    for (const level of [undefined, null, "", "Station", "Province", "1", -1, 1.5, 3, [1]]) await refuse({}, undefined, level, [areaRow(2, ["North"], SOME)]);
    expect((await accept({}, [areaRow(2, ["North", "Alpha"], SOME)], 2)).level).toBe(2);
    expect((await accept({}, [areaRow(2, [], SOME)], 0)).level).toBe(0);
  });

  it("unless it has every candidate once", async () => {
    const [a, b] = empty.president.candidates.map((c: Json) => c.id);
    for (const candidates of [undefined, null, "", [], [a], [a, a], [a, b, b], [a, b, "nothing"], [a, "nothing"], [a, null], [a, empty.mayor.candidates[1].id]]) {
      await refuse({ candidates }, "candidates", "station", [{ ...one()[0], votes: Array.isArray(candidates) ? candidates.map(() => 1) : [1, 1] }]);
    }
  });

  it("with rows that are not a list of 1 to 100,000", async () => {
    for (const rows of [null, {}, "rows", [], [null], ["N1"], [[]]]) await refuse({}, "rows", "station", rows);
    const many = (count: number) => Array.from({ length: count }, (_, i) => stationRow(i + 2, i === 0 ? "N1" : `X${i}`, SOME));
    await refuse({}, "rows", "station", many(100_001));
    const official = await accept({}, many(100_000));
    expect(official).toMatchObject({ places: 1, problemCount: 99_999 });
    expect(official.problems).toHaveLength(100);
  }, 60_000);

  it("with a row number or a figure that is not a whole number in range", async () => {
    for (const number of [undefined, null, 0, -1, 1.5, "2"]) await refuse({}, "rows", "station", [{ ...one()[0], row: number }]);
    for (const wrong of [-1, 1.5, "5", true, 1_000_000_001]) {
      for (const field of ["valid", "rejected", "cast"]) await refuse({}, "rows", "station", [{ ...one()[0], [field]: wrong }]);
      await refuse({}, "rows", "station", [{ ...one()[0], votes: [1, wrong] }]);
    }
    for (const votes of [undefined, null, 5, {}, [], [1], [1, 2, 3]]) await refuse({}, "rows", "station", [{ ...one()[0], votes }]);
    // One bad row spoils the file, also when that row would not have been used.
    await refuse({}, "rows", "station", [...one(), { ...stationRow(3, "nowhere", SOME), cast: -1 }]);
    await accept({}, one([0, 1_000_000_000, null, null, 1_000_000_000]));
  });

  it("with places that do not suit the level", async () => {
    for (const code of [undefined, null, 5, ["N1"]]) await refuse({}, "rows", "station", [{ ...one()[0], code }]);
    for (const stream of ["1", 1.5, true]) await refuse({}, "rows", "station", [{ ...one()[0], stream }]);
    await refuse({}, "rows", "station", [stationRow(2, "N1", SOME), stationRow(3, "N2", SOME, 1)]);
    for (const areas of [undefined, null, "North", [], ["North", "Alpha"], [5], [null]]) await refuse({}, "rows", 1, [{ ...areaRow(2, [], SOME), areas }]);
    await refuse({}, "rows", 2, [areaRow(2, ["North"], SOME)]);
    await refuse({}, "rows", 0, [areaRow(2, ["North"], SOME)]);
  });

  it("when no row can be used", async () => {
    const useless = [stationRow(2, "nowhere", SOME), stationRow(3, "N1", NOTHING), stationRow(4, "N2", SOME), stationRow(5, "N2", SOME)];
    await refuse({}, "rows", "station", useless);
    await refuse({}, "rows", 1, [areaRow(2, ["West"], SOME)]);
    await refuse({}, "rows", 0, [areaRow(2, [], NOTHING)]);

    // A dry run says what is wrong with them.
    const { official } = ok(await crew.owner.post(officialPath(empty, empty.president), file(empty.president, "station", useless, { dryRun: true })));
    expect(official).toMatchObject({ id: null, places: 0, problemCount: 4 });
    expect(official.problems.map((problem: Json) => problem.reason)).toEqual(["unknown_place", "no_figures", "repeated", "repeated"]);
  });

  it("when it is more than 30 MB", async () => {
    const raw = JSON.stringify(file(empty.president, "station", one(), { source: "x".repeat(31 * 1024 * 1024) }));
    fails(await crew.owner.post(officialPath(empty, empty.president), undefined, { raw }), 413, "too_large");
  });

  it("and nothing of all this was saved", async () => {
    const tally = await smallTally(crew, teamId);
    const { president } = tally;
    const entries = await entriesFrom(crew.owner, teamId, async () => {
      fails(await send(crew.owner, tally, president, file(president, "station", [stationRow(2, "nowhere", SOME)])), 400, "invalid");
      fails(await send(crew.owner, tally, president, file(president, "station", one(), { source: "" })), 400, "invalid");
      fails(await send(crew.checker, tally, president, file(president, "station", one())), 403, "forbidden");
    });
    expect(entries).toEqual([]);
    expect(await overview(crew.owner, tally, president)).toEqual({ uploads: [], public: false, summary: null, revision: expect.any(Number) });
  });
});

describe("finding the places", () => {
  it("by code, ignoring case", async () => {
    await uploaded(crew.owner, empty, empty.president, "station", [stationRow(2, "s2", SOME), stationRow(3, "N1", SOME)]);
    const entries = await comparison(crew.owner, empty, empty.president);
    expect(entries.map((entry) => entry.place)).toEqual([
      { station: { id: empty.station.N1, code: "N1", name: "School N1" }, stream: null, area: null, path: ["North", "Alpha"] },
      { station: { id: empty.station.S2, code: "S2", name: "School S2" }, stream: null, area: null, path: ["South", "Gamma"] },
    ]);
  });

  it("by stream", async () => {
    await uploaded(crew.owner, empty, empty.president, "station", [stationRow(2, "n2", SOME, 2), stationRow(3, "N1", SOME, 1), stationRow(4, "N2", SOME, 1)]);
    const entries = await comparison(crew.owner, empty, empty.president);
    expect(entries.map(placeName)).toEqual(["N1/1", "N2/1", "N2/2"]);
    expect(entries[2].place).toEqual({ station: { id: empty.station.N2, code: "N2", name: "School N2" }, stream: 2, area: null, path: ["North", "Alpha"] });
  });

  it("by the names of the areas at each level", async () => {
    const north = await areaNamed(crew.owner, empty.id, "North");
    const alpha = await areaNamed(crew.owner, empty.id, "North", "Alpha");
    const place = (area: Json, path: string[]) => ({ station: null, stream: null, area: area && { id: area.id, name: area.name }, path });

    await uploaded(crew.owner, empty, empty.president, 1, [areaRow(2, ["SOUTH"], SOME), areaRow(3, ["north"], SOME)]);
    let entries = await comparison(crew.owner, empty, empty.president);
    expect(entries.map(placeName)).toEqual(["North", "South"]);
    expect(entries[0].place).toEqual(place(north, []));

    await uploaded(crew.owner, empty, empty.president, 2, [areaRow(2, ["south", "GAMMA"], SOME), areaRow(3, ["North", "Beta"], SOME), areaRow(4, ["north", "alpha"], SOME)]);
    entries = await comparison(crew.owner, empty, empty.president);
    expect(entries.map(placeName)).toEqual(["North/Alpha", "North/Beta", "South/Gamma"]);
    expect(entries[0].place).toEqual(place(alpha, ["North"]));

    await uploaded(crew.owner, empty, empty.president, 0, [areaRow(2, [], SOME)]);
    entries = await comparison(crew.owner, empty, empty.president);
    expect(entries.map((entry) => entry.place)).toEqual([place(null, [])]);
  });

  it("leaves out what is outside a contest that is held in one area", async () => {
    const { mayor, ward } = empty;
    let official = await uploaded(crew.owner, empty, mayor, "station", [stationRow(2, "S1", SOME), stationRow(3, "N3", SOME)]);
    expect(problemsOf(official)).toEqual({ 2: "outside_contest" });
    official = await uploaded(crew.owner, empty, mayor, 2, [areaRow(2, ["South", "Gamma"], SOME), areaRow(3, ["North", "Beta"], SOME)]);
    expect(problemsOf(official)).toEqual({ 2: "outside_contest" });
    // South holds the whole ward and more, and counts for the part they share.
    official = await uploaded(crew.owner, empty, ward, 1, [areaRow(2, ["North"], SOME), areaRow(3, ["South"], SOME)]);
    expect(problemsOf(official)).toEqual({ 2: "outside_contest" });
    expect((await comparison(crew.owner, empty, ward)).map(placeName)).toEqual(["South"]);
    // Alpha holds a part of the mayor's contest.
    official = await uploaded(crew.owner, empty, mayor, 2, [areaRow(2, ["North", "Alpha"], SOME)]);
    expect(official).toMatchObject({ places: 1, problemCount: 0 });
  });

  it("lists every row that cannot be used, and says why", async () => {
    const { mayor } = empty;
    const body = file(mayor, "station", [
      stationRow(2, "Nowhere", SOME, 1),
      stationRow(3, "S1", SOME, 1),
      stationRow(4, "N1", SOME, 2),
      stationRow(5, "N2", SOME, 1),
      stationRow(6, "n2", [1, 2, 3, 4, 5], 1),
      stationRow(7, "N3", NOTHING, 1),
      stationRow(8, "N2", [null, null, null, null, 0], 2),
    ]);
    const { official } = ok(await send(crew.owner, empty, mayor, body), 201);
    expect(official).toEqual({
      id: expect.any(String), source: body.source, url: body.url, publishedOn: body.publishedOn, level: "station", places: 1,
      problems: expect.any(Array), problemCount: 6, uploadedAt: expect.stringMatching(ISO), uploadedBy: { id: crew.owner.id, displayName: crew.owner.displayName },
    });
    expect(problemsOf(official)).toEqual({ 2: "unknown_place", 3: "outside_contest", 4: "unknown_stream", 5: "repeated", 6: "repeated", 7: "no_figures" });
    const codes: Record<number, string> = { 2: "nowhere", 3: "s1", 4: "n1", 5: "n2", 6: "n2", 7: "n3" };
    for (const problem of official.problems) {
      expect(Object.keys(problem).sort()).toEqual(["reason", "row", "text"]);
      expect(problem.text.toLowerCase()).toContain(codes[problem.row]);
    }
    expect((await comparison(crew.owner, empty, mayor)).map(placeName)).toEqual(["N2/2"]);
  });

  it("does the same with areas", async () => {
    const official = await uploaded(crew.owner, empty, empty.president, 2, [
      areaRow(2, ["North", "Gamma"], SOME),
      areaRow(3, ["South", "Delta"], SOME),
      areaRow(4, ["south", "delta"], SOME),
      areaRow(5, ["North", "Beta"], NOTHING),
      areaRow(6, ["North", "Alpha"], SOME),
    ]);
    expect(official).toMatchObject({ places: 1, problemCount: 4 });
    expect(problemsOf(official)).toEqual({ 2: "unknown_place", 3: "repeated", 4: "repeated", 5: "no_figures" });
    const { text } = official.problems.find((problem: Json) => problem.row === 2);
    for (const name of ["North", "Gamma"]) expect(text).toContain(name);
  });

  it("a second row about the whole contest is repeated", async () => {
    const res = await send(crew.owner, empty, empty.president, file(empty.president, 0, [areaRow(2, [], SOME), areaRow(3, [], SOME)]));
    expect(fails(res, 400, "invalid").field).toBe("rows");
  });

  it("lists the first 100 problems and counts them all", async () => {
    const rows = [...Array.from({ length: 130 }, (_, i) => stationRow(i + 2, `X${i}`, SOME)), stationRow(132, "N1", SOME)];
    const official = await uploaded(crew.owner, empty, empty.president, "station", rows);
    expect(official).toMatchObject({ places: 1, problemCount: 130 });
    expect(official.problems.map((problem: Json) => problem.row)).toEqual(Array.from({ length: 100 }, (_, i) => i + 2));
    expect((await uploads(empty))[0]).toEqual(official);
  });
});

describe("uploading again", () => {
  const rows = (): Json[] => [stationRow(2, "N1", SOME), stationRow(3, "N2", [1, 2, 3, null, null]), stationRow(4, "nowhere", SOME)];

  it("a dry run saves nothing", async () => {
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    const body = file(president, "station", rows());
    const entries = await entriesFrom(crew.owner, teamId, async () => {
      expect(ok(await send(crew.manager, tally, president, { ...body, dryRun: true })).official).toEqual({
        id: null, source: body.source, url: body.url, publishedOn: body.publishedOn, level: "station", places: 2,
        problems: [{ row: 4, reason: "unknown_place", text: expect.stringContaining("nowhere") }], problemCount: 1, uploadedAt: null, uploadedBy: null,
      });
    });
    expect(entries).toEqual([]);
    expect(await overview(crew.owner, tally, president)).toEqual({ uploads: [], public: false, summary: null, revision: expect.any(Number) });

    const saved = ok(await send(crew.owner, tally, president, body), 201).official;
    ok(await send(crew.owner, tally, president, file(president, 0, [areaRow(2, [], SOME)], { dryRun: true })));
    expect(await uploads(tally)).toEqual([saved]);
    expect((await comparison(crew.owner, tally, president)).map(placeName)).toEqual(["N1", "N2"]);
  });

  it("the same file changes nothing, whatever the order and the numbers of its rows", async () => {
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    const body = file(president, "station", rows());
    const first = ok(await send(crew.owner, tally, president, body), 201).official;
    const entries = await entriesFrom(crew.owner, teamId, async () => {
      expect(ok(await send(crew.owner, tally, president, body)).official).toEqual(first);
      const moved = { ...body, rows: rows().reverse().map((entry, i) => ({ ...entry, row: i + 50 })) };
      expect(ok(await send(crew.manager, tally, president, moved)).official).toEqual(first);
    });
    expect(entries).toEqual([]);
    expect(await uploads(tally)).toEqual([first]);
  });

  it("any other change makes a new upload", async () => {
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    const body = file(president, "station", rows());
    const changed = (index: number, change: object) => rows().map((entry, i) => (i === index ? { ...entry, ...change } : entry));
    const bodies = [
      body,
      { ...body, source: "Another source" },
      { ...body, url: null },
      { ...body, publishedOn: "2027-05-15" },
      { ...body, rows: changed(0, { cast: 32 }) },
      { ...body, rows: changed(0, { votes: [20, 10] }) },
      { ...body, rows: changed(1, { rejected: 0 }) },
      { ...body, rows: changed(2, { code: "elsewhere" }) },
      { ...body, rows: rows().slice(0, 2) },
    ];
    const ids: string[] = [];
    for (const next of bodies) ids.unshift(ok(await send(crew.owner, tally, president, next), 201).official.id);
    expect(new Set(ids).size).toBe(bodies.length);
    expect((await uploads(tally)).map((entry: Json) => entry.id)).toEqual(ids);
  });

  it("an older version becomes the latest", async () => {
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    const older = file(president, "station", one([1, 2, 3, 0, 3]));
    const first = ok(await send(crew.owner, tally, president, older), 201).official;
    await pause(3);
    const second = await uploaded(crew.owner, tally, president, "station", [stationRow(2, "S1", SOME)]);
    await pause(3);
    const third = ok(await send(crew.owner, tally, president, older), 201).official;
    expect(third.id).not.toBe(first.id);
    expect(await uploads(tally)).toEqual([third, second, first]);
    const entries = await comparison(crew.owner, tally, president);
    expect(entries.map(placeName)).toEqual(["N1"]);
    expect(entries[0].figures).toEqual(figures(president, NOTHING, [1, 2, 3, 0, 3]));
  });

  it("the same file sent several times at once is saved once", async () => {
    const team = await teamFor(crew);
    const tally = await officialTally(crew, team);
    const { president } = tally;
    const body = file(president, "station", rows());
    const entries = await entriesFrom(crew.owner, team, async () => {
      const answers = await Promise.all([crew.owner, crew.manager, crew.owner, crew.manager, crew.owner].map((user) => send(user, tally, president, body)));
      expect(answers.map((res) => res.status).sort()).toEqual([200, 200, 200, 200, 201]);
      const [saved] = await uploads(tally);
      for (const res of answers) expect(res.body.official).toEqual(saved);
    });
    expect(entries.map((entry) => entry.action)).toEqual(["official.upload"]);
    expect(await uploads(tally)).toHaveLength(1);
    await expectSoundLog(crew.owner, team);
  });

  it("contests are apart, and each can have 50", async () => {
    const tally = await officialTally(crew, teamId);
    const { president, mayor } = tally;
    let last: Json;
    for (let i = 0; i < 50; i++) ok(await send(crew.owner, tally, president, (last = file(president, "station", one([i, 0, i, 0, i])))), 201);
    fails(await send(crew.owner, tally, president, file(president, "station", one())), 409, "conflict");
    ok(await send(crew.owner, tally, president, last));
    expect(await uploads(tally)).toHaveLength(50);
    expect(await uploads(tally, mayor)).toEqual([]);
    await uploaded(crew.owner, tally, mayor, "station", one());
    expect(await uploads(tally, mayor)).toHaveLength(1);
  }, 60_000);
});

describe("comparing", () => {
  let tally: OpenTally;
  const N1: Line = [100, 50, 150, 5, 155];
  const S2: Line = [40, 30, 70, 2, 72];
  const S3: Line = [9, 8, 17, 1, 18];
  /** The sum of N2, whose second form shows neither rejected nor cast. */
  const N2: Line = [11, 22, 33, null, null];
  beforeAll(async () => {
    tally = await officialTally(crew, teamId);
    const { collector, manager, checker } = crew;
    const { president, mayor, ward } = tally;
    await verifiedForm(tally, collector, "N1", 1, [100, 50, 150, 5, 155]);
    await verifiedForm(tally, collector, "N2", 1, [10, 20, 30, 1, 31]);
    await verifiedForm(tally, collector, "N2", 2, [1, 2, 3, null, null]);
    await sendForm(tally, collector, "N3", 1, [5, 5, 10, 0, 10]);
    await verifiedForm(tally, collector, "S1", 1, [7, 8, 15, 0, 15]);
    await verifiedForm(tally, collector, "S1", 2, [3, 4, 7, 0, 7]);
    await decided(checker, tally, (await sendForm(tally, collector, "S1", 2, [3, 5, 8, 0, 8])).id, "dispute");
    await verifiedForm(tally, collector, "S2", 1, [40, 30, 70, 2, 72]);
    const fixed = await verifiedForm(tally, collector, "S3", 1, [9, 9, 18, 1, 19]);
    await decided(manager, tally, fixed.id, "correct", asFigures(president, [9, 8, 17, 1, 18]));
    await decided(checker, tally, fixed.id, "confirm");
    await verifiedForm(tally, collector, "N1", 1, [1, 2, 3, 0, 3], mayor);
    await verifiedForm(tally, collector, "N2", 1, [10, 0, 10, 0, 10], mayor);
    await verifiedForm(tally, collector, "N2", 2, [0, 10, 10, 1, 11], mayor);
    await verifiedForm(tally, collector, "N3", 1, [4, 4, 8, null, 8], mayor);
    await verifiedForm(tally, collector, "S2", 1, [6, 7, 13, 1, 14], ward);
    await verifiedForm(tally, collector, "S3", 1, [1, 1, 2, 0, 2], ward);
  }, 60_000);

  it("whole stations", async () => {
    const { president } = tally;
    await uploaded(crew.owner, tally, president, "station", [
      stationRow(2, "S3", S3),
      stationRow(3, "S2", [41, 30, 71, 2, 73]),
      stationRow(4, "S1", SOME),
      stationRow(5, "N3", [5, 5, 10, 0, 10]),
      stationRow(6, "N2", [11, 22, 33, 1, 34]),
      stationRow(7, "N1", N1),
    ]);
    const entries = await comparison(crew.owner, tally, president);
    expect(entries.map((entry) => [placeName(entry), entry.state])).toEqual([
      ["N1", "same"], ["N2", "same"], ["N3", "not_comparable"], ["S1", "not_comparable"], ["S2", "different"], ["S3", "same"],
    ]);
    expect(entries.map((entry) => entry.figures)).toEqual([
      figures(president, N1, N1),
      figures(president, N2, [11, 22, 33, 1, 34]),
      figures(president, NOTHING, [5, 5, 10, 0, 10]),
      figures(president, NOTHING, SOME),
      figures(president, S2, [41, 30, 71, 2, 73]),
      figures(president, S3, S3),
    ]);
    expect(entries[4].figures[0]).toEqual({ field: president.candidates[0].id, ours: 40, official: 41, difference: -1 });
    for (const entry of entries) expect(Object.keys(entry).sort()).toEqual(["figures", "place", "state"]);
    await summaryBecomes(crew.owner, tally, president, { places: 6, same: 3, different: 1, notComparable: 2, missing: 0 });
    expect(await comparison(crew.checker, tally, president)).toEqual(entries);
  });

  it("single streams, also of a station that is not finished", async () => {
    const { president } = tally;
    await uploaded(crew.owner, tally, president, "station", [
      stationRow(2, "S1", [7, 8, 15, 0, 15], 1),
      stationRow(3, "S1", [3, 4, 7, 0, 7], 2),
      stationRow(4, "S1", SOME, 3),
      stationRow(5, "N2", [1, 3, 4, 0, 4], 2),
      stationRow(6, "N3", [5, 5, 10, 0, 10], 1),
    ]);
    const entries = await comparison(crew.owner, tally, president);
    expect(states(entries)).toEqual({ "N2/2": "different", "N3/1": "not_comparable", "S1/1": "same", "S1/2": "not_comparable", "S1/3": "not_comparable" });
    expect(entries[0].figures).toEqual(figures(president, [1, 2, 3, null, null], [1, 3, 4, 0, 4]));
    // N1, S2 and S3 have no row.
    await summaryBecomes(crew.owner, tally, president, { places: 5, same: 1, different: 1, notComparable: 3, missing: 3 });
  });

  it("only the figures that both sides have", async () => {
    const { president } = tally;
    await uploaded(crew.owner, tally, president, "station", [
      stationRow(2, "N1", [100, null, null, null, null]),
      stationRow(3, "N2", [null, null, null, 9, 99]),
      stationRow(4, "S2", [null, null, null, null, 0]),
    ]);
    const entries = await comparison(crew.owner, tally, president);
    // N2 is verified, but its forms do not show the only two figures that the source gives.
    expect(states(entries)).toEqual({ N1: "same", N2: "not_comparable", S2: "different" });
    expect(entries.map((entry) => entry.figures)).toEqual([
      figures(president, N1, [100, null, null, null, null]),
      figures(president, NOTHING, [null, null, null, 9, 99]),
      figures(president, S2, [null, null, null, null, 0]),
    ]);
  });

  it("the candidates in ballot order, whatever the order of the file", async () => {
    const { president } = tally;
    const candidates = president.candidates.map((candidate: Json) => candidate.id).reverse();
    await uploaded(crew.owner, tally, president, "station", [stationRow(2, "N1", [50, 100, 150, 5, 155])], { candidates });
    const [entry] = await comparison(crew.owner, tally, president);
    expect(entry).toMatchObject({ state: "same", figures: figures(president, N1, N1) });
  });

  it("areas, when every station of the contest in them is verified", async () => {
    const { president, mayor, ward } = tally;
    await uploaded(crew.owner, tally, president, 2, [
      areaRow(2, ["North", "Alpha"], [111, 72, 183, 6, 189]),
      areaRow(3, ["North", "Beta"], SOME),
      areaRow(4, ["South", "Delta"], SOME),
      areaRow(5, ["South", "Gamma"], [49, 38, 87, 3, 91]),
    ]);
    let entries = await comparison(crew.owner, tally, president);
    expect(states(entries)).toEqual({ "North/Alpha": "same", "North/Beta": "not_comparable", "South/Delta": "not_comparable", "South/Gamma": "different" });
    expect(entries[0].figures).toEqual(figures(president, [111, 72, 183, null, null], [111, 72, 183, 6, 189]));
    expect(entries[1].figures).toEqual(figures(president, NOTHING, SOME));
    expect(entries[3].figures).toEqual(figures(president, [49, 38, 87, 3, 90], [49, 38, 87, 3, 91]));
    await summaryBecomes(crew.owner, tally, president, { places: 4, same: 1, different: 1, notComparable: 2, missing: null });

    await uploaded(crew.owner, tally, president, 1, [areaRow(2, ["North"], SOME), areaRow(3, ["South"], SOME)]);
    expect(states(await comparison(crew.owner, tally, president))).toEqual({ North: "not_comparable", South: "not_comparable" });

    await uploaded(crew.owner, tally, mayor, 1, [areaRow(2, ["North"], [15, 16, 31, 2, 32])]);
    entries = await comparison(crew.owner, tally, mayor);
    expect(entries).toMatchObject([{ state: "same", figures: figures(mayor, [15, 16, 31, null, 32], [15, 16, 31, 2, 32]) }]);

    // Only the stations of the ward count, although Delta in South is not finished for the president.
    await uploaded(crew.owner, tally, ward, 1, [areaRow(2, ["South"], [7, 8, 15, 1, 16])]);
    entries = await comparison(crew.owner, tally, ward);
    expect(entries).toMatchObject([{ state: "same", figures: figures(ward, [7, 8, 15, 1, 16], [7, 8, 15, 1, 16]) }]);
  });

  it("the whole contest", async () => {
    const { president, mayor } = tally;
    await uploaded(crew.owner, tally, president, 0, [areaRow(2, [], SOME)]);
    expect((await comparison(crew.owner, tally, president)).map((entry) => [entry.state, entry.figures])).toEqual([["not_comparable", figures(president, NOTHING, SOME)]]);
    await summaryBecomes(crew.owner, tally, president, { places: 1, same: 0, different: 0, notComparable: 1, missing: null });

    await uploaded(crew.owner, tally, mayor, 0, [areaRow(2, [], [15, 14, 31, null, 32])]);
    expect(await comparison(crew.owner, tally, mayor)).toEqual([{
      place: { station: null, stream: null, area: null, path: [] }, state: "different", figures: figures(mayor, [15, 16, 31, null, 32], [15, 14, 31, null, 32]),
    }]);
    await summaryBecomes(crew.owner, tally, mayor, { places: 1, same: 0, different: 1, notComparable: 0, missing: null });
  });

  it("filtered by state", async () => {
    const { president } = tally;
    await uploaded(crew.owner, tally, president, "station", [
      stationRow(2, "N1", N1), stationRow(3, "N3", SOME), stationRow(4, "S2", SOME), stationRow(5, "S3", S3), stationRow(6, "S1", SOME),
    ]);
    const all = await comparison(crew.owner, tally, president);
    for (const [state, places] of [["same", ["N1", "S3"]], ["different", ["S2"]], ["not_comparable", ["N3", "S1"]]] as const) {
      for (const limit of ["1", "100"]) {
        const entries = await comparison(crew.owner, tally, president, { state, limit });
        expect(entries.map(placeName), `${state} by ${limit}`).toEqual(places);
        expect(entries).toEqual(all.filter((entry) => entry.state === state));
      }
    }
    for (const query of ["state=verified", "state=notComparable", "state=Same", "limit=0", "limit=101", "limit=x", "cursor=nonsense"]) {
      const res = await crew.owner.get(officialPath(tally, president, `/comparison?${query}`));
      expect(res.status, query).toBe(400);
    }
  });
});

it("a long list comes in pages, in the order of the station list", async () => {
  const codes = Array.from({ length: 120 }, (_, i) => `P${(i * 7) % 120}`);
  const tally = await openTally(crew, teamId, LEVELS, codes.map((code, i) => row(i, ["North", "Alpha"], code)), [{ name: "President" }]);
  const { president } = tally;
  for (const code of [codes[3]!, codes[118]!]) await verifiedForm(tally, crew.collector, code, 1, [1, 2, 3, 0, 3]);
  await uploaded(crew.owner, tally, president, "station", [...codes].sort().map((code, i) => stationRow(i + 2, code, [1, 2, 3, 0, 3])));

  const all = await comparison(crew.owner, tally, president);
  expect(all.map(placeName)).toEqual(codes);
  for (const limit of ["7", "100"]) expect(await comparison(crew.owner, tally, president, { limit })).toEqual(all);
  for (const limit of ["1", "50", "100"]) {
    expect((await comparison(crew.owner, tally, president, { state: "same", limit })).map(placeName), limit).toEqual([codes[3], codes[118]]);
  }
  expect(await comparison(crew.owner, tally, president, { state: "different" })).toEqual([]);
  await summaryBecomes(crew.owner, tally, president, { places: 120, same: 2, different: 0, notComparable: 118, missing: 0 });
}, 60_000);

describe("when our own count changes", () => {
  const FORM = [10, 20, 30, 1, 31] as [number, number, number, number, number];
  const stateOf = async (tally: OpenTally) => (await comparison(crew.owner, tally, tally.president))[0].state;

  it("the comparison follows every decision", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await smallTally(crew, teamId);
    const { president } = tally;
    await uploaded(owner, tally, president, "station", one(FORM));
    expect(await stateOf(tally)).toBe("not_comparable");
    const first = await sendForm(tally, collector, "N1", 1, FORM);
    expect(await stateOf(tally)).toBe("not_comparable");
    await decided(checker, tally, first.id, "confirm");
    expect(await stateOf(tally)).toBe("same");
    // One that waits does not matter, one that says the same is not counted twice.
    const again = await sendForm(tally, collector, "N1", 1, FORM);
    expect(await stateOf(tally)).toBe("same");
    await decided(checker, tally, again.id, "confirm", {}, "repeated");
    expect((await comparison(owner, tally, president))[0]).toMatchObject({ state: "same", figures: figures(president, FORM, FORM) });

    const other = await sendForm(tally, collector, "N1", 1, [11, 20, 31, 1, 32]);
    await decided(checker, tally, other.id, "dispute");
    const [disputed] = await comparison(owner, tally, president);
    expect(disputed).toMatchObject({ state: "not_comparable", figures: figures(president, NOTHING, FORM) });
    await decided(manager, tally, other.id, "reject");
    expect(await stateOf(tally)).toBe("same");

    await decided(manager, tally, first.id, "correct", asFigures(president, [12, 20, 32, 1, 33]));
    expect(await stateOf(tally)).toBe("not_comparable");
    await decided(checker, tally, first.id, "confirm");
    expect((await comparison(owner, tally, president))[0]).toMatchObject({ state: "different", figures: figures(president, [12, 20, 32, 1, 33], FORM) });
    await decided(manager, tally, first.id, "reject");
    expect(await stateOf(tally)).toBe("not_comparable");
  });

  it("a disputed report about the whole station holds back all its streams", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    await verifiedForm(tally, collector, "N2", 1, FORM);
    await verifiedForm(tally, collector, "N1", 1, FORM);
    await uploaded(owner, tally, president, "station", [stationRow(2, "N1", FORM, 1), stationRow(3, "N2", FORM, 1)]);
    const id = await sent(tally, collector, absent(tally, "N2", "access_refused"));
    await decided(checker, tally, id, "dispute");
    expect(states(await comparison(owner, tally, president))).toEqual({ "N1/1": "same", "N2/1": "not_comparable" });
    await decided(manager, tally, id, "reject");
    expect(states(await comparison(owner, tally, president))).toEqual({ "N1/1": "same", "N2/1": "same" });
  });

  it("a report without a form is nothing to compare", async () => {
    const tally = await smallTally(crew, teamId);
    await decided(crew.checker, tally, await sent(tally, crew.collector, absent(tally, "N1", "no_form")), "confirm");
    for (const stream of [null, 1]) {
      await uploaded(crew.owner, tally, tally.president, "station", [stationRow(2, "N1", [0, 0, 0, 0, 0], stream)]);
      expect(await stateOf(tally)).toBe("not_comparable");
    }
  });

  it("the summary follows within seconds, for the team and in public", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await smallTally(crew, teamId);
    const { president } = tally;
    await publish(tally);
    await uploaded(owner, tally, president, "station", one(FORM));
    ok(await show(owner, tally, president, true));
    const summary = (state: string) => ({ places: 1, same: 0, different: 0, notComparable: 0, missing: 0, [state]: 1 });
    const becomes = async (state: string) => {
      await summaryBecomes(owner, tally, president, summary(state));
      const res = await eventually(publicPath(tally.id, "/official"), ({ body }) => body?.summary?.[state] === 1);
      expect(res.body.summary).toEqual(summary(state));
    };
    await becomes("notComparable");
    const { id } = await verifiedForm(tally, collector, "N1", 1, FORM);
    await becomes("same");
    await decided(manager, tally, id, "correct", asFigures(president, [12, 20, 32, 1, 33]));
    await decided(checker, tally, id, "confirm");
    await becomes("different");
  }, 60_000);
});

it("official figures never change our own count, its states or its files", async () => {
  const { owner, collector } = crew;
  const tally = await officialTally(crew, teamId);
  const { president } = tally;
  await verifiedForm(tally, collector, "N1", 1, [100, 50, 150, 5, 155]);
  await sendForm(tally, collector, "N2", 1, [1, 2, 3, 0, 3]);
  await publish(tally);
  const paths = ["/results", "/stations", `/stations/${tally.station.N1}`, `/stations/${tally.station.N3}`, "/feed", "/download", "/download?format=json"]
    .map((rest) => publicPath(tally.id, rest));
  const all = async () => Promise.all(paths.map(async (path) => {
    const res = await read(path);
    ok(res);
    return res.text;
  }));
  const team = async () => ok(await owner.get(`/api/tallies/${tally.id}/submissions`));
  const before = [await all(), await team()];
  await uploaded(owner, tally, president, "station", [stationRow(2, "N1", [7777, 1, 7778, 0, 7778]), stationRow(3, "N3", SOME)]);
  ok(await show(owner, tally, president, true));
  expect(await comparison(owner, tally, president)).toHaveLength(2);
  // Long enough for every answer to be a new one.
  await pause(5_500);
  const [[results, ...rest], sent] = [await all(), await team()];
  // The results only say that there is a comparison now.
  expect(JSON.parse(results!).official).toBe(true);
  expect([[results!.replace(/"official":true}$/, '"official":false}'), ...rest], sent]).toEqual(before);
}, 30_000);

describe("in public", () => {
  const at = (tally: { id: string }, rest = "") => publicPath(tally.id, `/official${rest}`);
  const OFF = { official: null, summary: null, revision: expect.any(Number) };

  it("nothing is shown until the owner says so", async () => {
    const { owner } = crew;
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    await uploaded(owner, tally, president, "station", one());
    expect((await overview(owner, tally, president)).public).toBe(false);
    await publish(tally);
    expect(ok(await read(at(tally, `?contestId=${president.id}`)))).toEqual(OFF);
    fails(await read(at(tally, `/comparison?contestId=${president.id}`)), 404, "not_found");

    for (const value of [undefined, null, "true", 1, "public"]) fails(await show(owner, tally, president, value), 400, "invalid");
    expect((await overview(owner, tally, president)).public).toBe(false);
    expect(ok(await show(owner, tally, president, true))).toEqual({ public: true });
    expect((await overview(crew.checker, tally, president)).public).toBe(true);
    // Only for this contest.
    expect((await overview(owner, tally, tally.mayor)).public).toBe(false);
    await eventually(at(tally, `?contestId=${president.id}`), ({ body }) => body?.official?.places === 1);
    await eventually(at(tally, `/comparison?contestId=${president.id}`), ({ status }) => status === 200);

    expect(ok(await show(owner, tally, president, false))).toEqual({ public: false });
    const off = await eventually(at(tally, `?contestId=${president.id}`), ({ body }) => body?.official === null);
    expect(ok(off)).toEqual(OFF);
    fails(await eventually(at(tally, `/comparison?contestId=${president.id}`), ({ status }) => status !== 200), 404, "not_found");
  }, 40_000);

  it("shows the same comparison as the team sees, and never who uploaded it", async () => {
    const { owner, manager, collector } = crew;
    const tally = await officialTally(crew, teamId);
    const { president, mayor } = tally;
    await verifiedForm(tally, collector, "N1", 1, [100, 50, 150, 5, 155]);
    await verifiedForm(tally, collector, "S2", 1, [40, 30, 70, 2, 72]);
    await uploaded(owner, tally, president, "station", one());
    await pause(3);
    const latest = await uploaded(manager, tally, president, "station", [
      stationRow(2, "N1", [100, 50, 150, 5, 155]), stationRow(3, "S2", [40, 31, 71, 2, 73]), stationRow(4, "N3", SOME), stationRow(5, "nowhere", SOME),
    ]);
    ok(await show(owner, tally, president, true));
    await publish(tally);

    const res = await read(at(tally, `?contestId=${president.id}`));
    expect(ok(res)).toEqual({
      official: { source: latest.source, url: latest.url, publishedOn: latest.publishedOn, level: "station", places: 3, uploadedAt: latest.uploadedAt, uploads: 2 },
      summary: { places: 3, same: 1, different: 1, notComparable: 1, missing: 3 },
      revision: expect.any(Number),
    });
    // Without a contest the first one is meant.
    expect(ok(await read(at(tally)))).toEqual(res.body);
    const all = await comparison(owner, tally, president);
    expect(all).toHaveLength(3);
    expect(await publicComparison(tally, president)).toEqual(all);
    expect(await publicComparison(tally, president, { limit: "1" })).toEqual(all);
    expect((await publicComparison(tally, president, { state: "different" })).map(placeName)).toEqual(["S2"]);
    const list = await read(at(tally, "/comparison"));
    expect(ok(list).entries).toEqual(all);
    for (const { text } of [res, list]) {
      for (const user of [owner, manager]) for (const secret of [user.id, user.username, user.displayName]) expect(text).not.toContain(secret);
    }

    for (const query of ["state=verified", "limit=0", "limit=101", "cursor=nonsense"]) {
      fails(await read(at(tally, `/comparison?contestId=${president.id}&${query}`)), 400, "invalid");
    }
    for (const rest of ["?contestId=nothing", "/comparison?contestId=nothing"]) fails(await read(at(tally, rest)), 404, "not_found");
    expect(ok(await read(at(tally, `?contestId=${mayor.id}`)))).toEqual(OFF);
    fails(await read(at(tally, `/comparison?contestId=${mayor.id}`)), 404, "not_found");
  });

  it("areas and the whole contest are the same in public, whatever is asked for", async () => {
    const { owner, collector } = crew;
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    for (const code of ["N1", "N2", "N3"]) await verifiedForm(tally, collector, code, 1, [100, 50, 150, 5, 155]);
    await publish(tally);
    ok(await show(owner, tally, president, true));
    for (const [level, rows] of [[1, [areaRow(2, ["North"], SOME), areaRow(3, ["South"], SOME)]], [0, [areaRow(2, [], SOME)]]] as const) {
      const { id } = await uploaded(owner, tally, president, level, [...rows]);
      const all = await comparison(owner, tally, president);
      await eventually(at(tally), ({ body }) => body?.official?.places === rows.length);
      expect(await publicComparison(tally, president)).toEqual(all);
      expect(await publicComparison(tally, president, { limit: "1" })).toEqual(all);
      for (const state of ["same", "different", "not_comparable"]) {
        expect(await publicComparison(tally, president, { state }), `${id} ${state}`).toEqual(all.filter((one) => one.state === state));
      }
    }
  }, 40_000);

  it("the results page says that there is a comparison, even right after another change", async () => {
    const { owner, collector } = crew;
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    await uploaded(owner, tally, president, "station", one());
    await publish(tally);
    const page = publicPath(tally.id, `/results?contestId=${president.id}`);
    for (const value of [true, false]) {
      await pause(3_000);
      // This makes the server remember the contests as they are now.
      await sendForm(tally, collector, "N2", 1, SOME as [number, number, number, number, number]);
      await read(publicPath(tally.id, `/feed?contestId=${president.id}`));
      ok(await show(owner, tally, president, value));
      expect((await eventually(page, ({ body }) => body?.official === value)).body.official).toBe(value);
    }
  }, 40_000);

  it("a page of an older upload is never mixed with a newer one", async () => {
    const { owner } = crew;
    const tally = await officialTally(crew, teamId);
    const { president } = tally;
    const rows = [stationRow(2, "N1", SOME), stationRow(3, "N2", SOME), stationRow(4, "N3", SOME)];
    await uploaded(owner, tally, president, "station", rows);
    const { nextCursor } = ok(await owner.get(officialPath(tally, president, "/comparison?limit=1")));
    ok(await owner.get(officialPath(tally, president, `/comparison?limit=1&cursor=${nextCursor}`)));
    await uploaded(owner, tally, president, "station", rows.slice(1));
    fails(await owner.get(officialPath(tally, president, `/comparison?limit=1&cursor=${nextCursor}`)), 409, "conflict");
  });

  it("switched on without an upload, there is still nothing", async () => {
    const tally = await smallTally(crew, teamId);
    ok(await show(crew.owner, tally, tally.president, true));
    await publish(tally);
    expect(ok(await read(at(tally)))).toEqual(OFF);
    fails(await read(at(tally, "/comparison")), 404, "not_found");
  });

  it("a tally that is private or suspended looks like one that is not there", async () => {
    const { owner } = crew;
    const make = async () => {
      const tally = await smallTally(crew, teamId);
      await uploaded(owner, tally, tally.president, "station", one());
      ok(await show(owner, tally, tally.president, true));
      return tally;
    };
    const [never, hidden, suspended] = [await make(), await make(), await make()];
    for (const tally of [hidden, suspended]) {
      await publish(tally);
      expect(ok(await read(at(tally))).official.places).toBe(1);
      ok(await read(at(tally, "/comparison")));
    }
    ok(await visibility(owner, hidden.id, "private"));
    ok(await suspend(operator, suspended.id, true, "This page copies an official one"));
    for (const rest of ["", "/comparison", "?contestId=nothing", "/comparison?state=nothing"]) {
      const nothing = await read(at({ id: "nothing" }, rest));
      fails(nothing, 404, "not_found");
      for (const tally of [never, hidden, suspended]) {
        expect(outside(await eventually(at(tally, rest), ({ status }) => status === 404))).toEqual(outside(nothing));
      }
      fails(await owner.get(at(never, rest)), 404, "not_found");
    }
  }, 40_000);
});

it("the log tells every upload and every change of what is public", async () => {
  const { owner, manager } = crew;
  const team = await teamFor(crew);
  const tally = await officialTally(crew, team);
  const { president } = tally;
  const body = file(president, "station", [...one(), stationRow(3, "nowhere", SOME)]);
  let saved: Json;
  const entries = await entriesFrom(owner, team, async () => {
    ok(await send(owner, tally, president, { ...body, dryRun: true }));
    saved = ok(await send(manager, tally, president, body), 201).official;
    ok(await send(owner, tally, president, body));
    ok(await show(owner, tally, president, false));
    fails(await show(manager, tally, president, true), 403, "forbidden");
    ok(await show(owner, tally, president, true));
    ok(await show(owner, tally, president, true));
    ok(await show(owner, tally, president, false));
  });
  expect(entries.map((entry) => [entry.action, entry.tallyId, entry.by.id])).toEqual([
    ["official.upload", tally.id, manager.id], ["official.visibility", tally.id, owner.id], ["official.visibility", tally.id, owner.id],
  ]);
  expect(entries[0].detail).toEqual({
    contestId: president.id, uploadId: saved.id, source: body.source, publishedOn: body.publishedOn, places: 1, problemCount: 1, fingerprint: expect.stringMatching(/.{20}/),
  });
  expect(entries[1].detail).toEqual({ contestId: president.id, public: true });
  expect(entries[2].detail).toEqual({ contestId: president.id, public: false });
  await expectSoundLog(owner, team);
});

it("going back to setup deletes the uploads and makes the comparison private", async () => {
  const { owner, collector } = crew;
  const tally = await smallTally(crew, teamId);
  const { president } = tally;
  const body = file(president, "station", one());
  const first = ok(await send(owner, tally, president, body), 201).official;
  ok(await show(owner, tally, president, true));
  await publish(tally);
  ok(await move(owner, tally.id, "open", "setup"));
  const during = await owner.get(officialPath(tally, president));
  refused(during, [200, 409]);
  if (during.status === 200) expect(during.body).toEqual({ uploads: [], public: false, summary: null, revision: expect.any(Number) });
  ok(await move(owner, tally.id, "setup", "open"));
  expect(await overview(owner, tally, president)).toEqual({ uploads: [], public: false, summary: null, revision: expect.any(Number) });
  expect(ok(await send(owner, tally, president, body), 201).official.id).not.toBe(first.id);

  // With a result there is no way back, and the upload stays.
  await sendForm(tally, collector, "N1", 1, [1, 2, 3, 0, 3]);
  fails(await move(owner, tally.id, "open", "setup"), 409, "conflict");
  expect(await uploads(tally)).toHaveLength(1);
});
