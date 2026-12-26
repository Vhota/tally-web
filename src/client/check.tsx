import { useEffect, useRef, useState } from "react";
import { figureOf, TOTALS } from "../shared/compare";
import { api, type Decision, Problem, type Role, type SubmissionDetail, type Tally, useData } from "./api";
import { latinDigits } from "../shared/text";
import { about, FLAG_TEXT, KIND_TEXT, StateTag, when } from "./results";
import { Alert, Button, Dialog, Empty, Field, fieldError, Form, Loaded, number, plural, useAction } from "./ui";

/** One result after another, each kept for this person while they look at it. */
export function Check({ tally, role }: { tally: Tally; role: Role }) {
  const [next, setNext] = useState<{ submissionId: string | null; waiting: number }>();
  const [last, setLast] = useState("");
  const [turn, setTurn] = useState(0);
  const { run, error, busy } = useAction();
  useEffect(() => {
    void run(async () => setNext(await api("POST", `/tallies/${tally.id}/checks/next`, {})));
  }, [tally.id, turn]);
  const done = (text: string) => {
    setLast(text);
    setNext(undefined);
    setTurn((n) => n + 1);
    scrollTo(0, 0);
  };
  return (
    <>
      <p className="skip" role="status">{last}</p>
      {error && <><Alert>{error.message}</Alert><div className="actions"><Button busy={busy} onClick={() => setTurn((n) => n + 1)}>Try again</Button></div></>}
      {!next ? !error && <p className="muted">Loading…</p> : next.submissionId ? (
        <>
          <p className="muted">{last && `${last} `}{next.waiting >= 1000 ? "1,000 or more results" : plural(next.waiting, "result")} left to check.</p>
          <CheckOne key={next.submissionId} tally={tally} role={role} id={next.submissionId} onDone={done} />
        </>
      ) : (
        <Empty title="Nothing to check right now">
          <p>{last && `${last} `}New results appear here as collectors send them. You are never asked to check a result that you sent.</p>
          <Button busy={busy} onClick={() => setTurn((n) => n + 1)}>Look again</Button>
        </Empty>
      )}
    </>
  );
}

const DONE: Record<Decision, string> = { confirm: "Confirmed.", correct: "Corrected and verified.", dispute: "Sent to a manager.", reject: "Rejected." };
const TOTAL_TEXT = { valid: "Valid votes", rejected: "Rejected votes", cast: "Votes cast" };
const HISTORY: Record<Decision, string> = { confirm: "Confirmed", correct: "Corrected", dispute: "Sent to a manager", reject: "Rejected" };
const shown = (value: number | null) => (value === null ? "Not on the form" : number(value));

/** One result with its photos beside the figures, and what this person may decide about it. */
export function CheckOne({ tally, role, id, onDone }: { tally: Tally; role: Role; id: string; onDone?: (text: string) => void }) {
  const { data, error, reload } = useData<{ submission: SubmissionDetail }>(`/tallies/${tally.id}/submissions/${id}`);
  const stillReading = data?.submission.reading.state === "waiting" && data.submission.status === "waiting";
  // The photo is usually read within seconds. What the person has ticked or typed so far stays.
  useEffect(() => {
    if (!stillReading) return;
    const timer = setTimeout(reload, 4000);
    return () => clearTimeout(timer);
  }, [stillReading, data, error, reload]);
  return (
    <>
      <Loaded data={data} error={error}>
        {({ submission }) => <One tally={tally} role={role} item={submission} reload={reload} onDone={onDone} />}
      </Loaded>
      {onDone && error && !data && <div className="actions"><Button onClick={() => onDone("")}>Next result</Button></div>}
    </>
  );
}

