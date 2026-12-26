import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Outlet, Route, Routes, useLocation } from "react-router";
import { Account, Join, SignIn } from "./account";
import { api, messageOf, Problem, type Session, SessionContext } from "./api";
import { NewTally } from "./new-tally";
import { TallyPage } from "./tally";
import { Home, TeamPage } from "./teams";
import logo from "./vhota-horizontal-on-dark.svg";
import { Alert, Button } from "./ui";
import "./tokens.css";
import "./app.css";

const dark = matchMedia("(prefers-color-scheme: dark)");
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? "dark" : "light");
applyTheme();
dark.addEventListener("change", applyTheme);

function Shell({ session, error, retry }: { session: Session | null; error: string; retry: () => void }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <Link to="/" aria-label="Vhota home"><img src={logo} alt="Vhota" height="32" /></Link>
        {session && <Link className="who" to="/account">{session.user.displayName}</Link>}
      </header>
      <main id="main">
        {error && <><Alert>{error}</Alert><div><Button onClick={retry}>Try again</Button></div></>}
        <Outlet />
      </main>
    </>
  );
}

const Missing = () => (
  <section className="narrow">
    <h1>Page not found</h1>
    <p>Check the address, or go back to <Link to="/">your teams</Link>.</p>
  </section>
);

function App() {
  const [session, setSession] = useState<Session | null | undefined>();
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    setError("");
    try {
      setSession(await api<Session>("GET", "/me"));
    } catch (caught) {
      if (caught instanceof Problem && caught.code === "unauthenticated") setSession(null);
      else setError(messageOf(caught));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const signedOut = () => setSession(null);
    addEventListener("vhota:signed-out", signedOut);
    return () => removeEventListener("vhota:signed-out", signedOut);
  }, [refresh]);
  const { pathname } = useLocation();
  useEffect(() => {
    // Some browsers return a promise here, which React would take for a cleanup function.
    window.scrollTo(0, 0);
  }, [pathname]);

  if (session === undefined) {
    return <main>{error ? <><Alert>{error}</Alert><Button onClick={() => void refresh()}>Try again</Button></> : <p role="status">Loading…</p>}</main>;
  }
  return (
    <SessionContext value={{ session: session!, refresh }}>
      <Routes>
        <Route element={<Shell session={session} error={error} retry={() => void refresh()} />}>
          <Route path="/join" element={<Join signedIn={session !== null} />} />
          {session ? (
            <>
              <Route path="/" element={<Home />} />
              <Route path="/account" element={<Account />} />
              <Route path="/teams/:teamId/new-tally" element={<NewTally />} />
              <Route path="/teams/:teamId/:tab?" element={<TeamPage />} />
              <Route path="/tallies/:tallyId/:tab?" element={<TallyPage />} />
              <Route path="*" element={<Missing />} />
            </>
          ) : (
            <Route path="*" element={<SignIn />} />
          )}
        </Route>
      </Routes>
    </SessionContext>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><BrowserRouter><App /></BrowserRouter></StrictMode>);
