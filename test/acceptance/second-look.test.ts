/** Two reports of one form, corrections that need a second person, and what the public is told about gaps. */
import { beforeAll, describe, expect, it } from "vitest";
import { type Crew, fails, type Json, LEVELS, ok, registerCrew, row, teamFor, User } from "./helpers";
import { list, one, type Ready, readyTally, report, sendResult, sent, submissionsPath, votes } from "./collecting-helpers";
import {
  type Action, corrected, decide, decided, decision, decisionsPath, entriesFrom, figures, inState, next, standing, typed,
} from "./checking-helpers";
import { asFigures, eventually, type Figures, openTally, type OpenTally, publicPath, publish, read, sendForm, verifiedForm } from "./public-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

const other = (tally: Ready) => figures(tally, 130, 180, 310, 4, 314);
const statusOf = async (tally: Ready, id: string) => (await one(crew.owner, tally, id)).status;
const flagsOf = async (tally: Ready, id: string): Promise<string[]> => [...(await one(crew.owner, tally, id)).flags].sort();
/** Two people report one form. */
const twins = async (tally: Ready, change: object = {}, stream = 1) => [
  await sendResult(tally, crew.collector, "N1", { stream }),
  await sendResult(tally, crew.collector2, "N1", { stream, ...change }),
] as [string, string];
/** One counts and the other has the same figures. */
async function repeatedTwins(tally: Ready, stream = 1) {
  const [first, second] = await twins(tally, {}, stream);
  await decided(crew.checker, tally, first, "confirm");
  await decided(crew.checker, tally, second, "confirm", {}, "repeated");
  return [first, second] as [string, string];
}

