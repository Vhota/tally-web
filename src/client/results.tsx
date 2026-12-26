import { useState } from "react";
import { Link, useParams } from "react-router";
import type { Flag } from "../shared/checks";
import { api, type CheckState, type Kind, type Role, type Submission, type Tally, useData } from "./api";
import { CheckOne } from "./check";
import { Alert, Button, Empty, Loaded, number, plural, Select, useAction } from "./ui";

export const FLAG_TEXT: Record<Flag, string> = {
  votes_do_not_add_up: "The candidates' votes do not add up to the total valid votes.",
  totals_do_not_add_up: "Valid and rejected votes do not add up to the votes cast.",
  more_votes_than_voters: "There are more votes than registered voters.",
  total_missing: "A total is missing.",
  far_from_station: "The phone was far from the station.",
  photo_reused: "The same photo was used for another station.",
  reported_again: "This form was reported more than once.",
  reports_differ: "Another report of this form says something else.",
  station_more_votes_than_voters: "Together, the forms of this station have more votes than it has registered voters.",
};
export const KIND_TEXT: Record<Kind, string> = {
  result: "Result", no_form: "No form was posted", access_refused: "Access was refused", not_opened: "The station did not open",
};
export const STATE_TEXT: Record<CheckState, string> = { waiting: "To check", verified: "Verified", repeated: "Same as a verified one", disputed: "With a manager", rejected: "Rejected" };
export const StateTag = ({ state }: { state: CheckState }) =>
  <span className={`tag ${state === "verified" ? "good" : state === "waiting" || state === "repeated" ? "" : "warn"}`}>{STATE_TEXT[state]}</span>;
export const when = (time: string) => new Date(time).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const about = (item: Submission) => [item.contest?.name, item.stream && `stream ${item.stream}`].filter(Boolean).join(", ");

export function Results({ tally, role }: { tally: Tally; role: Role }) {
  const { submissionId } = useParams();
  if (!submissionId) return <ResultList tally={tally} />;
  return (
    <>
      <nav className="crumbs"><Link to={`/tallies/${tally.id}/results`}>All results</Link></nav>
      <CheckOne key={submissionId} tally={tally} role={role} id={submissionId} />
    </>
  );
}

interface Page { submissions: Submission[]; nextCursor: number | null; progress: { stations: number; reported: number; verified: number; repeated: number; waiting: number; disputed: number } }
function ResultList({ tally }: { tally: Tally }) {
  const [flagged, setFlagged] = useState(false);
  const [state, setState] = useState<CheckState | "">("");
  const path = `/tallies/${tally.id}/submissions?${flagged ? "flagged=1&" : ""}${state && `status=${state}&`}`;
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
            <p>{number(progress.verified)} verified, {number(progress.waiting)} to check, {number(progress.disputed)} with a manager.{progress.repeated > 0 && ` ${number(progress.repeated)} more say the same as a verified one.`}</p>
            <Select label="Show" value={state} onChange={(e) => setState(e.target.value as CheckState | "")}>
              <option value="">Every result</option>
              {Object.entries(STATE_TEXT).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </Select>
            <label className="check"><input type="checkbox" checked={flagged} onChange={(e) => setFlagged(e.target.checked)} />Only show results with a warning</label>
            {action.error && <Alert>{action.error.message}</Alert>}
            {items.length === 0 ? <Empty title={state ? "Nothing here" : flagged ? "No warnings" : "No results yet"}><p>{state ? "No result matches." : flagged ? "Every result so far passed the automatic checks." : "They appear here as collectors send them."}</p></Empty> : (
              <ul className="list">
                {items.map((item) => (
                  <li key={item.id}><Link to={`/tallies/${tally.id}/results/${item.id}`}>
                    <span><strong>{item.station.code} {item.station.name}</strong>
                      <span className="muted block">{[item.kind === "result" ? "" : KIND_TEXT[item.kind], about(item), item.sentBy?.displayName, when(item.receivedAt)].filter(Boolean).join(", ")}</span></span>
                    <span className="row-actions">{item.flags.length > 0 && <span className="tag warn">{plural(item.flags.length, "warning")}</span>}<StateTag state={item.status} /></span>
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
