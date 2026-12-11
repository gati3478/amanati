# Credentials

Credentials come from the profile's password manager, Proton Pass or 1Password (`secrets.manager`), read by `scripts/secrets.ts` (the command lines and their parsing are `scripts/credentials.ts`). An item is named in the manager's form: Proton Pass `<vault>/<item title>`, 1Password `op://<vault>/<item>`. No script prints a password, and nothing logs what it types.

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
3. Keep the token where a command can print it. On macOS: `security add-generic-password -U -s amanati -a proton-pass-token -w` asks for it; the `token_command` above reads it back without a prompt. Anywhere else, any command that prints the token and nothing more.

How it then runs: the session lives in the cache folder (`pass-session`), and Proton ends it two hours after its sign-in. A call that fails signs in again with the token and is made once more, so nothing prompts and nothing is typed. The log is read with `pass-cli agent monitor amanati` from the user's own session, or with no name from the token's (`PROTON_PASS_SESSION_DIR=~/.cache/amanati/pass-session pass-cli agent monitor`); a mail search adds a line each time himalaya asks for a mailbox's password, about thirty for a month's search.

Renewing: a token expires (a year at most). Under thirty days from its end `doctor.ts` says so, and `setup.ts` then renews it and records the new day. By hand: `pass-cli agent renew amanati --expiration 1y` prints a new one and ends the old at once; store it as in step 3 and set `token_expires` to the day `pass-cli agent list` shows. `pass-cli agent delete amanati` revokes it. When Proton Pass takes no sign-in with the token, the script says so, with the command that renews it.

**The ceiling.** Whoever can run `token_command` can read that vault at any time; the log is the oversight, not a gate. Reading a one-time code prints the item's seed beside it (pass-cli's own output, in either session), so a token whose vault holds a login with a one-time code holds that login's second factor. To put a gate in front of the token, make `token_command` a command that asks first.

## 1Password

The scripts need no sign-in step of their own: its CLI, `op`, asks its own app, which shows its Touch ID prompt. Before several readers start at once, one `op vault list` makes that prompt appear once; if it is refused, the script stops and says to unlock the app with its CLI integration on (Settings → Developer). Seen on a real `op` only with no account added (2.42.0, 25-11-2026): it says "No accounts configured for use with 1Password CLI", and the scripts report that as locked or not signed in. A signed-in read, a one-time code and a signed-out session are tested against a stand-in only: `tests/live/onepassword.ts` is the check to run in a 1Password account that holds nothing real.

With more than one 1Password account on the machine, name the one the logins are in, by its sign-in address, id or shorthand (`op account list` shows them):

```toml
[secrets]
manager = "1password"
account = "my.1password.com"
```

Under a service account's token, 1Password allows so many reads an hour. An item is read once a run, and its one-time code in a second call; a run that is told it is rate-limited says so, and the wait is 1Password's.

## The debugging browser

A trade-off, chosen 17-11-2026. Amazon, and what an add-on reads in the user's own accounts, are read through a Chromium started with a remote-debugging port, signed in to each. Any process on the machine can drive that browser through the port, as the user. It was chosen over giving the scripts credentials of their own (an API key, Amazon's password typed on every run); the scripts open their own tabs and never touch another.
