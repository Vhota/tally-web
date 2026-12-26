import { unzip, type Unzipped } from "fflate";
import type { Line } from "../shared/sheet";

const MAX_UNPACKED = 300 * 1024 * 1024;

const unpack = (bytes: Uint8Array) =>
  new Promise<Unzipped>((resolve, reject) => {
    let total = 0;
    unzip(
      bytes,
      {
        filter: (file) => {
          if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(file.name)) return false;
          total += file.originalSize;
          return total <= MAX_UNPACKED;
        },
      },
      (error, files) =>
        error ? reject(new Error("This file could not be opened. Save it again as .xlsx or CSV.")) : total > MAX_UNPACKED ? reject(new Error("This spreadsheet is too large.")) : resolve(files),
    );
  });

const NS = "*";
const all = (node: Document | Element, name: string) => Array.from(node.getElementsByTagNameNS(NS, name));
/** Phonetic guides sit beside the real text in some Japanese files, and are not part of it. */
const textOf = (node: Element) =>
  all(node, "t").filter((t) => t.parentElement?.localName !== "rPh").map((t) => t.textContent ?? "").join("");

function columnIndex(reference: string): number {
  let index = 0;
  for (const letter of reference.match(/^[A-Z]+/)?.[0] ?? "A") index = index * 26 + letter.charCodeAt(0) - 64;
  return index - 1;
}

/** Codes such as 00123 are often the number 123 with a format of 00000. Gives that width for each cell style. */
function zeroPadding(styles: Document | undefined | null | ""): number[] {
  if (!styles) return [];
  const formats = new Map(all(styles, "numFmt").map((f) => [f.getAttribute("numFmtId"), f.getAttribute("formatCode") ?? ""]));
  const used = all(styles, "cellXfs")[0];
  return used ? all(used, "xf").map((xf) => /^"?(0{2,})"?$/.exec(formats.get(xf.getAttribute("numFmtId")) ?? "")?.[1]!.length ?? 0) : [];
}

/** Reads the first sheet of an Excel file as text. */
export async function readXlsx(bytes: Uint8Array): Promise<Line[]> {
  const files = await unpack(bytes);
  const decoder = new TextDecoder();
  const parse = (name: string) => files[name] && new DOMParser().parseFromString(decoder.decode(files[name]), "application/xml");
  const workbook = parse("xl/workbook.xml");
  const relations = parse("xl/_rels/workbook.xml.rels");
  const first = workbook && all(workbook, "sheet").find((sheet) => !/hidden/i.test(sheet.getAttribute("state") ?? ""));
  const id = first && Array.from(first.attributes).find((a) => a.localName === "id" && a.name !== "sheetId")?.value;
  const target = relations && all(relations, "Relationship").find((r) => r.getAttribute("Id") === id)?.getAttribute("Target");
  const sheet = target && parse(target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  if (!sheet) throw new Error("No sheet was found in this file. Save it again as .xlsx or CSV.");
  const strings = parse("xl/sharedStrings.xml");
  const shared = strings ? all(strings, "si").map(textOf) : [];

  const zeros = zeroPadding(parse("xl/styles.xml"));

  let lastRow = 0;
  return all(sheet, "row").map((row) => {
    lastRow = Number(row.getAttribute("r")) || lastRow + 1;
    const cells: string[] = [];
    for (const cell of all(row, "c")) {
      const reference = cell.getAttribute("r");
      const index = reference ? columnIndex(reference) : cells.length;
      const type = cell.getAttribute("t");
      const value = all(cell, "v")[0]?.textContent ?? "";
      while (cells.length < index) cells.push("");
      cells[index] = type === "s" ? (shared[Number(value)] ?? "") : type === "inlineStr" ? textOf(cell) : type === null || type === "n" ? value.padStart(value && /^\d+$/.test(value) ? (zeros[Number(cell.getAttribute("s") ?? 0)] ?? 0) : 0, "0") : value;
    }
    return { row: lastRow, cells };
  });
}
