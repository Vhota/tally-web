import { beforeAll, describe, expect, it } from "vitest";
import { Client, COOKIE, createTeam, fails, later, MINUTE, ok, ORIGIN, register, unique, User } from "./helpers";

const SLOW = 120_000;
const details = (extra: object = {}) => ({
  username: unique("new"),
  displayName: "Thandi",
  password: "a long enough password",
  ...extra,
});
const signUp = (extra: object = {}) => new Client().post("/api/auth/register", details(extra));

describe("registering", () => {
  it("creates the user, gives a recovery code and signs in", async () => {
    const client = new Client();
    const input = details();
    const res = await client.post("/api/auth/register", input);
    const body = ok(res, 201);
    expect(Object.keys(body).sort()).toEqual(["recoveryCode", "user"]);
    expect(body.user).toEqual({ id: expect.any(String), username: input.username, displayName: "Thandi" });
    expect(body.recoveryCode).toEqual(expect.any(String));
    expect(body.recoveryCode.length).toBeGreaterThan(0);
    expect(res.text).not.toContain(input.password);
    expect(ok(await client.get("/api/me"))).toEqual({ user: body.user, teams: [], operator: false });
  });

  it("sets a cookie that scripts, other sites and plain HTTP cannot use", async () => {
    const res = await signUp();
    ok(res, 201);
    const cookie = res.headers.getSetCookie().find((line) => line.startsWith(`${COOKIE}=`))!;
    const attributes = cookie.split(";").slice(1).map((part) => part.trim().toLowerCase());
    expect(attributes).toEqual(expect.arrayContaining(["httponly", "secure", "samesite=strict", "path=/"]));
    expect(attributes.some((part) => part.startsWith("domain"))).toBe(false);
  });

  it("stores the username in lower case and refuses it again in any case", async () => {
    const username = unique("mixed");
    expect(ok(await signUp({ username: username.toUpperCase() }), 201).user.username).toBe(username);
    fails(await signUp({ username }), 409, "conflict");
    fails(await signUp({ username: username.toUpperCase() }), 409, "conflict");
  });

  it("gives a username to only one of two people asking at once", async () => {
    const username = unique("race");
    const results = await Promise.all([signUp({ username }), signUp({ username })]);
    expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
  });

  const letters = (length: number) => unique("x").replace(/-/g, "").padEnd(length, "z").slice(0, length);
  it.each([
    ["username of 3", () => ({ username: Math.random().toString(36).slice(2, 5).padEnd(3, "q") })],
    ["username of 30", () => ({ username: letters(30) })],
    ["displayName of 1", () => ({ displayName: "T" })],
    ["displayName of 60", () => ({ displayName: "T".repeat(60) })],
    ["password of 12", () => ({ password: "abcdefghij12" })],
    ["password of 200", () => ({ password: "p".repeat(200) })],
  ])("accepts a %s", async (_name, extra) => {
    ok(await signUp(extra()), 201);
  });

  it.each([
    ["username of 2", { username: "ab" }],
    ["username of 31", { username: "a".repeat(31) }],
    ["username with a space inside", { username: "two words" }],
    ["username with a dot", { username: "first.last" }],
    ["username with an accent", { username: "zoé-long" }],
    ["missing username", { username: undefined }],
    ["username that is not text", { username: 12345 }],
    ["blank displayName", { displayName: "   " }],
    ["displayName of 61", { displayName: "T".repeat(61) }],
    ["password of 11", { password: "abcdefghij1" }],
    ["password of 201", { password: "p".repeat(201) }],
    ["missing password", { password: undefined }],
    ["password equal to the username", { username: "same-as-the-other", password: "same-as-the-other" }],
  ])("refuses a %s", async (_name, extra) => {
    fails(await signUp(extra), 400, "invalid");
  });

  it("tidies the display name: trimmed, single spaces, NFC", async () => {
    const body = ok(await signUp({ displayName: "  Zoe\u0301 \t  Nkosi " }), 201);
    expect(body.user.displayName).toBe("Zo\u00e9 Nkosi");
  });

  it.each(["", "{", "null", "[]", '"text"'])("answers 400 for the body %j", async (raw) => {
    fails(await new Client().request("POST", "/api/auth/register", { raw }), 400, "invalid");
  });
});

