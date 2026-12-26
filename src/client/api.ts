import { createContext, useCallback, useContext, useEffect, useState } from "react";

export type Role = "owner" | "manager" | "collector" | "checker";
export interface User { id: string; username: string; displayName: string }
export interface Team { id: string; name: string; role: Role }
export interface Tally {
  id: string; teamId: string; name: string; country: string; electionDate: string;
  levels: string[]; stationCount: number; status: string; visibility: string; createdAt: string;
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
export interface Coverage { userId: string; displayName: string; stationCount: number }

export class Problem extends Error {
  constructor(readonly code: string, message: string, readonly field?: string, readonly body?: any) {
    super(message);
  }
}

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { "X-Vhota": "1", ...(body !== undefined && { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Problem("offline", "No connection. Check your network and try again.");
  }
  if (response.status === 204) return undefined as T;
  const result: any = await response.json().catch(() => null);
  if (response.ok && result) return result;
  const error = result?.error;
  if (error?.code === "unauthenticated") window.dispatchEvent(new Event("vhota:signed-out"));
  throw new Problem(error?.code ?? "internal", error?.message ?? "Something went wrong. Try again.", error?.field, result);
}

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
