/** The public figures: they must always be the sum of the verified forms, whichever way someone looks at them. */
import { beforeAll, describe, expect, it } from "vitest";
import { allStations, areas as areasOf, type Crew, fails, type Json, ok, pause, registerCrew, row, teamFor } from "./helpers";
import { refused, report as absent, sent } from "./collecting-helpers";
import { type Action, decided, ISO } from "./checking-helpers";
import { asFigures, type Figures, openTally, type OpenTally, pages, publicPath, publish, read, sendForm, verifiedForm } from "./public-helpers";

let crew: Crew;
let teamId: string;

const LEVELS = ["Province", "District", "Ward", "Station"];
const STATIONS = [
  row(0, ["North", "Alpha", "W1"], "N1", { registeredVoters: 1000, streams: 2 }),
  row(1, ["North", "Alpha", "W2"], "N2", { registeredVoters: 500 }),
  row(2, ["South", "Gamma", "W1"], "S1", { registeredVoters: 800, streams: 3 }),
  row(3, ["North", "Beta", "W1"], "N3"),
  row(4, ["South", "Gamma", "W2"], "S2"),
  row(5, ["South", "Alpha", "W1"], "S3"),
  row(6, ["North", "Beta", "W1"], "N4"),
  row(7, ["East", "Delta", "W1"], "E1"),
];
const STATES = ["verified", "disputed", "checking", "partly", "no_form", "not_reported"];

interface Plan {
  index: number;
  name: string;
  /** Where the contest is held. */
  area: string[];
  state: Record<string, string>;
}
const PRESIDENT: Plan = {
  index: 0, name: "President", area: [],
  state: { N1: "verified", N2: "checking", N3: "not_reported", N4: "no_form", S1: "partly", S2: "disputed", S3: "verified", E1: "not_reported" },
};
const MAYOR: Plan = { index: 1, name: "Mayor", area: ["North"], state: { N1: "partly", N2: "verified", N3: "not_reported", N4: "not_reported" } };
const WARD: Plan = { index: 2, name: "Ward", area: ["South", "Gamma"], state: { S1: "not_reported", S2: "verified" } };
const PLANS = [PRESIDENT, MAYOR, WARD];

/** What must count, written down by the test itself. */
interface Counted {
  plan: Plan;
  code: string;
  stream: number;
  figures: Figures;
  photo: string;
  corrected: boolean;
}
let tally: OpenTally;
let shown: Json;
const book: Counted[] = [];
/** The same, with the one that was verified last at the front. */
let newest: Counted[] = [];
/** `{"North/Alpha": id}` */
const areaId: Record<string, number> = {};
let order: string[];

beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  const { owner, manager, checker, collector } = crew;
  tally = await openTally(crew, teamId, LEVELS, STATIONS, PLANS.map(({ name, area }) => ({ name, ...(area.length ? { area } : {}) })));
  const contest = (plan: Plan) => tally.contests[plan.index];

  const count = async (plan: Plan, code: string, stream: number, figures: Figures) => {
    const { id, photo } = await verifiedForm(tally, collector, code, stream, figures, contest(plan));
    const entry = { plan, code, stream, figures, photo, corrected: false };
    book.push(entry);
    newest.unshift(entry);
    await pause(3);
    return { id, entry };
  };
  const correct = async ({ id, entry }: { id: string; entry: Counted }, by: typeof owner, figures: Figures, reason: string) => {
    await decided(by, tally, id, "correct", { ...asFigures(contest(entry.plan), figures), reason });
    await decided(checker, tally, id, "confirm", { photosPublic: true });
    Object.assign(entry, { figures, corrected: true });
    newest = [entry, ...newest.filter((other) => other !== entry)];
    await pause(3);
  };

  const wrong = await count(PRESIDENT, "S1", 1, [100, 50, 150, 5, 155]);
  const twice = await count(PRESIDENT, "N1", 2, [10, 20, 31, 0, 31]);
  await count(PRESIDENT, "N1", 1, [600, 500, 1000, 10, 1200]);
  await count(PRESIDENT, "S3", 1, [7, 5, null, null, null]);
  await count(MAYOR, "N1", 1, [50, 60, 110, 1, 111]);
  await count(MAYOR, "N2", 1, [1, 0, 1, 0, 1]);
  await count(WARD, "S2", 1, [3, 4, 7, 2, 9]);
  await correct(twice, manager, [11, 20, 31, 0, 31], "The 1 was read as 0");
  await correct(twice, owner, [11, 20, 31, 1, 32], "One rejected ballot was missed");
  await correct(wrong, manager, [100, 51, 150, 5, 155], "This is what the form says");

  await sendForm(tally, collector, "N2", 1, [1000, 1, 1001, 0, 1001]);
  const disputed = await sendForm(tally, collector, "S2", 1, [2000, 1, 2001, 0, 2001]);
  await decided(checker, tally, disputed.id, "dispute");
  // Counted for a moment, corrected even, and then rejected.
  const rejected = await verifiedForm(tally, collector, "N3", 1, [4000, 1, 4001, 0, 4001]);
  await decided(manager, tally, rejected.id, "correct", asFigures(contest(PRESIDENT), [4001, 1, 4002, 0, 4002]));
  await decided(checker, tally, rejected.id, "confirm");
  await decided(manager, tally, rejected.id, "reject");
  await decided(checker, tally, await sent(tally, collector, absent(tally, "N4", "no_form")), "confirm");

  const walk = async (parentId: number | undefined, path: string[]): Promise<void> => {
    for (const area of await areasOf(owner, tally.id, parentId)) {
      areaId[[...path, area.name].join("/")] = area.id;
      if (path.length + 2 < LEVELS.length) await walk(area.id, [...path, area.name]);
    }
  };
  await walk(undefined, []);
  order = (await allStations(owner, tally.id)).map((station) => station.code);
  shown = await publish(tally);
}, 120_000);

