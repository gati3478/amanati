# Credentials

Credentials come from the profile's password manager, Proton Pass, 1Password or Bitwarden (`secrets.manager`), read by `scripts/managers/secrets.ts` (the command lines and their parsing are each manager's own module beside it, such as `scripts/managers/manager-proton-pass.ts`). An item is named in the manager's form: Proton Pass `<vault>/<item title>`, 1Password `op://<vault>/<item>`, Bitwarden the login's title alone. A title two items of a vault share names neither: setup stops, and asks for all but the one meant to be given another title. No script prints a password, and nothing logs what it types.

## Whose login an item is

Nothing of an item leaves the manager unless the item itself says it is for that use (26-11-2026). The login of a forwarder or of Amazon must carry, among its websites, an address of that site or of a host under it (`boxette.ge`, `camex.ge`, `usa2georgia.com`; for Amazon any of the sites read). A mailbox's item must carry the mailbox's login, the profile's `user`, as its email or its user name; its websites count for nothing, since a mail server shares no address with the provider's site. An item with no website is refused for a site, as proving nothing. A refusal names the item and what to add, quotes nothing the item holds, and is never worked around: the user checks which item the profile names, or adds the address (for a mailbox, the user name) to the item. Why: on 25-11-2026 four logins named at the wrong questions were sent to the wrong sites as sign-ins. Proton Pass gives the login, the password and the websites in one read of the item; 1Password takes one read of the item more than before.

## Proton Pass

The scripts reach Proton Pass through its CLI, `pass-cli`, in one of two sessions.

**The user's own session** (`pass-cli login`) needs no setup. It reaches every vault, to read and to write. If the user gave it a lock (`pass-cli session create-lock`), it locks when idle and only the user unlocks it: `pass-cli session unlock` in a real terminal, since pass-cli takes the lock code from a terminal alone (a command run through the harness has none). A script that meets a locked session stops and says so.

**An access token** (Proton's "agent"; on its paid plans: Pass Plus, Unlimited, Family, Professional) gives the scripts a session of their own: one vault, read-only, never locked, every read logged with its reason. It is used when the profile names a command that prints the token:

```toml
[secrets]
manager = "proton-pass"
token_command = ["security", "find-generic-password", "-s", "amanati", "-a", "proton-pass-token", "-w"]
token_expires = "2027-11-25"
```

`setup.ts add secrets --token y`, with the user's own session unlocked, does all of it on macOS: the vault when absent, the agent, the token into the login Keychain (on standard input, never on a command line), a sign-in as proof, and both keys in the profile. `token_expires` is the day the token ends, which `doctor.ts` counts down to: a token's own session cannot ask Proton for it. By hand, or with another keyring, from the user's own session:

1. Put the items the profile names in a vault of their own (`pass-cli vault create --name "Amanati"`, then move them in the app or with `pass-cli item move`), and name them `Amanati/<item title>` in the profile. A token granted single items cannot find them by vault and title, which is how the scripts ask (seen 25-11-2026).
2. `pass-cli agent create amanati --expiration 1y --vault "Amanati"` prints the token once, as `PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_…`. The role is viewer: creating and trashing an item were both refused.
3. Keep the token where a command can print it. On macOS, paste `printf 'add-generic-password -U -s amanati -a proton-pass-token -w "%s"\n' "$(pbpaste)" | security -i` in a terminal without running it, copy the token, and press Return there: the token goes in from the clipboard, and `security`'s own prompt would cut one to 128 characters. The `token_command` above reads it back without a prompt. Anywhere else, any command that prints the token and nothing more.

How it then runs: the session lives in the cache folder (`pass-session`), and Proton ends it two hours after its sign-in. A call that fails signs in again with the token and is made once more, so nothing prompts and nothing is typed. The log is read with `pass-cli agent monitor amanati` from the user's own session, or with no name from the token's (`PROTON_PASS_SESSION_DIR=~/.cache/amanati/pass-session pass-cli agent monitor`); a mail search adds a line each time himalaya asks for a mailbox's password, about thirty for a month's search.

Renewing: a token expires (a year at most). Under thirty days from its end `doctor.ts` says so, and `setup.ts` then renews it, keeps the new one in the keyring and records its day; a profile that read the old one by another command is pointed at the keyring. By hand: `pass-cli agent renew amanati --expiration 1y` prints a new one and ends the old at once; store it as in step 3 and set `token_expires` to the day `pass-cli agent list` shows. `pass-cli agent delete amanati` revokes it. When Proton Pass takes no sign-in with the token, the script says so, with the command that renews it.

**The ceiling.** Whoever can run `token_command` can read that vault at any time; the log is the oversight, not a gate. Reading a one-time code prints the item's seed beside it (pass-cli's own output, in either session), so a token whose vault holds a login with a one-time code holds that login's second factor. To put a gate in front of the token, make `token_command` a command that asks first.

