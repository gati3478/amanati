# Amanati

Parcel forwarding to Georgia, for coding agents. *Amanati* is Georgian for a parcel.

A skill for a coding agent (Claude Code, and any harness that reads `SKILL.md` skills) that files your online orders with a parcel forwarder for delivery to Georgia. You shop abroad with the forwarder's address; the forwarder flies the parcel to Tbilisi; each parcel has to be announced and declared for Georgian customs. The skill finds the order in your mail, builds the declaration from the invoice as printed, shows you a dry run, and files it on your yes. It keeps a ledger of what it filed and a dashboard of what is on its way.

| Forwarder | From | Filed through |
|---|---|---|
| Boxette (boxette.ge) | USA | the API behind its site |
| Camex (camex.ge) | UK, Germany | its site's pages |
| USA2Georgia (usa2georgia.com) | USA | the API behind its site |

**What it will not do.** File, change or delete a parcel without your yes on its dry run: a declaration is a customs statement in your name. See, type or store a password: it reads your password manager, and you store each login there yourself. Write Georgian on its own: it reuses the descriptions of your past filings. Poll: it runs when you ask.

## What you need

It was built and is used on macOS. On Linux the whole test suite passes in a container, but no filing has been made from one: see [What breaks first](#what-breaks-first).

| Program | For | macOS | Linux |
|---|---|---|---|
| [Bun](https://bun.sh) (built on 1.4) | running the scripts | `brew install bun` | bun.sh's installer |
| A password manager's CLI: Proton Pass (`pass-cli`) or 1Password (`op`) | every sign-in | from its maker | from its maker |
| [himalaya](https://github.com/pimalaya/himalaya) 3 or later | reading your mailboxes over IMAP | `brew install himalaya` | `cargo install himalaya` or its release binary; distributions carry an older one or none |
| `pdftotext` | reading an invoice PDF | `brew install poppler` | `poppler-utils` (apt, dnf), `poppler` (pacman) |
| Chromium | optional, below | chromium.org | `chromium` (apt, dnf, pacman) |
| `secret-tool` | Linux only, and only for an access token: the keyring | not needed (Keychain) | `libsecret-tools` (apt), `libsecret` (dnf, pacman) |

**Chromium, and what it is for.** Two things are read through a browser you are signed in to, because neither has an API a person can use: an Amazon order's page (`amazon.ts`), and, with the spending-sheet add-on, a Google Sheet. The scripts start a Chromium of their own profile with a debugging port and you sign in to it once. Any process on your machine can drive that browser through the port, as you: `reference/credentials.md` says why this was chosen and what it costs. Without Chromium everything else works; an Amazon order is then transcribed from its invoice like any other shop's.

`doctor.ts` checks all of this and says how to install what is missing:

```sh
bun <your clone>/skills/amanati/scripts/doctor.ts
```

## Installing

**Claude Code**, as a plugin, from the repository as its own marketplace:

```sh
claude plugin marketplace add gati3478/amanati
claude plugin install amanati@amanati
```

The plugin carries both skills and a session-start hook that says one line while the skill is not set up.

**Another harness** reads the skill from a folder. Clone the repository (`git clone https://github.com/gati3478/amanati`), run `bun install` in it, and link `skills/amanati` (and `skills/spending-sheet`, if you want the add-on, beside it under the same parent) into the folder your harness reads:

| Harness | Folder |
|---|---|
| pi, opencode, OpenClaw | `~/.agents/skills/` |
| Antigravity (`agy`) | `~/.gemini/config/skills/` |
| Hermes | `~/.hermes/skills/`, or a folder listed under `skills.external_dirs` |

Each has a short file in `skills/amanati/harness/`. Only Claude Code has run the skill; the others' files are written from their documentation and say so.

## Setting up

Say "set up parcel forwarding" to your agent. It asks you each question and proves each answer (a sign-in, a mailbox read) before writing it to `~/.config/amanati/profile.toml`. Or run the same questions yourself, in one sitting:

```sh
bun <your clone>/skills/amanati/scripts/setup.ts
```

Before either, store in your password manager: your forwarder login (with the forwarder's site as its address), and an app password for each mailbox to search. Two of the questions are rulings only you can make, because they are statements to customs: whether postage and what a gift card paid count towards the declared value.

[`docs/WALKTHROUGH.md`](skills/amanati/docs/WALKTHROUGH.md) is a made-up run from nothing to a first dry run, with each command's real output; [`docs/sample-profile.toml`](skills/amanati/docs/sample-profile.toml) is the profile it leaves.

## Using it

"My order from … shipped", "file the parcel", "what needs me", "what's on boxette", "refresh the parcel dashboard". Every job starts from `status.ts`, which lists what waits for you: an order that shipped and is not filed, a parcel near the customs line, freight unpaid.

At 300 GEL or more declared, a parcel pays 18 % VAT and a fee. The scripts hold that line and warn near it; they never lower a declared value to get under it.

## What breaks first

- **A forwarder changes its site.** Camex has no API, so its pages are parsed, and a page that no longer reads whole is refused rather than half-read: you will see an error, not a missing parcel. Boxette's and USA2Georgia's are the APIs behind their own sites: unofficial, undocumented, and theirs to change.
- **A sign-in that needs you.** A captcha, a second factor or an expired session in the Chromium stops a run until you finish it in that window; the script says it is waiting and for what.
- **An access token nearing its end.** `doctor.ts` counts its days and says how to renew.
- **Your mail provider.** Order mail is found by subject and sender; a shop that mails through a relay under another name may need pointing at once (`reference/mail.md`).
- **Linux.** The keyring through `secret-tool`, where Chromium is looked for, and the install hints are written from the distributions' documentation. The tests pass there; nobody has filed from there.
- **Any forwarder but these three**, and any destination but Georgia: not supported. [`docs/ADDING-A-FORWARDER.md`](skills/amanati/docs/ADDING-A-FORWARDER.md) says what a fourth takes.

## The spending-sheet add-on

`skills/spending-sheet` keeps a Google Sheet of your own in step with what is filed. It was built for one sheet's layout and is of little use without that layout; the main skill is whole without it.

## Working on it

```sh
bun install
bun run check    # type check and every test, offline, against stand-ins
```

No test reaches a real forwarder, mailbox or password manager. [`docs/DESIGN.md`](skills/amanati/docs/DESIGN.md) holds each feature's intent, decisions and limits; [`docs/MAINTAINING.md`](skills/amanati/docs/MAINTAINING.md) the checks a change runs.

## Licence

[MIT](LICENSE). It began as a fork of `github.com/NodarDavituri/shipping-forwarders`, a repository that has since been taken down; [`docs/MAINTAINING.md`](skills/amanati/docs/MAINTAINING.md) names the commits taken from it.
