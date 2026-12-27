# Put Vhota online

How to run your own copy on Cloudflare.

> **These steps have not been tried from start to finish.** Vhota has only run on a computer so far. The build and a dry run of the deployment work, and the commands were checked against the `cf` tool in this repository and Cloudflare's documentation. If a step fails, please [open an issue](https://github.com/Vhota/tally-web/issues). Do not use a copy for a real election before you have rehearsed with it.

## Before you start

- **Think about who you protect people from.** Whoever controls the Cloudflare account can read every result and photo. Use an account that belongs to your organization, protect it with a second factor, and give few people access. [SECURITY.md](../SECURITY.md) has the details.
- **Anyone who finds your site can create an account and a team.** There is no setting to stop that. They cannot see your team's data.
- **You will need:** [Node.js](https://nodejs.org) 22.22 or later, Git, a Cloudflare account with the [Workers paid plan](https://developers.cloudflare.com/workers/platform/pricing/) (from $5 a month), and R2 switched on in the Cloudflare dashboard. The free plan does not allow enough processing to check a password.

Beyond the $5, you pay for what you use over the included amounts. Photos are likely to be the largest part: R2 includes [10 GB](https://developers.cloudflare.com/r2/pricing/), and the app shrinks a photo to about 3 MB at most. Prices change, so check the linked pages.

## 1. Get the code and sign in

```sh
git clone https://github.com/Vhota/tally-web.git
cd tally-web
npm ci
npx cf auth login
```

If you can use several Cloudflare accounts, set `CLOUDFLARE_ACCOUNT_ID` to the one you want before you go on.

## 2. Create the database and the photo storage

```sh
npx cf d1 create --name tally-web
npx cf r2 buckets create --name tally-web-photos
```

By default Cloudflare chooses a place near you. To choose a region yourself, add `--primary-location-hint` to the first and `--location-hint` to the second, for example `weur` for western Europe. Avoid the country that holds the election.

Leave the bucket private. Do not give it a public address: Vhota decides which photos people can see.

## 3. Put in the id of your database

The first command shows the id of the new database. Replace the placeholder `11111111-1111-4111-8111-111111111111` with it in **both** files that hold it: `cloudflare.config.ts` (once) and `package.json` (twice). If you leave `package.json` as it is, `npm run dev` prepares one database and opens another.

The id is not a secret. Keep this change in your own copy, and out of pull requests.

## 4. Create the tables

```sh
npx cf d1 migrations apply <your database id>
```

## 5. Make the secret

`APP_SECRET` protects results on their way from phones. Make a long random one, in a file outside the project:

```sh
(umask 077; printf 'APP_SECRET=%s\n' "$(openssl rand -base64 48)" > ~/vhota-secret.env)
```

Keep a copy in a password manager. **Do not change it while results may be waiting on phones**: the server could no longer open them, and they would be lost. If it leaks, whoever has it can open sealed results that they get hold of.

## 6. Deploy

```sh
npx cf deploy --dry-run
npx cf deploy --secrets-file ~/vhota-secret.env
rm ~/vhota-secret.env
```

The first command builds everything and sends nothing. The second puts it online. By default the address looks like `https://tally-web.<your subdomain>.workers.dev`.

To use your own domain, which must be on the same Cloudflare account, add this line inside `worker` in `cloudflare.config.ts` and deploy again:

```ts
domains: ["count.example.org"],
```

Choose the address before anyone starts to collect. Accounts stay the same on a new address, but results waiting on a phone belong to the old one, and people have to sign in again.

## 7. Check that it works

1. Open `/api/me` on your address. It should answer `unauthenticated`. That shows that the server runs.
2. Create an account, which shows that the database works. If this fails with a general error, look at the migrations and the paid plan first.
3. Create a team and a tally with two or three stations, start a practice round, and send a result with a photo from a phone. That shows that R2 and `APP_SECRET` work.
4. Have a second account check it.
5. Turn on flight mode, save another result, close and open the app, and go online again. It should arrive once.

## Settings

These are read **when you build**, so give them with every deploy. If you leave one out, it is switched off.

| Setting | What it does |
| --- | --- |
| `OPERATORS` | The account ids of the people who can take public pages down, separated by commas. Create an account first and copy its id from the account page |
| `PHOTO_READING=on` | Reads the figures in photos with [Clairic](https://developers.cloudflare.com/workers-ai/models/clairic/) on Workers AI. It has not been tried on real forms, and it is billed by use |

```sh
OPERATORS=your-account-id PHOTO_READING=on npx cf deploy
```

Operators find reports from visitors under their account page.

## Update

```sh
git pull
npm ci
npx cf d1 migrations apply <your database id>
OPERATORS=your-account-id npx cf deploy
```

Read what changed first, and do not update during a count. Apply the migrations before you deploy, because new code can need new tables. Cloudflare should keep the secret from the first deployment. Try an update on a test copy first, and send a result from a phone to be sure.

## Backups

- **Data.** D1 can go back to any minute of the last 30 days on the paid plan. This replaces the whole database, for every team on your copy:

  ```sh
  npx cf d1 time-travel restore <your database id> --timestamp "2027-05-12T20:00:00Z"
  ```

- **Photos.** That does not bring back deleted photos. R2 is not part of it, and Vhota has no backup of its own for photos.
- **Your own record.** The public page of a published tally offers all verified results as a file. There is no such download for a private tally yet. Owners should also keep the code from **Activity > Check the log**.

Practise a restore before you need one.

## On election day

- Cloudflare's own request logs are switched off for Vhota on purpose, because they could identify collectors. Think twice before you switch them on to look for a fault.
- Watch the usage and the errors in the Cloudflare dashboard.
- Nobody has tested Vhota with a large crowd on Cloudflare. If many people may watch, rehearse that too.
