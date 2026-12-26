/** Moving a tally between setup, practice, open and closed, what is locked in each, and practice data going away. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  assign, codes, createTally, type Crew, fails, importStations, LEVELS, ok, registerCrew, row, teamFor,
} from "./helpers";
import {
  collect, createContest, getPhoto, list, move, newId, one, preparedTally, putPhoto, readyStations, readyTally, refused, result, sealJson, sendResult, sent, stalled,
  type Status, submissionsPath, submit, TWO, upload, utf8,
} from "./collecting-helpers";

let crew: Crew;
let teamId: string;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
}, 60_000);

const statusOf = async (id: string) => ok(await crew.owner.get(`/api/tallies/${id}`)).tally.status;

describe("moves", () => {
  it("allows exactly the moves in the contract", async () => {
    const { id } = await preparedTally(crew, teamId);
    const steps: { at: Status; never: Status[]; next: Status }[] = [
      { at: "setup", never: ["setup", "closed"], next: "practice" },
      { at: "practice", never: ["practice", "closed"], next: "setup" },
      { at: "setup", never: [], next: "practice" },
      { at: "practice", never: [], next: "open" },
      { at: "open", never: ["open", "practice"], next: "setup" },
      { at: "setup", never: [], next: "open" },
      { at: "open", never: [], next: "closed" },
      { at: "closed", never: ["closed", "setup", "practice"], next: "open" },
    ];
    for (const { at, never, next } of steps) {
      expect(await statusOf(id)).toBe(at);
      for (const to of never) {
        fails(await move(crew.owner, id, at, to), 409, "conflict");
        expect(await statusOf(id), `${at} to ${to}`).toBe(at);
      }
      const { tally } = ok(await move(crew.owner, id, at, next));
      expect(tally).toMatchObject({ id, teamId, status: next, stationCount: 5, levels: LEVELS });
      expect(await statusOf(id)).toBe(next);
    }
  });

  it("refuses a move from a status the tally is not in, and words it does not know", async () => {
    const { id } = await preparedTally(crew, teamId);
    fails(await move(crew.owner, id, "practice", "open"), 409, "conflict");
    fails(await move(crew.owner, id, "closed", "open"), 409, "conflict");
    fails(await move(crew.owner, id, "open", "closed"), 409, "conflict");
    for (const [from, to] of [["setup", "finished"], ["draft", "open"], ["setup", "Open"], ["setup", undefined], [undefined, "open"], ["setup", null], ["setup", 1], ["setup", ["open"]]]) {
      fails(await move(crew.owner, id, from, to), 400, "invalid");
    }
    expect(await statusOf(id)).toBe("setup");
  });

  it("needs a station and a contest before leaving setup", async () => {
    const { id } = await createTally(crew.owner, teamId);
    const refuseBoth = async () => {
      for (const to of ["practice", "open"]) fails(await move(crew.owner, id, "setup", to), 409, "conflict");
    };
    await refuseBoth();
    const contest = await createContest(crew.owner, id, "President");
    await refuseBoth();
    ok(await importStations(crew.owner, id, [row(0, ["North", "Alpha"], "N1")]));
    ok(await crew.owner.delete(`/api/tallies/${id}/contests/${contest.id}`), 204);
    await refuseBoth();
    await createContest(crew.owner, id, "President");
    ok(await move(crew.owner, id, "setup", "open"));
  });

  it("goes from open back to setup only while no result has been sent", async () => {
    const tally = await readyTally(crew, teamId, "practice");
    // A practice result does not count, because leaving practice deletes it.
    await sendResult(tally, crew.collector);
    ok(await move(crew.owner, tally.id, "practice", "open"));
    ok(await move(crew.owner, tally.id, "open", "setup"));
    ok(await move(crew.owner, tally.id, "setup", "open"));
    await sendResult({ ...tally, round: "open" }, crew.collector);
    fails(await move(crew.owner, tally.id, "open", "setup"), 409, "conflict");
    ok(await move(crew.owner, tally.id, "open", "closed"));
    ok(await move(crew.owner, tally.id, "closed", "open"));
    fails(await move(crew.owner, tally.id, "open", "setup"), 409, "conflict");
  });

  it("lets only one of two moves made at once through", async () => {
    const { id } = await preparedTally(crew, teamId);
    const same = await Promise.all([move(crew.owner, id, "setup", "practice"), move(crew.owner, id, "setup", "practice")]);
    expect(same.map((res) => res.status).sort()).toEqual([200, 409]);
    const targets = ["setup", "open"];
    const different = await Promise.all(targets.map((to) => move(crew.owner, id, "practice", to)));
    expect(different.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await statusOf(id)).toBe(targets[different.findIndex((res) => res.status === 200)]);
  });
});

describe("what is locked outside setup", () => {
  it("locks stations and contests, and nothing else", async () => {
    const tally = await preparedTally(crew, teamId);
    const { id, president, station } = tally;
    const contests = `/api/tallies/${id}/contests`;
    const contestsBefore = ok(await crew.owner.get(contests));
    const other = [row(0, ["East", "Delta"], "E1")];

    let at: Status = "setup";
    for (const next of ["practice", "open", "closed"] as const) {
      ok(await move(crew.owner, id, at, next));
      at = next;
      for (const user of [crew.owner, crew.manager]) {
        fails(await importStations(user, id, other), 409, "conflict");
        fails(await importStations(user, id, other, { replace: true }), 409, "conflict");
        fails(await user.post(contests, { name: "Late", candidates: TWO }), 409, "conflict");
        fails(await user.put(`${contests}/${president.id}`, { name: "Changed", candidates: TWO }), 409, "conflict");
        fails(await user.delete(`${contests}/${president.id}`), 409, "conflict");
      }
      expect(ok(await importStations(crew.owner, id, other, { replace: true, dryRun: true }))).toEqual({ imported: 1, areas: 2, dryRun: true });
      expect(await codes(crew.owner, id)).toEqual(["N1", "N2", "N3", "S1", "S2"]);
      expect(ok(await crew.owner.get(contests))).toEqual(contestsBefore);

      expect(await assign(crew.manager, id, crew.collector.id, [station.N1!, station.S2!])).toBe(2);
      expect(ok(await crew.manager.post(`/api/tallies/${id}/assignments/remove`, { userId: crew.collector.id, all: true })).removed).toBe(2);
      const name = `Renamed while ${next}`;
      expect(ok(await crew.manager.patch(`/api/tallies/${id}`, { name })).tally).toMatchObject({ name, status: next });
    }
  });

  it("unlocks them again in setup", async () => {
    const { id, president } = await preparedTally(crew, teamId);
    ok(await move(crew.owner, id, "setup", "practice"));
    ok(await move(crew.owner, id, "practice", "setup"));
    ok(await crew.manager.put(`/api/tallies/${id}/contests/${president.id}`, { name: "Changed", candidates: TWO }));
    ok(await importStations(crew.manager, id, readyStations(), { replace: true }));
  });

  it("stops a change that was still arriving when setup ended", async () => {
    const late = [
      { path: "stations/import", body: { levels: LEVELS, replace: true, stations: [row(0, ["East", "Delta"], "E1")] } },
      { path: "contests", body: { name: "Late", candidates: TWO } },
    ];
    for (const { path, body } of late) {
      const { id } = await preparedTally(crew, teamId);
      const res = await stalled(crew.owner, "POST", `/api/tallies/${id}/${path}`, utf8(JSON.stringify(body)), async () => ok(await move(crew.owner, id, "setup", "open")));
      fails(res, 409, "conflict");
      expect(await codes(crew.owner, id)).not.toContain("E1");
      expect(ok(await crew.owner.get(`/api/tallies/${id}/contests`)).contests).toHaveLength(3);
    }
  });
});

describe("practice", () => {
  it.each(["setup", "open"] as const)("leaving it for %s deletes every practice result and photo", async (next) => {
    const tally = await readyTally(crew, teamId, "practice");
    const { collector, collector2, owner } = crew;
    const attached = await upload(tally, collector);
    const loose = await upload(tally, collector);
    const mine = await sent(tally, collector, result(tally, "N1", [attached]));
    const theirs = await sendResult(tally, collector2, "S1");
    expect((await list(owner, tally)).progress).toEqual({ stations: 5, reported: 2, verified: 0, repeated: 0, waiting: 2, disputed: 0 });
    ok(await getPhoto(tally, owner, attached));

    ok(await move(owner, tally.id, "practice", next));
    const gone = async () => {
      expect(await list(owner, tally)).toEqual({ submissions: [], nextCursor: null, progress: { stations: 5, reported: 0, verified: 0, repeated: 0, waiting: 0, disputed: 0 } });
      for (const id of [mine, theirs]) fails(await owner.get(`${submissionsPath(tally)}/${id}`), 404, "not_found");
      for (const id of [attached, loose]) fails(await getPhoto(tally, owner, id), 404, "not_found");
    };
    await gone();

    if (next === "setup") ok(await move(owner, tally.id, "setup", "open"));
    await gone();
    for (const user of [collector, collector2]) expect((await collect(user, tally)).sent).toEqual([]);

    // Neither photo can be used in the real count without being sent again.
    const open = { ...tally, round: "open" as const };
    for (const id of [attached, loose]) refused(await submit(open, collector, result(open, "N1", [id])), [400, 409]);
    ok(await putPhoto(open, collector, attached));
    await sent(open, collector, result(open, "N1", [attached]));
  });

  it("never lets a late practice result into the real count", async () => {
    const tally = await readyTally(crew, teamId, "practice");
    const { collector, owner } = crew;
    const content = result(tally, "N1", [await upload(tally, collector)]);
    const id = await sent(tally, collector, content);
    ok(await move(owner, tally.id, "practice", "open"));
    // Uploaded after the change, so only the round can be what is wrong with it.
    const photo = await upload(tally, collector);
    fails(await submit(tally, collector, { ...content, photos: [{ id: photo }] }), 409, "conflict");
    fails(await submit(tally, collector, content, id), 409, "conflict");
    expect((await list(owner, tally)).submissions).toEqual([]);
    await sent(tally, collector, { ...content, round: "open", photos: [{ id: photo }] });
  });

  it("refuses a practice result that was still arriving when practice ended", async () => {
    const tally = await readyTally(crew, teamId, "practice");
    const { collector, owner } = crew;
    const id = newId();
    const body = { id, sealed: await sealJson(tally, collector, id, result(tally, "N1", [await upload(tally, collector)])) };
    const res = await stalled(collector, "POST", submissionsPath(tally), utf8(JSON.stringify(body)), async () => ok(await move(owner, tally.id, "practice", "open")));
    fails(res, 409, "conflict");
    expect((await list(owner, tally)).submissions).toEqual([]);
  });
});

it("accepts results only for the round the tally is in, and never in setup or closed", async () => {
  const tally = await readyTally(crew, teamId, "practice");
  const { collector, owner } = crew;
  // No form means no photo, so the round is the only thing that can be refused.
  const attempt = (round: Status) =>
    submit(tally, collector, { round, stationCode: "N1", contestId: tally.president.id, stream: 1, kind: "no_form", photos: [] });
  const onlyAccepts = async (accepted: Status | null) => {
    for (const round of ["practice", "open"] as const) {
      if (round !== accepted) fails(await attempt(round), 409, "conflict");
    }
    for (const round of ["setup", "closed"] as const) fails(await attempt(round), 400, "invalid");
    if (accepted) ok(await attempt(accepted), 201);
  };
  await onlyAccepts("practice");
  ok(await move(owner, tally.id, "practice", "setup"));
  await onlyAccepts(null);
  ok(await move(owner, tally.id, "setup", "open"));
  await onlyAccepts("open");
  ok(await move(owner, tally.id, "open", "closed"));
  await onlyAccepts(null);
  ok(await move(owner, tally.id, "closed", "open"));
  await onlyAccepts("open");
});

it("closing and opening again keeps every real result and photo", async () => {
  const tally = await readyTally(crew, teamId);
  const { collector, owner } = crew;
  const photo = await upload(tally, collector);
  const id = await sent(tally, collector, result(tally, "N1", [photo]));
  const before = await one(owner, tally, id);
  for (const [from, to] of [["open", "closed"], ["closed", "open"]] as const) {
    ok(await move(owner, tally.id, from, to));
    expect(await one(owner, tally, id)).toEqual(before);
    expect((await getPhoto(tally, owner, photo)).status).toBe(200);
  }
});
