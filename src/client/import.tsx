import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { decodeText, parseCsv } from "../shared/csv";
import { guessMapping, type Line, type Mapping, toRows } from "../shared/sheet";
import { buildStructure, type ImportError, MAX_STATIONS } from "../shared/structure";
import { api, type Tally } from "./api";
import { LevelsEditor } from "./new-tally";
import { Alert, Button, Form, number, plural, Select, useAction } from "./ui";
import { readXlsx } from "./xlsx";

const MAX_FILE = 50 * 1024 * 1024;

export async function readFile(file: File, { most = MAX_STATIONS, needs = "polling station" } = {}): Promise<{ name: string; headings: string[]; lines: Line[] }> {
  if (file.size > MAX_FILE) throw new Error("This file is larger than 50 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error("This is an old Excel file (.xls). Save it as .xlsx or CSV and try again.");
  const all = zipped ? await readXlsx(bytes) : parseCsv(decodeText(bytes)).map((cells, i) => ({ row: i + 1, cells }));
  const lines = all.filter((line) => line.cells.some((cell) => cell.trim() !== ""));
  if (lines.length < 2) throw new Error(`This file needs a row of headings and at least one ${needs}.`);
  if (lines.length - 1 > most) throw new Error(`This file has ${number(lines.length - 1)} rows. The most is ${number(most)}.`);
  const width = lines.reduce((most, line) => Math.max(most, line.cells.length), 0);
  const [first, ...rest] = lines;
  return { name: file.name, headings: Array.from({ length: width }, (_, i) => first!.cells[i]?.trim() || `Column ${i + 1}`), lines: rest };
}

const OPTIONAL = [
  ["registeredVoters", "Registered voters", "Used to check each result."],
  ["streams", "Streams", "How many ballot boxes or results forms the station has."],
  ["latitude", "Latitude", ""],
  ["longitude", "Longitude", ""],
] as const;

export function ImportStations({ tally, onDone }: { tally: Tally; onDone: () => void }) {
  const navigate = useNavigate();
  const [file, setFile] = useState<Awaited<ReturnType<typeof readFile>>>();
  const [levels, setLevels] = useState(tally.levels);
  const [mapping, setMapping] = useState<Mapping>();
  const [checked, setChecked] = useState<{ errors: ImportError[]; errorCount: number; areas: number; stations: number; rows: ReturnType<typeof toRows> }>();
  const action = useAction();
  const update = (change: Partial<Mapping>) => {
    setMapping({ ...mapping!, ...change });
    setChecked(undefined);
  };
  const choose = (chosen: File | undefined) => chosen && void action.run(async () => {
    const read = await readFile(chosen);
    setFile(read);
    // People often fix a row and choose the same file again, so what they matched by hand is kept.
    const same = file && mapping && file.headings.join("\n") === read.headings.join("\n");
    if (!same) setMapping(guessMapping(read.headings, levels.slice(0, -1)));
    setChecked(undefined);
  });
  const changeLevels = (next: string[]) => {
    // Keep each area's column when a level is added, removed or renamed.
    if (mapping) {
      const areas = next.length === levels.length ? mapping.areas : next.slice(0, -1).map((level) => { const i = levels.indexOf(level); return i < 0 || i === levels.length - 1 ? null : mapping.areas[i]!; });
      setMapping({ ...mapping, areas });
    }
    setLevels(next);
    setChecked(undefined);
  };
  const extras = OPTIONAL.filter(([key]) => mapping?.[key] != null);
  const missing = mapping && (mapping.areas.some((column) => column === null) || mapping.code === null || mapping.name === null);
  const preview = useMemo(() => (file && mapping ? toRows(file.lines.slice(0, 3), mapping) : []), [file, mapping]);
  const check = async () => {
    // Lets the button show that it is busy before a long list holds up the page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const rows = toRows(file!.lines, mapping!);
    const built = buildStructure(levels, rows);
    setChecked({ errors: built.errors, errorCount: built.errorCount, areas: built.areas.length, stations: built.stations.length, rows });
  };
  const save = async () => {
    await api("POST", `/tallies/${tally.id}/stations/import`, { levels, stations: checked!.rows, replace: tally.stationCount > 0 });
    onDone();
    navigate(`/tallies/${tally.id}/stations`);
  };
  const columns = <><option value="">Choose a column</option>{file?.headings.map((heading, i) => <option key={i} value={i}>{heading}</option>)}</>;
  const read = (value: string) => (value === "" ? null : Number(value));

  return (
    <>
      <div><h2>{tally.stationCount ? "Replace the polling stations" : "Upload the polling stations"}</h2>
        <p>Use an Excel (.xlsx) or CSV file with one row for each station and headings in the first row.</p></div>
      {action.error && <Alert>{action.error.message}</Alert>}
      <div className="field">
        <label htmlFor="file">Spreadsheet</label>
        <input id="file" type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        {file && <p className="hint">{file.name}: {plural(file.lines.length, "row")}</p>}
      </div>
      {file && mapping && (
        <>
          <section className="card"><LevelsEditor levels={levels} onChange={changeLevels} /></section>
          <section className="card">
            <h2>Match your columns</h2>
            <div className="grid">
              {levels.slice(0, -1).map((level, i) => (
                <Select key={i} label={level || `Level ${i + 1}`} value={mapping.areas[i] ?? ""} onChange={(e) => update({ areas: levels.slice(0, -1).map((_, j) => (j === i ? read(e.target.value) : (mapping.areas[j] ?? null))) })}>{columns}</Select>
              ))}
              <Select label="Station code" value={mapping.code ?? ""} onChange={(e) => update({ code: read(e.target.value) })}>{columns}</Select>
              <Select label="Station name" value={mapping.name ?? ""} onChange={(e) => update({ name: read(e.target.value) })}>{columns}</Select>
              {OPTIONAL.map(([key, label, hint]) => (
                <Select key={key} label={`${label} (optional)`} hint={hint} value={mapping[key] ?? ""} onChange={(e) => update({ [key]: read(e.target.value) })}>{columns}</Select>
              ))}
            </div>
            {!missing && <p>Check that these first rows look right:</p>}
            {!missing && (
              <div className="scroll" tabIndex={0} role="region" aria-label="First rows"><table><thead><tr>{levels.slice(0, -1).map((l, i) => <th key={i}>{l}</th>)}<th>Code</th><th>Name</th>{extras.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
                <tbody>{preview.map((row) => <tr key={row.row}>{row.areas.map((a, i) => <td key={i}>{a}</td>)}<td>{row.code}</td><td>{row.name}</td>{extras.map(([key]) => <td key={key}>{row[key] ?? "Not given"}</td>)}</tr>)}</tbody></table></div>
            )}
            <Button kind={checked ? "secondary" : "primary"} disabled={missing} busy={action.busy} onClick={() => void action.run(check)}>Check the list</Button>
          </section>
          {checked && checked.errorCount > 0 && (
            <section className="card">
              <h2>{plural(checked.errorCount, "problem")} to fix</h2>
              <p>Nothing is saved yet. Correct these rows in your spreadsheet and choose the file again.</p>
              <ul>{checked.errors.map((error, i) => <li key={i}>{error.message}</li>)}</ul>
              {checked.errorCount > checked.errors.length && <p className="muted">These are the first {checked.errors.length}.</p>}
            </section>
          )}
          {checked && checked.errorCount === 0 && (
            <section className="card">
              <h2>The list is ready</h2>
              <p>{plural(checked.stations, "station")} in {plural(checked.areas, "area")}.</p>
              {tally.stationCount > 0 && <Alert tone="note">This replaces the {plural(tally.stationCount, "station")} in the tally now. All station assignments and any contests held in one area are deleted.</Alert>}
              <Form action={action} onSubmit={save}><div className="actions">
                <Button kind={tally.stationCount ? "danger" : "primary"} type="submit" busy={action.busy}>{tally.stationCount ? "Replace the stations" : "Save the stations"}</Button>
                <Link className="button" to={`/tallies/${tally.id}`}>Cancel</Link></div></Form>
            </section>
          )}
        </>
      )}
    </>
  );
}
