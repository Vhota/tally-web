/** The activity log: what is noted, what never is, and that anyone can check it. */
import { beforeAll, describe, expect, it } from "vitest";
import { addMember, createTally, createTeam, type Crew, fails, importStations, invite, type Json, ok, pause, registerCrew, sixStations, tallyBody, teamFor, User } from "./helpers";
import { createContest, move, newId, one, preparedTally, readyTally, result, sendBytes, sendResult, submit, TWO, upload } from "./collecting-helpers";
import { askCheck, askLog, decide, decided, decision, decisionsPath, entriesFrom, expectSoundLog, figures, ISO, logPath, newForm, next, wholeLog } from "./checking-helpers";

let crew: Crew;
beforeAll(async () => {
  crew = await registerCrew();
}, 60_000);

const actions = (entries: Json[]) => entries.map((entry) => entry.action);

describe("what is noted", () => {
  /** Exactly one entry, by this person, about this tally. */
  const noted = async (teamId: string, action: string, by: User, tallyId: string | null | undefined, work: () => Promise<unknown>) => {
    const entries = await entriesFrom(crew.owner, teamId, work);
    expect(actions(entries), action).toEqual([action]);
    const [entry] = entries;
    expect(Object.keys(entry).sort()).toEqual(["action", "at", "by", "detail", "hash", "person", "position", "previousHash", "tallyId"]);
    expect(entry.by, action).toEqual({ id: by.id, displayName: by.displayName });
    expect(entry.at).toMatch(ISO);
    expect(entry.detail !== null && typeof entry.detail === "object" && !Array.isArray(entry.detail), `${action} detail`).toBe(true);
    if (tallyId !== undefined) expect(entry.tallyId, action).toBe(tallyId);
  };

  it("one entry for every change to a team", async () => {
    const { owner, manager, collector, checker } = crew;
    const teamId = await createTeam(owner);
    const first = await wholeLog(owner, teamId);
    expect(first.map((entry) => [entry.action, entry.by.id, entry.tallyId])).toEqual([["team.create", owner.id, null]]);
    const member = (user: User) => `/api/teams/${teamId}/members/${user.id}`;

    // Letters outside ASCII, so that the hash is really taken over UTF-8.
    await noted(teamId, "team.rename", owner, null, async () => ok(await owner.patch(`/api/teams/${teamId}`, { name: "Équipe “Ñandú” 🗳" })));
    let made: Json;
    await noted(teamId, "invitation.create", owner, null, async () => (made = await invite(owner, teamId, "manager")));
    await noted(teamId, "member.join", manager, null, async () => ok(await manager.post("/api/invitations/accept", { token: made.token })));
    await noted(teamId, "invitation.create", manager, null, async () => (made = await invite(manager, teamId, "collector")));
    await noted(teamId, "invitation.cancel", manager, null, async () => ok(await manager.delete(`/api/teams/${teamId}/invitations/${made.invitation.id}`), 204));
    await addMember(owner, teamId, collector, "collector");
    await addMember(owner, teamId, checker, "checker");
    await noted(teamId, "member.role", owner, null, async () => ok(await owner.patch(member(collector), { role: "checker" })));
    await noted(teamId, "member.sign_out", manager, null, async () => ok(await manager.post(`${member(checker)}/sign-out`), 204));
    ok(await checker.post("/api/auth/login", { username: checker.username, password: checker.password }));
    await noted(teamId, "member.remove", manager, null, async () => ok(await manager.delete(member(collector)), 204));
    await noted(teamId, "member.remove", checker, null, async () => ok(await checker.delete(member(checker)), 204));

    const all = await expectSoundLog(owner, teamId);
    // Those who left are still named.
    expect(all.at(-1)!.by).toEqual({ id: checker.id, displayName: checker.displayName });
  });

  it("one entry for every change to a tally, and they outlive the tally", async () => {
    const { owner, manager, collector, checker } = crew;
    const teamId = await teamFor(crew);
    let id = "";
    let made: Json;
    const about = (action: string, by: User, work: () => Promise<unknown>) => noted(teamId, action, by, id, work);
    const [created] = await entriesFrom(owner, teamId, async () => (id = (await createTally(owner, teamId)).id));
    expect(created).toMatchObject({ action: "tally.create", tallyId: id, by: { id: owner.id } });

    await about("tally.edit", manager, async () => ok(await manager.patch(`/api/tallies/${id}`, { name: "Second round" })));
    await about("stations.import", manager, async () => ok(await importStations(manager, id, sixStations().map((s) => ({ ...s, streams: 100 })))));
    await about("contest.create", manager, async () => (made = await createContest(manager, id, "Mayor")));
    const contest = `/api/tallies/${id}/contests/${made.id}`;
    await about("contest.edit", owner, async () => ok(await owner.put(contest, { name: "Governor", areaId: null, candidates: TWO })));
    await about("contest.delete", owner, async () => ok(await owner.delete(contest), 204));
    const president = await createContest(owner, id, "President");
    const { areas } = ok(await owner.get(`/api/tallies/${id}/areas`));
    const assignments = `/api/tallies/${id}/assignments`;
    await about("assignment.add", manager, async () => ok(await manager.post(assignments, { userId: collector.id, areaId: areas[0].id })));
    await about("assignment.remove", owner, async () => ok(await owner.post(`${assignments}/remove`, { userId: collector.id, all: true })));
    ok(await owner.post(assignments, { userId: collector.id, areaId: areas[0].id }));

    // Whether a template belongs to its tally in the log is not settled.
    await noted(teamId, "template.publish", owner, undefined, async () =>
      (made = ok(await owner.post(`/api/tallies/${id}/template`, { name: "Stations", source: "Gazette", sourceDate: "2027-01-02" }), 201).template));
    await noted(teamId, "template.delete", manager, undefined, async () => ok(await manager.delete(`/api/templates/${made.id}`), 204));

    await about("tally.status", owner, async () => ok(await move(owner, id, "setup", "practice")));
    const { publicKey } = ok(await collector.get(`/api/tallies/${id}/collect`));
    const tally = { id, owner, publicKey, round: "practice", station: {}, president, mayor: null, ward: null } as const;
    let submission = "";
    await about("submission.receive", collector, async () => (submission = await newForm(tally, collector)));
    await about("submission.decide", checker, () => decided(checker, tally, submission, "dispute"));
    await about("submission.decide", manager, () => decided(manager, tally, submission, "correct"));
    // Deletes the practice result, but not what the log says about it.
    await about("tally.status", owner, async () => ok(await move(owner, id, "practice", "open")));

    const before = await wholeLog(owner, teamId);
    const own = await wholeLog(owner, teamId, id);
    expect(actions(own)).toEqual(expect.arrayContaining(["submission.receive", "submission.decide"]));
    await about("tally.delete", owner, async () => ok(await owner.delete(`/api/tallies/${id}`), 204));
    const after = await expectSoundLog(owner, teamId);
    expect(after.slice(0, -1)).toEqual(before);
    expect(await wholeLog(owner, teamId, id)).toEqual([...own, after.at(-1)]);
  });

  it("nothing for what was refused, repeated or changed nothing", async () => {
    const { owner, manager, collector, collector2, checker, outsider } = crew;
    const teamId = await teamFor(crew);
    const setup = await preparedTally(crew, teamId);
    const tally = await readyTally(crew, teamId);
    const team = `/api/teams/${teamId}`;
    const path = `/api/tallies/${tally.id}`;
    const { name } = ok(await owner.get(team)).team;
    const details = ok(await owner.get(path)).tally;
    const id = await sendResult(tally, collector, "N1");
    const twin = await sendResult(tally, collector2, "N1", { cast: 305 });
    const stale = (await one(owner, tally, id)).version;
    await decided(checker, tally, id, "confirm");
    const { invitation, token } = await invite(owner, teamId, "checker", { maxUses: 2 });
    const photo = await upload(tally, collector);

    const quiet: [string, () => Promise<{ status: number; text: string }>, number?][] = [
      ["the same team name", () => owner.patch(team, { name })],
      ["the same tally details", () => owner.patch(path, { name: details.name, country: details.country, electionDate: details.electionDate })],
      ["the same role", () => owner.patch(`${team}/members/${checker.id}`, { role: "checker" })],
      ["the same assignment", () => owner.post(`${path}/assignments`, { userId: collector.id, stationIds: [tally.station.N1] }), 200],
      ["removing no assignment", () => owner.post(`${path}/assignments/remove`, { userId: collector.id, stationIds: [tally.station.S2] }), 200],
      ["a dry run", () => importStations(owner, setup.id, sixStations(), { replace: true, dryRun: true }), 200],
      ["a repeated submission", () => submit(tally, collector, result(tally, "N1", [photo]), id), 200],
      ["a photo alone", async () => (await upload(tally, collector), { status: 200, text: "" })],
      ["asking what to check", async () => (await next(checker, tally), { status: 200, text: "" })],
      ["reading", () => owner.get(`${path}/submissions/${id}`), 200],

      ["a bad team name", () => owner.patch(team, { name: "" }), 400],
      ["a rename by a manager", () => manager.patch(team, { name: "Mine" }), 403],
      ["a rename by an outsider", () => outsider.patch(team, { name: "Mine" }), 404],
      ["the last owner leaving", () => owner.delete(`${team}/members/${owner.id}`), 409],
      ["joining twice", () => checker.post("/api/invitations/accept", { token }), 409],
      ["an invitation by a collector", () => collector.post(`${team}/invitations`, { role: "checker" }), 403],
      ["cancelling an unknown invitation", () => owner.delete(`${team}/invitations/nothing`), 404],
      ["cancelling as an outsider", () => outsider.delete(`${team}/invitations/${invitation.id}`), 404],
      ["signing out an owner", () => manager.post(`${team}/members/${owner.id}/sign-out`), 403],
      ["a tally by a manager", () => manager.post(`${team}/tallies`, tallyBody()), 403],
      ["a bad date", () => owner.patch(path, { electionDate: "2027-02-30" }), 400],
      ["a move from the wrong status", () => move(owner, tally.id, "setup", "practice"), 409],
      ["a move by a manager", () => move(manager, tally.id, "open", "closed"), 403],
      ["deleting a tally as a manager", () => manager.delete(path), 403],
      ["an import while open", () => importStations(owner, tally.id, sixStations(), { replace: true }), 409],
      ["an import without replace", () => importStations(owner, setup.id, sixStations()), 409],
      ["an import with bad rows", () => importStations(owner, setup.id, [{ ...sixStations()[0], name: "" }], { replace: true }), 422],
      ["a contest while open", () => owner.post(`${path}/contests`, { name: "Late", areaId: null, candidates: TWO }), 409],
      ["deleting a contest while open", () => owner.delete(`${path}/contests/${tally.mayor.id}`), 409],
      ["an unknown contest", () => owner.delete(`/api/tallies/${setup.id}/contests/nothing`), 404],
      ["an assignment to a checker", () => owner.post(`${path}/assignments`, { userId: checker.id, stationIds: [tally.station.N1] }), 400],
      ["a template by a manager", () => manager.post(`${path}/template`, { name: "T", source: "S", sourceDate: "2027-01-02" }), 403],
      ["a result for someone else's station", () => submit(tally, collector, result(tally, "S2", [photo])), 403],
      ["a result with a missing photo", () => submit(tally, collector, result(tally, "N1", [newId()])), 400],
      ["a stale decision", () => owner.post(decisionsPath(tally, id), decision(tally, "reject", stale)), 409],
      ["a decision without a reason", () => decide(owner, tally, id, "reject", { reason: null }), 400],
      ["a correction that changes nothing", () => decide(owner, tally, id, "correct", figures(tally, 120, 180, 300, 4, 304)), 400],
      ["a rejection by a checker", () => decide(checker, tally, twin, "reject"), 403],
      ["a second verified result", () => decide(owner, tally, twin, "confirm"), 409],
    ];
    for (const [label, work, status] of quiet) {
      const entries = await entriesFrom(owner, teamId, async () => {
        const res = await work();
        if (status !== undefined) expect(res.status, `${label}: ${res.text}`).toBe(status);
      });
      expect(actions(entries), label).toEqual([]);
    }

    // Of two decisions, or two copies of one submission, at the same moment only one is saved, so only one is noted.
    const { version } = await one(owner, tally, twin);
    expect(actions(await entriesFrom(owner, teamId, () =>
      Promise.all([owner, manager].map((user) => user.post(decisionsPath(tally, twin), decision(tally, "reject", version))))))).toEqual(["submission.decide"]);
    const again = newId();
    expect(actions(await entriesFrom(owner, teamId, () =>
      Promise.all([1, 2, 3].map(() => submit(tally, collector, result(tally, "N1", [photo]), again)))))).toEqual(["submission.receive"]);
  });

  it("never a figure or an invitation token", async () => {
    const { owner, manager, checker, collector, outsider } = crew;
    const teamId = await teamFor(crew);
    const tokens = [(await invite(owner, teamId, "checker")).token, (await invite(manager, teamId, "collector", { maxUses: 5 })).token];
    ok(await outsider.post("/api/invitations/accept", { token: tokens[0] }));
    const tally = await readyTally(crew, teamId);
    // Figures long enough not to turn up by chance.
    const sentFigures = [81234567, 72345678, 63456789, 54567891, 45678912];
    const newFigures = [81234568, 72345679, 63456781, 54567892, 45678913];
    const spread = ([a, b, valid, rejected, cast]: number[]) => figures(tally, a, b, valid, rejected, cast);
    const id = await newForm(tally, collector, spread(sentFigures));
    await decided(checker, tally, id, "confirm");
    await decided(manager, tally, id, "correct", spread(newFigures));
    await decided(manager, tally, id, "reject");

    const entries = await wholeLog(owner, teamId);
    expect(actions(entries).slice(-4)).toEqual(["submission.receive", "submission.decide", "submission.decide", "submission.decide"]);
    const text = JSON.stringify(entries);
    for (const secret of [...tokens, ...sentFigures, ...newFigures]) expect(text).not.toContain(String(secret));
  });
});

