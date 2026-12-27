# Vhota API, stage 1: teams, roles and polling station setup

This is the contract between the server, the screens and the acceptance tests. When the code and this file disagree, one of them has a bug.

## Conventions

- Every path starts with `/api`. Bodies and responses are JSON, in camelCase.
- Every request that is not a GET must send the header `X-Vhota: 1`, otherwise `403 csrf`. If an `Origin` header is present it must match the site's own origin, otherwise `403 csrf`.
- Signing in sets a cookie named `__Host-vhota` (HttpOnly, Secure, SameSite=Strict, Path=/).
- Errors look like `{"error":{"code":"invalid","message":"…","field":"name"}}`. `field` is optional.

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid` | The input is malformed or breaks a rule |
| 401 | `unauthenticated` | Not signed in |
| 401 | `bad_credentials` | Wrong username, password or recovery code. The same answer whichever is wrong |
| 403 | `forbidden` | A team member whose role does not allow this |
| 403 | `csrf` | Missing `X-Vhota` header or foreign `Origin` |
| 404 | `not_found` | Does not exist, **or the caller is not a member of the team that owns it** |
| 409 | `conflict` | Clashes with the current state |
| 413 | `too_large` | Body is over the limit (100 KB; 30 MB for an import) |
| 422 | `import_errors` | The station import was rejected |
| 429 | `too_many_attempts` | Slow down |
| 503 | `busy` | Many people are asking for the same public answer. Try again in a moment |

- Text is trimmed, runs of whitespace become one space, and Unicode is normalised to NFC. Unless stated, names are 1 to 120 characters after that.
- Timestamps are ISO 8601 UTC strings. IDs of users, teams, tallies, templates, invitations and contests are opaque strings. Area and station IDs are integers that are unique only within one tally.
- Throttling is per client address, read from `CF-Connecting-IP`. Tests should send a different value for each user.

## Accounts

No email address or phone number is ever asked for.

| Request | Body | Success |
| --- | --- | --- |
| `POST /api/auth/register` | `{username, displayName, password}` | `201 {user, recoveryCode}`, signs in |
| `POST /api/auth/login` | `{username, password}` | `200 {user}`, signs in |
| `POST /api/auth/logout` | none | `204`, ends this session |
| `POST /api/auth/logout-all` | none | `204`, ends every session of this user |
| `POST /api/auth/password` | `{currentPassword, newPassword}` | `204`, ends every other session |
| `POST /api/auth/recover` | `{username, recoveryCode, newPassword}` | `200 {user, recoveryCode}`: a new code, the old one stops working, every earlier session ends, signs in |
| `POST /api/auth/recovery-code` | `{password}` | `200 {recoveryCode}`: a new code, the old one stops working |
| `GET /api/me` | | `200 {user, teams:[{id, name, role}]}` |

- `user` is `{id, username, displayName}`.
- `username`: 3 to 30 characters from `a-z 0-9 _ -`, stored in lower case, unique ignoring case (`409 conflict` when taken).
- `displayName`: 1 to 60 characters. `password`: 12 to 200 characters, and not equal to the username.
- Signing in, recovering and changing a password all check that nothing changed in between, so no session opened with an old password survives.
- A session lasts 30 days. A password is used exactly as typed, with no trimming.
- More than 10 failed logins or recoveries for one username from one address in 15 minutes gives `429`, even if the next password is right. Another address is not affected, so an attacker cannot lock someone out. IPv6 addresses count as one per /64. One address can make 300 registration attempts an hour, whether or not the name was free.

## Teams and members

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/teams` | anyone signed in | `{name}` | `201 {team:{id, name, role:"owner"}}` |
| `GET /api/teams/:teamId` | member | | `200 {team:{id, name, role}, tallies:[tally]}` |
| `PATCH /api/teams/:teamId` | owner | `{name}` | `200 {team}` |
| `GET /api/teams/:teamId/members` | owner, manager | | `200 {members:[{userId, username, displayName, role, joinedAt}]}` |
| `PATCH /api/teams/:teamId/members/:userId` | owner | `{role}` | `200 {member}` |
| `DELETE /api/teams/:teamId/members/:userId` | see below | | `204` |

