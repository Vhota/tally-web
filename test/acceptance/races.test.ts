/** What happens when access is taken away while a request is still arriving. Each case was a real hole. */
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, codes, COOKIE, createTally, createTeam, type Crew, fails, importStations, LEVELS, ok, ORIGIN, register, registerCrew, row, tallyWithStations, teamFor, type User,
} from "./helpers";

let crew: Crew;
beforeAll(async () => {
  crew = await registerCrew();
}, 60_000);

/** Starts a request, runs `meanwhile`, and only then sends the body. */
async function stalled(user: User, method: string, path: string, body: unknown, meanwhile: () => Promise<unknown>) {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const answer = (exports as any).default.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: { "X-Vhota": "1", "Content-Type": "application/json", Cookie: `${COOKIE}=${user.cookie}`, "CF-Connecting-IP": user.address },
      body: readable,
    }),
  ) as Promise<Response>;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const writer = writable.getWriter();
  await writer.write(bytes.slice(0, 1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await meanwhile();
  await writer.write(bytes.slice(1));
  await writer.close();
  const response = await answer;
  await response.text();
  return response.status;
}

describe("losing a role while a request is arriving", () => {
  it("a demoted owner cannot make themselves an owner again", async () => {
    const teamId = await createTeam(crew.owner);
    await addMember(crew.owner, teamId, crew.manager, "owner");
    const path = `/api/teams/${teamId}/members/${crew.manager.id}`;
    expect(await stalled(crew.manager, "PATCH", path, { role: "owner" }, () => crew.owner.patch(path, { role: "checker" }))).toBe(403);
    const { members } = ok(await crew.owner.get(`/api/teams/${teamId}/members`));
    expect(members.find((m: any) => m.userId === crew.manager.id).role).toBe("checker");
  });

  it("a removed manager cannot create an invitation, import stations or edit a tally", async () => {
    const attempts = [
      { method: "POST", path: (team: string) => `/api/teams/${team}/invitations`, body: { role: "collector" } },
      { method: "POST", path: (_: string, tally: string) => `/api/tallies/${tally}/stations/import`, body: { levels: LEVELS, replace: true, stations: [row(0, ["X", "Y"], "BAD")] } },
      { method: "PATCH", path: (_: string, tally: string) => `/api/tallies/${tally}`, body: { name: "Taken over" } },
      { method: "POST", path: (_: string, tally: string) => `/api/tallies/${tally}/contests`, body: { name: "Fake", candidates: [{ name: "A" }] } },
    ];
    for (const attempt of attempts) {
      const teamId = await createTeam(crew.owner);
      await addMember(crew.owner, teamId, crew.manager, "manager");
      const tally = await tallyWithStations(crew.owner, teamId);
      const path = attempt.path(teamId, tally);
      const status = await stalled(crew.manager, attempt.method, path, attempt.body, () => crew.owner.delete(`/api/teams/${teamId}/members/${crew.manager.id}`));
      expect(status, path).toBe(404);
      expect(ok(await crew.owner.get(`/api/teams/${teamId}/invitations`)).invitations).toEqual([]);
      expect(await codes(crew.owner, tally)).not.toContain("BAD");
      expect(ok(await crew.owner.get(`/api/tallies/${tally}/contests`)).contests).toEqual([]);
      expect(ok(await crew.owner.get(`/api/tallies/${tally}`)).tally.name).not.toBe("Taken over");
    }
  });

  it("removing a person cancels the links they may have kept, but a collector leaving does not", async () => {
    const teamId = await teamFor(crew);
    const open = async () => ok(await crew.owner.get(`/api/teams/${teamId}/invitations`)).invitations.length;
    ok(await crew.owner.post(`/api/teams/${teamId}/invitations`, { role: "collector", maxUses: 50 }), 201);
    ok(await crew.collector.delete(`/api/teams/${teamId}/members/${crew.collector.id}`), 204);
    expect(await open()).toBe(1);
    ok(await crew.owner.delete(`/api/teams/${teamId}/members/${crew.collector2.id}`), 204);
    expect(await open()).toBe(0);
  });
});

describe("accounts under attack", () => {
  it("no session opened with the old password survives a recovery", async () => {
    for (const delay of [0, 40, 90]) {
      const user = await register("victim");
      const thief = user.otherBrowser();
      const login = thief.post("/api/auth/login", { username: user.username, password: user.password });
      await new Promise((resolve) => setTimeout(resolve, delay));
      const recovered = await user.post("/api/auth/recover", { username: user.username, recoveryCode: user.recoveryCode, newPassword: "an entirely new one" });
      await login;
      ok(recovered);
      fails(await thief.get("/api/me"), 401, "unauthenticated");
      ok(await user.get("/api/me"));
    }
  });

  it("a new recovery code needs the password and replaces the old code", async () => {
    const user = await register("renew");
    fails(await user.post("/api/auth/recovery-code", { password: "not the password" }), 401, "bad_credentials");
    const { recoveryCode } = ok(await user.post("/api/auth/recovery-code", { password: user.password }));
    const other = user.otherBrowser();
    const attempt = (code: string) => other.post("/api/auth/recover", { username: user.username, recoveryCode: code, newPassword: "an entirely new one" });
    fails(await attempt(user.recoveryCode), 401, "bad_credentials");
    ok(await attempt(recoveryCode));
  });

  it("changing address inside one IPv6 network does not avoid the limit", async () => {
    const user = await register("sixer");
    const thief = user.otherBrowser();
    let last = 0;
    for (let i = 1; i <= 12; i++) {
      thief.address = `2001:db8:1:2::${i.toString(16)}`;
      last = (await thief.post("/api/auth/login", { username: user.username, password: "wrong wrong wrong" })).status;
    }
    expect(last).toBe(429);
    thief.address = "2001:db8:1:3::1";
    ok(await thief.post("/api/auth/login", { username: user.username, password: user.password }));
  });
});

it("a contest name with commas comes back exactly as sent", async () => {
  const teamId = await createTeam(crew.owner);
  const { id } = await createTally(crew.owner, teamId);
  ok(await importStations(crew.owner, id, [row(0, ["N", "A"], "1")]));
  const candidates = [{ name: "John Banda", party: "Peace, Unity and Work" }, { name: "Mensah, Ama", party: null }];
  const { contest } = ok(await crew.owner.post(`/api/tallies/${id}/contests`, { name: "President", candidates }), 201);
  expect(contest.candidates.map(({ name, party }: any) => ({ name, party }))).toEqual(candidates);
});