const at = (rest: string) => publicPath(tally.id, rest);
const query = (plan: Plan, area: string[] = [], extra: Record<string, string> = {}) =>
  `?${new URLSearchParams({ contestId: tally.contests[plan.index].id, ...(area.length ? { areaId: String(areaId[area.join("/")]) } : {}), ...extra })}`;

const within = (path: string[], area: string[]) => area.every((name, i) => path[i] === name);
const pathOf = (code: string) => STATIONS.find((station) => station.code === code)!.areas;
const stationsOf = (plan: Plan, area: string[]) => order.filter((code) => within(pathOf(code), plan.area) && within(pathOf(code), area));
const countedIn = (plan: Plan, area: string[]) => book.filter((form) => form.plan === plan && within(pathOf(form.code), area));
const votesOf = (plan: Plan, forms: Counted[]) =>
  Object.fromEntries(tally.contests[plan.index].candidates.map((c: Json, i: number) => [c.id, forms.reduce((sum, form) => sum + form.figures[i]!, 0)]));
const totalsOf = (plan: Plan, forms: Counted[]) => {
  const sum = (i: number) => forms.reduce((all, form) => all + (form.figures[i] ?? 0), 0);
  const missing = (i: number) => forms.filter((form) => form.figures[i] === null).length;
  return {
    votes: votesOf(plan, forms), valid: sum(2), rejected: sum(3), cast: sum(4), forms: forms.length, stations: new Set(forms.map((form) => form.code)).size,
    missing: { valid: missing(2), rejected: missing(3), cast: missing(4) },
  };
};
const feedEntry = (form: Counted) => ({
  station: { id: tally.station[form.code], code: form.code, name: `School ${form.code}` },
  stream: form.stream, verifiedAt: expect.stringMatching(ISO), corrected: form.corrected,
});

