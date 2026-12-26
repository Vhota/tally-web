/** Sending sealed results: sealing, sending exactly once, and every rule about what is inside. */
import { beforeAll, describe, expect, it } from "vitest";
import { assign, type Crew, fails, ok, registerCrew, teamFor } from "./helpers";
import {
  base64url, collect, list, move, newId, newSource, one, type Ready, readyTally, refused, report, result, sealFor, sealJson, sendResult, sent, submissionsPath, submit, upload,
  utf8, votes,
} from "./collecting-helpers";

let crew: Crew;
let teamId: string;
/** Shared by tests that only make refused attempts, or do not mind what else has been sent. */
let shared: Ready;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  shared = await readyTally(crew, teamId);
}, 60_000);

const post = (tally: Ready, id: unknown, sealed: unknown) => crew.collector.post(submissionsPath(tally), { id, sealed });
const count = async (tally: Ready) => (await list(crew.owner, tally, "?limit=100")).submissions.length;

describe("sealing", () => {
  it("is bound to the tally, the person and the id", async () => {
    const { collector, collector2 } = crew;
    const other = await readyTally(crew, teamId);
    const id = newId();
    const content = report(shared, "N1", "no_form");
    const before = await count(shared);
    fails(await post(shared, id, await sealJson({ ...shared, id: other.id }, collector, id, content)), 400, "invalid");
    fails(await post(shared, id, await sealJson(shared, collector2, id, content)), 400, "invalid");
    fails(await post(shared, id, await sealJson(shared, collector, newId(), content)), 400, "invalid");
    expect(await count(shared)).toBe(before);
    // The same content under the same id is fine once it is sealed for the right place.
    ok(await post(shared, id, await sealJson(shared, collector, id, content)), 201);
  });

  it("answers 400 to anything changed, cut short or made up", async () => {
    const { collector } = crew;
    const id = newId();
    const good = await sealFor(shared, collector, id, utf8(JSON.stringify(report(shared, "N1", "no_form"))));
    expect(good[0]).toBe(4);
    const flip = (at: number) => good.map((byte, i) => (i === at ? byte ^ 1 : byte));
    const before = await count(shared);
    const bad: [string, Uint8Array][] = [
      ["key format", flip(0)],
      ["key", flip(1)],
      ["key end", flip(64)],
      ["iv", flip(65)],
      ["iv end", flip(76)],
      ["ciphertext", flip(77)],
      ["tag", flip(good.length - 1)],
      ...[0, 1, 64, 65, 66, 76, 77, 78, 92, 93, good.length - 1].map((length): [string, Uint8Array] => [`first ${length} bytes`, good.slice(0, length)]),
      ["an extra byte", new Uint8Array([...good, 0])],
      ["zeros", new Uint8Array(200)],
      ["a key that is not on the curve", new Uint8Array([4, ...new Uint8Array(199).fill(255)])],
      ["text", utf8("this was never sealed at all, ".repeat(8))],
    ];
    for (const [what, bytes] of bad) {
      const res = await post(shared, id, base64url(bytes));
      expect(res.status, what).toBe(400);
      fails(res, 400, "invalid");
    }
    for (const sealed of [undefined, null, 5, {}, [], "", "!!!", "a", "++//", "naïve"]) fails(await post(shared, id, sealed), 400, "invalid");
    expect(await count(shared)).toBe(before);
    ok(await post(shared, id, base64url(good)), 201);
  });

  it("answers 400 to properly sealed nonsense", async () => {
    const { collector } = crew;
    const nonsense = ["", "not json", "{", "null", "true", "5", '"text"', "[]", "[{}]"].map(utf8);
    nonsense.push(new Uint8Array([0xff, 0xfe, 0x00, 0x80]));
    for (const bytes of nonsense) {
      const id = newId();
      const res = await post(shared, id, base64url(await sealFor(shared, collector, id, bytes)));
      expect(res.status, new TextDecoder().decode(bytes)).toBe(400);
      fails(res, 400, "invalid");
    }
  });

  it("needs an id of 22 characters", async () => {
    const good = newId();
    for (const id of [undefined, null, 5, "", good.slice(1), `${good}A`, `${good.slice(1)}+`, `${good.slice(1)} `, `${good.slice(1)}|`]) {
      fails(await post(shared, id, await sealJson(shared, crew.collector, String(id), report(shared, "N1", "no_form"))), 400, "invalid");
    }
    for (const id of ["_-".repeat(11), "Az09".repeat(5) + "zZ"]) ok(await post(shared, id, await sealJson(shared, crew.collector, id, report(shared, "N1", "no_form"))), 201);
  });
});

