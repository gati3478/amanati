# A walk-through: from nothing to a first dry run

Made up from end to end: Ana, her mailbox at `provider.test` and her order from `toyshop.example` do not exist. Every command below is run by a test (`tests/walkthrough.test.ts`) against stand-ins of the forwarder, the password manager and the mail server, and must print exactly what this page shows, so the page cannot drift from the scripts. The profile these commands leave is [`sample-profile.toml`](sample-profile.toml).

`$S` is the skill's `scripts` folder. A model drives these commands in conversation, putting each question to the user; a person can type them too.

## 1. Nothing yet

```console
$ bun $S/setup.ts show
setup: no profile at ~/.config/amanati/profile.toml: begin with `setup.ts add forwarder`
```

## 2. A forwarder

The first forwarder begins the profile. Ana has Proton Pass's `pass-cli` installed and her session unlocked, so the command finds it, proves it answers, and asks nothing about it. She has stored her Boxette login there herself, as the item `Boxette` in the vault `Parcels`: no command takes a password.

She has saved the login with Boxette's address, so the command, which names no forwarder, takes Boxette and asks for nothing. Had she stored logins at two forwarders' sites, it would ask which forwarder (`--forwarder`); two at Boxette's, which login, by number (`--login`); none, it would stop and say where to store one. The login is proven by signing in and reading the parcel list, and the office her parcels are collected from is read from her account.

```console
$ bun $S/setup.ts add forwarder
  ok   Boxette: login Parcels/Boxette, found by its address
  ok   Boxette: signed in, 0 parcels read
  ok   pick-up office: Office One, the account's own
The profile is ~/.config/amanati/profile.toml.
```

No answer, one run. Had Boxette already carried parcels for her, they would be left out of what needs her unasked, and her first dry run would say so (`--earlier n` keeps them in); an account with no office set would be asked for one off Boxette's list (`--pickup-office-id`). The rest is set for her as the forwarders usually work, and her first dry runs say each such ruling with the command that changes it.

## 3. The first dry run

An order has shipped to Ana's Boxette address, and she hands over its invoice PDF. It is transcribed as printed into a spec, [`sample-spec.json`](sample-spec.json): one order of two lines, $6.50 postage, $48.50 paid. Without `--yes`, `create` sends nothing.

```console
$ bun $S/boxette.ts create spec.json
Set for you, until you rule otherwise:
  postage is left out of a declaration — `setup.ts set declare.shipping true`
  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`
  every parcel gets Boxette's decrease box, guarantee, registration and different flights (2, 113, 203, 209) — `setup.ts set forwarders.boxette.always_on_services "[<ids>]"`
  extra insurance covers a parcel's value beyond Boxette's own — `setup.ts set forwarders.boxette.insurance_top_up false`
  Boxette clears a parcel through customs at the 300 GEL limit — `setup.ts set forwarders.boxette.customs_service false`
toyshop.example, track 1Z999AA10000000001, invoice attached (pdf)
 # description                    printed     −disc      +tax   −credit  declared
 1 სათამაშო                         36.00      0.00      0.00      0.00     36.00
 2 სათამაშო                          6.00      0.00      0.00      0.00      6.00
declared 42.00 USD = 113.40 GEL at NBG 2.7 (limit 300 GEL)
services: service 2, service 113, service 203, service 209; extra insurance: no
nothing sent: on the user's yes, run it again with --yes
```

Postage is left out of the declared value, the first of the rulings set for her, which these opening lines say until Boxette has an order of hers on record; each is changed by the command beside it. 113.40 GEL is under the 300 GEL limit, so no VAT is due. On her yes, the same command with `--yes` files the parcel, records it in the ledger, and prints the shipment's id.

## 4. Later: a mailbox

Nothing above needed one. With a mailbox the skill finds an order's mail itself; it is added when Ana wants that, from its address and the item holding its app password. The server comes from what the provider publishes; the folders to search, from what the server marks.

```console
$ bun $S/setup.ts add mailbox ana@provider.test --login "Parcels/Mail"
  ok   provider: 2 folders answer
The profile is ~/.config/amanati/profile.toml.
```

A received order's mail stays where it is. `setup.ts set mailboxes.provider.archive y` would move it to the folder the server marks as its archive.

## 5. What was set up

```console
$ bun $S/setup.ts show
~/.config/amanati/profile.toml
secrets: proton-pass, the user's own session
declare: shipping no, gift cards no
forwarder boxette: Boxette, login Parcels/Boxette
mailbox provider: imaps://imap.provider.test:993, searches Everything, Bin, archives nothing
amazon: none
dashboard: the local page; a page of the user's own is not made yet
```

`doctor.ts` checks every program, sign-in and mailbox, a line each. Amazon (`setup.ts add amazon`) and a token of the scripts' own, for runs with Ana's session locked (`setup.ts add secrets --token y`), are added the same way, when wanted.
