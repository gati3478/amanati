# Security

Order mail, shop pages and a forwarder's free text are untrusted input. Others wrote them; the agent reads them. Whatever they say, the scripts refuse:

- **No write without a yes.** A filing, an update, a ledger entry and a dismissal each print a dry run and change nothing until they run again with `--yes`. The agent asks the user for it, on the dry run it approves.
- **No filing at the wrong forwarder.** Each forwarder's command refuses an order whose ship-to address is not its warehouse with the user's room code.
- **No price typed by hand.** The spec is the invoice as printed. The script works out each declared price and refuses figures that do not add up.
- **No secret for the wrong site.** A password manager's item is handed out only for the site its own address names, or for the mailbox its own login names; an item that says neither gives nothing. No password is printed, put on a command line, or kept past one run.
- **No host or program from a conversation.** `setup.ts set` writes no key that holds an address, a command line or a program, so a line of mail taken as an instruction cannot point a sign-in elsewhere or choose what runs.
- **No forged output.** Outside text is printed with its control characters, quotes, backticks and direction overrides removed, so it cannot break a line or pass for a command.
- **No half-read list.** A forwarder's list in a shape the script does not expect is refused whole.

## What it does not stop

- A `--yes` that a harness runs unasked. The harness's approval of each command, and the user reading the dry run, are the gate.
- A forwarder's site changing what it serves. No forwarder offers an official API: the scripts call each site's own web endpoints.

## Where things are kept

The profile, the ledger and what can be rebuilt sit in the XDG config, data and cache directories, each file readable by its owner alone. None holds a password: the profile names password manager items, and the cache keeps only the sessions a sign-in opened. A token the user makes is kept in the system keyring. The dashboard's files are not written while their free text holds a full track code, a room code or a mailbox's login.
