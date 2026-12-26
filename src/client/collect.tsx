import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useBlocker, useNavigate, useParams } from "react-router";
import { checkFigures, MAX_VOTES } from "../shared/checks";
import { readWhole } from "../shared/sheet";
import { latinDigits } from "../shared/text";
import { type Bundle, isSaved, type Kind, Problem, type Sent, unsavedWork, useData, useSession, workIsDone } from "./api";
import { discard, type Item, type Report, type Round, save, sendAll, useOutbox } from "./outbox";
import { type Photo, readPhoto } from "./photo";
import { FLAG_TEXT, KIND_TEXT } from "./results";
import { Alert, Button, Confirm, Dialog, Empty, Field, fieldError, Form, Loaded, plural, useAction } from "./ui";

type MyStation = Bundle["stations"][number];
interface FormKey { stationId: number; contestId: string | null; stream: number | null }
const isAbout = (form: FormKey) => (item: FormKey) => item.stationId === form.stationId && (item.contestId === null || (item.contestId === form.contestId && item.stream === form.stream));

/** The forms a station should have: one for each contest and stream. */
const formsOf = (station: MyStation): FormKey[] =>
  station.contestIds.flatMap((contestId) => Array.from({ length: station.streams }, (_, i) => ({ stationId: station.id, contestId, stream: i + 1 })));

function useCollecting(tallyId: string) {
  const { session } = useSession();
  const { data, error } = useData<Bundle>(`/tallies/${tallyId}/collect`);
  const outbox = useOutbox();
  const waiting = outbox.items.filter((item) => item.tallyId === tallyId && item.userId === session.user.id);
  const known = new Set(data?.sent.map((sent) => sent.id));
  const sent: Sent[] = [...(data?.sent ?? []), ...outbox.justSent.filter((item) => item.tallyId === tallyId && !known.has(item.id) && item.round === (data?.tally.status === "practice" ? "practice" : "open"))];
  return { data, error, waiting, sent };
}

/**
 * Which round a new result belongs to. Without a connection the phone may not know that the count has
 * started, and a real result marked as practice would be lost. So then the collector says which it is.
 */
function roundOf(bundle: Bundle): Round | "ask" | null {
  const { status } = bundle.tally;
  if (isSaved(bundle)) return status === "practice" ? "ask" : "open";
  return status === "practice" || status === "open" ? status : null;
}
/** What the collector should know about the round before starting. */
function RoundNote({ bundle }: { bundle: Bundle }) {
  const note = isSaved(bundle) ? SAVED_NOTE[bundle.tally.status] : ROUND_NOTE[bundle.tally.status];
  return note ? <Alert tone="note">{note}</Alert> : null;
}
const SAVED_NOTE = {
  setup: "There is no connection. When this phone last had one, collecting had not started. You can still save results, and they are sent once the tally is open.",
  practice: "There is no connection. When this phone last had one, it was a practice round.",
  open: "There is no connection. Results are saved on this phone and sent later.",
  closed: "There is no connection. When this phone last had one, the tally was closed. Results are only accepted if it was opened again.",
};
const ROUND_NOTE = {
  setup: "Collecting has not started. You will be able to send results once the owner starts a practice round or opens the tally.",
  practice: "This is a practice round. Its results are deleted before the real count.",
  open: "",
  closed: "This tally is closed, so no more results are accepted.",
};

