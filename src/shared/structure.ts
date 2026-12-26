import { foldCase, hasHidden, lengthOf, tidy } from "./text";

/** What one Worker can safely hold in memory at once. Larger countries will need the import split into parts. */
export const MAX_STATIONS = 50_000;
export const MAX_LISTED_ERRORS = 200;

export interface ImportError {
  row: number;
  field: string;
  code: "missing_area" | "missing" | "duplicate_code" | "invalid";
  message: string;
}
/** An area ready to store. Everything inside it has an id from `id` to `lastId`. */
export interface Area {
  id: number;
  lastId: number;
  parentId: number | null;
  level: number;
  name: string;
  stationCount: number;
}
export interface Station {
  id: number;
  areaId: number;
  code: string;
  codeKey: string;
  name: string;
  registeredVoters: number | null;
  latitude: number | null;
  longitude: number | null;
  streams: number;
}
interface Node {
  name: string;
  level: number;
  stationCount: number;
  children: Map<string, Node>;
  id: number;
}

/**
 * Turns spreadsheet rows into areas and stations, or into the list of everything wrong with them.
 * Areas are the same when their names match ignoring case and they sit inside the same parent.
 */
export function buildStructure(levels: string[], rows: Record<string, unknown>[]) {
  const errors: ImportError[] = [];
  let errorCount = 0;
  const root: Node = { name: "", level: -1, stationCount: 0, children: new Map(), id: 0 };
  const firstRowOf = new Map<string, number>();
  const pending: (Omit<Station, "id" | "areaId"> & { node: Node })[] = [];
  const depth = levels.length - 1;

  for (const input of rows) {
    const row = input.row as number;
    let good = true;
    const fail = (field: string, code: ImportError["code"], message: string) => {
      good = false;
      errorCount++;
      if (errors.length < MAX_LISTED_ERRORS) errors.push({ row, field, code, message });
    };
    const readText = (value: unknown, field: string, label: string, max: number, missing: ImportError["code"]) => {
      if (value === undefined || value === null || (typeof value === "string" && tidy(value) === "")) {
        fail(field, missing, `Row ${row}: the ${label} is missing.`);
        return "";
      }
      if (typeof value !== "string") {
        fail(field, "invalid", `Row ${row}: the ${label} must be text.`);
        return "";
      }
      const clean = tidy(value);
      if (hasHidden(clean)) fail(field, "invalid", `Row ${row}: the ${label} contains hidden characters.`);
      else if (lengthOf(clean) > max) fail(field, "invalid", `Row ${row}: the ${label} is longer than ${max} characters.`);
      return clean;
    };
    const readNumber = (value: unknown, field: string, label: string, min: number, max: number, whole: boolean) => {
      if (value === undefined || value === null) return null;
      if (typeof value !== "number" || !(value >= min && value <= max) || (whole && !Number.isInteger(value))) {
        fail(field, "invalid", `Row ${row}: the ${label} must be a ${whole ? "whole " : ""}number from ${min} to ${max}.`);
        return null;
      }
      return value;
    };

    const names: string[] = [];
    const given = Array.isArray(input.areas) ? input.areas : [];
    if (given.length > depth) fail("areas", "invalid", `Row ${row}: there are more areas than levels.`);
    else for (let i = 0; i < depth; i++) names.push(readText(given[i], "areas", levels[i]!, 120, "missing_area"));

    const code = readText(input.code, "code", "station code", 60, "missing");
    const codeKey = foldCase(code);
    if (code) {
      const first = firstRowOf.get(codeKey);
      if (first === undefined) firstRowOf.set(codeKey, row);
      else fail("code", "duplicate_code", `Row ${row}: station code ${code} is already used in row ${first}.`);
    }
    const name = readText(input.name, "name", "station name", 120, "missing");
    const registeredVoters = readNumber(input.registeredVoters, "registeredVoters", "number of registered voters", 0, 1_000_000, true);
    const latitude = readNumber(input.latitude, "latitude", "latitude", -90, 90, false);
    const longitude = readNumber(input.longitude, "longitude", "longitude", -180, 180, false);
    const hasLatitude = (input.latitude ?? null) !== null;
    if (hasLatitude !== ((input.longitude ?? null) !== null)) {
      const absent = hasLatitude ? "longitude" : "latitude";
      fail(absent, "invalid", `Row ${row}: the ${absent} is missing. Give both coordinates or neither.`);
    }
    const streams = readNumber(input.streams, "streams", "number of streams", 1, 100, true) ?? 1;
    if (!good || errorCount) continue;

    let node = root;
    node.stationCount++;
    for (const areaName of names) {
      const key = foldCase(areaName);
      let child = node.children.get(key);
      if (!child) node.children.set(key, (child = { name: areaName, level: node.level + 1, stationCount: 0, children: new Map(), id: 0 }));
      child.stationCount++;
      node = child;
    }
    pending.push({ code, codeKey, name, registeredVoters, latitude, longitude, streams, node });
  }

  if (errorCount) return { errors, errorCount, areas: [], stations: [] };

  const areas: Area[] = [];
  const number = (node: Node, parentId: number | null) => {
    for (const child of node.children.values()) {
      child.id = areas.length + 1;
      const area: Area = { id: child.id, lastId: 0, parentId, level: child.level, name: child.name, stationCount: child.stationCount };
      areas.push(area);
      number(child, child.id);
      area.lastId = areas.length;
    }
  };
  number(root, null);
  const stations = pending.map(({ node, ...station }, index): Station => ({ id: index + 1, areaId: node.id, ...station }));
  return { errors, errorCount, areas, stations };
}
