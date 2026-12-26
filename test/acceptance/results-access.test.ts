/** Who may see and do what with results, what the list and one result look like, and signing people out. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, assign, Client, createTally, createTeam, type Crew, fails, type Json, ok, pause, registerCrew, teamFor, User,
} from "./helpers";
import {
  getPhoto, jpeg, list, move, newId, one, photoPath, preparedTally, putPhoto, type Ready, readyTally, report, result, sealFor, sealJson, sendBytes, sendResult, sent, stalled,
  submissionsPath, submit, upload, utf8, votes,
} from "./collecting-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

const login = async (user: User) => ok(await user.post("/api/auth/login", { username: user.username, password: user.password }));

describe("role by role", () => {
  type Name = keyof Crew;
  const everyone: Name[] = ["owner", "manager", "collector", "checker"];

  /** Tries as everyone who may not, then as everyone who may. */
  async function onlyFor(allowed: Name[], attempt: (user: User) => Promise<{ status: number; body: Json; text: string; headers: Headers }>, success = 200) {
    const nobody = new User();
    nobody.id = "nobody";
    fails(await attempt(nobody), 401, "unauthenticated");
    fails(await attempt(crew.outsider), 404, "not_found");
    for (const name of everyone.filter((name) => !allowed.includes(name))) fails(await attempt(crew[name]), 403, "forbidden");
    for (const name of allowed) ok(await attempt(crew[name]), success);
  }

  it("only an owner changes the status", async () => {
    const { id } = await preparedTally(crew, teamId);
    const unchanged = async () => expect(ok(await crew.owner.get(`/api/tallies/${id}`)).tally.status).toBe("setup");
    for (const user of [crew.manager, crew.collector, crew.checker]) fails(await move(user, id, "setup", "open"), 403, "forbidden");
    fails(await move(crew.outsider, id, "setup", "open"), 404, "not_found");
    await unchanged();
    await onlyFor(["owner"], (user) => move(user, id, "setup", "open"));
  });

  it("only a collector gets a phone's copy, uploads photos and sends results", async () => {
    const tally = await readyTally(crew, teamId);
    // Everything is sealed for the person who sends it, so a refusal can only be about who they are.
    await onlyFor(["collector", "collector2"], (user) => user.get(`/api/tallies/${tally.id}/collect`));
    await onlyFor(["collector", "collector2"], (user) => putPhoto(tally, user, newId()));
    await onlyFor(["collector", "collector2"], (user) => submit(tally, user, report(tally, "N1", "no_form")), 201);
    expect((await list(crew.owner, tally)).submissions).toHaveLength(2);
  });

  it("only owners, managers and checkers see results and photos, so not even the collector who sent them", async () => {
    const tally = await readyTally(crew, teamId);
    const photo = await upload(tally, crew.collector);
    const id = await sent(tally, crew.collector, result(tally, "N1", [photo]));
    const team: Name[] = ["owner", "manager", "checker"];
    await onlyFor(team, (user) => user.get(submissionsPath(tally)));
    await onlyFor(team, (user) => user.get(`${submissionsPath(tally)}/${id}`));
    await onlyFor(team, (user) => getPhoto(tally, user, photo));
  });

  it("answers 404 for a tally, result or photo that is not there, or is in another tally", async () => {
    const tally = await readyTally(crew, teamId);
    const other = await readyTally(crew, teamId);
    const photo = await upload(tally, crew.collector);
    const id = await sent(tally, crew.collector, result(tally, "N1", [photo]));
    const { owner, collector } = crew;
    for (const wrong of [id, newId()]) fails(await owner.get(`${submissionsPath(other)}/${wrong}`), 404, "not_found");
    for (const wrong of [photo, newId()]) fails(await getPhoto(other, owner, wrong), 404, "not_found");
    const nowhere = { ...tally, id: "nothing" };
    fails(await owner.get(submissionsPath(nowhere)), 404, "not_found");
    fails(await move(owner, nowhere.id, "setup", "open"), 404, "not_found");
    fails(await collector.get(`/api/tallies/${nowhere.id}/collect`), 404, "not_found");
    fails(await putPhoto(nowhere, collector, newId()), 404, "not_found");
    fails(await submit(nowhere, collector, report(tally, "N1", "no_form")), 404, "not_found");
  });
});