- Roles are `owner`, `manager`, `collector`, `checker`. Each member has one role in a team.
- An owner can remove anyone. A manager can remove collectors and checkers only. Anyone can remove themselves (leave).
- A team always keeps at least one owner: removing or demoting the last one gives `409 conflict`.
- A removed member loses access at once. Removing a member, or changing their role away from `collector`, deletes their station assignments.
- When someone else removes a person, when an owner or manager leaves, or when an owner or manager gets another role, every open invitation of the team is cancelled, because they may have kept a link.
- A role is checked again in the same transaction as every change, so losing it while a request is under way stops that request.

## Invitations

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/teams/:teamId/invitations` | owner, manager | `{role, maxUses?, expiresInHours?}` | `201 {invitation, token}` |
| `GET /api/teams/:teamId/invitations` | owner, manager | | `200 {invitations:[invitation]}`, active ones only, never the token |
| `DELETE /api/teams/:teamId/invitations/:id` | owner, manager | | `204`, the link stops working |
| `POST /api/invitations/preview` | anyone, no sign-in | `{token}` | `200 {teamName, role}` |
| `POST /api/invitations/accept` | anyone signed in | `{token}` | `200 {team:{id, name, role}}` |

- `invitation` is `{id, role, maxUses, uses, expiresAt, createdAt}`. `maxUses` is 1 to 1000, default 1. `expiresInHours` is 1 to 720, default 72.
- `role` can be `manager`, `collector` or `checker`. Only an owner can invite a manager (`403` otherwise). `owner` is `400 invalid`.
- An unknown, revoked, expired or used-up token gives `404 not_found` on both preview and accept.
- Accepting when already a member gives `409 conflict`, changes nothing and does not use up the invitation.

## Tallies

A `tally` is `{id, teamId, name, country, electionDate, levels, stationCount, status, visibility, createdAt}`.

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/teams/:teamId/tallies` | owner | `{name, country, electionDate, levels}` or `{name, country, electionDate, templateId}` | `201 {tally}` |
| `GET /api/tallies/:tallyId` | member | | `200 {tally, role}` |
| `PATCH /api/tallies/:tallyId` | owner, manager | any of `{name, country, electionDate}` | `200 {tally}` |
| `DELETE /api/tallies/:tallyId` | owner | | `204` |

- `country` is a two-letter ISO code in upper case. `electionDate` is `YYYY-MM-DD` and a real date.
- `levels` is 2 to 8 distinct names (1 to 40 characters each, distinct ignoring case), from largest area to the polling station, for example `["Province","District","Ward","Station"]`. The last one is always the station itself.
- A new tally has the `status` `setup` and the `visibility` `private`. [RESULTS.md](RESULTS.md) and [PUBLISHING.md](PUBLISHING.md) say how they change.
- With `templateId`, the levels, areas and stations are copied. Sending both `levels` and `templateId`, or neither, is `400`. An unknown template is `404`.

## Areas and stations

An `area` is `{id, parentId, level, name}`; `level` 0 is the largest and `parentId` is null there. A `station` is `{id, areaId, code, name, registeredVoters, latitude, longitude, streams}`.

| Request | Who | Success |
| --- | --- | --- |
| `POST /api/tallies/:tallyId/stations/import` | owner, manager | see below |
| `GET /api/tallies/:tallyId/areas?parentId=` | owner, manager, checker | `200 {areas:[area + {stationCount}]}`: direct children, or the top level without `parentId`, sorted by name. `stationCount` includes all descendants |
| `GET /api/tallies/:tallyId/stations?areaId=&q=&cursor=&limit=` | member | `200 {stations:[station + {areaPath:["…"]}], nextCursor}` sorted by id. `nextCursor` is null on the last page |

- `areaId` includes every descendant. `q` matches part of the code or name, ignoring case for ASCII letters. `limit` is 1 to 200, default 50.
- **A collector only ever sees stations assigned to them.** For a collector, `stationCount` in a tally is the number assigned to them.

### Import

Body: `{levels, stations:[row], replace?, dryRun?}`. Each row is `{row, areas, code, name, registeredVoters?, latitude?, longitude?, streams?}`.

