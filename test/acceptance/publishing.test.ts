/** Who can make results public, and who can take them down. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  Client, createTally, type Crew, fails, importStations, type Json, LEVELS, ok, pause, registerCrew, row, teamFor, User,
} from "./helpers";
import { createContest, move, refused, stalled, utf8 } from "./collecting-helpers";
import { decided, entriesFrom, expectSoundLog, ISO } from "./checking-helpers";
import {
  addresses, eventually, makeOperator, type OpenTally, openTally, outside, publicPath, publish, read, type Sent, sendForm, suspend, verifiedForm, visibility,
} from "./public-helpers";

let crew: Crew;
let teamId: string;
let operator: User;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  operator = await makeOperator("operator-one");
}, 60_000);

const REASON = "This page copies an official one";
const small = (round: "practice" | "open" = "open", team = teamId) =>
  openTally(crew, team, LEVELS, [row(0, ["North", "Alpha"], "N1"), row(1, ["North", "Alpha"], "N2")], [{ name: "President" }], round);
/** With one verified result, so that there is something to hide. */
async function withResult(): Promise<{ tally: OpenTally; form: Sent; paths: string[] }> {
  const tally = await small();
  const form = await verifiedForm(tally, crew.collector, "N1", 1, [10, 20, 30, 0, 30]);
  return { tally, form, paths: addresses(tally.id, tally.station.N1!, form.photo, tally.president.id) };
}
const seenBy = async (user: User, id: string): Promise<Json> => ok(await user.get(`/api/tallies/${id}`)).tally;
const results = (id: string) => read(publicPath(id, "/results"));
const report = (id: string, reason: unknown, by = new Client()) => by.post(publicPath(id, "/reports"), { reason });

describe("publishing", () => {
  it("is for owners who say that they checked the law", async () => {
    const { owner, manager, checker, collector, outsider } = crew;
    const tally = await small();
    for (const user of [manager, checker, collector]) fails(await visibility(user, tally.id, "public"), 403, "forbidden");
    fails(await visibility(outsider, tally.id, "public"), 404, "not_found");
    fails(await visibility(new Client(), tally.id, "public"), 401, "unauthenticated");
    fails(await visibility(owner, "nothing", "public"), 404, "not_found");
    const good = { visibility: "public", checkedLaw: true };
    fails(await owner.post(`/api/tallies/${tally.id}/visibility`, good, { headers: { "X-Vhota": null } }), 403, "csrf");
    fails(await owner.post(`/api/tallies/${tally.id}/visibility`, good, { headers: { Origin: "https://news.example" } }), 403, "csrf");
    for (const checkedLaw of [null, false, "true", 1]) {
      expect(fails(await visibility(owner, tally.id, "public", checkedLaw), 400, "invalid").field, `${checkedLaw}`).toBe("checkedLaw");
    }
    for (const word of [undefined, null, "", "Public", "open", true, ["public"]]) fails(await visibility(owner, tally.id, word), 400, "invalid");
    expect(await seenBy(owner, tally.id)).toMatchObject({ visibility: "private", suspended: null });

    await publish(tally);
    expect(await seenBy(collector, tally.id)).toMatchObject({ visibility: "public", suspended: null });
    expect(ok(await results(tally.id)).tally.id).toBe(tally.id);
    for (const user of [manager, checker, collector]) fails(await visibility(user, tally.id, "private"), 403, "forbidden");
    // Hiding results is always lawful, so it asks for nothing.
    expect(ok(await visibility(owner, tally.id, "private", undefined)).tally.visibility).toBe("private");
  });

  it("is only possible while collecting or after closing, so practice is never shown", async () => {
    const { owner } = crew;
    const { id } = await createTally(owner, teamId);
    const refusedNow = async () => {
      fails(await visibility(owner, id, "public"), 409, "conflict");
      ok(await visibility(owner, id, "private"));
      expect((await seenBy(owner, id)).visibility).toBe("private");
    };
    const go = async (from: string, to: string) => ok(await move(owner, id, from, to)).tally;
    await refusedNow();
    ok(await importStations(owner, id, [row(0, ["North", "Alpha"], "N1")]));
    await createContest(owner, id, "President");
    await go("setup", "practice");
    await refusedNow();
    expect((await go("practice", "open")).visibility).toBe("private");
    await publish({ id, owner });
    expect((await go("open", "closed")).visibility).toBe("public");
    expect((await go("closed", "open")).visibility).toBe("public");
    expect((await go("open", "setup")).visibility).toBe("private");
    await refusedNow();
    // It stays private in the next rounds until the owner publishes it again.
    await go("setup", "practice");
    await refusedNow();
    fails(await results(id), 404, "not_found");
    await go("practice", "open");
    expect((await go("open", "closed")).visibility).toBe("private");
    expect((await publish({ id, owner })).status).toBe("closed");
  });

  it("never meets a tally that goes back to setup at the same moment", async () => {
    for (let i = 0; i < 3; i++) {
      const tally = await small();
      const [published, moved] = await Promise.all([visibility(crew.owner, tally.id, "public"), move(crew.owner, tally.id, "open", "setup")]);
      refused(published, [200, 409]);
      ok(moved);
      expect(await seenBy(crew.owner, tally.id)).toMatchObject({ status: "setup", visibility: "private" });
    }
  });

  it("stops when the owner loses that role while the request is under way", async () => {
    const { owner, manager } = crew;
    const team = await teamFor(crew);
    const tally = await small("open", team);
    ok(await owner.patch(`/api/teams/${team}/members/${manager.id}`, { role: "owner" }));
    const body = utf8(JSON.stringify({ visibility: "public", checkedLaw: true }));
    const res = await stalled(manager, "POST", `/api/tallies/${tally.id}/visibility`, body, async () =>
      ok(await owner.patch(`/api/teams/${team}/members/${manager.id}`, { role: "manager" })));
    fails(res, 403, "forbidden");
    expect((await seenBy(owner, tally.id)).visibility).toBe("private");
  });
});

