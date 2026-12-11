---
name: amanati
description: "File the user's online orders with a parcel forwarder for delivery to Georgia, through Boxette (boxette.ge, USA), Camex (camex.ge, UK and Germany) or USA2Georgia (usa2georgia.com, USA): find the order in the user's mailboxes or take an invoice PDF, build the customs declaration, show it for approval, add or update the parcel, and refresh the parcel dashboard. USE WHEN the user says \"add this order to boxette\", \"file the parcel\", \"declare the parcel\", \"add tracking\", \"my order shipped\", \"what's on boxette\", \"boxette parcels\" (or the same of camex or usa2georgia), \"what needs me\", \"my US address\", \"refresh the parcel dashboard\", \"set up parcel forwarding\", or hands over an order email or invoice for forwarding. NOT for the user's budget or a spreadsheet (an add-on's own skill, where installed), for tracking a parcel no forwarder is carrying, or for buying anything."
---

# Amanati — online orders through a forwarder to Georgia

The user shops abroad with a forwarder's address; the forwarder flies the parcel to Tbilisi. Each parcel is announced and declared for Georgian customs, and recorded in a ledger. **Manual trigger only**: nothing polls.

| Forwarder | Rules | Script |
|---|---|---|
| Boxette (boxette.ge), USA — the default | `forwarders/boxette.md`, `forwarders/boxette-rulings.md` | `scripts/boxette.ts` |
| Camex (camex.ge), UK and Germany | `forwarders/camex.md`, `forwarders/camex-rulings.md` | `scripts/camex.ts` |
| USA2Georgia (usa2georgia.com), USA | `forwarders/usa2georgia.md`, `forwarders/usa2georgia-rulings.md` | `scripts/usa2georgia.ts` |

The scripts do the work: every step needs only a shell and the user. Every per-user value is in the profile, `~/.config/amanati/profile.toml` (or where `AMANATI_PROFILE` points). What one harness alone has (its question tool, its time limits, its tools for the dashboard, how it installs this skill) is a file in `harness/`: read the one named for yours when there is one.

## Rules that never bend

- **No filing without the user's yes on its dry run.** A declaration is a customs statement in the user's name. `create`, `update` and `delete` only preview without `--yes`; add it after the yes. This holds for every forwarder's script.
- **Never compute a declared price by hand:** transcribe the invoice as printed, credits and shipping included, and let the script work out what is declared.
- **Never show, type or ask for a password.** The scripts read the user's password manager; a login is named by its item there, which the user stores themself.
- **Never answer a setup question for the user.** Two of them are statements to customs, and a login named at the wrong question is a sign-in at the wrong site.
- **Never write Georgian yourself**, unless your harness's file in `harness/` says its model may. Reuse the phrases of the user's past filings; a new one comes from the user's own tool for Georgian (`harness/`), else from the user.
- **At 300 GEL or more declared, a parcel pays 18 % VAT and a fee** (`reference/customs.md`). The scripts hold the limit: Boxette's refuses its customs service (208) below it, and a parcel at it without 208 while the profile's `customs_service` is true; with that false it files with a warning. Camex and USA2Georgia warn and file. Relay every such warning.

## Talking to the user

Short, plain sentences. Script output is for you: tell the user what it means, never its commands, paths, flags or ids unless asked. In a status line, what follows ` — ` is yours alone. A setup question keeps its own words. A dry run is its table, the total against the 300 GEL limit, every warning, then one question.

## Setting up

`bun $S/setup.ts show` prints the profile, a line a part, or says there is none. With none, set the skill up with the user before any job; `reference/setup.md` has every command and question.

1. `setup.ts add forwarder <id>` begins the profile. It finds the password manager installed, or says how to install one, reads through the user's own unlocked session, and asks about no token. A command that lacks answers stops and states each question under the `--<flag>` that answers it. Put each to the user in its own words, through your harness's question tool, then run the command again with every answer so far.
2. Each part is proven before it is written (a sign-in, a mailbox read). A `FIX` line means nothing was written: relay it.
3. `doctor.ts`, until no line says `FIX`: it names each missing program with the command that installs it.

