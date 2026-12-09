---
name: spending-sheet
description: Keep the user's spending sheet (a Google Sheet planned in month blocks) in step with the parcels the amanati skill files: after a filing, append the records its dry run showed and run the sheet's import; on its own, plan what the sheet should learn from the ledger and the forwarders' lists, write it on the user's yes, and check what landed. An add-on of amanati, which must be installed beside it. USE WHEN the user says "add the order to the sheet", "sync the spending sheet with my parcels", "what does the sheet need", "run the import", "mark it received in the sheet", or a filing's output ends in a line starting `sheet:`. NOT for editing the sheet's budget or its script, and not for filing a parcel (amanati).
---

# spending-sheet — the parcels in the user's spending sheet

An add-on of the `amanati` skill, in the folder beside this one: that skill files a parcel and ends at its ledger; this one tells the sheet. The user plans every order as rows of a Google Sheet (the Planner tab). Nothing here edits a row's amounts: records are staged in the sheet's hidden Incoming tab and the sheet's own menu command, Import Orders, applies them.

**Setup.** The profile is amanati's (`~/.config/amanati/profile.toml`); this add-on owns its `[sheet]` table (`spreadsheet_id`, `planner_gid`, `incoming_gid`, optional `placeholders`) and the `lane` key of a forwarder's table. `setup.ts` asks for the sheet, and `setup.ts set forwarders.<id>.lane "<name>"` writes a lane (`.lane.<origin>` for one per origin); a profile without `[sheet]` turns every part here off. The sheet is read through the debugging Chromium that skill keeps, signed in to Google. `$S` below is this skill's `scripts` folder; `$P` is amanati's.

## Rules that never bend

- **No sheet write without the user's yes** on the plan, and none by row number before reading those rows back by name.
- **Never type or paste cells into the sheet by hand:** the sheet re-reads typed text in its own locale.
- **Georgian labels are copied from the sheet, never written.**

## With a filing: one yes covers the order

A forwarder command's dry run (`$P/boxette.ts create spec.json`, and Camex's and USA2Georgia's) ends with the records the filing will produce ("--- the sheet, once filed", numbered as `sheet.ts plan` numbers them) and keeps them beside the spec. The user's yes on that dry run covers the filing, the append, the import and its check (ruled 17-11-2026). After `--yes` the command plans the sheet again with the real parcel, and its last line says what is next:

