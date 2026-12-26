import { type Ctx, forbidden, notFound } from "./http";

export const ROLES = ["owner", "manager", "collector", "checker"] as const;
export type Role = (typeof ROLES)[number];

/**
 * Runs statements as one transaction, but only while the caller still has one of these roles. The role may
 * have been taken away since it was first checked, for example while a slow request was still arriving.
 */
export async function commit<T = unknown>(c: Ctx, teamId: string, allowed: readonly Role[], statements: D1PreparedStatement[]) {
  // A statement cannot refuse by itself, so this one fails on purpose, which undoes the whole batch.
  const guard = c.env.DB.prepare(
    `SELECT CASE WHEN EXISTS (SELECT 1 FROM members WHERE team_id = ?1 AND user_id = ?2 AND role IN (SELECT value FROM json_each(?3)))
     THEN 1 ELSE json('role lost:' || ?1) END`,
  ).bind(teamId, c.get("user").id, JSON.stringify(allowed));
  try {
    return (await c.env.DB.batch<T>([guard as D1PreparedStatement, ...statements])).slice(1);
  } catch (error) {
    if (!/malformed JSON/.test(String((error as Error)?.message))) throw error;
    await teamRole(c, teamId, ...allowed);
    throw forbidden();
  }
}

/** The caller's role, or 404 when they are not in the team: outsiders must not learn that it exists. */
export async function teamRole(c: Ctx, teamId: string, ...allowed: Role[]): Promise<Role> {
  const member = await c.env.DB.prepare("SELECT role FROM members WHERE team_id = ? AND user_id = ?")
    .bind(teamId, c.get("user").id)
    .first<{ role: Role }>();
  if (!member) throw notFound();
  if (allowed.length && !allowed.includes(member.role)) throw forbidden();
  return member.role;
}

export interface TallyRow {
  id: string;
  teamId: string;
  structureId: string;
  name: string;
  country: string;
  electionDate: string;
  levels: string;
  stationCount: number;
  status: string;
  visibility: string;
  createdAt: string;
}

/** Selects tallies as one member sees them. Its two parameters are both the caller's user id. */
export const SELECT_TALLY = `
  SELECT t.id, t.team_id AS teamId, t.structure_id AS structureId, t.name, t.country, t.election_date AS electionDate,
    s.levels, t.status, t.visibility, t.created_at AS createdAt, m.role,
    CASE m.role WHEN 'collector'
      THEN (SELECT count(*) FROM assignments a WHERE a.tally_id = t.id AND a.user_id = ?)
      ELSE s.station_count END AS stationCount
  FROM tallies t JOIN structures s ON s.id = t.structure_id JOIN members m ON m.team_id = t.team_id AND m.user_id = ?`;

export async function tallyFor(c: Ctx, tallyId: string, ...allowed: Role[]): Promise<{ tally: TallyRow; role: Role }> {
  const userId = c.get("user").id;
  const row = await c.env.DB.prepare(`${SELECT_TALLY} WHERE t.id = ?`)
    .bind(userId, userId, tallyId)
    .first<TallyRow & { role: Role }>();
  if (!row) throw notFound();
  if (allowed.length && !allowed.includes(row.role)) throw forbidden();
  const { role, ...tally } = row;
  return { tally, role };
}

export const showTally = ({ id, teamId, name, country, electionDate, levels, stationCount, status, visibility, createdAt }: TallyRow) => ({
  id, teamId, name, country, electionDate, levels: JSON.parse(levels) as string[], stationCount, status, visibility, createdAt,
});
