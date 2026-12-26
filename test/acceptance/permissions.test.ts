/**
 * Every endpoint that needs a sign-in, against every kind of caller. Each attempt gets its own target, made
 * by the owner, so a call that succeeds cannot spoil the next one, and bodies are always valid, so a
 * refusal can only be about who is asking.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  addMember, areaNamed, assign, Client, createTally, createTeam, Crew, fails, invite, LEVELS, ok, ORIGIN, register, registerCrew,
  Role, sixStations, stationIds, tallyBody, tallyWithStations, teamFor, unique, User,
} from "./helpers";

const ROLES = ["owner", "manager", "collector", "checker"] as const;
const CALLERS = ["anonymous", "outsider", "removed", ...ROLES] as const;
type Caller = (typeof CALLERS)[number];
interface Call {
  method: string;
  path: string;
  body?: unknown;
}
interface Endpoint {
  name: string;
  allowed: readonly Role[];
  success: number;
  make: () => Promise<Call>;
  /** For everyone signed in who is not allowed. By default 403 for members and 404 for the rest. */
  refusal?: "forbidden";
  /** Open to anyone signed in, member or not. */
  open?: true;
}

let crew: Crew;
let removed: User;
let target: User;
let teamId: string;
/** Never changed by an allowed call. */
let shared: string;

beforeAll(async () => {
  crew = await registerCrew();
  removed = await register("removed");
  target = await register("target");
  teamId = await teamFor(crew);
  shared = await tallyWithStations(crew.owner, teamId);
  await createTeam(crew.outsider);
  await addMember(crew.owner, teamId, removed, "manager");
  ok(await crew.owner.delete(`/api/teams/${teamId}/members/${removed.id}`), 204);
}, 120_000);

const clientFor = (caller: Caller): Client =>
  caller === "anonymous" ? new Client() : caller === "removed" ? removed : crew[caller];

/** Puts `target` in the team as a collector, whatever an earlier call did to them. */
async function targetIsCollector() {
  const { members } = ok(await crew.owner.get(`/api/teams/${teamId}/members`));
  const member = members.find((other: any) => other.userId === target.id);
  if (!member) await addMember(crew.owner, teamId, target, "collector");
  else if (member.role !== "collector") {
    ok(await crew.owner.patch(`/api/teams/${teamId}/members/${target.id}`, { role: "collector" }));
  }
}
const newContest = async (tallyId: string) =>
  ok(await crew.owner.post(`/api/tallies/${tallyId}/contests`, { name: "Mayor", candidates: [{ name: "Ama" }] }), 201).contest.id;
const templateBody = () => ({ name: unique("Template"), source: "The commission", sourceDate: "2026-11-30" });
const newTemplate = async () => ok(await crew.owner.post(`/api/tallies/${shared}/template`, templateBody()), 201).template.id;

const EVERYONE = ROLES;
const LEADERS = ["owner", "manager"] as const;
const OWNER = ["owner"] as const;
const get = (path: () => string) => async (): Promise<Call> => ({ method: "GET", path: path() });

