# Setting up

The profile is made by `scripts/setup.ts`, a part at a time by named commands, which a model drives in conversation with the user. Each answer is proven before it is written, and a profile that exists is added to, never rewritten.

## The first command

`setup.ts add forwarder` begins the profile, and with a login stored is all a first filing from an invoice PDF needs. It finds the password manager whose program (`pass-cli`, `op` or `bw`) or app is installed, and installs its program on the `--install` yes; it proves the user's own session answers, takes the forwarder whose site holds a login there (with logins at two forwarders' sites it asks `--forwarder`; with none it stops, naming each site), finds that login by its address, and writes `[secrets]`, `[declare]` and the forwarder's table at once. Its rulings take the forwarders' usual practice unasked, and the first dry runs say each with the command that changes it. It asks nothing about a token. With more than one found, even when only one has its program, it asks `--manager` first; with neither a program nor an app it stops with the command that installs each; with the session locked it stops with how to unlock it. Bitwarden's own session is `BW_SESSION` in the scripts' environment: where it is not exported, `add secrets --token y` comes first (below).

A mailbox, Amazon and a token of the scripts' own come later, when the user wants them: never ask for them first. A mailbox's password is found as a login is: an app password at the page its provider makes one (Gmail, iCloud, Yahoo and Fastmail are known), else at its server; with none stored, the stop gives that page as a link, the address to store it under and the user name it carries. A Proton address is read through Proton Mail Bridge, which needs a paid plan. `add amazon` on a profile that names no browser takes the first of Chrome, Brave, Edge and Chromium it finds, starts it on a profile of its own, and opens Amazon's sign-in there for the user. Without a mailbox an order comes from the invoice PDF the user hands over.

## Every command

| Command | Its flags, each an answer of the user's |
|---|---|
| `setup.ts show` | none: the profile, a line a part, or that there is none |
| `setup.ts add forwarder [boxette\|camex\|usa2georgia]` | `--forwarder`, asked only with no forwarder named and logins at more than one forwarder's site: one number off the list it prints · `--login`, asked only where more than one login carries the site's address: one number off the list it prints; an item's reference instead names the login · `--shipping` and `--gift-cards` y or n, never asked: a ruling of every declaration, false unless given · Boxette: `--insurance-top-up` and `--customs-service`, true unless given, and `--always-on-services`, Boxette's own numbers, spaces between, `2 113 203 209` unless given; `--pickup-office-id`, one number off Boxette's list, asked only of an account that names no office · Camex: `--room-code` · `--earlier` y or n, never asked: parcels the forwarder already carries are left out of what needs the user unless `n`, and the first dry run says so · `--manager` proton-pass, 1password or bitwarden, asked only on the first, with more than one manager's program or app installed · `--install` y or n, asked only when the manager's program is missing: run the command it shows |
| `setup.ts install` | `--install` y or n: run the one command shown, which installs every program the profile's parts need and lack, and with a mailbox a browser where none is found · `--manager`, as above, on no profile, and only when a manager found lacks its program |
| `setup.ts add mailbox <address>` | `--install`, asked only when himalaya or `pdftotext` is missing, or no browser is found to print mail with · `--login`, asked only where more than one item at the provider's app-password page or its server carries the mailbox's login: one number off the list it prints; an item's reference instead names it · `--imap host:port` (with ` starttls` after it for a plain port), asked only when the domain publishes no settings; where the host its mail goes to (its MX) has them, the question names that server, to confirm, and nothing is sent to it before; given, it is taken before the MX is asked · `--archive y`, never asked: a received order's mail moves to the folder the server marks as its archive |
| `setup.ts add secrets` | `--token` y or n: read through a token of the scripts' own · `--renew` y or n, asked only when an agent of that name exists already or its token nears its end · `--expires` a day, asked only when the manager cannot say it · `--manager`, as above, on no profile |
| `setup.ts add amazon` | `--login`, as a forwarder's · on a profile that names no browser, `--browser <path>`, never asked: the binary of the browser Amazon is read in, where the first found of Chrome, Brave, Edge and Chromium is not the one · `--install`, asked only on macOS with none of them found: Homebrew's Google Chrome |
| `setup.ts add <an add-on's id>` | the add-on's own, which its stop names |

**Before the first command, tell the user what this is and what to have ready**, in a sentence or two: setup finds the forwarder's login in their password manager by the site's address, checks it by signing in, and files or sends nothing; the login has to be stored there first, with that address, and the manager unlocked.

Run a command with the answers the user has given. One that lacks answers stops, writes nothing and states each question under the flag that answers it:

```
setup: add forwarder camex needs an answer. Put the question to the user, then run it again with every flag.

--room-code
  Your room code at Camex, from the address it gave you to ship to?
```

