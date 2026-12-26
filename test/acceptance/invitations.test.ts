import { beforeAll, describe, expect, it } from "vitest";
import {
  Client, createTeam, Crew, fails, HOUR, invite, later, ok, register, registerCrew, User,
} from "./helpers";

let crew: Crew;
beforeAll(async () => {
  crew = await registerCrew();
}, 120_000);

const accept = (user: User, token: string) => user.post("/api/invitations/accept", { token });
const preview = (token: unknown, client = new Client()) => client.post("/api/invitations/preview", { token });
const active = async (teamId: string) => ok(await crew.owner.get(`/api/teams/${teamId}/invitations`)).invitations;
const memberIds = async (teamId: string) =>
  ok(await crew.owner.get(`/api/teams/${teamId}/members`)).members.map((member: any) => member.userId);

describe("creating an invitation", () => {
  it("defaults to one use and 72 hours, and shows the token only once", async () => {
    const teamId = await createTeam(crew.owner);
    const { invitation, token } = await invite(crew.owner, teamId, "collector");
    expect(invitation).toEqual({
      id: expect.any(String), role: "collector", maxUses: 1, uses: 0,
      expiresAt: expect.any(String), createdAt: expect.any(String),
    });
    expect(Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt)).toBeCloseTo(72 * HOUR, -4);
    expect(token).toEqual(expect.any(String));
    expect(token.length).toBeGreaterThanOrEqual(16);
    const list = await crew.owner.get(`/api/teams/${teamId}/invitations`);
    expect(ok(list).invitations).toEqual([invitation]);
    expect(list.text).not.toContain(token);
  });

  it("checks the number of uses, the lifetime and the role", async () => {
    const teamId = await createTeam(crew.owner);
    const create = (body: object) => crew.owner.post(`/api/teams/${teamId}/invitations`, body);
    for (const extra of [{ maxUses: 1 }, { maxUses: 1000 }, { expiresInHours: 1 }, { expiresInHours: 720 }]) {
      const { invitation } = ok(await create({ role: "checker", ...extra }), 201);
      if ("maxUses" in extra) expect(invitation.maxUses).toBe(extra.maxUses);
      else {
        const life = Date.parse(invitation.expiresAt) - Date.parse(invitation.createdAt);
        expect(life).toBeCloseTo(extra.expiresInHours! * HOUR, -4);
      }
    }
    for (const bad of [
      { role: "checker", maxUses: 0 }, { role: "checker", maxUses: -1 }, { role: "checker", maxUses: 1001 },
      { role: "checker", expiresInHours: 0 }, { role: "checker", expiresInHours: 721 },
      { role: "owner" }, { role: "admin" }, {},
    ]) {
      fails(await create(bad), 400, "invalid");
    }
    expect(await active(teamId)).toHaveLength(4);
  });

  it("does not let a manager invite a manager or an owner", async () => {
    const teamId = await createTeam(crew.owner);
    ok(await accept(crew.manager, (await invite(crew.owner, teamId, "manager")).token));
    const create = (role: string) => crew.manager.post(`/api/teams/${teamId}/invitations`, { role });
    fails(await create("manager"), 403, "forbidden");
    fails(await create("owner"), 400, "invalid");
    ok(await create("collector"), 201);
    ok(await create("checker"), 201);
  });
});

