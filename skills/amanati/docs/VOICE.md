# Voice

How every string a script prints is written. `tests/voice.test.ts` holds what a test can.

## Rules

1. **One reader a line.** A line is the user's or the agent's. In a status line the user's words come first and the agent's follow ` — `. A stop's first line is the agent's.
2. **A question says what its answer does.** One line ending in `?`, a line of why only where the question cannot say it, then what yes and no each do: 16, 14 and 10 words at most.
3. **The budgets are a question tool's.** Four yes-or-no questions a stop. A typed answer is asked as text; so is a longer list, shown by name.
4. **A fix is a command or an action.** Never a source file, a doc's path, a profile table to edit, a key to press, or "tell the user".
5. **Never shorten a message into a step that undoes its guard.** Two steps that end differently stay two, the safe one first.

## One word per thing

| Say | Not |
|---|---|
| the 300 GEL limit | the line, the customs line |
| declaration, for what Amanati files | for Boxette's service, which clears a parcel through customs |
| no order on record | not in the ledger |
| extra insurance | additional insurance |
| not set up | the profile has no `[table]` |

## Before and after

```
before  Give the scripts a read-only token for the vault "Amanati" alone?
after   Give the scripts a read-only token of their own?
          It reads the vault "Amanati" alone: every login must sit there.

before  As <vault>/<item title>; Enter to skip.
after   As <vault>/<item title>.

before  parcel 6: not in the ledger — `boxette.ts ledger-add` its lines
after   parcel 6: no order on record — `boxette.ts ledger-add` its lines

before  the profile has no [forwarders.boxette]: add Boxette's table (forwarders/boxette.md § Account)
after   Boxette is not set up: `setup.ts add forwarder boxette`

before  […] Check which item the profile names for that mailbox, or set the item's user name to it
after   […] Name the right item for that mailbox; only if this is its item, set its user name

before  At 300 GEL or more, have Boxette file the customs declaration?
after   At 300 GEL or more, have Boxette clear the parcel through customs?
```