## 1Password

The scripts need no sign-in step of their own: its CLI, `op`, asks its own app, which shows its Touch ID prompt. Before several readers start at once, one `op vault list` makes that prompt appear once; if it is refused, the script stops and says to unlock the app with its CLI integration on (Settings → Developer). Seen on a Mac on 22-12-2026 (1Password 8.12.50, `op` 2.44.0), from setup to a dry run: with the app's CLI integration off, `op` says "No accounts configured for use with 1Password CLI", which the scripts report as locked or not signed in; with the app locked, a call raises its Touch ID dialog and waits until it is unlocked; with the dialog dismissed, it says "authorization prompt dismissed, please try again". A trial account was read through the scripts' own code in a Linux container on 13-12-2026, signed in and under service accounts, a login with a one-time code included: `tests/live/onepassword.ts` is that check, run in a 1Password account that holds nothing real. Not seen: a filing's `--yes` through the app.

With more than one 1Password account on the machine, name the one the logins are in, by its sign-in address, id or shorthand (`op account list` shows them):

```toml
[secrets]
manager = "1password"
account = "my.1password.com"
```

Under a service account's token, 1Password allows so many reads an hour. An item is read once a run, and its one-time code in a second call; a run that is told it is rate-limited says so, and the wait is 1Password's.

## Bitwarden

The scripts reach Bitwarden through its CLI, `bw`, after one `bw login` in a terminal of the user's own (`bw config server <address>` first, for a server of one's own). Bitwarden has no vaults to name: an item is the login's exact title, and exactly one login of the account may carry it. `bw` searches by part of a title, so the scripts list what the title touches and keep the one login titled exactly so: a note or a card of that title is passed over, and two logins of one title are refused until one is renamed.

`bw` keeps no session of its own: every call runs under one handed to it, which `bw unlock --raw` prints.

**The user's own session** is `BW_SESSION` in the environment the scripts are started from, exported in the shell the harness is started in. Without it the scripts meet a locked `bw` and say so.

**A session of the scripts' own** is the same session kept in the keyring, read when the profile names the command that prints it:

```toml
[secrets]
manager = "bitwarden"
token_command = ["security", "find-generic-password", "-s", "amanati", "-a", "bitwarden-token", "-w"]
```

`setup.ts add secrets --token y` makes no session. It prints the one keyring command, which takes the session off the clipboard on macOS and at its own prompt on Linux, so the session passes through no model; run again, it proves the session with one `bw status` and writes the key. It works before any other step, so a first run needs no export. There is no `token_expires`: a session has no day it ends on, and `doctor.ts` counts none down.

**The ceiling.** Bitwarden scopes nothing for a person's account: a session opens every item of the account, to read and to write, and logs no read. It is ended by `bw lock`, by `bw logout`, and by the next `bw unlock`, which makes another (seen 13-12-2026). One session lives at a time, so a terminal of the user's own takes the kept one (`export BW_SESSION=$(security find-generic-password -s amanati -a bitwarden-token -w)`) instead of unlocking again. `doctor.ts` says when the kept one has ended; a new `bw unlock --raw`, stored by the same keyring command, replaces it. The listing `bw` prints holds each login's one-time seed: the scripts drop it at the read and ask `bw get totp` for a code, but whoever holds the session holds the seed.

**What `bw` knows.** It answers from what it last fetched. A login stored in the app since is not there until `bw sync`, which the scripts run once a run when a title is not found, or two logins carry it. A password changed elsewhere is read as it was until a `bw sync` by hand.

Seen on `bw` 2026.11.2 on Linux against a throwaway Vaultwarden server and a made-up account (13-12-2026, `tests/live/bitwarden.ts`), never against bitwarden.com or on a Mac. Not seen: a one-time code on bitwarden.com's free plan, a login an organisation shares, an item set to ask for the master password again.

## Other password managers

Not supported, each for one reason, as its maker's pages said in December 2026.

- **Dashlane.** Its CLI reads unattended only with device keys that open the whole vault: the ceiling a Bitwarden session has, and no provider is built for it.
- **NordPass.** Its CLI unlocks with the master password typed in a terminal, locks after fifteen idle minutes, and gives no token.
- **Apple Passwords.** No command reads it.

## The debugging browser

A trade-off, chosen 17-11-2026. Amazon, Etsy's order pages, and what an add-on reads in the user's own accounts, are read through a Chromium started with a remote-debugging port, signed in to each. Any process on the machine can drive that browser through the port, as the user. It was chosen over giving the scripts credentials of their own (an API key, Amazon's password typed on every run); the scripts open their own tabs and never touch another. Since 15-12-2026 (D14) a new profile's browser runs on a profile of its own, so the port reaches only the sessions signed in there, not the user's everyday browser; a profile made before keeps its Chromium on its default profile, since nothing moves an existing one.
