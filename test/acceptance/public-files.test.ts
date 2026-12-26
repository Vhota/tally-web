/** Photos and downloads, and that nothing private leaves with them or with any other public answer. */
import { beforeAll, describe, expect, it } from "vitest";
import { type Crew, fails, type Json, ok, registerCrew, row, stationIds, teamFor, type User } from "./helpers";
import { app13, comment, exif, getPhoto, GPS_FIGURE, HIDDEN, indexOfBytes, jpeg, newSource, one, report, result, sent, upload, xmp } from "./collecting-helpers";
import { decided } from "./checking-helpers";
import {
  asFigures, eventually, type Figures, openTally, type OpenTally, publicPath, publish, read, type Sent, sendForm, verifiedForm,
} from "./public-helpers";

/** Every private text holds this word, so a leak shows whichever text it came from. */
const PRIVATE = "Whispered";
const LEVELS = ["+Province", "District", "Station"];
const FORMULA = '=HYPERLINK("http://bad.example","Click")';
const STATIONS = [
  row(0, ["@North", 'Alpha, "Old"'], "-1", { name: FORMULA, registeredVoters: 1000, streams: 2, latitude: -26, longitude: 28 }),
  row(1, ["@North", 'Alpha, "Old"'], "A;2", { name: "École d'été" }),
  row(2, ["South", "Gamma"], "007", { name: "+27 School", registeredVoters: 0 }),
  row(3, ["South", "Gamma"], "P"),
];

let crew: Crew;
let tally: OpenTally;
let team: string;
let correctionReason: string;
let verified: Record<"second" | "first" | "third", Sent>;
let hidden: Record<string, string>;
const secrets: string[] = [PRIVATE, HIDDEN, "far_from_station", "photo_reused", "reported_again"];

beforeAll(async () => {
  crew = await registerCrew();
  const { owner, manager, checker, collector } = crew;
  const teamId = await teamFor(crew);
  team = ok(await owner.get(`/api/teams/${teamId}`)).team.name;
  tally = await openTally(crew, teamId, LEVELS, STATIONS, [
    { name: "President", candidates: [{ name: "=SUM(A1)", party: "Unity, Peace" }, { name: "John Banda", party: null }] },
    { name: "Mayor", area: ["South"] },
  ]);
  const reason = `${PRIVATE} reason`;
  correctionReason = 'The "7", was read as 1';

  /** With everything that a collector may add and that nobody outside the team may see. */
  const send = async (code: string, stream: number, figures: Figures): Promise<Sent> => {
    const source = newSource();
    const photo = await upload(tally, collector, jpeg({ before: [exif(), xmp(), app13(), comment()] }));
    const id = await sent(tally, collector, result(tally, code, [], {
      stream, ...asFigures(tally.president, figures), photos: [{ id: photo, source }], note: `${PRIVATE} note`,
      location: { latitude: 10, longitude: 10, accuracy: 5 }, capturedAt: "2027-05-12T19:03:11.123Z",
    }));
    secrets.push(source, "2027-05-12T19:03:11");
    return { id, photo };
  };
  // Not in the order in which the files must list them.
  const third = await send("007", 1, [7, 8, 15, null, 15]);
  await decided(checker, tally, third.id, "confirm", { reason, photosPublic: true });
  const second = await send("-1", 2, [1, 2, 3, 0, 3]);
  await decided(manager, tally, second.id, "confirm", { reason, photosPublic: true });
  const first = await send("-1", 1, [1100, 50, 1100, 1, 1101]);
  await decided(checker, tally, first.id, "dispute", { reason });
  await decided(manager, tally, first.id, "correct", { ...asFigures(tally.president, [1700, 50, 1100, 1, 1101]), reason: correctionReason });
  await decided(checker, tally, first.id, "confirm", { reason, photosPublic: true });
  verified = { first, second, third };

  const waiting = await send("P", 1, [9, 9, 18, 0, 18]);
  const disputed = await send("P", 1, [9, 9, 18, 0, 18]);
  await decided(checker, tally, disputed.id, "dispute", { reason });
  const rejected = await send("P", 1, [9, 9, 18, 0, 18]);
  await decided(manager, tally, rejected.id, "reject", { reason });
  const withdrawn = await send("A;2", 1, [9, 9, 18, 0, 18]);
  await decided(manager, tally, withdrawn.id, "confirm", { reason, photosPublic: true });
  await decided(manager, tally, withdrawn.id, "reject", { reason });
  await decided(checker, tally, await sent(tally, collector, report(tally, "P", "not_opened", { note: `${PRIVATE} note` })), "confirm", { reason });
  hidden = { waiting: waiting.photo, disputed: disputed.photo, rejected: rejected.photo, withdrawn: withdrawn.photo, unattached: await upload(tally, collector) };

  for (const user of Object.values(crew) as User[]) secrets.push(user.id, user.username, user.displayName);
  for (const { id } of [first, second, third, waiting, disputed, rejected, withdrawn]) secrets.push(id);
  await publish(tally);
}, 120_000);

