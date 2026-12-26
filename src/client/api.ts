import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { Flag } from "../shared/checks";
import { store } from "./store";

export type Role = "owner" | "manager" | "collector" | "checker";
export type Status = "setup" | "practice" | "open" | "closed";
export interface User { id: string; username: string; displayName: string }
export interface Team { id: string; name: string; role: Role }
export interface Tally {
  id: string; teamId: string; name: string; country: string; electionDate: string;
  levels: string[]; stationCount: number; status: Status; visibility: string; createdAt: string;
}
export interface Member { userId: string; username: string; displayName: string; role: Role; joinedAt: string }
export interface Invitation { id: string; role: Role; maxUses: number; uses: number; expiresAt: string; createdAt: string }
export interface Area { id: number; parentId: number | null; level: number; name: string; stationCount: number }
export interface Station {
  id: number; areaId: number; code: string; name: string; registeredVoters: number | null;
  latitude: number | null; longitude: number | null; streams: number; areaPath: string[];
}
export interface Template {
  id: string; name: string; country: string; source: string; sourceDate: string; author: string;
  levels: string[]; stationCount: number; publishedAt: string; mine: boolean;
}
export interface Candidate { id?: string; name: string; party: string | null }
export interface Contest { id: string; name: string; areaId: number | null; areaName: string | null; candidates: Candidate[] }
export type Kind = "result" | "no_form" | "access_refused" | "not_opened";
export interface Sent { id: string; stationId: number; contestId: string | null; stream: number | null; kind: Kind; receivedAt: string }
/** Everything a collector's phone needs to work without a connection. */
export interface Bundle {
  tally: Tally; publicKey: string; sent: Sent[];
  contests: { id: string; name: string; candidates: { id: string; name: string; party: string | null }[] }[];
  stations: (Station & { contestIds: string[] })[];
}
export interface Submission {
  id: string; kind: Kind; station: { id: number; code: string; name: string }; contest: { id: string; name: string } | null; stream: number | null;
  flags: Flag[]; sentBy: { id: string; displayName: string } | null; receivedAt: string;
}
export interface SubmissionDetail extends Submission {
  station: Submission["station"] & { registeredVoters: number | null; areaPath: string[] };
  votes: { candidateId: string; name: string; party: string | null; votes: number }[];
  valid: number | null; rejected: number | null; cast: number | null; note: string | null; capturedAt: string | null; distance: number | null; photos: { id: string }[];
}
export interface Coverage { userId: string; displayName: string; stationCount: number }

export class Problem extends Error {
  constructor(readonly code: string, message: string, readonly field?: string, readonly body?: any) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const isFile = body instanceof Uint8Array;
  let response: Response;
  let result: any;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { "X-Vhota": "1", ...(body !== undefined && { "Content-Type": isFile ? "application/octet-stream" : "application/json" }) },
      body: body === undefined ? undefined : isFile ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body),
      // A weak signal can leave a request hanging. A large photo needs longer.
      signal: AbortSignal.timeout(isFile || method !== "GET" ? 120_000 : 15_000),
    });
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    try {
      result = JSON.parse(text);
    } catch {
      // Not from our server, for example the sign-in page of a public network.
    }
  } catch {
    const saved = method === "GET" && (await recall(path));
    if (saved) return saved as T;
    throw new Problem("offline", "No connection. Check your network and try again.");
  }
  if (response.ok && result) {
    if (method === "GET") await remember(path, result);
    return result;
  }
  const error = result?.error;
  if (error?.code === "unauthenticated") window.dispatchEvent(new Event("vhota:signed-out"));
  if (method === "GET" && (response.status === 403 || response.status === 404)) await store.delete("pages", path).catch(() => {});
  throw new Problem(error?.code ?? "internal", error?.message ?? "Something went wrong. Try again.", error?.field, result);
}

/** Only a collector's own pages stay on the phone. Nobody else needs to work without a connection. */
const isForCollecting = (path: string, result: any) =>
  path.endsWith("/collect") ||
  (path === "/me" && result.teams.some((team: Team) => team.role === "collector")) ||
  (/^\/teams\/[^/]+$/.test(path) && result.team.role === "collector") ||
  (/^\/tallies\/[^/]+$/.test(path) && result.role === "collector");
async function remember(path: string, result: unknown) {
  // Without storage, for example in a private window, the app still works while there is a connection.
  if (isForCollecting(path, result)) await store.put("pages", result, path).catch(() => {});
}
const recall = (path: string) => store.get("pages", path).catch(() => undefined);

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong. Try again.");

/** Loads data for a screen. The last data stays on screen while it reloads. */
export function useData<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: Problem }>({ path });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    api<T>("GET", path).then(
      (data) => current && setState({ path, data }),
      (error) => current && setState({ path, error }),
    );
    return () => {
      current = false;
    };
  }, [path, turn]);
  const reload = useCallback(() => setTurn((n) => n + 1), []);
  return state.path === path ? { data: state.data, error: state.error, reload } : { data: undefined, error: undefined, reload };
}

export interface Session { user: User; teams: Team[] }
export const SessionContext = createContext<{ session: Session; refresh: () => Promise<void> }>(null!);
export const useSession = () => useContext(SessionContext);
