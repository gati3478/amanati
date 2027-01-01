# Architecture

Amanati is a skill: prose an agent reads, and scripts it runs. The agent never works out a declared price, calls a forwarder's site or reads a password itself. A script does each, and prints what the agent tells the user. Bun runs the scripts, with no runtime dependency; each hook starts as plain shell. The plugin a harness installs is `plugin/`; the tests and these docs sit beside it, at the repository's top. A path below without a folder of the repository's top is the skill's, under `plugin/skills/amanati/`.

## The shape

```
 the user ──── asks; says yes to each dry run
    │
 the harness ── reads plugin/skills/amanati/SKILL.md, then reference/ and forwarders/<id>.md as a job needs them
    │ runs one script a job
┌───▼──────────────────────────────────────────────────────────────────────────────┐
│ status  doctor  setup  dashboard  ledger  mail  amazon  secret                   │  commands
│ boxette  camex  usa2georgia          forwarders/filing.ts · setup/ · addon/      │
└───┬─────────────────┬──────────────────┬──────────────────┬──────────────────────┘
    │                 │                  │                  │
 forwarders/<id>/   managers/          mail/              browser/                    drivers
 <id>-client.ts     secrets.ts and     himalaya, over     Chromium, over the          and config
 (its site)         one module each    IMAP               DevTools protocol
                    core/profile.ts · ledger/ledger-store.ts · core/state.ts
    │                 │                  │                  │
────┴─────────────────┴──────────────────┴──────────────────┴────────────────────────
 core/: order, invoice, customs, money, parcel, track · ledger/: entries              domain
 forwarders/<id>/: rules, plan · amazon/: pages · dashboard/: datasets, timeline
```

Every module has a layer, and `tests/layers.test.ts` holds the rule over the compiler's own import graph. A domain module (the rules) imports only domain modules. A driver (a site, the password manager, mail, the browser, a file) and the profile's reader import domain modules and drivers. A command imports anything, and another command only if it is a helper. A module missing from the test's table fails it, so a new file is placed on purpose, and no file imports another in a cycle.

The scripts sit in folders by feature: `scripts/core/`, `scripts/ledger/`, `scripts/forwarders/<id>/`, `scripts/managers/`, `scripts/mail/`, `scripts/amazon/`, `scripts/browser/`, `scripts/setup/`, `scripts/dashboard/` and `scripts/addon/`, with the eleven entry scripts at `scripts/*.ts`, one per job. The layer is each file's, not its folder's. Money is an integer in minor units throughout, and every expected failure is one error type that prints one line and sets the exit code.

## A filing

1. The agent writes a spec: the invoice as printed, credits and shipping included.
2. The forwarder's command (`boxette.ts create <spec>`) runs `runFiling` (`scripts/forwarders/filing.ts`) over the forwarder's five parts, its `FilingPort`. `facts` reads what the plan needs from the site. `plan`, pure, turns the spec into what the site is sent: `scripts/core/invoice.ts` spreads discounts, tax and shipping over the lines, and `scripts/core/customs.ts` holds them against the 300 GEL limit at the National Bank of Georgia's rate. `guard` refuses an order line another parcel already holds. `preview` prints the dry run. `send` writes, and only under `--yes`.
3. A parcel the site took is appended to the ledger, the one record of which order lines each parcel holds, since forwarders store no order ids. A line once written is read by every later release.
4. Each add-on is told: its part of the dry run is printed with the rest, so one yes covers it. Then the dashboard, once one exists, is written anew.

## Reading: status and the dashboard

Each forwarder the profile configures is a `ParcelSource` (`scripts/core/parcel.ts`, opened in `scripts/forwarders/parcel-sources.ts`): its live parcels as `ParcelView`s in shared stages, and its customs line. `status.ts` reads every source and the ledger live, with the mail and each add-on's part as last stored (`--all` reads those live too), and prints what needs the user, most urgent first.

From the same reads, `scripts/dashboard/dashboard-write.ts`, the one writer, leaves two files in the cache: `dashboard.json`, the datasets, and `dashboard.html`, a page that draws them with no server. Once they exist, every write that took the user's yes refreshes them, unasked. Under Claude Code a Stop hook (`plugin/hooks/stop.sh`) holds the turn once, so the agent hands the new data to the user's own claude.ai page.

Mail comes over IMAP or through the session's Gmail tools, which no script can call: `mail.ts` stops with the calls it needs, a hook (`plugin/hooks/gmail.sh`) keeps each answer, and the next run goes on.

## The plug points

Each is a contract in code. Every forwarder passes one shared test, and every manager another.

- **A forwarder** is a folder, `scripts/forwarders/<id>/`: `<id>-profile.ts` is its table in the profile and setup's questions, `<id>-rules.ts` maps its statuses to the shared stages, `<id>-client.ts` is the only file that talks to its site, and `<id>-plan.ts` holds its form rules. Its command, `scripts/<id>.ts`, gives `runFiling` its port. It is named once in `FORWARDERS` (`scripts/forwarders/forwarders.ts`) and opened once in `OPENERS` (`scripts/forwarders/parcel-sources.ts`), a test holding the two to one order. `tests/forwarder-conformance.test.ts` runs every forwarder through the same faults: a list read whole or refused, a dry run that sends nothing, a write never repeated blind, no secret printed. `docs/ADDING-A-FORWARDER.md` lists what a new one needs.
- **A password manager** is one module behind `SecretsProvider` (`scripts/managers/credentials.ts`), registered in `scripts/managers/managers.ts`: Proton Pass, 1Password and Bitwarden. `scripts/managers/secrets.ts` is the one place a secret is read. It asks the manager, holds the item to the site or mailbox it is read for, and hands out only the field asked for. `tests/manager-contract.test.ts` holds each manager to the same rules, in the user's own session and under a token.
- **An add-on** is a skill of its own beside this one, found at run time (`scripts/addon/addon-files.ts`). It attaches at `scripts/addon/addon.ts`: a part of the profile and of setup, its part of a dry run and of a filing, status items, doctor lines and a dashboard panel. Its code imports the core through `scripts/addon/api.ts` alone. The core names no add-on and runs whole without one.

## Setup and doctor

`setup.ts` is five named commands, `show`, `install`, `add`, `set` and `remove`, each over the profile as a draft (`scripts/setup/draft.ts`), its steps in `scripts/setup/`. A command that lacks an answer stops and names each question under the flag that answers it; the agent puts them to the user and runs it again. Each answer is proved before anything is written: a login signs in, a mailbox lists its folders. A login is found in the password manager by its site's address, and a missing program is installed on one yes where no `sudo` is needed. `doctor.ts` runs the same checks (`scripts/setup/checks.ts`) and names one fix for each failure.

## The user's files

`scripts/core/dirs.ts` places them by the XDG base directories, outside the code, so an update never touches them: the profile in the config directory, the ledger in the data directory, and what can be rebuilt (the dashboard, the last mail search, sign-in sessions) in the cache directory. `scripts/core/profile.ts` reads the profile strictly: a key it does not know stops every command, naming the key. `SECURITY.md` says what the scripts refuse whatever a mail says.

## What holds it

`bun run check` type-checks, runs Biome and runs every test offline against stand-ins for the sites, the password managers, himalaya and Chromium, sealed from the user's own files. Two differentials compare a change with a tagged baseline: `run.ts` plans 40,000 generated Boxette orders, and `io.ts` runs every forwarder's create and update, dry run and `--yes`, through the command scripts. `docs/MAINTAINING.md` has the commands; `docs/DECISIONS.md` has every decision, with its date and why.
