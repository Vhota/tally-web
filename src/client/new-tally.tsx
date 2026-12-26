import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { api, type Tally, type Template, useData } from "./api";
import { Button, CountrySelect, countryName, Field, fieldError, Form, Loaded, plural, showDate, useAction } from "./ui";

export const DEFAULT_LEVELS = ["Province", "District", "Ward", "Polling station"];

/** The last level is always the station, so areas are added above it. */
export function LevelsEditor({ levels, onChange }: { levels: string[]; onChange: (levels: string[]) => void }) {
  const set = (index: number, name: string) => onChange(levels.map((level, i) => (i === index ? name : level)));
  const last = levels.length - 1;
  return (
    <fieldset>
      <legend>Levels, from the largest area to the polling station</legend>
      <ol className="levels">
        {levels.map((level, i) => (
          <li key={i}>
            <input aria-label={i === last ? "Name for a polling station" : `Level ${i + 1}`} value={level} maxLength={40} onChange={(e) => set(i, e.target.value)} />
            {i < last && last > 1 && <Button kind="quiet" aria-label={`Remove ${level || `level ${i + 1}`}`} onClick={() => onChange(levels.filter((_, j) => j !== i))}>Remove</Button>}
          </li>
        ))}
      </ol>
      {levels.length < 8 && <Button onClick={() => onChange([...levels.slice(0, last), "", levels[last]!])}>Add a level</Button>}
    </fieldset>
  );
}

export function NewTally() {
  const { teamId } = useParams();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [country, setCountry] = useState("");
  const [electionDate, setDate] = useState("");
  const [levels, setLevels] = useState(DEFAULT_LEVELS);
  const [templateId, setTemplate] = useState("");
  const templates = useData<{ templates: Template[] }>(country ? `/templates?country=${country}` : null);
  const action = useAction();
  const create = async () => {
    const setup = templateId ? { templateId } : { levels };
    const { tally } = await api<{ tally: Tally }>("POST", `/teams/${teamId}/tallies`, { name, country, electionDate, ...setup });
    navigate(`/tallies/${tally.id}`);
  };
  return (
    <div className="narrow">
      <nav className="crumbs"><Link to={`/teams/${teamId}`}>Back to the team</Link></nav>
      <h1>New tally</h1>
      <Form action={action} onSubmit={create} fields={["name", "electionDate"]}>
        <Field label="Name" placeholder="2027 general election" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} error={fieldError(action, "name")} />
        <CountrySelect value={country} onChange={(code) => { setCountry(code); setTemplate(""); }} />
        <Field label="Election day" type="date" required value={electionDate} onChange={(e) => setDate(e.target.value)} error={fieldError(action, "electionDate")} />
        {country && (
          <fieldset>
            <legend>Polling stations</legend>
            <Loaded data={templates.data} error={templates.error}>
              {({ templates }) => (
                <>
                  <label className="choice"><input type="radio" name="setup" checked={!templateId} onChange={() => setTemplate("")} />
                    <span><strong>Upload my own list</strong><span className="muted block">Name your levels now, and add a spreadsheet next.</span></span></label>
                  {templates.map((t) => (
                    <label className="choice" key={t.id}><input type="radio" name="setup" checked={templateId === t.id} onChange={() => setTemplate(t.id)} />
                      <span><strong>{t.name}</strong><span className="muted block">{plural(t.stationCount, "station")}: {t.levels.join(", ")}</span>
                        <span className="muted block">Shared by {t.author} on {showDate(t.publishedAt)}. Source: {t.source}, {showDate(t.sourceDate)}.</span></span></label>
                  ))}
                  {!templates.length && <p className="muted">No team has shared a station list for {countryName(country)} yet.</p>}
                  {templateId && <p className="hint">Vhota does not check shared lists. Compare this one with the official list before election day.</p>}
                </>
              )}
            </Loaded>
          </fieldset>
        )}
        {country && !templateId && <LevelsEditor levels={levels} onChange={setLevels} />}
        <Button kind="primary" type="submit" busy={action.busy}>Create tally</Button>
      </Form>
    </div>
  );
}