const at = (rest: string) => publicPath(tally.id, rest);

describe("photos", () => {
  it("of verified results are shown as the team sees them, without place, time or device", async () => {
    for (const { photo } of Object.values(verified)) {
      const res = await read(at(`/photos/${photo}`));
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("image/jpeg");
      expect(res.bytes).toEqual((await getPhoto(tally, crew.owner, photo)).bytes);
      expect(indexOfBytes(res.bytes, new TextEncoder().encode(HIDDEN))).toBe(-1);
      expect(indexOfBytes(res.bytes, GPS_FIGURE)).toBe(-1);
    }
  });

  it("of anything else are refused, also when the id is known", async () => {
    for (const [state, photo] of Object.entries(hidden)) {
      expect((await read(at(`/photos/${photo}`))).status, state).toBe(404);
    }
    fails(await read(at("/photos/nothing")), 404, "not_found");
    // A public tally must not open the photos of another one.
    const elsewhere = await openTally(crew, tally.teamId, LEVELS, STATIONS, [{ name: "President" }]);
    const other = await verifiedForm(elsewhere, crew.collector, "007", 1, [1, 2, 3, 0, 3]);
    fails(await read(at(`/photos/${other.photo}`)), 404, "not_found");
  });
});

/** Reads the rows strictly: a quote inside a cell that is not quoted, or text after a closing quote, is an error. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let i = 0;
  while (i < text.length) {
    let cell = "";
    if (text[i] === '"') {
      for (i++; ; i++) {
        if (i >= text.length) throw new Error("a quoted cell does not end");
        if (text[i] !== '"') cell += text[i];
        else if (text[i + 1] === '"') cell += text[i++];
        else break;
      }
      i++;
    } else {
      while (i < text.length && !",\r\n".includes(text[i]!)) {
        if (text[i] === '"') throw new Error("a cell with a quote is not quoted");
        cell += text[i++];
      }
    }
    rows.at(-1)!.push(cell);
    if (text[i] === ",") {
      i++;
      // A comma at the end of a line is followed by one more, empty cell.
      if (i === text.length || text[i] === "\r" || text[i] === "\n") rows.at(-1)!.push("");
    }
    const end = /^\r?\n/.exec(text.slice(i, i + 2));
    if (end) {
      i += end[0].length;
      if (i < text.length) rows.push([]);
    } else if (i < text.length && text[i - 1] !== ",") throw new Error(`unexpected text after a cell: ${text.slice(i, i + 20)}`);
  }
  return rows;
}

const verifiedAt = async (code: string, stream: number): Promise<string> => {
  const { [code]: id } = await stationIds(crew.owner, tally.id);
  return ok(await read(at(`/stations/${id}`))).station.forms.find((form: Json) => form.stream === stream).verifiedAt;
};

describe("downloads", () => {
  it("as CSV open safely in a spreadsheet, whatever the names are", async () => {
    const res = await read(at("/download"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toMatch(/^text\/csv/);
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment/);
    expect([...res.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const [head, ...rows] = parseCsv(res.text.slice(1));
    expect(head).toEqual([
      "'+Province", "District", "Station code", "Station name", "Registered voters", "Stream",
      "'=SUM(A1) (Unity, Peace)", "John Banda", "Valid", "Rejected", "Cast", "Errors on form", "Corrected", "Verified at",
    ]);
    const errors = 11;
    expect(rows.map((cells) => cells.map((cell, i) => (i === errors ? cell.split(" ").sort().join(" ") : cell)))).toEqual([
      ["'@North", 'Alpha, "Old"', "'-1", `'${FORMULA}`, "1000", "1", "1700", "50", "1100", "1", "1101",
        "more_votes_than_voters votes_do_not_add_up", "yes", await verifiedAt("-1", 1)],
      ["'@North", 'Alpha, "Old"', "'-1", `'${FORMULA}`, "1000", "2", "1", "2", "3", "0", "3", "", "no", await verifiedAt("-1", 2)],
      // Nobody is registered here, so any vote is too many.
      ["South", "Gamma", "007", "'+27 School", "0", "1", "7", "8", "15", "", "15", "more_votes_than_voters total_missing", "no", await verifiedAt("007", 1)],
    ]);
    // The default is the first contest as CSV.
    expect((await read(at(`/download?format=csv&contestId=${tally.president.id}`))).text).toBe(res.text);
    const empty = parseCsv((await read(at(`/download?contestId=${tally.mayor.id}`))).text.slice(1));
    expect(empty).toHaveLength(1);
    expect(empty[0]!.slice(6, 8)).toEqual(["Ama Mensah (Unity)", "John Banda"]);
  });

  it("as JSON hold the same results, with the names as they are", async () => {
    const res = await read(at("/download?format=json"));
    const body = ok(res);
    expect(res.headers.get("Content-Type")).toMatch(/^application\/json/);
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment/);
    expect(Object.keys(body).sort()).toEqual(["contest", "notice", "results", "tally"]);
    expect(body.tally).toMatchObject({ name: expect.any(String), team });
    expect(body.contest).toMatchObject({ name: "President" });
    expect(body.notice).toMatch(/unofficial/i);
    expect(body.notice).toContain(team);
    const one = { code: "-1", name: FORMULA, registeredVoters: 1000, areaPath: ["@North", 'Alpha, "Old"'] };
    const three = { code: "007", name: "+27 School", registeredVoters: 0, areaPath: ["South", "Gamma"] };
    const figures = ([a, b, valid, rejected, cast]: Figures) => ({
      votes: [{ candidate: "=SUM(A1)", party: "Unity, Peace", votes: a }, { candidate: "John Banda", party: null, votes: b }], valid, rejected, cast,
    });
    expect(body.results.map((entry: Json) => ({ ...entry, errors: [...entry.errors].sort() }))).toEqual([
      { station: one, stream: 1, ...figures([1700, 50, 1100, 1, 1101]), errors: ["more_votes_than_voters", "votes_do_not_add_up"], corrected: true, verifiedAt: await verifiedAt("-1", 1) },
      { station: one, stream: 2, ...figures([1, 2, 3, 0, 3]), errors: [], corrected: false, verifiedAt: await verifiedAt("-1", 2) },
      { station: three, stream: 1, ...figures([7, 8, 15, null, 15]), errors: ["more_votes_than_voters", "total_missing"], corrected: false, verifiedAt: await verifiedAt("007", 1) },
    ]);
    expect(ok(await read(at(`/download?format=json&contestId=${tally.mayor.id}`))).results).toEqual([]);
    fails(await read(at("/download?format=xml")), 400, "invalid");
  });

  it("are limited to 30 an hour for one address, over both formats", async () => {
    const address = "198.51.100.7";
    for (let i = 0; i < 30; i++) expect((await read(at(`/download?format=${i % 2 ? "json" : "csv"}`), {}, address)).status, `download ${i + 1}`).toBe(200);
    for (const format of ["csv", "json"]) fails(await read(at(`/download?format=${format}`), {}, address), 429, "too_many_attempts");
    expect((await read(at("/download"), {}, "198.51.100.8")).status).toBe(200);
    // Only downloads are limited: watching goes on.
    expect((await read(at("/results"), {}, address)).status).toBe(200);
  });
});

it("no public answer holds anything about the people, their notes, their places or their reasons", async () => {
  const far = (await one(crew.owner, tally, verified.first.id)).distance;
  // Seven figures, so it cannot be mistaken for something else.
  expect(far).toBeGreaterThan(1_000_000);
  const ids = Object.values(await stationIds(crew.owner, tally.id));
  const paths = ["/results", "/stations", "/feed", "/download", "/download?format=json", ...ids.map((id) => `/stations/${id}`), `/photos/${verified.first.photo}`];
  for (const contest of tally.contests.slice(1)) paths.push(`/results?contestId=${contest.id}`, `/stations?contestId=${contest.id}`);
  let all = "";
  for (const path of paths) {
    const res = await read(at(path));
    expect(res.status, path).toBe(200);
    const text = [res.text, new TextDecoder("latin1").decode(res.bytes), ...[...res.headers].map(([name, value]) => `${name}: ${value}`)].join("\n");
    for (const secret of [...secrets, String(far)]) expect(text.includes(secret), `${path} holds ${secret}`).toBe(false);
    // The ids of photos that are not public must not be given away either.
    for (const [state, photo] of Object.entries(hidden)) expect(text.includes(photo), `${path} holds the ${state} photo`).toBe(false);
    all += res.text;
  }
  // The reason for a correction is public on purpose.
  expect(all).toContain(JSON.stringify(correctionReason));
});

it("cookies change nothing, whoever they belong to", async () => {
  const { owner, outsider } = crew;
  for (const path of ["/results", "/stations", "/feed"]) {
    const plain = await read(at(path));
    for (const user of [owner, outsider]) expect((await read(at(path), { Cookie: `__Host-vhota=${user.cookie}` })).text).toBe(plain.text);
    expect((await read(at(path), { Cookie: "__Host-vhota=nonsense" })).text).toBe(plain.text);
    expect(plain.headers.get("Access-Control-Allow-Credentials")).toBeNull();
  }
});

it("an unchanged answer is not sent again, and a rejected result disappears everywhere within seconds", async () => {
  const { owner, manager, collector } = crew;
  const live = await openTally(crew, tally.teamId, LEVELS, STATIONS, [{ name: "President" }]);
  const kept = await verifiedForm(live, collector, "007", 1, [1, 2, 3, 0, 3]);
  const wrong = await sendForm(live, collector, "P", 1, [100, 200, 300, 0, 300]);
  await decided(owner, live, wrong.id, "confirm", { photosPublic: true });
  await publish(live);
  const path = (rest: string) => publicPath(live.id, rest);
  const before = await read(path("/results"));
  expect(ok(before).totals).toMatchObject({ valid: 303, forms: 2 });
  const etag = before.headers.get("ETag")!;
  expect(etag).toMatch(/^(W\/)?".+"$/);
  const same = await read(path("/results"), { "If-None-Match": etag });
  expect([same.status, same.bytes.length]).toEqual([304, 0]);
  expect(ok(await read(path("/results"), { "If-None-Match": '"something-else"' }))).toEqual(before.body);
  expect((await read(path(`/photos/${wrong.photo}`))).status).toBe(200);
  expect(ok(await read(path("/feed"))).entries).toHaveLength(2);
  expect(parseCsv((await read(path("/download"))).text.slice(1))).toHaveLength(3);

  await decided(manager, live, wrong.id, "reject");
  const [after] = await Promise.all([
    eventually(path("/results"), (res) => res.status === 200, { "If-None-Match": etag }),
    eventually(path(`/photos/${wrong.photo}`), (res) => res.status === 404),
    eventually(path("/feed"), (res) => ok(res).entries.length === 1),
    eventually(path("/download"), (res) => parseCsv(res.text.slice(1)).length === 2),
    eventually(path(`/stations/${live.station.P}`), (res) => ok(res).station.forms.length === 0 && res.body.station.state === "not_reported"),
  ]);
  expect(after.body.totals).toMatchObject({ valid: 3, forms: 1 });
  expect(after.body.latest).toHaveLength(1);
  expect(after.headers.get("ETag")).not.toBe(etag);
  expect((await read(path(`/photos/${kept.photo}`))).status).toBe(200);
}, 30_000);