describe("results", () => {
  it("say which tally, team and contest they are about, and nothing else", async () => {
    const body = ok(await read(at("/results")));
    expect(Object.keys(body).sort()).toEqual(["areas", "areasLevel", "contest", "contests", "latest", "official", "path", "stations", "tally", "totals"]);
    expect(body.tally).toEqual({
      id: tally.id, name: shown.name, country: "ZA", electionDate: "2027-05-12", levels: LEVELS, status: "open",
      team: ok(await crew.owner.get(`/api/teams/${teamId}`)).team.name,
    });
    expect(body.contests).toEqual(tally.contests.map(({ id, name }) => ({ id, name })));
    for (const plan of PLANS) {
      const { id, name, candidates } = tally.contests[plan.index];
      expect(ok(await read(at(`/results${query(plan)}`))).contest).toEqual({ id, name, candidates });
    }
    // Without a contest the first one is meant, at every address.
    expect(body).toEqual(ok(await read(at(`/results${query(PRESIDENT)}`))));
    for (const rest of ["/stations", "/feed", `/stations/${tally.station.N1}`]) {
      expect(ok(await read(at(rest))), rest).toEqual(ok(await read(at(rest + query(PRESIDENT)))));
    }
  });

  it.each(PLANS)("for $name are the sum of the verified forms in every area", async (plan) => {
    const places = [[], ...Object.keys(areaId).map((key) => key.split("/")).filter((area) => within(area, plan.area))];
    for (const area of places) {
      const hint = `${plan.name} in ${area.join("/") || "all"}`;
      const body = ok(await read(at(`/results${query(plan, area)}`)));
      const codes = stationsOf(plan, area);
      expect(body.path, hint).toEqual(area.map((name, i) => ({ id: areaId[area.slice(0, i + 1).join("/")], name })));
      expect(body.totals, hint).toEqual(totalsOf(plan, countedIn(plan, area)));
      expect(body.stations, hint).toEqual({
        total: codes.length, ...Object.fromEntries(STATES.map((state) => [state, codes.filter((code) => plan.state[code] === state).length])),
      });
      expect(STATES.reduce((sum, state) => sum + body.stations[state], 0), hint).toBe(body.stations.total);

      const base = area.length ? area : plan.area;
      const children = base.length === LEVELS.length - 1 ? [] : [...new Set(codes.map((code) => pathOf(code)[base.length]!))].sort();
      expect(body.areas, hint).toEqual(children.map((name) => {
        const inside = stationsOf(plan, [...base, name]);
        return {
          id: areaId[[...base, name].join("/")], name, total: inside.length,
          verified: inside.filter((code) => plan.state[code] === "verified").length,
          votes: votesOf(plan, countedIn(plan, [...base, name])),
        };
      }));
      expect(body.latest, hint).toEqual(newest.filter((form) => form.plan === plan).map(feedEntry));
    }
  });

  it("are not found for a contest or area that is not there", async () => {
    for (const rest of ["/results", "/stations", "/feed", `/stations/${tally.station.N1}`, "/download"]) {
      fails(await read(at(`${rest}?contestId=nothing`)), 404, "not_found");
    }
    for (const rest of ["/results", "/stations"]) {
      fails(await read(at(`${rest}?areaId=999999`)), 404, "not_found");
      fails(await read(at(rest + query(MAYOR, ["South"]))), 404, "not_found");
      fails(await read(at(rest + query(WARD, ["South", "Alpha"]))), 404, "not_found");
      refused(await read(at(`${rest}?areaId=x`)), [400, 404]);
    }
  });
});

