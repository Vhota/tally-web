/**
 * Results that were saved on this phone and not sent yet. They are sealed as soon as they are saved, so
 * neither the collector nor anyone who takes the phone can open them. They are deleted once the server has them.
 */
import { useSyncExternalStore } from "react";
import { seal, toBase64Url } from "../shared/seal";
import { api, type Bundle, type Kind, Problem, type Sent } from "./api";
import { store } from "./store";

interface Waiting {
  id: string; tallyId: string; userId: string; stationId: number; contestId: string | null; stream: number | null; kind: Kind;
  stationName: string; contestName: string | null; savedAt: string;
  sealed: Uint8Array; photos: { id: string; sealed: Uint8Array; sent: boolean }[];
  /** Why the server refused it. */
  problem?: string;
}
export type Item = Omit<Waiting, "sealed" | "photos">;
interface State { items: Item[]; sending: boolean; justSent: (Sent & { tallyId: string })[]; storageAtRisk: boolean }

let state: State = { items: [], sending: false, justSent: [], storageAtRisk: false };
const listeners = new Set<() => void>();
const set = (change: Partial<State>) => {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
};
export const useOutbox = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => state);

const waiting = async (): Promise<Waiting[]> => (await store.all("outbox")).sort((a, b) => a.savedAt.localeCompare(b.savedAt));
async function refresh() {
  set({ items: (await waiting().catch(() => [])).map(({ sealed: _, photos: __, ...item }) => item) });
}

export const newId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

export interface Report {
  stationId: number; contestId: string | null; stream: number | null; kind: Kind;
  votes?: Record<string, number>; valid?: number | null; rejected?: number | null; cast?: number | null; note?: string | null;
  location?: { latitude: number; longitude: number; accuracy: number } | null;
}
/** Seals a result and keeps it on the phone. When this returns, it survives a restart. */
export async function save(bundle: Bundle, userId: string, report: Report, pictures: { bytes: Uint8Array; source: string }[]) {
  const tallyId = bundle.tally.id;
  const id = newId();
  const hide = (itemId: string, bytes: Uint8Array) => seal(bundle.publicKey, `${tallyId}|${userId}|${itemId}`, bytes);
  const photos = await Promise.all(pictures.map(async ({ bytes }) => {
    const photoId = newId();
    return { id: photoId, sealed: await hide(photoId, bytes), sent: false };
  }));
  const savedAt = new Date().toISOString();
  const content = { ...report, round: bundle.tally.status, capturedAt: savedAt, photos: photos.map((photo, i) => ({ id: photo.id, source: pictures[i]!.source })) };
  const item: Waiting = {
    id, tallyId, userId, savedAt, photos,
    stationId: report.stationId, contestId: report.contestId, stream: report.stream, kind: report.kind,
    stationName: bundle.stations.find((station) => station.id === report.stationId)!.name,
    contestName: bundle.contests.find((contest) => contest.id === report.contestId)?.name ?? null,
    sealed: await hide(id, new TextEncoder().encode(JSON.stringify(content))),
  };
  try {
    await store.put("outbox", item);
  } catch {
    throw new Problem("storage", "This phone could not save the result. Free some space, and do not use a private window.");
  }
  // Browsers may clear a site's data when space is short, unless it asks for lasting storage.
  const lasting = await navigator.storage?.persist?.().catch(() => false);
  set({ storageAtRisk: !lasting });
  await refresh();
  void sendAll();
}

export async function discard(id: string) {
  await store.delete("outbox", id);
  await refresh();
}

/** Notes on the phone what has arrived, so the list of stations is right even before the next connection. */
async function noteSent({ tallyId, stationId, contestId, stream, kind }: Waiting, sent: { id: string; receivedAt: string }) {
  const record: Sent = { ...sent, stationId, contestId, stream, kind };
  set({ justSent: [...state.justSent, { ...record, tallyId }] });
  const path = `/tallies/${tallyId}/collect`;
  const saved = (await store.get("pages", path)) as Bundle | undefined;
  if (saved) await store.put("pages", { ...saved, sent: [...saved.sent, record] }, path);
}

async function sendOne(item: Waiting) {
  for (const photo of item.photos) {
    if (photo.sent) continue;
    await api("PUT", `/tallies/${item.tallyId}/photos/${photo.id}`, photo.sealed);
    photo.sent = true;
    await store.put("outbox", item);
  }
  const sent = await api("POST", `/tallies/${item.tallyId}/submissions`, { id: item.id, sealed: toBase64Url(item.sealed) });
  await store.delete("outbox", item.id);
  await noteSent(item, sent).catch(() => {});
}

let me: string | undefined;
let running = false;
let again = false;
const PAUSED = new Set(["offline", "internal", "too_many_attempts", "unauthenticated"]);

/** Sends whatever is waiting, oldest first. Safe to call at any time: the server keeps each result once. */
export async function sendAll() {
  if (!me) return;
  if (running) {
    again = true;
    return;
  }
  running = true;
  set({ sending: true });
  try {
    do {
      again = false;
      for (const item of await waiting()) {
        if (item.userId !== me) continue;
        try {
          await sendOne(item);
        } catch (error) {
          const { code, field, message } = error instanceof Problem ? error : new Problem("internal", "");
          if (PAUSED.has(code)) return;
          // The server no longer has the photos, so they are sent again the next time.
          if (field === "photos") item.photos.forEach((photo) => (photo.sent = false));
          item.problem = message;
          await store.put("outbox", item);
        }
        await refresh();
      }
    } while (again);
  } finally {
    running = false;
    await refresh();
    set({ sending: false });
  }
}

/** Starts sending for the person who is signed in. */
export function startOutbox(userId: string | undefined) {
  if (me !== userId) set({ justSent: [] });
  me = userId;
  void refresh();
  if (!userId) return;
  const send = () => void sendAll();
  const whenSeen = () => document.visibilityState === "visible" && send();
  send();
  addEventListener("online", send);
  document.addEventListener("visibilitychange", whenSeen);
  const timer = setInterval(() => state.items.length > 0 && send(), 30_000);
  return () => {
    removeEventListener("online", send);
    document.removeEventListener("visibilitychange", whenSeen);
    clearInterval(timer);
  };
}
