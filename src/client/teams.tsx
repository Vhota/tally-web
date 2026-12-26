import { useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router";
import { renderSVG } from "uqr";
import { ROLE_HELP } from "./account";
import { Activity } from "./activity";
import { api, type Invitation, type Member, type Role, type Tally, type Team, useData, useSession } from "./api";
import { Alert, Button, Confirm, CopyButton, countryName, Dialog, Empty, Field, fieldError, Form, Loaded, plural, Select, showDate, useAction } from "./ui";

export function Home() {
  const { session, refresh } = useSession();
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const action = useAction();
  const create = async () => {
    const { team } = await api<{ team: Team }>("POST", "/teams", { name });
    await refresh();
    navigate(`/teams/${team.id}`);
  };
  const none = session.teams.length === 0;
  return (
    <>
      <div className="title-row"><h1>Your teams</h1>{!none && <Button kind="primary" onClick={() => setOpen(true)}>New team</Button>}</div>
      {none && (
        <Empty title="Start a team, or join one">
          <p>A team runs its own count: it sets up the polling stations and invites the people who collect and check results. To join an existing team, open the link they sent you.</p>
          <Button kind="primary" onClick={() => setOpen(true)}>Create a team</Button>
        </Empty>
      )}
      <ul className="list">
        {session.teams.map((team) => (
          <li key={team.id}><Link to={`/teams/${team.id}`}><strong>{team.name}</strong><span className="tag">{team.role}</span></Link></li>
        ))}
      </ul>
      {open && (
        <Dialog title="Create a team" onClose={() => setOpen(false)}>
          <Form action={action} onSubmit={create} fields={["name"]}>
            <Field label="Team name" autoFocus required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} error={fieldError(action, "name")}
              hint="People you invite will see this name." />
            <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Create team</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
          </Form>
        </Dialog>
      )}
    </>
  );
}

export function TeamPage() {
  const { teamId, tab } = useParams();
  const { data, error, reload } = useData<{ team: Team; tallies: Tally[] }>(`/teams/${teamId}`);
  return (
    <Loaded data={data} error={error}>
      {({ team, tallies }) => {
        const leads = team.role === "owner" || team.role === "manager";
        return (
          <>
            <nav className="crumbs"><Link to="/">Your teams</Link></nav>
            <div className="title-row"><h1>{team.name}</h1><span className="tag">{team.role}</span></div>
            <nav className="tabs" aria-label="Team">
              <NavLink end to={`/teams/${team.id}`}>Tallies</NavLink>
              {leads && <NavLink to={`/teams/${team.id}/people`}>People</NavLink>}
              {leads && <NavLink to={`/teams/${team.id}/activity`}>Activity</NavLink>}
              <NavLink to={`/teams/${team.id}/settings`}>Settings</NavLink>
            </nav>
            {tab === "people" && leads ? <People team={team} /> : tab === "activity" && leads ? <Activity team={team} tallies={tallies} /> : tab === "settings" ? <Settings key={team.id} team={team} onSaved={reload} /> : <Tallies team={team} tallies={tallies} />}
          </>
        );
      }}
    </Loaded>
  );
}