Put each to the user as it stands, with what each answer does. The first line says how they split: a yes-or-no question goes as options where the harness has a question tool, never more than four to a stop, and a typed one (a login's item, an address, a day) is asked as text. A list to pick from shows a number before each choice; show the user the names, take the answer as text and pass the numbers. Never answer one for them: two are statements to customs. Then run the command again with every flag. A question that depends on a sign-in, Boxette's office where the account names none, comes in a second stop. `--<flag> "<value>" is no answer to:` means the value was not one the question takes. A flag the command does not ask for is refused with the list of those it takes, so an answer cannot land on another question.

**A login is found, not recalled.** With one login at the site's address, setup uses it and says so; with several, the `--login` question lists them: pass the number the user picks. With none, it stops and says where to store one. A whole reference given with `--login` is taken as it is.

`--vault <name>` (default `Amanati`) names the Proton Pass vault a token is made on, after which its agent and keyring item are named. On a profile that has a token, leave it out: the vault is the one the token reads, and the flag only picks among several.

**Read, not asked.** Boxette's pick-up office is the one the account itself collects from, said in a line (`ok   pick-up office: …, the account's own`).

**A mailbox that takes no password.** A provider that publishes OAuth alone for IMAP (Outlook.com and Hotmail since 16-09-2024, app passwords included) is refused in one line before a login is asked for: its orders come from the invoice PDF, or from mail forwarded to a mailbox that takes an app password.

**Proof before a write.** The password manager's session answers; a forwarder's login signs in and its parcel list is read; a mailbox answers with one envelope from each folder searched; a token signs in. A line starting `FIX` and exit 1 mean nothing was written: relay the line.

**What only the user does.**

- **Stores each login** in the password manager's own app. A forwarder's or Amazon's item carries the site's address; a mailbox's carries the mailbox's login (`reference/credentials.md` § Whose login an item is). No command takes a password.
- **Unlocks Proton Pass for a token.** `add secrets --token y` makes the vault when absent, the agent and its token, puts the token in the keyring and signs in with it as proof. It needs the user's own `pass-cli` session signed in and unlocked; locked, it stops with the command the user runs in a terminal of their own. Run it again after.
- **Makes a 1Password service account** in 1Password, with read access to the vault holding the logins, and puts its token in the keyring with the one command `add secrets --token y` prints. That command asks for the token at its own prompt, so the token passes through no model.
- **Unlocks Bitwarden for a session.** `bw unlock --raw` in a terminal of the user's own prints one, and the one command `add secrets --token y` prints puts it in the keyring the same way. No day is asked for: a session has none (`reference/credentials.md` § Bitwarden says what ends it).

A token is kept in the machine's keyring: the macOS Keychain, or libsecret's `secret-tool` on Linux.

## Changing it later

- `setup.ts set <key> <value>` writes one answer in place: `declare.shipping`, `declare.gift_cards`, `dashboard.url`, `dashboard.artifact` (`false` declines a page of the user's own, `true` takes that no out), `dashboard.look`, and a forwarder's `forwarders.<id>.login` or ruling. A forwarder's key is proven by a sign-in first, and Boxette's `pickup_office_id` is one of Boxette's own list. `mailboxes.<name>.archive y` signs in and writes the folder the server marks as its archive; `n` takes it out. An add-on's own key for a forwarder is written too, in the add-on's table keyed by forwarder id, proven by the add-on's reader and no sign-in: `<table>.<id>`, or `<table>.<id>.<origin>` where it keeps one per origin. It writes nothing else: a forwarder's address, the browser's binary and the ledger's path decide where a login is sent and what is run, so those are the user's own edits of the file.
- `setup.ts remove forwarder <id>` and `remove mailbox <name>` take that table out and leave every other byte. A mailbox is changed by removing and adding it.
- `setup.ts add secrets --token y` gives a profile read through the user's own session a token of the scripts' own, which a locked session does not stop. In Proton Pass and 1Password its question names each login the profile holds outside the token's vault, and the yes moves them there and rewrites the profile; 1Password's token is then made by hand, and the stop names the vault the service account must read; `--renew y` renews a Proton Pass token near its end. Both need the user's session unlocked. A service account's token is replaced in 1Password and put in the keyring again, and a Bitwarden session by a new `bw unlock --raw` the same way.

## What a profile may leave out

Only `[secrets]`, `[declare]` and a forwarder are needed. Without `[dashboard]`, the local page is the dashboard until a harness that can makes the user a page of their own (`reference/dashboard.md`). Without `[[mailboxes]]`, `status` has no mail source and `mail.ts` refuses in one line; without `[amazon]`, `amazon.ts` does. Each is held by a test. `etsy.ts` reads in the browser `add amazon` starts on a profile of its own: without `[browser]`, which only that step writes, there is none, and none is made for Etsy alone yet.

## Checking

`scripts/doctor.ts` says, a line each, whether every program, the password manager and its token, each forwarder's sign-in, each mailbox, the browser and the installed copy answer, with what to do beside each `FIX`: for a missing program, the command that installs it. It asks only for what the profile uses: with no profile, bun and a password manager's program; himalaya and `pdftotext` once the profile has a mailbox; a browser with a mailbox (the profile's, else the first of Chrome, Brave, Edge and Chromium found) or Amazon. A mailbox or Amazon not set up is a `--` line naming the command that adds it, never a `FIX`. When a program is missing, its line before the count names `setup.ts install`. That installs every one on one yes where no password is needed (Homebrew on macOS; on Linux himalaya's release binary and Proton's installer, into `~/.local/bin`), and names the one line to paste in a terminal where `sudo` is. Run doctor after setting up, and when a job fails in a way a sign-in, a missing program or an old install would explain.

## Not on macOS

The scripts were built and run on macOS. On Linux the keyring is `secret-tool`, and where Chromium is looked for and how each program is said to be installed are a table: Debian's half ran on 13-12-2026, in a container; dnf's and pacman's names are read from the distributions, not run. `doctor.ts` says what is missing; a Chromium elsewhere is named by the user in the profile's `[browser] chromium`.
