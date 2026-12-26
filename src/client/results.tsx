import { useState } from "react";
import { Link, useParams } from "react-router";
import type { Flag } from "../shared/checks";
import { api, type Kind, type Submission, type SubmissionDetail, type Tally, useData } from "./api";
import { Alert, Button, Empty, Loaded, number, useAction } from "./ui";

export const FLAG_TEXT: Record<Flag, string> = {
  votes_do_not_add_up: "The candidates' votes do not add up to the total valid votes.",
  totals_do_not_add_up: "Valid and rejected votes do not add up to the votes cast.",
  more_votes_than_voters: "There are more votes than registered voters.",
  total_missing: "A total is missing.",
  far_from_station: "The phone was far from the station.",
  photo_reused: "The same photo was used for another station.",
  reported_again: "This form was reported more than once.",
};
export const KIND_TEXT: Record<Kind, string> = {
  result: "Result", no_form: "No form was posted", access_refused: "Access was refused", not_opened: "The station did not open",
};
const when = (time: string) => new Date(time).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const about = (item: Submission) => [item.contest?.name, item.stream && `stream ${item.stream}`].filter(Boolean).join(", ");

export function Results({ tally }: { tally: Tally }) {
  const { submissionId } = useParams();
  return submissionId ? <Result tally={tally} id={submissionId} /> : <ResultList tally={tally} />;
}

interface Page { submissions: Submission[]; nextCursor: number | null; progress: { stations: number; reported: number } }
function ResultList({ tally }: { tally: Tally }) {
  const [flagged, setFlagged] = useState(false);
  const path = `/tallies/${tally.id}/submissions?${flagged ? "flagged=1&" : ""}`;
  const { data, error, reload } = useData<Page>(path);
  // Later pages belong to one first page. They are dropped when that is loaded again.
  const [more, setMore] = useState<{ after?: Page; items: Submission[]; next: number | null }>({ items: [], next: null });
  const extra = data && more.after === data ? more : { items: [], next: data?.nextCursor ?? null };
  const action = useAction();
  const loadMore = () => void action.run(async () => {
    const page = await api<Page>("GET", `${path}cursor=${extra.next}`);
    setMore({ after: data, items: [...extra.items, ...page.submissions], next: page.nextCursor });
  });
  return (
    <Loaded data={data} error={error}>
      {({ submissions, progress }) => {
        const items = [...submissions, ...extra.items];
        return (
          <>
            <div className="title-row"><h2>{number(progress.reported)} of {number(progress.stations)} stations reported</h2><Button onClick={reload}>Refresh</Button></div>
            <label className="check"><input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} />Only show results with a warning</label>
            {action.error && <Alert>{action.error.message}</Alert>}
            {items.length === 0 ? <Empty title={flagged ? "No warnings" : "No results yet"}><p>{flagged ? "Every result so far passed the automatic checks." : "They appear here as collectors send them."}</p></Empty> : (
              <ul className="list">
                {items.map((item) => (
                  <li key={item.id}><Link to={`/tallies/${tally.id}/results/${item.id}`}>
                    <span><strong>{item.station.code} {item.station.name}</strong>
                      <span className="muted block">{[item.kind === "result" ? "" : KIND_TEXT[item.kind], about(item), item.sentBy?.displayName, when(item.receivedAt)].filter(Boolean).join(", ")}</span></span>
                    {item.flags.length ? <span className="tag warn">{item.flags.length === 1 ? "1 warning" : `${item.flags.length} warnings`}</span> : <span className="tag">No warnings</span>}
                  </Link></li>
                ))}
              </ul>
            )}
            {extra.next !== null && <div className="actions"><Button busy={action.busy} onClick={loadMore}>Show more</Button></div>}
          </>
        );
      }}
    </Loaded>
  );
}

function Result({ tally, id }: { tally: Tally; id: string }) {
  const { data, error } = useData<{ submission: SubmissionDetail }>(`/tallies/${tally.id}/submissions/${id}`);
  const shown = (value: number | null) => (value === null ? "Not on the form" : number(value));
  return (
    <>
      <nav className="crumbs"><Link to={`/tallies/${tally.id}/results`}>All results</Link></nav>
      <Loaded data={data} error={error}>
        {({ submission: item }) => (
          <>
            <div><h2>{item.station.code} {item.station.name}</h2><p className="muted">{item.station.areaPath.join(", ")}</p></div>
            {item.flags.length > 0 && <Alert><strong>Warnings</strong><ul>{item.flags.map((flag) => <li key={flag}>{FLAG_TEXT[flag]}</li>)}</ul></Alert>}
            <div className="compare">
              {item.photos.length > 0 && (
                <div className="photos">{item.photos.map((photo, i) => {
                  const src = `/api/tallies/${tally.id}/photos/${photo.id}`;
                  return <a key={photo.id} href={src} target="_blank" rel="noreferrer"><img src={src} alt={`Photo ${i + 1} of the form. Opens at full size.`} /></a>;
                })}</div>
              )}
              <section className="card">
                <h3>{item.kind === "result" ? about(item) : KIND_TEXT[item.kind]}</h3>
                {item.kind === "result" && (
                  <table>
                    <thead><tr><th>Candidate</th><th className="count">Votes</th></tr></thead>
                    <tbody>
                      {item.votes.map((row) => <tr key={row.candidateId}><td>{row.name}{row.party && <span className="muted block">{row.party}</span>}</td><td className="count">{number(row.votes)}</td></tr>)}
                      <tr><th scope="row">Valid votes</th><td className="count">{shown(item.valid)}</td></tr>
                      <tr><th scope="row">Rejected votes</th><td className="count">{shown(item.rejected)}</td></tr>
                      <tr><th scope="row">Votes cast</th><td className="count">{shown(item.cast)}</td></tr>
                      <tr><th scope="row">Registered voters</th><td className="count">{item.station.registeredVoters === null ? "Not given" : number(item.station.registeredVoters)}</td></tr>
                    </tbody>
                  </table>
                )}
                {item.kind === "no_form" && <p>{about(item)}</p>}
                {item.note && <p><strong>Note:</strong> {item.note}</p>}
                <p className="muted">Received {when(item.receivedAt)}{item.sentBy && ` from ${item.sentBy.displayName}`}.
                  {item.capturedAt && ` Saved on the phone ${when(item.capturedAt)}.`}
                  {item.distance !== null && ` ${number(item.distance)} metres from the station.`}</p>
              </section>
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}
