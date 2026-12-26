/** Helpers for the tests of collecting results. Like helpers.ts they rely only on the contract, docs/RESULTS.md. */
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { seal } from "../../src/shared/seal";
import {
  areaNamed, assign, COOKIE, createTally, type Crew, importStations, type Json, ok, ORIGIN, type Res, row, type Row, stationIds, type User,
} from "./helpers";

export type Round = "practice" | "open";
export type Status = "setup" | Round | "closed";

export interface Ready {
  id: string;
  owner: User;
  publicKey: string;
  round: Round;
  /** `{code: id}` */
  station: Record<string, number>;
  /** Held everywhere. */
  president: Json;
  /** Held in North only. */
  mayor: Json;
  /** Held in South/Gamma only. */
  ward: Json;
}

const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
export const base64url = (bytes: Uint8Array) => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};
/** 22 characters, as a phone would choose. */
export const newId = () => base64url(random(16));
/** 43 characters, like the SHA-256 of a file. */
export const newSource = () => base64url(random(32));
export const utf8 = (text: string) => new TextEncoder().encode(text);

/* Tallies */

export const move = (by: User, tallyId: string, from: unknown, to: unknown) => by.post(`/api/tallies/${tallyId}/status`, { from, to });

/** N1 has voters enough for a result in every stream. */
export const readyStations = (): Row[] => [
  row(0, ["North", "Alpha"], "N1", { registeredVoters: 100_000, latitude: -26, longitude: 28, streams: 100 }),
  row(1, ["North", "Alpha"], "N2", { registeredVoters: 500, latitude: -26.5, longitude: 28.5, streams: 2 }),
  row(2, ["North", "Beta"], "N3"),
  row(3, ["South", "Gamma"], "S1", { registeredVoters: 800, latitude: -30, longitude: 25, streams: 3 }),
  row(4, ["South", "Gamma"], "S2", { registeredVoters: 800, latitude: -31, longitude: 25 }),
];

export const TWO = [{ name: "Ama Mensah", party: "Unity" }, { name: "John Banda", party: null }];
export const createContest = async (by: User, tallyId: string, name: string, areaId: number | null = null, candidates: object[] = TWO) =>
  ok(await by.post(`/api/tallies/${tallyId}/contests`, { name, areaId, candidates }), 201).contest;

/** Five stations and three contests, still being set up. Nobody is assigned. */
export async function preparedTally(crew: Crew, teamId: string, stations = readyStations()) {
  const { owner } = crew;
  const { id } = await createTally(owner, teamId);
  ok(await importStations(owner, id, stations));
  const president = await createContest(owner, id, "President");
  const mayor = await createContest(owner, id, "Mayor", (await areaNamed(owner, id, "North")).id);
  const ward = await createContest(owner, id, "Ward", (await areaNamed(owner, id, "South", "Gamma")).id);
  return { id, owner, station: await stationIds(owner, id), president, mayor, ward };
}

/** Collecting has started. The collector has every station in North, and the second collector has N1 and S1. S2 has nobody. */
export async function readyTally(crew: Crew, teamId: string, round: Round = "open", stations = readyStations()): Promise<Ready> {
  const tally = await preparedTally(crew, teamId, stations);
  const { owner, id, station } = tally;
  await assign(owner, id, crew.collector.id, Object.keys(station).filter((code) => code.startsWith("N")).map((code) => station[code]!));
  await assign(owner, id, crew.collector2.id, [station.N1!, station.S1!]);
  ok(await move(owner, id, "setup", round));
  const { publicKey } = await collect(crew.collector, tally);
  return { ...tally, publicKey, round };
}

export const collect = async (by: User, tally: { id: string }): Promise<Json> => ok(await by.get(`/api/tallies/${tally.id}/collect`));

/* Sending bytes. `Client.request` sends only strings and reads only JSON. */

const server = (exports as any).default as { fetch(request: Request): Promise<Response> };

export interface BytesRes extends Res {
  bytes: Uint8Array;
}

export async function sendBytes(user: User, method: string, path: string, body?: Uint8Array | ReadableStream, headers: Record<string, string | null> = {}): Promise<BytesRes> {
  const all = new Headers({ "CF-Connecting-IP": user.address, "X-Vhota": "1" });
  if (user.cookie) all.set("Cookie", `${COOKIE}=${user.cookie}`);
  if (body !== undefined) all.set("Content-Type", "application/octet-stream");
  for (const [name, value] of Object.entries(headers)) {
    if (value === null) all.delete(name);
    else all.set(name, value);
  }
  const response = await server.fetch(new Request(ORIGIN + path, { method, headers: all, body: body as BodyInit | undefined }));
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = response.headers.get("Content-Type")?.includes("json") ? new TextDecoder().decode(bytes) : "";
  return { status: response.status, headers: response.headers, bytes, text, body: text ? JSON.parse(text) : null };
}