describe("losing access before or while sending", () => {
  it("stops a result whose sender has lost the station, the role or the membership", async () => {
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const { owner, collector } = crew;
    const members = `/api/teams/${team}/members/${collector.id}`;
    const content = result(tally, "N1", [await upload(tally, collector)]);
    const id = newId();

    ok(await owner.post(`/api/tallies/${tally.id}/assignments/remove`, { userId: collector.id, stationIds: [tally.station.N1] }));
    fails(await submit(tally, collector, content, id), 403, "forbidden");

    ok(await owner.patch(members, { role: "checker" }));
    fails(await submit(tally, collector, content, id), 403, "forbidden");
    fails(await putPhoto(tally, collector, newId()), 403, "forbidden");

    // The role alone is not enough, because the assignments went with it.
    ok(await owner.patch(members, { role: "collector" }));
    fails(await submit(tally, collector, content, id), 403, "forbidden");

    ok(await owner.delete(members), 204);
    fails(await submit(tally, collector, content, id), 404, "not_found");
    fails(await putPhoto(tally, collector, newId()), 404, "not_found");
    fails(await collector.get(`/api/tallies/${tally.id}/collect`), 404, "not_found");
    expect((await list(owner, tally)).submissions).toEqual([]);

    await addMember(owner, team, collector, "collector");
    await assign(owner, tally.id, collector.id, [tally.station.N1!]);
    ok(await submit(tally, collector, content, id), 201);
  });

  it("stops what was still arriving when access was taken away", async () => {
    const { owner, collector } = crew;
    const cases: [string, number, (team: string, tally: Ready) => Promise<unknown>][] = [
      ["the station", 403, async (_, tally) => ok(await owner.post(`/api/tallies/${tally.id}/assignments/remove`, { userId: collector.id, all: true }))],
      ["the role", 403, async (team) => ok(await owner.patch(`/api/teams/${team}/members/${collector.id}`, { role: "checker" }))],
      ["the membership", 404, async (team) => ok(await owner.delete(`/api/teams/${team}/members/${collector.id}`), 204)],
    ];
    for (const [what, status, take] of cases) {
      const team = await createTeam(owner);
      await addMember(owner, team, collector, "collector");
      await addMember(owner, team, crew.collector2, "collector");
      const tally = await readyTally(crew, team);
      const id = newId();
      const body = utf8(JSON.stringify({ id, sealed: await sealJson(tally, collector, id, report(tally, "N1", "no_form")) }));
      const res = await stalled(collector, "POST", submissionsPath(tally), body, () => take(team, tally));
      expect(res.status, what).toBe(status);
      expect((await list(owner, tally)).submissions, what).toEqual([]);
    }
  });

  it("stops a photo that was still arriving when its sender was removed", async () => {
    const team = await teamFor(crew);
    const tally = await readyTally(crew, team);
    const { owner, collector } = crew;
    const id = newId();
    const sealed = await sealFor(tally, collector, id, jpeg());
    const res = await stalled(
      collector, "PUT", photoPath(tally, id), sealed,
      async () => ok(await owner.delete(`/api/teams/${team}/members/${collector.id}`), 204),
      "application/octet-stream",
    );
    fails(res, 404, "not_found");
    fails(await getPhoto(tally, owner, id), 404, "not_found");
  });
});