describe("what is not public", () => {
  it("looks the same whether it is private, suspended, deleted or was never there", async () => {
    const { owner, manager, collector } = crew;
    const never = await withResult();
    const taken = await withResult();
    const suspended = await withResult();
    const both = await withResult();
    const deleted = await withResult();
    await publish(taken.tally);
    ok(await visibility(owner, taken.tally.id, "private"));
    await publish(suspended.tally);
    ok(await suspend(operator, suspended.tally.id, true, REASON));
    ok(await suspend(operator, both.tally.id, true, REASON));
    // Publishing must not be a way around the operator, whatever it answers.
    refused(await visibility(owner, both.tally.id, "public"), [200, 409]);
    await publish(deleted.tally);
    ok(await owner.delete(`/api/tallies/${deleted.tally.id}`), 204);
    const practice = await small("practice");

    const { tally, form } = never;
    const unknown = addresses("nothing", tally.station.N1!, form.photo, tally.president.id);
    const hidden = {
      never: never.paths, taken: taken.paths, suspended: suspended.paths, both: both.paths, deleted: deleted.paths,
      practice: addresses(practice.id, practice.station.N1!, form.photo, practice.president.id),
    };
    for (const [i, path] of unknown.entries()) {
      const nothing = await read(path);
      fails(nothing, 404, "not_found");
      for (const paths of Object.values(hidden)) expect(outside(await read(paths[i]!)), paths[i]).toEqual(outside(nothing));
    }
    // Being signed in, even as the owner or an operator, opens nothing here.
    for (const user of [owner, manager, collector, operator]) {
      for (const { tally } of [never, suspended]) fails(await user.get(publicPath(tally.id, "/results")), 404, "not_found");
    }
    for (const reason of [REASON, "short"]) {
      const nothing = await report("nothing", reason);
      if (reason === REASON) fails(nothing, 404, "not_found");
      for (const { tally } of [never, taken, suspended, both, deleted]) expect(outside(await report(tally.id, reason))).toEqual(outside(nothing));
    }
  }, 30_000);

  it("disappears within seconds after people have seen it", async () => {
    const { owner } = crew;
    const [hidden, suspended] = [await withResult(), await withResult()];
    const reset = await small();
    for (const tally of [hidden.tally, suspended.tally, reset]) await publish(tally);
    // Some of the addresses are wrong on purpose, and are refused also while the tally is public.
    const watched = [...hidden.paths, ...suspended.paths, publicPath(reset.id, "/results"), publicPath(reset.id, "/feed")];
    const before = await Promise.all(watched.map((path) => read(path)));
    expect(before.filter((res) => res.status === 200)).toHaveLength(20);
    ok(await visibility(owner, hidden.tally.id, "private"));
    ok(await suspend(operator, suspended.tally.id, true, REASON));
    ok(await move(owner, reset.id, "open", "setup"));
    await Promise.all(watched.map((path) => eventually(path, (res) => res.status === 404)));
  }, 30_000);
});

