# Vhota API, stage 3: checking results

This continues [RESULTS.md](RESULTS.md), and the conventions of [API.md](API.md) apply here too.

A figure counts only when one person has entered it and another has compared it with the photo of the form. That is as true for a correction as for what the collector typed. The server reads the photo too, and points out every figure that it reads differently.

## The state of a submission

`status` is `waiting`, `verified`, `repeated`, `disputed` or `rejected`. Every submission starts as `waiting`. Only `verified` ones count. `repeated` is one that was found right, for a form that already counts through another submission that says the same.

**The figures that stand** are the ones of the last correction, or the typed ones when nothing was corrected.

Submissions can be checked in `practice`, `open` and `closed`.

`GET /submissions` gains `status` on every entry and a filter, `?status=waiting`, which combines with the others (`400` for an unknown word). `progress` gains `verified`, `repeated`, `waiting` and `disputed`: how many submissions are in each state.

`GET /submissions/:submissionId` gains:

- `status`, and `version`, an opaque string that changes whenever something about the check changes.
- `mine`: whether the caller sent it. `myCorrection`: whether the figures that stand are from a correction by the caller.
- `reading`: `{state, readAt}`. `state` is `waiting`, `done`, `failed` or `off`. It is `off` when photo reading is switched off, and for kinds other than `result`. `readAt` is `null` unless the state is `done`.
- `comparison`: one `{field, typed, standing, read, state}` for every candidate in ballot order, then `valid`, `rejected` and `cast`. `field` is the candidate's id or the name of the total. `read` is a whole number, or `null` when the photo was not read clearly. `state` compares `standing` with `read`: `same` or `different` when there is a number, and `unclear` when `read` is `null`. A standing `null` with a number read is `different`. It is `[]` for kinds other than `result`.
- `counted`: `{votes: {candidateId: number}, valid, rejected, cast}`, the figures that count once the submission is `verified`, and `null` in any other state and for kinds other than `result`.
- `others`: the other submissions about the same station, contest and stream, oldest first, without rejected ones: `[{id, kind, status, mine, votes, valid, rejected, cast, sameFigures}]`. The figures are the ones that stand, with `votes` as `{candidateId: number}`, and `votes` is `null` for kinds other than `result`. `sameFigures` is `true` when both are results and every figure is the same. A report about a whole station is not listed here, and has none itself: `[]`.
- `photosPublic`: whether the photos may be shown on the public page.
- `decisions`: `[{action, reason, changes, by, at}]`, oldest first. `changes` is `[{field, from, to}]`, what a correction changed, and `[]` otherwise. `by` is `{id, displayName}` for an owner or manager, and `null` for a checker.

The four flags about figures in [RESULTS.md](RESULTS.md) are also worked out from the figures that stand, so a correction can clear a warning or raise one.

Two more words can appear in `flags`, on every entry and on one submission. Both are worked out anew each time, from the figures that stand, and never involve rejected submissions.

| Flag | When |
| --- | --- |
| `reports_differ` | Another submission about the same station, contest and stream has other figures, or one of the two is a result and the other says there was no form. It appears on both |
| `station_more_votes_than_voters` | This result and the other streams of the station for this contest have more votes cast together than the station has registered voters. For each other stream, the `verified` result is meant, or else the largest. It needs at least two streams with results. Without `cast`, valid (or else all the candidates) plus rejected is taken instead, as for `more_votes_than_voters` |

## Reading the photo

The reading starts when a result arrives and never delays or refuses it. The reader is never told what the collector typed. If it fails, it is tried again, 3 times in all. With reading switched off or failed, results can still be checked by eye.

