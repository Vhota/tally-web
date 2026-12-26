/**
 * Shared helpers for the black-box acceptance tests.
 *
 * Everything here goes through HTTP and relies only on docs/API.md. Nothing may import from src/ or read
 * the database.
 */
import { exports } from "cloudflare:workers";
import { expect, vi } from "vitest";

export const ORIGIN = "https://vhota.test";
export const COOKIE = "__Host-vhota";

export type Role = "owner" | "manager" | "collector" | "checker";
export type Json = any;
export interface Res {
  status: number;
  body: Json;
  text: string;
  headers: Headers;
}
export interface RequestOptions {
  body?: unknown;
  /** Sent as is, instead of `body`. */
  raw?: string;
  /** Added to the defaults. `null` leaves a default header out. */
  headers?: Record<string, string | null>;
}

const server = (exports as unknown as { default: { fetch(request: Request): Promise<Response> } }).default;

const run = Math.random().toString(36).slice(2, 8);
let counter = 0;
/** Letters, digits and dashes, unique within the run, at most 30 characters for a short prefix. */
export const unique = (prefix = "u") => `${prefix}-${run}-${++counter}`;

const newAddress = () => {
  const n = ++counter;
  return `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
};

/** No response may ever carry these, whatever the endpoint. */
function assertNoSecrets(method: string, path: string, body: Json) {
  const mayHaveCode = path === "/api/auth/register" || path === "/api/auth/recover" || path === "/api/auth/recovery-code";
  const mayHaveToken = method === "POST" && /^\/api\/teams\/[^/]+\/invitations$/.test(path);
  const walk = (value: Json) => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (value === null || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      const secret =
        /password|hash|salt|secret|session/i.test(key) ||
        (/recovery/i.test(key) && !mayHaveCode) ||
        (/token/i.test(key) && !mayHaveToken);
      if (secret) throw new Error(`${method} ${path} leaks "${key}" in its response`);
      walk(inner);
    }
  };
  walk(body);
}

/** One browser: a cookie jar holding the session, and its own network address. */
export class Client {
  cookie: string | null = null;
  address = newAddress();

  async request(method: string, path: string, options: RequestOptions = {}): Promise<Res> {
    const headers = new Headers({ "CF-Connecting-IP": this.address });
    if (method !== "GET") headers.set("X-Vhota", "1");
    if (this.cookie) headers.set("Cookie", `${COOKIE}=${this.cookie}`);
    const payload = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    if (payload !== undefined) headers.set("Content-Type", "application/json");
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (value === null) headers.delete(name);
      else headers.set(name, value);
    }
    const response = await server.fetch(new Request(ORIGIN + path, { method, headers, body: payload }));
    for (const line of response.headers.getSetCookie()) {
      const match = line.match(/^__Host-vhota=([^;]*)/);
      if (match) this.cookie = match[1] && !/max-age=0/i.test(line) ? match[1] : null;
    }
    const text = await response.text();
    let body: Json = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(`${method} ${path} answered ${response.status} with a body that is not JSON: ${text.slice(0, 200)}`);
      }
    }
    assertNoSecrets(method, path.split("?")[0]!, body);
    return { status: response.status, body, text, headers: response.headers };
  }

  get = (path: string, options?: RequestOptions) => this.request("GET", path, options);
  post = (path: string, body?: unknown, options?: RequestOptions) => this.request("POST", path, { body, ...options });
  put = (path: string, body?: unknown, options?: RequestOptions) => this.request("PUT", path, { body, ...options });
  patch = (path: string, body?: unknown, options?: RequestOptions) => this.request("PATCH", path, { body, ...options });
  delete = (path: string, options?: RequestOptions) => this.request("DELETE", path, options);
}

/** A registered user together with a signed-in client. */
export class User extends Client {
  id = "";
  username = "";
  displayName = "";
  password = "";
  recoveryCode = "";

  /** A second browser with the same address and no session. */
  otherBrowser(): Client {
    const client = new Client();
    client.address = this.address;
    return client;
  }

  async signInElsewhere(): Promise<Client> {
    const client = this.otherBrowser();
    ok(await client.post("/api/auth/login", { username: this.username, password: this.password }));
    return client;
  }
}

export function ok(res: Res, status = 200): Json {
  expect(res.status, `expected ${status}, got ${res.status}: ${res.text.slice(0, 400)}`).toBe(status);
  return res.body;
}

export function fails(res: Res, status: number, code: string): Json {
  expect(res.status, `expected ${status} ${code}, got ${res.status}: ${res.text.slice(0, 400)}`).toBe(status);
  expect(res.body?.error?.code).toBe(code);
  expect(typeof res.body.error.message).toBe("string");
  expect(res.body.error.message.length).toBeGreaterThan(0);
  return res.body.error;
}

export async function register(label = "user"): Promise<User> {
  const user = new User();
  user.username = unique(label.slice(0, 12));
  user.displayName = `Person ${user.username}`;
  user.password = `correct horse ${user.username}`;
  const body = ok(
    await user.post("/api/auth/register", {
      username: user.username,
      displayName: user.displayName,
      password: user.password,
    }),
    201,
  );
  user.id = body.user.id;
  user.recoveryCode = body.recoveryCode;
  return user;
}

export async function createTeam(owner: Client, name = unique("Team")): Promise<string> {
  return ok(await owner.post("/api/teams", { name }), 201).team.id;
}

export async function invite(by: Client, teamId: string, role: Role, extra: object = {}): Promise<Json> {
  return ok(await by.post(`/api/teams/${teamId}/invitations`, { role, ...extra }), 201);
}

/** Adds someone the way a person would be added: with an invitation, then a promotion when they are to be an owner. */
export async function addMember(owner: Client, teamId: string, user: User, role: Role) {
  const { token } = await invite(owner, teamId, role === "owner" ? "manager" : role);
  ok(await user.post("/api/invitations/accept", { token }));
  if (role === "owner") ok(await owner.patch(`/api/teams/${teamId}/members/${user.id}`, { role }));
}

export interface Crew {
  owner: User;
  manager: User;
  collector: User;
  collector2: User;
  checker: User;
  outsider: User;
}

/** Registering is slow on purpose, so a file registers one crew and each test gives them a new team. */
export async function registerCrew(): Promise<Crew> {
  return {
    owner: await register("owner"),
    manager: await register("manager"),
    collector: await register("collector"),
    collector2: await register("collectorb"),
    checker: await register("checker"),
    outsider: await register("outsider"),
  };
}

/** A new team holding everyone in the crew except the outsider. */
export async function teamFor(crew: Crew): Promise<string> {
  const teamId = await createTeam(crew.owner);
  await addMember(crew.owner, teamId, crew.manager, "manager");
  await addMember(crew.owner, teamId, crew.collector, "collector");
  await addMember(crew.owner, teamId, crew.collector2, "collector");
  await addMember(crew.owner, teamId, crew.checker, "checker");
  return teamId;
}

export const LEVELS = ["Province", "District", "Station"];
export const tallyBody = (extra: object = {}) => ({
  name: unique("Tally"),
  country: "ZA",
  electionDate: "2027-05-12",
  levels: LEVELS,
  ...extra,
});

export async function createTally(owner: Client, teamId: string, extra: object = {}): Promise<Json> {
  return ok(await owner.post(`/api/teams/${teamId}/tallies`, tallyBody(extra)), 201).tally;
}

export interface Row {
  row: number;
  areas: string[];
  code: string;
  name: string;
  [key: string]: unknown;
}

/** Spreadsheet line 2 is the first row of data. */
export const row = (index: number, areas: string[], code: string, extra: object = {}): Row => ({
  row: index + 2,
  areas,
  code,
  name: `School ${code}`,
  ...extra,
});

/** Six stations: North/Alpha N1 N2, North/Beta N3, South/Gamma S1 S2, South/Alpha S3. */
export const sixStations = (): Row[] => [
  row(0, ["North", "Alpha"], "N1"),
  row(1, ["North", "Alpha"], "N2"),
  row(2, ["North", "Beta"], "N3"),
  row(3, ["South", "Gamma"], "S1"),
  row(4, ["South", "Gamma"], "S2"),
  row(5, ["South", "Alpha"], "S3"),
];

export const importStations = (by: Client, tallyId: string, stations: unknown, extra: object = {}) =>
  by.post(`/api/tallies/${tallyId}/stations/import`, { levels: LEVELS, stations, ...extra });

export async function tallyWithStations(owner: Client, teamId: string, stations: Row[] = sixStations()): Promise<string> {
  const { id } = await createTally(owner, teamId);
  ok(await importStations(owner, id, stations));
  return id;
}

/** Every station the caller can see, following the cursor to the end. */
export async function allStations(by: Client, tallyId: string, query: Record<string, string> = {}): Promise<Json[]> {
  const found: Json[] = [];
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({ limit: "200", ...query });
    if (cursor !== null) params.set("cursor", cursor);
    const page: Json = ok(await by.get(`/api/tallies/${tallyId}/stations?${params}`));
    found.push(...page.stations);
    cursor = page.nextCursor;
    if (cursor !== null && page.stations.length === 0) throw new Error("an empty page came with a cursor");
  } while (cursor !== null);
  return found;
}

export const codes = async (by: Client, tallyId: string, query: Record<string, string> = {}) =>
  (await allStations(by, tallyId, query)).map((station) => station.code).sort();

/** `{code: id}` for a tally, as the owner sees it. */
export async function stationIds(owner: Client, tallyId: string): Promise<Record<string, number>> {
  return Object.fromEntries((await allStations(owner, tallyId)).map((station) => [station.code, station.id]));
}

export async function areas(by: Client, tallyId: string, parentId?: number): Promise<Json[]> {
  const query = parentId === undefined ? "" : `?parentId=${parentId}`;
  return ok(await by.get(`/api/tallies/${tallyId}/areas${query}`)).areas;
}

export async function areaNamed(by: Client, tallyId: string, ...path: string[]): Promise<Json> {
  let found: Json;
  for (const name of path) {
    found = (await areas(by, tallyId, found?.id)).find((area) => area.name === name);
    if (!found) throw new Error(`no area ${name}`);
  }
  return found;
}

export async function assign(by: Client, tallyId: string, userId: string, ids: number[]): Promise<number> {
  return ok(await by.post(`/api/tallies/${tallyId}/assignments`, { userId, stationIds: ids })).added;
}

/**
 * Runs `work` with the clock moved forward. The Worker shares its globals with the tests, so this moves the
 * server's `Date` too. It checks that first: a server that takes the time from the database would otherwise
 * make an expiry test fail for a confusing reason.
 */
export async function later(milliseconds: number, probe: { owner: Client; teamId: string }, work: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + milliseconds });
  try {
    const { invitation } = await invite(probe.owner, probe.teamId, "checker");
    expect(
      Math.abs(Date.parse(invitation.createdAt) - Date.now()),
      "the server did not follow the moved clock, so this test cannot check expiry",
    ).toBeLessThan(60_000);
    await work();
  } finally {
    vi.useRealTimers();
  }
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