describe("using an invitation", () => {
  it("previews without signing in, showing only the team name and role", async () => {
    const teamId = await createTeam(crew.owner, "Preview Team");
    const { token } = await invite(crew.owner, teamId, "checker");
    expect(ok(await preview(token))).toEqual({ teamName: "Preview Team", role: "checker" });
    ok(await preview(token));
    expect((await active(teamId))[0].uses).toBe(0);
  });

  it("joins with the role of the invitation, whatever else is sent", async () => {
    const teamId = await createTeam(crew.owner, "Joiners");
    const { token } = await invite(crew.owner, teamId, "collector");
    const res = await crew.collector.post("/api/invitations/accept", { token, role: "owner" });
    // Refusing the extra field would be fine too. Obeying it would not.
    if (res.status !== 200) {
      fails(res, 400, "invalid");
      ok(await accept(crew.collector, token));
    }
    expect(ok(await crew.collector.get(`/api/teams/${teamId}`)).team).toEqual({ id: teamId, name: "Joiners", role: "collector" });
  });

  it("needs a signed-in user", async () => {
    const teamId = await createTeam(crew.owner);
    const { token } = await invite(crew.owner, teamId, "collector");
    fails(await new Client().post("/api/invitations/accept", { token }), 401, "unauthenticated");
    expect((await active(teamId))[0].uses).toBe(0);
  });

  it("stops working once used up", async () => {
    const teamId = await createTeam(crew.owner);
    const { token } = await invite(crew.owner, teamId, "collector", { maxUses: 2 });
    ok(await accept(crew.collector, token));
    expect((await active(teamId))[0].uses).toBe(1);
    ok(await accept(crew.collector2, token));
    fails(await accept(crew.outsider, token), 404, "not_found");
    fails(await preview(token), 404, "not_found");
    expect(await active(teamId)).toEqual([]);
    expect(await memberIds(teamId)).not.toContain(crew.outsider.id);
  });

  it("does not count, or change the role of, someone already in the team", async () => {
    const teamId = await createTeam(crew.owner);
    ok(await accept(crew.collector, (await invite(crew.owner, teamId, "collector")).token));
    const { token } = await invite(crew.owner, teamId, "manager");
    fails(await accept(crew.collector, token), 409, "conflict");
    fails(await accept(crew.owner, token), 409, "conflict");
    expect(ok(await crew.collector.get(`/api/teams/${teamId}`)).team.role).toBe("collector");
    expect(ok(await crew.owner.get(`/api/teams/${teamId}`)).team.role).toBe("owner");
    expect((await active(teamId))[0].uses).toBe(0);
    ok(await accept(crew.manager, token));
  });

  it("stops working when revoked", async () => {
    const teamId = await createTeam(crew.owner);
    const { invitation, token } = await invite(crew.owner, teamId, "collector", { maxUses: 5 });
    ok(await crew.owner.delete(`/api/teams/${teamId}/invitations/${invitation.id}`), 204);
    fails(await preview(token), 404, "not_found");
    fails(await accept(crew.collector, token), 404, "not_found");
    expect(await active(teamId)).toEqual([]);
  });

  it("cannot be revoked through another team", async () => {
    const teamId = await createTeam(crew.owner);
    const { invitation, token } = await invite(crew.owner, teamId, "collector");
    const other = await createTeam(crew.outsider);
    fails(await crew.outsider.delete(`/api/teams/${other}/invitations/${invitation.id}`), 404, "not_found");
    ok(await preview(token));
  });

  it("answers the same for unknown, revoked and used-up tokens", async () => {
    const teamId = await createTeam(crew.owner);
    const used = (await invite(crew.owner, teamId, "collector")).token;
    ok(await accept(crew.collector, used));
    const { invitation, token: revoked } = await invite(crew.owner, teamId, "collector");
    ok(await crew.owner.delete(`/api/teams/${teamId}/invitations/${invitation.id}`), 204);
    const unknown = await preview("no-such-token");
    fails(unknown, 404, "not_found");
    for (const token of [used, revoked]) {
      const res = await preview(token);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(unknown.body);
    }
    // The public ID of an invitation is not a token.
    fails(await preview(invitation.id), 404, "not_found");
  });

  it("expires", async () => {
    const teamId = await createTeam(crew.owner);
    const { token } = await invite(crew.owner, teamId, "collector", { expiresInHours: 1, maxUses: 5 });
    const probe = { owner: crew.owner, teamId };
    await later(0.9 * HOUR, probe, async () => {
      ok(await preview(token));
    });
    await later(1.1 * HOUR, probe, async () => {
      const late = await register("late");
      fails(await preview(token), 404, "not_found");
      fails(await accept(late, token), 404, "not_found");
      expect(ok(await late.get("/api/me")).teams).toEqual([]);
      expect((await active(teamId)).filter((invitation: any) => invitation.role === "collector")).toEqual([]);
    });
  }, 60_000);
});

describe("accepting at the same moment", () => {
  it.each([1, 2])("lets exactly %i in when five people race", async (maxUses) => {
    const teamId = await createTeam(crew.owner);
    const { token } = await invite(crew.owner, teamId, "collector", { maxUses });
    const people = [crew.manager, crew.collector, crew.collector2, crew.checker, crew.outsider];
    const results = await Promise.all(people.map((person) => accept(person, token)));
    expect(results.filter((res) => res.status === 200)).toHaveLength(maxUses);
    results.filter((res) => res.status !== 200).forEach((res) => fails(res, 404, "not_found"));
    expect(await memberIds(teamId)).toHaveLength(1 + maxUses);
    // Nobody who was refused may have got in.
    const joined = await memberIds(teamId);
    people.forEach((person, i) => expect(joined.includes(person.id)).toBe(results[i]!.status === 200));
  });

  it("counts one person tapping the link twice only once", async () => {
    const teamId = await createTeam(crew.owner);
    const { token } = await invite(crew.owner, teamId, "collector", { maxUses: 5 });
    const results = await Promise.all([accept(crew.collector, token), accept(crew.collector, token)]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((await active(teamId))[0].uses).toBe(1);
    expect(await memberIds(teamId)).toHaveLength(2);
  });
});