describe("the chain", () => {
  it("has no gaps after many changes at once, and is read page by page", async () => {
    const { owner, manager } = crew;
    const teamId = await teamFor(crew);
    const before = (await wholeLog(owner, teamId)).length;
    const changes = 54;
    // Checks run in between, because each of them links entries too.
    const answers = await Promise.all(
      Array.from({ length: changes }, async (_, i) => {
        if (i % 9 === 0) expect(ok(await askCheck(manager, teamId))).toMatchObject({ ok: true, brokenAt: null });
        return i % 3 === 0
          ? manager.post(`/api/teams/${teamId}/invitations`, { role: "checker" })
          : owner.patch(`/api/teams/${teamId}`, { name: `Name ${i} é` });
      }),
    );
    expect(answers.map((res) => res.status)).toEqual(answers.map((_, i) => (i % 3 === 0 ? 201 : 200)));
    const all = await expectSoundLog(owner, teamId);
    expect(all).toHaveLength(before + changes);

    const newest = [...all].reverse();
    const first = ok(await askLog(manager, teamId));
    expect(first.entries).toEqual(newest.slice(0, 50));
    expect(first.nextCursor).not.toBeNull();
    // An entry written while someone is reading does not shift the pages.
    ok(await owner.patch(`/api/teams/${teamId}`, { name: "In between" }));
    const read = [...first.entries];
    for (let cursor = first.nextCursor; cursor !== null; ) {
      const page = ok(await askLog(manager, teamId, `?limit=7&cursor=${encodeURIComponent(cursor)}`));
      expect(page.entries.length).toBeGreaterThan(0);
      expect(page.entries.length).toBeLessThanOrEqual(7);
      read.push(...page.entries);
      cursor = page.nextCursor;
    }
    expect(read).toEqual(newest);

    ok(await askCheck(owner, teamId));
    expect(ok(await askLog(owner, teamId, "?limit=1")).entries).toMatchObject([{ action: "team.rename", position: all.length + 1 }]);
    expect(ok(await askLog(owner, teamId, "?limit=100")).entries).toHaveLength(all.length + 1);
    for (const query of ["limit=0", "limit=101", "limit=x", "limit=1.5", "cursor=x"]) fails(await askLog(owner, teamId, `?${query}`), 400, "invalid");
  });

  it("is linked soon after a change, without anyone asking for a check", async () => {
    const { owner } = crew;
    const teamId = await createTeam(owner);
    let entry: Json;
    for (let i = 0; i < 40; i++) {
      [entry] = ok(await askLog(owner, teamId)).entries;
      expect(entry.action).toBe("team.create");
      if (entry.position !== null) break;
      expect([entry.previousHash, entry.hash]).toEqual([null, null]);
      await pause(50);
    }
    expect(entry).toMatchObject({ position: 1, previousHash: "0".repeat(64), hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });

  it("is separate for each team, and can be read for one tally", async () => {
    const { owner } = crew;
    const teamId = await createTeam(owner);
    const a = await createTally(owner, teamId);
    const b = await createTally(owner, teamId);
    ok(await owner.patch(`/api/tallies/${a.id}`, { name: "Renamed" }));
    const elsewhere = await createTeam(owner);
    const foreign = await createTally(owner, elsewhere);

    expect(actions(await expectSoundLog(owner, teamId))).toEqual(["team.create", "tally.create", "tally.create", "tally.edit"]);
    expect(actions(await expectSoundLog(owner, elsewhere))).toEqual(["team.create", "tally.create"]);
    const about = async (tallyId: string) => (await wholeLog(owner, teamId, tallyId)).map((entry) => [entry.action, entry.tallyId]);
    expect(await about(a.id)).toEqual([["tally.create", a.id], ["tally.edit", a.id]]);
    expect(await about(b.id)).toEqual([["tally.create", b.id]]);
    const page = ok(await askLog(owner, teamId, `?tallyId=${a.id}&limit=1`));
    const rest = ok(await askLog(owner, teamId, `?tallyId=${a.id}&limit=1&cursor=${encodeURIComponent(page.nextCursor)}`));
    expect(actions([...page.entries, ...rest.entries])).toEqual(["tally.edit", "tally.create"]);
    // Whether an unknown tally is an error is not settled, but another team's entries never show.
    expect((await askLog(owner, teamId, `?tallyId=${foreign.id}`)).body.entries ?? []).toEqual([]);
  });
});

it("only owners and managers can read it, and nobody can change it", async () => {
  const { owner, manager, collector, checker, outsider } = crew;
  const teamId = await teamFor(crew);
  const before = await wholeLog(owner, teamId);
  for (const ask of [askLog, askCheck]) {
    for (const user of [owner, manager]) ok(await ask(user, teamId));
    for (const user of [collector, checker]) fails(await ask(user, teamId), 403, "forbidden");
    fails(await ask(outsider, teamId), 404, "not_found");
    fails(await ask(owner, "nothing"), 404, "not_found");
    fails(await ask(new User(), teamId), 401, "unauthenticated");
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of [logPath(teamId), `${logPath(teamId)}/check`, `${logPath(teamId)}/1`]) {
      expect((await sendBytes(owner, method, path)).status, `${method} ${path}`).toBeGreaterThanOrEqual(400);
    }
  }
  expect(await wholeLog(owner, teamId)).toEqual(before);

  ok(await owner.patch(`/api/teams/${teamId}/members/${manager.id}`, { role: "checker" }));
  for (const ask of [askLog, askCheck]) fails(await ask(manager, teamId), 403, "forbidden");
  ok(await owner.delete(`/api/teams/${teamId}/members/${manager.id}`), 204);
  for (const ask of [askLog, askCheck]) fails(await ask(manager, teamId), 404, "not_found");
});
