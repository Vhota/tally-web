import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { getCookie, setCookie } from "hono/cookie";
import { checkPassword, hashPassword, hashRecoveryCode, hashToken, keyedHash, newId, newRecoveryCode, randomToken } from "./crypto";
import { ApiError, type App, type Ctx, invalid, isUniqueViolation, readBody } from "./http";
import { text } from "./validate";

const COOKIE = "__Host-vhota";
const SESSION_DAYS = 30;
const MINUTE = 60_000;

const setSession = (c: Ctx, token: string, maxAge = SESSION_DAYS * 86_400) =>
  setCookie(c, COOKIE, token, { path: "/", httpOnly: true, secure: true, sameSite: "Strict", maxAge });

/** The session is only created while the password is still the one that was checked. */
function newSession(c: Ctx, userId: string, passwordHash: string) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  return {
    token,
    insert: c.env.DB.prepare(
      "INSERT INTO sessions (token_hash, user_id, expires_at) SELECT ?, id, ? FROM users WHERE id = ? AND password_hash = ?",
    ).bind(hashToken(token), expires, userId, passwordHash),
  };
}

export const signedIn = createMiddleware<App>(async (c, next) => {
  const token = getCookie(c, COOKIE);
  const hash = token ? hashToken(token) : "";
  const user =
    token &&
    (await c.env.DB.prepare(
      `SELECT u.id, u.username, u.display_name AS displayName FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
      .bind(hash, new Date().toISOString())
      .first<App["Variables"]["user"]>());
  if (!user) throw new ApiError("unauthenticated", "Sign in to continue.");
  c.set("user", user);
  c.set("sessionHash", hash);
  await next();
});

/** One home or phone usually holds a whole /64 of IPv6 addresses, so those count as one. */
export function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head.split(":").filter(Boolean);
  const right = tail?.split(":").filter(Boolean) ?? [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/, "")).join(":");
}

/**
 * Counts an attempt before the slow work starts, so that many guesses sent at the same moment are counted
 * too. Call the returned function when the attempt should not count after all.
 */
export async function throttle(c: Ctx, name: string, limit: number, windowMinutes: number): Promise<() => Promise<unknown>> {
  const db = c.env.DB;
  const address = network(c.req.header("CF-Connecting-IP") ?? "unknown");
  const bucket = keyedHash(c.env.APP_SECRET, `${name}|${address}`);
  const now = Date.now();
  const [, inserted] = await db.batch<{ id: number }>([
    db.prepare("DELETE FROM attempts WHERE at < ?").bind(now - 60 * MINUTE),
    db.prepare("INSERT INTO attempts (bucket, at) VALUES (?, ?) RETURNING id").bind(bucket, now),
  ]);
  const id = inserted!.results[0]!.id;
  const forget = () => db.prepare("DELETE FROM attempts WHERE id = ?").bind(id).run();
  const earlier = await db
    .prepare("SELECT count(*) AS n FROM attempts WHERE bucket = ? AND at > ? AND id < ?")
    .bind(bucket, now - windowMinutes * MINUTE, id)
    .first<{ n: number }>();
  if (earlier!.n > limit) {
    await forget();
    throw new ApiError("too_many_attempts", "Too many attempts. Wait a few minutes and try again.");
  }
  return forget;
}

function username(value: unknown): string {
  const name = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z0-9_-]{3,30}$/.test(name)) {
    throw invalid("username", "A username has 3 to 30 characters: letters, numbers, - and _.");
  }
  return name;
}

/** Passwords are used exactly as typed: changing one silently could lock the person out. */
function newPassword(value: unknown, field: string, name: string): string {
  if (typeof value !== "string" || value.length < 12 || value.length > 200) {
    throw invalid(field, "A password has 12 to 200 characters. A few unrelated words work well.");
  }
  if (value.toLowerCase() === name) throw invalid(field, "The password cannot be the same as the username.");
  return value;
}

const wrong = () => new ApiError("bad_credentials", "Those details do not match an account.");
const given = (value: unknown) => (typeof value === "string" && value.length <= 200 ? value : "");

const HAS_PASSWORD = "EXISTS (SELECT 1 FROM users WHERE id = ? AND password_hash = ?)";
const HAS_SESSION = "EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?)";

/** Checks the password of the person signed in, and returns its stored hash. */
async function checkOwnPassword(c: Ctx, password: unknown): Promise<string> {
  const stored = await c.env.DB.prepare("SELECT password_hash AS hash FROM users WHERE id = ?").bind(c.get("user").id).first<{ hash: string }>();
  if (!stored || !(await checkPassword(given(password), stored.hash))) throw wrong();
  return stored.hash;
}

export const auth = new Hono<App>()
  .post("/register", async (c) => {
    const body = await readBody(c);
    const name = username(body.username);
    const displayName = text(body.displayName, "display name", 1, 60);
    const password = newPassword(body.password, "password", name);
    const db = c.env.DB;
    // High enough for a training day on one network, low enough to stop someone testing names in bulk.
    await throttle(c, "register", 300, 60);
    if (await db.prepare("SELECT 1 FROM users WHERE username = ?").bind(name).first()) throw taken();
    const id = newId();
    const recoveryCode = newRecoveryCode();
    const passwordHash = await hashPassword(password);
    const session = newSession(c, id, passwordHash);
    try {
      await db.batch([
        db
          .prepare("INSERT INTO users (id, username, display_name, password_hash, recovery_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(id, name, displayName, passwordHash, hashRecoveryCode(recoveryCode), new Date().toISOString()),
        session.insert,
      ]);
    } catch (error) {
      throw isUniqueViolation(error) ? taken() : error;
    }
    setSession(c, session.token);
    return c.json({ user: { id, username: name, displayName }, recoveryCode }, 201);
  })

  .post("/login", async (c) => {
    const body = await readBody(c);
    const name = given(body.username).trim().toLowerCase();
    const forget = await throttle(c, `login|${name}`, 10, 15);
    const db = c.env.DB;
    const user = await db
      .prepare("SELECT id, username, display_name AS displayName, password_hash AS hash FROM users WHERE username = ?")
      .bind(name)
      .first<{ id: string; username: string; displayName: string; hash: string }>();
    if (!(await checkPassword(given(body.password), user?.hash)) || !user) throw wrong();
    const session = newSession(c, user.id, user.hash);
    const [, created] = await db.batch([db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(new Date().toISOString()), session.insert]);
    if (!created!.meta.changes) throw wrong(); // The password was changed a moment ago.
    await forget();
    setSession(c, session.token);
    return c.json({ user: { id: user.id, username: user.username, displayName: user.displayName } });
  })

  .post("/recover", async (c) => {
    const body = await readBody(c);
    const name = given(body.username).trim().toLowerCase();
    const password = newPassword(body.newPassword, "newPassword", name);
    const forget = await throttle(c, `login|${name}`, 10, 15);
    const db = c.env.DB;
    const oldHash = hashRecoveryCode(given(body.recoveryCode));
    const find = db
      .prepare("SELECT id, username, display_name AS displayName FROM users WHERE username = ? AND recovery_hash = ?")
      .bind(name, oldHash);
    const user = await find.first<App["Variables"]["user"]>();
    if (!user) throw wrong();
    const recoveryCode = newRecoveryCode();
    const passwordHash = await hashPassword(password);
    const session = newSession(c, user.id, passwordHash);
    const [changed] = await db.batch([
      db
        .prepare("UPDATE users SET password_hash = ?, recovery_hash = ? WHERE id = ? AND recovery_hash = ?")
        .bind(passwordHash, hashRecoveryCode(recoveryCode), user.id, oldHash),
      db.prepare(`DELETE FROM sessions WHERE user_id = ? AND ${HAS_PASSWORD}`).bind(user.id, user.id, passwordHash),
      session.insert,
    ]);
    if (!changed!.meta.changes) throw wrong(); // Someone else used the code a moment ago.
    await forget();
    setSession(c, session.token);
    return c.json({ user, recoveryCode });
  })

  .post("/logout", signedIn, async (c) => {
    await c.env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(c.get("sessionHash")).run();
    setSession(c, "", 0);
    return c.body(null, 204);
  })

  .post("/logout-all", signedIn, async (c) => {
    await c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(c.get("user").id).run();
    setSession(c, "", 0);
    return c.body(null, 204);
  })

  .post("/password", signedIn, async (c) => {
    const body = await readBody(c);
    const user = c.get("user");
    const password = newPassword(body.newPassword, "newPassword", user.username);
    const forget = await throttle(c, `login|${user.username}`, 10, 15);
    const db = c.env.DB;
    const oldHash = await checkOwnPassword(c, body.currentPassword);
    const passwordHash = await hashPassword(password);
    const [changed] = await db.batch([
      db
        .prepare(`UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ? AND ${HAS_SESSION}`)
        .bind(passwordHash, user.id, oldHash, c.get("sessionHash")),
      db
        .prepare(`DELETE FROM sessions WHERE user_id = ? AND token_hash <> ? AND ${HAS_PASSWORD}`)
        .bind(user.id, c.get("sessionHash"), user.id, passwordHash),
    ]);
    if (!changed!.meta.changes) throw wrong();
    await forget();
    return c.body(null, 204);
  })

  .post("/recovery-code", signedIn, async (c) => {
    const body = await readBody(c);
    const user = c.get("user");
    const forget = await throttle(c, `login|${user.username}`, 10, 15);
    const hash = await checkOwnPassword(c, body.password);
    const recoveryCode = newRecoveryCode();
    const changed = await c.env.DB.prepare(`UPDATE users SET recovery_hash = ? WHERE id = ? AND password_hash = ? AND ${HAS_SESSION}`)
      .bind(hashRecoveryCode(recoveryCode), user.id, hash, c.get("sessionHash"))
      .run();
    if (!changed.meta.changes) throw wrong();
    await forget();
    return c.json({ recoveryCode });
  });

const taken = () => new ApiError("conflict", "That username is taken.", "username");
