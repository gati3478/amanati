# Every command, and what to do when one fails

## Commands

`S` is the `scripts` folder, as in `SKILL.md`.

```bash
$S/doctor.ts                            # every program, sign-in and mailbox, a line each with its fix; files nothing
$S/setup.ts show                        # the profile, a line a part; add, set and remove are in reference/setup.md
$S/boxette.ts me                        # room code, user id
$S/boxette.ts list                      # parcels in flight; --all, or --status expected | warehouse | transit | arrived | all; --json
$S/boxette.ts show <shipmentId>         # the edit form; once shipped, the read-only view
$S/boxette.ts arrived [--all]           # in Tbilisi: freight unpaid, held at customs, not declared
$S/boxette.ts check-track <code>        # exists | new
$S/boxette.ts limits                    # 300 GEL limit, NBG rate, service prices; --json
$S/boxette.ts update <shipmentId> spec.json                 # a preview; --yes sends
$S/boxette.ts update <shipmentId> spec.json --replaces <other>  # the same, taking the order off the parcel it is on record as: an expected one is deleted (forwarders/boxette.md)
$S/boxette.ts delete <shipmentId>       # a preview; --yes deletes (expected parcels only, on the user's yes)
$S/ledger.ts check                      # a verdict per forwarder, then entries its list contradicts and live parcels the ledger lacks
$S/boxette.ts ledger-add entry.json     # a preview; --yes appends an entry by hand (reference/ledger.md)
$S/camex.ts list [--all]                # Camex's parcels on their way; --all adds its history
$S/camex.ts categories                  # Camex's package types, a spec's categoryId there
$S/camex.ts update <id> spec.json       # a preview; --yes sends (a parcel not flown yet, or not declared yet)
$S/camex.ts ledger-add entry.json       # the order lines of a parcel declared by hand; a preview until --yes
$S/camex.ts ledger-move <advance> <id>  # a parcel declared in advance and listed under a new id on arrival: its ledger lines move there; a preview until --yes
$S/usa2georgia.ts list [--all]          # USA2Georgia's parcels on their way; --all adds its latest received
$S/usa2georgia.ts categories            # USA2Georgia's product codes, a spec's categoryId there, with what was filed under each
$S/usa2georgia.ts update <id> spec.json # a preview; --yes sends (a parcel still expected, or not declared yet)
$S/usa2georgia.ts ledger-add entry.json # the order lines of a parcel declared there by hand; a preview until --yes
$S/usa2georgia.ts comment               # each parcel on its way with the comment its ledger lines give; --yes writes it where none is, or an earlier entry's is
$S/boxette.ts login                     # signs in and caches the token; prints where, never the token
$S/boxette.ts categories [--refresh]    # Boxette's category list; --refresh reads it again into the cache
$S/ledger.ts dismiss <forwarder:id | id | "shop #order" | sender-host> --reason <why> [--yes]   # status stops raising it; a parcel as status prints it, camex:2000000 (a bare id only with one forwarder)
$S/ledger.ts wait "shop #order" [--name <what it is>]   # status waits on an order the user names, whose mail is gone or was never found; --name, on one it waits on too, says what the dashboard calls it
$S/mail.ts eml <account> <mailbox> <id> <out.eml>          # one raw message
$S/mail.ts pdf <in.eml> <out.pdf>                           # a saved message, printed
$S/mail.ts inbox <account> <query>                          # the inbox's matches, for archive (an opted-in mailbox only)
$S/mail.ts archive <account> <id,id,…>                      # moves them to the mailbox's archive folder
```

A parcel added without tracking, or one Boxette added itself on arrival (`NOT DECLARED`), is finished with `update`: a full replacement, so the spec carries everything again; `"invoice": null` keeps the stored invoice. Read the dry run's change list before filing. "My US address" is the warehouse address on the user's Boxette profile page; `me` prints the room number its line 2 carries.

## When something goes wrong

