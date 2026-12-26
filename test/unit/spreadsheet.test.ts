import { describe, expect, it } from "vitest";
import { decodeText, parseCsv } from "../../src/shared/csv";
import { guessMapping, readDecimal, readWhole } from "../../src/shared/sheet";

describe("reading CSV", () => {
  it("handles quotes, separators, line endings and a byte order mark", () => {
    expect(parseCsv('\uFEFFa,b\r\n"x, ""y""","1\n2"\r\n')).toEqual([["a", "b"], ['x, "y"', "1\n2"]]);
    expect(parseCsv("a;b\n1,5;2")).toEqual([["a", "b"], ["1,5", "2"]]);
    expect(parseCsv("a\tb\r1\t2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(() => parseCsv('a,b\n"open,1')).toThrow(/quotation mark/);
  });
  it("reads files saved by older versions of Excel", () => {
    expect(decodeText(new Uint8Array([0x53, 0xe3, 0x6f]))).toBe("São");
    expect(decodeText(new TextEncoder().encode("São"))).toBe("São");
  });
});

describe("reading numbers", () => {
  it.each([
    ["1200", 1200], ["12,345", 12345], ["12 345", 12345], ["12.345", 12345], ["12.000", 12000], ["950.000", 950000],
    ["1.234.567", 1234567], ["345.0", 345], ["", null], ["n/a", "n/a"], ["12.5", "12.5"], ["1.234,567", "1.234,567"], ["-5", "-5"], ["#N/A", "#N/A"],
  ])("%s registered voters is %s", (cell, expected) => expect(readWhole(cell)).toBe(expected));
  it("reads coordinates with a point or a comma", () => {
    expect(readDecimal("-26,2041")).toBe(-26.2041);
    expect(readDecimal("28.0473")).toBe(28.0473);
    expect(readDecimal("26°12'S")).toBe("26°12'S");
  });
});

describe("matching columns", () => {
  it("matches clear headings", () => {
    expect(guessMapping(["Province", "Ward Name", "Station Code", "Station Name", "Registered voters", "Lat", "Long"], ["Province", "Ward"])).toEqual({
      areas: [0, 1], code: 2, name: 3, registeredVoters: 4, latitude: 5, longitude: 6, streams: null,
    });
  });
  it("prefers the certain heading and leaves unclear ones for the person", () => {
    const mapping = guessMapping(["No", "Station Code", "Registered voters (female)", "Total registered voters"], []);
    expect(mapping).toMatchObject({ code: 1, registeredVoters: 3 });
    expect(guessMapping(["Registered male", "Registered female", "No"], [])).toMatchObject({ registeredVoters: null, code: null });
  });
  it("works for level names in any script", () => {
    expect(guessMapping(["Name", "ክልል"], ["ክልል", "ወረዳ"])).toMatchObject({ areas: [1, null], name: 0 });
  });
});
