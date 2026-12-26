# Vhota API: comparison with the official results

This continues [PUBLISHING.md](PUBLISHING.md), and the conventions of [API.md](API.md) apply here too.

A team can upload the official figures of a contest and see where its own count is the same and where it differs. Official figures are kept apart: they never enter a total, a station's state, a download or anything else about Vhota's own count.

## Uploading

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:id/contests/:contestId/official` | owner, manager | `{source, url, publishedOn, level, candidates, rows, dryRun}` | `201 {official}` |
| `GET /api/tallies/:id/contests/:contestId/official` | owner, manager, checker | | `200 {uploads, public, summary, revision}` |
| `GET /api/tallies/:id/contests/:contestId/official/comparison?state=&cursor=&limit=` | owner, manager, checker | | `200 {entries, nextCursor}` |
| `POST /api/tallies/:id/contests/:contestId/official/visibility` | owner | `{public}` | `200 {public}` |

The tally must be `open` or `closed` (`409`). An unknown contest is `404`. The body can be up to 30 MB.

- `source` says who published the figures: 1 to 200 characters. `url` is an `http` or `https` address of at most 500 characters, or `null`. `publishedOn` is a date.
- `level` says what one row stands for: `station`, or a number: how many levels of areas name the place. `0` is the whole contest, `1` an area of the largest level, and so on, up to the number of levels above the station.
- `candidates` lists the ids of all the candidates of the contest, each once, in the order that `votes` has (`400`, `field: "candidates"`).
- `rows` has 1 to 100,000 entries `{row, code, stream, areas, votes, valid, rejected, cast}`. `row` is the number in the spreadsheet, a whole number from 1.
  - With level `station`, `code` is the station's code, ignoring case, and `stream` its number, or `null` when the figures are for the whole station. Either every row has a stream or none has (`400`, `field: "rows"`).
  - Otherwise, `areas` lists the names from the largest level down, exactly `level` of them, ignoring case.
  - `votes` is a list with one figure for each of `candidates`. Any figure is a whole number from 0 to 1,000,000,000, or `null` when the source does not give it (`400`, `field: "rows"`, for anything else).
- A row that cannot be used is left out and listed as a problem, `{row, reason, text}`, with the code or the names in `text`:

| `reason` | When |
| --- | --- |
| `unknown_place` | no station has this code, or no area these names |
| `outside_contest` | the contest is not held there. An area that holds only a part of the contest, or more than that, counts for the part they share |
| `unknown_stream` | the station has no such stream |
| `repeated` | another row is about the same place. None of them is used, because nobody can tell which is right |
| `no_figures` | every figure is `null` |

- If no row can be used, it is `400` with `field: "rows"`. A dry run then still answers with the problems, and `places` is 0.
- Keys that a level has no use for are ignored.
- `official` is `{id, source, url, publishedOn, level, places, problems, problemCount, uploadedAt, uploadedBy}`. `places` is how many rows were used, `problems` the first 100 by row number, and `uploadedBy` is `{id, displayName}` for an owner or manager and `null` for a checker.
- With `dryRun: true` nothing is saved, and the answer is `200 {official}` with `id`, `uploadedAt` and `uploadedBy` `null`.
- **Uploading the same again changes nothing.** When everything but the row numbers and their order is the same as in the latest upload, the answer is `200` with that one.
- A new upload replaces the one before in the comparison, and every upload stays listed. A contest can have 50 (`409`).
- `uploads` are the entries above, newest first. `public` says whether the owner has switched the comparison on for the public page. That can be done before the first upload, but like an upload only while the tally is `open` or `closed`. `summary` is `null` without an upload.
- The log gains `official.upload`, with `{contestId, uploadId, source, publishedOn, places, problemCount, fingerprint}`, and `official.visibility`, with `{contestId, public}`. A request that changes nothing leaves no entry.
- Going back to `setup`, which needs a tally without any results, deletes the uploads and makes the comparison private.

## Comparing

Only the latest upload is compared, place by place, with the figures that count at that moment.

- **Like with like.** A stream is compared when it has a verified result, and no submission about it or about the whole station is disputed. A whole station is compared when its state for this contest is `verified`, and an area when that is so for every station of the contest in it. Every other place is `not_comparable`.
- A figure is compared when both sides have it. For a station or an area, `ours` is the sum over its forms, and `null` when one of the forms does not show it.
- `state` of a place is `different` when at least one compared figure differs, `same` when at least one was compared and none differs, and `not_comparable` otherwise.
- An entry is `{place, state, figures}`.
  - `place` is `{station: {id, code, name} | null, stream, area: {id, name} | null, path}`. `path` lists the names of the areas above the station or the area, from the largest down. For the whole contest, `station` and `area` are `null` and `path` is `[]`.
  - `figures` is `[{field, ours, official, difference}]` for every candidate in ballot order, then `valid`, `rejected` and `cast`. `difference` is `ours - official`, or `null` when one is missing. For a place that is `not_comparable`, every `ours` is `null`.
- Entries come in the order of the station list, then by stream, or in the order of the areas. `state` filters them (`400` for an unknown word). `limit` is 1 to 100, and 50 by default. `nextCursor` is a text to send back as `cursor` (`400` when it is not one). It belongs to one upload, so after a newer one it is `409`. **A page can hold fewer entries than `limit`, even none, while `nextCursor` is not `null`**: then there may be more.
- Without an upload, the comparison is `404`.
- `summary` is `{places, same, different, notComparable, missing}`. The three add up to `places`. `missing` is how many stations of the contest have no row that was used, and `null` for other levels.
- `revision` is a number that rises whenever something in the tally changes. The list can then have changed too, even when `summary` is the same.

## In public

The comparison is part of the public page when the tally is public and the owner has switched it on for the contest.

| Request | Success |
| --- | --- |
| `GET /api/public/tallies/:id/official?contestId=` | `200 {official, summary, revision}`, with `official` and `summary` `null` while it is not public or there is no upload |
| `GET /api/public/tallies/:id/official/comparison?contestId=&state=&cursor=&limit=` | as above, or `404` while it is not public or there is no upload |

- The rules of [PUBLISHING.md](PUBLISHING.md) apply: anyone, from any website, and up to 5 seconds old.
- `official` is `{source, url, publishedOn, level, places, uploadedAt, uploads}`, with the number of `uploads` so far. It never says who uploaded it.
- The page always says that a difference is a question to look into and does not show that anyone did wrong.
