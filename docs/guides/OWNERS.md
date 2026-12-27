# Guide for team owners and managers

How to run a count from the first day to the last. The owner decides about the rounds and publishing. Managers can do everything else here, and it says so where only the owner can.

> **Vhota is still being tested.** It has not run online, on real phones or in a real election yet. Use it to rehearse, and do not rely on it for a real count for now.

## Before you begin

- **Get legal advice.** In some countries it is an offence to collect results or to publish them before the official ones. People have been fined or jailed. Vhota cannot tell you what applies to you.
- **Know who runs the website that you use.** They can read everything your team sends. If that is a problem, ask someone to run [your own copy](../DEPLOYING.md).
- **Plan your people.** You need collectors for the stations, and enough checkers. Nobody can check their own result, and someone else has to confirm every correction. Have at least one manager available all night to settle disagreements, and a second owner in case you cannot be reached.
- **Plan for trouble.** Agree on how people reach you if a phone is taken, access is refused or the site cannot be reached.

## 1. Create your team and tally

1. Create an account. **Write down the recovery code.** It is the only way back in if you forget your password.
2. Choose **Create a team**. The name of the team appears on the public page.
3. The owner chooses **New tally** and gives it a name, a country and the election day.
4. Choose **Upload my own list**, or a list that another team has shared. Nobody checks shared lists, so compare it with the official one.

A tally is one count. It can have several contests, such as President and a seat in parliament.

## 2. Add the polling stations

You need an Excel (.xlsx) or CSV file with one row for each station, and headings in the first row.

| Column | Needed? |
| --- | --- |
| One for each level of area, such as province, district and ward | Yes |
| Station code. Every station needs a different one | Yes |
| Station name | Yes |
| Registered voters | No, but then Vhota cannot warn about too many votes |
| Streams: how many results forms the station has for each contest | No. Without it, each station has one |
| Latitude and longitude | No, but then Vhota cannot tell how far away a collector was |

1. Name your levels, choose the file and match its columns.
2. Choose **Check the list**. If there are problems, you see the row numbers. Correct them in your spreadsheet and choose the file again.
3. Choose **Save the stations**. Look at a few of them to be sure.

A tally can have up to 50,000 stations.

## 3. Add the contests

Under **Contests**, add each race with its candidates, **in the order of the results form**. That makes typing easier and mistakes rarer. You can paste names and parties from two spreadsheet columns. Say whether the contest is held at every station or only in one area.

## 4. Invite people and assign stations

1. In your team, open **People** and choose **Invite people**.
2. Choose a role, how many people can use the link and how long it works.
3. Send the link only to the people it is for, or let them scan the QR code. **Whoever opens it can join.** You cannot see the link again later.
4. In the tally, open **Collectors** and assign stations, one by one or a whole area at a time. You can give a station to two collectors. If both send the form, Vhota compares them.

| Role | Can do |
| --- | --- |
| Collector | Send results for their own stations. They see nothing else |
| Checker | Check results. They do not see who sent them |
| Manager | Set up, invite, assign, check, and settle disagreements |
| Owner | All of this, and also change roles, move the tally between rounds and publish |

Look at the list of people now and then. Remove anyone you do not know. When you remove someone, all open invitation links stop working, so make new ones.

Send people their guide: [for collectors](COLLECTORS.md) and [for checkers](CHECKERS.md).

## 5. Practise

The owner chooses **Start a practice round**. Everyone then does what they will do on the night, on the phone they will use:

- each collector sends a form, also once **without a connection**
- checkers confirm, correct and send one to a manager
- a manager settles it

Check that the stations, candidates and streams are right. Choose **End practice** to change them. **All practice results are deleted when you leave the round.**

## 6. On election day

The owner chooses **Open for real results**. Once a result has arrived, stations and contests can no longer change. People can still be invited and assigned.

- **Results** shows how many stations have reported, and what waits for a check. You can show only results with a warning.
- **Settle what is "With a manager".** Look at the photo, then confirm, correct or reject. A manager cannot confirm their own correction either.
- **When two reports of a form differ**, compare both photos. Correct or reject the wrong one.
- **Results may still be on phones.** They are sent only while the app is open. Ask collectors to open it and wait until everything says **Sent**.

**If a phone is lost or taken**, open **People** and choose **Sign out** next to the person. They can sign in again with their password. If someone else may know that password, choose **Remove**. Only an owner can do this for another manager or owner.

## 7. Publish

Only the owner can do this, and only if your team may do so by law.

1. On the **Setup** page, choose **Publish the results** and confirm that you checked the law.
2. Copy the link, or the code that shows the results on another website.

Everyone then sees verified results as they come in, the name of your team, corrections with their reasons, and the photos that a checker cleared. They do not see the names of your people, notes, or what is not verified. The page always says that the count is unofficial, and it never names a winner.

You can choose **Make private** at any time. Others may already have copied what they saw.

If you find a face or private detail in a public photo, open the result and choose **Hide the photos from the public**.

Be careful with early totals. The first stations to report are rarely typical.

## 8. After the count

1. Make sure that no phone still holds a result. Then the owner chooses **Close the tally**. After that, results are refused unless you open it again.
2. **Keep a record.** If the results are public, download them from the public page. There is no download for a private tally yet.
3. In your team, open **Activity** and choose **Check the log**. Keep the code it shows somewhere else. It lets you notice later if the record was replaced.

### Compare with the official results

Under **Official**, upload the official figures as a spreadsheet, by station, by area or for the whole contest. Match the columns and candidates with care, because a wrong match looks like a difference in votes.

Vhota then lists where the two are the same and where they differ. Only places where you verified every form can be compared. Official figures never change your count.

**A difference is a question, not proof that anyone did wrong.** First look at your own photo. A form can be misread, and official results can be corrected later. The owner can make the comparison public. Check the differences yourself before that.

## Delete a count

The owner can delete a tally under **Settings**. This removes its stations, results and photos for everyone and cannot be undone. The activity log stays, with the names of your people. Accounts cannot be deleted in the app.