| Symptom | What to do |
|---|---|
| "bun read … into this run" | The script was started as `bun <script>` in a folder holding a `bunfig.toml` or a `.env`, which bun read into it. Run it as its path (`$S/<script> …`): its first line starts bun so that it reads neither. |
| "permission denied" on `$S/<script>` | The install lost the scripts' executable mode. Run `bun --no-env-file --config=/dev/null $S/<script> …` in its place, the same start as the script's first line, written whole. |
| A sign-in fails, a program is missing, or the skill behaves like older code | `doctor.ts`: relay each `FIX` line. A `plugin` line names the update that brings the installed copy up to its source. |
| "… token: … days left" as a `FIX` | The token nears its end: the line says how it is renewed (`reference/setup.md` § Changing it later). |
| "amazon: … finish it in the Chromium window brought forward" | Amazon wants something only the user can give (captcha, SMS code, approval): tell the user; the run waits up to five minutes. Exit 2 means the wait ran out: the user finishes in the tab left open, then run it again (`stores/amazon.md`). |
| "amazon: order … was cancelled …" | Nothing is there to file. Tell the user; an order `status` still lists is dismissed only on their word (`ledger.ts dismiss`). |
| "… Amazon refunded … of …", "a shipment's status is …" | Something of the order came back or never left, and the page does not say what: ask the user what is in the box, then write the spec as `stores/amazon.md` says of a refund. |
| "etsy: Etsy shows no purchase page …" | The debugging browser is not signed in to Etsy, or Etsy is checking it: tell the user; the run waits up to five minutes for them to sign in there (Etsy mails a code). Exit 2 means the wait ran out: the user finishes in the tab left open, then run it again (`stores/etsy.md`). |
| "etsy: Etsy order … was cancelled …" | The order was cancelled: Etsy opens its cancelled orders in place of the purchase page, so nothing was read and there is nothing to file. Tell the user; an order `status` still lists is dismissed only on their word (`ledger.ts dismiss`). |
| "… is running without its debugging port" | the debugging browser was started without the port: the user's Chromium, or the window on Amanati's own profile that the line names. The user quits it (⌘Q on a Mac), then run again. When it does not run at all, the scripts start it themselves, with the port, in a session of its own. |
| "port … answers from a browser on another profile" | The profile's browser has a folder of its own, and a browser on another profile holds its port, often the user's Chromium started with the port before. The user quits that browser (⌘Q on a Mac), then run again: the scripts start their own. |
| "… with /nojavascript even after its home page" | Amazon took the browser for one with JavaScript off, though the script opened its home page first to set the cookie it wants. The user opens that Amazon site in the browser once, then run again. |
| "… may be this filing" | A live parcel of the same shop and total is not in the ledger: `ledger-add` it, or `dismiss` it if it is another order, then file again. |
| "… sends mail for many shops" | The host is a mail relay, not the shop: use the shop's own site (from the invoice or the display name) as the spec's `shop` or an order dismissal's host. |
| "… is shared by many shops" | The host is a store platform or a bare suffix (`co.uk`), and a sender dismissal covers every host under it: dismiss the shop's own host (`brand.myshopify.com`), or its orders one by one. |
| "the ledger could not be read" | Fix the line it names in `ledger.jsonl` (append-only: never rewrite filed entries) before filing. |
| A filing warns the ledger append failed, or the new id is unknown | Save the line after the warning as `entry.json` (when its `"parcel"` is null, put in the id the `list` the warning names shows), run that forwarder's `ledger-add entry.json`, check it, then add `--yes`. |
| "Proton Pass … is locked" | The user's own session locked: the user runs `pass-cli session unlock` in a terminal of their own (a command run through the harness has none), then run it again. A profile with an access token never meets this (`reference/credentials.md`). |
| "… is not the login for …", "… carries no address", "… neither its email nor its user name says so" | The item the profile names is another site's or mailbox's, or does not say whose it is, so nothing of it was read out (`reference/credentials.md` § Whose login an item is). Tell the user which item and what the message says to add; never name another item to get past it. |
| "no answer in 60 s: …" | The mailbox's server took the connection and said nothing, or the password manager waits for the user: they unlock it, or give the fingerprint it asks for, then run it again. The same from an unlocked manager is the mail provider's own trouble: say so, and go on without that mailbox. |
| "… Gmail is asked through this session's own Gmail tools …" | No failure: make the calls it lists, then run the command it names (`reference/mail.md`). |
| "No answer was kept since this was last asked" | Make the calls, with the tools of the account it names. Only where those showed their whole answers is the plugin's hook not loaded, as after an install or an update in this session: the user starts a new one. |
| "… took no sign-in with the token" | The token expired or was revoked, or there is no network: `reference/setup.md` § Changing it later says how it is renewed. |

## Where the files are

- `~/.config/amanati/profile.toml` — every per-user value, written and added to by `setup.ts` (`reference/setup.md`). `~/.local/share/amanati/ledger.jsonl` — parcels ↔ order lines, and dismissals, with `waiting.json` beside it, the orders `status` waits on (`reference/ledger.md`). `~/.cache/amanati/` — what can be rebuilt: Boxette's token, Camex's session, himalaya's config, a Proton Pass token's session, refreshed categories, the order ids each mail's body named, what the session's Gmail tools answered a script (dropped when its command ends; of one never finished, by the first `status.ts` or `mail.ts` an hour on), and `state.json`, the last results `status` reads. They follow `XDG_CONFIG_HOME`, `XDG_DATA_HOME` and `XDG_CACHE_HOME` when set. The data the scripts write (plans, exports, mail, invoices, the ledger, the cache) is created readable by the user alone.
