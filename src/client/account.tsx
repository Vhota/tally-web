import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useOutbox } from "./outbox";
import { store } from "./store";
import { api, Problem, type Role, type Team, type User, useSession } from "./api";
import { Alert, Button, CopyButton, Field, fieldError, Form, plural, useAction } from "./ui";

/** The code is shown once, so the person has to say they kept it before moving on. */
function RecoveryCode({ code, onDone }: { code: string; onDone: () => void }) {
  const [kept, setKept] = useState(false);
  return (
    <section className="card">
      <h1>Save your recovery code</h1>
      <p>This code is the only way back in if you forget your password. We do not have your email address, and we cannot show the code again.</p>
      <p className="code">{code}</p>
      <CopyButton text={code} label="Copy code" />
      <label className="check"><input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} /> I have saved the code somewhere safe</label>
      <Button kind="primary" disabled={!kept} onClick={onDone}>Continue</Button>
    </section>
  );
}

export function SignIn({ invited }: { invited?: { teamName: string; role: Role } }) {
  const { refresh } = useSession();
  const [mode, setMode] = useState<"in" | "new" | "recover">(invited ? "new" : "in");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [recovery, setRecovery] = useState("");
  const [code, setCode] = useState("");
  const action = useAction();
  const go = (next: typeof mode) => {
    setMode(next);
    setPassword("");
    action.clear();
  };
  if (code) return <div className="narrow"><RecoveryCode code={code} onDone={() => void refresh()} /></div>;

  const submit = async () => {
    if (mode === "in") {
      await api<{ user: User }>("POST", "/auth/login", { username, password });
      await refresh();
    } else {
      const { recoveryCode } = await (mode === "new"
        ? api("POST", "/auth/register", { username, displayName, password })
        : api("POST", "/auth/recover", { username, recoveryCode: recovery, newPassword: password }));
      setCode(recoveryCode);
    }
  };
  const title = { in: "Sign in", new: "Create an account", recover: "Reset your password" }[mode];
  return (
    <div className="narrow">
      {invited ? (
        <p className="lead"><strong>{invited.teamName}</strong> invited you to join as a {invited.role}.</p>
      ) : (
        <p className="lead">Count an election together, station by station.</p>
      )}
      <section className="card">
        <h1>{title}</h1>
        <Form key={mode} action={action} onSubmit={submit} fields={["username", "displayName", "password", "newPassword"]}>
          <Field label="Username" autoComplete="username" autoCapitalize="none" spellCheck={false} required value={username}
            hint={mode === "new" ? "It does not need to be your real name." : undefined}
            onChange={(e) => setUsername(e.target.value)} error={fieldError(action, "username")} />
          {mode === "new" && (
            <Field label="Name your team will see" autoComplete="off" required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          )}
          {mode === "recover" && (
            <Field label="Recovery code" autoComplete="off" autoCapitalize="characters" spellCheck={false} required value={recovery} onChange={(e) => setRecovery(e.target.value)} />
          )}
          <Field label={mode === "recover" ? "New password" : "Password"} type="password" required value={password}
            autoComplete={mode === "in" ? "current-password" : "new-password"}
            hint={mode === "in" ? undefined : "At least 12 characters. A few unrelated words work well."}
            onChange={(e) => setPassword(e.target.value)} error={fieldError(action, "password") ?? fieldError(action, "newPassword")} />
          <Button kind="primary" type="submit" busy={action.busy}>{title}</Button>
        </Form>
        <div className="switch">
          {mode !== "in" && <Button kind="quiet" onClick={() => go("in")}>I already have an account</Button>}
          {mode !== "new" && <Button kind="quiet" onClick={() => go("new")}>Create an account</Button>}
          {mode === "in" && <Button kind="quiet" onClick={() => go("recover")}>I forgot my password</Button>}
        </div>
      </section>
    </div>
  );
}