describe("signing in and out", () => {
  let user: User;
  beforeAll(async () => {
    user = await register("signin");
  }, SLOW);

  it("signs in with the right password", async () => {
    const client = user.otherBrowser();
    const body = ok(await client.post("/api/auth/login", { username: user.username, password: user.password }));
    expect(body).toEqual({ user: { id: user.id, username: user.username, displayName: user.displayName } });
    expect(ok(await client.get("/api/me")).user.id).toBe(user.id);
  });

  it("does not reveal whether a username exists", async () => {
    const client = new Client();
    const wrong = await client.post("/api/auth/login", { username: user.username, password: "not the password" });
    const unknown = await client.post("/api/auth/login", { username: unique("ghost"), password: "not the password" });
    fails(wrong, 401, "bad_credentials");
    fails(unknown, 401, "bad_credentials");
    expect(unknown.body).toEqual(wrong.body);
    const wrongCode = await client.post("/api/auth/recover", {
      username: user.username, recoveryCode: "wrong", newPassword: "another long password",
    });
    const unknownCode = await client.post("/api/auth/recover", {
      username: unique("ghost"), recoveryCode: "wrong", newPassword: "another long password",
    });
    fails(wrongCode, 401, "bad_credentials");
    expect(unknownCode.status).toBe(401);
    expect(unknownCode.body).toEqual(wrongCode.body);
    expect(client.cookie).toBeNull();
  });

  it("refuses a missing or made-up session", async () => {
    const client = new Client();
    fails(await client.get("/api/me"), 401, "unauthenticated");
    client.cookie = "made-up-session";
    fails(await client.get("/api/me"), 401, "unauthenticated");
    client.cookie = user.id;
    fails(await client.get("/api/me"), 401, "unauthenticated");
  });

  it("ends the session on the server when signing out, and only that one", async () => {
    const one = await user.signInElsewhere();
    const two = await user.signInElsewhere();
    const kept = one.cookie;
    ok(await one.post("/api/auth/logout"), 204);
    one.cookie = kept;
    fails(await one.get("/api/me"), 401, "unauthenticated");
    ok(await two.get("/api/me"));
  });

  it("ends every session of this user, and nobody else's, with logout-all", async () => {
    const person = await register("everywhere");
    const phone = await person.signInElsewhere();
    const [cookieA, cookieB] = [person.cookie, phone.cookie];
    ok(await phone.post("/api/auth/logout-all"), 204);
    person.cookie = cookieA;
    phone.cookie = cookieB;
    fails(await person.get("/api/me"), 401, "unauthenticated");
    fails(await phone.get("/api/me"), 401, "unauthenticated");
    ok(await user.get("/api/me"));
  });
});

describe("changing the password", () => {
  it("ends every other session and stops the old password", async () => {
    const user = await register("change");
    const phone = await user.signInElsewhere();
    const newPassword = "a completely new password";
    ok(await user.post("/api/auth/password", { currentPassword: user.password, newPassword }), 204);
    ok(await user.get("/api/me"));
    fails(await phone.get("/api/me"), 401, "unauthenticated");
    const login = (password: string) => user.otherBrowser().post("/api/auth/login", { username: user.username, password });
    fails(await login(user.password), 401, "bad_credentials");
    ok(await login(newPassword));
  }, SLOW);

  it("needs the current password and a valid new one, and otherwise changes nothing", async () => {
    const user = await register("nochange");
    const phone = await user.signInElsewhere();
    const change = (currentPassword: string, newPassword: string) =>
      user.post("/api/auth/password", { currentPassword, newPassword });
    fails(await change("not my password", "a completely new password"), 401, "bad_credentials");
    fails(await change(user.password, "elevenchars"), 400, "invalid");
    fails(await change(user.password, "p".repeat(201)), 400, "invalid");
    fails(await change(user.password, user.username), 400, "invalid");
    ok(await phone.get("/api/me"));
    await user.signInElsewhere();
  }, SLOW);
});

