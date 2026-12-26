import { describe, expect, it } from "vitest";
import { castLooksValid, guessOfficial, linesOf, namesIn, type OfficialRow, readOfficial, textsIn } from "../../src/shared/official";

const people = [{ id: "a", name: "Ama Mensah", party: "Unity Party" }, { id: "b", name: "John Banda", party: null }];
const levels = ["Province", "District", "Station"];
const lines = (rows: string[][]) => rows.map((cells, i) => ({ row: i + 2, cells }));

describe("one row for each place", () => {
  const headings = ["Province", "VD Number", "UNITY PARTY", "John Banda", "Spoilt Votes", "Total Valid Votes"];
  it("finds its columns", () => {
    const mapping = guessOfficial(headings, levels, people);
    expect(mapping).toMatchObject({ level: "station", code: 1, wide: true, columns: { a: 2, b: 3, valid: 5, rejected: 4, cast: null } });
    const { rows, errors } = readOfficial(lines([["North", "01020", "1,200", "80", "-", "1 280"]]), mapping, people);
    expect(errors).toEqual([]);
    expect(rows).toEqual([{ row: 2, code: "01020", stream: null, areas: [], votes: [1200, 80], valid: 1280, rejected: null, cast: null }]);
  });
  it("chooses nothing when two columns fit", () => {
    expect(guessOfficial(["Code", "Ama Mensah", "Unity Party", "John Banda"], levels, people).columns).toMatchObject({ a: null, b: 3 });
  });
  it("says what is not a figure", () => {
    const mapping = guessOfficial(headings, levels, people);
    const { errors, errorCount } = readOfficial(lines([["North", "1", "12a", "80", "3.5", "1"], ["North", "", "1", "1", "1", "1"]]), mapping, people);
    expect(errorCount).toBe(3);
    expect(errors).toEqual(["Row 2: “12a” is not a whole number.", "Row 2: “3.5” is not a whole number.", "Row 3: the place is missing."]);
  });
  it("can be about areas", () => {
    const mapping = guessOfficial(["Province", "District", "Ama Mensah", "John Banda"], levels, people);
    expect(mapping.level).toBe(2);
    expect(readOfficial(lines([["North", "Alpha", "1", "2"]]), mapping, people).rows[0]).toMatchObject({ areas: ["North", "Alpha"], votes: [1, 2] });
  });
});

describe("what is not guessed", () => {
  it("total votes, which can be the valid votes", () => {
    expect(guessOfficial(["Code", "Ama Mensah", "John Banda", "Total votes"], levels, people).columns.cast).toBeNull();
    expect(guessOfficial(["Code", "Ama Mensah", "John Banda", "Total votes cast"], levels, people).columns.cast).toBe(3);
  });
  it("the code of a district, which is not a station", () => {
    expect(guessOfficial(["Province", "District", "District code", "Ama Mensah"], levels, people)).toMatchObject({ level: 2, code: null });
    expect(guessOfficial(["Voting district number", "Ama Mensah"], levels, people)).toMatchObject({ level: "station", code: 0 });
  });
  it("a name with other vowels", () => {
    const [ram, jose] = [{ id: "r", name: "राम", party: null }, { id: "j", name: "José Núñez", party: null }];
    expect(namesIn(lines([["रीमा"], ["राम"], ["JOSE NUNEZ"]]), 0, [ram, jose])).toEqual({ रीमा: null, राम: "r", "JOSE NUNEZ": "j" });
  });
  it("whether votes cast are really the valid votes, so it asks", () => {
    const row = (votes: number[], rejected: number | null, cast: number | null): OfficialRow => ({ row: 2, code: "1", stream: null, areas: [], votes, valid: null, rejected, cast });
    expect(castLooksValid([row([1, 2], 4, 3), row([5, 5], null, 10)])).toBe(true);
    expect(castLooksValid([row([1, 2], 4, 7), row([5, 5], 1, 11)])).toBe(false);
    expect(castLooksValid([row([1, 2], 0, 3), row([1, 2], 1, null)])).toBe(false);
  });
});

describe("a file with several contests", () => {
  const file = lines([["7", "President", "Unity Party", "10", "31"], ["7", "Mayor", "Unity Party", "12", "40"], ["7", "Mayor", "Someone else", "9", "40"], ["8", "Mayor", "Someone else", "5", "70"]]);
  const mapping = { ...guessOfficial(["Station code", "Contest", "Party", "Votes", "In the box"], levels, people), totals: { valid: null, rejected: null, cast: 4 } };
  const only = { column: 1, value: "president" };
  it("is read for one of them", () => {
    expect(textsIn(file, 1)).toEqual(["President", "Mayor"]);
    const chosen = { ...mapping, only, meaning: namesIn(linesOf(file, { only }), 2, people) };
    expect(chosen.meaning).toEqual({ "Unity Party": "a" });
    expect(readOfficial(file, chosen, people)).toMatchObject({ errorCount: 0, rows: [{ code: "7", votes: [10, null], cast: 31 }] });
  });
  it("never takes the totals of names that are not in this contest", () => {
    const { rows, errors } = readOfficial([file[0]!, ...file.slice(2)], { ...mapping, meaning: namesIn(file, 2, people) }, people);
    expect(errors).toEqual([]);
    expect(rows).toMatchObject([{ code: "7", votes: [10, null], cast: 31 }]);
  });
});

describe("one row for each candidate", () => {
  const file = lines([["7", "Unity Party", "10", "31"], ["7", "JOHN BANDA", "20", "31"], ["8", "Unity Party", "5", "9"], ["7", "Rejected votes", "1", "31"], ["8", "Someone else", "4", "9"]]);
  const mapping = guessOfficial(["Voting station number", "Party", "Votes", "Ballots in the box"], levels, people);
  it("comes together by place", () => {
    expect(mapping).toMatchObject({ code: 0, wide: false, name: 1, votes: 2 });
    const meaning = namesIn(file, 1, people);
    expect(meaning).toEqual({ "Unity Party": "a", "JOHN BANDA": "b", "Rejected votes": "rejected", "Someone else": null });
    const { rows, errors } = readOfficial(file, { ...mapping, meaning, totals: { valid: null, rejected: null, cast: 3 } }, people);
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { row: 2, code: "7", stream: null, areas: [], votes: [10, 20], valid: null, rejected: 1, cast: 31 },
      { row: 4, code: "8", stream: null, areas: [], votes: [5, null], valid: null, rejected: null, cast: 9 },
    ]);
  });
  it("never adds up two rows about the same candidate and place", () => {
    const { errors } = readOfficial([...file, { row: 9, cells: ["7", "unity party", "1", "32"] }], { ...mapping, meaning: namesIn(file, 1, people), totals: { valid: null, rejected: null, cast: 3 } }, people);
    expect(errors).toEqual(["Row 9: this place has two different totals.", "Row 9: “unity party” is there twice for the same place."]);
  });
});
