/** Photo reading, with a stand-in for the reader: the real one only runs on Cloudflare. */
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { joinPages, readSubmission, readWaiting } from "../../src/server/reading";
import { askCheck, corrected, decision, decisionsPath, newForm } from "../acceptance/checking-helpers";
import { jpeg, one, type Ready, readyTally, sendResult, upload } from "../acceptance/collecting-helpers";
import { type Crew, fails, type Json, ok, registerCrew, teamFor } from "../acceptance/helpers";

const e = env as any;
let crew: Crew;
let teamId: string;
let tally: Ready;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  tally = await readyTally(crew, teamId);
}, 60_000);

/** A result that is still to be read, as it is when reading is switched on. The figures are 120, 180, 300, 4 and 304. */
async function unread(photos = 1) {
  const id = photos === 1 ? await newForm(tally, crew.collector)
    : await sendResult(tally, crew.collector, "N1", { stream: 99, photos: await Promise.all(Array.from({ length: photos }, async () => ({ id: await upload(tally, crew.collector, jpeg()) }))) });
  await e.DB.prepare("INSERT INTO readings (submission_id) VALUES (?)").bind(id).run();
  return id;
}
const sure = (value: unknown, confidence = 0.99) => ({ type: "number", value, confidence });
const RIGHT = { c1: sure(120), c2: sure(180), valid: sure(300), rejected: sure(4), cast: sure(304) };
/** Runs with a reader that gives these answers, one for each photo, and returns what it was asked. */
async function readWith(work: (env: any) => Promise<unknown>, ...answers: (object | Error)[]) {
  const asked: Json[] = [];
  const run = async (_model: string, input: Json) => {
    asked.push(input);
    const answer = answers[Math.min(asked.length, answers.length) - 1]!;
    if (answer instanceof Error) throw answer;
    return { answers: answer };
  };
  await work({ DB: e.DB, PHOTOS: e.PHOTOS, AI: { run } });
  return asked;
}
const laterOn = (id: string) => e.DB.prepare("UPDATE readings SET tried_at = '2020-01-01T00:00:00.000Z' WHERE submission_id = ?").bind(id).run();
const compared = (item: Json) => item.comparison.map((row: Json) => [row.typed, row.read, row.state]);

describe("reading a photo", () => {
  it("compares every figure, and is not told what was typed", async () => {
    const id = await unread();
    const asked = await readWith((env) => readSubmission(env, id), { ...RIGHT, c1: sure(150), rejected: sure(4, 0.5), cast: sure(null) });
    expect(asked).toHaveLength(1);
    expect(Object.keys(asked[0].fields)).toEqual(["c1", "c2", "valid", "rejected", "cast"]);
    const { images, ...rest } = asked[0];
    expect(images).toHaveLength(1);
    for (const figure of [120, 180, 300, 304]) expect(JSON.stringify(rest)).not.toContain(String(figure));

    const item = await one(crew.checker, tally, id);
    expect(item.reading).toEqual({ state: "done", readAt: expect.any(String) });
    expect(compared(item)).toEqual([[120, 150, "different"], [180, 180, "same"], [300, 300, "same"], [4, null, "unclear"], [304, null, "unclear"]]);
  });

  it.each([-1, 1.5, "120", 1e12, true])("treats %j as not read", async (value) => {
    const id = await unread();
    await readWith((env) => readSubmission(env, id), { ...RIGHT, c1: sure(value) });
    expect(compared(await one(crew.checker, tally, id))[0]).toEqual([120, null, "unclear"]);
  });

  it("puts several pages together, and does not choose between two answers", async () => {
    expect(joinPages([{ a: 1, b: null, c: 3, d: null }, { a: null, b: 2, c: 4, d: null }, { a: 1, b: null, c: null, d: null }])).toEqual({ a: 1, b: 2, c: null, d: null });
    const id = await unread(2);
    const none = sure(null);
    const asked = await readWith((env) => readSubmission(env, id), { ...RIGHT, valid: none, rejected: none, cast: none }, { ...RIGHT, c1: none, c2: none });
    expect(asked).toHaveLength(2);
    expect(compared(await one(crew.checker, tally, id)).every((row: Json) => row[2] === "same")).toBe(true);
  });

  it("happens once, tries 3 times, and then gives up", async () => {
    const id = await unread();
    const twice = await readWith((env) => Promise.all([readSubmission(env, id), readSubmission(env, id)]), RIGHT);
    expect(twice).toHaveLength(1);
    expect(await readWith((env) => readWaiting(env), RIGHT)).toHaveLength(0);

    const broken = await unread();
    for (let i = 0; i < 3; i++) {
      expect(await readWith((env) => readWaiting(env), new Error("busy"))).toHaveLength(1);
      expect(await readWith((env) => readWaiting(env), new Error("busy")), "too soon").toHaveLength(0);
      await laterOn(broken);
    }
    expect((await one(crew.checker, tally, broken)).reading).toEqual({ state: "failed", readAt: null });
    expect(await readWith((env) => readWaiting(env), RIGHT)).toHaveLength(0);
    ok(await crew.checker.post(decisionsPath(tally, broken), decision(tally, "confirm", (await one(crew.checker, tally, broken)).version)), 201);
  });

  it("tries again after an answer that makes no sense", async () => {
    const id = await unread();
    await readWith((env) => readSubmission(env, id), undefined as any);
    await laterOn(id);
    await readWith((env) => readSubmission(env, id), RIGHT);
    expect((await one(crew.checker, tally, id)).reading.state).toBe("done");
  });
});

