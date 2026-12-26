/** Photos: what is accepted, what is taken out before storing, sending exactly once, and how many can wait. */
import { beforeAll, describe, expect, it } from "vitest";
import { type Crew, fails, ok, registerCrew, teamFor } from "./helpers";
import {
  app13, app2, assemble, base64url, comment, exif, getPhoto, GPS_FIGURE, HIDDEN, indexOfBytes, jpeg, type JpegOptions, jpegParts, newId, photoPath, putPhoto, type Ready,
  readyTally, refused, report, result, sealFor, segment, sendBytes, sent, submit, upload, utf8, xmp,
} from "./collecting-helpers";

let crew: Crew;
let teamId: string;
let tally: Ready;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  tally = await readyTally(crew, teamId);
}, 60_000);

/** Uploads a photo, attaches it so that the team may look at it, and downloads it again. */
async function stored(photo: Uint8Array): Promise<Uint8Array> {
  const id = await upload(tally, crew.collector, photo);
  await sent(tally, crew.collector, report(tally, "N1", "no_form", { photos: [{ id }] }));
  const res = await getPhoto(tally, crew.owner, id);
  ok(res);
  return res.bytes;
}

describe("hidden details", () => {
  const trailing = utf8(`${HIDDEN}-trailing`);
  const cases: Record<string, JpegOptions> = {
    "nothing hidden": {},
    "location and device in EXIF": { before: [exif()] },
    "XMP": { before: [xmp()] },
    "APP2, APP13 and a comment": { before: [app2(), app13(), comment()] },
    "all of them, twice, with fill bytes in front": { before: [exif(), [0xff, 0xff], xmp(), app2(), app13(), comment(), exif(), comment()] },
    "bytes after the end": { after: trailing },
    "a second picture after the end": { after: jpeg({ before: [exif()] }) },
    "segments between the scans of a progressive picture": { between: [comment(), exif(), xmp()] },
    "restart markers and stuffed bytes": { tricky: true, before: [exif()], after: trailing },
  };

  it.each(Object.entries(cases))("%s: gone, and the picture is untouched", async (_, options) => {
    const picture = jpegParts(options);
    const file = assemble(picture, options);
    const kept = await stored(file);
    expect(indexOfBytes(kept, utf8(HIDDEN)), "a hidden detail was stored").toBe(-1);
    expect(indexOfBytes(kept, GPS_FIGURE), "the location was stored").toBe(-1);

    expect([...kept.slice(0, 2)]).toEqual([0xff, 0xd8]);
    let at = 2;
    for (const part of [...picture.parts, picture.scan]) {
      at = indexOfBytes(kept, part, at);
      expect(at, "part of the picture is missing").toBeGreaterThan(0);
      at += part.length;
    }
    expect([...kept.slice(at)], "the file must end where the picture ends").toEqual([0xff, 0xd9]);
  });
});

describe("what is accepted", () => {
  it("refuses anything that is not a JPEG", async () => {
    const good = jpeg({ before: [exif()] });
    const bad: [string, Uint8Array][] = [
      ["nothing", new Uint8Array(0)],
      ["text", utf8("this is not a photo")],
      ["a PNG", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Uint8Array(100)])],
      ["a page", utf8("<!doctype html><script>alert(1)</script>")],
      ["only the start marker", good.slice(0, 2)],
      ["a start and an end with nothing between", new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
      ["cut off inside a segment", good.slice(0, 40)],
      ["a segment longer than the file", new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3])],
      ["a segment with an impossible length", new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 0, 0xff, 0xd9])],
      ["a JPEG with something in front", new Uint8Array([0, ...good])],
      ["segments but no picture", new Uint8Array([0xff, 0xd8, ...segment(0xfe, utf8("hello")), 0xff, 0xd9])],
    ];
    for (const [what, bytes] of bad) {
      const id = newId();
      const res = await putPhoto(tally, crew.collector, id, bytes);
      expect(res.status, `${what}: ${res.text}`).toBe(400);
      expect(fails(res, 400, "invalid").field, what).toBe("photo");
      fails(await getPhoto(tally, crew.owner, id), 404, "not_found");
    }
  });

  it("takes almost 6 MB and refuses more than 6 MB", async () => {
    const big = jpeg({ blocks: 1720 });
    expect(big.length).toBeGreaterThan(5_900_000);
    expect(big.length).toBeLessThan(6_000_000);
    expect((await stored(big)).length).toBeGreaterThan(5_900_000);
    const tooBig = jpeg({ blocks: 1780 });
    expect(tooBig.length).toBeGreaterThan(6 * 1024 * 1024);
    expect(fails(await putPhoto(tally, crew.collector, newId(), tooBig), 400, "invalid").field).toBe("photo");
  }, 60_000);

  it("needs a photo sealed for this tally, person and id", async () => {
    const { collector, collector2 } = crew;
    const other = await readyTally(crew, teamId);
    const id = newId();
    const good = await sealFor(tally, collector, id, jpeg());
    const flip = (at: number) => good.map((byte, i) => (i === at ? byte ^ 1 : byte));
    const bad: [string, Uint8Array][] = [
      ["another tally", await sealFor({ ...tally, id: other.id }, collector, id, jpeg())],
      ["another person", await sealFor(tally, collector2, id, jpeg())],
      ["another id", await sealFor(tally, collector, newId(), jpeg())],
      ["not sealed", jpeg()],
      ["base64url", utf8(base64url(good))],
      ...[0, 1, 65, 77, good.length - 1].map((at): [string, Uint8Array] => [`byte ${at} changed`, flip(at)]),
      ...[0, 1, 64, 65, 77, 92, 93, good.length - 1].map((length): [string, Uint8Array] => [`first ${length} bytes`, good.slice(0, length)]),
      ["zeros", new Uint8Array(500)],
    ];
    for (const [what, bytes] of bad) {
      const res = await sendBytes(collector, "PUT", photoPath(tally, id), bytes);
      expect(res.status, what).toBe(400);
      fails(res, 400, "invalid");
    }
    fails(await sendBytes(collector, "PUT", photoPath(tally, id)), 400, "invalid");
    expect(ok(await sendBytes(collector, "PUT", photoPath(tally, id), good))).toEqual({ id });
  });

  it("needs an id of 22 characters", async () => {
    for (const id of ["short", `${newId()}A`, `${newId().slice(1)}.`, `${newId().slice(1)}%20`]) {
      refused(await putPhoto(tally, crew.collector, id), [400, 404], id);
    }
  });

  it("needs the X-Vhota header like every other change", async () => {
    const id = newId();
    const sealed = await sealFor(tally, crew.collector, id, jpeg());
    fails(await sendBytes(crew.collector, "PUT", photoPath(tally, id), sealed, { "X-Vhota": null }), 403, "csrf");
    fails(await sendBytes(crew.collector, "PUT", photoPath(tally, id), sealed, { Origin: "https://elsewhere.test" }), 403, "csrf");
  });
});

