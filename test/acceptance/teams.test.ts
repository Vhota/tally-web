import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, assign, codes, createTeam, Crew, fails, invite, ok, registerCrew, stationIds, tallyWithStations, teamFor, User,
} from "./helpers";

let crew: Crew;
beforeAll(async () => {
  crew = await registerCrew();
}, 120_000);

const members = async (by: User, teamId: string) => ok(await by.get(`/api/teams/${teamId}/members`)).members;
const roleOf = async (by: User, teamId: string, userId: string) =>
  (await members(by, teamId)).find((member: any) => member.userId === userId)?.role;
const remove = (by: User, teamId: string, user: User) => by.delete(`/api/teams/${teamId}/members/${user.id}`);
const setRole = (by: User, teamId: string, user: User, role: unknown) =>
  by.patch(`/api/teams/${teamId}/members/${user.id}`, { role });

describe("teams", () => {
  it("makes the person who creates a team its owner", async () => {
    const { team } = ok(await crew.owner.post("/api/teams", { name: "  Count   Us In " }), 201);
    expect(team).toEqual({ id: expect.any(String), name: "Count Us In", role: "owner" });
    expect(ok(await crew.owner.get(`/api/teams/${team.id}`))).toEqual({ team, tallies: [] });
    expect(ok(await crew.owner.get("/api/me")).teams).toContainEqual(team);
  });

  it("checks the name", async () => {
    ok(await crew.owner.post("/api/teams", { name: "n".repeat(120) }), 201);
    for (const name of ["", "   ", "n".repeat(121), undefined, null, 7]) {
      fails(await crew.owner.post("/api/teams", { name }), 400, "invalid");
    }
  });

  it("limits an ordinary body to 100 KB", async () => {
    const padded = (size: number) => JSON.stringify({ name: "Padded" }).padEnd(size, " ");
    ok(await crew.owner.request("POST", "/api/teams", { raw: padded(90_000) }), 201);
    fails(await crew.owner.request("POST", "/api/teams", { raw: padded(200_000) }), 413, "too_large");
  });

  it("is renamed by the owner", async () => {
    const teamId = await teamFor(crew);
    expect(ok(await crew.owner.patch(`/api/teams/${teamId}`, { name: "Renamed" })).team).toEqual({
      id: teamId, name: "Renamed", role: "owner",
    });
    expect(ok(await crew.checker.get(`/api/teams/${teamId}`)).team).toEqual({ id: teamId, name: "Renamed", role: "checker" });
    fails(await crew.owner.patch(`/api/teams/${teamId}`, { name: " " }), 400, "invalid");
  });

  it("answers the same for a team that is not yours and one that does not exist", async () => {
    const teamId = await teamFor(crew);
    const theirs = await crew.outsider.get(`/api/teams/${teamId}`);
    const none = await crew.outsider.get("/api/teams/does-not-exist");
    fails(theirs, 404, "not_found");
    expect(none.status).toBe(404);
    expect(theirs.body).toEqual(none.body);
  });
});