describe("recovering an account", () => {
  const recover = (user: User, recoveryCode: string, newPassword: string, client = user.otherBrowser()) =>
    client.post("/api/auth/recover", { username: user.username, recoveryCode, newPassword });

  it("ends every earlier session, replaces the code and the password, and signs in", async () => {
    const user = await register("recover");
    const phone = await user.signInElsewhere();
    const client = user.otherBrowser();
    const body = ok(await recover(user, user.recoveryCode, "first new password", client));
    expect(body.user).toEqual({ id: user.id, username: user.username, displayName: user.displayName });
    expect(body.recoveryCode).toEqual(expect.any(String));
    expect(body.recoveryCode).not.toBe(user.recoveryCode);
    ok(await client.get("/api/me"));
    fails(await user.get("/api/me"), 401, "unauthenticated");
    fails(await phone.get("/api/me"), 401, "unauthenticated");
    const old = await user.otherBrowser().post("/api/auth/login", { username: user.username, password: user.password });
    fails(old, 401, "bad_credentials");
    fails(await recover(user, user.recoveryCode, "second new password"), 401, "bad_credentials");
    ok(await recover(user, body.recoveryCode, "third new password"));
  }, SLOW);

  it("does not use up the code when the new password is refused", async () => {
    const user = await register("recoverbad");
    fails(await recover(user, user.recoveryCode, "elevenchars"), 400, "invalid");
    ok(await user.get("/api/me"));
    ok(await recover(user, user.recoveryCode, "a good new password"));
  }, SLOW);

  it("does not accept another person's code", async () => {
    const [user, other] = [await register("mine"), await register("theirs")];
    fails(await recover(user, other.recoveryCode, "a good new password"), 401, "bad_credentials");
    ok(await user.get("/api/me"));
  }, SLOW);

  it("lets a code work only once, even when used twice at the same moment", async () => {
    const user = await register("recoverrace");
    const results = await Promise.all([
      recover(user, user.recoveryCode, "password number one"),
      recover(user, user.recoveryCode, "password number two"),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 401]);
  }, SLOW);
});

describe("throttling", () => {
  const failLogin = (client: Client, username: string) =>
    client.post("/api/auth/login", { username, password: "guess after guess" });

  // Whether the 11th failure itself answers 401 or 429 is left open by the contract, so it is not asserted.
  it("still lets the person in after exactly 10 failures", async () => {
    const user = await register("ten");
    const client = new Client();
    for (let i = 0; i < 10; i++) fails(await failLogin(client, user.username), 401, "bad_credentials");
    ok(await client.post("/api/auth/login", { username: user.username, password: user.password }));
  }, SLOW);

  it("refuses even the right password or code after 11 failures, but only from that address, for 15 minutes", async () => {
    const user = await register("eleven");
    const teamId = await createTeam(user);
    const attacker = new Client();
    for (let i = 0; i < 11; i++) await failLogin(attacker, user.username);
    const right = { username: user.username, password: user.password };
    fails(await attacker.post("/api/auth/login", right), 429, "too_many_attempts");
    const recovery = { username: user.username, recoveryCode: user.recoveryCode, newPassword: "taken over by me" };
    fails(await attacker.post("/api/auth/recover", recovery), 429, "too_many_attempts");
    expect(attacker.cookie).toBeNull();

    ok(await user.get("/api/me"));
    ok(await new Client().post("/api/auth/login", right));

    await later(16 * MINUTE, { owner: user, teamId }, async () => {
      ok(await attacker.post("/api/auth/login", right));
    });
  }, SLOW);

  it("counts failed logins and failed recoveries together", async () => {
    const user = await register("together");
    const attacker = new Client();
    for (let i = 0; i < 6; i++) await failLogin(attacker, user.username);
    for (let i = 0; i < 5; i++) {
      await attacker.post("/api/auth/recover", {
        username: user.username, recoveryCode: `guess-${i}`, newPassword: "a good new password",
      });
    }
    const res = await attacker.post("/api/auth/login", { username: user.username, password: user.password });
    fails(res, 429, "too_many_attempts");
  }, SLOW);

  it("treats a username that does not exist the same way", async () => {
    const attacker = new Client();
    const ghost = unique("ghost");
    for (let i = 0; i < 11; i++) await failLogin(attacker, ghost);
    fails(await failLogin(attacker, ghost), 429, "too_many_attempts");
  }, SLOW);
});

describe("requests forged by another site", () => {
  it.each([
    ["without X-Vhota", { "X-Vhota": null }],
    ["with a foreign Origin", { Origin: "https://evil.example" }],
    ["with an Origin that only starts the same", { Origin: `${ORIGIN}.evil.example` }],
    ["with the Origin null", { Origin: "null" }],
  ])("refuses registering and signing in %s", async (_name, headers: Record<string, string | null>) => {
    const client = new Client();
    const input = details();
    fails(await client.post("/api/auth/register", input, { headers }), 403, "csrf");
    expect(client.cookie).toBeNull();
    ok(await client.post("/api/auth/register", input), 201);
    const other = new Client();
    fails(await other.post("/api/auth/login", { username: input.username, password: input.password }, { headers }), 403, "csrf");
    expect(other.cookie).toBeNull();
    // Signing someone out from another site is a nuisance too.
    fails(await client.post("/api/auth/logout-all", undefined, { headers }), 403, "csrf");
    ok(await client.get("/api/me"));
  }, SLOW);

  it("accepts the site's own Origin", async () => {
    const res = await new Client().post("/api/auth/register", details(), { headers: { Origin: ORIGIN } });
    ok(res, 201);
  });
});