describe("stations", () => {
  it.each(PLANS)("for $name are listed in order with their state and votes", async (plan) => {
    for (const area of [[], plan.area, pathOf(stationsOf(plan, [])[0]!).slice(0, plan.area.length + 1)]) {
      const expected = stationsOf(plan, area).map((code) => {
        const forms = countedIn(plan, area).filter((form) => form.code === code);
        return {
          id: tally.station[code], code, name: `School ${code}`, areaPath: pathOf(code), state: plan.state[code],
          votes: forms.length ? votesOf(plan, forms) : null,
        };
      });
      expect(ok(await read(at(`/stations${query(plan, area)}`)))).toEqual({ stations: expected, nextCursor: null });
    }
  });

  it("come in pages, and one can be found by its code", async () => {
    const path = at("/stations");
    const whole = ok(await read(path)).stations;
    for (const limit of [1, 3, 8, 100]) {
      const found = await pages(path, "stations", { limit: String(limit) });
      expect(found.flat(), `limit ${limit}`).toEqual(whole);
      expect(found.every((page) => page.length <= limit)).toBe(true);
    }
    expect((await pages(path, "stations", { limit: "2", areaId: String(areaId.North) })).flat().map((s) => s.code)).toEqual(stationsOf(PRESIDENT, ["North"]));
    for (const code of ["S1", "s1"]) expect(ok(await read(`${path}?code=${code}`))).toEqual({ stations: whole.filter((s: Json) => s.code === "S1"), nextCursor: null });
    for (const code of ["S", "School", "%25", "S_"]) expect(ok(await read(`${path}?code=${code}`)).stations, code).toEqual([]);
    expect(ok(await read(at(`/stations${query(PRESIDENT, ["South"], { code: "N1" })}`))).stations).toEqual([]);
  });

  it("show each form with its mistakes, corrections and photos", async () => {
    const station = async (code: string, plan = PRESIDENT) => ok(await read(at(`/stations/${tally.station[code]}${query(plan)}`))).station;
    for (const plan of PLANS) {
      for (const code of stationsOf(plan, [])) {
        const { forms, ...rest } = await station(code, plan);
        expect(rest, `${plan.name} ${code}`).toEqual({
          id: tally.station[code], code, name: `School ${code}`, areaPath: pathOf(code), state: plan.state[code],
          registeredVoters: STATIONS.find((s) => s.code === code)!.registeredVoters ?? null, noForm: plan.state[code] === "no_form" ? "no_form" : null,
          // 1,200 and 32 votes cast, and 1,000 voters.
          errors: plan === PRESIDENT && code === "N1" ? ["station_more_votes_than_voters"] : [],
        });
        const counted = countedIn(plan, []).filter((form) => form.code === code).sort((a, b) => a.stream - b.stream);
        expect(forms, `${plan.name} ${code}`).toEqual(counted.map((form) => ({
          stream: form.stream, ...asFigures(tally.contests[plan.index], form.figures),
          errors: expect.any(Array), corrections: expect.any(Array), photos: [{ id: form.photo }], photosWithheld: false, verifiedAt: expect.stringMatching(ISO),
        })));
        expect(forms.map((form: Json) => form.corrections.length > 0)).toEqual(counted.map((form) => form.corrected));
      }
    }
    const [a, b] = tally.president.candidates.map((candidate: Json) => candidate.id);
    const [first, second] = (await station("N1")).forms;
    expect([...first.errors].sort()).toEqual(["more_votes_than_voters", "totals_do_not_add_up", "votes_do_not_add_up"]);
    // As typed it did not add up, and as corrected it does.
    expect(second.errors).toEqual([]);
    expect(second.corrections.map(({ reason }: Json) => reason)).toEqual(["The 1 was read as 0", "One rejected ballot was missed"]);
    for (const correction of second.corrections) {
      expect(Object.keys(correction).sort()).toEqual(["at", "changes", "reason"]);
      expect(correction.at).toMatch(ISO);
    }
    expect(second.corrections[0].changes).toEqual([{ field: a, from: 10, to: 11 }]);
    expect(second.corrections[1].changes).toHaveLength(2);
    expect(second.corrections[1].changes).toEqual(expect.arrayContaining([{ field: "rejected", from: 0, to: 1 }, { field: "cast", from: 31, to: 32 }]));
    const [south] = (await station("S1")).forms;
    expect(south).toMatchObject({ errors: ["votes_do_not_add_up"], corrections: [{ changes: [{ field: b, from: 50, to: 51 }] }] });
    expect((await station("S3")).forms[0].errors).toEqual(["total_missing"]);
  });

  it("are not found where the contest is not held", async () => {
    fails(await read(at(`/stations/${tally.station.S1}${query(MAYOR)}`)), 404, "not_found");
    fails(await read(at(`/stations/${tally.station.S3}${query(WARD)}`)), 404, "not_found");
    fails(await read(at("/stations/999999")), 404, "not_found");
    refused(await read(at("/stations/x")), [400, 404]);
  });
});

describe("the feed", () => {
  it.each(PLANS)("for $name has what was verified last at the front", async (plan) => {
    const expected = newest.filter((form) => form.plan === plan).map(feedEntry);
    expect(ok(await read(at(`/feed${query(plan)}`)))).toEqual({ entries: expected, nextCursor: null });
    for (const limit of [1, 2, 100]) {
      const found = await pages(at("/feed"), "entries", { contestId: tally.contests[plan.index].id, limit: String(limit) });
      expect(found.flat(), `limit ${limit}`).toEqual(expected);
      expect(found.every((page) => page.length <= limit)).toBe(true);
    }
  });

  it("and the stations refuse a page that is too small, too large or malformed", async () => {
    for (const rest of ["/feed", "/stations"]) {
      for (const bad of ["limit=0", "limit=101", "limit=-1", "limit=1.5", "limit=x", "cursor=nonsense"]) {
        fails(await read(at(`${rest}?${bad}`)), 400, "invalid");
      }
    }
  });
});

