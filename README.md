# Amanati

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/dashboard-dark.png">
  <img alt="The parcel dashboard: what needs you first, where every parcel is on its way with the day each flight lands, and how near each is to the customs limit" src="docs/images/dashboard-light.png">
</picture>

Your coding agent declares your parcels to Georgian customs, files each with Boxette, Camex or USA2Georgia on your yes, and keeps this page current. *Amanati* is Georgian for a parcel.

1. **Install it.** In a terminal, then start Claude Code:
   ```sh
   claude plugin marketplace add gati3478/amanati
   claude plugin install amanati@gati3478
   ```
   Another agent: see Harnesses, below.
2. **Say "set up parcel forwarding".** It finds your forwarder's login in your password manager, and installs what is missing on one yes.
3. **Hand it an order:** "my order from … shipped", or the invoice. It shows the declaration, and your yes files it.

It will not:
- file, change or delete a parcel without your yes on its dry run;
- see, type or store a password: your password manager keeps them;
- write Georgian of its own: descriptions come from past filings or from you;
- start a job unasked, or speak anything but English.

<details>
<summary><b>What you need</b>, by system</summary>

In daily use on macOS. On Linux it ran in a Debian 13 container on stand-in forwarders: the check, setup, a token in the real keyring, `doctor.ts`, a dry run and Chromium, with 1Password and Bitwarden real; the lines below were pasted into a bare one, up to `doctor.ts`. A real forwarder's sign-in, a mailbox, Amazon, a desktop's keyring and other distributions are untested there. Windows is not supported; WSL is Linux, untested.