describe("what the team sees", () => {
  it("shows an entry in the list and all of one result, without the sender for a checker", async () => {
    const tally = await readyTally(crew, teamId);
    const { owner, manager, checker, collector } = crew;
    const { president, station } = tally;
    const photos = [await upload(tally, collector), await upload(tally, collector)];
    const id = newId();
    const content = result(tally, "N1", photos, { note: "Agent signed twice", capturedAt: "2027-05-12T19:03:00.000Z", cast: 305, stream: 2 });
    const { receivedAt } = ok(await submit(tally, collector, content, id), 201);
    const entry = {
      id,
      kind: "result",
      station: { id: station.N1, code: "N1", name: "School N1" },
      contest: { id: president.id, name: "President" },
      stream: 2,
      flags: ["totals_do_not_add_up"],
      sentBy: { id: collector.id, displayName: collector.displayName },
      receivedAt,
      status: "waiting",
    };
    const whole = {
      ...entry,
      station: { ...entry.station, registeredVoters: 100_000, areaPath: ["North", "Alpha"] },
      votes: president.candidates.map((c: Json, i: number) => ({ candidateId: c.id, name: c.name, party: c.party, votes: [120, 180][i] })),
      valid: 300,
      rejected: 4,
      cast: 305,
      note: "Agent signed twice",
      capturedAt: "2027-05-12T19:03:00.000Z",
      distance: null,
      mine: false,
      myCorrection: false,
      reading: { state: "off", readAt: null },
      comparison: [[president.candidates[0].id, 120], [president.candidates[1].id, 180], ["valid", 300], ["rejected", 4], ["cast", 305]]
        .map(([field, typed]) => ({ field, typed, standing: typed, read: null, state: "unclear" })),
      counted: null,
      others: [],
      photosPublic: false,
      decisions: [],
      version: expect.any(String),
    };
    for (const user of [owner, manager, checker]) {
      const sentBy = user === checker ? null : entry.sentBy;
      expect(await list(user, tally)).toEqual({ submissions: [{ ...entry, sentBy }], nextCursor: null, progress: { stations: 5, reported: 1, verified: 0, repeated: 0, waiting: 1, disputed: 0 } });
      const { photos: shown, ...rest } = await one(user, tally, id);
      expect(rest).toEqual({ ...whole, sentBy });
      expect(shown).toHaveLength(2);
      expect(shown).toEqual(expect.arrayContaining(photos.map((photo) => ({ id: photo }))));
    }
    const seen = JSON.stringify([await list(checker, tally), await one(checker, tally, id)]);
    for (const trace of [collector.id, collector.username, collector.displayName]) expect(seen).not.toContain(trace);
  });

  it("shows a report about a whole station without a contest or figures", async () => {
    const tally = await readyTally(crew, teamId);
    const id = await sent(tally, crew.collector, report(tally, "N2", "not_opened"));
    const { submissions } = await list(crew.owner, tally);
    expect(submissions).toEqual([expect.objectContaining({ id, kind: "not_opened", contest: null, stream: null })]);
    expect(await one(crew.owner, tally, id)).toMatchObject({ contest: null, stream: null, votes: [], valid: null, rejected: null, cast: null, note: null, capturedAt: null, photos: [] });
  });

  it("lists votes in ballot order, whatever order they were sent in", async () => {
    const { owner, collector } = crew;
    const names = ["Zed", "Adam", "Mia", "Bo", "Yaw", "Cate", "Noor", "Dan", "Xola", "Eve", "Lin", "Femi"];
    const prepared = await preparedTally(crew, teamId);
    const contest = ok(await owner.put(`/api/tallies/${prepared.id}/contests/${prepared.president.id}`, { name: "President", candidates: names.map((name) => ({ name })) })).contest;
    await assign(owner, prepared.id, collector.id, [prepared.station.N1!]);
    ok(await move(owner, prepared.id, "setup", "open"));
    const { publicKey } = ok(await collector.get(`/api/tallies/${prepared.id}/collect`));
    const tally: Ready = { ...prepared, president: contest, publicKey, round: "open" };
    const figures = Object.fromEntries(Object.entries(votes(contest, ...names.map((_, i) => i))).reverse());
    const id = await sendResult(tally, collector, "N1", { contestId: contest.id, votes: figures, valid: 66, cast: 70 });
    const saved = await one(owner, tally, id);
    expect(saved.votes.map((v: Json) => [v.name, v.votes])).toEqual(names.map((name, i) => [name, i]));
    expect(saved.flags).toEqual([]);
  });

  it("counts the stations and those with a result, whatever is filtered", async () => {
    const { id } = await createTally(crew.owner, teamId);
    expect(await list(crew.owner, { id })).toEqual({ submissions: [], nextCursor: null, progress: { stations: 0, reported: 0, verified: 0, repeated: 0, waiting: 0, disputed: 0 } });

    const tally = await readyTally(crew, teamId);
    const progress = async (query = "") => (await list(crew.checker, tally, query)).progress;
    expect(await progress()).toEqual({ stations: 5, reported: 0, verified: 0, repeated: 0, waiting: 0, disputed: 0 });
    await sendResult(tally, crew.collector, "N1");
    await sendResult(tally, crew.collector2, "N1", { stream: 2 });
    expect(await progress()).toEqual({ stations: 5, reported: 1, verified: 0, repeated: 0, waiting: 2, disputed: 0 });
    await sent(tally, crew.collector, report(tally, "N2", "access_refused"));
    for (const query of ["", "?limit=1", "?flagged=1", `?stationId=${tally.station.S2}`]) expect(await progress(query), query).toEqual({ stations: 5, reported: 2, verified: 0, repeated: 0, waiting: 3, disputed: 0 });
  });

  it("filters by flag and by station", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, collector2, owner } = crew;
    const ids = async (query: string) => (await list(owner, tally, query)).submissions.map((s: Json) => s.id).sort();
    const quiet = await sendResult(tally, collector, "N2");
    const wrong = await sendResult(tally, collector, "N3", { cast: 1 });
    const first = await sendResult(tally, collector, "N1");
    expect(await ids("?flagged=1")).toEqual([wrong]);
    // The second result makes the first one flagged too, so it has to appear now.
    const second = await sendResult(tally, collector2, "N1");
    expect(await ids("?flagged=1")).toEqual([wrong, first, second].sort());
    expect(await ids("")).toEqual([quiet, wrong, first, second].sort());
    expect(await ids(`?stationId=${tally.station.N1}`)).toEqual([first, second].sort());
    expect(await ids(`?stationId=${tally.station.N2}`)).toEqual([quiet]);
    expect(await ids(`?stationId=${tally.station.N2}&flagged=1`)).toEqual([]);
    expect(await ids(`?stationId=${tally.station.S2}`)).toEqual([]);

    // Pages of a filtered list still hold everything that matches.
    const paged: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const body: Json = await list(owner, tally, `?flagged=1&limit=1${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      paged.push(...body.submissions.map((s: Json) => s.id));
      cursor = body.nextCursor;
      if (cursor === null) break;
    }
    expect(paged.sort()).toEqual([wrong, first, second].sort());
  });

  it("pages from the newest to the oldest, without repeats or gaps", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, owner } = crew;
    const send = (stream: number) => sent(tally, collector, report(tally, "N1", "no_form", { stream }));
    const order: string[] = [];
    for (let stream = 1; stream <= 3; stream++) {
      order.unshift(await send(stream));
      await pause(5);
    }
    // These may well share a time, which must not confuse the pages.
    const burst = await Promise.all([4, 5, 6, 7].map(send));

    const seen: Json[] = [];
    let cursor: string | null = null;
    let pages = 0;
    let newcomer = "";
    do {
      const page: Json = await list(owner, tally, `?limit=2${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`);
      expect(page.submissions.length).toBeGreaterThan(0);
      expect(page.submissions.length).toBeLessThanOrEqual(2);
      seen.push(...page.submissions);
      cursor = page.nextCursor;
      // Someone sends another one while the pages are being read.
      if (++pages === 1) newcomer = await send(8);
    } while (cursor !== null && pages < 10);
    expect(pages).toBe(4);
    const ids = seen.map((s) => s.id);
    expect(ids.slice(0, 4).sort()).toEqual([...burst].sort());
    expect(ids.slice(4)).toEqual(order);
    const times = seen.map((s) => s.receivedAt);
    expect(times).toEqual([...times].sort().reverse());
    expect((await list(owner, tally, "?limit=1")).submissions[0].id).toBe(newcomer);
  });

  it("has pages of 1 to 100, and 50 unless asked", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, owner } = crew;
    // One result for each of 51 streams, a few at a time.
    for (let from = 1; from <= 51; from += 10) {
      const streams = Array.from({ length: Math.min(10, 52 - from) }, (_, i) => from + i);
      await Promise.all(streams.map((stream) => sent(tally, collector, report(tally, "N1", "no_form", { stream }))));
    }
    const first = await list(owner, tally);
    expect(first.submissions).toHaveLength(50);
    const rest = await list(owner, tally, `?cursor=${encodeURIComponent(first.nextCursor)}`);
    expect(rest.submissions).toHaveLength(1);
    expect(rest.nextCursor).toBeNull();
    expect((await list(owner, tally, "?limit=1")).submissions).toHaveLength(1);
    for (const limit of [51, 100]) {
      const all = await list(owner, tally, `?limit=${limit}`);
      expect(all.submissions).toHaveLength(51);
      expect(all.nextCursor).toBeNull();
    }
    for (const limit of ["0", "101", "-1", "1.5", "x"]) fails(await owner.get(`${submissionsPath(tally)}?limit=${limit}`), 400, "invalid");
  }, 60_000);
});

describe("signing someone out", () => {
  const path = (team: string, user: User) => `/api/teams/${team}/members/${user.id}/sign-out`;

  it("ends every session of that person and nothing else", async () => {
    const { collector, collector2, manager } = crew;
    const phone = await collector.signInElsewhere();
    ok(await phone.get("/api/me"));
    ok(await manager.post(path(teamId, collector)), 204);
    for (const client of [collector, phone]) fails(await client.get("/api/me"), 401, "unauthenticated");
    for (const user of [manager, collector2]) ok(await user.get("/api/me"));

    // They are still in the team and can sign in again.
    await login(collector);
    expect(ok(await collector.get("/api/me")).teams).toContainEqual(expect.objectContaining({ id: teamId, role: "collector" }));
  });

  it("is for owners, and for managers only with collectors and checkers", async () => {
    const team = await teamFor(crew);
    const { owner, manager, collector, collector2, checker, outsider } = crew;
    const nobody = new Client();
    fails(await nobody.post(path(team, collector)), 401, "unauthenticated");
    for (const target of [owner, manager, collector2, checker]) fails(await collector.post(path(team, target)), 403, "forbidden");
    for (const target of [owner, manager, collector]) fails(await checker.post(path(team, target)), 403, "forbidden");
    fails(await outsider.post(path(team, collector)), 404, "not_found");
    fails(await manager.post(path(team, owner)), 403, "forbidden");
    fails(await owner.post(path(team, collector), undefined, { headers: { "X-Vhota": null } }), 403, "csrf");
    // Someone outside the team cannot be signed out by it.
    for (const user of [owner, manager]) fails(await user.post(path(team, outsider)), 404, "not_found");
    fails(await owner.post(`/api/teams/${team}/members/nobody/sign-out`), 404, "not_found");

    // Two managers: neither may sign the other out.
    ok(await owner.patch(`/api/teams/${team}/members/${collector2.id}`, { role: "manager" }));
    fails(await manager.post(path(team, collector2)), 403, "forbidden");
    for (const user of [owner, manager, collector, collector2, checker, outsider]) ok(await user.get("/api/me"));

    ok(await manager.post(path(team, checker)), 204);
    fails(await checker.get("/api/me"), 401, "unauthenticated");
    // An owner may sign out a manager and another owner.
    ok(await owner.patch(`/api/teams/${team}/members/${collector2.id}`, { role: "owner" }));
    for (const target of [manager, collector2]) {
      ok(await owner.post(path(team, target)), 204);
      fails(await target.get("/api/me"), 401, "unauthenticated");
    }
    for (const user of [checker, manager, collector2]) await login(user);
  });
});

it("a phone that was signed out can still send its result after signing in again", async () => {
  const tally = await readyTally(crew, teamId);
  const { collector, owner } = crew;
  const photo = newId();
  const sealedPhoto = await sealFor(tally, collector, photo, jpeg());
  const id = newId();
  const sealed = await sealJson(tally, collector, id, result(tally, "N1", [photo]));
  const send = () => collector.post(submissionsPath(tally), { id, sealed });
  const sendPhoto = () => sendBytes(collector, "PUT", photoPath(tally, photo), sealedPhoto);

  ok(await owner.post(`/api/teams/${teamId}/members/${collector.id}/sign-out`), 204);
  fails(await sendPhoto(), 401, "unauthenticated");
  fails(await send(), 401, "unauthenticated");
  await login(collector);
  ok(await sendPhoto());
  ok(await send(), 201);
  expect((await list(owner, tally)).submissions).toHaveLength(1);
});
