/** Handing out submissions to check, and following how far the checking has come. */
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, type Crew, fails, later, MINUTE, ok, registerCrew, teamFor, User } from "./helpers";
import { list, move, one, readyTally, report, sendResult, sent } from "./collecting-helpers";
import { askNext, decide, decided, decisionsPath, decision, inState, newForm, next } from "./checking-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

const NOTHING = { submissionId: null, waiting: 0 };

describe("the next one to check", () => {
  it("is the oldest one waiting, and stays the same until it is decided", async () => {
    const { checker, collector, collector2, owner } = crew;
    const tally = await readyTally(crew, teamId);
    expect(await next(checker, tally)).toEqual(NOTHING);

    const first = await newForm(tally, collector);
    const second = await sent(tally, collector2, report(tally, "S1", "no_form"));
    const third = await newForm(tally, collector);
    const fourth = await newForm(tally, collector);
    for (let i = 0; i < 2; i++) expect(await next(checker, tally)).toEqual({ submissionId: first, waiting: 4 });

    await decided(checker, tally, first, "confirm");
    expect(await next(checker, tally)).toEqual({ submissionId: second, waiting: 3 });
    // Being kept for the checker does not stop the owner.
    await decided(owner, tally, second, "confirm");
    expect(await next(checker, tally)).toEqual({ submissionId: third, waiting: 2 });
    await decided(checker, tally, third, "dispute");
    expect(await next(checker, tally)).toEqual({ submissionId: fourth, waiting: 1 });
    await decided(owner, tally, fourth, "reject");
    // The disputed one is for a manager to settle and is not handed out again, not even to a manager.
    for (const user of [checker, crew.manager]) expect(await next(user, tally)).toEqual(NOTHING);
  });

  it("is a different one for each person, also when they ask at the same moment", async () => {
    const { owner, manager, checker, collector } = crew;
    const people = [owner, manager, checker];
    for (let round = 0; round < 3; round++) {
      const tally = await readyTally(crew, teamId);
      const ids = [await newForm(tally, collector), await newForm(tally, collector)];
      // Two for three people: everything is handed out once, and one person gets nothing.
      const given = (await Promise.all(people.map((user) => next(user, tally)))).map((body) => body.submissionId);
      expect(given.filter((id) => id !== null).sort()).toEqual([...ids].sort());
      expect(given.filter((id) => id === null)).toHaveLength(1);

      const late = await newForm(tally, collector);
      const again = (await Promise.all(people.map((user) => next(user, tally)))).map((body) => body.submissionId);
      expect(again).toEqual(given.map((id) => id ?? late));
    }
  });

  it("is the same one when one person asks several times at once", async () => {
    const tally = await readyTally(crew, teamId);
    const first = await newForm(tally, crew.collector);
    const second = await newForm(tally, crew.collector);
    const answers = await Promise.all([1, 2, 3, 4].map(() => next(crew.checker, tally)));
    expect(answers).toEqual(answers.map(() => ({ submissionId: first, waiting: 2 })));
    // Asking often did not take the other one away from everyone else.
    expect((await next(crew.manager, tally)).submissionId).toBe(second);
  });

  it("goes to someone else after 10 minutes", async () => {
    const { owner, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, collector);
    expect((await next(checker, tally)).submissionId).toBe(id);
    await later(9.5 * MINUTE, { owner, teamId }, async () => expect((await next(owner, tally)).submissionId).toBeNull());
    await later(10.5 * MINUTE, { owner, teamId }, async () => {
      expect((await next(owner, tally)).submissionId).toBe(id);
      expect((await next(checker, tally)).submissionId).toBeNull();
    });
  });

  it("is never one's own, whatever the role is now", async () => {
    const { owner, collector, collector2 } = crew;
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    await newForm(tally, collector);
    for (const role of ["checker", "manager", "owner"]) {
      ok(await owner.patch(`/api/teams/${team}/members/${collector.id}`, { role }));
      expect(await next(collector, tally), role).toEqual(NOTHING);
    }
    const other = await sendResult(tally, collector2, "S1");
    expect(await next(collector, tally)).toEqual({ submissionId: other, waiting: 1 });
    expect((await next(owner, tally)).submissionId, "the collector's own is still there for the others").not.toBe(other);
  });

  it("is only for those who check", async () => {
    const { owner, collector, outsider } = crew;
    const tally = await readyTally(crew, teamId);
    const id = await newForm(tally, collector);
    fails(await askNext(crew.collector2, tally), 403, "forbidden");
    fails(await askNext(outsider, tally), 404, "not_found");
    fails(await askNext(owner, { id: "nothing" }), 404, "not_found");
    fails(await askNext(new User(), tally), 401, "unauthenticated");
    fails(await crew.checker.post(`/api/tallies/${tally.id}/checks/next`, {}, { headers: { "X-Vhota": null } }), 403, "csrf");
    // None of those kept it from the checker.
    expect(await next(crew.checker, tally)).toEqual({ submissionId: id, waiting: 1 });

    const team = await teamFor(crew);
    const other = await readyTally(crew, team);
    ok(await owner.delete(`/api/teams/${team}/members/${crew.checker.id}`), 204);
    fails(await askNext(crew.checker, other), 404, "not_found");
    await addMember(owner, team, crew.checker, "checker");
    expect(await next(crew.checker, other)).toEqual(NOTHING);
  });
});