describe("two reports of one form", () => {
  it("are shown beside each other, oldest first, with the figures that stand", async () => {
    const { owner, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const [first, second] = await twins(tally, other(tally));
    const missing = await sent(tally, collector, report(tally, "N1", "no_form"));
    const rejected = await sendResult(tally, collector, "N1");
    await decided(owner, tally, rejected, "reject");
    const apart = [
      await sendResult(tally, collector, "N1", { stream: 2 }),
      await sendResult(tally, collector, "N1", { contestId: tally.mayor.id, votes: votes(tally.mayor, 120, 180) }),
      await sendResult(tally, collector, "N2"),
      await sent(tally, collector2, report(tally, "N1", "not_opened")),
    ];
    const base = { kind: "result", status: "waiting", mine: false };
    const none = { votes: null, valid: null, rejected: null, cast: null };
    const a = { id: first, ...base, ...typed(tally) };
    const b = { id: second, ...base, ...other(tally) };
    const c = { id: missing, ...base, kind: "no_form", ...none, sameFigures: false };
    const othersOf = async (id: string) => (await one(checker, tally, id)).others;
    expect(await othersOf(first)).toEqual([{ ...b, sameFigures: false }, c]);
    expect(await othersOf(second)).toEqual([{ ...a, sameFigures: false }, c]);
    expect(await othersOf(missing)).toEqual([{ ...a, sameFigures: false }, { ...b, sameFigures: false }]);
    for (const id of apart) expect(await othersOf(id)).toEqual([]);

    await decided(owner, tally, second, "correct", typed(tally));
    expect(await othersOf(first)).toEqual([{ ...b, ...typed(tally), sameFigures: true }, c]);
    expect(await othersOf(second)).toEqual([{ ...a, sameFigures: true }, c]);
    await decided(owner, tally, first, "confirm");
    expect((await othersOf(second))[0]).toEqual({ ...a, status: "verified", sameFigures: true });
  });

  it("say which one the caller sent", async () => {
    const { owner, collector, collector2 } = crew;
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const first = await sendResult(tally, collector, "N1");
    await sendResult(tally, collector, "N1");
    await sendResult(tally, collector2, "N1");
    ok(await owner.patch(`/api/teams/${team}/members/${collector.id}`, { role: "checker" }));
    expect((await one(collector, tally, first)).others.map((entry: Json) => entry.mine)).toEqual([true, false]);
  });

  it("are not the same when a total is missing on one and zero on the other", async () => {
    const tally = await readyTally(crew, teamId);
    for (const [i, [change, same]] of ([[{}, true], [{ rejected: null }, false], [{ rejected: 0 }, false], [{ cast: 303 }, false], [{ votes: votes(tally.president, 180, 120) }, false]] as const).entries()) {
      const pair = await twins(tally, change, i + 1);
      for (const id of pair) {
        const seen = await one(crew.checker, tally, id);
        expect(seen.others.map((entry: Json) => entry.sameFigures), JSON.stringify(change)).toEqual([same]);
        expect(seen.flags.includes("reports_differ"), JSON.stringify(change)).toBe(!same);
      }
    }
    const [missing, zero] = [await sendResult(tally, crew.collector, "N2", { rejected: null }), await sendResult(tally, crew.collector, "N2", { rejected: 0 })];
    for (const id of [missing, zero]) {
      expect(await one(crew.checker, tally, id)).toMatchObject({ others: [{ sameFigures: false }], flags: expect.arrayContaining(["reports_differ"]) });
    }
  });

  it("are flagged on both while they differ, in the list as well", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const [first, second] = await twins(tally, other(tally));
    const differ = async () => {
      const { submissions } = await list(owner, tally, "?flagged=1");
      const found = submissions.filter((entry: Json) => entry.flags.includes("reports_differ")).map((entry: Json) => entry.id);
      for (const entry of (await list(checker, tally)).submissions) {
        expect((await one(checker, tally, entry.id)).flags.includes("reports_differ")).toBe(found.includes(entry.id));
      }
      return found.sort();
    };
    expect(await differ()).toEqual([first, second].sort());
    await decided(checker, tally, second, "correct", typed(tally));
    expect(await differ()).toEqual([]);
    await decided(manager, tally, second, "correct", other(tally));
    expect(await differ()).toEqual([first, second].sort());
    // A third with the same figures as the first differs from the second only.
    const third = await sendResult(tally, collector, "N1");
    expect(await differ()).toEqual([first, second, third].sort());
    await decided(manager, tally, second, "reject");
    expect(await differ()).toEqual([]);
  });

  it("are flagged when one says there was no form, but not when both do", async () => {
    const { owner, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const missing = await sent(tally, collector, report(tally, "N1", "no_form"));
    const again = await sent(tally, collector2, report(tally, "N1", "no_form"));
    // About the whole station, so not about this form.
    await sent(tally, collector, report(tally, "N1", "not_opened"));
    for (const id of [missing, again]) expect(await flagsOf(tally, id)).toEqual(["reported_again"]);
    const form = await sendResult(tally, collector, "N1");
    for (const id of [missing, again, form]) expect(await flagsOf(tally, id)).toEqual(["reported_again", "reports_differ"]);
    await decided(owner, tally, form, "reject");
    for (const id of [missing, again]) expect(await flagsOf(tally, id)).not.toContain("reports_differ");
  });
});

describe("a repeated result", () => {
  it("is right but does not count, and is not handed out again", async () => {
    const { owner, manager, checker } = crew;
    const tally = await readyTally(crew, teamId);
    const [first, second] = await twins(tally);
    expect(await next(checker, tally)).toEqual({ submissionId: first, waiting: 2 });
    await decided(checker, tally, first, "confirm");
    expect(await next(checker, tally)).toEqual({ submissionId: second, waiting: 1 });
    await decided(checker, tally, second, "confirm", { photosPublic: true }, "repeated");
    for (const user of [owner, manager, checker]) expect(await next(user, tally)).toEqual({ submissionId: null, waiting: 0 });
    expect(await one(checker, tally, second)).toMatchObject({ status: "repeated", counted: null, photosPublic: false, decisions: [{ action: "confirm" }] });
    expect(await one(checker, tally, first)).toMatchObject({ status: "verified", counted: typed(tally), others: [{ id: second, status: "repeated", sameFigures: true }] });
    expect((await list(owner, tally)).progress).toEqual({ stations: 5, reported: 1, verified: 1, repeated: 1, waiting: 0, disputed: 0 });
    expect((await list(owner, tally, "?status=repeated")).submissions).toEqual([expect.objectContaining({ id: second, status: "repeated" })]);
  });

  it("can come from a correction or a dispute that ends with the same figures", async () => {
    const { owner, manager, checker } = crew;
    const tally = await readyTally(crew, teamId);
    const [first, second] = await twins(tally, other(tally));
    await decided(checker, tally, first, "confirm");
    await decided(checker, tally, second, "correct", typed(tally));
    await decided(manager, tally, second, "confirm", {}, "repeated");

    // The figures that stand are compared, not the ones that were typed.
    const [third, fourth] = await twins(tally, {}, 2);
    await decided(checker, tally, third, "correct");
    await decided(manager, tally, third, "confirm");
    fails(await decide(checker, tally, fourth, "confirm"), 409, "conflict");
    await decided(checker, tally, fourth, "correct");
    await decided(owner, tally, fourth, "confirm", {}, "repeated");

    const [fifth, sixth] = await twins(tally, {}, 3);
    await decided(checker, tally, fifth, "confirm");
    await decided(checker, tally, sixth, "dispute");
    await decided(manager, tally, sixth, "confirm", {}, "repeated");
    expect((await list(owner, tally)).progress).toMatchObject({ verified: 3, repeated: 3, waiting: 0, disputed: 0 });
  });

  it.each(["correct", "reject"] as const)("waits again when the one that counts meets a %s", async (action) => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const [first, second] = await repeatedTwins(tally);
    const third = await sendResult(tally, collector, "N1");
    await decided(checker, tally, third, "confirm", {}, "repeated");
    const [, elsewhere] = await repeatedTwins(tally, 2);
    const before = await Promise.all([second, third].map((id) => one(owner, tally, id)));
    const untouched = await one(owner, tally, elsewhere);

    await decided(manager, tally, first, action);
    for (const old of before) {
      const now = await one(owner, tally, old.id);
      expect(now).toMatchObject({ status: "waiting", counted: null });
      expect(now.version).not.toBe(old.version);
      for (const late of ["confirm", "correct", "reject"] as const) {
        fails(await owner.post(decisionsPath(tally, old.id), decision(tally, late, old.version)), 409, "conflict");
      }
    }
    expect(await one(owner, tally, elsewhere)).toEqual(untouched);
    expect((await list(owner, tally)).progress).toMatchObject({ verified: 1, repeated: 1, waiting: action === "correct" ? 3 : 2 });
    expect(await next(checker, tally)).toMatchObject({ waiting: action === "correct" ? 3 : 2 });

    // Now one of the others counts, and it is in the way of the correction.
    await decided(checker, tally, third, "confirm");
    await decided(checker, tally, second, "confirm", {}, "repeated");
    if (action === "correct") fails(await decide(checker, tally, first, "confirm"), 409, "conflict");
    expect(await Promise.all([first, second, third].map((id) => statusOf(tally, id)))).toEqual([action === "correct" ? "waiting" : "rejected", "repeated", "verified"]);
  });

  it("can be corrected or rejected without touching the one that counts", async () => {
    const { owner, manager, checker } = crew;
    const tally = await readyTally(crew, teamId);
    for (const [i, action] of (["correct", "reject"] as const).entries()) {
      const [first, second] = await repeatedTwins(tally, i + 1);
      for (const refused of ["confirm", "correct", "dispute", "reject"] as const) fails(await decide(checker, tally, second, refused), 403, "forbidden");
      for (const refused of ["confirm", "dispute"] as const) fails(await decide(manager, tally, second, refused), 409, "conflict");
      await decided(manager, tally, second, action);
      expect(await one(owner, tally, first)).toMatchObject({ status: "verified", counted: typed(tally) });
      if (action === "correct") fails(await decide(checker, tally, second, "confirm"), 409, "conflict");
    }
  });

  it("is also made of a second report that there is no form, but not of one about a whole station", async () => {
    const { owner, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const missing = await sent(tally, collector, report(tally, "N1", "no_form"));
    const again = await sent(tally, collector2, report(tally, "N1", "no_form"));
    const form = await sendResult(tally, collector, "N1");
    await decided(checker, tally, missing, "confirm");
    await decided(owner, tally, again, "confirm", {}, "repeated");
    fails(await decide(owner, tally, form, "confirm"), 409, "conflict");
    await decided(owner, tally, missing, "reject");
    await decided(checker, tally, form, "confirm");
    fails(await decide(owner, tally, again, "confirm"), 409, "conflict");
    for (const user of [collector, collector2]) await decided(checker, tally, await sent(tally, user, report(tally, "N1", "not_opened")), "confirm");
  });

  it("is made once when two people confirm the two reports at the same moment", async () => {
    const { owner, manager } = crew;
    const tally = await readyTally(crew, teamId);
    for (let stream = 1; stream <= 6; stream++) {
      const pair = await twins(tally, {}, stream);
      const people = [owner, manager];
      const versions = await Promise.all(pair.map(async (id) => (await one(owner, tally, id)).version));
      const answers = await Promise.all(pair.map((id, i) => people[i]!.post(decisionsPath(tally, id), decision(tally, "confirm", versions[i]))));
      expect([[201, 201], [201, 409]], JSON.stringify(answers.map((res) => res.text))).toContainEqual(answers.map((res) => res.status).sort());
      for (const [i, res] of answers.entries()) {
        if (res.status !== 409) continue;
        expect(res.body.error.message).toMatch(/changed while you were looking/);
        expect(await statusOf(tally, pair[i]!)).toBe("waiting");
        await decided(people[i]!, tally, pair[i]!, "confirm", {}, "repeated");
      }
      const states = await Promise.all(pair.map((id) => statusOf(tally, id)));
      for (const [i, res] of answers.entries()) if (res.status === 201) expect(res.body.status).toBe(states[i]);
      expect([...states].sort()).toEqual(["repeated", "verified"]);
    }
    expect((await list(owner, tally)).progress).toMatchObject({ verified: 6, repeated: 6, waiting: 0 });
  });
});

it("two reports that differ are settled by a manager", async () => {
  const { owner, manager, checker } = crew;
  const tally = await readyTally(crew, teamId);
  const differing = async (stream: number) => {
    const [first, second] = await twins(tally, other(tally), stream);
    await decided(checker, tally, first, "confirm");
    for (const user of [owner, manager, checker]) fails(await decide(user, tally, second, "confirm"), 409, "conflict");
    await decided(checker, tally, second, "dispute");
    for (const action of ["confirm", "correct", "reject"] as const) fails(await decide(checker, tally, second, action), 403, "forbidden");
    fails(await decide(checker, tally, first, "correct"), 403, "forbidden");
    fails(await decide(manager, tally, second, "confirm"), 409, "conflict");
    return [first, second] as const;
  };
  // The second one was wrong.
  let [first, second] = await differing(1);
  await decided(manager, tally, second, "correct", typed(tally));
  await decided(checker, tally, second, "confirm", {}, "repeated");
  // The first one was wrong. Whichever is confirmed first counts.
  [first, second] = await differing(2);
  await decided(manager, tally, first, "correct", other(tally));
  await decided(owner, tally, second, "confirm");
  await decided(checker, tally, first, "confirm", {}, "repeated");
  expect((await one(owner, tally, second)).counted).toEqual(other(tally));
  // The first one was about something else.
  [first, second] = await differing(3);
  await decided(manager, tally, first, "reject");
  await decided(manager, tally, second, "confirm");
  expect((await list(owner, tally)).progress).toMatchObject({ verified: 3, repeated: 2, waiting: 0, disputed: 0 });
});

describe("a correction", () => {
  it("cannot be confirmed by the one who made it, whoever that is", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    for (const [i, [user, second]] of ([[owner, checker], [manager, owner], [checker, manager]] as const).entries()) {
      const id = await sendResult(tally, collector, "N1", { stream: i + 1 });
      await decided(user, tally, id, "correct");
      const before = await one(user, tally, id);
      expect(before).toMatchObject({ status: "waiting", counted: null, myCorrection: true, mine: false });
      expect(standing(before)).toEqual(corrected(tally));
      expect((await one(second, tally, id)).myCorrection).toBe(false);
      fails(await decide(user, tally, id, "confirm"), 403, "forbidden");
      expect(await one(user, tally, id)).toEqual(before);
      await decided(second, tally, id, "confirm");
      expect(await one(owner, tally, id)).toMatchObject({ status: "verified", counted: corrected(tally) });
    }
  });

  it("can be corrected again, disputed or rejected by the one who made it", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await sendResult(tally, collector, "N1");
    await decided(checker, tally, id, "correct");
    await decided(checker, tally, id, "correct", other(tally));
    fails(await decide(checker, tally, id, "confirm"), 403, "forbidden");
    // Someone else's correction hands it on, also when it goes back to what was typed.
    await decided(manager, tally, id, "correct", typed(tally));
    expect((await one(checker, tally, id)).myCorrection).toBe(false);
    expect((await one(manager, tally, id)).myCorrection).toBe(true);
    fails(await decide(manager, tally, id, "confirm"), 403, "forbidden");
    await decided(manager, tally, id, "dispute");
    fails(await decide(manager, tally, id, "confirm"), 403, "forbidden");
    await decided(owner, tally, id, "confirm");

    const doubted = await sendResult(tally, collector, "N1", { stream: 2 });
    await decided(checker, tally, doubted, "correct");
    await decided(checker, tally, doubted, "dispute");
    await decided(manager, tally, doubted, "confirm");
    const wrong = await sendResult(tally, collector, "N1", { stream: 3 });
    await decided(owner, tally, wrong, "correct");
    await decided(owner, tally, wrong, "reject");
  });

  it("is handed to someone else, at once", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await sendResult(tally, collector, "N1");
    const later = await sendResult(tally, collector, "N1", { stream: 2 });
    expect(await next(checker, tally)).toEqual({ submissionId: id, waiting: 2 });
    await decided(checker, tally, id, "correct");
    expect(await next(checker, tally)).toEqual({ submissionId: later, waiting: 1 });
    expect(await next(manager, tally)).toEqual({ submissionId: id, waiting: 1 });
    await decided(checker, tally, later, "confirm");
    expect(await next(checker, tally)).toEqual({ submissionId: null, waiting: 0 });
    await decided(manager, tally, id, "correct", other(tally));
    expect(await next(manager, tally)).toEqual({ submissionId: null, waiting: 0 });
    expect(await next(checker, tally)).toEqual({ submissionId: id, waiting: 1 });
    await decided(checker, tally, id, "confirm");

    // Also one that counted before.
    await decided(owner, tally, id, "correct");
    expect(await next(owner, tally)).toEqual({ submissionId: null, waiting: 0 });
    expect(await next(checker, tally)).toEqual({ submissionId: id, waiting: 1 });
  });

  it("clears and raises the warnings about the figures", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await sendResult(tally, collector, "N2", { cast: 305 });
    const expectFlags = async (flags: string[]) => {
      expect(await flagsOf(tally, id)).toEqual(flags);
      const [entry] = (await list(checker, tally)).submissions;
      expect([...entry.flags].sort()).toEqual(flags);
      expect((await list(checker, tally, "?flagged=1")).submissions).toHaveLength(flags.length ? 1 : 0);
    };
    await expectFlags(["totals_do_not_add_up"]);
    await decided(checker, tally, id, "correct", typed(tally));
    await expectFlags([]);
    await decided(manager, tally, id, "correct", figures(tally, 120, 180, 299, null, 501));
    await expectFlags(["more_votes_than_voters", "total_missing", "votes_do_not_add_up"]);
    await decided(owner, tally, id, "confirm");
    await expectFlags(["more_votes_than_voters", "total_missing", "votes_do_not_add_up"]);
  });
});

