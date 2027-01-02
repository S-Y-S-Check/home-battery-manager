# Contributing

HBM for Sunpura is made and maintained by SYSCheck as a spare-time project. Help is welcome.

## Issues

Issues are welcome: a bug, a question, or a report from a battery model that has not been tested yet. Such a report is
the most useful help there is. Please add a diagnostics export (settings page: switch on **Extended**, then Help, System, heading Batteries, **Export**);
serial numbers and the IP address are removed from it.

For a new feature or a change in behaviour, open an issue before you write code, so the design can be agreed first.

## Sending a change

By sending a contribution (a pull request, a patch or code in an issue) you agree that:

- it may be distributed under the licence of this project, see [LICENSE](LICENSE);
- the author (SYSCheck) may also license it in another way, for example for commercial use.

Only send work that is your own, or that you are allowed to pass on under these terms.

Good to know:

- The parts that come from AECC Battery stay under MIT; see [LICENSE](LICENSE) for which parts those are.
- A change to steering or to reading the battery has to be tried on a real battery. Say which model and firmware.
- Never edit `app.json` by hand. Change the files under `.homeycompose/` and run `npm run compose`.
- Texts the user sees go in both `locales/en.json` and `locales/nl.json`.
- Leave version numbers, tags and the changelog to the maintainer.
- No secrets, real serial numbers, IP addresses or WiFi details in code, tests or logs.

## Running the checks

You need Node.js 24 or newer. After `npm install`:

| Command                | What it does                                              |
| ---------------------- | --------------------------------------------------------- |
| `npm run format:check` | Checks the formatting (`npm run format` fixes it)         |
| `npm run lint`         | Runs ESLint                                               |
| `npm run typecheck`    | Checks the TypeScript types of the app and the tests      |
| `npm test`             | Runs the tests; they never need a real battery or a Homey |
| `npm run coverage`     | Runs the tests with a coverage report, as CI does         |
| `npm run validate`     | Validates the app with the Homey CLI                      |

`bash scripts/check.sh` (on Windows `.\scripts\check.ps1`) runs format, lint, typecheck, tests and validation in one go.

`npm run dev` is switched off on purpose in this repository.