describe("suspension", () => {
  it("hides the page, tells the team why, and lets the team go on", async () => {
    const { owner, manager, checker, collector } = crew;
    const { tally } = await withResult();
    await publish(tally);
    ok(await suspend(operator, tally.id, true, `  ${REASON} `));
    for (const user of [owner, manager, checker, collector]) expect(await seenBy(user, tally.id)).toMatchObject({ visibility: "public", suspended: REASON });
    const listed = ok(await owner.get(`/api/teams/${teamId}`)).tallies.find((entry: Json) => entry.id === tally.id);
    expect(listed).toMatchObject({ visibility: "public", suspended: REASON });
    const { id } = await sendForm(tally, collector, "N2", 1, [1, 2, 3, 0, 3]);
    await decided(checker, tally, id, "confirm");
    ok(await move(owner, tally.id, "open", "closed"));

    // Nobody has read the page yet, so the first answer is a fresh one.
    ok(await suspend(operator, tally.id, false));
    expect(await seenBy(owner, tally.id)).toMatchObject({ visibility: "public", suspended: null });
    expect(ok(await results(tally.id)).totals).toMatchObject({ forms: 2, cast: 33 });
  });

  it("needs a reason of 10 to 500 characters, and a tally that exists", async () => {
    const tally = await small();
    for (const reason of [undefined, null, "", 5, "x".repeat(9), `   ${"x".repeat(9)}   `, "x".repeat(501)]) {
      fails(await suspend(operator, tally.id, true, reason), 400, "invalid");
    }
    for (const word of [undefined, null, "true", 1]) fails(await suspend(operator, tally.id, word, REASON), 400, "invalid");
    fails(await suspend(operator, "nothing", true, REASON), 404, "not_found");
    fails(await operator.post(`/api/operator/tallies/${tally.id}/suspension`, { suspended: true, reason: REASON }, { headers: { "X-Vhota": null } }), 403, "csrf");
    expect((await seenBy(crew.owner, tally.id)).suspended).toBeNull();
    for (const reason of ["x".repeat(10), "x".repeat(500)]) {
      ok(await suspend(operator, tally.id, true, reason));
      expect(await seenBy(crew.owner, tally.id)).toMatchObject({ visibility: "private", suspended: reason });
    }
  });
});

describe("reports", () => {
  it("reach the operators, newest first, without anything about the sender", async () => {
    const team = ok(await crew.owner.get(`/api/teams/${teamId}`)).team;
    const tally = await small();
    const { name } = await publish(tally);
    const texts = ["x".repeat(10), "y".repeat(1000), "The figures of N1 are made up"];
    const senders = [new Client(), new Client(), crew.outsider];
    for (const [i, reason] of texts.entries()) {
      expect(ok(await report(tally.id, reason, senders[i]), 201)).toEqual({});
      await pause(3);
    }
    for (const reason of [undefined, null, 5, "", "x".repeat(9), `  ${"x".repeat(9)}  `, "x".repeat(1001)]) {
      fails(await report(tally.id, reason), 400, "invalid");
    }
    const sender = new Client();
    for (const headers of [{ "X-Vhota": null }, { Origin: "https://news.example" }] as Record<string, string | null>[]) {
      fails(await sender.post(publicPath(tally.id, "/reports"), { reason: REASON }, { headers }), 403, "csrf");
    }

    const all = await operator.get("/api/operator/reports");
    const found = ok(all).reports.filter((entry: Json) => entry.tally.id === tally.id);
    expect(found.map((entry: Json) => entry.reason)).toEqual([...texts].reverse());
    for (const entry of found) {
      expect(Object.keys(entry).sort()).toEqual(["at", "id", "reason", "tally"]);
      expect(entry.tally).toEqual({ id: tally.id, name, team: team.name, visibility: "public", suspended: null });
      expect(entry.at).toMatch(ISO);
    }
    for (const { address } of senders) expect(all.text).not.toContain(address);
    for (const secret of [crew.outsider.id, crew.outsider.username]) expect(all.text).not.toContain(secret);

    // The same list in pages, and what is refused.
    const ids = ok(all).reports.map((entry: Json) => entry.id);
    const first = ok(await operator.get("/api/operator/reports?limit=2"));
    expect(first.reports.map((entry: Json) => entry.id)).toEqual(ids.slice(0, 2));
    const second = ok(await operator.get(`/api/operator/reports?limit=100&cursor=${encodeURIComponent(first.nextCursor)}`));
    expect(second.reports.map((entry: Json) => entry.id)).toEqual(ids.slice(2));
    expect(second.nextCursor).toBeNull();
    for (const limit of ["0", "101", "x"]) fails(await operator.get(`/api/operator/reports?limit=${limit}`), 400, "invalid");

    const gone = `/api/operator/reports/${found[0].id}`;
    ok(await operator.delete(gone), 204);
    fails(await operator.delete(gone), 404, "not_found");
    expect(ok(await operator.get("/api/operator/reports")).reports.map((entry: Json) => entry.id)).toEqual(ids.filter((id: string) => id !== found[0].id));
  });

  it("are limited to 5 an hour for one address, over all tallies", async () => {
    const tallies = [await small(), await small()];
    for (const tally of tallies) await publish(tally);
    const sender = new Client();
    for (let i = 0; i < 5; i++) ok(await report(tallies[i % 2]!.id, REASON, sender), 201);
    fails(await report(tallies[0]!.id, REASON, sender), 429, "too_many_attempts");
    fails(await report(tallies[1]!.id, REASON, sender), 429, "too_many_attempts");
    ok(await report(tallies[0]!.id, REASON), 201);
  });
});

