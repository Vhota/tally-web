import { useState } from "react";
import { api, type Tally, useData } from "./api";
import { when } from "./results";
import { Alert, Button, Dialog, Empty, Field, fieldError, Form, Loaded, useAction } from "./ui";

interface Report { id: string; tally: Pick<Tally, "id" | "name" | "visibility" | "suspended"> & { team: string }; reason: string; at: string }

/** For the people who run the site: what visitors reported, and the power to take a public page down. */
export function OperatorPage() {
  const { data, error, reload } = useData<{ reports: Report[]; nextCursor: number | null }>("/operator/reports?limit=100");
  const [taking, setTaking] = useState<Report>();
  const [reason, setReason] = useState("");
  const action = useAction();
  const suspend = useAction();
  const act = (work: () => Promise<unknown>) => void action.run(async () => { await work(); reload(); });
  return (
    <>
      <h1>Reports about public pages</h1>
      <p>Taking a page down hides it from the public. The team keeps its data, can go on working, and sees your reason and your name.</p>
      {action.error && <Alert>{action.error.message}</Alert>}
      <Loaded data={data} error={error}>
        {({ reports, nextCursor }) => reports.length === 0 ? <Empty title="No reports" /> : (
          <>
            <ul className="list rows">
              {reports.map((report) => (
                <li key={report.id}>
                  <span><strong>{report.tally.name}</strong> by {report.tally.team}<span className="block">{report.reason}</span><span className="muted block">{when(report.at)}{report.tally.suspended && `. Taken down: ${report.tally.suspended}`}</span></span>
                  <span className="row-actions">
                    {report.tally.visibility === "public" && !report.tally.suspended && <a className="button" href={`/results/${report.tally.id}`} target="_blank" rel="noreferrer">Look at the page</a>}
                    {report.tally.suspended
                      ? <Button busy={action.busy} onClick={() => act(() => api("POST", `/operator/tallies/${report.tally.id}/suspension`, { suspended: false }))}>Allow it again</Button>
                      : <Button onClick={() => { suspend.clear(); setReason(""); setTaking(report); }}>Take down</Button>}
                    <Button kind="quiet" busy={action.busy} onClick={() => act(() => api("DELETE", `/operator/reports/${report.id}`))}>Delete the report</Button>
                  </span>
                </li>
              ))}
            </ul>
            {nextCursor !== null && <p className="muted">These are the newest 100. Older ones appear as you delete these.</p>}
          </>
        )}
      </Loaded>
      {taking && (
        <Dialog title={`Take down ${taking.tally.name}?`} onClose={() => setTaking(undefined)}>
          <Form action={suspend} fields={["reason"]} onSubmit={async () => { await api("POST", `/operator/tallies/${taking.tally.id}/suspension`, { suspended: true, reason }); setTaking(undefined); reload(); }}>
            <Field label="Reason, for the team to read" autoFocus maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} error={fieldError(suspend, "reason")} />
            <div className="actions"><Button kind="danger" type="submit" busy={suspend.busy}>Take down</Button><Button onClick={() => setTaking(undefined)}>Cancel</Button></div>
          </Form>
        </Dialog>
      )}
    </>
  );
}
