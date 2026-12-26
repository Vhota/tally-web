import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router";
import { api, type Area, type Contest, type Coverage, type Problem, type Role, type Station, type Status, type Tally, useData } from "./api";
import { MyStations } from "./collect";
import { Contests } from "./contests";
import { Check } from "./check";
import { ImportStations } from "./import";
import { Official } from "./official";
import { Results } from "./results";
import { Alert, Button, Confirm, CopyButton, CountrySelect, countryName, Dialog, Empty, Field, fieldError, Form, Loaded, number, plural, showDate, useAction } from "./ui";

export function TallyPage() {
  const { tallyId, tab } = useParams();
  const { data, error, reload } = useData<{ tally: Tally; role: Role }>(`/tallies/${tallyId}`);
  return (
    <Loaded data={data} error={error}>
      {({ tally, role }) => {
        const leads = role === "owner" || role === "manager";
        const base = `/tallies/${tally.id}`;
        return (
          <>
            <nav className="crumbs"><Link to={`/teams/${tally.teamId}`}>Back to the team</Link></nav>
            <div>
              <h1>{tally.name}</h1>
              <p className="muted">{countryName(tally.country)}, {showDate(tally.electionDate)}</p>
            </div>
            <nav className="tabs" aria-label="Tally">
              {leads && <NavLink end to={base}>Setup</NavLink>}
              <NavLink end={!leads} to={leads ? `${base}/stations` : base}>{role === "collector" ? "Your stations" : "Stations"}</NavLink>
              <NavLink to={`${base}/contests`}>Contests</NavLink>
              {leads && <NavLink to={`${base}/collectors`}>Collectors</NavLink>}
              {role !== "collector" && tally.status !== "setup" && <NavLink to={`${base}/check`}>Check</NavLink>}
              {role !== "collector" && tally.status !== "setup" && <NavLink to={`${base}/results`}>Results</NavLink>}
              {role !== "collector" && (tally.status === "open" || tally.status === "closed") && <NavLink to={`${base}/official`}>Official</NavLink>}
              {leads && <NavLink to={`${base}/settings`}>Settings</NavLink>}
            </nav>
            {tab === "contests" ? <Contests tally={tally} canEdit={leads && tally.status === "setup"} />
              : role === "collector" ? <MyStations tallyId={tally.id} />
              : tab === "check" ? <Check tally={tally} role={role} />
              : tab === "official" && tally.status !== "setup" && tally.status !== "practice" ? <Official tally={tally} role={role} />
              : tab === "results" ? <Results tally={tally} role={role} />
              : leads && tab === "import" && tally.status === "setup" ? <ImportStations tally={tally} onDone={reload} />
              : leads && tab === "collectors" ? <Collectors tally={tally} />
              : leads && tab === "settings" ? <TallySettings tally={tally} role={role} onSaved={reload} />
              : leads && !tab ? <><Rounds tally={tally} role={role} onMoved={reload} /><Publishing tally={tally} role={role} onChanged={reload} /><Setup tally={tally} /></>
              : <Stations tally={tally} role={role} />}
          </>
        );
      }}
    </Loaded>
  );
}