/** Starts a request, runs `meanwhile`, and only then sends the rest of the body. */
export async function stalled(user: User, method: string, path: string, bytes: Uint8Array, meanwhile: () => Promise<unknown>, type = "application/json") {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const answer = sendBytes(user, method, path, readable, { "Content-Type": type });
  const writer = writable.getWriter();
  await writer.write(bytes.slice(0, 1));
  await new Promise((resolve) => setTimeout(resolve, 50));
  await meanwhile();
  await writer.write(bytes.slice(1));
  await writer.close();
  return answer;
}

type Sealer = Pick<Ready, "id" | "publicKey">;
export const sealFor = (tally: Sealer, user: { id: string }, id: string, bytes: Uint8Array): Promise<Uint8Array> =>
  seal(tally.publicKey, `${tally.id}|${user.id}|${id}`, bytes);
export const sealJson = async (tally: Sealer, user: { id: string }, id: string, content: unknown) =>
  base64url(await sealFor(tally, user, id, utf8(JSON.stringify(content))));

export const photoPath = (tally: { id: string }, photoId: string) => `/api/tallies/${tally.id}/photos/${photoId}`;
export const putPhoto = async (tally: Sealer, user: User, id: string, photo: Uint8Array = jpeg()) =>
  sendBytes(user, "PUT", photoPath(tally, id), await sealFor(tally, user, id, photo));
export const getPhoto = (tally: { id: string }, user: User, id: string) => sendBytes(user, "GET", photoPath(tally, id));

/** Uploads a photo and gives its id. */
export async function upload(tally: Sealer, user: User, photo: Uint8Array = jpeg()): Promise<string> {
  const id = newId();
  expect(ok(await putPhoto(tally, user, id, photo))).toEqual({ id });
  return id;
}

export const submissionsPath = (tally: { id: string }) => `/api/tallies/${tally.id}/submissions`;
export const submit = async (tally: Sealer, user: User, content: unknown, id = newId()) =>
  user.post(submissionsPath(tally), { id, sealed: await sealJson(tally, user, id, content) });

/** A result for the president with nothing wrong in it, unless `change` puts something wrong. */
export const result = (tally: Ready, code: string, photoIds: string[], change: Record<string, unknown> = {}): Json => ({
  round: tally.round,
  stationCode: code,
  contestId: tally.president.id,
  stream: 1,
  kind: "result",
  votes: votes(tally.president, 120, 180),
  valid: 300,
  rejected: 4,
  cast: 304,
  photos: photoIds.map((id) => ({ id })),
  ...change,
});
export const votes = (contest: Json, ...figures: unknown[]) => Object.fromEntries(contest.candidates.map((c: Json, i: number) => [c.id, figures[i]]));

/** What a collector sends when there is no form to photograph. */
export const report = (tally: Ready, code: string, kind: "no_form" | "access_refused" | "not_opened", change: object = {}): Json => ({
  round: tally.round,
  stationCode: code,
  contestId: kind === "no_form" ? tally.president.id : null,
  stream: kind === "no_form" ? 1 : null,
  kind,
  photos: [],
  ...change,
});

/** Sends something that must be accepted, and gives its id. */
export async function sent(tally: Sealer, user: User, content: Json): Promise<string> {
  const id = newId();
  expect(ok(await submit(tally, user, content, id), 201).id).toBe(id);
  return id;
}
export const sendResult = async (tally: Ready, user: User, code = "N1", change: Record<string, unknown> = {}) =>
  sent(tally, user, result(tally, code, [await upload(tally, user)], change));

/* Reading */

export const list = async (by: User, tally: { id: string }, query = ""): Promise<Json> => ok(await by.get(submissionsPath(tally) + query));
export const one = async (by: User, tally: { id: string }, id: string): Promise<Json> =>
  ok(await by.get(`${submissionsPath(tally)}/${id}`)).submission;

/** For a refusal where the contract does not settle which of the client errors it is. */
export function refused(res: Res, statuses: number[], hint = "") {
  expect(statuses, `${hint} got ${res.status}: ${res.text.slice(0, 300)}`).toContain(res.status);
}

/* JPEG */

const SOI = [0xff, 0xd8];
const EOI = [0xff, 0xd9];
export const segment = (marker: number, data: ArrayLike<number>): number[] => [0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255, ...Array.from(data)];
const ascii = (text: string) => Array.from(utf8(text));

/** Planted in every segment that must not survive, so a leak shows whichever segment it came from. */
export const HIDDEN = "Hidden-Detail";
/** The latitude's first figure in the GPS block, unlikely to appear by chance. */
export const GPS_FIGURE = [0x5a, 0x17, 0xc3, 0x6b];

