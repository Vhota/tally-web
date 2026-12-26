/**
 * Results that were saved on this phone and not sent yet. They are sealed as soon as they are saved, so
 * neither the collector nor anyone who takes the phone can open them. They are deleted once the server has them.
 */
import { useSyncExternalStore } from "react";
import { seal, toBase64Url } from "../shared/seal";
import { ask, type Bundle, type Kind, Problem, type Sent, type Session } from "./api";
import { store } from "./store";

export type Round = "practice" | "open";
interface Waiting {
  id: string; tallyId: string; userId: string; stationId: number; contestId: string | null; stream: number | null; kind: Kind;
  stationName: string; contestName: string | null; savedAt: string;
  sealed: Uint8Array; photos: { id: string; sealed: Uint8Array; sent: boolean }[];
  round: Round;
  /** Why the server refused it. */
  problem?: string;
}
export type Item = Omit<Waiting, "sealed" | "photos">;
interface State { items: Item[]; sending: boolean; justSent: (Sent & { tallyId: string; round: Round })[]; storageAtRisk: boolean; unreadable: boolean }

let state: State = { items: [], sending: false, justSent: [], storageAtRisk: false, unreadable: false };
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
  try {
    set({ items: (await waiting()).map(({ sealed: _, photos: __, ...item }) => item), unreadable: false });
  } catch {
    set({ unreadable: true });
  }
}

export const newId = () => toBase64Url(crypto.getRandomValues(new Uint8Array(16)));

export interface Report {
  stationId: number; contestId: string | null; stream: number | null; kind: Kind;
  votes?: Record<string, number>; valid?: number | null; rejected?: number | null; cast?: number | null; note?: string | null;
  location?: { latitude: number; longitude: number; accuracy: number } | null;
}
/** Seals a result and keeps it on the phone. When this returns, it survives a restart. */
export async function save(bundle: Bundle, userId: string, round: Round, report: Report, pictures: { bytes: Uint8Array; source: string }[]) {
  const tallyId = bundle.tally.id;
  const id = newId();
  const hide = (itemId: string, bytes: Uint8Array) => seal(bundle.publicKey, `${tallyId}|${userId}|${itemId}`, bytes);
  const photos = await Promise.all(pictures.map(async ({ bytes }) => {
    const photoId = newId();
    return { id: photoId, sealed: await hide(photoId, bytes), sent: false };
  }));
  const savedAt = new Date().toISOString();
  const station = bundle.stations.find((s) => s.id === report.stationId)!;
  const { stationId, ...rest } = report;
  const content = { ...rest, stationCode: station.code, round, capturedAt: savedAt, photos: photos.map((photo, i) => ({ id: photo.id, source: pictures[i]!.source })) };
  const item: Waiting = {
    id, tallyId, userId, savedAt, photos, round, stationId, contestId: report.contestId, stream: report.stream, kind: report.kind,
    stationName: station.name,
    contestName: bundle.contests.find((contest) => contest.id === report.contestId)?.name ?? null,
    sealed: await hide(id, new TextEncoder().encode(JSON.stringify(content))),
  };
  try {
    await store.put("outbox", item);
  } catch {
    throw new Problem("storage", "This phone could not save the result. Free some space, and do not use a private window.");
  }
  // Browsers may clear a site's data when space is short, unless it asks for lasting storage.
  // Some browsers ask the person first, so this does not wait for the answer.
  void navigator.storage?.persist?.().then((lasting) => set({ storageAtRisk: !lasting }), () => set({ storageAtRisk: true }));
  await refresh();
  void sendAll();
}

export async function discard(id: string) {
  await store.delete("outbox", id);
  await refresh();
}