That is enough to file from an invoice PDF. `add mailbox <address>`, `add amazon` and `add secrets --token y` (a token of the scripts' own, which a locked session does not stop) come when the user wants them: never ask for them first. `setup.ts set <key> <value>` changes one answer later; `setup.ts remove forwarder|mailbox <name>` takes a part out. Setup takes no password: the user stores each login in the password manager's own app.

## Every job

`S` is the `scripts` folder beside this file, `<scratch>` any folder of the session's own. A command may run in a fresh shell: set `S` in the call that uses it.

```bash
S="<this skill's folder>/scripts"
bun $S/status.ts                                           # 0 what needs the user: run first
bun $S/mail.ts find --since <a month ago>                  # 1 the order and shipping mail
bun $S/mail.ts invoice <account> <mailbox> <id> <scratch>  # 2 the invoice PDF and its text
bun $S/amazon.ts order <orderId> --pdf <out.pdf> --json    #   Amazon: order, tracking, invoice
bun $S/boxette.ts phrases                                  # 3 Georgian descriptions from past filings
bun $S/boxette.ts create spec.json                         # 4 a preview; on the user's yes, --yes
bun $S/dashboard.ts refresh                                # 5 the dashboard, made current
```

- **0 Status first.** Tell the user its items before anything else, most urgent first. Orders not shipped yet are waiting, not work. A parcel or order that will never be filed here is silenced with `ledger.ts dismiss`, on the user's yes (`reference/status.md`).
- **1 Find the order.** When the user names a shop and `find` lacks it, search by its sender (`reference/mail.md`).
- **2 The invoice and the spec.** The ship-to address decides the forwarder, and so the script: each refuses an address that is not its own. Transcribe the invoice into the spec as printed, one `orders` entry per invoice; the script works out each declared price and refuses figures that do not add up (`reference/filing.md`; the fields are in the forwarder's own file).
- **3 Georgian.** Reuse the user's phrase for that kind of item verbatim. USA2Georgia takes a product code instead (`usa2georgia.ts categories`).
- **4 Dry run, yes, file.** Show the user the breakdown, every warning and anything guessed. On the yes, run it again with `--yes` and report the shipment id. Never file again after an unclear answer before checking the list (`reference/filing.md`).
- **5 Dashboard.** Refresh it unasked after a filing or an add-on's write, and when `status` says it is over a day old. Without a `[dashboard] url` the local page is the dashboard: give the user its path once (`reference/dashboard.md`).

**An add-on's part.** With an add-on installed and set up (a skill of its own beside this one), a dry run ends with that add-on's part, and one yes covers the order: show it with the rest. After `--yes`, the lines the add-on prints name its next step, and its own `SKILL.md` says how to take it.

**An order in hand.** When the user says an order arrived, and its mailbox has an `archive` folder in the profile, archive that order's mail unasked, never another order's (`reference/mail.md`).

**Long runs.** `dashboard.ts refresh`, `status.ts --all`, `amazon.ts` and, with an add-on that reads through the browser, a forwarder's `create` and `update` can wait up to five minutes for a sign-in only the user can finish. Give them ten minutes or run them in the background (`harness/`). Their stderr says when they wait and for what: relay that line at once.

**When something fails.** `doctor.ts` says, a line each, whether every program, the password manager, each sign-in and each mailbox answers, with what to do beside each `FIX`. It files nothing and waits for no one. `reference/commands.md` has a table of failures by their message.

## Where the rest is

- `reference/setup.md` — setting up and changing the profile; what a profile may leave out.
- `reference/status.md` — what `status` raises, and how an item is silenced.
- `reference/mail.md` — how order mail is found, and archiving an order in hand.
- `reference/filing.md` — the address, the spec, the dry run, each forwarder's differences, the guard against filing twice.
- `reference/dashboard.md` — the page, its refresh, a page of the user's own, changing it.
- `reference/commands.md` — every other command, failures by message, where the user's files are.
- `reference/ledger.md` — the ledger's entries. `reference/customs.md` — the law. `reference/credentials.md` — the password manager, a token, the browser.
- `stores/amazon.md`, `stores/etsy.md` — reading an order where mail does not carry it.
- `docs/DESIGN.md` — each feature's intent, decisions and limits; `docs/MAINTAINING.md` — the checks a change runs.
