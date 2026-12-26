import { type ClipboardEvent, useId, useState } from "react";
import { api, type Area, type Contest, type Tally, useData } from "./api";
import { AreaPicker } from "./tally";
import { Alert, Button, Confirm, Dialog, Empty, Field, fieldError, Form, Loaded, useAction } from "./ui";

export function Contests({ tally, canEdit }: { tally: Tally; canEdit: boolean }) {
  const { data, error, reload } = useData<{ contests: Contest[] }>(`/tallies/${tally.id}/contests`);
  const [editing, setEditing] = useState<Contest | "new">();
  const [deleting, setDeleting] = useState<Contest>();
  const remove = useAction();
  return (
    <Loaded data={data} error={error}>
      {({ contests }) => (
        <>
          {contests.length === 0 ? (
            <Empty title="No contests yet">
              <p>{canEdit ? "A contest is one race on the ballot, such as President or a parliamentary seat, with its candidates." : "A manager has not added them yet."}</p>
              {canEdit && <Button kind="primary" onClick={() => setEditing("new")}>Add a contest</Button>}
            </Empty>
          ) : canEdit && <div className="actions"><Button kind="primary" onClick={() => setEditing("new")}>Add a contest</Button></div>}
          {contests.map((contest) => (
            <section className="card" key={contest.id}>
              <div><h2>{contest.name}</h2><p className="muted">{contest.areaName === null ? "At every station" : `Only in ${contest.areaName}`}</p></div>
              <ol>{contest.candidates.map((c) => <li key={c.id}>{c.name}{c.party && <span className="muted">, {c.party}</span>}</li>)}</ol>
              {canEdit && <div className="actions"><Button aria-label={`Edit ${contest.name}`} onClick={() => setEditing(contest)}>Edit</Button>
                <Button kind="quiet" aria-label={`Delete ${contest.name}`} onClick={() => { remove.clear(); setDeleting(contest); }}>Delete</Button></div>}
            </section>
          ))}
          {editing && <Editor tally={tally} contest={editing === "new" ? undefined : editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); reload(); }} />}
          {deleting && (
            <Confirm title={`Delete ${deleting.name}?`} action={remove} label="Delete contest" onClose={() => setDeleting(undefined)}
              onConfirm={async () => { await api("DELETE", `/tallies/${tally.id}/contests/${deleting.id}`); setDeleting(undefined); reload(); }}>
              <p>Its candidates are deleted too.</p>
            </Confirm>
          )}
        </>
      )}
    </Loaded>
  );
}

interface Entry { key: number; name: string; party: string }
let nextKey = 0;
const entry = (name = "", party = ""): Entry => ({ key: nextKey++, name, party });

/** One row for each candidate. A list copied from a spreadsheet can be pasted into any name. */
function CandidateList({ entries, onChange, error }: { entries: Entry[]; onChange: (entries: Entry[]) => void; error?: string }) {
  const id = useId();
  const edit = (key: number, change: Partial<Entry>) => onChange(entries.map((e) => (e.key === key ? { ...e, ...change } : e)));
  const paste = (event: ClipboardEvent, at: number) => {
    const text = event.clipboardData.getData("text");
    if (!/[\n\t]/.test(text.trim())) return;
    event.preventDefault();
    const pasted = text.split(/\r?\n/).filter((line) => line.trim()).map((line) => entry(...(line.split("\t").slice(0, 2).map((cell) => cell.trim()) as [string, string?])));
    const target = entries[at]!;
    onChange([...entries.slice(0, at), ...(target.name || target.party ? [target] : []), ...pasted, ...entries.slice(at + 1)]);
  };
  return (
    <fieldset aria-describedby={error ? `${id}h ${id}e` : `${id}h`}>
      <legend>Candidates</legend>
      <p className="hint" id={`${id}h`}>Use the order on the results form. You can paste names and parties from two spreadsheet columns.</p>
      <ol className="candidates">
        {entries.map((e, i) => (
          <li key={e.key}>
            <input aria-label={`Candidate ${i + 1} name`} placeholder="Name" maxLength={120} value={e.name} aria-invalid={error && i === 0 ? true : undefined}
              aria-describedby={error ? `${id}e` : undefined} onPaste={(event) => paste(event, i)} onChange={(event) => edit(e.key, { name: event.target.value })} />
            <input aria-label={`Candidate ${i + 1} party`} placeholder="Party (optional)" maxLength={120} value={e.party} onChange={(event) => edit(e.key, { party: event.target.value })} />
            <Button kind="quiet" aria-label={`Remove candidate ${i + 1}`} disabled={entries.length === 1} onClick={() => onChange(entries.filter((other) => other.key !== e.key))}>Remove</Button>
          </li>
        ))}
      </ol>
      {error && <p className="field-error" id={`${id}e`}>{error}</p>}
      <Button disabled={entries.length >= 200} onClick={() => onChange([...entries, entry()])}>Add a candidate</Button>
    </fieldset>
  );
}

function Editor({ tally, contest, onClose, onSaved }: { tally: Tally; contest?: Contest; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(contest?.name ?? "");
  const [entries, setEntries] = useState<Entry[]>(() => contest?.candidates.map((c) => entry(c.name, c.party ?? "")) ?? [entry(), entry()]);
  const [unsaved, setUnsaved] = useState(false);
  const [everywhere, setEverywhere] = useState(!contest || contest.areaId === null);
  const [moving, setMoving] = useState(!contest || contest.areaId === null);
  const [path, setPath] = useState<Area[]>([]);
  const [needArea, setNeedArea] = useState(false);
  const action = useAction();
  const save = async () => {
    const areaId = everywhere ? null : moving ? path.at(-1)?.id : contest!.areaId;
    setNeedArea(areaId === undefined);
    if (areaId === undefined) return;
    const body = { name, areaId, candidates: entries.filter((e) => e.name.trim() || e.party.trim()).map((e) => ({ name: e.name, party: e.party.trim() || null })) };
    await (contest ? api("PUT", `/tallies/${tally.id}/contests/${contest.id}`, body) : api("POST", `/tallies/${tally.id}/contests`, body));
    onSaved();
  };
  return (
    <Dialog title={contest ? "Edit contest" : "Add a contest"} onClose={onClose} unsaved={unsaved}>
      <Form action={action} onSubmit={save} fields={["name", "candidates"]}>
        <Field label="Name" placeholder="President" value={name} maxLength={120} onChange={(e) => { setName(e.target.value); setUnsaved(true); }} error={fieldError(action, "name")} />
        <CandidateList entries={entries} onChange={(next) => { setEntries(next); setUnsaved(true); }} error={fieldError(action, "candidates")} />
        <fieldset>
          <legend>Where it is held</legend>
          <label className="check"><input type="radio" name="where" checked={everywhere} onChange={() => setEverywhere(true)} /> At every station</label>
          <label className="check"><input type="radio" name="where" checked={!everywhere} disabled={!tally.stationCount} onChange={() => setEverywhere(false)} />
            {tally.stationCount ? "Only in one area" : "Only in one area (add the stations first)"}</label>
          {!everywhere && (moving ? <AreaPicker tally={tally} value={path} onChange={setPath} /> : <p>{contest!.areaName} <Button kind="quiet" onClick={() => setMoving(true)}>Change</Button></p>)}
          {!everywhere && needArea && <Alert>Choose the area.</Alert>}
        </fieldset>
        <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Save contest</Button><Button onClick={onClose}>Cancel</Button></div>
      </Form>
    </Dialog>
  );
}
