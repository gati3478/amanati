# Amanati

Parcel forwarding to Georgia, for coding agents. *Amanati* is Georgian for a parcel.

A skill for a coding agent (Claude Code, or any harness that reads `SKILL.md` skills). You shop abroad with a forwarder's address, and each parcel must be declared for Georgian customs. The skill finds the order in your mail, builds the declaration from the invoice, shows a dry run, and files it on your yes. It keeps a ledger of what it filed and a dashboard of what is on its way.

| Forwarder | From | Filed through |
|---|---|---|
| Boxette (boxette.ge) | USA | the API behind its site |
| Camex (camex.ge) | UK, Germany | its site's pages |
| USA2Georgia (usa2georgia.com) | USA | the API behind its site |

**It will not** file, change or delete a parcel without your yes on a dry run; see, type or store a password (it reads your password manager); write Georgian on its own (it reuses your past descriptions); or poll (it runs when you ask).

## What you need

Built and used on macOS. On Linux the tests pass, and nobody has filed from there.

| Program | Needed | macOS | Linux |
|---|---|---|---|
| [Bun](https://bun.com) (built on 1.4) | always: it runs the scripts | `curl -fsSL https://bun.com/install \| bash` | the same |
| A password manager's CLI: Proton Pass (`pass-cli`), 1Password (`op`) or Bitwarden (`bw`) | always: every sign-in is read from it | `brew install proton-pass-cli`, `brew install 1password-cli`, or `brew install bitwarden-cli` | `curl -fsSL https://proton.me/download/pass-cli/install.sh \| bash`, 1Password's package for your distribution, or Bitwarden's release binary |
| [himalaya](https://github.com/pimalaya/himalaya) 3 or later | with a mailbox: it reads your mail over IMAP | `brew install himalaya` | its release binary, which `setup.ts install` puts in `~/.local/bin`; distributions carry an older one or none |
| `pdftotext` | with a mailbox: it reads an invoice PDF | `brew install poppler` | `poppler-utils` (apt, dnf), `poppler` (pacman) |
| Chromium, or for Amazon Chrome, Brave or Edge | with a mailbox, or for Amazon: below | chromium.org; for Amazon with none of the four, `setup.ts add amazon` installs Google Chrome on one yes | `chromium` (apt, dnf, pacman) |
| `secret-tool` | Linux only, and only for an access token: the keyring | not needed (Keychain) | `libsecret-tools` (apt), `libsecret` (dnf, pacman) |

**Two of these cost money.** Proton Pass's CLI comes with a paid Pass plan (Plus, Family, Professional or a Proton bundle), not the free one. A Proton Mail address is read through Proton Mail Bridge, which needs a paid Proton Mail plan.

**Chromium** does two jobs. With a mailbox, its binary prints an order's mail as the invoice a filing uploads: no window, no sign-in. For Amazon, `setup.ts add amazon` takes the first of Chrome, Brave, Edge and Chromium it finds, starts it on a profile of its own with a debugging port, and opens Amazon's sign-in there: you sign in once. Any process on your machine can drive that profile through the port, as you: `reference/credentials.md` has the reasoning. Without Amazon set up, an Amazon order is read from its invoice like any shop's.

`doctor.ts` checks all of this and says how to install what is missing; `setup.ts install` installs it, on one yes where no password is needed, and names one line to paste in a terminal where `sudo` is:

```sh
bun <your clone>/plugin/skills/amanati/scripts/doctor.ts
bun <your clone>/plugin/skills/amanati/scripts/setup.ts install
```

## Installing

**Claude Code:**

```sh
claude plugin marketplace add gati3478/amanati
claude plugin install amanati@gati3478
```

The plugin carries the skill and a hook that says one line until it is set up.

**Another harness:** clone the repository (`git clone https://github.com/gati3478/amanati`) and link `plugin/skills/amanati` into the folder your harness reads. The scripts need nothing installed beside the programs above:

| Harness | Folder |
|---|---|
| pi, opencode, OpenClaw | `~/.agents/skills/` |
| Antigravity (`agy`) | `~/.gemini/config/skills/` |
| Hermes | `~/.hermes/skills/`, or a folder listed under `skills.external_dirs` |

Only Claude Code has run the skill. The others' notes in `plugin/skills/amanati/harness/` are written from their documentation.

## Setting up

Say "set up parcel forwarding" to your agent. Have two things ready: a password manager's CLI installed and unlocked, and your forwarder login stored in it, with the forwarder's site as its address. The agent asks about six questions, proves each answer (a sign-in) and writes `~/.config/amanati/profile.toml`; after that it can file from an invoice PDF you hand it. Two of the questions are statements to customs and yours alone: whether shipping, and what a gift card paid, count towards the declared value.

A mailbox, so it finds an order's mail itself, and Amazon are added later, when you want them: an app password for the mailbox goes in your password manager first. Outlook.com and Hotmail take no app password over IMAP since September 2024, so their mail cannot be read: hand over the invoice, or forward the order's mail to a mailbox that does.

[`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) is a made-up run from nothing to a first dry run; [`docs/sample-profile.toml`](docs/sample-profile.toml) is the profile it leaves.

## Using it

"My order from … shipped", "file the parcel", "what needs me", "what's on boxette", "refresh the parcel dashboard". Every job starts from `status.ts`, which lists what waits for you: an order that shipped and is not filed, a parcel near the customs line, freight unpaid.

At 300 GEL or more declared, a parcel pays 18 % VAT and a fee. The scripts hold that line and warn near it; they never lower a declared value to get under it.

## What breaks first

- **A forwarder changes its site.** Camex's pages are parsed, and a page that no longer reads whole is refused, never half-read. Boxette's and USA2Georgia's are the unofficial APIs behind their sites.
- **A sign-in that needs you.** A captcha, a second factor or an expired session stops a run until you finish it in the browser's window.
- **An access token nearing its end.** `doctor.ts` counts its days and says how to renew.
- **Your mail provider.** Order mail is found by subject and sender; a shop that mails under another name may need pointing at once (`reference/mail.md`).
- **Linux.** The keyring, Chromium's place and the install hints are written from documentation.
- **Any other forwarder or destination** is not supported. [`docs/ADDING-A-FORWARDER.md`](docs/ADDING-A-FORWARDER.md) says what a fourth takes.

## Working on it

```sh
bun install
bun run check    # type check and every test, offline, against stand-ins
```

No test reaches a real forwarder, mailbox or password manager. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) is the code's shape, [`SECURITY.md`](SECURITY.md) what the scripts refuse whatever a mail says. [`docs/DECISIONS.md`](docs/DECISIONS.md) holds each feature's intent, decisions and limits; [`docs/MAINTAINING.md`](docs/MAINTAINING.md) the checks a change runs.

## Licence

[MIT](LICENSE). It began as a fork of `github.com/NodarDavituri/shipping-forwarders`, a repository that has since been taken down; [`docs/MAINTAINING.md`](docs/MAINTAINING.md) names the commits taken from it.
