/** The automatic checks. Each flag is raised by one thing and stays quiet just short of it. */
import { beforeAll, describe, expect, it } from "vitest";
import { type Crew, ok, registerCrew, row, teamFor } from "./helpers";
import { list, newId, newSource, one, type Ready, readyTally, report, result, sendResult, sent, submit, upload, votes } from "./collecting-helpers";

let crew: Crew;
let teamId: string;
let tally: Ready;
/** Each result gets a stream of its own, otherwise all of them would count as reported again. */
let stream = 0;
/** Stations with 1,000 voters, each for one result, because the streams of a station are also compared together. */
const FRESH = Array.from({ length: 40 }, (_, i) => `NF${i + 1}`);
let used = 0;
const fresh = () => FRESH[used++]!;
beforeAll(async () => {
  crew = await registerCrew();
  teamId = await teamFor(crew);
  const at = (latitude: number, longitude: number, registeredVoters = 1000) => ({ registeredVoters, latitude, longitude, streams: 100 });
  tally = await readyTally(crew, teamId, "open", [
    row(0, ["North", "Alpha"], "N1", at(-26, 28, 100_000)),
    row(1, ["North", "Alpha"], "NNOWHERE", { streams: 100 }),
    row(2, ["North", "Alpha"], "NHIGH", at(60, 10)),
    row(3, ["North", "Alpha"], "NEDGE", at(0, 179.995)),
    row(4, ["South", "Gamma"], "S1", at(-30, 25)),
    ...FRESH.map((code, i) => row(i + 5, ["North", "Beta"], code, at(-26, 28))),
  ]);
}, 60_000);

const flagsOf = async (id: string, from = tally): Promise<string[]> => [...(await one(crew.owner, from, id)).flags].sort();
const flagsFor = async (code: string, change: object) => flagsOf(await sendResult(tally, crew.collector, code, { stream: ++stream, ...change }));

describe("figures", () => {
  // The candidates have 120 and 180 votes, 4 were rejected and 1,000 people are registered, unless a case says otherwise.
  const cases: [string, object, string[]][] = [
    ["nothing wrong", {}, []],
    ["one vote more than valid", { valid: 299, cast: 303 }, ["votes_do_not_add_up"]],
    ["one vote less than valid", { valid: 301, cast: 305 }, ["votes_do_not_add_up"]],
    ["cast one too high", { cast: 305 }, ["totals_do_not_add_up"]],
    ["cast one too low", { cast: 303 }, ["totals_do_not_add_up"]],
    ["both sums wrong", { valid: 299 }, ["totals_do_not_add_up", "votes_do_not_add_up"]],
    ["no valid", { valid: null }, ["total_missing"]],
    ["no valid, and a cast that cannot be right", { valid: null, cast: 1 }, ["total_missing"]],
    ["no rejected", { rejected: null }, ["total_missing"]],
    ["no rejected, and votes that do not add up", { rejected: null, valid: 299 }, ["total_missing", "votes_do_not_add_up"]],
    ["no cast", { cast: null }, ["total_missing"]],
    ["no totals at all", { valid: null, rejected: null, cast: null }, ["total_missing"]],
    ["everyone voted", { valid: 300, rejected: 700, cast: 1000 }, []],
    ["one more than everyone", { valid: 300, rejected: 701, cast: 1001 }, ["more_votes_than_voters"]],
    ["cast within the limit though the rest is not", { rejected: 900, cast: 1000 }, ["totals_do_not_add_up"]],
    ["no cast, valid and rejected at the limit", { rejected: 700, cast: null }, ["total_missing"]],
    ["no cast, valid and rejected over it", { rejected: 701, cast: null }, ["more_votes_than_voters", "total_missing"]],
    ["no cast or valid, votes and rejected at the limit", { valid: null, rejected: 700, cast: null }, ["total_missing"]],
    ["no cast or valid, votes and rejected over it", { valid: null, rejected: 701, cast: null }, ["more_votes_than_voters", "total_missing"]],
    ["no cast or rejected, valid at the limit", { valid: 1000, rejected: null, cast: null }, ["total_missing", "votes_do_not_add_up"]],
    ["no cast or rejected, valid over it", { valid: 1001, rejected: null, cast: null }, ["more_votes_than_voters", "total_missing", "votes_do_not_add_up"]],
  ];
  it.each(cases)("%s", async (_, change, flags) => {
    expect(await flagsFor(fresh(), change)).toEqual(flags);
  });

  it("uses the candidates' votes when there are no totals at all", async () => {
    const { president } = tally;
    const none = { valid: null, rejected: null, cast: null };
    expect(await flagsFor(fresh(), { ...none, votes: votes(president, 400, 600) })).toEqual(["total_missing"]);
    expect(await flagsFor(fresh(), { ...none, votes: votes(president, 400, 601) })).toEqual(["more_votes_than_voters", "total_missing"]);
  });

  it("cannot say there are too many votes when the number of voters is not known", async () => {
    expect(await flagsFor("NNOWHERE", { valid: 300, rejected: 90_000_000, cast: 90_000_300 })).toEqual([]);
  });
});