/* Public results */

const at = (tally: OpenTally, rest: string) => publicPath(tally.id, rest);
const STATIONS = [
  row(0, ["North", "Alpha"], "N1", { registeredVoters: 1000, streams: 3 }),
  row(1, ["North", "Alpha"], "N2", { streams: 2 }),
  row(2, ["South", "Gamma"], "S1", { registeredVoters: 500 }),
];
const open = () => openTally(crew, teamId, LEVELS, STATIONS, [{ name: "President" }, { name: "Mayor" }]);
const stationOf = async (tally: OpenTally, code: string): Promise<Json> => ok(await read(at(tally, `/stations/${tally.station[code]}`))).station;
const A: Figures = [100, 200, 300, 5, 305];
const B: Figures = [110, 200, 310, 5, 315];

describe("in public", () => {
  it("a repeated result counts once everywhere", async () => {
    const { checker, collector } = crew;
    const tally = await open();
    const first = await verifiedForm(tally, collector, "N1", 1, A);
    const second = await sendForm(tally, collector, "N1", 1, A);
    await decided(checker, tally, second.id, "confirm", { photosPublic: true }, "repeated");
    await verifiedForm(tally, collector, "S1", 1, B);
    await decided(checker, tally, (await sendForm(tally, collector, "S1", 1, B)).id, "confirm", {}, "repeated");
    await publish(tally);

    const counted = asFigures(tally.president, A);
    const body = ok(await read(at(tally, "/results")));
    expect(body.totals).toEqual({ ...asFigures(tally.president, [210, 400, 610, 10, 620]), forms: 2, stations: 2, missing: { valid: 0, rejected: 0, cast: 0 } });
    expect(body.stations).toEqual({ total: 3, verified: 1, disputed: 0, checking: 0, partly: 1, no_form: 0, not_reported: 1 });
    expect(body.areas.map((area: Json) => area.votes)).toEqual([counted.votes, votes(tally.president, 110, 200)]);
    expect(body.latest).toHaveLength(2);
    expect(ok(await read(at(tally, "/feed"))).entries.map((entry: Json) => entry.station.code)).toEqual(["S1", "N1"]);
    const { stations } = ok(await read(at(tally, "/stations")));
    expect(stations.map((station: Json) => [station.code, station.state, station.votes])).toEqual([
      ["N1", "partly", counted.votes], ["N2", "not_reported", null], ["S1", "verified", votes(tally.president, 110, 200)],
    ]);
    expect((await stationOf(tally, "N1")).forms).toEqual([expect.objectContaining({ stream: 1, ...counted, photos: [{ id: first.photo }] })]);
    expect(ok(await read(at(tally, "/download?format=json"))).results).toHaveLength(2);
    expect((await read(at(tally, "/download"))).text.trim().split(/\r?\n/)).toHaveLength(3);
    fails(await read(at(tally, `/photos/${second.photo}`)), 404, "not_found");
  });

  it("a result that is corrected does not count until someone else confirms it", async () => {
    const { manager, checker, collector } = crew;
    const tally = await open();
    const form = await verifiedForm(tally, collector, "S1", 1, A);
    await publish(tally);
    expect(ok(await read(at(tally, "/results"))).totals).toMatchObject({ forms: 1, cast: 305 });
    expect((await read(at(tally, `/photos/${form.photo}`))).status).toBe(200);

    await decided(manager, tally, form.id, "correct", asFigures(tally.president, B));
    expect(await one(checker, tally, form.id)).toMatchObject({ status: "waiting", counted: null, photosPublic: false });
    const [results] = await Promise.all([
      eventually(at(tally, "/results"), (res) => ok(res).totals.forms === 0),
      eventually(at(tally, "/feed"), (res) => ok(res).entries.length === 0),
      eventually(at(tally, "/download?format=json"), (res) => ok(res).results.length === 0),
      eventually(at(tally, `/photos/${form.photo}`), (res) => res.status === 404),
      eventually(at(tally, `/stations/${tally.station.S1}`), (res) => ok(res).station.state === "checking" && res.body.station.forms.length === 0),
    ]);
    expect(results.body.totals).toEqual({ ...asFigures(tally.president, [0, 0, 0, 0, 0]), forms: 0, stations: 0, missing: { valid: 0, rejected: 0, cast: 0 } });
    expect(results.body.stations).toMatchObject({ checking: 1, verified: 0 });

    await decided(checker, tally, form.id, "confirm");
    const after = await eventually(at(tally, "/results"), (res) => ok(res).totals.forms === 1);
    expect(after.body.totals).toMatchObject({ ...asFigures(tally.president, B), stations: 1 });
    expect(after.body.latest).toMatchObject([{ corrected: true }]);
    const station = await eventually(at(tally, `/stations/${tally.station.S1}`), (res) => ok(res).station.forms.length === 1);
    // Whoever confirmed the correction said nothing about the photos.
    expect(station.body.station.forms[0]).toMatchObject({ ...asFigures(tally.president, B), photos: [], photosWithheld: true, corrections: [{ reason: "Compared with the form" }] });
  }, 30_000);

  it("the totals say how many stations they come from and what the forms did not show", async () => {
    const { checker, collector } = crew;
    const tally = await open();
    await verifiedForm(tally, collector, "N1", 1, [1, 2, 3, 0, 3]);
    await verifiedForm(tally, collector, "N1", 2, [10, 20, null, 1, null]);
    await verifiedForm(tally, collector, "N2", 1, [100, 200, null, null, 400]);
    await verifiedForm(tally, collector, "S1", 1, [1000, 2000, null, null, null]);
    const disputed = await sendForm(tally, collector, "N2", 2, [5000, 5000, null, null, null]);
    await decided(checker, tally, disputed.id, "dispute");
    await publish(tally);
    const body = ok(await read(at(tally, "/results")));
    expect(body.totals).toEqual({ votes: votes(tally.president, 1111, 2222), valid: 3, rejected: 1, cast: 403, forms: 4, stations: 3, missing: { valid: 3, rejected: 2, cast: 2 } });
    // More stations are in the totals than are finished.
    expect(body.stations).toMatchObject({ verified: 1, partly: 1, disputed: 1 });
    const north = body.areas.find((area: Json) => area.name === "North").id;
    expect(ok(await read(at(tally, `/results?areaId=${north}`))).totals).toEqual({
      votes: votes(tally.president, 111, 222), valid: 3, rejected: 1, cast: 403, forms: 3, stations: 2, missing: { valid: 2, rejected: 1, cast: 1 },
    });
    expect(ok(await read(at(tally, `/results?contestId=${tally.mayor.id}`))).totals).toEqual({
      votes: votes(tally.mayor, 0, 0), valid: 0, rejected: 0, cast: 0, forms: 0, stations: 0, missing: { valid: 0, rejected: 0, cast: 0 },
    });
  });

  it("a dispute shows even when every stream has a verified result", async () => {
    const { manager, checker, collector } = crew;
    const tally = await open();
    await verifiedForm(tally, collector, "S1", 1, A);
    const doubt = await sendForm(tally, collector, "S1", 1, B);
    await decided(checker, tally, doubt.id, "dispute");
    await verifiedForm(tally, collector, "N2", 1, A);
    await verifiedForm(tally, collector, "N2", 2, A);
    const waiting = await sendForm(tally, collector, "N2", 2, B);
    await publish(tally);
    const body = ok(await read(at(tally, "/results")));
    expect(body.stations).toMatchObject({ disputed: 1, verified: 1, checking: 0 });
    // The verified figures still count.
    expect(body.totals).toMatchObject({ forms: 3, stations: 2 });
    expect(await stationOf(tally, "S1")).toMatchObject({ state: "disputed", forms: [{ stream: 1 }] });
    expect(await stationOf(tally, "N2")).toMatchObject({ state: "verified" });

    await decided(checker, tally, waiting.id, "dispute");
    await decided(manager, tally, doubt.id, "reject");
    await Promise.all([["N2", "disputed"], ["S1", "verified"]].map(([code, state]) =>
      eventually(at(tally, `/stations/${tally.station[code!]}`), (res) => ok(res).station.state === state)));
  }, 30_000);
});