const ENDPOINTS: Endpoint[] = [
  { name: "GET /me", allowed: EVERYONE, open: true, success: 200, make: get(() => "/api/me") },
  {
    name: "POST /teams", allowed: EVERYONE, open: true, success: 201,
    make: async () => ({ method: "POST", path: "/api/teams", body: { name: unique("Team") } }),
  },
  { name: "GET /teams/:id", allowed: EVERYONE, success: 200, make: get(() => `/api/teams/${teamId}`) },
  {
    name: "PATCH /teams/:id", allowed: OWNER, success: 200,
    make: async () => ({ method: "PATCH", path: `/api/teams/${teamId}`, body: { name: unique("Team") } }),
  },
  { name: "GET members", allowed: LEADERS, success: 200, make: get(() => `/api/teams/${teamId}/members`) },
  {
    name: "PATCH member", allowed: OWNER, success: 200,
    make: async () => {
      await targetIsCollector();
      return { method: "PATCH", path: `/api/teams/${teamId}/members/${target.id}`, body: { role: "checker" } };
    },
  },
  {
    name: "DELETE member", allowed: LEADERS, success: 204,
    make: async () => {
      await targetIsCollector();
      return { method: "DELETE", path: `/api/teams/${teamId}/members/${target.id}` };
    },
  },
  {
    name: "POST invitation for a collector", allowed: LEADERS, success: 201,
    make: async () => ({ method: "POST", path: `/api/teams/${teamId}/invitations`, body: { role: "collector" } }),
  },
  {
    name: "POST invitation for a manager", allowed: OWNER, success: 201,
    make: async () => ({ method: "POST", path: `/api/teams/${teamId}/invitations`, body: { role: "manager" } }),
  },
  { name: "GET invitations", allowed: LEADERS, success: 200, make: get(() => `/api/teams/${teamId}/invitations`) },
  {
    name: "DELETE invitation", allowed: LEADERS, success: 204,
    make: async () => {
      const { invitation } = await invite(crew.owner, teamId, "collector");
      return { method: "DELETE", path: `/api/teams/${teamId}/invitations/${invitation.id}` };
    },
  },
  {
    name: "POST tally", allowed: OWNER, success: 201,
    make: async () => ({ method: "POST", path: `/api/teams/${teamId}/tallies`, body: tallyBody() }),
  },
  { name: "GET tally", allowed: EVERYONE, success: 200, make: get(() => `/api/tallies/${shared}`) },
  {
    name: "PATCH tally", allowed: LEADERS, success: 200,
    make: async () => ({ method: "PATCH", path: `/api/tallies/${shared}`, body: { name: unique("Tally") } }),
  },
  {
    name: "DELETE tally", allowed: OWNER, success: 204,
    make: async () => ({ method: "DELETE", path: `/api/tallies/${(await createTally(crew.owner, teamId)).id}` }),
  },
  {
    name: "POST import", allowed: LEADERS, success: 200,
    make: async () => ({
      method: "POST", path: `/api/tallies/${(await createTally(crew.owner, teamId)).id}/stations/import`,
      body: { levels: LEVELS, stations: sixStations() },
    }),
  },
  { name: "GET areas", allowed: ["owner", "manager", "checker"], success: 200, make: get(() => `/api/tallies/${shared}/areas`) },
  { name: "GET stations", allowed: EVERYONE, success: 200, make: get(() => `/api/tallies/${shared}/stations`) },
  {
    name: "POST template", allowed: OWNER, success: 201,
    make: async () => ({ method: "POST", path: `/api/tallies/${shared}/template`, body: templateBody() }),
  },
  { name: "GET templates", allowed: EVERYONE, open: true, success: 200, make: get(() => "/api/templates") },
  {
    name: "GET template", allowed: EVERYONE, open: true, success: 200,
    make: async () => ({ method: "GET", path: `/api/templates/${await newTemplate()}` }),
  },
  {
    name: "DELETE template", allowed: LEADERS, success: 204, refusal: "forbidden",
    make: async () => ({ method: "DELETE", path: `/api/templates/${await newTemplate()}` }),
  },
  { name: "GET contests", allowed: EVERYONE, success: 200, make: get(() => `/api/tallies/${shared}/contests`) },
  {
    name: "POST contest", allowed: LEADERS, success: 201,
    make: async () => ({
      method: "POST", path: `/api/tallies/${shared}/contests`, body: { name: "Senate", candidates: [{ name: "Ama" }] },
    }),
  },
  {
    name: "PUT contest", allowed: LEADERS, success: 200,
    make: async () => ({
      method: "PUT", path: `/api/tallies/${shared}/contests/${await newContest(shared)}`,
      body: { name: "Senate", candidates: [{ name: "Zuri" }] },
    }),
  },
  {
    name: "DELETE contest", allowed: LEADERS, success: 204,
    make: async () => ({ method: "DELETE", path: `/api/tallies/${shared}/contests/${await newContest(shared)}` }),
  },
  { name: "GET assignments", allowed: LEADERS, success: 200, make: get(() => `/api/tallies/${shared}/assignments`) },
  {
    name: "GET assignments of a person", allowed: LEADERS, success: 200,
    make: get(() => `/api/tallies/${shared}/assignments/${crew.collector.id}`),
  },
  {
    name: "POST assignment", allowed: LEADERS, success: 200,
    make: async () => ({
      method: "POST", path: `/api/tallies/${shared}/assignments`,
      body: { userId: crew.collector.id, areaId: (await areaNamed(crew.owner, shared, "North")).id },
    }),
  },
  {
    name: "POST assignments/remove", allowed: LEADERS, success: 200,
    make: async () => {
      const ids = await stationIds(crew.owner, shared);
      await assign(crew.owner, shared, crew.collector.id, [ids.S1!]);
      return {
        method: "POST", path: `/api/tallies/${shared}/assignments/remove`,
        body: { userId: crew.collector.id, stationIds: [ids.S1] },
      };
    },
  },
];

