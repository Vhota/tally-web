import { Hono } from "hono";
import { commit, type Role, ROLES, SELECT_TALLY, showTally, type TallyRow, teamRole } from "./access";
import { signedIn } from "./auth";
import { hashToken, newId, randomToken } from "./crypto";
import { ApiError, type App, type Ctx, forbidden, isUniqueViolation, notFound, readBody } from "./http";
import { note } from "./log";
import { oneOf, text, wholeNumber } from "./validate";

const SELECT_MEMBER = `
  SELECT m.user_id AS userId, u.username, u.display_name AS displayName, m.role, m.joined_at AS joinedAt
  FROM members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ?`;
interface Member {
  userId: string;
  username: string;
  displayName: string;
  role: Role;
  joinedAt: string;
}

const findMember = async (c: Ctx, teamId: string, userId: string) => {
  const member = await c.env.DB.prepare(`${SELECT_MEMBER} AND m.user_id = ?`).bind(teamId, userId).first<Member>();
  if (!member) throw notFound();
  return member;
};
const lastOwner = () => new ApiError("conflict", "A team needs at least one owner. Make someone else an owner first.");

/** True for anyone who is not an owner, and for an owner while there is another one. */
const NOT_LAST_OWNER = "(role <> 'owner' OR (SELECT count(*) FROM members o WHERE o.team_id = members.team_id AND o.role = 'owner') > 1)";

const justChanged = () => new ApiError("conflict", "This person was just changed. Try again.");

/** Statements that must follow any change to a member: no assignments unless they are still a collector. */
const dropAssignments = (c: Ctx, teamId: string, userId: string) =>
  c.env.DB.prepare(
    `DELETE FROM assignments WHERE user_id = ?1 AND tally_id IN (SELECT id FROM tallies WHERE team_id = ?2)
     AND NOT EXISTS (SELECT 1 FROM members WHERE team_id = ?2 AND user_id = ?1 AND role = 'collector')`,
  ).bind(userId, teamId);
/**
 * Someone who leaves or loses a role may hold invitation links, so every open link stops working. It comes right
 * after the note about them, and does nothing when that was not written.
 */
const dropInvitations = (c: Ctx, teamId: string) => c.env.DB.prepare("DELETE FROM invitations WHERE team_id = ? AND (SELECT changes()) > 0").bind(teamId);

const SELECT_INVITATION = `
  SELECT id, role, max_uses AS maxUses, uses, expires_at AS expiresAt, created_at AS createdAt FROM invitations`;