describe("the list", () => {
  it("shows and filters by status, together with the other filters, and counts every status", async () => {
    const { owner, checker, collector, collector2 } = crew;
    const tally = await readyTally(crew, teamId);
    const counts = (verified: number, repeated: number, waiting: number, disputed: number, reported = 3) => ({ stations: 5, reported, verified, repeated, waiting, disputed });
    expect((await list(checker, tally)).progress).toEqual(counts(0, 0, 0, 0, 0));

    const plain = await inState(tally, collector, "waiting");
    const flagged = await newForm(tally, collector, { cast: 305 });
    const south = await sendResult(tally, collector2, "S1");
    const verified = await inState(tally, collector, "verified");
    const disputed = await inState(tally, collector, "disputed");
    const rejected = await inState(tally, collector, "rejected");

    const [counted, repeated] = [await sendResult(tally, collector, "N2"), await sendResult(tally, collector, "N2")];
    await decided(checker, tally, counted, "confirm");
    await decided(checker, tally, repeated, "confirm", {}, "repeated");

    const all = (await list(checker, tally)).submissions;
    expect(all.map((entry: any) => [entry.id, entry.status])).toEqual([
      [repeated, "repeated"], [counted, "verified"], [rejected, "rejected"], [disputed, "disputed"], [verified, "verified"], [south, "waiting"], [flagged, "waiting"], [plain, "waiting"],
    ]);

    const expected: [string, string[]][] = [
      ["status=waiting", [south, flagged, plain]],
      ["status=verified", [counted, verified]],
      ["status=repeated", [repeated]],
      ["status=disputed", [disputed]],
      ["status=rejected", [rejected]],
      ["status=waiting&flagged=1", [flagged]],
      [`status=waiting&stationId=${tally.station.S1}`, [south]],
      [`status=verified&stationId=${tally.station.S1}`, []],
      [`status=waiting&flagged=1&stationId=${tally.station.S1}`, []],
    ];
    for (const [query, ids] of expected) {
      const body = await list(checker, tally, `?${query}`);
      expect(body.submissions.map((entry: any) => entry.id), query).toEqual(ids);
      expect(body.progress, query).toEqual(counts(2, 1, 3, 1));
    }

    const page = await list(owner, tally, "?status=waiting&limit=2");
    const rest = await list(owner, tally, `?status=waiting&limit=2&cursor=${encodeURIComponent(page.nextCursor)}`);
    expect([...page.submissions, ...rest.submissions].map((entry: any) => entry.id)).toEqual([south, flagged, plain]);
    expect(rest.nextCursor).toBeNull();

    for (const word of ["done", "", "Waiting", "waiting,verified"]) {
      fails(await owner.get(`/api/tallies/${tally.id}/submissions?status=${word}`), 400, "invalid");
    }

    await decided(owner, tally, disputed, "correct");
    await decided(owner, tally, verified, "reject");
    expect((await list(owner, tally)).progress).toEqual(counts(1, 1, 4, 0));
    await decided(checker, tally, disputed, "confirm");
    expect((await list(owner, tally)).progress).toEqual(counts(2, 1, 3, 0));
  });
});

describe("rounds", () => {
  it.each(["open", "setup"] as const)("practice results are checked like real ones and are gone after moving to %s", async (to) => {
    const { owner, checker, collector } = crew;
    const tally = await readyTally(crew, teamId, "practice");
    const verified = await sendResult(tally, collector, "N1");
    const waiting = await sendResult(tally, collector, "N2");
    expect(await next(checker, tally)).toEqual({ submissionId: verified, waiting: 2 });
    await decided(checker, tally, verified, "correct");
    await decided(owner, tally, verified, "confirm");
    expect(await next(checker, tally)).toEqual({ submissionId: waiting, waiting: 1 });
    const { version } = await one(checker, tally, waiting);

    ok(await move(owner, tally.id, "practice", to));
    expect(await list(owner, tally)).toEqual({
      submissions: [], nextCursor: null, progress: { stations: 5, reported: 0, verified: 0, repeated: 0, waiting: 0, disputed: 0 },
    });
    for (const id of [verified, waiting]) fails(await owner.get(`/api/tallies/${tally.id}/submissions/${id}`), 404, "not_found");
    fails(await checker.post(decisionsPath(tally, waiting), decision(tally, "confirm", version)), 404, "not_found");
    if (to === "setup") return;

    expect(await next(checker, tally)).toEqual(NOTHING);
    // The verified practice result does not stand in the way of the real one for the same form.
    const real = await sendResult({ ...tally, round: "open" }, collector, "N1");
    expect(await next(checker, tally)).toEqual({ submissionId: real, waiting: 1 });
    await decided(checker, tally, real, "confirm");
  });

  it("checking goes on after the tally has closed", async () => {
    const { owner, manager, checker, collector } = crew;
    const tally = await readyTally(crew, teamId);
    const ids = [await newForm(tally, collector), await newForm(tally, collector), await newForm(tally, collector)];
    ok(await move(owner, tally.id, "open", "closed"));
    expect(await next(checker, tally)).toEqual({ submissionId: ids[0], waiting: 3 });
    await decided(checker, tally, ids[0]!, "confirm");
    await decided(checker, tally, ids[1]!, "dispute");
    await decided(manager, tally, ids[1]!, "correct");
    await decided(owner, tally, ids[1]!, "confirm");
    await decided(manager, tally, ids[0]!, "reject");
    ok(await decide(checker, tally, ids[2]!, "correct"), 201);
    await decided(owner, tally, ids[2]!, "confirm");
    expect((await list(owner, tally)).progress).toEqual({ stations: 5, reported: 1, verified: 2, repeated: 0, waiting: 0, disputed: 0 });
  });
});