describe("sending exactly once", () => {
  it("answers a repeat with the first answer and changes nothing", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, owner } = crew;
    const id = newId();
    const photo = await upload(tally, collector);
    const first = await submit(tally, collector, result(tally, "N1", [photo]), id);
    ok(first, 201);
    expect(first.body).toEqual({ id, receivedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) });
    const before = await one(owner, tally, id);
    expect(before.receivedAt).toBe(first.body.receivedAt);

    expect(ok(await submit(tally, collector, result(tally, "N1", [photo]), id))).toEqual(first.body);
    const changed = result(tally, "N2", [photo], { votes: votes(tally.president, 1, 2), valid: 3, cast: 7 });
    expect(ok(await submit(tally, collector, changed, id))).toEqual(first.body);
    expect(await one(owner, tally, id)).toEqual(before);

    // The first answer may have been lost, so a repeat works even after the tally is closed.
    ok(await move(owner, tally.id, "open", "closed"));
    expect(ok(await submit(tally, collector, result(tally, "N1", [photo]), id))).toEqual(first.body);
    expect(await count(tally)).toBe(1);
  });

  it("stores one result when the same one arrives several times at once", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector } = crew;
    const id = newId();
    const content = result(tally, "N1", [await upload(tally, collector)]);
    const answers = await Promise.all(Array.from({ length: 6 }, () => submit(tally, collector, content, id)));
    expect(answers.map((res) => res.status).sort()).toEqual([200, 200, 200, 200, 200, 201]);
    for (const { body } of answers) expect(body).toEqual(answers[0]!.body);
    expect(await count(tally)).toBe(1);
    expect((await one(crew.owner, tally, id)).flags).toEqual([]);
  });

  it("refuses an id used by someone else, also at the same moment", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, collector2, owner } = crew;
    const id = await sent(tally, collector, report(tally, "N1", "no_form"));
    const before = await one(owner, tally, id);
    fails(await submit(tally, collector2, report(tally, "S1", "no_form"), id), 409, "conflict");
    expect(await one(owner, tally, id)).toEqual(before);

    const contested = newId();
    const both = await Promise.all([collector, collector2].map((user) => submit(tally, user, report(tally, "N1", "no_form"), contested)));
    expect(both.map((res) => res.status).sort()).toEqual([201, 409]);
    expect(await count(tally)).toBe(2);
  });

  it("keeps every result for the same form, up to 20 from one person", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, collector2, owner } = crew;
    const send = async (change: object = {}) => submit(tally, collector, result(tally, "N1", [await upload(tally, collector)], { note: "same form", ...change }));
    const ids: string[] = [];
    for (const res of await Promise.all(Array.from({ length: 18 }, () => send()))) ids.push(ok(res, 201).id);
    ids.push(ok(await send(), 201).id);
    // One place is left, so only one of these fits.
    const last = await Promise.all([send(), send(), send()]);
    expect(last.map((res) => res.status).sort()).toEqual([201, 409, 409]);
    ids.push(last.find((res) => res.status === 201)!.body.id);
    fails(await send(), 409, "conflict");

    const { submissions } = await list(owner, tally, "?limit=100");
    expect(submissions.map((s: any) => s.id).sort()).toEqual(ids.sort());
    ok(await submit(tally, collector, result(tally, "N1", [newId()]), ids[0]));
    // Another stream, contest or person is another count.
    ok(await send({ stream: 2 }), 201);
    ok(await send({ contestId: tally.mayor.id, votes: votes(tally.mayor, 120, 180) }), 201);
    await sendResult(tally, collector2, "N1");
  }, 60_000);
});