describe("the votes of all streams together", () => {
  const FLAG = "station_more_votes_than_voters";
  const cast = (n: number | null): Figures => [0, 0, 0, 0, n];
  /** The ones with the flag, in the list, among the flagged ones and one by one. */
  const flagged = async (tally: OpenTally): Promise<string[]> => {
    const having = (entries: Json[]) => entries.filter((entry) => entry.flags.includes(FLAG)).map((entry) => entry.id).sort();
    const all = (await list(crew.checker, tally)).submissions;
    const found = having(all);
    expect(having((await list(crew.checker, tally, "?flagged=1")).submissions)).toEqual(found);
    expect(having(await Promise.all(all.map((entry: Json) => one(crew.checker, tally, entry.id))))).toEqual(found);
    return found;
  };
  const send = async (tally: OpenTally, code: string, stream: number, numbers: Figures, contest?: Json) =>
    (await sendForm(tally, crew.collector, code, stream, numbers, contest)).id;

  it("are compared with the registered voters", async () => {
    const { owner, manager, checker } = crew;
    const tally = await open();
    const first = await send(tally, "N1", 1, cast(600));
    const second = await send(tally, "N1", 2, cast(400));
    // Another contest, a station without a number of voters, and two reports of the only stream.
    await send(tally, "N1", 3, cast(900), tally.mayor);
    for (const stream of [1, 2]) await send(tally, "N2", stream, cast(90_000));
    for (let i = 0; i < 2; i++) await send(tally, "S1", 1, cast(400));
    await sent(tally, crew.collector, report(tally, "N1", "no_form", { stream: 3 }));
    expect(await flagged(tally)).toEqual([]);
    const third = await send(tally, "N1", 3, cast(1));
    expect(await flagged(tally)).toEqual([first, second, third].sort());

    // The figures that stand are meant.
    await decided(checker, tally, second, "correct", asFigures(tally.president, cast(399)));
    expect(await flagged(tally)).toEqual([]);
    await decided(manager, tally, second, "correct", asFigures(tally.president, cast(400)));
    expect(await flagged(tally)).toEqual([first, second, third].sort());
    await decided(owner, tally, third, "reject");
    expect(await flagged(tally)).toEqual([]);
  });

  it("mean the verified result of another stream, or else the largest", async () => {
    const { owner, checker } = crew;
    const tally = await open();
    const only = await send(tally, "N1", 1, cast(600));
    const small = await send(tally, "N1", 2, cast(300));
    expect(await flagged(tally)).toEqual([]);
    const large = await send(tally, "N1", 2, cast(500));
    expect(await flagged(tally)).toEqual([only, large].sort());
    await decided(checker, tally, small, "confirm");
    expect(await flagged(tally)).toEqual([large]);
    await decided(owner, tally, small, "reject");
    expect(await flagged(tally)).toEqual([only, large].sort());
  });

  it("use the other figures when cast is not on the form", async () => {
    const cases: [Figures, boolean][] = [
      [[0, 0, 390, 10, null], false], [[0, 0, 391, 10, null], true],
      [[200, 200, null, null, null], false], [[200, 201, null, null, null], true],
      [[200, 190, null, 10, null], false], [[200, 191, null, 10, null], true],
      [[500, 500, 400, null, null], false], [[0, 0, 401, null, null], true],
      [[500, 500, 500, 500, 400], false],
    ];
    const tally = await openTally(crew, teamId, LEVELS, cases.map((_, i) => row(i, ["North", "Alpha"], `N${i + 1}`, { registeredVoters: 1000, streams: 2 })), [{ name: "President" }]);
    const expected: string[] = [];
    for (const [i, [numbers, over]] of cases.entries()) {
      const ids = [await send(tally, `N${i + 1}`, 1, cast(600)), await send(tally, `N${i + 1}`, 2, numbers)];
      if (over) expected.push(...ids);
    }
    expect(await flagged(tally)).toEqual(expected.sort());
  });

  it("show at the public station once the verified ones are too many", async () => {
    const { collector } = crew;
    const tally = await open();
    await verifiedForm(tally, collector, "N1", 1, cast(600));
    await send(tally, "N1", 2, cast(900));
    await verifiedForm(tally, collector, "N1", 3, cast(400));
    await verifiedForm(tally, collector, "S1", 1, [501, 0, 501, 0, 501]);
    await publish(tally);
    expect((await stationOf(tally, "N1")).errors).toEqual([]);
    // One form alone says so itself.
    expect(await stationOf(tally, "S1")).toMatchObject({ errors: [], forms: [{ errors: ["more_votes_than_voters"] }] });
    const over = await open();
    await verifiedForm(over, collector, "N1", 1, [600, 0, 600, 0, 600]);
    await verifiedForm(over, collector, "N1", 3, [401, 0, 401, 0, 401]);
    await publish(over);
    expect(await stationOf(over, "N1")).toMatchObject({ errors: [FLAG], state: "partly", forms: [{ errors: [] }, { errors: [] }] });
  });
});

