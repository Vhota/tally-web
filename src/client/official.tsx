import { useEffect, useState } from "react";
import { castLooksValid, guessOfficial, linesOf, namesIn, type OfficialMapping, readOfficial, textsIn } from "../shared/official";
import { type Total, TOTALS } from "../shared/compare";
import { api, type Contest, messageOf, type Role, type Tally, useData } from "./api";
import { readFile } from "./import";
import { when } from "./results";
import { Alert, Button, Confirm, Empty, Field, fieldError, Form, Loaded, number, plural, Select, showDate, useAction } from "./ui";

export interface OfficialSummary { places: number; same: number; different: number; notComparable: number; missing: number | null }
type PlaceState = "same" | "different" | "not_comparable";
interface Entry {
  place: { station: { id: number; code: string; name: string } | null; stream: number | null; area: { id: number; name: string } | null; path: string[] };
  state: PlaceState;
  figures: { field: string; ours: number | null; official: number | null; difference: number | null }[];
}
interface Page { entries: Entry[]; nextCursor: string | null }
interface Upload {
  id: string | null; source: string; url: string | null; publishedOn: string; level: "station" | number; places: number;
  problems: { row: number; reason: keyof typeof REASON; text: string }[]; problemCount: number; uploadedAt: string | null; uploadedBy: { displayName: string } | null;
}
type Person = { id: string; name: string; party: string | null };
const TOTAL_TEXT: Record<Total, string> = { valid: "Valid votes", rejected: "Rejected votes", cast: "Votes cast" };
const STATE_TEXT: Record<PlaceState, string> = { different: "Different", same: "The same", not_comparable: "Not comparable yet" };
const REASON = {
  unknown_place: "is not in this tally", outside_contest: "is not part of this contest", unknown_stream: "has no such stream",
  repeated: "is in more than one row, so none of them is used", no_figures: "has no figures",
};

/* What the team and the public both see */

export const Question = () => (
  <p><strong>A difference is something to look into.</strong> It does not show that anyone did wrong. A form can be misread or mistyped, and official results can be corrected later.</p>
);

/** Where the official figures come from, and how many places are the same. */
export function Overview({ official, summary, levels }: { official: Pick<Upload, "source" | "url" | "publishedOn" | "level">; summary: OfficialSummary; levels: string[] }) {
  const what = official.level === "station" ? "place" : official.level === 0 ? "contest" : levels[official.level - 1]!.toLowerCase();
  return (
    <>
      <p>Official results from {official.url ? <a href={official.url} target="_blank" rel="noreferrer nofollow">{official.source}</a> : official.source}, published on {showDate(official.publishedOn)}. Each row is one {official.level === "station" ? "station or stream" : what === "contest" ? "whole contest" : what}.</p>
      <dl>{([["different", summary.different], ["same", summary.same], ["not_comparable", summary.notComparable]] as const).map(([state, count]) => (
        <div className="pair" key={state}><dt>{STATE_TEXT[state]}</dt><dd>{number(count)}</dd></div>
      ))}</dl>
      {summary.notComparable > 0 && <p className="muted">A place can be compared once every form there is verified, and none is disputed.</p>}
      {(summary.missing ?? 0) > 0 && <p className="muted">{plural(summary.missing!, "station")} of this contest {summary.missing === 1 ? "is" : "are"} not in the official results.</p>}
    </>
  );
}

const signed = (value: number) => (value > 0 ? `+${number(value)}` : value < 0 ? `−${number(-value)}` : "0");
const known = (value: number | null) => (value === null ? "Not given" : number(value));