describe("checking a figure that was read differently", () => {
  it("needs a look at each one", async () => {
    const { checker } = crew;
    const id = await unread();
    const before = (await one(checker, tally, id)).version;
    await readWith((env) => readSubmission(env, id), { ...RIGHT, c1: sure(150), valid: sure(330) });
    const { comparison, version } = await one(checker, tally, id);
    const [first, , valid] = comparison.map((row: Json) => row.field);
    const send = (action: "confirm" | "correct", change: object) => checker.post(decisionsPath(tally, id), decision(tally, action, version, { comparedByEye: undefined, ...change }));

    fails(await checker.post(decisionsPath(tally, id), decision(tally, "confirm", before, { resolved: [first, valid] })), 409, "conflict");
    for (const resolved of [undefined, null, [], [first], [first, first], [first, valid, "cast"], "valid"]) {
      for (const action of ["confirm", "correct"] as const) expect(fails(await send(action, { resolved }), 400, "invalid").field, `${action} ${resolved}`).toBe("resolved");
    }
    ok(await send("correct", { ...corrected(tally), resolved: [valid, first] }), 201);
  });
});

it("the log cannot be altered, and it shows when someone does so anyway", async () => {
  const good = ok(await askCheck(crew.owner, teamId));
  expect(good.ok).toBe(true);
  const alter = (sql: string) => e.DB.prepare(sql).bind(teamId).run();
  const change = "UPDATE log SET detail = '{}' WHERE team_id = ? AND position = 3";
  await expect(alter(change)).rejects.toThrow("cannot be changed");
  await expect(alter("DELETE FROM log WHERE team_id = ?")).rejects.toThrow("cannot be deleted");

  // Someone with full access to the database can remove these protections, but not without a trace.
  await e.DB.batch([e.DB.prepare("DROP TRIGGER log_cannot_change"), e.DB.prepare("DROP TRIGGER log_cannot_be_deleted")]);
  await alter(change);
  expect(ok(await askCheck(crew.owner, teamId))).toMatchObject({ ok: false, brokenAt: 3 });
  await alter("DELETE FROM log WHERE team_id = ? AND position <= 2");
  expect(ok(await askCheck(crew.owner, teamId))).toMatchObject({ ok: false, brokenAt: 1 });
});
