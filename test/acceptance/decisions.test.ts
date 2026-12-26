/** Deciding whether a submission counts. */
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, type Crew, fails, type Json, ok, type Role, registerCrew, teamFor, User } from "./helpers";
import { list, one, readyTally, report, sendResult, sent, stalled, submissionsPath, utf8, votes } from "./collecting-helpers";
import {
  type Action, ACTIONS, askNext, corrected, decide, decided, decision, decisionsPath, figures, inState, ISO, newForm, standing, type State, typed,
} from "./checking-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

const byField = (changes: Json[]) => [...changes].sort((a, b) => (a.field < b.field ? -1 : 1));

describe("one submission", () => {
  it("starts as waiting, with every figure still to be compared by eye", async () => {
    const { owner, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const [a, b] = tally.president.candidates.map((candidate: Json) => candidate.id);
    const id = await newForm(tally, collector, { rejected: null });
    for (const user of [owner, checker]) {
      const seen = await one(user, tally, id);
      expect(seen).toMatchObject({ status: "waiting", mine: false, myCorrection: false, reading: { state: "off", readAt: null }, counted: null, others: [], photosPublic: false, decisions: [] });
      expect(typeof seen.version).toBe("string");
      expect(seen.version).not.toBe("");
      expect(seen.comparison).toEqual([
        { field: a, typed: 120, standing: 120, read: null, state: "unclear" },
        { field: b, typed: 180, standing: 180, read: null, state: "unclear" },
        { field: "valid", typed: 300, standing: 300, read: null, state: "unclear" },
        { field: "rejected", typed: null, standing: null, read: null, state: "unclear" },
        { field: "cast", typed: 304, standing: 304, read: null, state: "unclear" },
      ]);
    }
  });

  it("without figures has nothing to compare and nothing that counts", async () => {
    const { owner, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    for (const kind of ["no_form", "access_refused", "not_opened"] as const) {
      const id = await sent(tally, collector, report(tally, "N2", kind));
      const seen = await one(checker, tally, id);
      expect(seen, kind).toMatchObject({ status: "waiting", reading: { state: "off", readAt: null }, comparison: [], counted: null });
      fails(await decide(owner, tally, id, "correct"), 400, "invalid");
      // There is no photo to compare, so nobody has to say that they looked.
      await decided(checker, tally, id, "confirm", { comparedByEye: undefined, reason: undefined });
      expect(await one(checker, tally, id), kind).toMatchObject({ status: "verified", counted: null, comparison: [] });
    }
  });
});

describe("who can decide what", () => {
  const allowed = (state: State, role: Role, action: Action): State | 403 | 409 => {
    if (role === "checker" && (action === "reject" || state !== "waiting" && state !== "rejected")) return 403;
    if (state === "rejected") return 409;
    if (state === "disputed" && action === "dispute") return 409;
    if ((state === "verified" || state === "repeated") && (action === "confirm" || action === "dispute")) return 409;
    return ({ confirm: "verified", correct: "waiting", dispute: "disputed", reject: "rejected" } as const)[action];
  };

  it.each(["waiting", "disputed", "verified", "repeated", "rejected"] as const)("from %s", async (state) => {
    const tally = await readyTally(crew, teamId);
    let id = await inState(tally, crew.collector, state);
    for (const role of ["owner", "manager", "checker"] as const) {
      for (const action of ACTIONS) {
        const hint = `${role} ${action} from ${state}`;
        const user = crew[role];
        const before = await one(user, tally, id);
        expect(before.status, hint).toBe(state);
        const res = await decide(user, tally, id, action);
        const after = await one(user, tally, id);
        const expected = allowed(state, role, action);
        if (typeof expected === "number") {
          expect(res.status, `${hint}: ${res.text}`).toBe(expected);
          expect(res.body.error.code, hint).toBe(expected === 403 ? "forbidden" : "conflict");
          expect(after, hint).toEqual(before);
          continue;
        }
        expect(res.status, `${hint}: ${res.text}`).toBe(201);
        expect(res.body, hint).toEqual({ status: expected, version: after.version });
        expect(after.version, hint).not.toBe(before.version);
        expect(after.status, hint).toBe(expected);
        expect(after.counted, hint).toEqual(expected === "verified" ? typed(tally) : null);
        expect(standing(after), hint).toEqual(action === "correct" ? corrected(tally) : typed(tally));
        expect(after.myCorrection, hint).toBe(action === "correct");
        expect(after.decisions, hint).toHaveLength(before.decisions.length + 1);
        expect(after.decisions.at(-1), hint).toMatchObject({ action, reason: "Compared with the form", at: expect.stringMatching(ISO) });
        id = await inState(tally, crew.collector, state);
      }
    }
  });

  it("nobody else, and nothing from elsewhere", async () => {
    const { owner, manager, collector, collector2, outsider } = crew;
    const tally = await readyTally(crew, teamId);
    const elsewhere = await readyTally(crew, teamId);
    const id = await newForm(tally, collector);
    const before = await one(owner, tally, id);
    for (const action of ACTIONS) {
      fails(await decide(collector2, tally, id, action, {}, owner), 403, "forbidden");
      fails(await decide(collector, tally, id, action, {}, owner), 403, "forbidden");
      fails(await decide(outsider, tally, id, action, {}, owner), 404, "not_found");
      fails(await decide(new User(), tally, id, action, {}, owner), 401, "unauthenticated");
      const body = decision(tally, action, before.version);
      fails(await manager.post(decisionsPath(elsewhere, id), body), 404, "not_found");
      fails(await manager.post(decisionsPath(tally, "nothing"), body), 404, "not_found");
      fails(await manager.post(decisionsPath(tally, id), body, { headers: { "X-Vhota": null } }), 403, "csrf");
    }
    expect(await one(owner, tally, id)).toEqual(before);
  });

  it("nobody decides about their own submission, whatever their role is now", async () => {
    const { owner, collector, collector2 } = crew;
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const own: Record<string, string> = {};
    for (const state of ["waiting", "disputed", "verified", "repeated"] as const) own[state] = await inState(tally, collector, state);
    const others = [await sendResult(tally, collector2, "S1", { stream: 1 }), await sendResult(tally, collector2, "S1", { stream: 2 })];

    const refusedEverywhere = async (role: string) => {
      for (const [state, id] of Object.entries(own)) {
        const before = await one(collector, tally, id);
        expect(before.mine).toBe(true);
        for (const action of ACTIONS) {
          const res = await decide(collector, tally, id, action);
          // In some states another rule stands in the way as well, and the contract does not say which one is told.
          const clear = state === "verified" || state === "repeated" ? action === "correct" || action === "reject" : state === "waiting" || action !== "dispute";
          expect(clear ? [403] : [403, 409], `${role} ${action} own ${state}: ${res.text}`).toContain(res.status);
        }
        expect(await one(collector, tally, id)).toEqual(before);
      }
    };
    for (const role of ["checker", "manager", "owner"]) {
      ok(await owner.patch(`/api/teams/${team}/members/${collector.id}`, { role }));
      await refusedEverywhere(role);
    }
    for (const id of others) expect((await one(collector, tally, id)).mine).toBe(false);
    await decided(collector, tally, others[0]!, "confirm");

    // Leaving and coming back does not make it someone else's.
    ok(await owner.delete(`/api/teams/${team}/members/${collector.id}`), 204);
    await addMember(owner, team, collector, "checker");
    await refusedEverywhere("checker who came back");
    await decided(collector, tally, others[1]!, "confirm");
  });

  it("losing the role while the request is under way stops it", async () => {
    const { owner, manager, collector } = crew;
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const id = await newForm(tally, collector);
    const before = await one(owner, tally, id);
    const body = utf8(JSON.stringify(decision(tally, "confirm", before.version)));
    const res = await stalled(manager, "POST", decisionsPath(tally, id), body, async () =>
      ok(await owner.patch(`/api/teams/${team}/members/${manager.id}`, { role: "collector" })));
    fails(res, 403, "forbidden");
    expect(await one(owner, tally, id)).toEqual(before);
  });
});

describe("two people at once", () => {
  it("only the first of two decisions is saved", async () => {
    const { owner, manager, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const pairs: [Action, Action][] = [["confirm", "confirm"], ["confirm", "correct"], ["correct", "correct"], ["dispute", "confirm"], ["reject", "confirm"], ["reject", "correct"]];
    for (const [first, second] of pairs) {
      const id = await newForm(tally, collector);
      const { version } = await one(owner, tally, id);
      const answers = await Promise.all([
        owner.post(decisionsPath(tally, id), decision(tally, first, version)),
        manager.post(decisionsPath(tally, id), decision(tally, second, version, second === "correct" ? figures(tally, 1, 2, 3, 4, 7) : {})),
      ]);
      const hint = `${first} and ${second}`;
      expect(answers.map((res) => res.status).sort(), hint).toEqual([201, 409]);
      const won = answers.findIndex((res) => res.status === 201);
      const seen = await one(owner, tally, id);
      expect(seen.decisions, hint).toHaveLength(1);
      expect(seen.decisions[0], hint).toMatchObject({ action: [first, second][won], by: { id: [owner, manager][won]!.id } });
      expect({ status: seen.status, version: seen.version }, hint).toEqual(answers[won]!.body);
    }
  });

  it("a decision pressed twice is saved once", async () => {
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, crew.collector);
    const { version } = await one(crew.owner, tally, id);
    const body = decision(tally, "confirm", version);
    const answers = await Promise.all([1, 2, 3].map(() => crew.owner.post(decisionsPath(tally, id), body)));
    expect(answers.map((res) => res.status).sort()).toEqual([201, 409, 409]);
    expect((await one(crew.owner, tally, id)).decisions).toHaveLength(1);
  });

  it("a decision about something that changed since is refused", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, collector);
    // Every decision here would be allowed from the state it meets, so only the version can stop it.
    const old = (await one(manager, tally, id)).version;
    await decided(checker, tally, id, "dispute");
    const disputed = await one(manager, tally, id);
    for (const action of ["confirm", "correct", "reject"] as const) {
      fails(await manager.post(decisionsPath(tally, id), decision(tally, action, old)), 409, "conflict");
    }
    fails(await manager.post(decisionsPath(tally, id), decision(tally, "confirm", "nonsense")), 409, "conflict");
    expect(await one(manager, tally, id)).toEqual(disputed);

    await decided(owner, tally, id, "correct");
    const waiting = await one(manager, tally, id);
    await decided(manager, tally, id, "confirm");
    const verified = await one(manager, tally, id);
    for (const version of [old, disputed.version, waiting.version]) {
      fails(await manager.post(decisionsPath(tally, id), decision(tally, "correct", version, figures(tally, 9, 9, 18, 0, 18))), 409, "conflict");
      fails(await manager.post(decisionsPath(tally, id), decision(tally, "reject", version)), 409, "conflict");
    }
    expect(await one(manager, tally, id)).toEqual(verified);
    expect(new Set([old, disputed.version, waiting.version, verified.version]).size).toBe(4);
  });
});