describe("what a result must hold", () => {
  /** Uploads one photo for a whole table of refusals. That it can still be used shows a refusal leaves nothing behind. */
  async function refuses(cases: [string, object][], base: (photo: string) => object) {
    const before = await count(shared);
    const photo = await upload(shared, crew.collector);
    for (const [what, change] of cases) {
      const res = await submit(shared, crew.collector, { ...base(photo), ...change });
      expect(res.status, `${what}: ${res.text.slice(0, 200)}`).toBe(400);
      fails(res, 400, "invalid");
    }
    expect(await count(shared)).toBe(before);
    ok(await submit(shared, crew.collector, base(photo)), 201);
  }
  const good = (photo: string) => result(shared, "N1", [photo], { stream: 90 });

  it("a whole number for every candidate and nobody else", async () => {
    const { president, mayor } = shared;
    const [a, b] = president.candidates.map((c: any) => c.id);
    const cases: [string, object][] = [-1, 1.5, "5", null, true, 100_000_001, [5], {}].map((figure) => [`votes ${JSON.stringify(figure)}`, { votes: { [a]: figure, [b]: 1 } }]);
    await refuses([
      ...cases,
      ["one candidate missing", { votes: { [a]: 1 } }],
      ["nobody", { votes: {} }],
      ["an unknown candidate too", { votes: { [a]: 1, [b]: 1, nobody: 1 } }],
      ["a candidate of another contest too", { votes: { [a]: 1, [b]: 1, [mayor.candidates[0].id]: 1 } }],
      ["the candidates of another contest", { votes: votes(mayor, 1, 1) }],
      ["votes null", { votes: null }],
      ["votes left out", { votes: undefined }],
      ["votes as a list", { votes: [1, 1] }],
      ["votes as text", { votes: "1,1" }],
    ], good);
  });

  it("whole numbers or null for the totals", async () => {
    await refuses(
      ["valid", "rejected", "cast"].flatMap((name) => [-1, 0.5, "3", true, 100_000_001, []].map((figure): [string, object] => [`${name} ${JSON.stringify(figure)}`, { [name]: figure }])),
      good,
    );
  });

  it("takes figures at both ends of the range, and totals the form does not show", async () => {
    const top = 100_000_000;
    const { president } = shared;
    for (const [stream, change] of [
      { votes: votes(president, 0, 0), valid: 0, rejected: 0, cast: 0 },
      { votes: votes(president, top, top), valid: top, rejected: top, cast: top },
      { valid: null, rejected: null, cast: null },
    ].entries()) {
      const id = await sendResult(shared, crew.collector, "N1", { stream: 80 + stream, ...change });
      const saved = await one(crew.owner, shared, id);
      const { votes: figures, ...totals } = result(shared, "N1", [], change);
      expect(saved).toMatchObject({ valid: totals.valid, rejected: totals.rejected, cast: totals.cast });
      expect(Object.fromEntries(saved.votes.map((v: any) => [v.candidateId, v.votes]))).toEqual(figures);
    }
  });

  it("a known kind, a contest held at the station and a stream it has", async () => {
    const { ward, station } = shared;
    const form: [string, object][] = [
      ["a contest held elsewhere", { contestId: ward.id, votes: votes(ward, 1, 1) }],
      ["an unknown contest", { contestId: "nothing" }],
      ["no contest", { contestId: null }],
      ["stream 0", { stream: 0 }],
      ["one stream too many", { stream: 101 }],
      ["half a stream", { stream: 1.5 }],
      ["stream as text", { stream: "1" }],
      ["no stream", { stream: null }],
    ];
    const kinds: [string, object][] = ["results", "", null, 1, undefined].map((kind) => [`kind ${kind}`, { kind }]);
    await refuses([...form, ...kinds, ["station as text", { stationId: String(station.N1) }]], good);
    await refuses(form, () => report(shared, "N1", "no_form", { stream: 91 }));
    // N3 was imported without a number of streams, which means one.
    fails(await submit(shared, crew.collector, report(shared, "N3", "no_form", { stream: 2 })), 400, "invalid");
    await sent(shared, crew.collector, report(shared, "N3", "no_form"));
    await sent(shared, crew.collector, report(shared, "N1", "no_form", { stream: 100, contestId: shared.mayor.id }));
  });

  it("no contest or stream when it is about the whole station, and no figures without a form", async () => {
    const { president } = shared;
    const figures: [string, object][] = [
      ["votes", { votes: votes(president, 1, 1) }],
      ["no votes as an object", { votes: {} }],
      ["valid", { valid: 0 }],
      ["rejected", { rejected: 0 }],
      ["cast", { cast: 0 }],
    ];
    for (const kind of ["access_refused", "not_opened"] as const) {
      await refuses([
        ["a contest", { contestId: president.id }],
        ["a stream", { stream: 1 }],
        ["both", { contestId: president.id, stream: 1 }],
        ...figures,
      ], () => report(shared, "N2", kind));
    }
    await refuses(figures, () => report(shared, "N1", "no_form", { stream: 92 }));
    for (const kind of ["no_form", "access_refused", "not_opened"] as const) {
      const id = await sent(shared, crew.collector, report(shared, "N2", kind, { votes: null, valid: null, rejected: null, cast: null }));
      expect(await one(crew.owner, shared, id)).toMatchObject({ kind, votes: [], valid: null, rejected: null, cast: null, photos: [] });
    }
  });

  it("notes, times, places and photo sources in the right form", async () => {
    await refuses([
      ["a note of 501", { note: "n".repeat(501) }],
      ["a note that is a number", { note: 5 }],
      ["a time that is not one", { capturedAt: "yesterday" }],
      ["a time that is a number", { capturedAt: 5 }],
      ["a place that is text", { location: "here" }],
      ["a place with text in it", { location: { latitude: "-26", longitude: "28", accuracy: "5" } }],
      ["a place without its longitude", { location: { latitude: -26, accuracy: 5 } }],
    ], good);
    const sources = [newSource().slice(1), `${newSource()}A`, `${newSource().slice(1)}+`, "", 5];
    await refuses(sources.map((source): [string, object] => [`source ${source}`, { photos: [{ id: newId(), source }] }]), good);
    const photo = await upload(shared, crew.collector);
    for (const source of sources) fails(await submit(shared, crew.collector, { ...good(photo), photos: [{ id: photo, source }] }), 400, "invalid");

    const note = "n".repeat(500);
    const capturedAt = "2027-05-12T19:03:00.000Z";
    const full = await sent(shared, crew.collector, { ...good(photo), photos: [{ id: photo, source: newSource() }], note, capturedAt });
    expect(await one(crew.owner, shared, full)).toMatchObject({ note, capturedAt });
    for (const nothing of [{ note: null, capturedAt: null, location: null }, {}]) {
      const id = await sendResult(shared, crew.collector, "N1", nothing);
      expect(await one(crew.owner, shared, id)).toMatchObject({ note: null, capturedAt: null, distance: null });
    }
  });

  it("1 to 5 photos for a result, and 0 to 5 for the rest", async () => {
    const { collector, owner } = crew;
    const six = await Promise.all(Array.from({ length: 6 }, () => upload(shared, collector)));
    fails(await submit(shared, collector, result(shared, "N1", [])), 400, "invalid");
    fails(await submit(shared, collector, result(shared, "N1", six)), 400, "invalid");
    fails(await submit(shared, collector, report(shared, "N1", "no_form", { photos: six.map((id) => ({ id })) })), 400, "invalid");
    for (const photos of [undefined, null, "photo", {}, [null], [six[0]], [{}], [{ id: 5 }]]) {
      fails(await submit(shared, collector, result(shared, "N1", [], { photos })), 400, "invalid");
    }
    const five = six.slice(0, 5);
    const id = await sent(shared, collector, result(shared, "N1", five));
    expect((await one(owner, shared, id)).photos.map((p: any) => p.id).sort()).toEqual([...five].sort());
    const refusedAccess = await sent(shared, collector, report(shared, "N2", "access_refused", { photos: [{ id: six[5] }] }));
    expect((await one(owner, shared, refusedAccess)).photos).toEqual([{ id: six[5] }]);
  });

  it("only photos the same person sent to the same tally and has not used", async () => {
    const tally = await readyTally(crew, teamId);
    const { collector, collector2 } = crew;
    const used = await upload(tally, collector);
    await sent(tally, collector, result(tally, "N1", [used]));
    const cases = {
      "never uploaded": newId(),
      "from someone else": await upload(tally, collector2),
      "from another tally": await upload(shared, collector),
      "already attached": used,
    };
    const fresh = await upload(tally, collector);
    for (const [what, id] of Object.entries(cases)) {
      refused(await submit(tally, collector, result(tally, "N2", [id])), [400, 409], what);
      refused(await submit(tally, collector, result(tally, "N2", [fresh, id])), [400, 409], what);
    }
    expect(await count(tally)).toBe(1);
    // Two results racing for the photo that is left: only one may have it.
    const race = await Promise.all(["N1", "N2"].map((code) => submit(tally, collector, result(tally, code, [fresh]))));
    expect(race.filter((res) => res.status === 201)).toHaveLength(1);
    refused(race.find((res) => res.status !== 201)!, [400, 409]);
    expect(await count(tally)).toBe(2);
  });
});

