# Vhota tally

Vhota is free and open-source parallel vote tabulation software. Use Vhota to independently collect, validate, tally, and distribute election results

Anyone can create a team, set up a country's polling stations and assign people to collect results from each station on their phones.

**Status: early development. Do not use it for a real election yet.** Setting up a team and its polling stations works, and so does collecting results on a phone, with or without a connection. A second person then checks each result beside its photo, and an activity log notes every change. Reading the photo automatically is built but not yet tried on real forms. The owner can publish the verified results on a page that updates by itself, down to the photo of each form, with downloads and a widget for other websites. Once official results are out, the team can upload them and see where they differ from its own count.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.22 or later.

```sh
npm install
cp .dev.vars.example .dev.vars   # then replace the value with a long random one
npm run dev
```

The data stays in a local database on your computer.

## Test it

```sh
npm run check      # types
npm test           # the server and spreadsheet tests
npm run preview    # builds the app and serves it on port 4173
npm run test:e2e   # walks through the app in Chrome, with the preview running
```

Set `CHROME` to the path of Chrome for the last one, and `SHOTS` to a folder if you want screenshots.

## Documentation

| For | Read |
| --- | --- |
| People who run a count | Guides for [owners and managers](docs/guides/OWNERS.md), [collectors](docs/guides/COLLECTORS.md) and [checkers](docs/guides/CHECKERS.md) |
| Anyone who wonders why | [Design decisions](docs/DECISIONS.md), and the [specification](docs/SPECIFICATION.md) with what is still missing |
| Anyone who has to trust it | [Security and privacy](SECURITY.md): what Vhota protects against, what it does not, and how to report a weakness |
| People who run their own copy | [Put Vhota online](docs/DEPLOYING.md) |
| Contributors | [Contributing](CONTRIBUTING.md) and the [architecture](docs/ARCHITECTURE.md) |
| Developers who need the exact rules | [Accounts and setup](docs/API.md), [collecting](docs/RESULTS.md), [checking](docs/CHECKING.md), [publishing](docs/PUBLISHING.md) and [official results](docs/OFFICIAL.md) |

## How it is built

A web app and its server run as one [Cloudflare Worker](https://developers.cloudflare.com/workers/) with a D1 database, and photos are kept in R2. `src/server` is the server, `src/client` the screens and `src/shared` the rules both use.

To have the figures in the photos read automatically, set `PHOTO_READING=on` when you build and deploy. This uses [Clairic](https://developers.cloudflare.com/workers-ai/models/clairic/) on Workers AI and only runs on Cloudflare. Without it, the person who checks a result compares every figure with the photo.

Whoever runs a copy can take a public page down after visitors report it. Create an account, copy its id from the account page, and set it as `OPERATORS` when you build and deploy (several ids are separated by commas).

## Limits

- One tally can have up to 50,000 polling stations.
- A deployed copy needs the Workers paid plan. Protecting passwords properly takes more processing time than the free plan allows for one request.

## Licence

[MIT](LICENSE). The Inter font in `src/client` has its own [licence](src/client/fonts/OFL-LICENSE.txt).
