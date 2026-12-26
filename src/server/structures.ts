import type { Area, Station } from "../shared/structure";

/** D1 refuses a value over 2 MB, so long lists are sent as several JSON strings. Measured in UTF-8 bytes. */
export function jsonChunks(items: unknown[], maxBytes = 1_500_000): string[] {
  const chunks: string[] = [];
  const encoder = new TextEncoder();
  let parts: string[] = [];
  let size = 2;
  for (const item of items) {
    const part = JSON.stringify(item);
    const bytes = encoder.encode(part).length + 1;
    if (parts.length && size + bytes > maxBytes) {
      chunks.push(`[${parts.join(",")}]`);
      parts = [];
      size = 2;
    }
    parts.push(part);
    size += bytes;
  }
  if (parts.length) chunks.push(`[${parts.join(",")}]`);
  return chunks;
}

const columns = (count: number) => Array.from({ length: count }, (_, i) => `value ->> ${i}`).join(", ");

export function insertStructure(db: D1Database, id: string, levels: string[], areas: Area[], stations: Station[]) {
  const areaRows = areas.map((a) => [a.id, a.lastId, a.parentId, a.level, a.name, a.stationCount]);
  const stationRows = stations.map((s) => [
    s.id, s.areaId, s.code, s.codeKey, s.name, s.registeredVoters, s.latitude, s.longitude, s.streams,
  ]);
  return [
    db.prepare("INSERT INTO structures (id, levels, station_count) VALUES (?, ?, ?)").bind(id, JSON.stringify(levels), stations.length),
    ...jsonChunks(areaRows).map((json) =>
      db
        .prepare(`INSERT INTO areas (structure_id, id, last_id, parent_id, level, name, station_count) SELECT ?, ${columns(6)} FROM json_each(?)`)
        .bind(id, json),
    ),
    ...jsonChunks(stationRows).map((json) =>
      db
        .prepare(
          `INSERT INTO stations (structure_id, id, area_id, code, code_key, name, registered_voters, latitude, longitude, streams)
           SELECT ?, ${columns(9)} FROM json_each(?)`,
        )
        .bind(id, json),
    ),
  ];
}

/** Copies nothing when the source is gone, so check that the statement after these changed a row. */
export function copyStructure(db: D1Database, from: string, to: string) {
  return [
    db.prepare("INSERT INTO structures (id, levels, station_count) SELECT ?, levels, station_count FROM structures WHERE id = ?").bind(to, from),
    db
      .prepare(
        `INSERT INTO areas (structure_id, id, last_id, parent_id, level, name, station_count)
         SELECT ?, id, last_id, parent_id, level, name, station_count FROM areas WHERE structure_id = ?`,
      )
      .bind(to, from),
    db
      .prepare(
        `INSERT INTO stations (structure_id, id, area_id, code, code_key, name, registered_voters, latitude, longitude, streams)
         SELECT ?, id, area_id, code, code_key, name, registered_voters, latitude, longitude, streams FROM stations WHERE structure_id = ?`,
      )
      .bind(to, from),
  ];
}