## Checking

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:id/checks/next` | owner, manager, checker | `{}` | `200 {submissionId, waiting}` |
| `POST /api/tallies/:id/submissions/:submissionId/decisions` | owner, manager, checker | see below | `201 {status, version}` |

- `next` gives the oldest `waiting` submission that the caller did not send, whose standing figures are not the caller's own correction, and that nobody else is checking, or `null`. It is then kept for the caller for 10 minutes, and asking again within that time gives the same one until it is decided. `waiting` is how many the caller could still check, including this one and without those kept for others. It stops counting at 1,000. Being kept for someone does not stop another person from deciding.
- **Nobody can decide about their own submission**: `403 forbidden`, whatever their role is now.
- **Nobody can confirm their own correction**: `403 forbidden`. They can still correct it again, dispute it or, as an owner or manager, reject it.

A decision is `{action, version, reason, resolved, comparedByEye, photosPublic, votes, valid, rejected, cast}`:

| `action` | Who, and from which state | Then |
| --- | --- | --- |
| `confirm` | anyone from `waiting`; owner or manager from `disputed` | `verified`, with the figures that stand, or `repeated` (see below) |
| `correct` | anyone from `waiting`; owner or manager from `disputed`, `verified` or `repeated` | `waiting`, with the figures in the decision as the ones that stand. Someone else confirms them. Until then the submission does not count, even when it did before |
| `dispute` | anyone from `waiting` | `disputed`, for a manager to settle |
| `reject` | owner or manager from every state but `rejected` | `rejected`: it does not count |

- From another state it is `409 conflict`. A checker who tries `reject`, or anything on a `disputed`, `verified` or `repeated` submission, gets `403 forbidden`.
- `version` is the one the caller was looking at. If anything changed since, it is `409 conflict` and nothing is saved.
- `reason` is 3 to 500 characters, required for `correct`, `dispute` and `reject`, and optional for `confirm`.
- To `confirm` or `correct` a `result`, `resolved` lists the `field` of every `different` entry in the comparison, no more and no fewer (`400`, `field: "resolved"`), and may be left out when there is none. If any entry is `unclear`, `comparedByEye` must be `true` (`400`, `field: "comparedByEye"`).
- `correct` is only for a `result` (`400` otherwise), and needs `votes`, `valid`, `rejected` and `cast` under the same rules as a submission: every candidate, and `null` for a total that the form does not show. At least one figure must differ from the ones that stand now (`400`). The other actions ignore these keys.
- What the collector typed never changes. A correction is kept beside it.
- `photosPublic` belongs to `confirm` and is `true` or `false` (`400`, `field: "photosPublic"`). It means something for a `result` only. `true` says that this person looked at the photos and that they show no face and no private detail such as an ID or phone number. Left out, it is `false`: photos stay private unless someone says otherwise. Every other action makes it `false` again.
- For one station, contest and stream, only one submission counts. When another one is `verified` already:
  - to `confirm` one that says the same makes it `repeated`: a result with exactly the same figures, or a second `no_form`. It does not count again, and its photos never become public;
  - to `confirm` one that says something else is `409 conflict`. A checker disputes it, and a manager then corrects or rejects one of the two.
- When the `verified` submission is corrected or rejected, every `repeated` one of that form goes back to `waiting` in the same moment, and its `version` changes. The log notes the decision that caused it, and nothing for these.
- None of this applies to reports about a whole station.

`POST /api/tallies/:id/submissions/:submissionId/photos` with `{shown}` (owner, manager; `200 {photosPublic}`) changes `photosPublic` of a `verified` result later, for example when a face was missed, and with it the `version`. From another state, or for another kind, it is `409`, and asking for what is already so changes nothing. Whoever sent the submission can hide its photos but not show them: `shown: true` is `403` for them, whatever the state.

## The activity log

Everything that changes a team or its tallies is noted, in the same transaction as the change itself. Nothing in the log can be changed or deleted.

| Request | Who | Success |
| --- | --- | --- |
| `GET /api/teams/:id/log?tallyId=&cursor=&limit=` | owner, manager | `200 {entries, nextCursor}` |
| `GET /api/teams/:id/log/check` | owner, manager | `200 {ok, entries, lastHash, brokenAt}` |

- Newest first. `limit` is 1 to 100 and 50 by default.
- An entry is `{position, at, by, person, tallyId, action, detail, previousHash, hash}`. `by` is `{id, displayName}`. `person` is the name of the member that the change is about, when `detail` has a `userId`, and `null` otherwise. `position`, `previousHash` and `hash` are `null` for a moment after an entry is written, until it is linked to the one before. `tallyId` is `null` for changes to the team itself.
- `action` is one of: `team.create`, `team.rename`, `member.join`, `member.role`, `member.remove`, `member.sign_out`, `invitation.create`, `invitation.cancel`, `tally.create`, `tally.edit`, `tally.delete`, `tally.status`, `template.publish`, `template.delete`, `stations.import`, `contest.create`, `contest.edit`, `contest.delete`, `assignment.add`, `assignment.remove`, `submission.receive`, `submission.decide`, and `submission.photos`, with `{submissionId, shown}`.
- `detail` is an object that says what changed. For a submission and a decision it holds a fingerprint of the figures and not the figures themselves. A random value that is kept with the submission, and deleted with it, is part of the fingerprint, so nobody can work deleted practice results out from the log. It never holds an invitation token.
- A request that was refused or changed nothing leaves no entry. Neither does a repeat of something already received.
- Positions count from 1 for each team, without gaps. `hash` is the SHA-256, in lower case hexadecimal, of the UTF-8 text `JSON.stringify([previousHash, position, at, userId, tallyId, action, detail])`, where `detail` is the object exactly as returned. `previousHash` of the first entry is 64 zeros. So anyone with a copy can check it.
- `check` reads the whole log again. `ok` is false if anything was altered or taken out, and `brokenAt` is then the first position that does not fit. `lastHash` is worth writing down somewhere else: nobody can then replace the whole log unnoticed.
