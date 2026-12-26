import { type ReactNode, useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { type Flag, sum } from "../shared/checks";
import { Comparison, type OfficialSummary, Overview, Question } from "./official";
import { ask, messageOf, Problem } from "./api";
import { FLAG_TEXT, KIND_TEXT, when } from "./results";
import logo from "./vhota-horizontal-on-dark.svg";
import { Alert, Button, countryName, Dialog, Empty, Field, fieldError, Form, number, plural, Select, showDate, useAction } from "./ui";

const STATE_TEXT = { verified: "Verified", disputed: "Disputed", checking: "Being checked", partly: "Partly verified", no_form: "No form", not_reported: "Not reported" };
type State = keyof typeof STATE_TEXT;
type Votes = Record<string, number>;
interface Candidate { id: string; name: string; party: string | null }
interface FeedEntry { station: { id: number; code: string; name: string }; stream: number; verifiedAt: string; corrected: boolean }
interface Results {
  tally: { id: string; name: string; country: string; electionDate: string; levels: string[]; status: "open" | "closed"; team: string };
  contests: { id: string; name: string }[];
  contest: { id: string; name: string; candidates: Candidate[] };
  path: { id: number; name: string }[];
  stations: Record<State | "total", number>;
  totals: { votes: Votes; valid: number; rejected: number; cast: number; forms: number; stations: number; missing: Record<"valid" | "rejected" | "cast", number> };
  areasLevel: string | null;
  areas: { id: number; name: string; total: number; verified: number; votes: Votes }[];
  latest: FeedEntry[];
  official: boolean;
}
interface StationRow { id: number; code: string; name: string; areaPath: string[]; state: State; votes: Votes | null }
interface StationDetail extends Omit<StationRow, "votes"> {
  registeredVoters: number | null; noForm: "no_form" | "access_refused" | "not_opened" | null; errors: Flag[];
  forms: {
    stream: number; votes: Votes; valid: number | null; rejected: number | null; cast: number | null; errors: Flag[]; photos: { id: string }[]; photosWithheld: boolean; verifiedAt: string;
    corrections: { changes: { field: string; from: number | null; to: number | null }[]; reason: string; at: string }[];
  }[];
}

const EVERY = 5000;
/** Loads something and looks again every few seconds while the page is in view. What was there stays when a look fails. */
function useLive<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: Problem }>({ path });
  useEffect(() => {
    if (path === null) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      clearTimeout(timer);
      try {
        const data = await ask<T>("GET", path);
        if (current) setState({ path, data });
      } catch (error) {
        const gone = error instanceof Problem && error.code === "not_found";
        if (current) setState((before) => ({ path, data: gone || before.path !== path ? undefined : before.data, error: error as Problem }));
      }
      // A little earlier or later each time, so that a crowd does not ask all at once.
      if (current && !document.hidden) timer = setTimeout(look, EVERY * (0.8 + Math.random() * 0.4));
    };
    const onView = () => { if (!document.hidden) void look(); };
    void look();
    document.addEventListener("visibilitychange", onView);
    return () => {
      current = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onView);
    };
  }, [path]);
  return state.path === path ? state : { path };
}