- `sheet: as approved; append the records in <file> …`: append that file's records to Incoming as step 2 below says, then `sheet.ts import --plan <file>`; no further yes.
- `sheet: not as approved …` with `was:`/`now:` lines (the sheet or another parcel changed in between, or a question arose): nothing is saved to write; show the user `sheet.ts plan`, which needs its own yes.
- `sheet: nothing to write for this filing`: done.
- any other `sheet:` line (a question in the dry run's sheet part, a sheet it could not read, a parcel Boxette did not number, a dry run made for another filing): the sheet part is the sync below, with its own yes. A dry run's records serve the one filing that follows it.

## Sheet sync

A filing's own records come with its dry run (above). Run this when an order is charged, leaves its origin, or joins other rows in one parcel, and when a filing hands the sheet part over.

```bash
bun $S/sheet.ts plan --save <scratch>/plan.json      # what the sheet should learn; writes nothing
bun $S/sheet.ts import --plan <scratch>/plan.json    # Import Orders on the user's yes, then what landed
```

1. `sheet.ts plan --save <file>` reads Planner and Incoming through the debugging Chromium, the ledger and the forwarders' parcel lists, and writes nothing to the sheet. **Relay its output to the user in a code block, as printed**: questions first, then each parcel's changes with ids (`K` keys to write, `U` updates, `I` inserts), then notes. the user answers by id ("yes except I2"). What each part means is in `reference/sheet-contract.md`.
2. On the user's yes, write from the saved file, never from a second plan. It holds `records` (each with its printed `id`, the Planner `row` and `name` it was planned against, and `cells`: Incoming's columns in order, ready to append), `backfills` (each with `id`, `row`, `name`, the `key` to write into Planner and its `record`, the cells to append), `questions` and `warnings`. Leave out the ids the user excluded. The write is an append of cells, each a string as the file holds it, made with the harness's own Sheets tool (`harness/` here names it for yours). A harness with none stops here and says so: the filing stands, nothing is lost, and the next `sheet.ts plan` proposes the same records. Never type or paste the cells into the sheet by hand: the sheet re-reads typed text in its own locale. How a `K` is written depends on Incoming's column O, which the saved file reflects:
   - **`backfills` empty, `K` ids under `records`** (Incoming's O1 reads `row`): append every record below Incoming's last used row, all of its cells; nothing is written to Planner. Import Orders keys each row itself, while the row still holds the name planned.
   - **`K` ids under `backfills`** (no `row` column yet): read `B<r>:P<r>` of each row a key goes to and check its name; write the keys into Planner `P`, then append the records.
3. `sheet.ts import --plan <file>` runs Spending Plan → Import Orders through the browser, on the user's yes, prints the counts and each staged record's result, then reads Planner back and looks for every approved change: a K's key on its row under the planned name, a U's state, lane and tag, an I's row by key and name. Pass the ids the user left out as `--except K2,I1`. It ends `landed: every approved change (…)`, or names each miss (`not landed: U3 row 41: tag is "Amazon", not "Amazon 1610"`) and fails: read that row before anything else. Records staged without a saved plan are read back by hand.

An order the ledger does not hold (a forwarder's without a script) is matched by hand by the same rules.

An order the ledger does not hold (a forwarder's without a script) is matched by hand by the same rules.

**An order in hand.** `✅` comes only on the user's word: stage a record of the key and `✅` in Incoming, then `sheet.ts import`. When every line of the order is `✅`, amanati's "An order in hand" archives its mail.

Afterwards, refresh the dashboard (`$P/dashboard.ts refresh`; amanati's `reference/dashboard.md`).

**Long runs.** `sheet.ts`, and with a `[sheet]` a forwarder command's `create` and `update`, `status.ts --all` and `dashboard.ts refresh`, can wait: up to five minutes for a Google sign-in, a minute after Google's 429, up to six and a half minutes for an import to write its results. A harness that stops a command after two minutes can cut an import off after the sheet applied it: give these ten minutes, or run them in the background.

## When something goes wrong

| Symptom | What to do |
|---|---|
| "sheet: not signed in to Google" | The run opened Google's sign-in in a tab brought forward and waits up to five minutes: tell the user. "signed in to Google, but the sheet still answers with a page" means the signed-in account may not open the sheet. "Google is limiting the exports (HTTP 429)" means too many reads in a minute: wait one. |
| A read "may be cut short" or "ends inside the … block" | A saved read (`--planner`, `--incoming`) stopped early: read the whole tab again. The browser's reads are open-ended and cannot be cut. |
| `! … held by the last import (pending: …)` or `(refused: …)` in a plan | The import is waiting on the sheet: add the month it names (Spending Plan → Add Month), or run Spending Plan → Rebuild All Months; then import again. |
| `! … errored` in a plan, or "row N is now …: clear this record" | The import refused that record: fix or clear it in Incoming (its result column says why), then plan again. |

## Files

- `reference/sheet-contract.md` — every rule of the plan and the import's side.
- `parcel-addon.ts` — what this add-on adds to amanati's filing, `status`, `doctor`, dashboard and `setup` (that skill's `scripts/addon.ts` says what an add-on is).
- `scripts/` — `sheet.ts` (the commands), `sheet-sync.ts` (the plan), `sheet-model.ts` (the two reads), `sheet-browser.ts` (the exports and the import), `filing-sheet.ts` (a filing's part).
- `tests/` run with amanati's: `bun run check` from the repository root.