describe("what a decision must hold", () => {
  it("a known action, a version and a reason of 3 to 500 characters", async () => {
    const { owner, collector } = crew;
    const tally = await readyTally(crew, teamId);
    let id = await newForm(tally, collector);
    const before = await one(owner, tally, id);
    const bad = async (action: Action, change: object, hint: string) => {
      const res = await decide(owner, tally, id, action, change);
      expect(res.status, `${action} ${hint}: ${res.text}`).toBe(400);
      expect(res.body.error.code).toBe("invalid");
    };
    for (const action of [undefined, null, "", "approve", "Confirm", 1, ["confirm"]]) await bad("confirm", { action }, `action ${action}`);
    for (const version of [undefined, null, 5, {}]) await bad("confirm", { version }, `version ${version}`);
    for (const raw of ["", "null", "[]", "5", "{"]) fails(await owner.post(decisionsPath(tally, id), undefined, { raw }), 400, "invalid");
    for (const action of ["correct", "dispute", "reject"] as const) {
      for (const reason of [undefined, null, "", 500, "ab", "   ab   ", "x".repeat(501)]) await bad(action, { reason }, `reason ${reason}`);
    }
    for (const reason of [500, "ab", "x".repeat(501)]) await bad("confirm", { reason }, `reason ${reason}`);
    expect(await one(owner, tally, id)).toEqual(before);

    for (const action of ACTIONS) {
      for (const [reason, kept] of [["abc", "abc"], [`  ${"x".repeat(500)} `, "x".repeat(500)], [" a \n\t b ", "a b"]]) {
        await decided(owner, tally, id, action, { reason });
        expect((await one(owner, tally, id)).decisions[0].reason, action).toBe(kept);
        id = await newForm(tally, collector);
      }
    }
    await decided(owner, tally, id, "confirm", { reason: undefined });
  });

  it("that the figures were compared by eye, and nothing resolved that was not different", async () => {
    const { checker, manager, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, collector);
    const candidate = tally.president.candidates[0].id;
    for (const action of ["confirm", "correct"] as const) {
      for (const comparedByEye of [undefined, null, false, "true", 1]) {
        expect(fails(await decide(checker, tally, id, action, { comparedByEye }), 400, "invalid").field, `${action} ${comparedByEye}`).toBe("comparedByEye");
      }
      for (const resolved of [["valid"], [candidate], ["nothing"], "valid", [5]]) {
        expect(fails(await decide(checker, tally, id, action, { resolved }), 400, "invalid").field, `${action} ${resolved}`).toBe("resolved");
      }
    }
    expect((await one(checker, tally, id)).status).toBe("waiting");
    // Doubt and refusal need no comparison.
    await decided(checker, tally, id, "dispute", { comparedByEye: undefined });
    // The rule is the same for a manager who settles it, and for one who corrects it later.
    expect(fails(await decide(manager, tally, id, "confirm", { comparedByEye: false }), 400, "invalid").field).toBe("comparedByEye");
    await decided(manager, tally, id, "confirm", { resolved: [] });
    expect(fails(await decide(manager, tally, id, "correct", { comparedByEye: false }), 400, "invalid").field).toBe("comparedByEye");
    await decided(manager, tally, id, "reject", { comparedByEye: undefined });
  });

  it("in a correction, every figure under the rules of a submission", async () => {
    const { owner, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    let id = await newForm(tally, collector);
    const before = await one(checker, tally, id);
    const [a, b] = tally.president.candidates.map((candidate: Json) => candidate.id);
    const wrong = [-1, 1.5, 100_000_001, "5", true, [], {}];
    const cases: object[] = [
      ...wrong.map((n) => ({ votes: { [a]: n, [b]: 180 } })),
      { votes: { [a]: null, [b]: 180 } },
      { votes: { [a]: 121 } },
      { votes: { [a]: 121, [b]: 180, other: 1 } },
      { votes: votes(tally.mayor, 121, 180) },
      ...[undefined, null, [], [121, 180], {}, "votes"].map((value) => ({ votes: value })),
      ...["valid", "rejected", "cast"].flatMap((total) => [undefined, ...wrong].map((n) => ({ [total]: n }))),
      // Nothing is different from what the collector typed.
      typed(tally),
    ];
    for (const change of cases) {
      const res = await decide(checker, tally, id, "correct", change);
      expect(res.status, `${JSON.stringify(change)} (undefined: ${Object.keys(change)}): ${res.text}`).toBe(400);
      expect(res.body.error.code).toBe("invalid");
    }
    expect(await one(checker, tally, id)).toEqual(before);

    for (const good of [figures(tally, 0, 0, 0, 0, 0), figures(tally, 1e8, 1e8, 1e8, 1e8, 1e8), figures(tally, 120, 180, null, null, null)]) {
      await decided(checker, tally, id, "correct", good);
      expect(standing(await one(checker, tally, id))).toEqual(good);
      await decided(owner, tally, id, "confirm");
      expect((await one(checker, tally, id)).counted).toEqual(good);
      id = await newForm(tally, collector);
    }
  });

  it("the other actions ignore figures", async () => {
    const { owner, collector } = crew;
    const tally = await readyTally(crew, teamId);
    for (const action of ["confirm", "dispute", "reject"] as const) {
      for (const ignored of [figures(tally, 1, 2, 3, 4, 7), { votes: "x", valid: -1, rejected: {}, cast: 1.5 }]) {
        const id = await newForm(tally, collector);
        await decided(owner, tally, id, action, ignored);
        const seen = await one(owner, tally, id);
        expect(seen.counted).toEqual(action === "confirm" ? typed(tally) : null);
        expect(seen.decisions[0].changes).toEqual([]);
      }
    }
  });
});

describe("corrections", () => {
  it("are kept beside what the collector typed, one after another", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const [a, b] = tally.president.candidates.map((candidate: Json) => candidate.id);
    const id = await newForm(tally, collector);
    const start = await one(owner, tally, id);
    const steps: [User, User, object, Json[]][] = [
      [checker, manager, figures(tally, 121, 180, 301, 4, 305), [
        { field: a, from: 120, to: 121 }, { field: "valid", from: 300, to: 301 }, { field: "cast", from: 304, to: 305 },
      ]],
      // From here on the figures that stand are the corrected ones.
      [manager, owner, figures(tally, 121, 181, 302, null, 305), [
        { field: b, from: 180, to: 181 }, { field: "valid", from: 301, to: 302 }, { field: "rejected", from: 4, to: null },
      ]],
      // Back to what the collector typed, which is a change by now.
      [owner, checker, typed(tally), [
        { field: a, from: 121, to: 120 }, { field: b, from: 181, to: 180 }, { field: "valid", from: 302, to: 300 },
        { field: "rejected", from: null, to: 4 }, { field: "cast", from: 305, to: 304 },
      ]],
    ];
    for (const [i, [user, second, figuresNow, changes]] of steps.entries()) {
      await decided(user, tally, id, "correct", { ...figuresNow, reason: `Step ${i}` });
      const seen = await one(owner, tally, id);
      expect(seen).toMatchObject({ status: "waiting", counted: null });
      expect(standing(seen)).toEqual(figuresNow);
      expect(seen.decisions).toHaveLength(2 * i + 1);
      const last = seen.decisions.at(-1);
      expect(last).toMatchObject({ action: "correct", reason: `Step ${i}`, by: { id: user.id, displayName: user.displayName } });
      expect(byField(last.changes)).toEqual(byField(changes));
      for (const key of ["votes", "valid", "rejected", "cast"]) expect(seen[key], key).toEqual(start[key]);
      const read = (submission: Json) => submission.comparison.map(({ standing: _, ...rest }: Json) => rest);
      expect(read(seen)).toEqual(read(start));
      fails(await decide(owner, tally, id, "correct", figuresNow), 400, "invalid");
      await decided(second, tally, id, "confirm", { reason: `Confirmed ${i}` });
      expect((await one(owner, tally, id)).counted).toEqual(figuresNow);
      fails(await decide(owner, tally, id, "correct", figuresNow), 400, "invalid");
    }

    await decided(manager, tally, id, "reject", { reason: "Wrong station" });
    const end = await one(owner, tally, id);
    expect(end).toMatchObject({ status: "rejected", counted: null, votes: start.votes, valid: 300, rejected: 4, cast: 304 });
    expect(end.decisions.map((entry: Json) => entry.reason)).toEqual(["Step 0", "Confirmed 0", "Step 1", "Confirmed 1", "Step 2", "Confirmed 2", "Wrong station"]);
    expect(end.decisions.at(-1).changes).toEqual([]);
    const times = end.decisions.map((entry: Json) => entry.at);
    expect([...times].sort()).toEqual(times);
  });

  it("of a disputed result start from what was typed, and a total that was not shown is not zero", async () => {
    const { manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, collector, { rejected: null });
    const same = figures(tally, 120, 180, 300, null, 304);
    await decided(checker, tally, id, "dispute");
    fails(await decide(manager, tally, id, "correct", same), 400, "invalid");
    await decided(manager, tally, id, "correct", { ...same, rejected: 0 });
    await decided(checker, tally, id, "confirm");
    const seen = await one(manager, tally, id);
    expect(seen.counted).toEqual({ ...same, rejected: 0 });
    expect(seen.decisions.map((entry: Json) => entry.changes)).toEqual([[], [{ field: "rejected", from: null, to: 0 }], []]);
  });
});

