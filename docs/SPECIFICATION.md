# Specification of the first release

What the first release should do, how to tell that it does, and what is still missing. This page was written before the code and has been updated with it. The exact rules are in [API.md](API.md) and the pages that follow it, and the reasons in [DECISIONS.md](DECISIONS.md).

## Summary

Vhota is free, open source software that lets any team, anywhere, run its own count of an election. Collectors photograph and type in each polling station's results form, a second person checks it, and verified results appear on a live public page.

The first release has teams, polling station setup, phone capture that works offline, photo reading, checking, a public results page, downloads and a comparison with the official results. Totals are always labelled unofficial.

## What earlier projects teach

| Example | What happened | What Vhota does |
| --- | --- | --- |
| [KawalPemilu, Indonesia, 2014](https://www.kr-asia.com/kawalpemilu-returns-to-monitor-the-indonesian-election-with-the-help-of-technology-and-crowdsourcing) | About 700 volunteers came within 0.14% of the official count | Uses the same core: a photo of the posted form and typed figures |
| [KawalPemilu, 2024](https://www.thejakartapost.com/indonesia/2024/02/13/kawalpemilu-has-returned-how-can-i-participate) | Photos of the forms were shown beside the typed results | Shows the photo beside a published result, once a checker says it shows no face or private detail |
| [Kenya, 2022](https://nation.africa/kenya/news/politics/sample-of-forms-34a-reveals-errors-in-presidential-tally-3925620) | A newspaper sampled 233 official forms and found addition errors | Records the form as written and marks the error, and never corrects it silently |
| [Uganda, 2011](https://www.povertyactionlab.org/print/pdf/node/2165?lang=en) | Researchers photographed forms at polling centres. Most had posted no tally | Lets a collector report "no form was posted" as a result in itself |
| [Zimbabwe, 2023](https://www.hrw.org/world-report/2024/country-chapters/zimbabwe) | Police arrested nearly 40 observer staff and volunteers and took laptops and phones | Treats the safety of collectors and lost phones as core requirements |

## Roles

Nobody can check their own submission or confirm their own correction, whatever their role.

| Role | Can do |
| --- | --- |
| Owner | Everything a manager can. Create tallies, move them between rounds, publish, and choose who is a manager |
| Manager | Set up stations and contests, invite people, assign stations, check results and settle disputes |
| Collector | Send results for the stations assigned to them, and nothing else |
| Checker | Compare typed figures with the photo |
| Visitor | See published results, photos and downloads without an account |

## How a team runs a count

1. The owner creates a team and a tally.
2. A manager loads the polling stations and adds the contests and candidates.
3. The manager invites people with a link or QR code, and assigns stations to collectors.
4. The team runs a practice round. Its results are deleted before the real count.
5. On election night, collectors send forms and checkers verify them.
6. If the owner has published the tally, the public page updates as results are verified.
7. The owner closes the tally, and can compare it with the official results.

## When the release is ready

"Tested" means by an automatic test on a computer. Nothing here has been shown on Cloudflare, on a real phone or with real results forms.

| Id | The release passes when | Now |
| --- | --- | --- |
| SET-1 | A new user creates a team and a tally, and imports 50,000 stations | Tested |
| SET-2 | An import with duplicate codes or missing areas is rejected, with the row numbers listed | Tested |
| SET-3 | A copied station list can change without affecting the original | Tested |
| CAP-1 | A collector completes a result in flight mode, restarts the phone, reconnects, and it arrives exactly once | Tested in Chrome on a computer, not on a phone |
| CAP-2 | A collector cannot send a result for a station that is not assigned to them | Tested |
| CAP-3 | Each automatic check speaks up on a bad form and stays quiet on a good one | Tested |
| CHK-1 | Nobody can check their own submission, even by calling the API directly | Tested |
| CHK-2 | Every difference between the photo and the typed figures is shown to the checker, and none reaches the public totals until a second person has settled it | Tested with stand-in readings |
| OCR-1 | With photo reading switched off, results can still be verified | Tested |
| OCR-2 | The accuracy of photo reading is measured on a fixed set of real form photos and published with each release | **Not done.** Real photos are needed |
| PUB-1 | A verified result is on the public page within 10 seconds | Tested on a computer |
| PUB-2 | Public totals equal the sum of verified forms, and the page says which stations are unfinished and which figures are missing | Tested |
| PUB-3 | The public page stays usable with 10,000 people watching at once | **Not tested** |
| OFF-1 | Every difference between verified and official figures is listed, and official figures never change Vhota's own totals | Tested |
| OFF-2 | Uploading the same file twice changes nothing, and rows that match no station or area are listed | Tested |
| SEC-1 | A private tally cannot be seen through its page, API, photos or downloads | Tested |
| SEC-2 | Public photos hold no location or device data | Tested |
| SEC-3 | Any edit to an old log entry is detected | Tested |

The figures of 10 seconds, 10,000 people and 50,000 stations were proposals and not measured needs.

## Still to do

- A first deployment to Cloudflare, and a trial on real Android phones and iPhones.
- Photo reading on real forms, and a report on how accurate it is.
- A load test, and an independent security review.
- Translations.
- A mock election with real people. It needs a first country and a sample of its results form.
- A warning when a photo cuts off part of the form. The app only warns about dark, blurred and small photos.
- Downloads in the [NIST election results format](https://pages.nist.gov/ElectionResultsReporting/) where it fits. Today they are plain CSV and JSON.
- More than 50,000 stations in one tally.

Results of past elections, merging the counts of different teams, and declaring winners are not part of the first release.
