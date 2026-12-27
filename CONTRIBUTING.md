# Contributing to Vhota

Thank you for helping. Vhota is free software for counting votes in parallel with an official election, so mistakes in it can mislead people or put them at risk. That is why changes are small, tested and explained.

You do not have to write code. These help just as much:

- photos of real results forms that you are allowed to share, from any country, to try the photo reader on
- a report from trying the app on your phone, with its model and browser
- a correction to a guide that was not clear
- experience from a real parallel count: what would not work on the night?

Before you attach a photo to an issue, make sure that it shows no person or private detail. Issues are public.

Found a security problem? Please follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Find your way

| Read | For |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | How the parts and the data fit together, and patterns to keep |
| [Design decisions](docs/DECISIONS.md) | Why it works like this |
| [Specification](docs/SPECIFICATION.md) | What the first release should do, and what is still missing |
| [API](docs/API.md), [results](docs/RESULTS.md), [checking](docs/CHECKING.md), [publishing](docs/PUBLISHING.md), [official results](docs/OFFICIAL.md) | The exact rules |

## Start

You need [Node.js](https://nodejs.org) 22.22 or later. No Cloudflare account is needed.

```sh
npm ci
cp .dev.vars.example .dev.vars   # then replace the value with a long random one
npm run dev
```

Your data stays in `.cloudflare` in the project folder. To see the whole flow, use a private browser window for each person: an owner, a collector and a checker. Photo reading does not run on your computer.

## Make a change

1. **For anything larger than a small fix, open an issue first.** Say what goes wrong or is missing, and for whom. This saves you work if it does not fit.
2. **Change the rules first.** The pages about the API are the contract between the server, the screens and the tests. When the code and a page disagree, one of them has a bug.
3. **Write a test that fails**, then make it pass.
4. **Keep the pull request to one thing**, and say how you tested it.
5. **Update the documentation in the same pull request**, also the guides in `docs/guides` when a button or a step changes.

A change to who can see, change or confirm something, to what is stored about people, or to how votes are added up needs a clear reason in the pull request and an entry in [DECISIONS.md](docs/DECISIONS.md).

## Tests

```sh
npm run check      # types
npm test           # the server and the shared rules
npm run preview    # builds the app and serves it on port 4173, for the next one
npm run test:e2e   # walks through the app in Chrome
```

The last one needs the preview running in another terminal, and `CHROME` set to the path of Chrome. Set `SHOTS` to an existing folder to get screenshots.

While you work, run one file: `npx vitest run test/acceptance/decisions.test.ts`.

- `test/acceptance` calls the API as real people would, against a real local database. Most tests belong here. Use the helpers beside them to set up a team.
- `test/unit` is for rules that need no server.
- `test/e2e` is for what only a browser can show, such as working without a connection.

There is no automatic check on pull requests yet, so please say in yours that these pass.

## Conventions

- **Words.** The screens use plain English that a volunteer can follow on a phone late at night. Say what happened and what to do next. Avoid jargon.
- **Comments** say why, not what.
- **The database.** Never edit a migration that is already on `main`. Add the next number. Existing data has to survive it.
- **Dependencies.** Add one only when it saves a lot, and check that its licence allows use under MIT. Nothing may load from another website while the app runs.
- **Privacy.** Do not log what people type, and do not store more about a person than the task needs. Use invented names in tests, screenshots and issues.
- **Your own settings.** Keep your database id and `.dev.vars` out of commits.

## Licence

Vhota is under the [MIT licence](LICENSE). By sending a contribution, you agree that it is shared under the same licence.