/** What is still on the phone, shown on every page a collector sees. */
export function OutboxNote() {
  const { session } = useSession();
  const { items, sending, storageAtRisk, unreadable } = useOutbox();
  const [deleting, setDeleting] = useState<Item>();
  const action = useAction();
  const mine = items.filter((item) => item.userId === session?.user.id);
  const others = items.length - mine.length;
  if (unreadable) return <Alert>This browser is not letting the app read its storage, so results cannot be kept or sent. Close the app and open it again.</Alert>;
  if (!items.length) return null;
  const name = (item: Item) => `${item.stationName}${item.contestName ? `, ${item.contestName}` : ""}${item.stream && item.stream > 1 ? `, stream ${item.stream}` : ""}`;
  return (
    <section className="card outbox" aria-label="Results on this phone">
      <span className="skip" role="status">{mine.length > 0 && `${plural(mine.length, "result")} waiting to be sent`}</span>
      {mine.length > 0 && (
        <>
          <div className="title-row">
            <h2>{plural(mine.length, "result")} not sent yet</h2>
            <Button busy={sending} onClick={() => void sendAll("all")}>{sending ? "Sending…" : "Send now"}</Button>
          </div>
          <p>They are locked on this phone and send by themselves when this app is open and there is a connection.
            {storageAtRisk && " Your browser may clear them if the phone runs out of space, so send them soon."}</p>
          <ul className="list rows">
            {mine.map((item) => (
              <li key={item.id}>
                <span><strong>{name(item)}</strong>{item.problem ? <span className="field-error block">{item.problem}</span> : <span className="muted block">Waiting to send</span>}</span>
                {item.problem && <Button kind="quiet" onClick={() => { action.clear(); setDeleting(item); }}>Delete</Button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {others > 0 && <p>{plural(others, "result")}{session && " from another account"} {others === 1 ? "is" : "are"} waiting on this phone. {others === 1 ? "It is" : "They are"} sent when the person who saved {others === 1 ? "it" : "them"} signs in here.</p>}
      {deleting && (
        <Confirm title="Delete this result?" label="Delete" action={action} onClose={() => setDeleting(undefined)} onConfirm={async () => { await discard(deleting.id); setDeleting(undefined); }}>
          <p>{name(deleting)} has not reached the team. Deleting it cannot be undone.</p>
        </Confirm>
      )}
    </section>
  );
}

export function MyStations({ tallyId }: { tallyId: string }) {
  const { data, error, waiting, sent } = useCollecting(tallyId);
  const [text, setText] = useState("");
  return (
    <Loaded data={data} error={error}>
      {(bundle) => {
        if (!bundle.stations.length) return <Empty title="No stations assigned to you yet"><p>They appear here as soon as a manager assigns them.</p></Empty>;
        const q = text.trim().toLowerCase();
        const shown = bundle.stations.filter((station) => !q || `${station.code} ${station.name}`.toLowerCase().includes(q));
        return (
          <>
            <RoundNote bundle={bundle} />
            <h2>{plural(bundle.stations.length, "station")}</h2>
            {bundle.stations.length > 8 && <input type="search" aria-label="Search by code or name" placeholder="Search by code or name" value={text} onChange={(e) => setText(e.target.value)} />}
            <ul className="list">
              {shown.map((station) => (
                <li key={station.id}>
                  <Link to={`/tallies/${tallyId}/collect/${station.id}`}>
                    <span><strong>{station.name}</strong><span className="muted block">{[station.code, ...station.areaPath].join(", ")}</span></span>
                    <StationTag station={station} waiting={waiting} sent={sent} />
                  </Link>
                </li>
              ))}
            </ul>
            {!shown.length && <p>No station matches.</p>}
          </>
        );
      }}
    </Loaded>
  );
}

function StationTag({ station, waiting, sent }: { station: MyStation; waiting: Item[]; sent: Sent[] }) {
  const forms = formsOf(station);
  const arrived = forms.filter((form) => sent.some(isAbout(form))).length;
  if (waiting.some((item) => item.stationId === station.id)) return <span className="tag warn">Not sent yet</span>;
  if (forms.length && arrived === forms.length) return <span className="tag good">Sent</span>;
  return <span className="tag">{arrived ? `${arrived} of ${forms.length} sent` : "To do"}</span>;
}

/** Finds the station in the address among the ones on the phone. */
function AtStation({ children }: { children: (context: { bundle: Bundle; station: MyStation; waiting: Item[]; sent: Sent[] }) => ReactNode }) {
  const { tallyId, stationId } = useParams();
  const { data, error, waiting, sent } = useCollecting(tallyId!);
  return (
    <Loaded data={data} error={error}>
      {(bundle) => {
        const station = bundle.stations.find((s) => s.id === Number(stationId));
        if (!station) return <><Alert>This station is not assigned to you.</Alert><p><Link to={`/tallies/${tallyId}`}>Your stations</Link></p></>;
        return children({ bundle, station, waiting, sent });
      }}
    </Loaded>
  );
}

const Heading = ({ station }: { station: MyStation }) => (
  <div><h1>{station.name}</h1><p className="muted">{[station.code, ...station.areaPath].join(", ")}</p></div>
);

export const StationPage = () => (
  <AtStation>
    {({ bundle, station, waiting, sent }) => {
      const base = `/tallies/${bundle.tally.id}`;
      const contestName = (id: string | null) => bundle.contests.find((contest) => contest.id === id)?.name;
      const collecting = roundOf(bundle) !== null;
      return (
        <>
          <nav className="crumbs"><Link to={base}>Your stations</Link></nav>
          <Heading station={station} />
          <RoundNote bundle={bundle} />
          <h2>Results forms</h2>
          {station.contestIds.length === 0 && <p>No contest is held at this station.</p>}
          <ul className="list rows">
            {formsOf(station).map((form) => {
              const about = isAbout(form);
              const isWaiting = waiting.some(about);
              const isSent = sent.some(about);
              return (
                <li key={`${form.contestId} ${form.stream}`}>
                  <span><strong>{contestName(form.contestId)}</strong>{station.streams > 1 && <span className="muted block">Stream {form.stream} of {station.streams}</span>}</span>
                  <span className="actions">
                    {isWaiting ? <span className="tag warn">Not sent yet</span> : isSent && <span className="tag good">Sent</span>}
                    {collecting && <Link className={`button ${isWaiting || isSent ? "" : "primary"}`} to={`${base}/collect/${station.id}/${form.contestId}/${form.stream}`}
                      aria-label={`${isWaiting || isSent ? "Send again" : "Add the result"}: ${contestName(form.contestId)}${station.streams > 1 ? `, stream ${form.stream}` : ""}`}>
                      {isWaiting || isSent ? "Send again" : "Add the result"}</Link>}
                  </span>
                </li>
              );
            })}
          </ul>
          {collecting && (
            <>
              <h2>Could not get in?</h2>
              <div className="actions">
                <ReportButton bundle={bundle} form={{ stationId: station.id, contestId: null, stream: null }} kind="access_refused" />
                <ReportButton bundle={bundle} form={{ stationId: station.id, contestId: null, stream: null }} kind="not_opened" />
              </div>
            </>
          )}
        </>
      );
    }}
  </AtStation>
);

/** Reports that there is no form, and why. That is a result in itself. */
function ReportButton({ bundle, form, kind, onSaved }: { bundle: Bundle; form: FormKey; kind: Exclude<Kind, "result">; onSaved?: () => void }) {
  const { session } = useSession();
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const action = useAction();
  const [started] = useState(bundle);
  const known = roundOf(started);
  const [round, setRound] = useState<Round | "">(known === "ask" || !known ? "" : known);
  const send = async () => {
    if (!round) throw new Problem("invalid", CHOOSE_ROUND);
    await save(started, session.user.id, round, { ...form, kind, note: note.trim() || null }, []);
    setOpen(false);
    setNote("");
    onSaved?.();
  };
  return (
    <>
      <Button onClick={() => { action.clear(); setOpen(true); }}>{KIND_TEXT[kind]}</Button>
      {open && (
        <Dialog title={`Report: ${KIND_TEXT[kind].toLowerCase()}`} onClose={() => setOpen(false)}>
          <Form action={action} onSubmit={send}>
            <Field label="What happened? (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} hint="Do not write anyone's name." />
            {known === "ask" && <RoundChoice value={round} onChange={setRound} />}
            <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Send the report</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
          </Form>
        </Dialog>
      )}
    </>
  );
}

export const CapturePage = () => {
  const { contestId, stream } = useParams();
  return (
    <AtStation>
      {({ bundle, station }) => {
        const contest = bundle.contests.find((c) => c.id === contestId);
        const back = `/tallies/${bundle.tally.id}/collect/${station.id}`;
        const at = Number(stream);
        if (!contest || !station.contestIds.includes(contest.id) || !(at >= 1 && at <= station.streams)) {
          return <><Alert>This form does not exist.</Alert><p><Link to={back}>Back to the station</Link></p></>;
        }
        if (!roundOf(bundle)) return <><RoundNote bundle={bundle} /><p><Link to={back}>Back to the station</Link></p></>;
        return <Capture key={`${station.id} ${contestId} ${stream}`} bundle={bundle} station={station} contest={contest} stream={at} back={back} />;
      }}
    </AtStation>
  );
};

const CHOOSE_ROUND = "Say whether this is a real result or practice.";
const RoundChoice = ({ value, onChange }: { value: Round | ""; onChange: (round: Round) => void }) => (
  <fieldset>
    <legend>Is this a real result?</legend>
    <p className="hint">This phone has no connection, so it cannot tell whether the practice round is over.</p>
    <label className="check"><input type="radio" name="round" checked={value === "open"} onChange={() => onChange("open")} />Yes, it is from the real election</label>
    <label className="check"><input type="radio" name="round" checked={value === "practice"} onChange={() => onChange("practice")} />No, it is practice</label>
  </fieldset>
);

const locate = () =>
  new Promise<Report["location"]>((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  });

const TOTALS = [
  { key: "valid", label: "Total valid votes" },
  { key: "rejected", label: "Rejected or spoilt votes" },
  { key: "cast", label: "Total votes cast" },
] as const;

function Capture({ bundle, station, contest, stream, back }: { bundle: Bundle; station: MyStation; contest: Bundle["contests"][number]; stream: number; back: string }) {
  const { session } = useSession();
  const navigate = useNavigate();
  // What was open when the collector began counts, even if fresher data arrives while they type.
  const [started] = useState(bundle);
  const known = roundOf(started);
  const [round, setRound] = useState<Round | "">(known === "ask" || !known ? "" : known);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [figures, setFigures] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [shareDistance, setShareDistance] = useState(false);
  const [doubts, setDoubts] = useState<string[]>([]);
  const adding = useAction();
  const saving = useAction();
  const place = useRef<Promise<Report["location"]>>(undefined);
  const knowsPlace = station.latitude !== null && station.longitude !== null;
  const unsaved = photos.length > 0 || Object.values(figures).some(Boolean);

  const done = useRef(false);
  const blocker = useBlocker(() => unsaved && !done.current);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (confirm("Leave without saving this result?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!unsaved) return;
    unsavedWork.now = true;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", warn);
    return () => {
      removeEventListener("beforeunload", warn);
      workIsDone();
    };
  }, [unsaved]);
  const shown = useRef(photos);
  shown.current = photos;
  useEffect(() => () => shown.current.forEach((photo) => URL.revokeObjectURL(photo.url)), []);

  const add = (event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    event.target.value = ""; // So that choosing the same file again counts as a change.
    void adding.run(async () => {
      for (const file of files.slice(0, 5 - photos.length)) {
        const photo = await readPhoto(file);
        setPhotos((before) => (before.some((other) => other.source === photo.source) ? before : [...before, photo].slice(0, 5)));
      }
    });
  };
  const type = (key: string, value: string) => {
    setFigures((before) => ({ ...before, [key]: value }));
    setDoubts([]);
  };
  /** Reads a number the way people write it, such as 1 204 or 1,204. */
  const read = (key: string, label: string) => {
    const value = readWhole(latinDigits(figures[key] ?? ""));
    if (typeof value === "string" || (value ?? 0) > MAX_VOTES) throw new Problem("invalid", `${label}: enter a whole number.`, key);
    return value;
  };
  const submit = async () => {
    if (!photos.length) throw new Problem("invalid", "Add a photo of the results form first.");
    const votes = Object.fromEntries(contest.candidates.map(({ id, name }) => {
      const value = read(id, name);
      if (value === null) throw new Problem("invalid", `Enter the votes for ${name}. Enter 0 if the form shows none.`, id);
      return [id, value];
    }));
    const [valid, rejected, cast] = TOTALS.map(({ key, label }) => read(key, label)) as [number | null, number | null, number | null];
    if (!round) throw new Problem("invalid", CHOOSE_ROUND);
    if (!doubts.length) {
      const flags = checkFigures({ votes: Object.values(votes), valid, rejected, cast }, station.registeredVoters);
      if (flags.length) return setDoubts(flags.map((flag) => FLAG_TEXT[flag]));
    }
    // The phone may still be asking for permission or looking for its place. The result matters more.
    const late = new Promise<null>((resolve) => setTimeout(resolve, 5000, null));
    const location = shareDistance ? await Promise.race([place.current, late]) : null;
    await save(started, session.user.id, round, { stationId: station.id, contestId: contest.id, stream, kind: "result", votes, valid, rejected, cast, note: note.trim() || null, location }, photos);
    done.current = true;
    navigate(back, { replace: true });
  };
  const figure = (key: string, label: string, hint?: string) => (
    <Field key={key} label={label} hint={hint} inputMode="numeric" autoComplete="off" maxLength={14} value={figures[key] ?? ""} onChange={(e) => type(key, e.target.value)} error={fieldError(saving, key)} />
  );
  const keys = [...contest.candidates.map((candidate) => candidate.id), ...TOTALS.map((total) => total.key)];
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (doubts.length) alert.current?.focus();
  }, [doubts]);

  return (
    <>
      <nav className="crumbs"><Link to={back}>Back to the station</Link></nav>
      <div><h1>{contest.name}</h1><p className="muted">{station.name}{station.streams > 1 && `, stream ${stream} of ${station.streams}`}</p></div>
      {known !== "ask" && <RoundNote bundle={started} />}

      <section className="card">
        <h2>1. Photograph the form</h2>
        <p>Lay it flat in good light. All four edges and every number must be visible.</p>
        {adding.error && <Alert>{adding.error.message}</Alert>}
        {photos.length > 0 && (
          <ul className="photos">
            {photos.map((photo, i) => (
              <li key={photo.source}>
                <img src={photo.url} alt={`Photo ${i + 1} of the form`} />
                {photo.warnings.map((warning) => <Alert key={warning}>{warning}</Alert>)}
                <Button aria-label={`Remove photo ${i + 1}`} onClick={() => { URL.revokeObjectURL(photo.url); setPhotos(photos.filter((other) => other !== photo)); }}>{photo.warnings.length ? "Remove and take it again" : "Remove"}</Button>
              </li>
            ))}
          </ul>
        )}
        {photos.length < 5 && (
          <div className="actions">
            <FileButton label={photos.length ? "Photograph another page" : "Take a photo"} primary={!photos.length} capture busy={adding.busy} onChange={add} />
            <FileButton label="Choose a photo" busy={adding.busy} onChange={add} />
          </div>
        )}
        <p className="hint">If the app starts again when you open the camera, use your camera app first and then choose the photo here.</p>
        {photos.length === 0 && <ReportButton bundle={started} form={{ stationId: station.id, contestId: contest.id, stream }} kind="no_form" onSaved={() => navigate(back, { replace: true })} />}
      </section>

      <section className="card">
        <h2>2. Type in the figures</h2>
        <p>Copy them exactly as written, even if the form has a mistake.</p>
        <Form action={saving} onSubmit={submit} fields={keys}>
          {contest.candidates.map((candidate) => figure(candidate.id, candidate.name, candidate.party ?? undefined))}
          <hr />
          {TOTALS.map(({ key, label }) => figure(key, label, "Leave empty if the form does not show it."))}
          <Field label="Note (optional)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} hint="Do not write anyone's name." />
          {knowsPlace && (
            <label className="check"><input type="checkbox" checked={shareDistance} onChange={(e) => { setShareDistance(e.target.checked); if (e.target.checked) place.current = locate(); }} />
              <span>Send how far I am from the station<span className="muted block">Your team sees the distance. Your location is not kept.</span></span></label>
          )}
          {known === "ask" && <RoundChoice value={round} onChange={setRound} />}
          {doubts.length > 0 && (
            <div ref={alert} tabIndex={-1} className="alert bad" role="alert">
              <strong>Compare these with the form again:</strong>
              <ul>{doubts.map((doubt) => <li key={doubt}>{doubt}</li>)}</ul>
              <p>If the form really shows this, save it as it is. A checker will look at it.</p>
            </div>
          )}
          <Button kind="primary" type="submit" busy={saving.busy}>{doubts.length ? "The form shows this, save it" : "Save and send"}</Button>
        </Form>
      </section>
    </>
  );
}

function FileButton({ label, primary, capture, busy, onChange }: { label: string; primary?: boolean; capture?: boolean; busy: boolean; onChange: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return (
    <label className={`button file ${primary ? "primary" : ""}`}>
      {busy && capture ? "Preparing the photo…" : label}
      <input type="file" accept="image/*" capture={capture ? "environment" : undefined} multiple={!capture} disabled={busy} onChange={onChange} />
    </label>
  );
}
