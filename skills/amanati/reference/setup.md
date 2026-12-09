# Setting up

The profile is made by `scripts/setup.ts`, in one of two ways: a part at a time by named commands, which a model drives in conversation with the user, or in one sitting by its interview, which the user runs in a terminal. Both ask the same questions and prove each answer the same way, and both add to a profile that exists without rewriting it.

## A part at a time

| Command | Its flags, each an answer of the user's |
|---|---|
| `setup.ts show` | none: the profile, a line a part, or that there is none |
| `setup.ts add secrets` | `--manager` proton-pass or 1password · `--token` y or n: read through a token of the scripts' own · `--renew` y or n, asked only when an agent of that name exists already or its token nears its end · `--expires` a day, asked only when the manager cannot say it |
| `setup.ts add forwarder boxette\|camex\|usa2georgia` | `--login` its item · `--shipping` and `--gift-cards` y or n, with the first forwarder only: what every declaration counts · Boxette: `--insurance-top-up`, `--customs-service`, and once it has signed in `--always-on-services`, Boxette's own numbers off the list the command prints, spaces between (empty for none) · Camex: `--room-code` · `--earlier` y or n, asked only when the forwarder already carries parcels: leave them out of what needs the user |
| `setup.ts add mailbox <address>` | `--login` the item of its app password · `--imap host:port` (with ` starttls` after it for a plain port), asked only when the provider publishes no settings · `--archive` y or n, asked only when the server marks an archive folder |
| `setup.ts add amazon` | `--login` its item |
| `setup.ts add <an add-on's id>` | the add-on's own (the spending sheet, `sheet`: `--planner`, `--incoming`) |

**Before the first command, tell the user what this is and what to have ready**, in a sentence or two: setup asks which password manager, forwarders and mailboxes they use, checks each answer by signing in, and files or sends nothing; each login has to be stored in their password manager first (the forwarder's, and an app password for each mailbox).

Run a command with the answers the user has given. One that lacks answers stops, writes nothing and states each question under the flag that answers it:

```
setup: add forwarder boxette needs 5 answers. Put each question to the user, then run it again with every flag.

--shipping
  Declare the shop's shipping charge as part of a parcel's value?
    The law counts it (Customs Code Art. 44 §6); 18% VAT starts at 300 GEL.
    y  items and shipping
    n  items only
```

Put each to the user as it stands, with what each answer does, as options where the harness has a question tool. A list to pick from shows a number before each choice; show the user the names (and prices) and pass the numbers. Never answer one for them: two are statements to customs. Then run the command again with every flag. A question that depends on a sign-in (Boxette's services, parcels it already carries, a mailbox's archive folder) comes in a second stop. `--<flag> "<value>" is no answer to:` means the value was not one the question takes. A flag the command does not ask for is refused with the list of those it takes, so an answer cannot land on another question.

**A login is picked, not recalled.** With a token, the `--login` question lists the logins in the token's vault: pass the title the user picks. Without one it takes a whole reference.

`--vault <name>` goes with any command (default `Amanati`): the Proton Pass vault a token reads, after which its agent and keyring item are named.

**Proof before a write.** A forwarder's login signs in and its parcel list is read; a mailbox answers with one envelope from each folder searched; a token signs in. A line starting `FIX` and exit 1 mean nothing was written: relay the line.

**What only the user does.**

- **Stores each login** in the password manager's own app. A forwarder's or Amazon's item carries the site's address; a mailbox's carries the mailbox's login (`reference/credentials.md` § Whose login an item is). No named command takes a password. In the terminal interview alone, under Proton Pass, `new` at a login question stores one typed there with the echo off.
- **Unlocks Proton Pass for a token.** `add secrets --token y` makes the vault when absent, the agent and its token, puts the token in the keyring and signs in with it as proof. It needs the user's own `pass-cli` session signed in and unlocked; locked, it stops with the command the user runs in a terminal of their own. Run it again after.
- **Makes a 1Password service account** in 1Password, with read access to the vault holding the logins, and puts its token in the keyring with the one command `add secrets --token y` prints. That command asks for the token at its own prompt, so the token passes through no model.

A token is kept in the machine's keyring: the macOS Keychain, or libsecret's `secret-tool` on Linux.

## Changing it later

- `setup.ts set <key> <value>` writes one answer in place: `declare.shipping`, `declare.gift_cards`, `dashboard.url`, `dashboard.artifact`, `dashboard.look`, and a forwarder's `forwarders.<id>.login` or ruling. A forwarder's key is proven by a sign-in first. An add-on's own key of a forwarder's table is written too, proven by the add-on's reader and no sign-in: the spending sheet's `forwarders.<id>.lane`, or `forwarders.<id>.lane.<origin>` for one per origin. It writes nothing else: a forwarder's address, the browser's binary and the ledger's path decide where a login is sent and what is run, so those are the user's own edits of the file.
- `setup.ts remove forwarder <id>` and `remove mailbox <name>` take that table out and leave every other byte. A mailbox is changed by removing and adding it.
- `setup.ts add secrets --renew y` renews a Proton Pass token near its end, the user's session unlocked. A service account's token is replaced in 1Password and put in the keyring again.

## In one sitting

`bun <this skill's folder>/scripts/setup.ts` in a terminal says what it is and what to have ready, asks everything in order under a heading a step, runs `doctor.ts`, and ends with what to say next. It is the user's to run: give them the command. It refuses input that is not a terminal, because answers piped in can fall out of step with the questions.

## What a profile may leave out

Only `[secrets]`, `[declare]` and a forwarder are needed. Without `[dashboard]`, `dashboard.ts refresh` writes the local page alone. Without `[[mailboxes]]`, `status` has no mail source and `mail.ts` refuses in one line; without `[amazon]`, `amazon.ts` does. Each is held by a test.

## Checking

`scripts/doctor.ts` says, a line each, whether every program, the password manager and its token, each forwarder's sign-in, each mailbox, the browser and the installed copy answer, with what to do beside each `FIX`. With no profile it checks the programs and the installed copy. Run it after setting up, and when a job fails in a way a sign-in, a missing program or an old install would explain.

## Not on macOS

The scripts were built and run on macOS. On Linux the keyring is `secret-tool`, and where Chromium is looked for and how each program is said to be installed are a table read from the distributions, not from a run: none of it has been tried there. `doctor.ts` says what is missing; a Chromium elsewhere is named by the user in the profile's `[browser] chromium`.