it("only for stations assigned to the caller, and a refused result can be sent once they are", async () => {
  const tally = await readyTally(crew, teamId);
  const { collector, manager, owner } = crew;
  const id = newId();
  const content = result(tally, "S2", [await upload(tally, collector)]);
  fails(await submit(tally, collector, content, id), 403, "forbidden");
  refused(await submit(tally, collector, { ...report(tally, "N1", "not_opened"), stationId: 999_999 }), [400, 403]);
  expect(await count(tally)).toBe(0);
  await assign(manager, tally.id, collector.id, [tally.station.S2!]);
  ok(await submit(tally, collector, content, id), 201);
  expect((await one(owner, tally, id)).station.code).toBe("S2");
});

it("gives a phone everything it needs, and only its own", async () => {
  const tally = await readyTally(crew, teamId);
  const { collector, collector2, owner } = crew;
  const { president, mayor, ward, station } = tally;
  const strip = ({ id, name, candidates }: any) => ({ id, name, candidates });

  const mine = await collect(collector, tally);
  expect(Object.keys(mine).sort()).toEqual(["contests", "publicKey", "sent", "stations", "tally"]);
  expect(mine.tally).toEqual(ok(await collector.get(`/api/tallies/${tally.id}`)).tally);
  expect(mine.publicKey).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(mine.contests).toHaveLength(2);
  expect(mine.contests).toEqual(expect.arrayContaining([strip(president), strip(mayor)]));
  const plain = ok(await collector.get(`/api/tallies/${tally.id}/stations`)).stations;
  expect(plain).toHaveLength(3);
  const byId = (a: any, b: any) => a.id - b.id;
  expect(mine.stations.map(({ contestIds: _, ...rest }: any) => rest).sort(byId)).toEqual(plain);
  for (const s of mine.stations) expect([...s.contestIds].sort()).toEqual([president.id, mayor.id].sort());
  expect(mine.sent).toEqual([]);

  const theirs = await collect(collector2, tally);
  const held = Object.fromEntries(theirs.stations.map((s: any) => [s.code, [...s.contestIds].sort()]));
  expect(held).toEqual({ N1: [president.id, mayor.id].sort(), S1: [president.id, ward.id].sort() });
  expect(theirs.contests.map((c: any) => c.id).sort()).toEqual([president.id, mayor.id, ward.id].sort());

  // Figures nothing else in the answer can hold by chance.
  const figures = { votes: votes(president, 71_234_567, 1), valid: 72_345_678, rejected: 73_456_789, cast: 74_567_890, note: "Kept from the phone" };
  const photo = await upload(tally, collector);
  const form = await sent(tally, collector, result(tally, "N1", [photo], figures));
  const shut = await sent(tally, collector, report(tally, "N2", "not_opened"));
  const other = await sendResult(tally, collector2, "S1");
  const after = await collect(collector, tally);
  const receivedAt = async (id: string) => (await one(owner, tally, id)).receivedAt;
  expect(after.sent).toHaveLength(2);
  expect(after.sent).toEqual(expect.arrayContaining([
    { id: form, stationId: station.N1, contestId: president.id, stream: 1, kind: "result", receivedAt: await receivedAt(form) },
    { id: shut, stationId: station.N2, contestId: null, stream: null, kind: "not_opened", receivedAt: await receivedAt(shut) },
  ]));
  const text = JSON.stringify(after);
  for (const secret of ["71234567", "72345678", "73456789", "74567890", figures.note, photo, other]) expect(text).not.toContain(secret);

  ok(await owner.post(`/api/tallies/${tally.id}/assignments/remove`, { userId: collector2.id, all: true }));
  expect(await collect(collector2, tally)).toMatchObject({ stations: [], contests: [] });
});