const ROUND_TEXT: Record<Status, { title: string; text: string }> = {
  setup: { title: "Getting ready", text: "Collectors cannot send results yet. Start a practice round once the steps below are done." },
  practice: { title: "Practice round", text: "Collectors can send results for practice. They are all deleted when you leave this round. Stations and contests are locked." },
  open: { title: "Open for results", text: "Collectors can send real results. Stations and contests are locked." },
  closed: { title: "Closed", text: "No more results are accepted. You can open the tally again." },
};
const MOVES: { from: Status; to: Status; label: string; warning?: string }[] = [
  { from: "setup", to: "practice", label: "Start a practice round" },
  { from: "setup", to: "open", label: "Open for real results", warning: "Collectors can start sending real results at once. Once a result has arrived, the stations and contests can no longer change." },
  { from: "practice", to: "open", label: "Open for real results", warning: "This deletes every practice result and photo, and collectors can start sending real results at once." },
  { from: "practice", to: "setup", label: "End practice", warning: "This deletes every practice result and photo. You can then change the stations and contests." },
  { from: "open", to: "closed", label: "Close the tally", warning: "Results still waiting on collectors' phones will not be accepted unless you open it again." },
  { from: "closed", to: "open", label: "Open it again" },
];
function Rounds({ tally, role, onMoved }: { tally: Tally; role: Role; onMoved: () => void }) {
  const [asking, setAsking] = useState<(typeof MOVES)[number]>();
  const action = useAction();
  const { title, text } = ROUND_TEXT[tally.status];
  const go = async ({ from, to }: { from: Status; to: Status }) => {
    await api("POST", `/tallies/${tally.id}/status`, { from, to });
    setAsking(undefined);
    onMoved();
  };
  return (
    <section className="card">
      <h2>{title}</h2>
      <p>{text}</p>
      {action.error && !asking && <Alert>{action.error.message}</Alert>}
      {role === "owner" ? (
        <div className="actions">
          {MOVES.filter((move) => move.from === tally.status).map((move, i) => (
            <Button key={move.to} kind={i === 0 ? "primary" : "secondary"} busy={action.busy} onClick={() => { action.clear(); if (move.warning) setAsking(move); else void action.run(() => go(move)); }}>{move.label}</Button>
          ))}
        </div>
      ) : <p className="muted">Only the team's owner can change this.</p>}
      {asking && <Confirm title={`${asking.label}?`} label={asking.label} action={action} onClose={() => setAsking(undefined)} onConfirm={() => go(asking)}><p>{asking.warning}</p></Confirm>}
    </section>
  );
}

function Publishing({ tally, role, onChanged }: { tally: Tally; role: Role; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [checkedLaw, setChecked] = useState(false);
  const action = useAction();
  if (tally.status !== "open" && tally.status !== "closed") return null;
  const isPublic = tally.visibility === "public";
  const address = `${location.origin}/results/${tally.id}`;
  const widget = `<iframe src="${location.origin}/embed/${tally.id}" title="${tally.name.replace(/[&"<>]/g, "")}" width="100%" height="480" style="border:0"></iframe>`;
  const set = async (visibility: "public" | "private") => {
    await api("POST", `/tallies/${tally.id}/visibility`, { visibility, checkedLaw });
    setAsking(false);
    setChecked(false);
    onChanged();
  };
  return (
    <section className="card">
      <h2>{isPublic ? "The results are public" : "The results are private"}</h2>
      {tally.suspended && <Alert><strong>The people who run this site took the public page down.</strong> Their reason: {tally.suspended}</Alert>}
      <p>{isPublic ? "Anyone with the link can follow the verified results, down to the photo of each form." : "Only your team can see them. Once published, anyone can follow the verified results without an account."}</p>
      {action.error && !asking && <Alert>{action.error.message}</Alert>}
      {isPublic && !tally.suspended && (
        <>
          <input readOnly aria-label="Link to the public page" value={address} onFocus={(e) => e.target.select()} />
          <div className="actions"><a className="button primary" href={address} target="_blank" rel="noreferrer">Open the page</a><CopyButton text={address} label="Copy link" /><CopyButton text={widget} label="Copy code for a website" /></div>
        </>
      )}
      {role === "owner" ? (
        <Button kind={isPublic ? "secondary" : "primary"} busy={action.busy} onClick={() => { action.clear(); if (isPublic) void action.run(() => set("private")); else setAsking(true); }}>{isPublic ? "Make private" : "Publish the results"}</Button>
      ) : <p className="muted">Only the team's owner can change this.</p>}
      {asking && (
        <Dialog title="Publish the results?" onClose={() => setAsking(false)}>
          {action.error && <Alert>{action.error.message}</Alert>}
          <p>Everyone will see verified results as they come in, with the form photos that a checker found fit to show, any corrections and their reasons, and your team's name. Nobody on your team is named.</p>
          <p>In some countries it is against the law to publish results before the official ones. People have been fined or jailed for it.</p>
          <label className="check"><input type="checkbox" checked={checkedLaw} onChange={(e) => setChecked(e.target.checked)} />I have checked that our team may publish these results</label>
          <div className="actions"><Button kind="primary" busy={action.busy} disabled={!checkedLaw} onClick={() => void action.run(() => set("public"))}>Publish</Button><Button onClick={() => setAsking(false)}>Cancel</Button></div>
        </Dialog>
      )}
    </section>
  );
}

function Setup({ tally }: { tally: Tally }) {
  const contests = useData<{ contests: Contest[] }>(`/tallies/${tally.id}/contests`);
  const coverage = useData<{ assignments: Coverage[]; unassignedStations: number }>(`/tallies/${tally.id}/assignments`);
  const base = `/tallies/${tally.id}`;
  const problem = contests.error ?? coverage.error;
  if (problem) return <Alert>{problem.message}</Alert>;
  if (!contests.data || !coverage.data) return <p role="status">Loading…</p>;
  const { assignments, unassignedStations } = coverage.data;
  const races = contests.data.contests.length;
  const steps = [
    { to: tally.stationCount ? `${base}/stations` : `${base}/import`, title: "Add the polling stations", done: tally.stationCount > 0, note: tally.stationCount ? plural(tally.stationCount, "station") : "Upload a spreadsheet" },
    { to: `${base}/contests`, title: "Add the contests and candidates", done: races > 0, note: races ? plural(races, "contest") : "For example, President" },
    { to: `/teams/${tally.teamId}/people`, title: "Invite collectors", done: assignments.length > 0, note: assignments.length ? plural(assignments.length, "collector") : "Send them a link" },
    {
      to: `${base}/collectors`, title: "Assign the stations", done: tally.stationCount > 0 && unassignedStations === 0,
      note: tally.stationCount === 0 ? "Add the stations first" : unassignedStations ? `${plural(unassignedStations, "station")} without a collector` : "Every station has a collector",
    },
  ];
  return (
    <ol className="steps">
      {steps.map((step) => (
        <li key={step.title}><Link to={step.to}>
          <span><strong>{step.title}</strong><span className="muted block">{step.note}</span></span>
          <span className={`tag ${step.done ? "good" : ""}`}>{step.done ? "Done" : "To do"}</span>
        </Link></li>
      ))}
    </ol>
  );
}

/** Steps down through the areas one level at a time. */
export function AreaPicker({ tally, value, onChange }: { tally: Tally; value: Area[]; onChange: (path: Area[]) => void }) {
  return (
    <div className="grid">
      {tally.levels.slice(0, -1).map((level, depth) =>
        depth <= value.length && (
          <AreaSelect key={`${depth}-${value[depth - 1]?.id}`} tally={tally} level={level} parent={value[depth - 1]} selected={value[depth]}
            onSelect={(area) => onChange(area ? [...value.slice(0, depth), area] : value.slice(0, depth))} />
        ))}
    </div>
  );
}
function AreaSelect({ tally, level, parent, selected, onSelect }: { tally: Tally; level: string; parent?: Area; selected?: Area; onSelect: (area?: Area) => void }) {
  const { data, error } = useData<{ areas: Area[] }>(`/tallies/${tally.id}/areas${parent ? `?parentId=${parent.id}` : ""}`);
  return (
    <label className="field"><span>{level}</span>
      <select value={selected?.id ?? ""} disabled={!data} onChange={(e) => onSelect(data!.areas.find((area) => area.id === Number(e.target.value)))}>
        <option value="">{error ? "Could not load" : "All"}</option>
        {data?.areas.map((area) => <option key={area.id} value={area.id}>{area.name} ({number(area.stationCount)})</option>)}
      </select>
    </label>
  );
}

/** Pages of stations for a filter, with a way to load the next one. */
function useStations(tally: Tally, area: Area | undefined, q: string) {
  const [pages, setPages] = useState<{ key: string; stations: Station[]; next: number | null }>({ key: "", stations: [], next: null });
  const query = `${area ? `areaId=${area.id}&` : ""}q=${encodeURIComponent(q)}`;
  const first = useData<{ stations: Station[]; nextCursor: number | null }>(`/tallies/${tally.id}/stations?${query}`);
  const action = useAction();
  const more = pages.key === query ? pages : { key: query, stations: [], next: first.data?.nextCursor ?? null };
  const loadMore = () => void action.run(async () => {
    const page = await api("GET", `/tallies/${tally.id}/stations?${query}&cursor=${more.next}`);
    setPages({ key: query, stations: [...more.stations, ...page.stations], next: page.nextCursor });
  });
  return { stations: first.data && [...first.data.stations, ...more.stations], error: first.error ?? action.error ?? undefined, hasMore: more.next !== null, loadMore, busy: action.busy };
}

function StationTable({ tally, stations, selected, onToggle }: { tally: Tally; stations: Station[]; selected?: Set<number>; onToggle?: (station: Station) => void }) {
  return (
    <div className="scroll" tabIndex={0} role="region" aria-label="Polling stations">
      <table>
        <thead><tr>{onToggle && <th><span className="skip">Assigned</span></th>}<th>Code</th><th>Name</th><th>{tally.levels.slice(0, -1).join(", ")}</th><th className="count">Registered voters</th></tr></thead>
        <tbody>
          {stations.map((station) => (
            <tr key={station.id}>
              {onToggle && <td><input type="checkbox" aria-label={`Assign ${station.name}`} checked={selected!.has(station.id)} onChange={() => onToggle(station)} /></td>}
              <td>{station.code}</td><td>{station.name}</td><td>{station.areaPath.join(", ")}</td>
              <td className="count">{station.registeredVoters === null ? "Not given" : number(station.registeredVoters)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StationFilter({ tally, path, setPath, onSearch }: { tally: Tally; path: Area[]; setPath: (path: Area[]) => void; onSearch: (q: string) => void }) {
  const [text, setText] = useState("");
  return (
    <>
      <AreaPicker tally={tally} value={path} onChange={setPath} />
      <form className="inline" role="search" onSubmit={(e) => { e.preventDefault(); onSearch(text.trim()); }}>
        <div className="actions">
          <input type="search" aria-label="Search by code or name" placeholder="Search by code or name" value={text}
            onChange={(e) => { setText(e.target.value); if (!e.target.value) onSearch(""); }} />
          <Button type="submit">Search</Button>
        </div>
      </form>
    </>
  );
}

function Stations({ tally, role }: { tally: Tally; role: Role }) {
  const [path, setPath] = useState<Area[]>([]);
  const [q, setQ] = useState("");
  const { stations, error, hasMore, loadMore, busy } = useStations(tally, path.at(-1), q);
  const leads = role === "owner" || role === "manager";
  if (!tally.stationCount) {
    return (
      <Empty title="No polling stations yet">
        <p>{leads ? "Upload a spreadsheet with one row for each polling station." : "A manager has not added them yet."}</p>
        {leads && <Link className="button primary" to={`/tallies/${tally.id}/import`}>Upload a spreadsheet</Link>}
      </Empty>
    );
  }
  return (
    <>
      <div className="title-row"><h2>{plural(tally.stationCount, "station")}</h2>
        {leads && <span className="actions">{tally.status === "setup" && <Link className="button" to={`/tallies/${tally.id}/import`}>Replace the list</Link>}{role === "owner" && <Share tally={tally} />}</span>}</div>
      <StationFilter tally={tally} path={path} setPath={setPath} onSearch={setQ} />
      {error && <Alert>{error.message}</Alert>}
      {stations ? stations.length ? <StationTable tally={tally} stations={stations} /> : <p>No station matches.</p> : !error && <p role="status">Loading…</p>}
      {hasMore && <div className="actions"><Button busy={busy} onClick={loadMore}>Show more</Button></div>}
    </>
  );
}

function Share({ tally }: { tally: Tally }) {
  const [open, setOpen] = useState(false);
  const [shared, setShared] = useState(false);
  const [name, setName] = useState(`${countryName(tally.country)} polling stations`);
  const [source, setSource] = useState("");
  const [sourceDate, setDate] = useState("");
  const action = useAction();
  return (
    <>
      <Button onClick={() => { setShared(false); setOpen(true); }}>Share the list</Button>
      {open && (
        <Dialog title={shared ? "The list is shared" : "Share this station list"} onClose={() => setOpen(false)}>
          {shared ? (
            <><p>Other teams can now start from a copy when they create a tally for {countryName(tally.country)}.</p><Button onClick={() => setOpen(false)}>Done</Button></>
          ) : (
            <Form action={action} fields={["name", "source", "sourceDate"]} onSubmit={async () => { await api("POST", `/tallies/${tally.id}/template`, { name, source, sourceDate }); setShared(true); }}>
              <p>Everyone who uses this site will be able to copy the areas and stations, and will see your <strong>team's name</strong> as the author. Contests, people and assignments are not shared.</p>
              <Field label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} error={fieldError(action, "name")} />
              <Field label="Where the list came from" placeholder="Electoral commission website" value={source} maxLength={300} onChange={(e) => setSource(e.target.value)} error={fieldError(action, "source")} />
              <Field label="Date of the list" type="date" value={sourceDate} onChange={(e) => setDate(e.target.value)} error={fieldError(action, "sourceDate")} />
              <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Share</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
            </Form>
          )}
        </Dialog>
      )}
    </>
  );
}

function Collectors({ tally }: { tally: Tally }) {
  const { data, error, reload } = useData<{ assignments: Coverage[]; unassignedStations: number }>(`/tallies/${tally.id}/assignments`);
  const [person, setPerson] = useState<Coverage>();
  if (!tally.stationCount) {
    return <Empty title="Add the polling stations first"><p>Then you can assign them to collectors.</p><Link className="button primary" to={`/tallies/${tally.id}/import`}>Upload a spreadsheet</Link></Empty>;
  }
  if (person) return <Assign key={person.userId} tally={tally} person={person} onBack={() => { setPerson(undefined); reload(); }} />;
  return (
    <Loaded data={data} error={error}>
      {({ assignments, unassignedStations }) => assignments.length === 0 ? (
        <Empty title="No collectors yet"><p>Invite people as collectors, then assign stations to them.</p><Link className="button primary" to={`/teams/${tally.teamId}/people`}>Invite people</Link></Empty>
      ) : (
        <>
          <Alert tone={unassignedStations ? "note" : "good"}>{unassignedStations ? `${plural(unassignedStations, "station")} without a collector.` : "Every station has a collector."}</Alert>
          <ul className="list rows">
            {assignments.map((row) => (
              <li key={row.userId}><span><strong>{row.displayName}</strong><span className="muted block">{plural(row.stationCount, "station")}</span></span>
                <Button aria-label={`Assign stations to ${row.displayName}`} onClick={() => setPerson(row)}>Assign stations</Button></li>
            ))}
          </ul>
        </>
      )}
    </Loaded>
  );
}

function Assign({ tally, person, onBack }: { tally: Tally; person: Coverage; onBack: () => void }) {
  const base = `/tallies/${tally.id}/assignments`;
  const [selected, setSelected] = useState<Set<number>>();
  const [loadError, setLoadError] = useState<Problem>();
  /** Ticks not saved yet. They show at once and are sent together, so quick ticking loses none. */
  const [ticks, setTicks] = useState(new Map<number, boolean>());
  const waiting = useRef(ticks);
  const load = useCallback(() => api("GET", `${base}/${person.userId}`).then((d) => setSelected(new Set(d.stationIds)), setLoadError), [base, person.userId]);
  useEffect(() => void load(), [load]);
  const [path, setPath] = useState<Area[]>([]);
  const [q, setQ] = useState("");
  const [clearing, setClearing] = useState(false);
  const { stations, error, hasMore, loadMore, busy } = useStations(tally, path.at(-1), q);
  const action = useAction();
  const clear = useAction();
  const area = path.at(-1);
  const send = (kind: "" | "/remove", choice: object) => api("POST", `${base}${kind}`, { userId: person.userId, ...choice });
  const change = (kind: "" | "/remove", choice: object) => void action.run(async () => {
    await send(kind, choice);
    await load();
  });
  const saveTicks = () => void action.run(async () => {
    try {
      while (waiting.current.size) {
        const batch = waiting.current;
        const chosen = (on: boolean) => [...batch].filter(([, wanted]) => wanted === on).map(([id]) => id);
        if (chosen(true).length) await send("", { stationIds: chosen(true) });
        if (chosen(false).length) await send("/remove", { stationIds: chosen(false) });
        setSelected((before) => new Set([...before!, ...chosen(true)].filter((id) => batch.get(id) !== false)));
        // Keep only what was ticked again while this was being sent.
        waiting.current = new Map([...waiting.current].filter(([id, on]) => batch.get(id) !== on));
        setTicks(waiting.current);
      }
    } catch (failed) {
      waiting.current = new Map();
      setTicks(waiting.current);
      await load();
      throw failed;
    }
  });
  const toggle = (station: Station) => {
    waiting.current = new Map(waiting.current).set(station.id, !shown.has(station.id));
    setTicks(waiting.current);
    saveTicks();
  };
  const shown = new Set([...(selected ?? []), ...ticks.keys()].filter((id) => ticks.get(id) ?? true));
  const problem = action.error ?? loadError ?? error;
  return (
    <>
      <nav className="crumbs"><Button kind="quiet" onClick={onBack}>Back to collectors</Button></nav>
      <div className="title-row"><h2>{person.displayName}: {plural(shown.size, "station")}</h2>{shown.size > 0 && <Button onClick={() => { clear.clear(); setClearing(true); }}>Clear all</Button>}</div>
      <StationFilter tally={tally} path={path} setPath={setPath} onSearch={setQ} />
      {area && <div className="actions">
        <Button kind="primary" busy={action.busy} onClick={() => change("", { areaId: area.id })}>Assign all of {area.name} ({number(area.stationCount)})</Button>
        <Button busy={action.busy} onClick={() => change("/remove", { areaId: area.id })}>Unassign all of {area.name}</Button>
      </div>}
      {problem && <Alert>{problem.message}</Alert>}
      {stations && selected ? (stations.length ? <StationTable tally={tally} stations={stations} selected={shown} onToggle={toggle} /> : <p>No station matches.</p>) : !problem && <p role="status">Loading…</p>}
      {hasMore && <div className="actions"><Button busy={busy} onClick={loadMore}>Show more</Button></div>}
      {clearing && (
        <Confirm title={`Clear all stations for ${person.displayName}?`} action={clear} label="Clear all" onClose={() => setClearing(false)}
          onConfirm={async () => { await api("POST", `${base}/remove`, { userId: person.userId, all: true }); await load(); setClearing(false); }}>
          <p>They stay in the team and can be assigned stations again.</p>
        </Confirm>
      )}
    </>
  );
}

function TallySettings({ tally, role, onSaved }: { tally: Tally; role: Role; onSaved: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState(tally.name);
  const [country, setCountry] = useState(tally.country);
  const [electionDate, setDate] = useState(tally.electionDate);
  const [saved, setSaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const save = useAction();
  const remove = useAction();
  return (
    <>
      <section className="card">
        {saved && <Alert tone="good">Saved.</Alert>}
        <Form action={save} fields={["name", "electionDate"]} onSubmit={async () => { setSaved(false); await api("PATCH", `/tallies/${tally.id}`, { name, country, electionDate }); setSaved(true); onSaved(); }}>
          <Field label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} error={fieldError(save, "name")} />
          <CountrySelect value={country} onChange={setCountry} />
          <Field label="Election day" type="date" value={electionDate} onChange={(e) => setDate(e.target.value)} error={fieldError(save, "electionDate")} />
          <Button kind="primary" type="submit" busy={save.busy}>Save</Button>
        </Form>
      </section>
      {role === "owner" && <section className="card"><h2>Delete this tally</h2><p>This removes its stations, contests, assignments, results and photos for everyone.</p><Button onClick={() => { remove.clear(); setDeleting(true); }}>Delete tally</Button></section>}
      {deleting && (
        <Confirm title={`Delete ${tally.name}?`} action={remove} label="Delete tally" onClose={() => setDeleting(false)} onConfirm={async () => { await api("DELETE", `/tallies/${tally.id}`); navigate(`/teams/${tally.teamId}`); }}>
          <p>This cannot be undone. {plural(tally.stationCount, "station")} and every result will be deleted. Lists you have shared with other teams stay available.</p>
        </Confirm>
      )}
    </>
  );
}
