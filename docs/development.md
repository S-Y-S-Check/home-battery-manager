# Development

How to work on this app locally.

## Prerequisites

- Node.js 24 or newer
- A Homey (this app targets firmware 12.13.0 or newer) reachable on the same
  network as your development machine
- The Homey CLI: `npm i -g homey`

You do not need a battery to work on the code: the tests run against a simulator (`test/sim`).

## First-time setup

```
npm install
homey login
homey select
```

`homey login` authenticates the CLI against your Athom account.
`homey select` picks which of your Homeys the CLI installs on.

## Running the app

Install it on your own Homey:

```
npm test
homey app validate --level debug
homey app install
```

`npm run dev` is switched off on purpose. `homey app run` puts a temporary copy in the place of the installed app and removes it
again when you stop it. An app that steers a battery must not disappear like that: the battery keeps doing the last thing it was
told. For the same reason, never use `--clean` on a Homey where the app is in use: it wipes the database and the settings.

Start on a new Homey in **Off** or **Shadow** (Steering tab). In those modes the planner sends nothing to the
battery, so you can watch what it would do.

## Checks before a push

| Command                | What it does                                                   |
| ---------------------- | -------------------------------------------------------------- |
| `npm run format:check` | Formatting (`npm run format` fixes it)                         |
| `npm run lint`         | ESLint                                                         |
| `npm run typecheck`    | The types of the app and of the tests                          |
| `npm run coverage`     | The tests with coverage, as CI does (`npm test` is without)    |
| `npm run compose`      | Builds the app and `app.json`; commit `app.json` if it changed |
| `npm run validate`     | The check of the Homey App Store                               |

`bash scripts/check.sh` (on Windows `.\scripts\check.ps1`) runs format, lint, typecheck, tests and validation in one go; `--fast` (`-Fast`)
skips the last one.

Homey runs Node 22 and may be set to English, your computer may not. CI therefore also runs the tests on Node 22, and you can run
them as an English computer does: `TEST_LOCALE=en-US npx vitest run`.

## `.homeycompose` and `app.json`

`app.json` is a **generated, committed file**. Never hand-edit it. Instead,
edit the source files under `.homeycompose/` (app metadata, driver
definitions, flow cards, capabilities) and run:

```
npx homey app build
```

which regenerates `app.json` from the compose sources. CI has a
`compose-drift` job that rebuilds `app.json` and fails if the committed copy
does not match, so a stale `app.json` from an unbuilt compose edit is caught
before merge, not after.

## Releases

The maintainer makes a release by hand. There is no automatic publishing, and Dependabot pull requests wait for a manual merge.

1. The new version number goes in `.homeycompose/app.json`, `package.json` and `package-lock.json`.
2. The changes go in `.homeychangelog.json` (the short text Homey shows after an update) and in `CHANGELOG.md` and
   `CHANGELOG.nl.md`. A test checks that no version is missing.
3. All checks above are green, and `app.json` is built again.
4. Commit, push, and a tag `v0.x.y`.

## Tests

Tests run under Vitest (`npm test` / `npm run test:watch` /
`npm run coverage`) and must never require real hardware. Mock the Homey SDK
(see `test/mocks/homey.ts`) and the battery's TCP responses rather than
connecting to a live device; a test suite that only passes with a battery on
the network is not something CI, or another contributor, can run.

Code that writes to the battery needs more than a unit test: try it against the simulator with answers that come slowly, late,
twice or not at all (`test/sim/aecc-simulator.ts` can do all of these), and say on which battery and firmware it was tried.

## Tested, untested and unsupported batteries

`lib/ems/battery-support.ts` is the only place that says which battery is
tested, untested or unsupported, why, and in which words. Pairing
(`choose_brand.html` and `accept_risk.html` in `drivers/battery/pair/`), the settings page, the
Live switch, Help, System, the diagnostics dump and the README tables follow it;
`test/readme-support.test.ts` fails when a table says something else.

- `lib/homey/support-desk.ts` reads the facts (brand, model, firmware, Master
  with Slaves) and keeps the model and the tick in the store of the battery
  device (key `support`): the date, the model and the app version.
- `LiveGate` in the same file refuses Live only at the moment it is switched
  on. An install that is in Live when the app starts stays in Live.
- A battery reports the code of its network module as its model. An S2400 and
  a battery of another brand both report `GTSW0000`, so that field never
  counts as proof.
- Since 0.7.1 an S2400 is tested only with firmware in `TESTED_FIRMWARES`: the
  versions this app really ran on. Other firmware, and firmware the battery did
  not report, is untested. Add a version only after it was measured, in Live as
  well. Lists that show a model before the battery is known use `listedSupport`.
- The brand `other` in the device settings can also mean that nobody ever chose one.
  The store keeps the brand the user chose (`SupportKept.brand`): then a
  model chosen later never turns another brand into a tested battery.
- To call another model tested, measure it on a real battery first, in Live as
  well, then change `supportOf` and the README tables together.

## A default that is not the same for everybody

What is not stored counts as the default in the code (`SETTING_DEFS` in `lib/ems/plan-settings.ts`), so another default
there changes the plan of everybody who never chose a number. Two ways this was done:

- `keepOldDefaults` (0.4.8): the old number was written down once for who had the app, then the default changed.
- The backup reserve (0.7.2, `startReserve` in `lib/ems/reserve.ts`): the default stays 30 %, and only a new installation
  gets 0 % written down, at its very first start (`lib/ran-before.ts` says whether it is one). If that is ever lost, the
  battery keeps more, never less. `emsReserve.ask` is the question about the backup outlet that is still open.

## The settings page

`settings/index.html` holds the whole page. The other files in `settings/` are the originals of parts that are copied into it;
after a change run Prettier and then `node scripts/copy-report.cjs`. `settings/tower.js`, the battery as it stands there with its
own modules, is copied into the widget "Home battery now" too. Only the copies of `symbols.js`, in the page and in six widgets, are
made by hand. For every file a test compares the copies. The page is plain ES5
and builds its elements with `textContent`, never with `innerHTML`: names of devices come from outside.

The page, the report and the widgets show the clock of the Homey, not that of the phone or laptop. Take every date from
`HbmZone.date(...)` (`settings/zone.js`, copied into the page and all nine widgets by the same script), never from `new Date(...)`
when it is asked for its hour or day. `test/settings/zone-copy.test.ts` looks for those, and `zone-page.test.ts` draws the page
as seen from New York, Sydney and UTC.

Never read all settings at once with `Homey.get()` without a key: Homey's web app answers that from an old copy. Read one key, or
ask the app (`GET /page/settings`, `lib/view/page-settings.ts`).

The search on Help finds every explanation on the page. A new text of eight words or more needs a place: say in
`settings/find.js` (`PLACES`) on which sheet it stands, or `test/settings/find-page.test.ts` fails and names its key. The
words people use for what the page calls something else are in the locales, `settings.find.same`.

The sheet Backup (0.7.2, `settings/backup.js`) draws what `GET /backup` says (`lib/backup/types.ts`) and nothing else. Every
state is an example in `test/backup/examples.ts`, and its screen, word for word, is in `test/fixtures/backup-screens-nl.txt`
and `backup-screens-en.txt`: a new state needs all three. A file goes to Homey in parts, from the normal page
(`POST /backup/part`); it comes back in the wide window only (`GET /backup/part/:id/:at`), because a page in the frame of
Homey cannot save a file.