/** Notes on the phone what has arrived, so the list of stations is right even before the next connection. */
async function noteSent({ tallyId, stationId, contestId, stream, kind, round }: Waiting, sent: { id: string; receivedAt: string }) {
  const record: Sent = { ...sent, stationId, contestId, stream, kind };
  set({ justSent: [...state.justSent, { ...record, tallyId, round }] });
  const path = `/tallies/${tallyId}/collect`;
  const saved = (await store.get("pages", path)) as Bundle | undefined;
  if (saved && saved.tally.status === round) await store.put("pages", { ...saved, sent: [...saved.sent, record] }, path);
}

async function sendOne(item: Waiting) {
  for (const photo of item.photos) {
    if (photo.sent) continue;
    await ask("PUT", `/tallies/${item.tallyId}/photos/${photo.id}`, photo.sealed);
    photo.sent = true;
    // This only saves sending the photo twice. On a full phone it can fail, and the result must still go.
    await store.put("outbox", item).catch(() => {});
  }
  const sent = await ask("POST", `/tallies/${item.tallyId}/submissions`, { id: item.id, sealed: toBase64Url(item.sealed) });
  if (sent?.id !== item.id) throw new Problem("offline", "The network did not let this through.");
  await store.delete("outbox", item.id);
  await noteSent(item, sent).catch(() => {});
}

let me: string | undefined;
let running = false;
let again: "new" | "all" | undefined;

/**
 * Sends what is waiting. Safe to call at any time: the server keeps each result once. "new" leaves out what
 * the server has refused, because sending photos again and again would use up someone's data.
 */
export async function sendAll(which: "new" | "all" = "new") {
  if (!me) return;
  if (running) {
    if (again !== "all") again = which;
    return;
  }
  running = true;
  try {
    for (let round: typeof again = which; round; round = again) {
      again = undefined;
      const items = (await waiting()).filter((item) => item.userId === me && (round === "all" || !item.problem));
      if (!items.length) continue;
      set({ sending: true });
      // Another tab may have signed in as someone else, and the server would take their name for the sender.
      const now = await ask<Session>("GET", "/me");
      if (now.user.id !== me) {
        window.dispatchEvent(new Event("vhota:account-changed"));
        return;
      }
      // Reports without photos are quick, so they do not wait behind a large photo.
      items.sort((a, b) => Number(a.photos.length > 0) - Number(b.photos.length > 0));
      for (const item of items) if (!(await attempt(item))) return;
    }
  } catch {
    // No connection. The next event or the timer tries again.
  } finally {
    running = false;
    set({ sending: false });
    await refresh();
  }
}

/** Whether it makes sense to go on with the next result. */
async function attempt(item: Waiting): Promise<boolean> {
  const started = Date.now();
  try {
    await sendOne(item);
  } catch (error) {
    const { code, field, message } = error instanceof Problem ? error : new Problem("internal", "");
    if (code === "unauthenticated" || code === "too_many_attempts") return false;
    // Without a connection a request fails at once. After a long wait, this one may just have been too large.
    if (code === "offline") return Date.now() - started > 5000;
    if (code !== "internal") {
      // The server no longer has the photos, so they are sent again the next time.
      if (field === "photos") item.photos.forEach((photo) => (photo.sent = false));
      item.problem = message;
      // The person may have deleted it meanwhile.
      if (await store.get("outbox", item.id).catch(() => undefined)) await store.put("outbox", item).catch(() => {});
    }
  }
  await refresh();
  return true;
}

/** Starts sending for the person who is signed in. */
export function startOutbox(userId: string | undefined) {
  if (me !== userId) set({ justSent: [] });
  me = userId;
  void refresh();
  if (!userId) return;
  const send = () => void sendAll();
  const sendEverything = () => void sendAll("all");
  const whenSeen = () => document.visibilityState === "visible" && send();
  sendEverything();
  addEventListener("online", send);
  document.addEventListener("visibilitychange", whenSeen);
  const timer = setInterval(() => state.items.length > 0 && send(), 30_000);
  return () => {
    removeEventListener("online", send);
    document.removeEventListener("visibilitychange", whenSeen);
    clearInterval(timer);
  };
}