export const teams = new Hono<App>()
  .use(signedIn)
  .post("/", async (c) => {
    const name = text((await readBody(c)).name, "name");
    const id = newId();
    const now = new Date().toISOString();
    const db = c.env.DB;
    await db.batch([
      db.prepare("INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)").bind(id, name, now),
      db.prepare("INSERT INTO members (team_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, c.get("user").id, now),
      note(c, id, null, "team.create", { name }),
    ]);
    return c.json({ team: { id, name, role: "owner" } }, 201);
  })
  .get("/:teamId", async (c) => {
    const teamId = c.req.param("teamId");
    const role = await teamRole(c, teamId);
    const db = c.env.DB;
    const userId = c.get("user").id;
    const team = await db.prepare("SELECT name FROM teams WHERE id = ?").bind(teamId).first<{ name: string }>();
    const tallies = await db
      .prepare(`${SELECT_TALLY} WHERE t.team_id = ? ORDER BY t.election_date DESC, t.created_at DESC`)
      .bind(userId, userId, teamId)
      .all<TallyRow>();
    return c.json({ team: { id: teamId, name: team!.name, role }, tallies: tallies.results.map(showTally) });
  })
  .patch("/:teamId", async (c) => {
    const teamId = c.req.param("teamId");
    const role = await teamRole(c, teamId, "owner");
    const name = text((await readBody(c)).name, "name");
    await commit(c, teamId, ["owner"], [
      c.env.DB.prepare("UPDATE teams SET name = ?1 WHERE id = ?2 AND name <> ?1").bind(name, teamId),
      note(c, teamId, null, "team.rename", { name }),
    ]);
    return c.json({ team: { id: teamId, name, role } });
  })

  .get("/:teamId/members", async (c) => {
    const teamId = c.req.param("teamId");
    await teamRole(c, teamId, "owner", "manager");
    const members = await c.env.DB.prepare(`${SELECT_MEMBER} ORDER BY m.joined_at, u.username`).bind(teamId).all<Member>();
    return c.json({ members: members.results });
  })
  .patch("/:teamId/members/:userId", async (c) => {
    const { teamId, userId } = c.req.param();
    await teamRole(c, teamId, "owner");
    const role = oneOf((await readBody(c)).role, "role", ROLES);
    const before = await findMember(c, teamId, userId);
    if (before.role !== role) {
      const db = c.env.DB;
      const [changed] = await commit(c, teamId, ["owner"], [
        db.prepare(`UPDATE members SET role = ? WHERE team_id = ? AND user_id = ? AND role = ? AND ${NOT_LAST_OWNER}`).bind(role, teamId, userId, before.role),
        note(c, teamId, null, "member.role", { userId, from: before.role, to: role }),
        ...(before.role === "owner" || before.role === "manager" ? [dropInvitations(c, teamId)] : []),
        dropAssignments(c, teamId, userId),
      ]);
      if (!changed!.meta.changes) throw before.role === "owner" ? lastOwner() : justChanged();
    }
    return c.json({ member: await findMember(c, teamId, userId) });
  })
  .delete("/:teamId/members/:userId", async (c) => {
    const { teamId, userId } = c.req.param();
    const role = await teamRole(c, teamId);
    const self = userId === c.get("user").id;
    if (!self && role !== "owner" && role !== "manager") throw forbidden();
    const member = await findMember(c, teamId, userId);
    if (!self && role === "manager" && (member.role === "owner" || member.role === "manager")) throw forbidden();
    const db = c.env.DB;
    const [removed] = await commit(c, teamId, self ? ROLES : member.role === "owner" || member.role === "manager" ? ["owner"] : ["owner", "manager"], [
      db.prepare(`DELETE FROM members WHERE team_id = ? AND user_id = ? AND role = ? AND ${NOT_LAST_OWNER}`).bind(teamId, userId, member.role),
      note(c, teamId, null, "member.remove", { userId, role: member.role }),
      // A collector or checker who leaves by choice should not be able to cancel everyone else's links.
      ...(self && (role === "collector" || role === "checker") ? [] : [dropInvitations(c, teamId)]),
      dropAssignments(c, teamId, userId),
    ]);
    if (!removed!.meta.changes) throw member.role === "owner" ? lastOwner() : justChanged();
    return c.body(null, 204);
  })

  .post("/:teamId/members/:userId/sign-out", async (c) => {
    const { teamId, userId } = c.req.param();
    const role = await teamRole(c, teamId, "owner", "manager");
    const member = await findMember(c, teamId, userId);
    const leads = member.role === "owner" || member.role === "manager";
    if (role === "manager" && leads) throw forbidden();
    await commit(c, teamId, leads ? ["owner"] : ["owner", "manager"], [
      c.env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND EXISTS (SELECT 1 FROM members WHERE team_id = ? AND user_id = ? AND role = ?)")
        .bind(userId, teamId, userId, member.role),
      note(c, teamId, null, "member.sign_out", { userId }),
    ]);
    return c.body(null, 204);
  })

  .post("/:teamId/invitations", async (c) => {
    const teamId = c.req.param("teamId");
    const myRole = await teamRole(c, teamId, "owner", "manager");
    const body = await readBody(c);
    const role = oneOf(body.role, "role", ["manager", "collector", "checker"]);
    if (role === "manager" && myRole !== "owner") throw forbidden();
    const maxUses = body.maxUses === undefined ? 1 : wholeNumber(body.maxUses, "maxUses", 1, 1000);
    const hours = body.expiresInHours === undefined ? 72 : wholeNumber(body.expiresInHours, "expiresInHours", 1, 720);
    const now = Date.now();
    const token = randomToken();
    const invitation = {
      id: newId(), role, maxUses, uses: 0,
      expiresAt: new Date(now + hours * 3_600_000).toISOString(),
      createdAt: new Date(now).toISOString(),
    };
    const insert = c.env.DB.prepare(
      "INSERT INTO invitations (id, team_id, token_hash, role, max_uses, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(invitation.id, teamId, hashToken(token), role, maxUses, invitation.expiresAt, invitation.createdAt);
    await commit(c, teamId, role === "manager" ? ["owner"] : ["owner", "manager"], [
      insert,
      note(c, teamId, null, "invitation.create", { invitationId: invitation.id, role, maxUses, expiresAt: invitation.expiresAt }),
    ]);
    return c.json({ invitation, token }, 201);
  })
  .get("/:teamId/invitations", async (c) => {
    const teamId = c.req.param("teamId");
    await teamRole(c, teamId, "owner", "manager");
    const active = await c.env.DB.prepare(`${SELECT_INVITATION} WHERE team_id = ? AND uses < max_uses AND expires_at > ? ORDER BY created_at DESC`)
      .bind(teamId, new Date().toISOString())
      .all();
    return c.json({ invitations: active.results });
  })
  .delete("/:teamId/invitations/:id", async (c) => {
    const { teamId, id } = c.req.param();
    await teamRole(c, teamId, "owner", "manager");
    const [deleted] = await commit(c, teamId, ["owner", "manager"], [
      c.env.DB.prepare("DELETE FROM invitations WHERE id = ? AND team_id = ?").bind(id, teamId),
      note(c, teamId, null, "invitation.cancel", { invitationId: id }),
    ]);
    if (!deleted!.meta.changes) throw notFound();
    return c.body(null, 204);
  });

const OPEN = "i.token_hash = ? AND i.uses < i.max_uses AND i.expires_at > ?";
const badLink = () => new ApiError("not_found", "This invitation link has expired, was cancelled or has been used.");
const tokenHash = async (c: Ctx) => {
  const { token } = await readBody(c);
  if (typeof token !== "string") throw badLink();
  return hashToken(token);
};

export const invitations = new Hono<App>()
  .post("/preview", async (c) => {
    const found = await c.env.DB.prepare(
      `SELECT t.name AS teamName, i.role FROM invitations i JOIN teams t ON t.id = i.team_id WHERE ${OPEN}`,
    )
      .bind(await tokenHash(c), new Date().toISOString())
      .first();
    if (!found) throw badLink();
    return c.json(found);
  })
  .post("/accept", signedIn, async (c) => {
    const db = c.env.DB;
    const hash = await tokenHash(c);
    const now = new Date().toISOString();
    const userId = c.get("user").id;
    const found = await db
      .prepare(`SELECT t.id, t.name, i.role FROM invitations i JOIN teams t ON t.id = i.team_id WHERE ${OPEN}`)
      .bind(hash, now)
      .first<{ id: string; name: string; role: Role }>();
    if (!found) throw badLink();
    try {
      // One transaction: joining twice breaks the primary key, which also undoes the use of the link.
      const [joined] = await db.batch([
        db
          .prepare(`INSERT INTO members (team_id, user_id, role, joined_at) SELECT i.team_id, ?, i.role, ? FROM invitations i WHERE ${OPEN}`)
          .bind(userId, now, hash, now),
        note(c, found.id, null, "member.join", { userId, role: found.role }),
        db.prepare("UPDATE invitations SET uses = uses + 1 WHERE token_hash = ? AND uses < max_uses AND expires_at > ?").bind(hash, now),
      ]);
      if (!joined!.meta.changes) throw badLink();
    } catch (error) {
      throw isUniqueViolation(error) ? new ApiError("conflict", "You are already in this team.") : error;
    }
    return c.json({ team: found });
  });