/** The places one below the other. It keeps what is shown when a figure changes, and loads it again. */
export function Comparison({ path, candidates, summary, refresh, get }: { path: string; candidates: Person[]; summary: OfficialSummary; refresh: string; get: (path: string) => Promise<Page> }) {
  const [state, setState] = useState<PlaceState | "">("different");
  const [shown, setShown] = useState<{ state: string; entries: Entry[]; next: string | null }>();
  const [problem, setProblem] = useState("");
  const action = useAction();
  /** A page can be short or even empty although more places follow, so this goes on until there is something to show. */
  const load = async (enough: number, from: string | null = null, before: Entry[] = []) => {
    const entries = [...before];
    let next = from;
    do {
      const page = await get(`${path}limit=20${state && `&state=${state}`}${next === null ? "" : `&cursor=${next}`}`);
      entries.push(...page.entries);
      next = page.nextCursor;
    } while (next !== null && entries.length < enough);
    return { state, entries, next };
  };
  const current = shown?.state === state ? shown : undefined;
  useEffect(() => {
    let here = true;
    const go = () => load(Math.max(1, current?.entries.length ?? 0)).then((all) => { if (here) { setShown(all); setProblem(""); } }, (error) => { if (here) setProblem(messageOf(error)); });
    void go();
    // The answer can come from a server that has not heard of the change yet, so it is asked for once more.
    const again = setTimeout(go, 3000);
    return () => { here = false; clearTimeout(again); };
  }, [path, state, refresh]);
  const names = new Map<string, string>([...candidates.map(({ id, name }) => [id, name] as const), ...Object.entries(TOTAL_TEXT)]);
  return (
    <>
      <Select label="Show" value={state} onChange={(e) => setState(e.target.value as PlaceState | "")}>
        {Object.entries(STATE_TEXT).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
        <option value="">Every place</option>
      </Select>
      {problem && <Alert>{problem} The figures below may be out of date.</Alert>}
      {!current ? !problem && <p role="status">Loading…</p> : current.entries.length === 0 ? summary.same + summary.different === 0 && state !== "" ? (
        <Empty title="Nothing can be compared yet"><p>A place can be compared once every form there is verified, and none is disputed.</p></Empty>
      ) : <Empty title={state === "different" ? "No differences" : "Nothing here"}><p>{state === "different" ? "Every place that can be compared so far has the same figures." : "No place matches."}</p></Empty> : (
        current.entries.map((entry) => {
          const { station, stream, area, path: above } = entry.place;
          const figures = entry.state === "different" ? entry.figures.filter((figure) => figure.difference)
            : entry.state === "same" ? entry.figures.filter((figure) => figure.difference !== null) : entry.figures;
          return (
            <section className="card" key={`${station?.id} ${stream} ${area?.id}`}>
              <div className="wide"><div className="title-row"><h3>{station ? `${station.code} ${station.name}` : area ? area.name : "The whole contest"}{stream !== null && `, stream ${stream}`}</h3>
                <span className={`tag ${entry.state === "same" ? "good" : entry.state === "different" ? "warn" : ""}`}>{STATE_TEXT[entry.state]}</span></div>
                {above.length > 0 && <p className="muted">{above.join(", ")}</p>}</div>
              <div className="scroll" tabIndex={0} role="region" aria-label="Figures"><table>
                <thead><tr><th>{entry.state === "different" ? "What differs" : "Figure"}</th><th className="count">This count</th><th className="count">Official</th>{entry.state === "different" && <th className="count">Difference</th>}</tr></thead>
                <tbody>{figures.map((figure) => (
                  <tr key={figure.field}><td>{names.get(figure.field)}</td><td className="count">{entry.state === "not_comparable" ? "Not ready" : known(figure.ours)}</td><td className="count">{known(figure.official)}</td>
                    {entry.state === "different" && <td className="count">{signed(figure.difference!)}</td>}</tr>
                ))}</tbody></table></div>
            </section>
          );
        })
      )}
      {action.error && <Alert>{action.error.message}</Alert>}
      {current && current.next !== null && <div className="actions"><Button busy={action.busy} onClick={() => void action.run(async () => setShown(await load(current.entries.length + 1, current.next, current.entries)))}>Show more</Button></div>}
    </>
  );
}

/* The team's own screens */

export function Official({ tally, role }: { tally: Tally; role: Role }) {
  const { data, error } = useData<{ contests: Contest[] }>(`/tallies/${tally.id}/contests`);
  const [chosen, setChosen] = useState("");
  return (
    <Loaded data={data} error={error}>
      {({ contests }) => {
        const contest = contests.find((one) => one.id === chosen) ?? contests[0]!;
        return (
          <>
            {contests.length > 1 && <Select label="Contest" value={contest.id} onChange={(e) => setChosen(e.target.value)}>{contests.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</Select>}
            <OfficialContest key={contest.id} tally={tally} role={role} contest={contest} />
          </>
        );
      }}
    </Loaded>
  );
}

function OfficialContest({ tally, role, contest }: { tally: Tally; role: Role; contest: Contest }) {
  const base = `/tallies/${tally.id}/contests/${contest.id}/official`;
  const { data, error, reload } = useData<{ uploads: Upload[]; public: boolean; summary: OfficialSummary | null; revision: number }>(base);
  const [asked, setAsked] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [asking, setAsking] = useState(false);
  const action = useAction();
  const people = contest.candidates.map(({ id, name, party }) => ({ id: id!, name, party }));
  const leads = role === "owner" || role === "manager";
  if (uploading) return <UploadOfficial tally={tally} contest={contest} people={people} onDone={() => { setUploading(false); reload(); }} />;
  const show = async (value: boolean) => {
    await api("POST", `${base}/visibility`, { public: value });
    setAsking(false);
    reload();
  };
  return (
    <Loaded data={data} error={error}>
      {({ uploads, summary, public: isPublic, revision }) => {
        const latest = uploads[0];
        if (!latest || !summary) {
          return (
            <Empty title="No official results yet">
              <p>Once the authorities publish results for {contest.name}, compare them with your own count. They never change your totals.</p>
              {leads ? <Button kind="primary" onClick={() => setUploading(true)}>Upload official results</Button> : <p className="muted">An owner or manager can upload them.</p>}
            </Empty>
          );
        }
        return (
          <>
            <section className="card">
              <div className="wide"><div className="title-row"><h2>{contest.name}</h2><Button onClick={() => { setAsked(asked + 1); reload(); }}>Refresh</Button></div></div>
              <Overview official={latest} summary={summary} levels={tally.levels} />
              <Question />
              {latest.problemCount > 0 && <Problems upload={latest} />}
              {action.error && !asking && <Alert>{action.error.message}</Alert>}
              <p className="muted">{isPublic ? "Everyone can see this comparison while the results are public." : "Only your team can see this comparison."}</p>
              <div className="actions">
                {leads && <Button onClick={() => setUploading(true)}>Upload newer results</Button>}
                {role === "owner" && <Button busy={action.busy} onClick={() => { action.clear(); if (isPublic) void action.run(() => show(false)); else setAsking(true); }}>{isPublic ? "Make the comparison private" : "Make the comparison public"}</Button>}
              </div>
            </section>
            <Comparison path={`${base}/comparison?`} candidates={people} summary={summary} refresh={`${revision} ${asked}`} get={(path) => api<Page>("GET", path)} />
            {uploads.length > 1 && (
              <section className="card">
                <h3>Every upload</h3>
                <ol className="history">{uploads.map((upload) => <li key={upload.id}><strong>{upload.source}</strong>, published on {showDate(upload.publishedOn)}<span className="muted block">Uploaded {when(upload.uploadedAt!)}{upload.uploadedBy && ` by ${upload.uploadedBy.displayName}`}, {plural(upload.places, "place")}</span></li>)}</ol>
              </section>
            )}
            {asking && (
              <Confirm title="Show the comparison to everyone?" action={action} label="Make it public" onConfirm={() => show(true)} onClose={() => setAsking(false)}>
                <p>It appears on the public results page, with every difference. Look at the differences yourself first: a wrong column or a mistyped figure looks the same as a real one.</p>
              </Confirm>
            )}
          </>
        );
      }}
    </Loaded>
  );
}

function Problems({ upload }: { upload: Upload }) {
  return (
    <details className="wide"><summary>{plural(upload.problemCount, "row")} could not be used</summary>
      <ul>{upload.problems.map((problem, i) => <li key={i}>Row {problem.row}: {problem.text || "the whole contest"} {REASON[problem.reason]}.</li>)}</ul>
      {upload.problemCount > upload.problems.length && <p className="muted">These are the first {upload.problems.length}.</p>}
    </details>
  );
}

function UploadOfficial({ tally, contest, people, onDone }: { tally: Tally; contest: Contest; people: Person[]; onDone: () => void }) {
  const [file, setFile] = useState<Awaited<ReturnType<typeof readFile>>>();
  const [mapping, setMapping] = useState<OfficialMapping>();
  const [checked, setChecked] = useState<{ errors: string[]; errorCount: number; castLooksValid?: boolean; official?: Upload; body?: object }>();
  const [source, setSource] = useState("");
  const [url, setUrl] = useState("");
  const [publishedOn, setPublishedOn] = useState("");
  const action = useAction();
  const update = (change: Partial<OfficialMapping>) => {
    setChecked(undefined);
    const next = { ...mapping!, ...change };
    // Another column holds other names, so they are matched afresh.
    if (file && !next.wide && next.name !== null && (change.name !== undefined || change.wide !== undefined || change.only !== undefined)) next.meaning = namesIn(linesOf(file.lines, next), next.name, people);
    setMapping(next);
  };
  const choose = (chosen: File | undefined) => chosen && void action.run(async () => {
    const read = await readFile(chosen, { most: 1_000_000, needs: "row of results" });
    const guess = guessOfficial(read.headings, tally.levels, people);
    if (!guess.wide && guess.name !== null) guess.meaning = namesIn(read.lines, guess.name, people);
    setFile(read);
    setMapping(guess);
    setChecked(undefined);
  });
  const about = { source, url: url.trim() || null, publishedOn };
  const send = (body: object) => api<{ official: Upload }>("POST", `/tallies/${tally.id}/contests/${contest.id}/official`, body);
  const check = async () => {
    // Lets the button show that it is busy before a long file holds up the page.
    await new Promise((resolve) => setTimeout(resolve, 30));
    const { rows, errors, errorCount } = readOfficial(file!.lines, mapping!, people);
    if (errorCount) return setChecked({ errors, errorCount });
    const body = { level: mapping!.level, candidates: people.map(({ id }) => id), rows };
    const { official } = await send({ ...about, ...body, dryRun: true });
    setChecked({ errors, errorCount, official, body, castLooksValid: castLooksValid(rows) });
  };
  const columns = <><option value="">Not in the file</option>{file?.headings.map((heading, i) => <option key={i} value={i}>{heading}</option>)}</>;
  const read = (value: string) => (value === "" ? null : Number(value));
  const fields = [...people.map(({ id, name, party }) => [id, party ? `${name} (${party})` : name] as const), ...TOTALS.map((total) => [total, TOTAL_TEXT[total]] as const)];
  const contests = file && mapping?.only ? textsIn(file.lines, mapping.only.column) : [];
  const names = mapping ? Object.entries(mapping.meaning) : [];
  const unmatched = names.filter(([, target]) => !target).length;
  const placed = mapping && (mapping.level === "station" ? mapping.code !== null : mapping.areas.slice(0, mapping.level).every((column) => column !== null));
  const ready = placed && mapping.only?.value !== "" && (mapping.wide ? fields.some(([id]) => mapping.columns[id] !== null) : mapping.name !== null && mapping.votes !== null && names.some(([, target]) => target));
  return (
    <>
      <div><h2>Upload official results for {contest.name}</h2>
        <p>Use an Excel (.xlsx) or CSV file with headings in the first row. The figures are only compared with your count and never added to it.</p></div>
      <div className="field">
        <label htmlFor="official">Spreadsheet</label>
        <input id="official" type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => { choose(e.target.files?.[0]); e.target.value = ""; }} />
        {file && <p className="hint">{file.name}: {plural(file.lines.length, "row")}</p>}
      </div>
      {!file && action.error && <Alert>{action.error.message}</Alert>}
      {!file && <div className="actions"><Button onClick={onDone}>Cancel</Button></div>}
      {file && mapping && (
        <Form action={action} fields={["source", "url", "publishedOn"]} onSubmit={check}>
          <section className="card">
            <h2>Where it comes from</h2>
            <div className="grid">
              <Field label="Who published it" value={source} maxLength={200} required placeholder="For example, the electoral commission" onChange={(e) => { setSource(e.target.value); setChecked(undefined); }} error={fieldError(action, "source")} />
              <Field label="Published on" type="date" value={publishedOn} required onChange={(e) => { setPublishedOn(e.target.value); setChecked(undefined); }} error={fieldError(action, "publishedOn")} />
              <Field label="Web address (optional)" type="url" value={url} maxLength={500} placeholder="https://" onChange={(e) => { setUrl(e.target.value); setChecked(undefined); }} error={fieldError(action, "url")} />
            </div>
          </section>
          <section className="card">
            <h2>What a row stands for</h2>
            <div className="grid">
              <Select label="Each place is" value={mapping.level} onChange={(e) => update({ level: e.target.value === "station" ? "station" : Number(e.target.value) })}>
                <option value="station">A polling station</option>
                {tally.levels.slice(0, -1).map((level, i) => <option key={i} value={i + 1}>{level}</option>)}
                <option value={0}>The whole contest</option>
              </Select>
              {mapping.level === "station" ? (
                <>
                  <Select label="Station code" value={mapping.code ?? ""} onChange={(e) => update({ code: read(e.target.value) })}>{columns}</Select>
                  <Select label="Stream (optional)" hint="Only when each stream has its own row." value={mapping.stream ?? ""} onChange={(e) => update({ stream: read(e.target.value) })}>{columns}</Select>
                </>
              ) : tally.levels.slice(0, mapping.level).map((level, i) => (
                <Select key={i} label={level} value={mapping.areas[i] ?? ""} onChange={(e) => update({ areas: mapping.areas.map((column, j) => (j === i ? read(e.target.value) : column)) })}>{columns}</Select>
              ))}
            </div>
            <div className="grid">
              <Select label="Column with the contest (optional)" hint="Only when the file has several contests." value={mapping.only?.column ?? ""} onChange={(e) => update({ only: e.target.value === "" ? null : { column: Number(e.target.value), value: "" } })}>{columns}</Select>
              {mapping.only && contests.length <= 300 && (
                <Select label={`${contest.name} is called`} value={mapping.only.value} onChange={(e) => update({ only: { ...mapping.only!, value: e.target.value } })}>
                  <option value="">Choose one</option>{contests.map((name) => <option key={name} value={name}>{name}</option>)}</Select>
              )}
            </div>
            {contests.length > 300 && <Alert>This column has {number(contests.length)} different names, so it is probably not the right one.</Alert>}
            <fieldset>
              <legend>How are the candidates listed?</legend>
              <label className="check"><input type="radio" name="layout" checked={mapping.wide} onChange={() => update({ wide: true })} />Each candidate has a column</label>
              <label className="check"><input type="radio" name="layout" checked={!mapping.wide} onChange={() => update({ wide: false })} />Each candidate has a row</label>
            </fieldset>
          </section>
          <section className="card">
            <h2>Match the candidates</h2>
            <p>Look at each one. A wrong match looks like a difference in the votes.</p>
            {mapping.wide ? (
              <div className="grid">{fields.map(([id, label]) => <Select key={id} label={label} value={mapping.columns[id] ?? ""} onChange={(e) => update({ columns: { ...mapping.columns, [id]: read(e.target.value) } })}>{columns}</Select>)}</div>
            ) : (
              <>
                <div className="grid">
                  <Select label="Column with the candidate or party" value={mapping.name ?? ""} onChange={(e) => update({ name: read(e.target.value) })}>{columns}</Select>
                  <Select label="Column with the votes" value={mapping.votes ?? ""} onChange={(e) => update({ votes: read(e.target.value) })}>{columns}</Select>
                  {TOTALS.map((total) => <Select key={total} label={`${TOTAL_TEXT[total]} (optional)`} hint="Only when it has a column of its own." value={mapping.totals[total] ?? ""} onChange={(e) => update({ totals: { ...mapping.totals, [total]: read(e.target.value) } })}>{columns}</Select>)}
                </div>
                {names.length > 300 ? <Alert>This column has {number(names.length)} different names, so it is probably not the right one.</Alert> : (
                  <div className="grid">{names.map(([name, target]) => (
                    <Select key={name} label={`“${name}” is`} value={target ?? ""} onChange={(e) => update({ meaning: { ...mapping.meaning, [name]: e.target.value || null } })}>
                      <option value="">Not in this contest</option>{fields.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</Select>
                  ))}</div>
                )}
                {unmatched > 0 && <p className="muted">{plural(unmatched, "name")} will be left out.</p>}
              </>
            )}
          </section>
          <div className="actions"><Button kind={checked?.official ? "secondary" : "primary"} type="submit" busy={action.busy} disabled={!ready}>Check the file</Button><Button onClick={onDone}>Cancel</Button></div>
        </Form>
      )}
      {checked && checked.errorCount > 0 && (
        <section className="card">
          <h2>{plural(checked.errorCount, "problem")} to fix</h2>
          <p>Nothing is saved yet. Choose other columns, or correct the file and choose it again.</p>
          <ul>{checked.errors.map((error, i) => <li key={i}>{error}</li>)}</ul>
          {checked.errorCount > checked.errors.length && <p className="muted">These are the first {checked.errors.length}.</p>}
        </section>
      )}
      {checked?.official && (
        <section className="card">
          <h2>{checked.official.places ? `${plural(checked.official.places, "place")} found` : "No row fits this tally"}</h2>
          {checked.official.problemCount > 0 && <Problems upload={checked.official} />}
          {checked.castLooksValid && <Alert>In nearly every row, “Votes cast” is the sum of the candidates. That column probably holds the valid votes. Votes cast include the rejected ones.</Alert>}
          {checked.official.places > 0 && <Button kind="primary" busy={action.busy} onClick={() => void action.run(async () => { await send({ ...about, ...checked.body }); onDone(); })}>Save and compare</Button>}
        </section>
      )}
    </>
  );
}
