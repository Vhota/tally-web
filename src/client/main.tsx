import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, Outlet, Route, RouterProvider, Routes, useLocation } from "react-router";
import { Account, Join, SignIn } from "./account";
import { api, messageOf, Problem, type Session, SessionContext, unsavedWork } from "./api";
import { CapturePage, OutboxNote, StationPage } from "./collect";
import { EmbedPage, PublicPage } from "./public";
import { OperatorPage } from "./operator";
import { NewTally } from "./new-tally";
import { startOutbox } from "./outbox";
import { store } from "./store";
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
  const { pathname } = useLocation();
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <Link to="/" aria-label="Vhota home"><img src={logo} alt="Vhota" height="32" /></Link>
        {session && <Link className="who" to="/account">{session.user.displayName}</Link>}
      </header>
      <main id="main">
        {error && <><Alert>{error}</Alert><div><Button onClick={retry}>Try again</Button></div></>}
        {session && !/\/collect\/[^/]+\/./.test(pathname) && <OutboxNote />}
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
    let late: (() => void) | undefined;
    const afterWork = (then: () => void) => () => {
      if (unsavedWork.now) late = then;
      else then();
    };
    const listeners = {
      "vhota:signed-out": afterWork(() => {
        setSession(null);
        void store.clear("pages").catch(() => {});
      }),
      "vhota:account-changed": afterWork(() => void refresh()),
      "vhota:work-done": () => {
        late?.();
        late = undefined;
      },
    };
    for (const [name, listener] of Object.entries(listeners)) addEventListener(name, listener);
    return () => {
      for (const [name, listener] of Object.entries(listeners)) removeEventListener(name, listener);
    };
  }, [refresh]);
  const userId = session?.user.id;
  useEffect(() => (session === undefined ? undefined : startOutbox(userId)), [session === undefined, userId]);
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
              <Route path="/operator" element={<OperatorPage />} />
              <Route path="/teams/:teamId/new-tally" element={<NewTally />} />
              <Route path="/teams/:teamId/:tab?" element={<TeamPage />} />
              <Route path="/tallies/:tallyId/collect/:stationId" element={<StationPage />} />
              <Route path="/tallies/:tallyId/collect/:stationId/:contestId/:stream" element={<CapturePage />} />
              <Route path="/tallies/:tallyId/:tab?/:submissionId?" element={<TallyPage />} />
              <Route path="*" element={<Missing />} />
            </>
          ) : (
            <Route path="*" element={<><OutboxNote /><SignIn /></>} />
          )}
        </Route>
      </Routes>
    </SessionContext>
  );
}

if (import.meta.env.PROD) {
  void navigator.serviceWorker?.register("/sw.js").then(async () => (await navigator.serviceWorker.ready).active?.postMessage("refresh")).catch(() => {});
}

createRoot(document.getElementById("root")!).render(<StrictMode><RouterProvider router={createBrowserRouter([
  // These need no account, so they do not wait to find out who is looking.
  { path: "/results/:tallyId/:stationId?", element: <PublicPage /> },
  { path: "/embed/:tallyId?/*", element: <EmbedPage /> },
  { path: "*", element: <App /> },
])} /></StrictMode>);
