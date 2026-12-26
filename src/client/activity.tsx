import { useState } from "react";
import { api, type Tally, type Team, useData } from "./api";
import { KIND_TEXT, when } from "./results";
import { Alert, Button, Empty, Loaded, plural, Select, useAction } from "./ui";

interface Entry { position: number | null; at: string; by: { id: string; displayName: string }; person: string | null; tallyId: string | null; action: string; detail: any }
interface Page { entries: Entry[]; nextCursor: number | null }

const DECIDED: Record<string, string> = { confirm: "confirmed a result", correct: "corrected a result", dispute: "sent a result to a manager", reject: "rejected a result" };
/** What someone did, in words. */
function describe({ action, detail, by, person: who }: Entry): string {
  const self = detail.userId === by.id;
  switch (action) {
    case "team.create": return `created the team ${detail.name}`;
    case "team.rename": return `renamed the team to ${detail.name}`;
    case "member.join": return `joined as a ${detail.role}`;
    case "member.role": return `changed ${self ? "their own role" : who} from ${detail.from} to ${detail.to}`;
    case "member.remove": return self ? "left the team" : `removed ${who}`;
    case "member.sign_out": return `signed out ${self ? "their own devices" : who}`;
    case "invitation.create": return `made an invitation link for ${plural(detail.maxUses, detail.role)}`;
    case "invitation.cancel": return "cancelled an invitation link";
    case "tally.create": return `created the tally ${detail.name}`;
    case "tally.edit": return `changed the details of the tally ${detail.name}`;
    case "tally.delete": return `deleted the tally ${detail.name}`;
    case "tally.status": return `moved the tally from ${detail.from} to ${detail.to}`;
    case "tally.visibility": return detail.visibility === "public" ? "published the results" : "made the results private";
    case "tally.suspend": return detail.suspended ? `took the public page down: ${detail.reason}` : "allowed the public page again";
    case "template.publish": return `shared the station list ${detail.name}`;
    case "template.delete": return `stopped sharing the station list ${detail.name}`;
    case "stations.import": return `uploaded ${plural(detail.stations, "station")}`;
    case "contest.create": return `added the contest ${detail.name}`;
    case "contest.edit": return `changed the contest ${detail.name}`;
    case "contest.delete": return "deleted a contest";
    case "assignment.add": return `assigned ${plural(detail.count, "station")} to ${who}`;
    case "assignment.remove": return `took ${plural(detail.count, "station")} away from ${who}`;
    case "submission.receive": return detail.kind === "result" ? "sent a result" : `sent a report: ${KIND_TEXT[detail.kind as keyof typeof KIND_TEXT].toLowerCase()}`;
    case "submission.decide": return DECIDED[detail.decision] ?? action;
    case "submission.photos": return detail.shown ? "let everyone see the photos of a result" : "hid the photos of a result from the public";
    case "official.upload": return `uploaded official results from ${detail.source}`;
    case "official.visibility": return detail.public ? "made the comparison with the official results public" : "made the comparison with the official results private";
    default: return action;
  }
}

export function Activity({ team, tallies }: { team: Team; tallies: Tally[] }) {
  const [tallyId, setTallyId] = useState("");
  const path = `/teams/${team.id}/log?${tallyId && `tallyId=${tallyId}&`}`;
  const { data, error, reload } = useData<Page>(path);
  const [more, setMore] = useState<{ after?: Page; entries: Entry[]; next: number | null }>({ entries: [], next: null });
  const extra = data && more.after === data ? more : { entries: [], next: data?.nextCursor ?? null };
  const [checked, setChecked] = useState<{ ok: boolean; entries: number; lastHash: string; brokenAt: number | null }>();
  const action = useAction();
  const check = useAction();
  const tallyName = (id: string) => tallies.find((tally) => tally.id === id)?.name ?? "a deleted tally";
  const loadMore = () => void action.run(async () => {
    const page = await api<Page>("GET", `${path}cursor=${extra.next}`);
    setMore({ after: data, entries: [...extra.entries, ...page.entries], next: page.nextCursor });
  });
  return (
    <>
      <div className="title-row"><h2>Activity</h2><span className="actions">
        <Button busy={check.busy} onClick={() => void check.run(async () => setChecked(await api("GET", `/teams/${team.id}/log/check`)))}>Check the log</Button>
        <Button onClick={reload}>Refresh</Button></span></div>
      <p>Everything that changes this team or its tallies is noted here, and nobody can change or delete it. Each entry is linked to the one before.</p>
      {check.error && <Alert>{check.error.message}</Alert>}
      {checked && (checked.ok
        ? <Alert tone="good">The log is complete: {plural(checked.entries, "entry", "entries")}. To notice later if it was ever replaced, keep this code somewhere else: <span className="hash">{checked.lastHash}</span></Alert>
        : <Alert>The log was altered. Entry {checked.brokenAt} does not fit the ones before it.</Alert>)}
      {tallies.length > 0 && (
        <Select label="Show" value={tallyId} onChange={(e) => setTallyId(e.target.value)}>
          <option value="">Everything</option>
          {tallies.map((tally) => <option key={tally.id} value={tally.id}>{tally.name}</option>)}
        </Select>
      )}
      {action.error && <Alert>{action.error.message}</Alert>}
      <Loaded data={data} error={error}>
        {({ entries }) => entries.length === 0 ? <Empty title="Nothing yet" /> : (
          <ul className="list rows">
            {[...entries, ...extra.entries].map((entry, i) => (
              <li key={i}><span><strong>{entry.by.displayName}</strong> {describe(entry)}
                <span className="muted block">{[entry.tallyId && !tallyId && !entry.action.startsWith("tally.") && tallyName(entry.tallyId), when(entry.at)].filter(Boolean).join(", ")}</span></span></li>
            ))}
          </ul>
        )}
      </Loaded>
      {extra.next !== null && <div className="actions"><Button busy={action.busy} onClick={loadMore}>Show more</Button></div>}
    </>
  );
}