- `row` is the line number in the person's spreadsheet, a positive integer, used in error messages.
- `areas` lists the area names from largest to smallest, one fewer than `levels`. `levels` replaces the tally's levels.
- `code` is 1 to 60 characters, unique in the tally ignoring case. `registeredVoters` is a whole number from 0 to 1,000,000 or null. `latitude` and `longitude` are numbers in range, both or neither. `streams` is a whole number from 1 to 100, default 1.
- 1 to 50,000 rows. Areas are the same when their names match ignoring case inside the same parent.
- An import is all or nothing. Any bad row gives `422 {"error":{"code":"import_errors", "message"}, "errors":[{row, field, code, message}], "errorCount"}`. `errors` holds the first 200 in row order, and `errorCount` is the full number.
- Error `code` is one of `missing_area` (field `areas`), `missing` (field `code` or `name`), `duplicate_code` (field `code`, reported on the second and later rows; the message names the first row), `invalid` (any field).
- If the tally already has stations, the import needs `replace: true`, otherwise `409 conflict`. Replacing deletes the old areas, stations, assignments and area-specific contests' area links (those contests are deleted).
- `dryRun: true` runs every check, including the `409`, and changes nothing.
- Success is `200 {imported, areas, dryRun}`: the counts of stations and areas.

## Templates

A `template` is `{id, name, country, source, sourceDate, author, levels, stationCount, publishedAt, mine}`. `author` is the publishing team's name, never a person's. `mine` is true when the caller is an owner or manager of that team.

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `POST /api/tallies/:tallyId/template` | owner | `{name, source, sourceDate}` | `201 {template}` |
| `GET /api/templates?country=` | anyone signed in | | `200 {templates:[template]}`, newest first |
| `GET /api/templates/:id` | anyone signed in | | `200 {template}` |
| `DELETE /api/templates/:id` | owner or manager of the publishing team | | `204`; `403` for any other signed-in user |

- `source` is 1 to 300 characters saying where the list came from. `sourceDate` is `YYYY-MM-DD`.
- Publishing takes a full copy. Later changes to the tally do not change the template, changes to a copy do not change the original, and deleting a template or tally does not affect copies.
- A team can have 20 templates published at once (`409` beyond that).
- Publishing a tally with no stations is `409 conflict`.

## Contests and candidates

A `contest` is `{id, name, areaId, areaName, candidates:[{id, name, party}]}`. `areaId` null means the contest is held at every station.

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `GET /api/tallies/:tallyId/contests` | member | | `200 {contests}` in the order created |
| `POST /api/tallies/:tallyId/contests` | owner, manager | `{name, areaId?, candidates:[{name, party?}]}` | `201 {contest}` |
| `PUT /api/tallies/:tallyId/contests/:id` | owner, manager | same as POST | `200 {contest}`, replaces it |
| `DELETE /api/tallies/:tallyId/contests/:id` | owner, manager | | `204` |

- 1 to 200 candidates, kept in the order sent (the order on the results form). `party` is up to 120 characters or null. The same name and party twice, ignoring case, is `400`. An `areaId` that is not in this tally is `400`.

## Assignments

| Request | Who | Body | Success |
| --- | --- | --- | --- |
| `GET /api/tallies/:tallyId/assignments` | owner, manager | | `200 {assignments:[{userId, displayName, stationCount}], unassignedStations}`; every collector is listed, with 0 if they have none |
| `GET /api/tallies/:tallyId/assignments/:userId` | owner, manager | | `200 {stationIds:[…]}` |
| `POST /api/tallies/:tallyId/assignments` | owner, manager | `{userId, stationIds}` or `{userId, areaId}` | `200 {added}` |
| `POST /api/tallies/:tallyId/assignments/remove` | owner, manager | `{userId, stationIds}` or `{userId, areaId}` or `{userId, all:true}` | `200 {removed}` |

- The person must be a `collector` in the team, otherwise `400 invalid`. Any station or area not in the tally makes the whole request `400`. `stationIds` holds 1 to 5,000 integers.
- Several collectors can share a station. Assigning twice changes nothing and is not counted in `added`.