describe.each(ENDPOINTS)("$name", (endpoint) => {
  it.each(CALLERS)("as %s", async (caller) => {
    const call = await endpoint.make();
    const res = await clientFor(caller).request(call.method, call.path, { body: call.body });
    if (caller === "anonymous") return void fails(res, 401, "unauthenticated");
    if (endpoint.open || (endpoint.allowed as readonly string[]).includes(caller)) return void ok(res, endpoint.success);
    const isMember = (ROLES as readonly string[]).includes(caller);
    if (isMember || endpoint.refusal) fails(res, 403, "forbidden");
    else fails(res, 404, "not_found");
    expect(Object.keys(res.body)).toEqual(["error"]);
  });

  it("refuses a request forged by another site, and does not act on it", async () => {
    const call = await endpoint.make();
    if (call.method === "GET") return void ok(await crew.owner.get(call.path, { headers: { "X-Vhota": null } }), endpoint.success);
    const send = (headers: Record<string, string | null>) =>
      crew.owner.request(call.method, call.path, { body: call.body, headers });
    fails(await send({ "X-Vhota": null }), 403, "csrf");
    fails(await send({ Origin: "https://evil.example" }), 403, "csrf");
    // Had either been carried out, a DELETE would now find nothing.
    ok(await send({ Origin: ORIGIN }), endpoint.success);
  });
});

describe("a refused change", () => {
  it("leaves the tally, its contests and its members as they were", async () => {
    const tallyId = await tallyWithStations(crew.owner, teamId);
    const contestId = await newContest(tallyId);
    const snapshot = async () => {
      const read = async (path: string) => ok(await crew.owner.get(path));
      return [
        await read(`/api/tallies/${tallyId}`), await read(`/api/tallies/${tallyId}/stations`),
        await read(`/api/tallies/${tallyId}/contests`), await read(`/api/tallies/${tallyId}/assignments`),
        await read(`/api/teams/${teamId}/members`), (await read(`/api/teams/${teamId}`)).team,
      ];
    };
    const before = await snapshot();
    for (const who of [crew.outsider, removed, crew.collector, crew.checker]) {
      const attempts = await Promise.all([
        who.patch(`/api/teams/${teamId}`, { name: "Taken" }),
        who.patch(`/api/teams/${teamId}/members/${who.id}`, { role: "owner" }),
        who.delete(`/api/teams/${teamId}/members/${crew.manager.id}`),
        who.patch(`/api/tallies/${tallyId}`, { name: "Taken" }),
        who.post(`/api/tallies/${tallyId}/stations/import`, { levels: LEVELS, stations: sixStations().slice(1), replace: true }),
        who.put(`/api/tallies/${tallyId}/contests/${contestId}`, { name: "Taken", candidates: [{ name: "Me" }] }),
        who.delete(`/api/tallies/${tallyId}/contests/${contestId}`),
        who.post(`/api/tallies/${tallyId}/assignments`, { userId: crew.collector.id, stationIds: [1] }),
        who.delete(`/api/tallies/${tallyId}`),
      ]);
      for (const res of attempts) expect([403, 404]).toContain(res.status);
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("an account action", () => {
  it("needs a sign-in to change a password or accept an invitation", async () => {
    const { token } = await invite(crew.owner, teamId, "collector");
    const anonymous = new Client();
    fails(await anonymous.post("/api/invitations/accept", { token }), 401, "unauthenticated");
    const change = { currentPassword: crew.owner.password, newPassword: "a completely new password" };
    fails(await anonymous.post("/api/auth/password", change), 401, "unauthenticated");
  });
});