/** APP1 with the maker of the phone and a GPS block, laid out as TIFF. */
export function exif(): number[] {
  const u16 = (n: number) => [n & 255, n >> 8];
  const u32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255];
  const make = ascii(`${HIDDEN}-exif\0`);
  const gps = 38 + make.length;
  return segment(0xe1, [
    ...ascii("Exif\0\0II*\0"), ...u32(8),
    ...u16(2),
    ...u16(0x010f), ...u16(2), ...u32(make.length), ...u32(38),
    ...u16(0x8825), ...u16(4), ...u32(1), ...u32(gps),
    ...u32(0),
    ...make,
    ...u16(1),
    ...u16(2), ...u16(5), ...u32(3), ...u32(gps + 18),
    ...u32(0),
    ...GPS_FIGURE, ...u32(1), ...u32(12), ...u32(1), ...u32(30), ...u32(1),
  ]);
}
export const xmp = () => segment(0xe1, ascii(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${HIDDEN}-xmp</x:xmpmeta>`));
/** The index of further pictures in the same file. */
export const app2 = () => segment(0xe2, ascii(`MPF\0${HIDDEN}-app2`));
export const app13 = () => segment(0xed, ascii(`Photoshop 3.0\0${HIDDEN}-app13`));
export const comment = () => segment(0xfe, ascii(`${HIDDEN}-comment`));

export interface JpegOptions {
  /** Segments placed between the start of the file and the picture. */
  before?: number[][];
  /** Makes the picture progressive, with these segments between its two scans. */
  between?: number[][];
  /** Bytes after the end of the picture. */
  after?: ArrayLike<number>;
  /** Blocks of 8 by 8 pixels on each side. Every block takes two bytes. */
  blocks?: number;
  /** Two scan intervals with a restart marker and a stuffed 0xFF, which are easy to mistake for segments. */
  tricky?: boolean;
}

const TRICKY_SCAN = [0x07, 0xff, 0x00, 0x00, 0x01, 0xff, 0xd0, 0x07, 0xff, 0x00, 0x00, 0x01];

/** The picture itself, segment by segment. Every call makes a different one, because the first table is random. */
export function jpegParts({ between, blocks = 1, tricky }: JpegOptions = {}): { parts: number[][]; scan: Uint8Array } {
  const height = tricky ? 8 : blocks * 8;
  const width = tricky ? 16 : blocks * 8;
  const lengths = (at: number) => Array.from({ length: 16 }, (_, i) => (i === at - 1 ? 1 : 0));
  // One code each: a DC code for "no change" (or, when tricky, for 11 more bits) and a 15-bit end of block.
  const tables = [
    ...segment(0xc4, [0x00, ...lengths(tricky ? 5 : 1), tricky ? 11 : 0]),
    ...segment(0xc4, [0x10, ...lengths(15), 0]),
  ];
  const parts = [
    segment(0xdb, [0, ...Array.from(random(64), (n) => (n % 254) + 1)]),
    segment(between ? 0xc2 : 0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0]),
    tables,
  ];
  if (tricky) parts.push(segment(0xdd, [0, 1]));
  if (between) {
    parts.push([...segment(0xda, [1, 1, 0x00, 0, 0, 0]), 0x7f]);
    parts.push([...segment(0xda, [1, 1, 0x00, 1, 63, 0]), 0x00, 0x01]);
    return { parts, scan: new Uint8Array(0) };
  }
  parts.push(segment(0xda, [1, 1, 0x00, 0, 63, 0]));
  return { parts, scan: tricky ? new Uint8Array(TRICKY_SCAN) : new Uint8Array(blocks * blocks * 2) };
}

/** Puts the parts together with whatever else the file should carry. */
export function assemble({ parts, scan }: ReturnType<typeof jpegParts>, { before = [], between, after = [] }: JpegOptions = {}): Uint8Array {
  const jfif = segment(0xe0, [...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const middle = between ? [...parts.slice(0, -1), ...between, parts.at(-1)!] : parts;
  const head = [SOI, jfif, ...before, ...middle].flat();
  const file = new Uint8Array(head.length + scan.length + 2 + after.length);
  file.set(head);
  file.set(scan, head.length);
  file.set(EOI, head.length + scan.length);
  file.set(after, head.length + scan.length + 2);
  return file;
}

/** The smallest useful JPEG: grey, baseline, and valid. */
export const jpeg = (options: JpegOptions = {}): Uint8Array => assemble(jpegParts(options), options);

/** Where `part` starts in `whole`, or -1. */
export function indexOfBytes(whole: Uint8Array, part: ArrayLike<number>, from = 0): number {
  outer: for (let at = from; at <= whole.length - part.length; at++) {
    for (let i = 0; i < part.length; i++) if (whole[at + i] !== part[i]) continue outer;
    return at;
  }
  return -1;
}