describe("sending the same id again", () => {
  it("changes nothing, before and after the photo is attached", async () => {
    const { collector, owner } = crew;
    const id = newId();
    const first = jpeg();
    const answers = await Promise.all(Array.from({ length: 4 }, () => putPhoto(tally, collector, id, first)));
    for (const res of answers) expect(ok(res)).toEqual({ id });
    expect(ok(await putPhoto(tally, collector, id, jpeg()))).toEqual({ id });
    const submission = await sent(tally, collector, result(tally, "N1", [id]));
    const { bytes } = await getPhoto(tally, owner, id);
    expect(indexOfBytes(bytes, jpegTable(first)), "the first photo must be the one that is kept").toBeGreaterThan(0);

    expect(ok(await putPhoto(tally, collector, id, jpeg()))).toEqual({ id });
    expect((await getPhoto(tally, owner, id)).bytes).toEqual(bytes);
    // Being sent again must not make it free for another result.
    refused(await submit(tally, collector, result(tally, "N2", [id])), [400, 409]);
    expect(ok(await owner.get(`/api/tallies/${tally.id}/submissions/${submission}`)).submission.photos).toEqual([{ id }]);
  });

  it("is refused when the id belongs to someone else", async () => {
    const { collector, collector2, owner } = crew;
    const first = jpeg();
    const id = await upload(tally, collector, first);
    fails(await putPhoto(tally, collector2, id), 409, "conflict");
    await sent(tally, collector, result(tally, "N1", [id]));
    expect(indexOfBytes((await getPhoto(tally, owner, id)).bytes, jpegTable(first))).toBeGreaterThan(0);

    const contested = newId();
    const both = await Promise.all([collector, collector2].map((user) => putPhoto(tally, user, contested)));
    expect(both.map((res) => res.status).sort()).toEqual([200, 409]);
  });
});

/** The random table that tells one test photo from another. It follows the 20 bytes every test photo starts with. */
const jpegTable = (photo: Uint8Array) => photo.slice(20, 20 + 69);

it("lets one person have 50 photos waiting", async () => {
  // The second collector does this in a tally of its own, so that photos left waiting cannot disturb another test.
  const own = await readyTally(crew, teamId, "practice");
  const { collector, collector2, owner } = crew;
  const ids: string[] = [];
  for (let batch = 0; batch < 6; batch++) ids.push(...(await Promise.all(Array.from({ length: 8 }, () => upload(own, collector2)))));
  ids.push(await upload(own, collector2));
  // One place is left, so only one of these fits.
  const last = Array.from({ length: 3 }, newId);
  const answers = await Promise.all(last.map((id) => putPhoto(own, collector2, id)));
  expect(answers.map((res) => res.status).sort()).toEqual([200, 409, 409]);
  fails(await putPhoto(own, collector2, newId()), 409, "conflict");
  expect(ok(await putPhoto(own, collector2, ids[0]!))).toEqual({ id: ids[0] });
  await upload(own, collector);

  await sent(own, collector2, result(own, "S1", ids.slice(0, 2)));
  await upload(own, collector2);
  await upload(own, collector2);
  fails(await putPhoto(own, collector2, newId()), 409, "conflict");
  // Leaving practice deletes the photos that were waiting, so they no longer count.
  ok(await owner.post(`/api/tallies/${own.id}/status`, { from: "practice", to: "open" }));
  await upload(own, collector2);
}, 60_000);

it("is served as a JPEG that nobody may keep", async () => {
  const id = await upload(tally, crew.collector);
  await sent(tally, crew.collector, result(tally, "N1", [id], { stream: 2 }));
  const res = await getPhoto(tally, crew.checker, id);
  ok(res);
  expect(res.headers.get("Content-Type")).toBe("image/jpeg");
  expect(res.headers.get("Cache-Control")).toBe("no-store");
});
