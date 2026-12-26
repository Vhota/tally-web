# Vhota API, stage 4: public results

This continues [CHECKING.md](CHECKING.md), and the conventions of [API.md](API.md) apply here too.

A tally is private until its owner publishes it. Then anyone can follow the verified results on one page, without an account, down to the photo of each form. The count is always labelled unofficial, always names the team, and never says who won.

## Publishing

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:id/visibility` | owner | `{visibility, checkedLaw}` | `200 {tally}` |

- `visibility` is `public` or `private`. To publish, `checkedLaw` must be `true` (`400`, `field: "checkedLaw"`): publishing results early is against the law in some countries.
- Only an `open` or `closed` tally can be public (`409` otherwise), so practice results are never shown. A tally that goes back to `setup` becomes private again.
- Asking for what is already so changes nothing and is `200`.
- A `tally` gains `suspended`: the site operator's reason for taking the public page down, or `null`. A suspended tally keeps its `visibility`, and the team keeps working, but nothing of it is public.
- The log gains the actions `tally.visibility`, with `{visibility}`, and `tally.suspend`, with `{suspended, reason}`.

## Reading public results

Everything under `/api/public` is for anyone: it needs no session, ignores cookies, and answers GET requests from any website (`Access-Control-Allow-Origin: *`). For a tally that is not public, is suspended or does not exist, every address gives the same `404 not_found`.

**An answer can be up to 5 seconds old**, also after publishing or making private. This lets many thousands of people watch at once.

| Request | Success |
| --- | --- |
| `GET /api/public/tallies/:id/results?contestId=&areaId=` | `200`, see below |
| `GET /api/public/tallies/:id/stations?contestId=&areaId=&code=&cursor=&limit=` | `200 {stations, nextCursor}` |
| `GET /api/public/tallies/:id/stations/:stationId?contestId=` | `200 {station}` |
| `GET /api/public/tallies/:id/feed?contestId=&cursor=&limit=` | `200 {entries, nextCursor}` |
| `GET /api/public/tallies/:id/photos/:photoId` | `200`, the JPEG |
| `GET /api/public/tallies/:id/download?contestId=&format=` | `200`, a file |

`contestId` is always optional, and then the first contest is meant. An unknown contest, or an area or station where the contest is not held, is `404`. `limit` is 1 to 100, and 50 by default. Nothing here ever holds the name or id of a member, a note, a phone's location, a distance, or a reason for a dispute or a rejection.

### The state of a station

For one contest, a station is in the first of these states that fits. Rejected submissions are left out everywhere.

| `state` | When |
| --- | --- |
| `disputed` | a submission is disputed, also when every stream has a verified result |
| `verified` | every stream has a verified result |
| `checking` | a submission waits for a check |
| `partly` | some streams have a verified result, but not all |
| `no_form` | a verified report says that no form was posted, access was refused or the station did not open |
| `not_reported` | none of the above |

A report about a whole station counts for every contest held there.

### `results`

`{tally, contests, contest, path, stations, totals, areasLevel, areas, latest, official}`

- `tally` is `{id, name, country, electionDate, levels, status, team}`, where `team` is the team's name. `status` is `open` or `closed`.
- `contests` is `[{id, name}]` in order. `contest` is the one shown: `{id, name, candidates: [{id, name, party}]}` in ballot order.
- `path` is `[{id, name}]` from the largest area down to `areaId`, and `[]` without one.
- `stations` is `{total, verified, disputed, checking, partly, no_form, not_reported}`: how many stations of this contest in this area are in each state. The six add up to `total`.
- `totals` is `{votes: {candidateId: number}, valid, rejected, cast, forms, stations, missing: {valid, rejected, cast}}`: the sums of the figures that count, over every verified result here. There are `forms` of them, from `stations` different stations. Every candidate is in `votes`. A total that a form does not show adds nothing, and `missing` says how many forms do not show it.
- **The totals hold every verified form**, also of a station where another stream is still missing or something is disputed. So `totals.stations` can be more than `stations.verified`, and the page and the widget then say how many of these stations are not finished. They also say when a total misses forms.
- `areas` is `[{id, name, total, verified, votes}]`, sorted by name: the areas one level down that hold this contest, or `[]` at the lowest areas. `total` and `verified` count stations. For a contest held in one area, the first areas are the ones inside it, and `path` still starts from the largest area when `areaId` is given.
- `areasLevel` is the name of the level that `areas` are on, such as `District`, or `null` when there are none.
- `latest` is the first 10 entries of the feed for this contest, whatever the area.
- `official` says whether there is a comparison with the official results to see ([OFFICIAL.md](OFFICIAL.md)).
- The answer carries an `ETag`. With the same value in `If-None-Match` it is `304` with no body.

### `stations` and one station

An entry of the list is `{id, code, name, areaPath, state, votes}` in the order of the station list. `votes` is `{candidateId: number}` over its verified results, or `null` when there is none. `code` finds the station with exactly that code, ignoring case, and the list is empty when the contest is not held there.

`station` is `{id, code, name, registeredVoters, areaPath, state, noForm, errors, forms}`:

- `errors` is `["station_more_votes_than_voters"]` when the verified results of two or more streams have more votes cast together than there are registered voters, and `[]` otherwise.

- `noForm` is `no_form`, `access_refused` or `not_opened`, the most recently verified, when `state` is `no_form`, and `null` otherwise.
- `forms` has every verified result, by stream: `{stream, votes, valid, rejected, cast, errors, corrections, photos, photosWithheld, verifiedAt}`.
- `verifiedAt` is when the figures that count were confirmed.
- `errors` lists what does not fit on the form itself, worked out from the figures that count: `votes_do_not_add_up`, `totals_do_not_add_up`, `more_votes_than_voters`, `total_missing`.
- `corrections` is `[{changes: [{field, from, to}], reason, at}]`, oldest first. **The reason for a correction is public.** The screen says so to the person who writes it.
- `photos` is `[{id}]`, and `[]` when they are not public. `photosWithheld` is then `true`, and `false` otherwise: the team found a face or a private detail in them, or has not said that there is none.

### `feed`

Verified results, the most recently verified first: `{station: {id, code, name}, stream, verifiedAt, corrected}`. A result that is rejected later disappears.

### `photos`

Only photos of verified results that were found fit to show (`photosPublic` in [CHECKING.md](CHECKING.md)), and only while both are so. They hold no place, time or device.

### `download`

`format` is `csv` (the default) or `json`. It is sent as an attachment, one entry for each verified result in the order of the station list, then by stream.

- CSV: UTF-8 with a byte order mark, commas, and one header row: the names of the levels above the station, `Station code`, `Station name`, `Registered voters`, `Stream`, one column per candidate (`Name (Party)`, or `Name`), `Valid`, `Rejected`, `Cast`, `Errors on form`, `Corrected`, `Verified at`. Cells are quoted where needed. A text cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` in front, so that no spreadsheet runs it. An unknown figure is empty. `Errors on form` has the words above, separated by spaces, and `Corrected` is `yes` or `no`.
- JSON: `{tally, contest, notice, results: [{station: {code, name, registeredVoters, areaPath}, stream, votes: [{candidate, party, votes}], valid, rejected, cast, errors, corrected, verifiedAt}]}`. `notice` says that the count is unofficial and names the team.
- One address can download 30 times an hour (`429`).

## Reporting a page

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/public/tallies/:id/reports` | anyone | `{reason}` | `201 {}` |
| `GET /api/operator/reports?cursor=&limit=` | operator | | `200 {reports, nextCursor}` |
| `DELETE /api/operator/reports/:reportId` | operator | | `204` |
| `POST /api/operator/tallies/:id/suspension` | operator | `{suspended, reason}` | `200 {}` |

- `reason` is 10 to 1,000 characters. One address can send 5 reports an hour (`429`). Nothing about the sender is kept.
- Operators run the site. They are the accounts whose ids are listed in the setting `OPERATORS`, separated by commas. For anyone else who is signed in, the operator addresses give `404`. `GET /api/me` gains `operator: true` for them and `false` for others.
- A report is `{id, tally: {id, name, team, visibility, suspended}, reason, at}`, newest first. `suspended` is the reason or `null`.
- An operator can suspend any tally, public or not, with a `reason` of 10 to 500 characters that the team sees, and lift it again with `suspended: false`, when `reason` is not needed. Suspending does not show an operator anything that is not public.
