# Design decisions

This page explains why Vhota works the way it does: what was chosen, why, and what the choice costs. The reasons come from the [specification](SPECIFICATION.md), the code and the notes kept while the first version was built. Where no reason was written down, this page says so instead of inventing one.

To change one of these, open an issue first and say which cost has become too high. When a decision changes, update its entry here in the same pull request.

- [What Vhota is](#what-vhota-is): [only a count](#1-vhota-only-counts), [MIT](#2-the-licence-is-mit), [web app](#3-a-web-app-comes-first)
- [How it is built](#how-it-is-built): [Cloudflare](#4-it-runs-on-cloudflare), [snapshots](#5-the-public-page-asks-for-shared-snapshots)
- [Setting up a count](#setting-up-a-count): [station lists](#6-teams-bring-their-own-station-list-or-copy-one), [rounds](#7-a-count-moves-through-rounds)
- [Getting the count right](#getting-the-count-right): [two people](#8-two-people-stand-behind-every-figure), [photo reader](#9-the-photo-reader-only-points-things-out), [warnings](#10-warnings-never-block-a-result), [one form](#11-one-form-counts-once), [totals](#12-only-verified-forms-are-added-up-and-gaps-are-shown), [the log](#13-every-change-is-in-a-linked-log)
- [Protecting people](#protecting-people): [accounts](#14-accounts-need-no-email-address-or-phone-number), [sealing](#15-results-are-sealed-on-the-phone), [location](#16-only-the-distance-is-kept-never-the-place), [photos](#17-form-photos-stay-private-until-someone-clears-them), [request logs](#18-vhota-keeps-no-request-logs)
- [Publishing](#publishing): [private first](#19-every-count-starts-private), [no winner](#20-the-count-is-unofficial-and-names-no-winner), [official results](#21-official-results-are-kept-apart), [taking pages down](#22-the-people-who-run-a-copy-can-take-a-page-down)
- [Choices without a recorded reason](#choices-without-a-recorded-reason)

## What Vhota is

### 1. Vhota only counts

**Choice.** Vhota began as an idea for a much wider election data platform, with politician profiles, promise tracking and public finance. It was cut down to one job: a team collects results from polling stations, checks them and shows them.

**Why.** One job is a manageable size for a free project. It also needs no election data of its own, because each team brings its own.

**Cost.** Anything beyond a count belongs in another project. Vhota can be a source for it, through the downloads and the public API.

### 2. The licence is MIT

**Choice.** Anyone can use, change and share Vhota, also in software that is not open.

**Why.** Whoever changes it decides how to use it.

**Considered.** AGPL-3.0, which would make anyone who runs a changed version as a service share the changes. The argument for it was that people should be able to inspect the software that counts votes.

**Cost.** Someone can run a changed copy and not say so. Trust in a count therefore has to come from its photos, downloads and corrections, which anyone can compare, and not from the name of the software.

### 3. A web app comes first

**Choice.** One web app for phones and computers, which can be installed from the browser. Separate apps for Android and others can follow and use the same server.

**Why.** One app covers Android, iPhone and computers, and there is no app store between a team and its tool.

**Cost.** A browser can clear a site's stored data when a phone runs out of space. Vhota asks for lasting storage and warns when it does not get it. Results are only sent while the app is open. A native app could do better on both.

## How it is built

### 4. It runs on Cloudflare

**Choice.** The server is one Cloudflare Worker in TypeScript, with D1 (SQLite) for data and R2 for photos.

**Why.** The project's maintainer already used Cloudflare. The server, the database and the files are in one place, there is no machine to look after, and the same database runs on a laptop for development and tests. TypeScript on both sides means contributors need one language, and the phone and the server can share the same rules.

**Considered.** A server at a privacy-focused host in the Netherlands, with Cloudflare only in front of the public page, so that collectors' traffic would not pass through Cloudflare. Hosting in the country that holds the election was ruled out, because local authorities could seize the machine. GitHub Pages cannot run a server.

**Cost.**

- Cloudflare can see the traffic and holds the data. [SECURITY.md](../SECURITY.md) says what that means.
- The code uses D1, R2 and Workers directly, so another host would need changes.
- It needs the paid Workers plan. The free plan allows 10 ms of processing for each request, and checking a password took about 180 ms when it was measured. Weakening the password protection to fit was rejected.
- A Worker has little memory, so a tally can have at most 50,000 stations. Larger countries need the import to be split into parts.

### 5. The public page asks for shared snapshots

**Choice.** The page asks for new figures about every 5 seconds. The server works an answer out once, keeps it, and gives everyone the same one until something changes.

**Why.** Many people can watch without the database adding everything up for each of them.

**Cost.** What visitors see can be up to 5 seconds old. That is also true just after a tally is made private. The target of 10,000 people watching at once has not been tested on Cloudflare.

## Setting up a count

### 6. Teams bring their own station list, or copy one

**Choice.** A team uploads a spreadsheet, or starts from a list that another team has shared. Each country names its own levels, from 2 to 8, such as province, district, ward and station.

**Why.** Offering only ready-made lists would shut out every country nobody has prepared, and station lists change between elections. Offering only uploads would make every team repeat the same work.

**Cost.** Nobody checks shared lists. Each one shows its source, its date and the team that shared it, and the app tells people to compare it with the official list. A copy is fully separate, so a later fix to the original does not reach it.

### 7. A count moves through rounds

**Choice.** Setup, practice, open, closed. Stations and contests are locked outside setup. Leaving practice deletes every practice result.

**Why.** Teams need to rehearse without any risk that practice figures reach the real count, and what a result refers to must not change under it. A phone that was offline when practice ended asks the collector whether a result is real, because a real result marked as practice would be lost.

**Cost.** Once a real result has arrived, a wrong station or candidate can no longer be fixed in the app. That is why the practice round matters.

## Getting the count right

### 8. Two people stand behind every figure

**Choice.** A figure counts only when one person has entered it and another has compared it with the photo. Nobody can check their own result, whatever their role. A correction is treated the same way: someone else has to confirm it.

**Why.** It catches slips, and it stops one person from changing the count alone. At first a checker's correction counted at once. A review showed that one person could then turn 10 votes into 900, so that was changed.

**Considered.** Having the second person type all the figures without seeing the first entry. Instead, the system compares the photo with the typed figures, and the second person looks at the differences. That is less typing on election night, but a checker who sees the typed figures can be led by them. The app therefore asks the checker to tick every difference, and to say that they compared by eye whatever could not be read.

**Cost.** A team needs at least two people, and a third as soon as a checker corrects something, because neither the sender nor the corrector can confirm it. Two people who work together can still enter a false result.

### 9. The photo reader only points things out

**Choice.** A model on Cloudflare, Clairic, reads the figures in the photo. It is told the contest and the candidates, never what the collector typed. It never fills in, changes or approves a figure. Below 90% certainty a figure counts as unread.

**Why.** An independent reading is only useful if it does not know the answer that it is compared with. This model needs no marked-up blank form, so any form layout works without setup. The count goes on when reading fails or is switched off.

**Considered.** [kawalc1](https://github.com/SamTheisens/kawalc1), an open source reader made for Indonesian forms.

**Cost.** Photos are sent to Workers AI. **The reader has not been tried on a real form yet**, so nobody knows how often it is right. It is off unless whoever runs the copy switches it on.

### 10. Warnings never block a result

**Choice.** When the figures do not add up, or there are more votes than voters, the collector is asked to look again and can then save. The result is kept as written and shown publicly with "Error on the form".

**Why.** Official forms contain real mistakes. In Kenya in 2022, a newspaper found forms with addition errors among a sample of 233. Correcting them quietly would hide what the form says.

**Cost.** Checkers have to tell a mistake on the form from a mistake in typing.

A collector can also report that no form was posted, that access was refused or that the station did not open. That is a result in itself: in Uganda in 2011, researchers found no posted tally at most of the polling centres they sampled.

### 11. One form counts once

**Choice.** Every report of a form is kept. When two say the same, one counts and the other is marked as a repeat. When they differ, the checker sees where, and a second one cannot be verified until a manager has corrected or rejected one of the two.

**Why.** Before this, the first report that was checked counted, and nobody was told that another one said something else.

**Cost.** Contradictions wait for a manager, so a team needs one who is available on the night.

### 12. Only verified forms are added up, and gaps are shown

**Choice.** Totals hold every verified form and nothing else. The page says how many stations in them are not finished, and how many forms do not show a total.

**Why.** Showing unchecked results would be faster but riskier. Early totals mislead easily, because the first stations to report are rarely typical, so the share of stations verified is shown beside them. A missing total used to be added as zero without saying so.

**Cost.** The public figures run behind what has arrived.

### 13. Every change is in a linked log

**Choice.** Each change to a team or a tally is noted in the same transaction as the change. Each entry holds a fingerprint of the one before, and the database refuses to change or delete entries. For results, the log holds a fingerprint of the figures and not the figures.

**Why.** A team has to be able to notice when an insider alters something. The fingerprint uses a random value that is deleted together with the result, so deleted practice results cannot be worked out from the log.

**Cost.** Someone who controls the database could replace the whole log. A team only notices that if it kept the code from "Check the log" somewhere else. The log stays when a tally is deleted.

## Protecting people

In Zimbabwe in 2023, police [arrested nearly 40 staff and volunteers](https://www.hrw.org/world-report/2024/country-chapters/zimbabwe) of observer groups on election night, and took laptops and phones. The choices below start from there.

### 14. Accounts need no email address or phone number

**Choice.** A username, a name the team sees, and a password. Someone who forgets the password uses a recovery code that was shown once.

**Why.** What Vhota does not have cannot be leaked or demanded.

**Cost.** Someone who loses both the password and the code has lost the account. There is no second factor at sign-in. Anyone can open several accounts, so two accounts are not proof of two people.

### 15. Results are sealed on the phone

**Choice.** As soon as a result is saved, the phone encrypts the figures and photos with a public key of the tally. Only the server can open them. They are deleted from the phone once the server has them.

**Why.** A phone can be lost or taken before there is a connection. Neither whoever holds it nor the collector can then read what is waiting.

**Cost.** The collector cannot look at or change a saved result, only send another. The station, the contest and the time of a waiting result are not sealed. The keys come from the server's `APP_SECRET`, so changing that makes results still waiting on phones unreadable.

### 16. Only the distance is kept, never the place

**Choice.** A collector can choose to send how far they are from the station. The server works out the distance and does not store the location.

**Why.** The distance is enough to notice a result sent from far away. A stored location would show where a person was.

**Cost.** It is optional and a phone can lie about it, so it is a hint and not proof.

### 17. Form photos stay private until someone clears them

**Choice.** The checker is asked whether a photo shows a face or a private detail. Only photos cleared by that person become public. Place, time and phone details are removed from every photo before it is stored.

**Why.** Photos are the best evidence there is, but they can show the people in the room. Before this, verified photos became public without anyone being asked.

**Cost.** Some results are public without their photo. The page says so. It depends on a person noticing.

### 18. Vhota keeps no request logs

**Choice.** Cloudflare's logging is off for the Worker. Unexpected errors are written with their type only, never with the message, because that could hold what someone typed. To slow down password guessing, a keyed hash stands in for the network address.

**Why.** Logs could identify collectors.

**Cost.** Faults on a live copy are harder to find.

## Publishing

### 19. Every count starts private

**Choice.** Only the owner can publish, and has to confirm that they checked the law first. Practice results can never be public.

**Why.** Publishing before the official results is an offence in some countries. Zimbabwe's commission [warned in 2023](https://news.pindula.co.zw/2023/08/20/zec-its-illegal-to-prematurely-announce-election-results-before-zecs-official-announcement) of fines, prison or both.

**Cost.** Vhota cannot tell a team whether its count is legal. The tick box is a reminder, not legal advice.

### 20. The count is unofficial and names no winner

**Choice.** Every page and widget names the team and says that the count is unofficial. Corrections are shown with the old figure, the new one and the reason. No page names a member of the team.

**Why.** Readers should know whose count it is and be able to check it. Someone could also invent a count to spread false results, and photos and a named team make that harder.

**Cost.** The reason for a correction is public, so checkers must not name anyone in it. The screen says so.

### 21. Official results are kept apart

**Choice.** A team can upload the official figures and see where they differ from its own. They never enter Vhota's totals. A place is compared only when every form there is verified. Stations are matched by their code, never by name alone, and rows that fit nothing are listed. The owner decides whether the comparison is public.

**Why.** The two counts are only worth comparing while they are independent. Guessing at a match would create differences that are not there. The comparison is part of the first release because the maintainer asked for it. Fixing the count came first, because a comparison is only as good as the count.

**Cost.** Someone has to match the columns by hand, and a wrong match looks like a difference in votes. The app calls a difference "something to look into" and never proof that anyone did wrong. It covers only the election being counted, not earlier ones.

### 22. The people who run a copy can take a page down

**Choice.** Visitors can report a public page. Operators, named by account id in the server's settings, can suspend it with a reason that the team sees. The team keeps its data and can go on working.

**Why.** An open tool can be used to spread an invented count. Operators are named by id because anyone could register a free username.

**Cost.** Whoever runs a copy has power over what is public on it. A team that does not accept that can run its own.

## Choices without a recorded reason

These work, but nobody wrote down why it was this and not something else. They are good places to ask questions or bring evidence.

- **The numbers:** 2 km before a phone counts as far from a station, 90% certainty for the photo reader, 10 minutes to hold a result for a checker, 30 days for a session, 6 MB for a photo, 20 reports of one form by one person.
- **The libraries:** React, React Router and Hono.
- **English only.** Translations are planned, but the screens are not prepared for them yet.
- **Not merging the counts of different teams.** The specification rules it out without saying why.
- **The log and accounts cannot be deleted in the app.** The code relies on accounts never being deleted, because results refer to them.
