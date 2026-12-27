# Security and privacy

Vhota is used by people who may be watched, arrested or lied about because of a count. This page says what Vhota does to protect them, what it cannot do, and how to report a weakness.

**Vhota is in early development. It has had no independent security audit and has not run in a real election. Do not rely on it to keep anyone safe yet.**

## Report a weakness

Please do not describe a weakness in a public issue.

1. Open the repository's [security page](https://github.com/Vhota/tally-web/security) and choose **Report a vulnerability**. Only the maintainers can read it.
2. If you do not see that button, open an [issue](https://github.com/Vhota/tally-web/issues) that says only that you have a security report and need a private way to send it. Give no details.

Say what someone could do with it, how to repeat it, and which version you looked at. Test on your own copy, never on one that belongs to someone else or holds a real count. There is no reward programme and no promised response time. Fixes go into the `main` branch, which is the only supported version.

## What Vhota protects against

| Risk | What Vhota does |
| --- | --- |
| A phone is lost or taken | Unsent figures and photos are sealed, so nobody can read them on the phone. Sent ones are deleted from the app. A manager can sign a person out on every device |
| Collectors are identified in public | No page, download or public answer names a member. Place, time and phone details are removed from photos. Photos stay private until a checker clears them |
| One person changes the count | Someone else has to confirm every figure, also a correction. Nobody can check their own result |
| Someone alters the record | Every change is in a log in which each entry is linked to the one before |
| A stranger looks for a private count | Private tallies answer as if they did not exist |
| Passwords are guessed or stolen | Passwords are stored with scrypt, and session tokens and invitations only as hashes. More than 10 wrong tries for a username from one address in 15 minutes are refused |
| Another website acts for someone signed in | Requests from other sites are refused, and the session cookie is never sent with them |
| Someone invents a count | Pages name the team, say "unofficial" and show corrections. Visitors can report a page, and the operator can take it down |

## What Vhota does not protect against

- **The people who run the copy.** The server opens every result, so whoever controls the Cloudflare account can read everything in the database and all photos, and change them. This is not end-to-end encryption. If your team cannot trust an operator, run [your own copy](docs/DEPLOYING.md).
- **Cloudflare, and anyone who can compel it.** It carries the traffic, sees network addresses and stores the data.
- **An open phone.** Whoever holds a phone that is unlocked and signed in can see the team's name, the collector's stations and which forms were sent. Use a screen lock.
- **Someone watching the network.** The connection is encrypted, but an observer can see that a phone uses this website.
- **People working together.** A collector and a checker who agree can enter a false result, or one person with two accounts. Vhota cannot know who is behind an account. The photo is then the only evidence.
- **A false form.** Vhota shows what a photo shows. It cannot tell whether the form is real.
- **A leaked invitation.** Whoever opens an invitation link first can join. Links expire and can be cancelled, and a manager sees who joined.
- **Copies.** Once a photo or figure has been public, others may have saved it. Making a page private does not bring it back.
- **A large attack.** There are limits on signing in, downloads and reports, and public answers are shared. No load test has been done on Cloudflare.
- **The law.** Collecting or publishing results may be an offence where you are. Get local legal advice first.

There is no second factor at sign-in. A collector's typed notes and a checker's reasons are stored as written, and **reasons for corrections become public**, so they must name no one.

## What is stored

| What | Who can see it in the app | How long |
| --- | --- | --- |
| Username and the name the team sees | Owners and managers of the person's teams. In a tally, checkers do not see who sent a result | Always. An account cannot be deleted in the app |
| Password and recovery code, as hashes | Nobody | Until changed |
| Sessions, as hashes | Nobody | 30 days, or until signed out |
| Results, notes, decisions and photos | Owners, managers and checkers of the team. The public sees verified figures, corrections and cleared photos of a published tally | Until the owner deletes the tally. Practice results go when practice ends |
| Distance from the station, if the collector agreed to send it | Owners, managers and checkers | As long as the result |
| The activity log, with names and times | Owners and managers | Always. It cannot be deleted, also when the tally is |
| A keyed hash of a network address with each sign-in, sign-up, download or report | Nobody | Deleted at the next attempt by anyone, once it is an hour old |
| Reports about public pages | The operator | Until the operator deletes them. Nothing about the sender is kept with them |

Vhota asks for no email address, phone number or real name. A location is used once to work out the distance and is not stored. There are no trackers and nothing is loaded from other websites.

Deleted data can still be restored by whoever controls the Cloudflare account for up to 30 days, because D1 [keeps earlier states](https://developers.cloudflare.com/d1/reference/time-travel/). With photo reading switched on, photos are also sent to Workers AI. Cloudflare's page for [the model](https://developers.cloudflare.com/workers-ai/models/clairic/) says that it keeps nothing.

### On a collector's phone

| Sealed, so nobody can read it there | Not sealed |
| --- | --- |
| Figures, photos, notes and location of results waiting to be sent | Which station, contest and stream each waiting result is about, and when it was saved |
| | The team, the assigned stations and candidates, and which forms were already sent |

Signing out deletes the second row on the right. Waiting results stay until they are sent. A photo taken with the phone's own camera app also stays in its gallery, with whatever the camera adds, and Vhota cannot delete that one.

## How it works, for reviewers

- **Sealing** (`src/shared/seal.ts`): ECDH on P-256 with a new key for every message, HKDF-SHA-256 and AES-256-GCM. The tally, the person and the id are bound to the message. The private key of a tally is worked out from `APP_SECRET`, so whoever has that secret can open a sealed result. The format is in [RESULTS.md](docs/RESULTS.md#sealing).
- **Passwords** (`src/server/crypto.ts`): scrypt with N=2^15, r=8, p=3. An unknown username takes as long as a wrong password.
- **Sessions**: a random token in a `__Host-` cookie that is HttpOnly, Secure and SameSite=Strict. Every request that changes something also needs the header `X-Vhota`, and its `Origin` has to match.
- **Permissions** (`src/server/access.ts`): checked at the start of a request and again inside the transaction that writes.
- **Photos** (`src/server/photos.ts`): a JPEG is rebuilt from only the parts needed to show it.
- **The page**: `public/_headers` allows scripts, styles and connections from the site itself only. Only the widget can be shown inside another website.
- **The log**: how to check it yourself is in [CHECKING.md](docs/CHECKING.md#the-activity-log). Database triggers refuse changes, but someone with full access to the database can remove those. Keep the last code of the log elsewhere.

A review is most useful for sealing, permissions, public answers for private tallies, and what a seized phone gives away.
