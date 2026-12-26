import { type ButtonHTMLAttributes, type FormEvent, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, useEffect, useId, useRef, useState } from "react";
import { messageOf, Problem } from "./api";

export function Button({ kind = "secondary", busy, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "secondary" | "danger" | "quiet"; busy?: boolean }) {
  return (
    <button type="button" {...rest} className={`button ${kind}`} disabled={rest.disabled || busy} aria-busy={busy || undefined}>
      {children}
    </button>
  );
}

interface FieldProps { label: string; hint?: ReactNode; error?: string }
export function Field({ label, hint, error, ...rest }: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <p className="hint" id={`${id}h`}>{hint}</p>}
      <input {...rest} id={id} aria-invalid={error ? true : undefined} aria-describedby={`${hint ? `${id}h` : ""} ${error ? `${id}e` : ""}`.trim() || undefined} />
      {error && <p className="field-error" id={`${id}e`}>{error}</p>}
    </div>
  );
}
export function Select({ label, hint, error, children, ...rest }: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {hint && <p className="hint" id={`${id}h`}>{hint}</p>}
      <select {...rest} id={id} aria-invalid={error ? true : undefined} aria-describedby={`${hint ? `${id}h` : ""} ${error ? `${id}e` : ""}`.trim() || undefined}>{children}</select>
      {error && <p className="field-error" id={`${id}e`}>{error}</p>}
    </div>
  );
}

export const Alert = ({ children, tone = "bad" }: { children: ReactNode; tone?: "bad" | "good" | "note" }) => (
  <div className={`alert ${tone}`} role={tone === "bad" ? "alert" : "status"}>{children}</div>
);

/** Runs one action at a time and keeps its error for the screen to show. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  const running = useRef(false);
  const run = async (work: () => Promise<unknown>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (caught) {
      setError(caught instanceof Problem ? caught : new Problem("internal", messageOf(caught)));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}
export type Action = ReturnType<typeof useAction>;

/** Shows an error above the form, unless one of its fields shows it already. */
export function Form({ action, onSubmit, fields = [], children }: { action: Action; onSubmit: () => Promise<unknown>; fields?: string[]; children: ReactNode }) {
  const ref = useRef<HTMLFormElement>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void action.run(onSubmit);
  };
  const alert = useRef<HTMLDivElement>(null);
  // Takes people to what needs fixing. In a long form it may be far off the screen.
  useEffect(() => {
    if (action.error) (ref.current?.querySelector<HTMLElement>("[aria-invalid=true]") ?? alert.current)?.focus();
  }, [action.error]);
  return (
    <form ref={ref} onSubmit={submit} noValidate>
      {action.error && !fields.includes(action.error.field ?? "") && <div ref={alert} tabIndex={-1}><Alert>{action.error.message}</Alert></div>}
      {children}
    </form>
  );
}
export const fieldError = (action: Action, field: string) => (action.error?.field === field ? action.error.message : undefined);

export function Dialog({ title, onClose, unsaved = false, children }: { title: string; onClose: () => void; unsaved?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const opener = document.activeElement;
    if (!ref.current?.open) ref.current?.showModal();
    // The rest of the page only accepts focus again once the dialog has gone.
    return () => void setTimeout(() => opener instanceof HTMLElement && opener.isConnected && !document.querySelector("dialog[open]") && opener.focus());
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onCancel={(e) => { if (unsaved && !confirm("Close without saving your changes?")) e.preventDefault(); }}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}
export function Confirm({ title, children, action, label, onConfirm, onClose }: { title: string; children: ReactNode; action: Action; label: string; onConfirm: () => Promise<unknown>; onClose: () => void }) {
  return (
    <Dialog title={title} onClose={onClose}>
      {action.error && <Alert>{action.error.message}</Alert>}
      <div className="prose">{children}</div>
      <div className="actions">
        <Button kind="danger" busy={action.busy} onClick={() => void action.run(onConfirm)}>{label}</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Dialog>
  );
}

export function Loaded<T>({ data, error, children }: { data: T | undefined; error?: Problem; children: (data: T) => ReactNode }) {
  return (
    <>
      {error && <Alert>{error.message}</Alert>}
      {data !== undefined ? children(data) : !error && <p className="muted" role="status">Loading…</p>}
    </>
  );
}

export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="empty"><h3>{title}</h3>{children}</div>
);

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState("");
  return (
    <Button onClick={() => navigator.clipboard.writeText(text).then(() => setState("Copied"), () => setState("Select and copy it by hand"))}>
      {state || label}
    </Button>
  );
}

export const number = (value: number) => value.toLocaleString("en");
export const plural = (count: number, one: string, many = `${one}s`) => `${number(count)} ${count === 1 ? one : many}`;
export const showDate = (value: string) =>
  new Date(value.length === 10 ? `${value}T12:00:00` : value).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
const NOT_COUNTRIES = new Set(["AC", "CP", "CQ", "DG", "EA", "EU", "EZ", "IC", "QO", "TA", "UN", "XA", "XB", "ZZ", "UK", "AN", "BU", "CS", "DD", "DY", "FQ", "FX", "HV", "JT", "MI", "NH", "NQ", "NT", "PC", "PU", "PZ", "RH", "SU", "TP", "VD", "WK", "YD", "YU", "ZR"]);
export const countryName = (code: string) => {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
};
const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const COUNTRIES = LETTERS.flatMap((a) => LETTERS.map((b) => a + b))
  .filter((code) => !NOT_COUNTRIES.has(code) && countryName(code) !== code)
  .map((code) => ({ code, name: countryName(code) }))
  .sort((a, b) => a.name.localeCompare(b.name));
export const CountrySelect = ({ value, onChange, label = "Country", any }: { value: string; onChange: (code: string) => void; label?: string; any?: string }) => (
  <Select label={label} value={value} onChange={(e) => onChange(e.target.value)} required={!any}>
    <option value="">{any ?? "Choose a country"}</option>
    {COUNTRIES.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
  </Select>
);