describe("one verified result for each form", () => {
  it("a second one with other figures waits until the first is rejected", async () => {
    const { owner, manager, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const first = await sendResult(tally, collector, "N1");
    const second = await sendResult(tally, collector2, "N1", figures(tally, 130, 180, 310, 4, 314));
    const third = await sent(tally, collector, report(tally, "N1", "no_form"));
    await decided(checker, tally, first, "confirm");
    const before = await one(owner, tally, second);
    for (const user of [owner, checker]) fails(await decide(user, tally, second, "confirm"), 409, "conflict");
    fails(await decide(owner, tally, third, "confirm"), 409, "conflict");
    expect(await one(owner, tally, second)).toEqual(before);
    // The verified one is not in its own way, and doubting the second one is still possible.
    await decided(manager, tally, first, "correct");
    await decided(checker, tally, first, "confirm");
    await decided(checker, tally, second, "dispute");
    fails(await decide(manager, tally, second, "confirm"), 409, "conflict");
    // A correction does not help while the figures are still others.
    await decided(manager, tally, second, "correct", figures(tally, 131, 180, 311, 4, 315));
    for (const user of [owner, checker]) fails(await decide(user, tally, second, "confirm"), 409, "conflict");

    // Another stream, contest or station is another form.
    for (const [code, change] of [["N1", { stream: 2 }], ["N1", { contestId: tally.mayor.id, votes: votes(tally.mayor, 120, 180) }], ["N2", {}]] as const) {
      await decided(checker, tally, await sendResult(tally, collector, code, change), "confirm");
    }

    await decided(manager, tally, first, "reject");
    await decided(owner, tally, second, "confirm");
    fails(await decide(owner, tally, third, "confirm"), 409, "conflict");
    expect((await list(owner, tally)).progress).toMatchObject({ verified: 4, waiting: 1, disputed: 0 });
  });

  it("holds when two with other figures are verified at the same moment", async () => {
    const { owner, manager, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    for (const [stream, changed] of [false, true, false, true].entries()) {
      const ids = [await sendResult(tally, collector, "N1", { stream: stream + 1 }), await sendResult(tally, collector2, "N1", { stream: stream + 1, ...(changed ? {} : corrected(tally)) })];
      if (changed) await decided(checker, tally, ids[1]!, "correct");
      const versions = await Promise.all(ids.map(async (id) => (await one(owner, tally, id)).version));
      const answers = await Promise.all([
        owner.post(decisionsPath(tally, ids[0]!), decision(tally, "confirm", versions[0])),
        manager.post(decisionsPath(tally, ids[1]!), decision(tally, "confirm", versions[1])),
      ]);
      expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
      const seen = await Promise.all(ids.map((id) => one(owner, tally, id)));
      expect(seen.map((s) => s.status)).toEqual(answers.map((res) => (res.status === 201 ? "verified" : "waiting")));
      expect(seen.flatMap((s) => s.decisions).filter((entry) => entry.action === "confirm")).toHaveLength(1);
    }
  });

  it("does not apply to reports about a whole station", async () => {
    const { owner, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const ids = [
      await sent(tally, collector, report(tally, "N1", "not_opened")),
      await sent(tally, collector2, report(tally, "N1", "not_opened")),
      await sent(tally, collector, report(tally, "N1", "access_refused")),
      await sendResult(tally, collector, "N1"),
    ];
    for (const id of ids) await decided(checker, tally, id, "confirm");
    expect((await list(owner, tally)).progress).toMatchObject({ verified: 4, waiting: 0 });
  });
});

it("a checker is never shown who sent something or who decided", async () => {
  const { owner, manager, checker, collector, collector2 } = crew;
  const tally = await readyTally(crew, teamId);
  const id = await sendResult(tally, collector, "N1");
  const other = await sendResult(tally, collector2, "N1", { cast: 305 });
  const answers = [await askNext(checker, tally)];
  answers.push(await decide(checker, tally, id, "confirm"));
  // One refused because of what someone else decided, and one because of what someone else changed.
  answers.push(await decide(checker, tally, other, "confirm"));
  const { version } = await one(checker, tally, other);
  await decided(manager, tally, other, "dispute");
  await decided(owner, tally, id, "correct");
  answers.push(await checker.post(decisionsPath(tally, other), decision(tally, "confirm", version)));
  answers.push(await checker.get(submissionsPath(tally)), await checker.get(`${submissionsPath(tally)}/${id}`), await checker.get(`${submissionsPath(tally)}/${other}`));
  for (const res of answers) {
    for (const user of [owner, manager, checker, collector, collector2]) {
      expect(res.text).not.toContain(user.id);
      expect(res.text).not.toContain(user.username);
    }
  }

  const seen = await one(checker, tally, id);
  expect(seen).toMatchObject({ sentBy: null, mine: false });
  expect(seen.decisions.map((entry: Json) => [entry.action, entry.by])).toEqual([["confirm", null], ["correct", null]]);
  for (const user of [owner, manager]) {
    expect((await one(user, tally, id)).decisions.map((entry: Json) => entry.by)).toEqual([
      { id: checker.id, displayName: checker.displayName }, { id: owner.id, displayName: owner.displayName },
    ]);
  }
});
