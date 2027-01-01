# Security

Order mail, shop pages and a forwarder's free text are untrusted input. Others wrote them; the agent reads them. Whatever they say, the scripts refuse:

- **No write without a yes.** A filing, an update, a ledger entry and a dismissal each print a dry run and change nothing until run again with `--yes`. The agent asks the user, on that dry run.
- **No filing at the wrong forwarder.** Each forwarder's command refuses an order whose ship-to address is not its warehouse with the user's room code.
- **No price typed by hand.** The spec is the invoice as printed. The script works out each declared price and refuses figures that do not add up.
- **No secret for the wrong site.** A password manager's item is handed out only for the site its address names, or the mailbox its login names; an item that says neither gives nothing. No password is printed, put on a command line, or kept past one run.
- **No host or program from a conversation.** `setup.ts set` writes no key that holds an address, a command line or a program, so an instruction in a mail cannot point a sign-in elsewhere or choose what runs.
- **No forged output.** Outside text is printed with its control characters, quotes, backticks and direction overrides removed, so it cannot break a line or pass for a command.
- **No half-read list.** A forwarder's list in a shape the script does not expect is refused whole.

## What it does not stop

- A `--yes` built at run time, run by a harness with no gate (README names those with one), or approved by a Claude Code mod.
- A forwarder's site changing what it serves: none offers an official API, so the scripts call its web endpoints.

## Where things are kept

The profile, the ledger and what can be rebuilt sit in the XDG config, data and cache directories, each file readable by its owner alone. None holds a password: the profile names password manager items; the cache keeps sign-in sessions and, while a search runs, what the session's Gmail tools answered. An invoice or overlong answer also stays in the harness's session folder. A token is in the system keyring. The dashboard's files are not written while their free text holds a full track code, a room code or a mailbox's login.
