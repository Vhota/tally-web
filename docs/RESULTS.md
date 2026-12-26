# Vhota API, stage 2: collecting results

This continues [API.md](API.md), and its conventions apply here too.

## The rounds of a tally

`tally.status` is `setup`, `practice`, `open` or `closed`.

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:id/status` | owner | `{from, to}` | `200 {tally}` |

- Allowed moves: `setup` to `practice` or `open`; `practice` to `setup` or `open`; `open` to `closed`; `closed` to `open`; and `open` to `setup` only while no result has been sent (`409` otherwise). Any other move, or a `from` that is not the current status, is `409 conflict`. An unknown word is `400`.
- Leaving `setup` needs at least one station and one contest (`409` otherwise).
- **Leaving `practice` deletes every practice result and photo.** Going back to `setup` from `open` deletes any photo that was not attached to a result.
- Outside `setup`, importing stations and adding, changing or deleting a contest are `409 conflict`. A dry run of an import still works. Assignments and the tally's own details can always change.

## Sealing

A result waits on a phone until there is a connection, and the phone may be lost or taken. So the phone seals each result with a public key as soon as the collector saves it. Only the server can open it.

`src/shared/seal.ts` exports `seal(publicKey, context, bytes): Promise<Uint8Array>`. `publicKey` is the base64url string from `/collect`. `context` is `` `${tallyId}|${userId}|${id}` ``, where `id` is the result's or the photo's own id. Anything that is not sealed for the same tally, person and id is `400 invalid`.

A sealed message is a 65-byte P-256 public key, a 12-byte IV and AES-256-GCM ciphertext. The key is HKDF-SHA-256 of the ECDH secret, with both public keys as the salt and `vhota-seal-1` as the info. The context is the additional data.

## For the collector

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `GET /api/tallies/:id/collect` | collector | | `200 {tally, publicKey, contests, stations, sent}` |
| `PUT /api/tallies/:id/photos/:photoId` | collector | the sealed JPEG, as `application/octet-stream` | `200 {id}` |
| `POST /api/tallies/:id/submissions` | collector | `{id, sealed}`, `sealed` in base64url | `201 {id, receivedAt}` |

- `/collect` holds everything a phone needs to work without a connection. `stations` are the caller's own stations, as in `GET /stations` plus `contestIds`, the contests held there. `contests` are `{id, name, candidates}`, only those held at these stations. `sent` is `[{id, stationId, contestId, stream, kind, receivedAt}]`, the caller's own results. It never includes figures or photos, so a phone that is taken does not reveal them.
- Ids of photos and submissions are chosen by the phone: 22 characters from `A-Z a-z 0-9 _ -`.
- Sending the same id again, from the same person in the same tally, changes nothing and answers `200` with the first answer, even if the tally has closed or the station was unassigned since. So a phone can safely repeat anything. An id used by someone else or in another tally is `409`, and a malformed one is `400`.
- Photos are accepted in `practice` and `open` only (`409` otherwise). A photo is a JPEG of at most 6 MB (6,291,456 bytes). The server removes its location, device, orientation, colour profile and other hidden details before storing it, so the phone turns the picture upright first. Anything else is `400` (`field: "photo"`). A person can have 50 photos in a tally that are not yet attached to a result (`409` beyond that). Such photos are deleted after 7 days.

What is sealed in a submission, as JSON in UTF-8:

```json
{
  "round": "practice",
  "stationCode": "01020",
  "contestId": "…",
  "stream": 1,
  "kind": "result",
  "votes": {"<candidateId>": 120},
  "valid": 300, "rejected": 4, "cast": 304,
  "photos": [{"id": "…", "source": "…"}],
  "location": {"latitude": -26.2, "longitude": 28.04, "accuracy": 20},
  "note": "…",
  "capturedAt": "2027-05-12T19:03:00.000Z"
}
```

- `round` is `practice` or `open`, the status the phone last saw. If the tally is no longer in that round, `409 conflict`, so a late practice result can never enter the real count. `setup` and `closed` accept nothing.
- `kind` is `result`, `no_form` (no form was posted), `access_refused` or `not_opened` (the station did not open).
- `result` and `no_form` need a `contestId` held at the station and a `stream` from 1 to the station's `streams`. The other two are about the whole station, so both are `null`.
- `result` needs 1 to 5 photos, each listed once, uploaded first by the same person in the same tally (`400` otherwise) and not attached to another submission (`409` otherwise), and a whole number from 0 to 100,000,000 for **every** candidate and no one else. `valid`, `rejected` and `cast` are whole numbers in the same range, or `null` when the form does not show them. The other kinds need `votes`, `valid`, `rejected` and `cast` to be `null` or left out, and can have 0 to 5 photos.
- `source` is optional: the SHA-256 of the original photo file in base64url (43 characters), used to notice a reused photo.
- `location`, `note` (up to 500 characters) and `capturedAt` are optional or `null`. In a location, `accuracy` is in metres, zero or more, and optional. The location is used once, to work out the distance to the station. **Only that distance is stored.**
- The caller must be a collector assigned to the station: `403 forbidden` otherwise, also when the station does not exist. `stationCode` is the station's code, ignoring case. A phone may have been out of reach while the station list was replaced, and the code still means the same station. The phone keeps the result, so it can be sent once a manager assigns the station.
- One person can send 20 submissions for the same station, contest and stream (`409` beyond that). Every one of them is kept, also after the person leaves the team.

## For everyone else in the team

| Request | Who | Success |
| --- | --- | --- |
| `GET /api/tallies/:id/submissions?flagged=1&stationId=&cursor=&limit=` | owner, manager, checker | `200 {submissions, nextCursor, progress}` |
| `GET /api/tallies/:id/submissions/:submissionId` | owner, manager, checker | `200 {submission}` |
| `GET /api/tallies/:id/photos/:photoId` | owner, manager, checker | the JPEG, `Cache-Control: no-store`. A photo that is not attached to a result is `404` |
| `POST /api/teams/:id/members/:userId/sign-out` | owner, manager | `204`, ends every session of that person |

- The list is newest first. `limit` is 1 to 100 and 50 by default. `cursor` is `nextCursor` from the page before. `flagged` can only be `1`. Malformed values are `400`. `progress` is `{stations, reported}`: how many stations there are, and how many have at least one submission.
- An entry is `{id, kind, station:{id, code, name}, contest:{id, name} | null, stream, flags, sentBy, receivedAt}`.
- One submission adds `station.registeredVoters`, `station.areaPath`, `votes: [{candidateId, name, party, votes}]` in ballot order, `valid`, `rejected`, `cast`, `note`, `capturedAt`, `distance` in metres or `null`, and `photos: [{id}]`. For kinds other than `result`, `votes` is `[]` and the totals are `null`.
- `sentBy` is `{id, displayName}` for an owner or manager, and `null` for a checker.
- A manager can sign out collectors and checkers only. An owner can sign out anyone in the team.

## Automatic checks

A flag never blocks a result, because official forms can hold real mistakes. The phone shows the first four before the collector saves (`src/shared/checks.ts`). The server works them all out again.

| Flag | When |
| --- | --- |
| `votes_do_not_add_up` | The candidates' votes do not add up to `valid` |
| `totals_do_not_add_up` | `valid` plus `rejected` is not `cast` |
| `more_votes_than_voters` | `cast` is more than the station's registered voters. When `cast` is `null`, `valid` plus `rejected` stands in for it, where a `null` `valid` is the sum of the candidates' votes and a `null` `rejected` is 0 |
| `total_missing` | In a `result`, `valid`, `rejected` or `cast` is `null` |
| `far_from_station` | The phone was more than 2 km from the station, after allowing for its accuracy, up to 5 km |
| `photo_reused` | A photo with the same content or the same `source` is attached to a submission for another station in this tally |
| `reported_again` | There is another submission for the same station, contest and stream, or one of the two is about the whole station |

The last two appear on both submissions, whichever came first. The first two stay quiet when a figure they need is `null`.
