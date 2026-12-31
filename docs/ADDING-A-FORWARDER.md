# Adding a forwarder

A forwarder is an addition: files of its own, entries in two shared ones, and no change to a neutral file (the order model, customs, the ledger, status, the dashboard). USA2Georgia is the newest and the one to copy for its read side, Camex for its filing; `<id>` below is the new forwarder's table name in the profile, lower case. A path under `scripts/` or `forwarders/`, and `SKILL.md`, is the skill's, in `plugin/skills/amanati/`; `tests/` and `docs/` are at the repository's top.

What it took, measured 17-12-2026: a made-up fourth forwarder's read side, built from this guide alone against a stand-in on a branch never merged, was green in about 10 minutes with 7 files of its own (3 under `scripts/`, 2 tests, 2 prose) and changes in 16 shared ones. Three are this guide's: `forwarders.ts` (3 lines), `parcel-sources.ts` (21: a `ParcelSource` is a function, not a line) and `SKILL.md`'s row. The other 13 are tests the check names: its layers in `tests/layers.test.ts`; the registry's ids and sign-in reasons, pinned as lists in `tests/forwarders.test.ts`, `tests/credentials.test.ts`, `tests/doctor.test.ts`, `tests/setup-named.test.ts` and `tests/setup-set.test.ts`; its table in the compat fixture (`tests/fixtures/compat/profile.toml`, its stand-in in `tests/compat.test.ts`, three golden files, and the add-on's mirror of that profile); and the conformance suite's adapter (below).

Do it in this order, read side then filing, in one change: the conformance suite wants an adapter for every forwarder in `FORWARDERS`, and an adapter runs its `list` and `create`, so a forwarder without its command fails the check. Camex joined on its read side alone, before that suite. A read side alone also leaves two lines wrong: status's fix for a parcel with no order on record names `<id>.ts ledger-add`, and doctor offers it among the forwarders to file through.

## 1. The read side: its parcels everywhere

| File | What it holds | Layer |
|---|---|---|
| `scripts/forwarders/<id>/<id>-profile.ts` | Its `ForwarderTable` (`scripts/forwarders/forwarder-table.ts`): the name and site, the keys of `[forwarders.<id>]`, the defaults setup writes, the questions setup asks, how its room code is known (`asked`, `read` from the account, or `none`) | domain |
| `scripts/forwarders/<id>/<id>-rules.ts` | Pure: its statuses mapped to the shared stages, a listed parcel as a `ParcelView` (`scripts/core/parcel.ts`) | domain |
| `scripts/forwarders/<id>/<id>-client.ts` | The only file that talks to its site: sign in, list parcels, later write one. Takes its address from the profile, so a test points it at a stand-in | driver |

Then, in shared files:

- `scripts/forwarders/forwarders.ts`: its line in `FORWARDERS`, its id and its table. Setup, `show`, `set` and `remove` now know it, its credential is asked for under its name, and the tests' client and leak rules hold it.
- `scripts/forwarders/parcel-sources.ts`: a `ParcelSource` for it, and its opener's line in `OPENERS`, in the same place as in `FORWARDERS`. `status`, the dashboard, the ledger check and any add-on now show its parcels. The opener reads its table and keeps its settings: its command asks the opener for its client, and nothing else holds them.

A question in its table is a ruling of the user's (a paid service on every parcel, a customs option), never a default of the plugin's: anything that changes what is paid or declared is asked. Its words, and those of everything its command prints, follow `docs/VOICE.md`; `tests/voice.test.ts` holds its table to them. A setting the account itself already holds (where its parcels are collected) is a question marked `account`: its `ParcelSource` answers it in `account()`, setup reads it after the sign-in, and the user is asked only when the account holds none.

Rules all three hold to:

- **A list is read whole or refused.** Check the list against a count the site itself gives. A parcel silently missing reads as "nothing on its way".
- **An unknown status keeps its own name** as the stage; it is never dropped or guessed.
- **Money is integer minor units with its currency** from the client inwards.

## 2. Filing through it

| File | What it holds | Layer |
|---|---|---|
| `scripts/forwarders/<id>/<id>-plan.ts` | Pure: a spec and its declaration turned into what the site is sent, with its own form rules (what it requires of a description, a category, a price) | domain |
| `scripts/<id>.ts` | The command. Five verbs carry one name at every forwarder: `list` (`--all` adds the delivered), `create`, `update`, `ledger-add`, and `categories`, whatever the site calls what a spec's `categoryId` names. Each write is a preview without `--yes`. A verb only this site has (a `delete`, a comment) keeps a name of its own in this script | command |

`create` and `update` are `runFiling` (`scripts/forwarders/filing.ts`) over the forwarder's own five parts, a `FilingPort`: `facts` fetches what the plan needs, `plan` is the pure decision, `guard` refuses a line filed before and answers with what it only warns of (`checkHeldLines` does both from the ledger), `preview` prints the approval view, `send` writes. The runner owns the rest: the spec, the dry run, the ledger's entry, an add-on's part. `scripts/camex.ts` is the one to copy, `scripts/usa2georgia.ts` where the site adds a parcel and declares it in two writes, and `scripts/boxette.ts` where the site's live list decides what is filed already or a create may come back with no id. `ledger-add` is `backfill` in the same file, at every forwarder. The plan uses what every forwarder shares: the address gate (`scripts/forwarders/forwarder.ts`: the ship-to address must carry this forwarder's room code), the declaration (`scripts/core/invoice.ts`) and the customs warnings (`scripts/core/customs.ts`). There is no shared way to send, by decision: three forwarders write too differently for one, and each `send` holds its own sequence.

- **Nothing is sent without `--yes`**, and a dry run prints exactly what would be sent.
- **A write whose answer is unclear is never repeated blind:** the command reads the list to learn whether it landed (`reference/filing.md`, the guard against filing twice).
- **A filed parcel is recorded in the ledger** before the command says it is done; when the ledger refuses, the entry is printed for the user to keep.

## 3. Its prose

- `forwarders/<id>.md`: its account, its address, the spec fields it adds, what its commands print. `forwarders/<id>-rulings.md`: what was learnt from its site and its support, dated. Both are read whole when a job reaches the forwarder, so each stays under 2,500 words.
- `docs/forwarders/<id>.md`, for the maintainer: every address its site's own scripts call, and what no run has shown.
- `SKILL.md`: its row in the table, its name in the description. `reference/filing.md`: its differences.
- `docs/DECISIONS.md`: the decisions, as they are made.

## 4. Its tests

- `tests/fake-<id>.ts`: a stand-in of its site that a test starts on a local port, recording every request.
- `tests/<id>.test.ts`: the command end to end against the stand-in. `tests/<id>-filing.test.ts`: the plan and rules, pure.
- `tests/forwarder-conformance.test.ts`: its adapter, which is its stand-in under the suite's five faults and one filing it accepts. The suite fails until a forwarder with a script has one, then holds it to what every forwarder does.
- `tests/layers.test.ts`: each new file's layer. Its client's only users and the shape of its parcel ids (`tests/leaks.test.ts`, so a real one cannot be committed) are read from `FORWARDERS`, with no line of its own.
- The page it lists parcels from is saved once, with every code, name and address replaced by a made-up one, and the stand-in serves that.

`bun run check` and the differential (`docs/MAINTAINING.md`) before it is used; then one live dry run and one live filing, each on the user's yes.
