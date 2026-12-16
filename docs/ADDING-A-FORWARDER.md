# Adding a forwarder

A forwarder is an addition: five files of its own, two lines in shared ones, and no change to a neutral file (the order model, customs, the ledger, status, the dashboard). USA2Georgia is the newest and the one to copy for its read side, Camex for its filing; `<id>` below is the new forwarder's table name in the profile, lower case.

Do it in this order. The read side is useful alone: Camex joined on it first, and filed only once that was live and reviewed.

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

`create` and `update` are `runFiling` (`scripts/forwarders/filing.ts`) over the forwarder's own five parts, a `FilingPort`: `facts` fetches what the plan needs, `plan` is the pure decision, `guard` refuses a line filed before, `preview` prints the approval view, `send` writes. The runner owns the rest: the spec, the dry run, the ledger's entry, an add-on's part. `scripts/camex.ts` is the one to copy, `scripts/usa2georgia.ts` where the site adds a parcel and declares it in two writes, and `scripts/boxette.ts` where the site's live list decides what is filed already or a create may come back with no id. `ledger-add` is `backfill` in the same file, at every forwarder. The plan uses what every forwarder shares: the address gate (`scripts/forwarders/forwarder.ts`: the ship-to address must carry this forwarder's room code), the declaration (`scripts/core/invoice.ts`) and the customs warnings (`scripts/core/customs.ts`). There is no shared way to send, by decision: three forwarders write too differently for one, and each `send` holds its own sequence.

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