function One({ tally, role, item, reload, onDone }: { tally: Tally; role: Role; item: SubmissionDetail; reload: () => void; onDone?: (text: string) => void }) {
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [comparedByEye, setCompared] = useState(false);
  const [typed, setTyped] = useState<Record<string, string>>();
  const [reason, setReason] = useState("");
  const [asking, setAsking] = useState<"dispute" | "reject">();
  const action = useAction();
  const send = useAction();
  // When someone else decides meanwhile, what was typed here belongs to figures that no longer stand.
  const [overtaken, setOvertaken] = useState(false);
  const known = useRef(item.decisions.length);
  useEffect(() => {
    if (item.decisions.length === known.current) return;
    known.current = item.decisions.length;
    setOvertaken(true);
    startAgain();
  }, [item.decisions.length]);
  const startAgain = () => {
    setTyped(undefined);
    setAsking(undefined);
    setReason("");
    setSeen(new Set());
    setCompared(false);
    action.clear();
    send.clear();
  };
  const leads = role !== "checker";
  const isResult = item.kind === "result";
  const open = item.status === "waiting" || (leads && item.status === "disputed");
  const mayDecide = !item.mine && tally.status !== "setup" && (open || (leads && item.status === "verified"));
  const different = item.comparison.filter((row) => row.state === "different");
  const unclear = item.comparison.filter((row) => row.state === "unclear");
  const ready = different.every((row) => seen.has(row.field)) && (!unclear.length || comparedByEye);
  /** A verified result only needs another look when someone corrects it. */
  const looking = mayDecide && (open || typed !== undefined);
  const names = new Map<string, string>([...item.votes.map((row) => [row.candidateId, row.name] as const), ...Object.entries(TOTAL_TEXT)]);
  const standing = (field: string) => (item.counted ? figureOf(item.counted, field) : item.comparison.find((row) => row.field === field)!.typed);

  const decide = async (decision: Decision, more: object = {}) => {
    try {
      await api("POST", `/tallies/${tally.id}/submissions/${item.id}/decisions`, {
        action: decision, version: item.version, resolved: different.map((row) => row.field), comparedByEye: comparedByEye || undefined, ...more,
      });
    } catch (problem) {
      // Someone else decided, or the photo has just been read. Show how it stands now.
      if (problem instanceof Problem && problem.code === "conflict") reload();
      throw problem;
    }
    if (onDone) return onDone(DONE[decision]);
    known.current++;
    setOvertaken(false);
    startAgain();
    reload();
  };
  const startCorrecting = () => {
    setReason("");
    action.clear();
    setTyped(Object.fromEntries(item.comparison.map((row) => [row.field, String(standing(row.field) ?? "")])));
  };
  const correct = () => {
    const figures = Object.fromEntries(Object.entries(typed!).map(([field, text]) => {
      const digits = latinDigits(text).replace(/[\s,.'’]/g, "");
      if (digits === "" && field in TOTAL_TEXT) return [field, null];
      if (!/^\d{1,9}$/.test(digits)) throw new Problem("invalid", `Enter a whole number for ${names.get(field)}.`, field);
      return [field, Number(digits)];
    }));
    return decide("correct", {
      reason, votes: Object.fromEntries(item.votes.map((row) => [row.candidateId, figures[row.candidateId]])), ...Object.fromEntries(TOTALS.map((total) => [total, figures[total]])),
    });
  };

  const row = (field: string, label: React.ReactNode) => {
    const compared = item.comparison.find((entry) => entry.field === field)!;
    const counted = item.counted && figureOf(item.counted, field);
    const differs = looking ? compared.state === "different" : compared.read !== null && compared.read !== standing(field);
    return (
      <tr key={field} className={differs ? "differs" : undefined}>
        <th scope="row">{label}</th>
        <td className="count">
          {typed ? (
            <input className="figure" inputMode="numeric" aria-label={`Correct figure: ${names.get(field)}`} value={typed[field]} aria-invalid={action.error?.field === field || undefined}
              onChange={(e) => setTyped({ ...typed, [field]: e.target.value })} />
          ) : item.counted && counted !== compared.typed ? <><s className="muted">{shown(compared.typed)}</s> {shown(counted)}</> : shown(compared.typed)}
        </td>
        {item.reading.state === "done" && (
          <td className="count">
            {compared.read === null ? <span className="muted">Not clear</span> : number(compared.read)}
            {differs && (looking
              ? <label className="check tick"><input type="checkbox" checked={seen.has(field)} aria-label={`I looked at ${names.get(field)} in the photo`}
                  onChange={(e) => setSeen((before) => new Set([...before].filter((one) => one !== field).concat(e.target.checked ? field : [])))} />Looked</label>
              : <span className="muted block">Different</span>)}
          </td>
        )}
      </tr>
    );
  };

  return (
    <>
      <div>
        <div className="title-row"><h2>{item.station.code} {item.station.name}</h2><StateTag state={item.status} /></div>
        <p className="muted">{item.station.areaPath.join(", ")}</p>
      </div>
      {overtaken && <Alert>Someone else has just decided about this result. This is how it stands now.</Alert>}
      {onDone && !mayDecide && <div className="actions"><Button kind="primary" onClick={() => onDone("")}>Next result</Button></div>}
      {item.flags.length > 0 && <Alert><strong>Warnings</strong><ul>{item.flags.map((flag) => <li key={flag}>{FLAG_TEXT[flag]}</li>)}</ul></Alert>}
      <div className="compare">
        {item.photos.length > 0 && (
          <div className="photos">{item.photos.map((photo, i) => {
            const src = `/api/tallies/${tally.id}/photos/${photo.id}`;
            return <a key={photo.id} href={src} target="_blank" rel="noreferrer"><img src={src} alt={`Photo ${i + 1} of the form. Opens at full size.`} /></a>;
          })}</div>
        )}
        <section className="card">
          <h3>{isResult ? about(item) : KIND_TEXT[item.kind]}</h3>
          {isResult && (
            <>
              {item.reading.state === "waiting" && <p className="muted" role="status">The photo is still being read. You can wait a moment, or compare the figures yourself.</p>}
              {item.reading.state === "failed" && <p className="muted">The photo could not be read automatically.</p>}
              <div className="wide">
                <table className="figures">
                  <thead><tr><th>Candidate</th><th className="count">Typed</th>{item.reading.state === "done" && <th className="count">In the photo</th>}</tr></thead>
                  <tbody>
                    {item.votes.map((vote) => row(vote.candidateId, <>{vote.name}{vote.party && <span className="muted block">{vote.party}</span>}</>))}
                    {TOTALS.map((total) => row(total, TOTAL_TEXT[total]))}
                    <tr><th scope="row">Registered voters</th><td className="count">{item.station.registeredVoters === null ? "Not given" : number(item.station.registeredVoters)}</td>{item.reading.state === "done" && <td />}</tr>
                  </tbody>
                </table>
              </div>
            </>
          )}
          {item.kind === "no_form" && <p>{about(item)}</p>}
          {item.note && <p><strong>Note:</strong> {item.note}</p>}
          <p className="muted">Received {when(item.receivedAt)}{item.sentBy && ` from ${item.sentBy.displayName}`}.
            {item.capturedAt && ` Saved on the phone ${when(item.capturedAt)}.`}
            {item.distance !== null && ` ${number(item.distance)} metres from the station.`}</p>

          {looking && isResult && (
            <>
              {different.length > 0 && <p><strong>{plural(different.length, "figure")} in the photo {different.length === 1 ? "seems" : "seem"} different.</strong> Look at each one in the photo and tick it.</p>}
              {unclear.length > 0 && (
                <label className="check"><input type="checkbox" checked={comparedByEye} onChange={(e) => setCompared(e.target.checked)} />
                  {unclear.length === item.comparison.length ? "I compared every figure with the photo" : "I compared the figures that are not clear with the photo"}</label>
              )}
            </>
          )}
          {mayDecide && typed && (
            <Form action={action} fields={["reason"]} onSubmit={correct as () => Promise<unknown>}>
              <p>Type what the form shows. Leave a total empty when it is not on the form.</p>
              <Field label="Why is this corrected?" hint="Everyone can read this reason once the results are public, so name no one." value={reason} maxLength={500} placeholder="For example, a 7 was typed as a 1" onChange={(e) => setReason(e.target.value)} error={fieldError(action, "reason")} />
              <div className="actions"><Button kind="primary" type="submit" busy={action.busy} disabled={!ready}>Save the correction</Button><Button onClick={() => { action.clear(); setTyped(undefined); }}>Cancel</Button></div>
            </Form>
          )}
          {mayDecide && !typed && (
            <>
              {action.error && <Alert>{action.error.message}</Alert>}
              <div className="actions">
                {open && <Button kind="primary" busy={action.busy} disabled={isResult && !ready} onClick={() => void action.run(() => decide("confirm"))}>{isResult ? "The figures are right" : "The report is right"}</Button>}
                {isResult && <Button onClick={startCorrecting}>Correct a figure</Button>}
                {item.status === "waiting" && <Button onClick={() => { send.clear(); setReason(""); setAsking("dispute"); }}>{"Send to a manager"}</Button>}
                {leads && <Button onClick={() => { send.clear(); setReason(""); setAsking("reject"); }}>Reject</Button>}
              </div>
            </>
          )}
          {item.mine && open && <p className="muted">You sent this, so someone else has to check it.</p>}
          {!leads && item.status === "disputed" && <p className="muted">A manager has to settle this one.</p>}
        </section>
      </div>
      {item.decisions.length > 0 && (
        <section className="card">
          <h3>What was decided</h3>
          <ol className="history">
            {item.decisions.map((decision, i) => (
              <li key={i}><strong>{HISTORY[decision.action]}</strong><span className="muted">{decision.by && ` by ${decision.by.displayName}`}, {when(decision.at)}</span>
                {decision.changes.map((change) => <span className="block" key={change.field}>{names.get(change.field)}: {shown(change.from)} became {shown(change.to)}</span>)}
                {decision.reason && <span className="block">{decision.reason}</span>}</li>
            ))}
          </ol>
        </section>
      )}
      {asking && (
        <Dialog title={asking === "reject" ? "Reject this result?" : "Leave this for a manager?"} onClose={() => setAsking(undefined)} unsaved={reason !== ""}>
          <Form action={send} fields={["reason"]} onSubmit={() => decide(asking, { reason })}>
            <p>{asking === "reject" ? "It will not count. It stays visible to the team, with your reason." : "It does not count until an owner or manager has settled it."}</p>
            <Field label="What is wrong?" autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} error={fieldError(send, "reason")} />
            <div className="actions"><Button kind={asking === "reject" ? "danger" : "primary"} type="submit" busy={send.busy}>{asking === "reject" ? "Reject" : "Send"}</Button><Button onClick={() => setAsking(undefined)}>Cancel</Button></div>
          </Form>
        </Dialog>
      )}
    </>
  );
}