describe("distance", () => {
  const send = async (code: string, latitude: number, longitude: number, accuracy = 0) => {
    const id = await sendResult(tally, crew.collector, code, { stream: ++stream, location: { latitude, longitude, accuracy } });
    const { distance, flags } = await one(crew.owner, tally, id);
    return { distance, flags };
  };
  // One degree of latitude is about 111.2 km.
  const north = (metres: number) => -26 + metres / 111_195;

  it("is flagged from 2 km, after allowing for the accuracy", async () => {
    const cases: [number, number, boolean][] = [
      [0, 0, false], [1900, 0, false], [2100, 0, true], [2100, 300, false], [2500, 300, true], [50_000, 1000, true], [6900, 60_000, false], [50_000, 60_000, true],
    ];
    for (const [metres, accuracy, far] of cases) {
      const { distance, flags } = await send("N1", north(metres), 28, accuracy);
      expect(flags, `${metres} m, accurate to ${accuracy} m`).toEqual(far ? ["far_from_station"] : []);
      expect(Math.abs(distance - metres), `${distance} for ${metres}`).toBeLessThanOrEqual(1 + metres * 0.01);
    }
  });

  it("is measured on a round earth", async () => {
    // A degree of longitude at 60 degrees north is half as long as at the equator.
    const high = await send("NHIGH", 60, 10.03);
    expect(high.flags).toEqual([]);
    expect(high.distance).toBeGreaterThan(1600);
    expect(high.distance).toBeLessThan(1700);
    // These two are on either side of the line where longitude jumps from 180 to -180.
    const edge = await send("NEDGE", 0, -179.995);
    expect(edge.flags).toEqual([]);
    expect(edge.distance).toBeGreaterThan(1090);
    expect(edge.distance).toBeLessThan(1130);
  });

  it("is not known without a place for both the phone and the station", async () => {
    expect(await send("NNOWHERE", 10, 10)).toEqual({ distance: null, flags: [] });
    for (const change of [{}, { location: null }]) {
      const id = await sendResult(tally, crew.collector, "N1", { stream: ++stream, ...change });
      expect(await one(crew.owner, tally, id)).toMatchObject({ distance: null, flags: [] });
    }
  });

  it("is all that is kept of the phone's place", async () => {
    const location = { latitude: -26.01234567, longitude: 28.07654321, accuracy: 37.125 };
    const id = await sendResult(tally, crew.collector, "N1", { stream: ++stream, location });
    const text = JSON.stringify([await one(crew.owner, tally, id), await list(crew.owner, tally, "?limit=1")]);
    expect(text).not.toMatch(/latitude|longitude|accuracy|location/i);
    for (const figure of Object.values(location)) expect(text).not.toContain(String(figure));
  });
});