it("a contest with more than 10 results shows only the first 10 in the overview", async () => {
  const busy = await openTally(crew, teamId, LEVELS, [row(0, ["North", "Alpha", "W1"], "N1", { streams: 12 })], [{ name: "President" }]);
  for (let stream = 1; stream <= 11; stream++) {
    await verifiedForm(busy, crew.collector, "N1", stream, [stream, 0, stream, 0, stream]);
    await pause(3);
  }
  await publish(busy);
  const body = ok(await read(publicPath(busy.id, "/results")));
  const { entries } = ok(await read(publicPath(busy.id, "/feed")));
  expect(entries.map((entry: Json) => entry.stream)).toEqual([11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  expect(body.latest).toEqual(entries.slice(0, 10));
  expect(body.totals).toMatchObject({ forms: 11, valid: 66 });
  expect(body.stations).toMatchObject({ partly: 1, verified: 0 });
}, 30_000);

it("a station is in the first state that fits", async () => {
  type Kind = "result" | "no_form" | "access_refused" | "not_opened";
  type Step = [kind: Kind, stream: number, ...actions: Action[]];
  /** The state for the president, the state for the mayor, `noForm` for the one that has no form, and what was sent. */
  const cases: [president: string, mayor: string, noForm: string | null, streams: number, ...steps: Step[]][] = [
    ["disputed", "not_reported", null, 1, ["result", 1, "confirm"], ["result", 1, "dispute"]],
    ["verified", "not_reported", null, 1, ["result", 1, "confirm"], ["result", 1]],
    ["verified", "no_form", "access_refused", 1, ["result", 1, "confirm"], ["access_refused", 1, "confirm"]],
    ["disputed", "not_reported", null, 1, ["result", 1, "dispute"], ["result", 1]],
    ["disputed", "not_reported", null, 2, ["result", 1, "confirm"], ["result", 2, "dispute"]],
    ["checking", "not_reported", null, 2, ["result", 1, "confirm"], ["result", 2]],
    ["checking", "not_reported", null, 2, ["no_form", 1, "confirm"], ["result", 2]],
    ["partly", "not_reported", null, 2, ["result", 1, "confirm"], ["no_form", 2, "confirm"]],
    ["partly", "no_form", "not_opened", 2, ["result", 2, "confirm"], ["not_opened", 1, "confirm"]],
    ["partly", "not_reported", null, 2, ["result", 1, "confirm"], ["result", 2, "confirm", "reject"]],
    ["no_form", "not_reported", "no_form", 2, ["no_form", 1, "confirm"]],
    ["no_form", "no_form", "access_refused", 1, ["access_refused", 1, "confirm"]],
    ["no_form", "no_form", "not_opened", 2, ["not_opened", 1, "confirm"]],
    ["checking", "checking", null, 1, ["not_opened", 1]],
    ["disputed", "disputed", null, 1, ["access_refused", 1, "dispute"], ["not_opened", 1, "confirm"]],
    ["not_reported", "not_reported", null, 1, ["result", 1, "reject"], ["no_form", 1, "reject"], ["not_opened", 1, "confirm", "reject"]],
    ["not_reported", "not_reported", null, 1],
  ];
  const code = (i: number) => `C${i + 1}`;
  const states = await openTally(
    crew, teamId, LEVELS,
    [...cases.map(([, , , streams], i) => row(i, ["North", "Alpha", "W1"], code(i), { streams })), row(cases.length, ["South", "Gamma", "W1"], "S1")],
    [{ name: "President" }, { name: "Mayor", area: ["North"] }],
  );
  for (const [i, [, , , , ...steps]] of cases.entries()) {
    for (const [kind, stream, ...actions] of steps) {
      const id = kind === "result"
        ? (await sendForm(states, crew.collector, code(i), stream, [1, 2, 3, 0, 3])).id
        : await sent(states, crew.collector, absent(states, code(i), kind, kind === "no_form" ? { stream } : {}));
      for (const action of actions) await decided(crew.owner, states, id, action);
    }
  }
  await publish(states);

  for (const [which, contest] of [states.president, states.mayor].entries()) {
    const expected = cases.map((entry) => entry[which as 0 | 1]);
    const path = (rest: string) => publicPath(states.id, `${rest}?contestId=${contest.id}&limit=100`);
    const { stations } = ok(await read(path("/stations")));
    const found = Object.fromEntries(stations.map((station: Json) => [station.code, station.state]));
    if (which === 0) expected.push("not_reported");
    expect(found).toEqual(Object.fromEntries(expected.map((state, i) => [i < cases.length ? code(i) : "S1", state])));
    const summary = ok(await read(publicPath(states.id, `/results?contestId=${contest.id}`))).stations;
    expect(summary).toEqual({ total: expected.length, ...Object.fromEntries(STATES.map((state) => [state, expected.filter((s) => s === state).length])) });
    for (const [i, [, , noForm]] of cases.entries()) {
      const { station } = ok(await read(publicPath(states.id, `/stations/${states.station[code(i)]}?contestId=${contest.id}`)));
      expect({ state: station.state, noForm: station.noForm }, `${contest.name} ${code(i)}`)
        .toEqual({ state: expected[i], noForm: expected[i] === "no_form" ? noForm : null });
    }
  }
}, 60_000);
