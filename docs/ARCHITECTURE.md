# Architecture

How the parts of Vhota fit together, for someone about to change the code. [DECISIONS.md](DECISIONS.md) explains why it is built this way, and [API.md](API.md) and the pages that follow it hold the exact rules.

## The parts

```mermaid
flowchart LR
  subgraph Browser
    team["Team screens"]
    phone["Collector's screens"]
    public["Public page and widget"]
    store[("Phone storage:<br/>sealed results,<br/>saved pages")]
    phone --- store
  end
  subgraph Cloudflare
    worker["Worker<br/>/api, and the app's files"]
    cron["Every 5 minutes"]
    d1[("D1: all data")]
    r2[("R2: form photos")]
    ai["Workers AI<br/>(optional)"]
    cron --> worker
    worker --- d1
    worker --- r2
    worker -.-> ai
  end
  team --> worker
  phone --> worker
  public --> worker
```

Everything is one project and one deployment. The Worker answers `/api/*`. Every other address gives the app's files, and the app decides which screen to show.

| Folder | What it holds |
| --- | --- |
| `src/server` | The API, in [Hono](https://hono.dev). `index.ts` lists every group of addresses |
| `src/client` | The screens, in React. `main.tsx` lists every page |
| `src/shared` | Rules that the phone and the server must agree on: the checks, the comparison, sealing, and reading spreadsheets |
| `migrations` | The database, as numbered SQL files |
| `public` | The service worker, the security headers and the icons |
| `test` | See [CONTRIBUTING.md](../CONTRIBUTING.md#tests) |

`cloudflare.config.ts` connects the Worker to the database, the photo storage, the timer and the settings.

## The life of a result

```mermaid
sequenceDiagram
  participant P as Collector's phone
  participant W as Worker
  participant D as D1 and R2
  participant A as Workers AI
  participant C as Checker
  P->>W: GET /collect (stations, contests, public key)
  Note over P: Works without a connection from here
  P->>P: Shrink the photo, check the figures, seal, store
  P->>W: PUT /photos/:id (sealed)
  W->>D: Unseal, remove hidden details, store
  P->>W: POST /submissions (sealed)
  W->>D: Unseal, check, save with a log entry
  P->>P: Delete the sealed copy
  W-->>A: Read the photo (if switched on)
  C->>W: POST /checks/next
  C->>W: POST /submissions/:id/decisions
  W->>D: Save the decision with a log entry
  Note over D: The tally's revision goes up
  W->>D: The next visitor's request makes a new public snapshot
```

The phone chooses the ids of results and photos. Sending the same id twice changes nothing, so a phone can repeat anything after a bad connection.

### The states of a submission

```mermaid
stateDiagram-v2
  [*] --> waiting
  waiting --> verified: confirm
  waiting --> repeated: confirm, same as a verified one
  waiting --> disputed: dispute
  waiting --> waiting: correct
  disputed --> verified: confirm (manager)
  disputed --> repeated: confirm, same as a verified one (manager)
  disputed --> waiting: correct (manager)
  verified --> waiting: correct (manager)
  repeated --> waiting: correct (manager), or the verified one changed
  waiting --> rejected: reject (manager)
  disputed --> rejected: reject (manager)
  verified --> rejected: reject (manager)
  repeated --> rejected: reject (manager)
```

"Manager" here means an owner or a manager. Only `verified` submissions count. [CHECKING.md](CHECKING.md) has the full rules.

### Three sets of figures

A submission keeps these apart, and mixing them up is the easiest way to break the count:

- **Typed**: `votes`, `valid`, `rejected` and `cast_votes`. What the collector entered. It never changes.
- **Standing**: `standing`. The last correction, or else what was typed. Checks and comparisons use this.
- **Counted**: `counted`. A copy of the standing figures, set only while the submission is `verified`. Public totals use this and nothing else.

## The data

```mermaid
erDiagram
  users ||--o{ members : "joins as"
  teams ||--o{ members : has
  teams ||--o{ tallies : runs
  teams ||--o{ templates : shares
  teams ||--o{ log : "is noted in"
  tallies ||--|| structures : "has its own"
  templates ||--|| structures : "has its own"
  structures ||--o{ areas : holds
  structures ||--o{ stations : holds
  tallies ||--o{ contests : has
  contests ||--o{ candidates : lists
  tallies ||--o{ assignments : has
  tallies ||--o{ submissions : receives
  submissions ||--o{ photos : shows
  submissions ||--o{ decisions : "is settled by"
  submissions ||--o| readings : "is read as"
  contests ||--o{ official_uploads : "is compared with"
  official_uploads ||--o{ official_figures : holds
```

Not shown: `sessions`, `invitations`, `attempts` (to slow down guessing), `photo_trash`, `snapshots` and `reports`.

- **Structures.** Areas and stations belong to a structure, and every tally and template owns one. Copying a template copies its structure, so the two never affect each other.
- **Areas are numbered depth first.** Everything inside an area has an id from its own `id` to its `last_id`, so one range finds all stations in a province.
- **Photos.** D1 holds the row and R2 the file. A trigger notes the file of every deleted row in `photo_trash`, and the file is deleted after that. An upload is noted there first too, so a request that is cut off leaves nothing behind.

## Patterns to keep

**Access.** `tallyFor` and `teamRole` in `access.ts` find the caller's role. Someone outside the team gets `404`, never `403`, so they do not learn that something exists.

**Changes go through `commit`.** It runs all statements as one transaction and checks the role again inside it, and the round where that matters. So a role that is taken away while a request is under way stops the request. A change that is not made this way can slip through between the check and the write.

**Every change is noted.** `note` in `log.ts` returns a statement that must come directly after the one it describes. It writes nothing when that one changed nothing. Entries get their place in the chain just after the request, in `linkLog`.

**Settled by conditions, not by locks.** An update says what it expects, for example a version or a status, and then the code looks at how many rows changed. `submissions_one_verified`, a unique index, is the last guard against counting a form twice.

**Public answers.** Triggers raise `tallies.revision` when something changes that the public can see. `snapshot` in `published.ts` works an answer out once for each revision, stores it compressed, and lets everyone else wait or use the one before. When you add something public, make sure that a change to it raises the revision.

**Errors.** Throw an `ApiError` with a message that helps the person. Anything else becomes a general message, and only its type is logged.

## Working without a connection

- `public/sw.js` keeps the app's own files. It never touches `/api`.
- `api.ts` keeps the pages a collector needs, in the browser's database. Nobody else's pages are kept.
- `outbox.ts` seals results, stores them and sends them when the app opens, comes back into view or finds a connection, and every 30 seconds while something waits.

What is sealed, and what is not, is in [SECURITY.md](../SECURITY.md#on-a-collectors-phone).

## In the background

Every 5 minutes the Worker deletes photos that no result has used for 7 days, old sessions and the files of deleted photos. It also links log entries that were left over, and tries again to read photos (`scheduled` in `index.ts`).

## Known limits

- One tally can have 50,000 stations. The import is one request and has to fit in a Worker's memory.
- All teams on one copy share one database. D1 allows [10 GB](https://developers.cloudflare.com/d1/platform/limits/) on the paid plan. How far that goes in a real election has not been measured.
- Nothing has run on Cloudflare yet. Tests and development use the same runtime on a computer.