export function Join({ signedIn }: { signedIn: boolean }) {
  // The token sits after the #, which browsers never send to a server.
  const token = useLocation().hash.slice(1);
  const navigate = useNavigate();
  const { session, refresh } = useSession();
  const [invited, setInvited] = useState<{ teamName: string; role: Role }>();
  const [failed, setFailed] = useState<Problem>();
  const action = useAction();
  useEffect(() => {
    setFailed(undefined);
    api("POST", "/invitations/preview", { token }).then(setInvited, setFailed);
  }, [token]);

  if (failed) {
    return <section className="narrow"><h1>This link does not work</h1><Alert>{failed.message}</Alert><p>Ask your team for a new link, or go to <Link to="/">your teams</Link>.</p></section>;
  }
  if (!invited) return <p role="status">Loading…</p>;
  if (!signedIn) return <SignIn invited={invited} />;
  const join = async () => {
    const { team } = await api<{ team: Team }>("POST", "/invitations/accept", { token });
    await refresh();
    navigate(`/teams/${team.id}`, { replace: true });
  };
  return (
    <section className="narrow card">
      <h1>Join {invited.teamName}</h1>
      {action.error && <Alert>{action.error.message}</Alert>}
      <p>You will join as a <strong>{invited.role}</strong>. {ROLE_HELP[invited.role]}</p>
      <p>The team's owners and managers will see your username, <strong>{session.user.username}</strong>, and your name, <strong>{session.user.displayName}</strong>.</p>
      <Button kind="primary" busy={action.busy} onClick={() => void action.run(join)}>Join team</Button>
    </section>
  );
}

export const ROLE_HELP: Record<Role, string> = {
  owner: "Owners control the team, its people and its tallies.",
  manager: "Managers set up polling stations, invite people and assign stations.",
  collector: "Collectors send in results from the stations assigned to them.",
  checker: "Checkers compare results with the photo of the form.",
};

export function Account() {
  const { session, refresh } = useSession();
  const waiting = useOutbox().items.filter((item) => item.userId === session.user.id).length;
  const [currentPassword, setCurrent] = useState("");
  const [newPassword, setNew] = useState("");
  const [changed, setChanged] = useState(false);
  const [confirmed, setConfirmed] = useState("");
  const [code, setCode] = useState("");
  const password = useAction();
  const recovery = useAction();
  const out = useAction();
  const change = async () => {
    setChanged(false);
    await api("POST", "/auth/password", { currentPassword, newPassword });
    setCurrent("");
    setNew("");
    setChanged(true);
  };
  const signOut = (path: string) => void out.run(async () => {
    try {
      await api("POST", path);
    } catch (error) {
      if (!(error instanceof Problem) || error.code !== "offline") throw error;
      await store.clear("pages").catch(() => {});
      throw new Problem("offline", "There is no connection, so you are still signed in. The team and station details kept on this phone were deleted. Sign out again when you have a connection.");
    }
    await store.clear("pages").catch(() => {});
    await refresh();
  });
  if (code) return <div className="narrow"><RecoveryCode code={code} onDone={() => setCode("")} /></div>;
  const renew = async () => {
    const result = await api("POST", "/auth/recovery-code", { password: confirmed });
    setConfirmed("");
    setCode(result.recoveryCode);
  };
  return (
    <div className="narrow">
      <h1>Your account</h1>
      <section className="card">
        <dl><dt>Username</dt><dd>{session.user.username}</dd><dt>Name your team sees</dt><dd>{session.user.displayName}</dd><dt>Account id</dt><dd>{session.user.id}</dd></dl>
        {session.operator && <Link to="/operator">Reports about public pages</Link>}
        {waiting > 0 && <Alert tone="note">{plural(waiting, "result")} on this phone {waiting === 1 ? "has" : "have"} not been sent. If you sign out, {waiting === 1 ? "it stays" : "they stay"} here until you sign in again.</Alert>}
        {out.error && <Alert>{out.error.message}</Alert>}
        <div className="actions">
          <Button busy={out.busy} onClick={() => signOut("/auth/logout")}>Sign out</Button>
          <Button busy={out.busy} onClick={() => signOut("/auth/logout-all")}>Sign out on every device</Button>
        </div>
      </section>
      <section className="card">
        <h2>Change your password</h2>
        {changed && <Alert tone="good">Password changed. Your other devices are signed out.</Alert>}
        <Form action={password} onSubmit={change} fields={["newPassword"]}>
          <Field label="Current password" type="password" autoComplete="current-password" required value={currentPassword} onChange={(e) => setCurrent(e.target.value)} />
          <Field label="New password" type="password" autoComplete="new-password" required hint="At least 12 characters. A few unrelated words work well."
            value={newPassword} onChange={(e) => setNew(e.target.value)} error={fieldError(password, "newPassword")} />
          <Button kind="primary" type="submit" busy={password.busy}>Change password</Button>
        </Form>
      </section>
      <section className="card">
        <h2>Get a new recovery code</h2>
        <p>Do this if you lost your code or someone else may have seen it. The old code stops working.</p>
        <Form action={recovery} onSubmit={renew}>
          <Field label="Your password" type="password" autoComplete="current-password" required value={confirmed} onChange={(e) => setConfirmed(e.target.value)} />
          <Button type="submit" busy={recovery.busy}>Show a new code</Button>
        </Form>
      </section>
    </div>
  );
}
