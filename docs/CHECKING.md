# Vhota API, stage 3: checking results

This continues [RESULTS.md](RESULTS.md), and the conventions of [API.md](API.md) apply here too.

A collector's figures count only after a second person has compared them with the photo of the form. The server reads the photo too, and points out every figure that it reads differently.

## The state of a submission

`status` is `waiting`, `verified`, `disputed` or `rejected`. Every submission starts as `waiting`. Submissions can be checked in `practice`, `open` and `closed`.

`GET /submissions` gains `status` on every entry and a filter, `?status=waiting`, which combines with the others (`400` for an unknown word). `progress` gains `verified`, `waiting` and `disputed`: how many submissions are in each state.

`GET /submissions/:submissionId` gains:

- `status`, and `version`, an opaque string that changes whenever something about the check changes.
- `mine`: whether the caller sent it.
- `reading`: `{state, readAt}`. `state` is `waiting`, `done`, `failed` or `off`. It is `off` when photo reading is switched off, and for kinds other than `result`. `readAt` is `null` unless the state is `done`.
- `comparison`: one `{field, typed, read, state}` for every candidate in ballot order, then `valid`, `rejected` and `cast`. `field` is the candidate's id or the name of the total. `read` is a whole number, or `null` when the photo was not read clearly. `state` is `same` or `different` when there is a number, and `unclear` when `read` is `null`. A typed `null` with a number read is `different`. It is `[]` for kinds other than `result`.
- `counted`: `{votes: {candidateId: number}, valid, rejected, cast}`, the figures that count once the submission is `verified`, and `null` in any other state and for kinds other than `result`.
- `decisions`: `[{action, reason, changes, by, at}]`, oldest first. `changes` is `[{field, from, to}]`, what a correction changed, and `[]` otherwise. `by` is `{id, displayName}` for an owner or manager, and `null` for a checker.

## Reading the photo

The reading starts when a result arrives and never delays or refuses it. The reader is never told what the collector typed. If it fails, it is tried again, 3 times in all. With reading switched off or failed, results can still be checked by eye.

## Checking

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:id/checks/next` | owner, manager, checker | `{}` | `200 {submissionId, waiting}` |
| `POST /api/tallies/:id/submissions/:submissionId/decisions` | owner, manager, checker | see below | `201 {status, version}` |

- `next` gives the oldest `waiting` submission that the caller did not send and that nobody else is checking, or `null`. It is then kept for the caller for 10 minutes, and asking again within that time gives the same one until it is decided. `waiting` is how many the caller could still check, including this one and without those kept for others. It stops counting at 1,000. Being kept for someone does not stop another person from deciding.
- **Nobody can decide about their own submission**: `403 forbidden`, whatever their role is now.

A decision is `{action, version, reason, resolved, comparedByEye, votes, valid, rejected, cast}`:

| `action` | Who, and from which state | Then |
| --- | --- | --- |
| `confirm` | anyone from `waiting`; owner or manager from `disputed` | `verified`, with the figures as typed |
| `correct` | anyone from `waiting`; owner or manager from `disputed` or `verified` | `verified`, with the figures in the decision |
| `dispute` | anyone from `waiting` | `disputed`, for a manager to settle |
| `reject` | owner or manager from `waiting`, `disputed` or `verified` | `rejected`: it does not count |

- From another state it is `409 conflict`. A checker who tries `reject`, or anything on a `disputed` or `verified` submission, gets `403 forbidden`.
- `version` is the one the caller was looking at. If anything changed since, it is `409 conflict` and nothing is saved.
- `reason` is 3 to 500 characters, required for `correct`, `dispute` and `reject`, and optional for `confirm`.
- To `confirm` or `correct` a `result`, `resolved` lists the `field` of every `different` entry in the comparison, no more and no fewer (`400`, `field: "resolved"`), and may be left out when there is none. If any entry is `unclear`, `comparedByEye` must be `true` (`400`, `field: "comparedByEye"`).
- `correct` is only for a `result` (`400` otherwise), and needs `votes`, `valid`, `rejected` and `cast` under the same rules as a submission: every candidate, and `null` for a total that the form does not show. At least one figure must differ from the ones that stand now (`400`). The figures that stand are the counted ones when it is `verified`, and the typed ones otherwise. The other actions ignore these keys.
- What the collector typed never changes. A correction is kept beside it.
- For one station, contest and stream, only one submission can be `verified`. A second is `409 conflict`: a manager rejects the first one before. This does not apply to reports about a whole station.

## The activity log

Everything that changes a team or its tallies is noted, in the same transaction as the change itself. Nothing in the log can be changed or deleted.

| Request | Who | Success |
| --- | --- | --- |
| `GET /api/teams/:id/log?tallyId=&cursor=&limit=` | owner, manager | `200 {entries, nextCursor}` |
| `GET /api/teams/:id/log/check` | owner, manager | `200 {ok, entries, lastHash, brokenAt}` |

- Newest first. `limit` is 1 to 100 and 50 by default.
- An entry is `{position, at, by, person, tallyId, action, detail, previousHash, hash}`. `by` is `{id, displayName}`. `person` is the name of the member that the change is about, when `detail` has a `userId`, and `null` otherwise. `position`, `previousHash` and `hash` are `null` for a moment after an entry is written, until it is linked to the one before. `tallyId` is `null` for changes to the team itself.
- `action` is one of: `team.create`, `team.rename`, `member.join`, `member.role`, `member.remove`, `member.sign_out`, `invitation.create`, `invitation.cancel`, `tally.create`, `tally.edit`, `tally.delete`, `tally.status`, `template.publish`, `template.delete`, `stations.import`, `contest.create`, `contest.edit`, `contest.delete`, `assignment.add`, `assignment.remove`, `submission.receive`, `submission.decide`.
- `detail` is an object that says what changed. For a submission and a decision it holds a fingerprint of the figures and not the figures themselves. A random value that is kept with the submission, and deleted with it, is part of the fingerprint, so nobody can work deleted practice results out from the log. It never holds an invitation token.
- A request that was refused or changed nothing leaves no entry. Neither does a repeat of something already received.
- Positions count from 1 for each team, without gaps. `hash` is the SHA-256, in lower case hexadecimal, of the UTF-8 text `JSON.stringify([previousHash, position, at, userId, tallyId, action, detail])`, where `detail` is the object exactly as returned. `previousHash` of the first entry is 64 zeros. So anyone with a copy can check it.
- `check` reads the whole log again. `ok` is false if anything was altered or taken out, and `brokenAt` is then the first position that does not fit. `lastHash` is worth writing down somewhere else: nobody can then replace the whole log unnoticed.