const share = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(1)}%` : "0%");
const Bar = ({ part, whole }: { part: number; whole: number }) => <progress max={whole || 1} value={part} aria-hidden="true" />;

function Totals({ candidates, votes }: { candidates: Candidate[]; votes: Votes }) {
  const all = sum(Object.values(votes));
  return (
    <ul className="totals">
      {candidates.map(({ id, name, party }) => (
        <li key={id}><span><strong>{name}</strong>{party && <span className="muted block">{party}</span>}</span>
          <span className="count"><strong>{number(votes[id] ?? 0)}</strong><span className="muted block">{share(votes[id] ?? 0, all)}</span></span><Bar part={votes[id] ?? 0} whole={all} /></li>
      ))}
    </ul>
  );
}
const Progress = ({ stations }: { stations: Results["stations"] }) => (
  <div className="wide"><p><strong>{number(stations.verified)} of {number(stations.total)} stations verified</strong> ({share(stations.verified, stations.total)})</p><Bar part={stations.verified} whole={stations.total} /></div>
);

function Page({ children }: { children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top"><Link to="/" aria-label="Vhota home"><img src={logo} alt="Vhota" height="32" /></Link></header>
      <main id="main">{children}</main>
    </>
  );
}
const Hidden = ({ error }: { error?: Problem }) => (
  <section className="narrow">
    <h1>{error?.code === "not_found" ? "No public results here" : "The results could not be loaded"}</h1>
    <p>{error?.code === "not_found" ? "This page does not exist, or its results are not public." : `${error?.message} This page tries again by itself.`}</p>
  </section>
);

export function PublicPage() {
  const { tallyId, stationId } = useParams();
  const [search, setSearch] = useSearchParams();
  const [contestId, areaId] = [search.get("contest"), search.get("area")];
  const query = new URLSearchParams({ ...(contestId && { contestId }), ...(areaId && { areaId }) });
  const base = `/public/tallies/${tallyId}`;
  const { data, error } = useLive<Results>(`${base}/results?${query}`);
  useEffect(() => {
    if (data) document.title = `${data.tally.name}: unofficial count`;
  }, [data?.tally.name]);
  useEffect(() => {
    // Some browsers return a promise here, which React would take for a cleanup function.
    window.scrollTo(0, 0);
  }, [stationId, areaId]);
  if (!data) return <Page>{error ? <Hidden error={error} /> : <p role="status">Loading…</p>}</Page>;
  const { tally, contests, contest, path, stations, totals, areasLevel, areas, latest } = data;
  const to = (area?: number, station?: number) => `/results/${tally.id}${station === undefined ? "" : `/${station}`}?${new URLSearchParams({ ...(contestId && { contest: contestId }), ...(area !== undefined && { area: String(area) }) })}`;
  const here = path.at(-1);
  const comparing = stationId === "official";
  const total = (field: "valid" | "rejected" | "cast") => {
    const missing = totals.missing[field];
    return missing === 0 ? number(totals[field]) : missing === totals.forms ? "Not on the forms" : `${number(totals[field])}, without ${plural(missing, "form")} that ${missing === 1 ? "does" : "do"} not show it`;
  };
  const file = (format: string) => `/api${base}/download?contestId=${contest.id}&format=${format}`;
  return (
    <Page>
      <div>
        <h1>{tally.name}</h1>
        <p className="muted">{countryName(tally.country)}, {showDate(tally.electionDate)}</p>
      </div>
      <Alert tone="note"><strong>Unofficial count by {tally.team}.</strong> These are not the official results. Early totals can mislead, because the first stations to report are rarely typical.</Alert>
      {error && <Alert>{error.message} The figures below may be out of date.</Alert>}
      {contests.length > 1 && (!stationId || comparing) && (
        <Select label="Contest" value={contest.id} onChange={(e) => setSearch({ contest: e.target.value })}>{contests.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</Select>
      )}
      {(here || stationId) && (
        <nav className="crumbs" aria-label="Areas"><Link to={to()}>{countryName(tally.country)}</Link>
          {path.map((area) => <span key={area.id}> / {area === here && !stationId ? area.name : <Link to={to(area.id)}>{area.name}</Link>}</span>)}</nav>
      )}
      {comparing ? <OfficialResult key={contest.id} base={base} contest={contest} levels={tally.levels} /> : stationId ? <StationResult base={base} contest={contest} id={stationId} /> : (
        <>
          <section className="card">
            <div><h2>{contest.name}{here && `, ${here.name}`}</h2>{tally.status === "closed" && <p className="muted">Collecting has ended.</p>}</div>
            <Progress stations={stations} />
            <Totals candidates={contest.candidates} votes={totals.votes} />
            <dl><dt>Valid votes</dt><dd>{total("valid")}</dd><dt>Rejected votes</dt><dd>{total("rejected")}</dd><dt>Votes cast</dt><dd>{total("cast")}</dd></dl>
            <Unfinished stations={stations} totals={totals} />
            <p className="muted">Added up from {plural(totals.forms, "verified form")} of {plural(totals.stations, "station")}. A second person compared each one with its photo.</p>
          </section>
          {data.official && !here && (
            <section className="card">
              <h2>Compared with the official results</h2>
              <p>See where this count is the same as the official results, and where it differs.</p>
              <Link className="button" to={`/results/${tally.id}/official${contestId ? `?contest=${contestId}` : ""}`}>See the comparison</Link>
            </section>
          )}
          <section className="card">
            <h2>Stations</h2>
            <dl>{(Object.keys(STATE_TEXT) as State[]).map((state) => <div className="pair" key={state}><dt>{STATE_TEXT[state]}</dt><dd>{number(stations[state])}</dd></div>)}</dl>
            <FindStation base={base} contestId={contest.id} link={(station) => to(undefined, station)} />
          </section>
          {areas.length > 0 ? (
            <div className="scroll" tabIndex={0} role="region" aria-label="Results by area">
              <table>
                <thead><tr><th>{areasLevel}</th><th className="count">Stations verified</th>{contest.candidates.map(({ id, name }) => <th className="count" key={id}>{name}</th>)}</tr></thead>
                <tbody>{areas.map((area) => (
                  <tr key={area.id}><td><Link to={to(area.id)}>{area.name}</Link></td><td className="count">{number(area.verified)} of {number(area.total)}</td>
                    {contest.candidates.map(({ id }) => <td className="count" key={id}>{number(area.votes[id] ?? 0)}</td>)}</tr>
                ))}</tbody>
              </table>
            </div>
          ) : <StationList key={`${contest.id} ${areaId}`} base={base} contest={contest} areaId={areaId} refresh={JSON.stringify([stations, totals])} link={(station) => to(here?.id, station)} />}
          <Feed key={contest.id} base={base} contestId={contest.id} latest={latest} refresh={JSON.stringify([stations, totals])} link={(station) => to(undefined, station)} />
          <section className="card">
            <h2>Use these results</h2>
            <p>Download every verified form of this contest. Please say that the count is unofficial, and that it is by {tally.team}.</p>
            <div className="actions"><a className="button" href={file("csv")} download>Download CSV</a><a className="button" href={file("json")} download>Download JSON</a></div>
          </section>
          <ReportPage base={base} />
        </>
      )}
    </Page>
  );
}

function FindStation({ base, contestId, link }: { base: string; contestId: string; link: (id: number) => string }) {
  const [code, setCode] = useState("");
  const [found, setFound] = useState<StationRow[]>();
  const action = useAction();
  const find = () => action.run(async () => {
    setFound(undefined);
    if (code.trim()) setFound((await ask("GET", `${base}/stations?contestId=${contestId}&code=${encodeURIComponent(code)}`)).stations);
  });
  return (
    <div className="wide">
      <form className="inline" role="search" onSubmit={(e) => { e.preventDefault(); void find(); }}>
        <div className="actions"><input type="search" aria-label="Find a station by its code" placeholder="Find a station by its code" maxLength={60} value={code} onChange={(e) => { setCode(e.target.value); setFound(undefined); }} />
          <Button type="submit" busy={action.busy}>Find</Button></div>
      </form>
      {action.error && <Alert>{action.error.message}</Alert>}
      {found && (found.length ? found.map((station) => <p key={station.id}><Link to={link(station.id)}>{station.code} {station.name}</Link>, {station.areaPath.join(", ")}: {STATE_TEXT[station.state].toLowerCase()}</p>) : <p role="status">No station has this code.</p>)}
    </div>
  );
}

function StateTag({ state }: { state: State }) {
  return <span className={`tag ${state === "verified" ? "good" : state === "disputed" ? "warn" : ""}`}>{STATE_TEXT[state]}</span>;
}
/** What the totals hold that the number of verified stations does not say. */
function Unfinished({ stations, totals }: { stations: Results["stations"]; totals: Results["totals"] }) {
  const open = totals.stations - stations.verified;
  return open > 0 && <p><strong>{plural(open, "station")} in these totals {open === 1 ? "is" : "are"} not finished.</strong> Another form there is still missing, being checked or disputed.</p>;
}
const inWords = (candidates: Candidate[], votes: Votes) => candidates.map(({ id, name }) => `${name} ${number(votes[id] ?? 0)}`).join(", ");

/** The stations of the lowest areas. When a figure changes, everything shown so far is loaded again. */
/** Every server knows of a change after this time. */
const SETTLED = 3000;
function StationList({ base, contest, areaId, refresh, link }: { base: string; contest: Results["contest"]; areaId: string | null; refresh: string; link: (id: number) => string }) {
  const [shown, setShown] = useState<{ stations: StationRow[]; next: number | null }>();
  const [problem, setProblem] = useState("");
  const action = useAction();
  const path = `${base}/stations?contestId=${contest.id}${areaId ? `&areaId=${areaId}` : ""}&limit=100`;
  const count = shown?.stations.length ?? 0;
  const load = useCallback(async (enough: number, from: number | null = null, before: StationRow[] = []) => {
    let next = from;
    const stations = [...before];
    do {
      const page: { stations: StationRow[]; nextCursor: number | null } = await ask("GET", `${path}${next === null ? "" : `&cursor=${next}`}`);
      stations.push(...page.stations);
      next = page.nextCursor;
    } while (next !== null && stations.length < enough);
    return { stations, next };
  }, [path]);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => load(count).then(
      (all) => { if (current) { setShown(all); setProblem(""); } },
      (error) => { if (current) { setProblem(messageOf(error)); timer = setTimeout(go, EVERY); } },
    );
    void go();
    // The list can come from a server that has not heard of the change yet, so it is asked for once more.
    const again = setTimeout(go, SETTLED);
    return () => { current = false; clearTimeout(timer); clearTimeout(again); };
  }, [load, refresh]);
  if (!shown) return problem ? <Alert>{problem} This page tries again by itself.</Alert> : <p role="status">Loading…</p>;
  return (
    <>
      {problem && <Alert>{problem} The stations below may be out of date.</Alert>}
      <ul className="list">{shown.stations.map((station) => (
        <li key={station.id}><Link to={link(station.id)}><span><strong>{station.code} {station.name}</strong>{station.votes && <span className="muted block">{inWords(contest.candidates, station.votes)}</span>}</span><StateTag state={station.state} /></Link></li>
      ))}</ul>
      {action.error && <Alert>{action.error.message}</Alert>}
      {shown.next !== null && <div className="actions"><Button busy={action.busy} onClick={() => void action.run(async () => setShown(await load(0, shown.next, shown.stations)))}>Show more</Button></div>}
    </>
  );
}

const key = (entry: FeedEntry) => `${entry.station.id} ${entry.stream}`;
function Feed({ base, contestId, latest, refresh, link }: { base: string; contestId: string; refresh: string; latest: FeedEntry[]; link: (id: number) => string }) {
  const [loaded, setOlder] = useState<{ entries: FeedEntry[]; next: string | null }>();
  // When so much is new that the two parts no longer meet, some would be missing in between. Then it starts afresh.
  const last = latest.at(-1);
  const meet = last && loaded ? loaded.entries.findIndex((entry) => key(entry) === key(last) && entry.verifiedAt === last.verifiedAt) : -1;
  const older = meet < 0 ? undefined : loaded;
  const action = useAction();
  const load = useCallback(async (enough: number, from: string | null = null, before: FeedEntry[] = []) => {
    let next = from;
    const entries = [...before];
    do {
      const page: { entries: FeedEntry[]; nextCursor: string | null } = await ask("GET", `${base}/feed?contestId=${contestId}&limit=50${next ? `&cursor=${encodeURIComponent(next)}` : ""}`);
      entries.push(...page.entries);
      next = page.nextCursor;
    } while (next !== null && entries.length < enough);
    return { entries, next };
  }, [base, contestId]);
  const more = () => void action.run(async () => setOlder(await load(0, older?.next, older?.entries)));
  // A result further down can be corrected or rejected too, so after a change the earlier ones are loaded again.
  const count = loaded?.entries.length ?? 0;
  useEffect(() => {
    if (!count) return;
    let current = true;
    const timer = setTimeout(() => load(count).then((all) => current && setOlder(all), () => {}), SETTLED);
    return () => { current = false; clearTimeout(timer); };
  }, [load, refresh]);
  const entries = [...latest, ...(older?.entries.slice(meet + 1) ?? [])];
  return (
    <section aria-labelledby="latest" className="feed">
      <h2 id="latest">Latest verified</h2>
      {entries.length === 0 ? <Empty title="Nothing verified yet"><p>Results appear here as they are verified. This page updates by itself.</p></Empty> : (
        <ul className="list">{entries.map((entry) => (
          <li key={key(entry)}><Link to={link(entry.station.id)}><span><strong>{entry.station.code} {entry.station.name}</strong><span className="muted block">Stream {entry.stream}, {when(entry.verifiedAt)}</span></span>{entry.corrected && <span className="tag">Corrected</span>}</Link></li>
        ))}</ul>
      )}
      {action.error && <Alert>{action.error.message}</Alert>}
      {(older ? older.next !== null : latest.length === 10) && <div className="actions"><Button busy={action.busy} onClick={more}>Show earlier ones</Button></div>}
    </section>
  );
}

const shown = (value: number | null) => (value === null ? "Not on the form" : number(value));
function StationResult({ base, contest, id }: { base: string; contest: Results["contest"]; id: string }) {
  const { data, error } = useLive<{ station: StationDetail }>(`${base}/stations/${id}?contestId=${contest.id}`);
  if (!data) return error ? <Alert>{error.message}</Alert> : <p role="status">Loading…</p>;
  const { station } = data;
  const names = new Map([...contest.candidates.map(({ id, name }) => [id, name] as const), ["valid", "Valid votes"], ["rejected", "Rejected votes"], ["cast", "Votes cast"]]);
  return (
    <>
      <div><div className="title-row"><h2>{station.code} {station.name}</h2><StateTag state={station.state} /></div><p className="muted">{station.areaPath.join(", ")}</p></div>
      {station.noForm && <Empty title={KIND_TEXT[station.noForm]}><p>The team's collector reported this, and a second person checked the report.</p></Empty>}
      {!station.noForm && !station.forms.length && <Empty title={STATE_TEXT[station.state]}><p>{station.state === "not_reported" ? "No result has arrived from this station." : "Figures appear here once a second person has verified them."}</p></Empty>}
      {station.errors.length > 0 && <Alert><strong>Look at these forms with care.</strong> {station.errors.map((flag) => FLAG_TEXT[flag]).join(" ")}</Alert>}
      {station.forms.map((form) => (
        <div className="compare" key={form.stream}>
          <div className="photos">{form.photos.map((photo, i) => {
            const src = `/api${base}/photos/${photo.id}`;
            return <a key={photo.id} href={src} target="_blank" rel="noreferrer"><img src={src} alt={`Photo ${i + 1} of the form for stream ${form.stream}. Opens at full size.`} /></a>;
          })}{form.photosWithheld && <p className="muted">The team keeps the photos of this form private, because they may show a person or a private detail.</p>}</div>
          <section className="card">
            <h3>{contest.name}, stream {form.stream}</h3>
            {form.errors.length > 0 && <div className="wide"><Alert><strong>Error on the form</strong><ul>{form.errors.map((flag) => <li key={flag}>{FLAG_TEXT[flag]}</li>)}</ul><p>The figures are shown as the form has them.</p></Alert></div>}
            <table>
              <thead><tr><th>Candidate</th><th className="count">Votes</th></tr></thead>
              <tbody>
                {contest.candidates.map(({ id, name, party }) => <tr key={id}><td>{name}{party && <span className="muted block">{party}</span>}</td><td className="count">{number(form.votes[id] ?? 0)}</td></tr>)}
                <tr><th scope="row">Valid votes</th><td className="count">{shown(form.valid)}</td></tr>
                <tr><th scope="row">Rejected votes</th><td className="count">{shown(form.rejected)}</td></tr>
                <tr><th scope="row">Votes cast</th><td className="count">{shown(form.cast)}</td></tr>
                <tr><th scope="row">Registered voters</th><td className="count">{station.registeredVoters === null ? "Not given" : number(station.registeredVoters)}</td></tr>
              </tbody>
            </table>
            {form.corrections.map((correction, i) => (
              <div key={i}><strong>Corrected</strong><span className="muted">, {when(correction.at)}</span>
                {correction.changes.map((change) => <span className="block" key={change.field}>{names.get(change.field)}: {shown(change.from)} became {shown(change.to)}</span>)}
                <span className="block">Reason: {correction.reason}</span></div>
            ))}
            <p className="muted">Verified {when(form.verifiedAt)}.</p>
          </section>
        </div>
      ))}
    </>
  );
}

interface PublicOfficial { source: string; url: string | null; publishedOn: string; level: "station" | number; places: number; uploadedAt: string; uploads: number }
function OfficialResult({ base, contest, levels }: { base: string; contest: Results["contest"]; levels: string[] }) {
  const { data, error } = useLive<{ official: PublicOfficial | null; summary: OfficialSummary | null; revision: number }>(`${base}/official?contestId=${contest.id}`);
  if (!data) return error ? <Alert>{error.message}</Alert> : <p role="status">Loading…</p>;
  const { official, summary } = data;
  if (!official || !summary) return <Empty title="No comparison here"><p>The team has not published a comparison with the official results.</p></Empty>;
  return (
    <>
      <section className="card">
        <h2>{contest.name}, compared with the official results</h2>
        {error && <Alert>{error.message} The figures below may be out of date.</Alert>}
        <Overview official={official} summary={summary} levels={levels} />
        {official.uploads > 1 && <p className="muted">The team has uploaded official results {number(official.uploads)} times. Only the latest are compared.</p>}
        <Question />
      </section>
      <Comparison path={`${base}/official/comparison?contestId=${contest.id}&`} candidates={contest.candidates} summary={summary} refresh={String(data.revision)} get={(path) => ask("GET", path)} />
    </>
  );
}

function ReportPage({ base }: { base: string }) {
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [reason, setReason] = useState("");
  const action = useAction();
  return (
    <>
      <div><Button kind="quiet" onClick={() => { action.clear(); setSent(false); setOpen(true); }}>Report this page</Button></div>
      {open && (
        <Dialog title={sent ? "Thank you" : "Report this page"} onClose={() => setOpen(false)}>
          {sent ? <><p>The people who run this site will look at it.</p><Button onClick={() => setOpen(false)}>Done</Button></> : (
            <Form action={action} fields={["reason"]} onSubmit={async () => { await ask("POST", `${base}/reports`, { reason }); setReason(""); setSent(true); }}>
              <p>Tell the people who run this site if this count looks invented or harmful. Nothing about you is kept.</p>
              <Field label="What is wrong?" autoFocus maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} error={fieldError(action, "reason")} />
              <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Send</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
            </Form>
          )}
        </Dialog>
      )}
    </>
  );
}

/** A small live view for other websites. Its one link opens the full page beside theirs. */
export function EmbedPage() {
  const { tallyId } = useParams();
  const [search] = useSearchParams();
  const contestId = search.get("contest");
  const { data, error } = useLive<Results>(`/public/tallies/${tallyId}/results${contestId ? `?contestId=${encodeURIComponent(contestId)}` : ""}`);
  if (!data) return <main className="embed">{error ? <Hidden error={error} /> : <p role="status">Loading…</p>}</main>;
  const { tally, contest, stations, totals } = data;
  return (
    <main className="embed">
      <div><h1>{contest.name}</h1><p className="muted">{tally.name}. Unofficial count by {tally.team}.</p></div>
      {error && <Alert>{error.message} The figures below may be out of date.</Alert>}
      <Progress stations={stations} />
      <Totals candidates={contest.candidates} votes={totals.votes} />
      <Unfinished stations={stations} totals={totals} />
      <p><a href={`/results/${tally.id}?contest=${contest.id}`} target="_blank" rel="noreferrer">See every station and photo on Vhota</a></p>
    </main>
  );
}