describe("members", () => {
  it("lists each member once with their role", async () => {
    const teamId = await teamFor(crew);
    const list = await members(crew.manager, teamId);
    expect(list).toHaveLength(5);
    expect(list).toContainEqual({
      userId: crew.checker.id, username: crew.checker.username, displayName: crew.checker.displayName,
      role: "checker", joinedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
  });

  it("lets an owner change a role, which applies at once to sessions already open", async () => {
    const teamId = await teamFor(crew);
    ok(await crew.manager.get(`/api/teams/${teamId}/members`));
    const { member } = ok(await setRole(crew.owner, teamId, crew.manager, "checker"));
    expect(member).toMatchObject({ userId: crew.manager.id, role: "checker" });
    fails(await crew.manager.get(`/api/teams/${teamId}/members`), 403, "forbidden");
    fails(await crew.manager.post(`/api/teams/${teamId}/invitations`, { role: "collector" }), 403, "forbidden");
  });

  it("refuses a role that does not exist", async () => {
    const teamId = await teamFor(crew);
    for (const role of ["admin", "Owner", "", null, undefined, ["owner"]]) {
      fails(await setRole(crew.owner, teamId, crew.checker, role), 400, "invalid");
    }
    expect(await roleOf(crew.owner, teamId, crew.checker.id)).toBe("checker");
  });

  it("does not let anyone below owner raise their own role", async () => {
    const teamId = await teamFor(crew);
    for (const who of [crew.manager, crew.collector, crew.checker]) {
      fails(await setRole(who, teamId, who, "owner"), 403, "forbidden");
    }
  });

  it("answers 404 for someone who belongs only to another team", async () => {
    const teamId = await teamFor(crew);
    await createTeam(crew.outsider);
    fails(await setRole(crew.owner, teamId, crew.outsider, "checker"), 404, "not_found");
    fails(await remove(crew.owner, teamId, crew.outsider), 404, "not_found");
  });

  it("lets a manager remove collectors and checkers, but not managers or owners", async () => {
    const teamId = await teamFor(crew);
    ok(await setRole(crew.owner, teamId, crew.collector2, "manager"));
    fails(await remove(crew.manager, teamId, crew.owner), 403, "forbidden");
    fails(await remove(crew.manager, teamId, crew.collector2), 403, "forbidden");
    ok(await remove(crew.manager, teamId, crew.collector), 204);
    ok(await remove(crew.manager, teamId, crew.checker), 204);
    expect((await members(crew.owner, teamId)).map((m: any) => m.userId).sort()).toEqual(
      [crew.owner.id, crew.manager.id, crew.collector2.id].sort(),
    );
  });

  it("lets anyone leave, and nobody else be removed by a collector or checker", async () => {
    const teamId = await teamFor(crew);
    fails(await remove(crew.collector, teamId, crew.checker), 403, "forbidden");
    fails(await remove(crew.checker, teamId, crew.collector), 403, "forbidden");
    for (const who of [crew.collector, crew.checker, crew.manager]) {
      ok(await remove(who, teamId, who), 204);
      fails(await who.get(`/api/teams/${teamId}`), 404, "not_found");
    }
  });

  it("cuts off a removed member at once, in the session they already have", async () => {
    const teamId = await teamFor(crew);
    const tallyId = await tallyWithStations(crew.owner, teamId);
    ok(await crew.manager.get(`/api/tallies/${tallyId}`));
    ok(await remove(crew.owner, teamId, crew.manager), 204);
    for (const path of [
      `/api/teams/${teamId}`, `/api/teams/${teamId}/members`, `/api/teams/${teamId}/invitations`,
      `/api/tallies/${tallyId}`, `/api/tallies/${tallyId}/stations`, `/api/tallies/${tallyId}/areas`,
      `/api/tallies/${tallyId}/contests`, `/api/tallies/${tallyId}/assignments`,
    ]) {
      fails(await crew.manager.get(path), 404, "not_found");
    }
    fails(await crew.manager.patch(`/api/tallies/${tallyId}`, { name: "Mine now" }), 404, "not_found");
    expect(ok(await crew.manager.get("/api/me")).teams.map((team: any) => team.id)).not.toContain(teamId);
  });
});

describe("the last owner", () => {
  it("cannot leave or step down", async () => {
    const teamId = await teamFor(crew);
    fails(await remove(crew.owner, teamId, crew.owner), 409, "conflict");
    for (const role of ["manager", "collector", "checker"]) {
      fails(await setRole(crew.owner, teamId, crew.owner, role), 409, "conflict");
    }
    expect(await roleOf(crew.owner, teamId, crew.owner.id)).toBe("owner");
  });

  it("can leave once there is another owner, who then cannot", async () => {
    const teamId = await teamFor(crew);
    ok(await setRole(crew.owner, teamId, crew.manager, "owner"));
    ok(await remove(crew.owner, teamId, crew.owner), 204);
    fails(await crew.owner.get(`/api/teams/${teamId}`), 404, "not_found");
    fails(await remove(crew.manager, teamId, crew.manager), 409, "conflict");
  });

  it("is kept when two owners leave at the same moment", async () => {
    const teamId = await createTeam(crew.owner);
    await addMember(crew.owner, teamId, crew.manager, "owner");
    const results = await Promise.all([
      remove(crew.owner, teamId, crew.owner), remove(crew.manager, teamId, crew.manager),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([204, 409]);
  });

  it("is kept when two owners step down at the same moment", async () => {
    const teamId = await createTeam(crew.owner);
    await addMember(crew.owner, teamId, crew.manager, "owner");
    const results = await Promise.all([
      setRole(crew.owner, teamId, crew.owner, "checker"), setRole(crew.manager, teamId, crew.manager, "checker"),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
  });
});

describe("assignments of someone who stops being a collector", () => {
  const setUp = async () => {
    const teamId = await teamFor(crew);
    const tallyId = await tallyWithStations(crew.owner, teamId);
    const ids = await stationIds(crew.owner, tallyId);
    await assign(crew.owner, tallyId, crew.collector.id, [ids.N1!, ids.S1!]);
    expect(await codes(crew.collector, tallyId)).toEqual(["N1", "S1"]);
    return { teamId, tallyId };
  };
  const unassigned = async (tallyId: string) =>
    ok(await crew.owner.get(`/api/tallies/${tallyId}/assignments`)).unassignedStations;

  it("are deleted on removal, and do not come back when they rejoin", async () => {
    const { teamId, tallyId } = await setUp();
    ok(await remove(crew.owner, teamId, crew.collector), 204);
    expect(await unassigned(tallyId)).toBe(6);
    const { token } = await invite(crew.owner, teamId, "collector");
    ok(await crew.collector.post("/api/invitations/accept", { token }));
    expect(await codes(crew.collector, tallyId)).toEqual([]);
  });

  it("are deleted on a change of role, and do not come back with the old role", async () => {
    const { teamId, tallyId } = await setUp();
    ok(await setRole(crew.owner, teamId, crew.collector, "checker"));
    expect(await unassigned(tallyId)).toBe(6);
    ok(await setRole(crew.owner, teamId, crew.collector, "collector"));
    expect(await codes(crew.collector, tallyId)).toEqual([]);
  });
});