describe("a photo used again", () => {
  const send = async (from: Ready, code: string, source: string | undefined, user = crew.collector) => {
    const photo = await upload(from, user);
    return sent(from, user, result(from, code, [], { stream: ++stream, photos: [{ id: photo, source }] }));
  };

  it("is flagged on both results when they are for two stations", async () => {
    const source = newSource();
    const first = await send(tally, "N1", source);
    expect(await flagsOf(first)).toEqual([]);
    // Another person is no excuse.
    const second = await send(tally, "S1", source, crew.collector2);
    expect(await flagsOf(second)).toEqual(["photo_reused"]);
    expect(await flagsOf(first)).toEqual(["photo_reused"]);
  });

  it("is found among several photos", async () => {
    const source = newSource();
    const several = async (code: string, sources: string[]) => {
      const photos = [];
      for (const each of sources) photos.push({ id: await upload(tally, crew.collector), source: each });
      return sent(tally, crew.collector, result(tally, code, [], { stream: ++stream, photos }));
    };
    const first = await several("N1", [newSource(), source]);
    const second = await several("NNOWHERE", [source, newSource(), newSource()]);
    for (const id of [first, second]) expect(await flagsOf(id)).toEqual(["photo_reused"]);
  });

  it("is quiet for the same station, another tally, another photo or no source", async () => {
    const source = newSource();
    const elsewhere = await readyTally(crew, teamId);
    // Only N1 has enough streams there, and nothing else is sent to it.
    const other = await send(elsewhere, "N1", source);
    const ids = [
      await send(tally, "N1", source),
      await send(tally, "N1", source),
      await send(tally, "NNOWHERE", newSource()),
      await send(tally, "N1", undefined),
      await send(tally, "NNOWHERE", undefined),
    ];
    for (const id of ids) expect(await flagsOf(id)).toEqual([]);
    expect(await flagsOf(other, elsewhere)).toEqual([]);
  });
});

describe("reported again", () => {
  /** The contract does not say if a report without figures counts as missing its totals, so only this flag is looked at. */
  const again = async (from: Ready, id: string) => (await flagsOf(id, from)).includes("reported_again");

  it("is flagged on both for the same station, contest and stream, whoever sent them", async () => {
    const own = await readyTally(crew, teamId);
    const { collector, collector2 } = crew;
    const first = await sendResult(own, collector, "N1");
    const quiet = [
      await sendResult(own, collector, "N1", { stream: 2 }),
      await sendResult(own, collector, "N1", { contestId: own.mayor.id, votes: votes(own.mayor, 120, 180) }),
      await sendResult(own, collector, "N2"),
      await sendResult(own, collector2, "S1"),
    ];
    for (const id of [first, ...quiet]) expect(await flagsOf(id, own)).toEqual([]);

    const second = await sendResult(own, collector2, "N1");
    for (const id of [first, second]) expect(await flagsOf(id, own)).toEqual(["reported_again"]);
    for (const id of quiet) expect(await flagsOf(id, own)).toEqual([]);

    // One person sending twice, and a form reported missing after it was photographed, count as well.
    const twice = await sendResult(own, collector, "N1", { stream: 2 });
    const missing = await sent(own, collector, report(own, "N2", "no_form"));
    for (const id of [twice, missing, quiet[0]!, quiet[2]!]) expect(await again(own, id)).toBe(true);
    for (const id of [quiet[1]!, quiet[3]!]) expect(await flagsOf(id, own)).toEqual([]);
  });

  it("is flagged on both when one of them is about the whole station", async () => {
    const own = await readyTally(crew, teamId);
    const { collector, collector2 } = crew;
    const shut = await sent(own, collector, report(own, "N1", "not_opened"));
    const elsewhere = await sent(own, collector, report(own, "N2", "not_opened"));
    const form = await sendResult(own, collector, "N3");
    for (const id of [shut, elsewhere, form]) expect(await again(own, id)).toBe(false);

    const opened = await sendResult(own, collector2, "N1", { stream: 3 });
    for (const id of [shut, opened]) expect(await again(own, id)).toBe(true);
    const kept = await sent(own, collector, report(own, "N3", "access_refused"));
    for (const id of [form, kept]) expect(await again(own, id)).toBe(true);
    expect(await again(own, elsewhere)).toBe(false);
    const shutToo = await sent(own, collector, report(own, "N2", "access_refused"));
    for (const id of [elsewhere, shutToo]) expect(await again(own, id)).toBe(true);
  });

  it("is not caused by sending the same result twice", async () => {
    const own = await readyTally(crew, teamId);
    const id = newId();
    const photo = await upload(own, crew.collector);
    const content = result(own, "N1", [photo]);
    await Promise.all([1, 2].map(() => submit(own, crew.collector, content, id)));
    ok(await submit(own, crew.collector, content, id));
    expect(await flagsOf(id, own)).toEqual([]);
  });
});