| Program | Needed | macOS | Linux |
|---|---|---|---|
| [Homebrew](https://brew.sh) | macOS: setup installs through it | setup names its installer to paste | not needed |
| [Bun](https://bun.com) (built on 1.4) | always: it runs the scripts | `curl -fsSL https://bun.com/install \| bash` | the same, once `curl` and `unzip` are installed (apt, dnf, pacman) |
| `git` | to install: Claude Code's marketplace clones the repository | `xcode-select --install`; untested on a new Mac | `git` (apt, dnf, pacman) |
| A password manager's CLI | always: every sign-in is read from it | `brew install proton-pass-cli`, `1password-cli` or `bitwarden-cli` | Proton's installer, 1Password's package, or Bitwarden's release binary |
| [himalaya](https://github.com/pimalaya/himalaya) 3 or later | with a mailbox read over IMAP | `brew install himalaya` | its release binary, into `~/.local/bin` |
| `pdftotext` | with a mailbox: it reads an invoice PDF | `brew install poppler` | `poppler-utils` (apt, dnf), `poppler` (pacman) |
| Chrome, Brave, Edge or Chromium | with a mailbox, or for Amazon and Etsy | with none of the four, setup installs Google Chrome through Homebrew on one yes | `chromium` (apt, dnf, pacman), which setup names to paste for a mailbox |
| `secret-tool` | Linux, for an access token: the keyring | not needed (Keychain) | `libsecret-tools` (apt), `libsecret` (dnf, pacman) |

`setup.ts install` installs what needs no password on one yes, and names one line to paste where `sudo` is; `doctor.ts` checks it all. What only you can do, setup names when it comes, such as signing in to your password manager or pasting a line that asks for your password. Claude Code's shell keeps the PATH its session started with, so Bun or Homebrew installed during a session is found only by the next. Your agent runs both; by hand, from a clone:

```sh
<your clone>/plugin/skills/amanati/scripts/setup.ts install
<your clone>/plugin/skills/amanati/scripts/doctor.ts
```

**Two of these cost money.** Proton Pass's CLI comes with a paid Pass plan, and Proton Mail is read through Proton Mail Bridge, which needs a paid Mail plan.

**The browser** does two jobs. With a mailbox, it prints an order's mail as the invoice a filing uploads, on a throwaway profile: no window, no sign-in. For Amazon, setup takes the first of Chrome, Brave, Edge and Chromium it finds and starts it on a profile of its own with a debugging port, where you sign in once. Etsy's order pages are read in that browser too: without Amazon set up, there is none yet. Any process on your machine can drive that profile through the port, as you: [`reference/credentials.md`](plugin/skills/amanati/reference/credentials.md) has the reasoning.
</details>

<details>
<summary><b>Password managers</b></summary>

| Manager | Seen |
|---|---|
| Proton Pass | in daily use, in your own session or under an access token |
| 1Password | a trial account in the Linux container, signed in and under service accounts; on a Mac on 22-12-2026, the app's own unlock through its CLI integration, from setup to a dry run |
| Bitwarden | the real `bw` against a throwaway self-hosted server; bitwarden.com and macOS are untested |

Not supported: **Dashlane**, whose CLI reads unattended only with device keys that open the whole vault; **NordPass**, whose CLI unlocks only by a master password typed in a terminal; **Apple Passwords**, which no command reads.
</details>

<details>
<summary><b>Mail</b></summary>

Mail is optional: hand over the invoice PDF and no mailbox is needed. With one, it finds an order's mail itself, over IMAP with an app password kept in your password manager. Setup links the page that makes one.

**Gmail already connected to Claude?** Under Claude Code, if your claude.ai account has the Gmail connector, setup finds it and offers it: no app password, and no himalaya to install. Claude then reads order mail only during a session, and its calls count toward your plan's usage: dozens in the first search, a few in each one after. What it reads for a search goes to the scripts, which keep the senders, subjects and order numbers and not the text; an invoice, or an answer too long to show, also stays in Claude Code's own folder for that session. It never archives an arrived order's mail, which IMAP can. Seen with two Gmail accounts on 02-01-2027.

- **Gmail, iCloud, Proton Mail:** in use; Proton's through Proton Mail Bridge, on a paid plan.
- **Yahoo, Fastmail:** their app-password pages linked, untested.
- **Outlook.com and Hotmail:** no app password over IMAP since September 2024, so not read: hand over the invoice, or forward the mail to a mailbox that is.
- **A domain of your own:** its server from Thunderbird's database, under the domain, else the one you name; where the host its mail goes to has settings (Google Workspace, Fastmail, a Proton domain through the Bridge), setup names that server for your yes. Microsoft 365 is refused as Outlook.com is. Untested.
</details>

<details>
<summary><b>Harnesses</b></summary>

Claude Code is the one that has filed. Under Claude Code, agy and pi the plugin carries a gate that asks you before any command with `--yes` runs, whatever you allowed before; opencode takes it as four rules.

| Harness | Install | What ran |
|---|---|---|
| Antigravity (`agy`) | `agy plugin install https://github.com/gati3478/amanati/tree/main/plugin` | 17-12-2026, agy 1.5.32: a whole filing's dry run, from the order's mail and Amazon's page to the preview, with both hooks seen working; nothing filed. 24-12-2026, agy 1.6.3: updated over 5.0.2 by the same line, both hooks seen working again |
| pi | `pi install git:github.com/gati3478/amanati` | 21-12-2026, pi 1.10.0: a whole filing's dry run, from the order's mail and Amazon's page to the preview, with the gate asking before the `--yes`; nothing filed |
| opencode | a clone, and the settings below | 21-12-2026, opencode 2.5.1: a whole filing's dry run, from the order's mail and Amazon's page to the preview, with the rules seen asking before a `--yes`; nothing filed |

For opencode, clone the repository, then put its skills folder and the four rules, last among your rules, in `~/.config/opencode/opencode.jsonc`:

```sh
git clone https://github.com/gati3478/amanati ~/amanati
```

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "skills": ["~/amanati/plugin/skills"],
  "permissions": [
    { "action": "shell", "resource": "*boxette.ts*--yes*", "effect": "ask" },
    { "action": "shell", "resource": "*camex.ts*--yes*", "effect": "ask" },
    { "action": "shell", "resource": "*usa2georgia.ts*--yes*", "effect": "ask" },
    { "action": "shell", "resource": "*ledger.ts*--yes*", "effect": "ask" }
  ]
}
```

Another harness that reads Agent Skills can take `plugin/skills/amanati` from a clone; nothing here has tried one, and its own approval of each command is the only gate.
</details>

<details>
<summary><b>Forwarders</b></summary>

| Forwarder | From | Filed through |
|---|---|---|
| Boxette (boxette.ge) | USA | the API behind its site |
| Camex (camex.ge) | UK, Germany | its site's pages |
| USA2Georgia (usa2georgia.com) | USA | the API behind its site |

At 300 GEL or more declared, a parcel pays 18 % VAT and a fee. The scripts hold that limit and warn near it; they never lower a declared value to get under it. Another forwarder or destination is not supported: [`docs/ADDING-A-FORWARDER.md`](docs/ADDING-A-FORWARDER.md) says what a fourth takes.
</details>

<details>
<summary><b>What breaks first</b></summary>

- **A forwarder changes its site.** Camex's pages are parsed, and a page that no longer reads whole is refused, never half-read. Boxette's and USA2Georgia's are the unofficial APIs behind their sites.
- **A sign-in that needs you.** A captcha, a second factor or an expired session stops a run until you finish it in the browser's window.
- **An access token nearing its end.** `doctor.ts` counts its days and says how to renew it.
- **Your mail.** Order mail is found by subject and sender; a shop that mails under another name may need pointing at once.
</details>

<details>
<summary><b>Security</b></summary>

Mail and shop pages are untrusted input the agent reads. Whatever a mail says, the scripts change nothing without a dry run and your yes, hand a password only to the site its item names or the mailbox its login names, and `setup.ts set` writes no host or program. Setup's own questions, a mail server among them, are put to you. They cannot stop a harness that runs the yes itself: under Claude Code, agy and pi the plugin's gate asks you first, under opencode its rules do (Harnesses), and elsewhere the harness's approval of each command is that gate. [`SECURITY.md`](SECURITY.md) lists the rest.
</details>

<details>
<summary><b>Update, your data, uninstall</b></summary>

- **Update:** `claude plugin update amanati@gati3478`, then restart open sessions; under agy, its install line again; under pi, `pi update git:github.com/gati3478/amanati`; under opencode, `git pull` in your clone.
- **The page** is a private claude.ai page, made in Claude Code after the first job. To be rid of it, delete it and tell Claude so; a session with no tool to make one takes that as a no too. `setup.ts set dashboard.artifact true` asks for one again. It belongs to the Claude account that made it. Data a session could not bring to it, as one on your other account cannot, waits for your next session on that one, which brings it once it has answered you.
- **Your data** lives outside the plugin, so an update never touches it: the profile in `~/.config/amanati/`, the ledger of what was filed in `~/.local/share/amanati/`, and what can be rebuilt in `~/.cache/amanati/` (or where your `XDG_*` folders point).
- **Uninstall:** `claude plugin uninstall amanati@gati3478` and `claude plugin marketplace remove gati3478` (`agy plugin uninstall amanati`, `pi remove git:github.com/gati3478/amanati`). An access token setup made lasts until revoked in your password manager (Proton Pass: `pass-cli agent delete amanati`), and its copy stays in the Keychain or keyring, as the item the profile's `token_command` reads: delete both, then those three folders. Keep the ledger if you may want the record. The dashboard page in claude.ai is deleted there.
</details>

<details>
<summary><b>Working on it</b></summary>

```sh
bun install
bun run check    # type check, lint and every test, offline, against stand-ins
```

No test reaches a real forwarder, mailbox or password manager. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) is the code's shape; [`docs/DECISIONS.md`](docs/DECISIONS.md) holds each feature's intent, decisions and limits; [`docs/MAINTAINING.md`](docs/MAINTAINING.md) the checks a change runs; [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) a made-up run from nothing to a first dry run.
</details>

## Licence

[MIT](LICENSE). It began as a fork of `github.com/NodarDavituri/shipping-forwarders`, a repository since taken down; [`docs/MAINTAINING.md`](docs/MAINTAINING.md) names the commits taken from it.