function Tallies({ team, tallies }: { team: Team; tallies: Tally[] }) {
  const add = team.role === "owner" && <Link className="button primary" to={`/teams/${team.id}/new-tally`}>New tally</Link>;
  if (!tallies.length) {
    return (
      <Empty title="No tallies yet">
        <p>{team.role === "owner" ? "A tally is one count of one election, with its own polling stations and contests." : "An owner of this team has not created a tally yet."}</p>
        {add}
      </Empty>
    );
  }
  return (
    <>
      {add && <div className="actions">{add}</div>}
      <ul className="list">
        {tallies.map((tally) => (
          <li key={tally.id}>
            <Link to={`/tallies/${tally.id}`}>
              <span><strong>{tally.name}</strong><span className="muted block">{countryName(tally.country)}, {showDate(tally.electionDate)}</span></span>
              <span className="muted">{plural(tally.stationCount, "station")}{team.role === "collector" && " for you"}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function People({ team }: { team: Team }) {
  const { session, refresh } = useSession();
  const navigate = useNavigate();
  const members = useData<{ members: Member[] }>(`/teams/${team.id}/members`);
  const links = useData<{ invitations: Invitation[] }>(`/teams/${team.id}/invitations`);
  const [inviting, setInviting] = useState(false);
  const [removing, setRemoving] = useState<Member>();
  const [cutOff, setCutOff] = useState<Member>();
  const action = useAction();
  const removal = useAction();
  const reload = () => {
    members.reload();
    links.reload();
  };
  const setRole = (member: Member, role: string) => void action.run(async () => {
    await api("PATCH", `/teams/${team.id}/members/${member.userId}`, { role });
    if (member.userId === session.user.id) location.reload();
    reload();
  });
  const remove = async () => {
    await api("DELETE", `/teams/${team.id}/members/${removing!.userId}`);
    if (removing!.userId === session.user.id) {
      await refresh();
      return navigate("/");
    }
    setRemoving(undefined);
    reload();
  };
  const mayRemove = (member: Member) => member.userId !== session.user.id && (team.role === "owner" || member.role === "collector" || member.role === "checker");
  return (
    <>
      <div className="actions"><Button kind="primary" onClick={() => setInviting(true)}>Invite people</Button></div>
      {action.error && <Alert>{action.error.message}</Alert>}
      <Loaded data={members.data} error={members.error}>
        {({ members }) => (
          <ul className="list rows">
            {members.map((member) => (
              <li key={member.userId}>
                <span><strong>{member.displayName}</strong>{member.userId === session.user.id && " (you)"}<span className="muted block">{member.username}</span></span>
                <span className="row-actions">
                  {team.role === "owner" ? (
                    <select aria-label={`Role of ${member.displayName}`} value={member.role} disabled={action.busy} onChange={(e) => setRole(member, e.target.value)}>
                      {Object.keys(ROLE_HELP).map((role) => <option key={role}>{role}</option>)}
                    </select>
                  ) : <span className="tag">{member.role}</span>}
                  {mayRemove(member) && <Button kind="quiet" onClick={() => { removal.clear(); setCutOff(member); }} aria-label={`Sign out ${member.displayName}`}>Sign out</Button>}
                  {mayRemove(member) && <Button kind="quiet" onClick={() => { removal.clear(); setRemoving(member); }} aria-label={`Remove ${member.displayName}`}>Remove</Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Loaded>
      <Loaded data={links.data} error={links.error}>
        {({ invitations }) => invitations.length > 0 && (
          <>
            <h2>Open invitation links</h2>
            <ul className="list rows">
              {invitations.map((link) => (
                <li key={link.id}>
                  <span><strong>For a {link.role}</strong><span className="muted block">Used {link.uses} of {link.maxUses}. Works until {new Date(link.expiresAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.</span></span>
                  <Button kind="quiet" onClick={() => void action.run(async () => { await api("DELETE", `/teams/${team.id}/invitations/${link.id}`); links.reload(); })}>Cancel link</Button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Loaded>
      {inviting && <Invite team={team} onClose={() => { setInviting(false); links.reload(); }} />}
      {cutOff && (
        <Confirm title={`Sign out ${cutOff.displayName}?`} action={removal} label="Sign out" onClose={() => setCutOff(undefined)}
          onConfirm={async () => { await api("POST", `/teams/${team.id}/members/${cutOff.userId}/sign-out`); setCutOff(undefined); }}>
          <p>Use this when their phone is lost or taken. Every device they use is signed out at once. They stay in the team and can sign in again with their password.</p>
        </Confirm>
      )}
      {removing && (
        <Confirm title={`Remove ${removing.displayName}?`} action={removal} label="Remove" onConfirm={remove} onClose={() => setRemoving(undefined)}>
          <p>They lose access at once, and their station assignments are cleared. Every open invitation link for this team also stops working, in case they kept one.</p>
        </Confirm>
      )}
    </>
  );
}

function Invite({ team, onClose }: { team: Team; onClose: () => void }) {
  const [role, setRole] = useState<Role>("collector");
  const [maxUses, setMaxUses] = useState("1");
  const [hours, setHours] = useState("72");
  const [link, setLink] = useState("");
  const action = useAction();
  const roles: Role[] = team.role === "owner" ? ["collector", "checker", "manager"] : ["collector", "checker"];
  const create = async () => {
    const { token } = await api("POST", `/teams/${team.id}/invitations`, { role, maxUses: Number(maxUses), expiresInHours: Number(hours) });
    setLink(`${location.origin}/join#${token}`);
  };
  if (link) {
    return (
      <Dialog title="Share this link" onClose={onClose}>
        <p>Anyone who opens it can join as a {role}, so send it only to the people it is for. You cannot see it again after closing this.</p>
        <img className="qr" alt="QR code for the invitation link" src={`data:image/svg+xml,${encodeURIComponent(renderSVG(link))}`} />
        <input readOnly aria-label="Invitation link" value={link} onFocus={(e) => e.target.select()} />
        <div className="actions"><CopyButton text={link} label="Copy link" /><Button onClick={onClose}>Done</Button></div>
      </Dialog>
    );
  }
  return (
    <Dialog title="Invite people" onClose={onClose}>
      <Form action={action} onSubmit={create} fields={["maxUses"]}>
        <Select label="Role" hint={ROLE_HELP[role]} value={role} onChange={(e) => setRole(e.target.value as Role)}>{roles.map((r) => <option key={r}>{r}</option>)}</Select>
        <Field label="How many people can use the link" type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} error={fieldError(action, "maxUses")} />
        <Select label="Works for" value={hours} onChange={(e) => setHours(e.target.value)}>
          <option value="1">1 hour</option><option value="24">1 day</option><option value="72">3 days</option><option value="168">1 week</option><option value="720">30 days</option>
        </Select>
        <div className="actions"><Button kind="primary" type="submit" busy={action.busy}>Create link</Button><Button onClick={onClose}>Cancel</Button></div>
      </Form>
    </Dialog>
  );
}

function Settings({ team, onSaved }: { team: Team; onSaved: () => void }) {
  const { session, refresh } = useSession();
  const navigate = useNavigate();
  const [name, setName] = useState(team.name);
  const [leaving, setLeaving] = useState(false);
  const rename = useAction();
  const leave = useAction();
  return (
    <>
      {team.role === "owner" && (
        <section className="card">
          <Form action={rename} onSubmit={async () => { await api("PATCH", `/teams/${team.id}`, { name }); await refresh(); onSaved(); }} fields={["name"]}>
            <Field label="Team name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} error={fieldError(rename, "name")} />
            <Button type="submit" kind="primary" busy={rename.busy} disabled={name === team.name}>Save</Button>
          </Form>
        </section>
      )}
      <section className="card">
        <h2>Leave this team</h2>
        <p>You will need a new invitation to come back.</p>
        <Button onClick={() => { leave.clear(); setLeaving(true); }}>Leave team</Button>
      </section>
      {leaving && (
        <Confirm title={`Leave ${team.name}?`} action={leave} label="Leave team" onClose={() => setLeaving(false)}
          onConfirm={async () => { await api("DELETE", `/teams/${team.id}/members/${session.user.id}`); await refresh(); navigate("/"); }}>
          <p>You lose access to its tallies at once, and any stations assigned to you are cleared.</p>
        </Confirm>
      )}
    </>
  );
}