describe("operators", () => {
  it("are only the accounts in the settings, and nobody else learns that the addresses exist", async () => {
    const { owner, manager, outsider } = crew;
    const second = await makeOperator("operator-two");
    const tally = await small();
    await publish(tally);
    ok(await report(tally.id, REASON), 201);
    const { id } = ok(await second.get("/api/operator/reports")).reports[0];
    for (const user of [operator, second]) expect(ok(await user.get("/api/me"))).toMatchObject({ user: { id: user.id }, operator: true });
    for (const user of [owner, manager, outsider]) {
      expect(ok(await user.get("/api/me")).operator).toBe(false);
      fails(await user.get("/api/operator/reports"), 404, "not_found");
      fails(await user.delete(`/api/operator/reports/${id}`), 404, "not_found");
      fails(await suspend(user, tally.id, true, REASON), 404, "not_found");
    }
    const nobody = new Client();
    fails(await nobody.get("/api/operator/reports"), 401, "unauthenticated");
    fails(await nobody.delete(`/api/operator/reports/${id}`), 401, "unauthenticated");
    fails(await suspend(nobody, tally.id, true, REASON), 401, "unauthenticated");
    expect((await seenBy(owner, tally.id)).suspended).toBeNull();
    ok(await second.delete(`/api/operator/reports/${id}`), 204);
  });

  it("see no more of a team than anyone else, and cannot publish", async () => {
    const { tally } = await withResult();
    ok(await suspend(operator, tally.id, true, REASON));
    for (const path of [`/api/tallies/${tally.id}`, `/api/tallies/${tally.id}/submissions`, `/api/teams/${teamId}`, `/api/teams/${teamId}/log`]) {
      fails(await operator.get(path), 404, "not_found");
    }
    fails(await visibility(operator, tally.id, "public"), 404, "not_found");
  });
});

it("the log tells every change of what is public, and nothing that was refused or changed nothing", async () => {
  const { owner, manager } = crew;
  const team = await teamFor(crew);
  const tally = await small("open", team);
  const entries = await entriesFrom(owner, team, async () => {
    ok(await visibility(owner, tally.id, "private"));
    fails(await visibility(owner, tally.id, "public", false), 400, "invalid");
    fails(await visibility(manager, tally.id, "public"), 403, "forbidden");
    await publish(tally);
    await publish(tally);
    fails(await suspend(operator, tally.id, true, "short"), 400, "invalid");
    ok(await suspend(operator, tally.id, true, REASON));
    ok(await suspend(operator, tally.id, false));
    ok(await visibility(owner, tally.id, "private"));
    ok(await visibility(owner, tally.id, "private"));
  });
  expect(entries.map((entry) => [entry.action, entry.tallyId])).toEqual([
    ["tally.visibility", tally.id], ["tally.suspend", tally.id], ["tally.suspend", tally.id], ["tally.visibility", tally.id],
  ]);
  expect(entries[0].detail).toEqual({ visibility: "public" });
  expect(entries[1].detail).toEqual({ suspended: true, reason: REASON });
  expect(entries[2].detail).toMatchObject({ suspended: false });
  expect(entries[3].detail).toEqual({ visibility: "private" });
  expect(entries[0].by).toEqual({ id: owner.id, displayName: owner.displayName });
  await expectSoundLog(owner, team);
});