describe("photos", () => {
  const photosPath = (tally: { id: string }, id: string) => `${submissionsPath(tally)}/${id}/photos`;
  const show = (by: User, tally: { id: string }, id: string, shown: unknown) => by.post(photosPath(tally, id), { shown });

  it("are public only when the one who confirms says so", async () => {
    const { owner, checker, collector } = crew;
    const tally = await open();
    const silent = await sendForm(tally, collector, "N1", 1, A);
    const no = await sendForm(tally, collector, "N1", 2, A);
    const yes = await sendForm(tally, collector, "N1", 3, A);
    for (const photosPublic of ["true", 1, 0, "", {}]) {
      expect(fails(await decide(checker, tally, yes.id, "confirm", { photosPublic }), 400, "invalid").field, JSON.stringify(photosPublic)).toBe("photosPublic");
    }
    await decided(checker, tally, silent.id, "confirm");
    await decided(checker, tally, no.id, "confirm", { photosPublic: false });
    await decided(checker, tally, yes.id, "confirm", { photosPublic: true });
    // What was said before a correction or a dispute does not last.
    const again = await sendForm(tally, collector, "S1", 1, A);
    await decided(checker, tally, again.id, "confirm", { photosPublic: true });
    await decided(owner, tally, again.id, "correct", { ...asFigures(tally.president, B), photosPublic: true });
    expect((await one(owner, tally, again.id)).photosPublic).toBe(false);
    await decided(checker, tally, again.id, "confirm");
    const shown = async ({ id }: { id: string }) => (await one(checker, tally, id)).photosPublic;
    expect(await Promise.all([silent, no, yes, again].map(shown))).toEqual([false, false, true, false]);

    await publish(tally);
    expect((await stationOf(tally, "N1")).forms.map(({ photos, photosWithheld }: Json) => ({ photos, photosWithheld }))).toEqual([
      { photos: [], photosWithheld: true }, { photos: [], photosWithheld: true }, { photos: [{ id: yes.photo }], photosWithheld: false },
    ]);
    for (const { photo } of [silent, no, again]) fails(await read(at(tally, `/photos/${photo}`)), 404, "not_found");
    expect((await read(at(tally, `/photos/${yes.photo}`))).status).toBe(200);
    for (const rest of ["/results", "/stations", "/feed", "/download?format=json", `/stations/${tally.station.N1}`]) {
      const { text } = await read(at(tally, rest));
      for (const { photo } of [silent, no, again]) expect(text, rest).not.toContain(photo);
    }
  });

  it("can be hidden and shown later by an owner or manager", async () => {
    const { owner, manager, checker, collector, outsider } = crew;
    const tally = await open();
    const form = await verifiedForm(tally, collector, "S1", 1, A);
    await publish(tally);
    const photo = at(tally, `/photos/${form.photo}`);
    const station = at(tally, `/stations/${tally.station.S1}`);
    expect((await read(photo)).status).toBe(200);

    expect(ok(await show(manager, tally, form.id, false))).toEqual({ photosPublic: false });
    expect(await one(owner, tally, form.id)).toMatchObject({ status: "verified", photosPublic: false, counted: asFigures(tally.president, A) });
    await eventually(photo, (res) => res.status === 404);
    await eventually(station, (res) => ok(res).station.forms[0].photosWithheld === true && res.body.station.forms[0].photos.length === 0);

    for (const user of [checker, crew.collector2, collector]) fails(await show(user, tally, form.id, true), 403, "forbidden");
    fails(await show(outsider, tally, form.id, true), 404, "not_found");
    fails(await show(new User(), tally, form.id, true), 401, "unauthenticated");
    fails(await owner.post(photosPath(tally, form.id), { shown: true }, { headers: { "X-Vhota": null } }), 403, "csrf");
    fails(await show(owner, tally, "nothing", true), 404, "not_found");
    fails(await show(owner, await open(), form.id, true), 404, "not_found");
    for (const shown of [undefined, null, "true", 1]) fails(await show(owner, tally, form.id, shown), 400, "invalid");
    expect((await one(owner, tally, form.id)).photosPublic).toBe(false);

    expect(ok(await show(owner, tally, form.id, true))).toEqual({ photosPublic: true });
    await eventually(photo, (res) => res.status === 200);
    await eventually(station, (res) => ok(res).station.forms[0].photosWithheld === false && res.body.station.forms[0].photos[0]?.id === form.photo);
  }, 40_000);

  it("can only be switched while the result is verified", async () => {
    const { owner, manager, collector } = crew;
    const tally = await readyTally(crew, teamId);
    for (const state of ["waiting", "repeated", "disputed", "rejected"] as const) {
      const id = await inState(tally, collector, state);
      for (const user of [owner, manager]) {
        for (const shown of [true, false]) fails(await show(user, tally, id, shown), 409, "conflict");
      }
      expect((await one(owner, tally, id)).photosPublic, state).toBe(false);
    }
    for (const action of ["correct", "reject"] satisfies Action[]) {
      const id = await inState(tally, collector, "verified");
      expect(ok(await show(owner, tally, id, true))).toEqual({ photosPublic: true });
      await decided(owner, tally, id, action);
      expect((await one(owner, tally, id)).photosPublic, action).toBe(false);
    }
  });

  it("can be hidden but not shown by the one who sent them", async () => {
    const { owner, collector } = crew;
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const id = await inState(tally, collector, "verified");
    ok(await show(owner, tally, id, true));
    for (const role of ["manager", "owner"]) {
      ok(await owner.patch(`/api/teams/${team}/members/${collector.id}`, { role }));
      expect(ok(await show(collector, tally, id, false)), role).toEqual({ photosPublic: false });
      fails(await show(collector, tally, id, true), 403, "forbidden");
      expect((await one(owner, tally, id)).photosPublic).toBe(false);
      ok(await show(owner, tally, id, true));
    }
  });

  it("leave one entry in the log for each change", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await inState(tally, collector, "verified");
    const entries = await entriesFrom(owner, teamId, async () => {
      ok(await show(owner, tally, id, false));
      ok(await show(owner, tally, id, true));
      const before = await one(owner, tally, id);
      ok(await show(manager, tally, id, true));
      expect(await one(owner, tally, id)).toEqual(before);
      fails(await show(checker, tally, id, false), 403, "forbidden");
      ok(await show(manager, tally, id, false));
    });
    expect(entries.map(({ action, detail, tallyId, by }) => ({ action, detail, tallyId, by: by.id }))).toEqual([
      { action: "submission.photos", detail: { submissionId: id, shown: true }, tallyId: tally.id, by: owner.id },
      { action: "submission.photos", detail: { submissionId: id, shown: false }, tallyId: tally.id, by: manager.id },
    ]);
  });
});
