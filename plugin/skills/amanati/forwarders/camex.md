# Camex (camex.ge)

A forwarder for shopping in the UK, Germany, Turkey, Greece and China: a warehouse address per origin, then freight to Tbilisi. The site, https://camex.ge, is server-rendered PHP with no API, official or otherwise: every address is `?module=<name>`, and the answers are HTML pages. `scripts/forwarders/camex/camex-client.ts` signs in, GETs the parcel tabs and holds the two writes of a filing; `scripts/forwarders/camex/camex-rules.ts` reads the pages; `scripts/forwarders/camex/camex-plan.ts` decides a filing; `scripts/camex.ts` is the command line. What is declared is `camex-rulings.md`.

Read on 19-11-2026: the pages signed in, and the site's public scripts (`js/custom.js`, `js/events.js`, `js/dmuploader.js`) for what each address does. Filing was built from the form and those scripts; the first declaration went through it on 20-11-2026 (§ Parcels).

## Account

- Profile: the `[forwarders.camex]` table — `name`, `login`, `room_codes`, optional `api` (https, or loopback for a stand-in) and `handed_over`: ids of parcels the site still lists under "Received" though the user has them (its list can lag for months), read as delivered. A key an add-on keeps there per origin names the origins as Camex's list does: London is `gb`, Germany `eu`.
- Login: the table's `login`, read by the script from the profile's password manager: the item's login (Proton Pass's email, else its user name; 1Password's and Bitwarden's user name) and its password. Sign-in is a form POST to `?module=login` (`username`, `password`, `submited=1`), answered by a redirect to `?module=profile` and session cookies; a refused sign-in is anything else. Camex keeps one session per account: a sign-in ends the one before, another script's included, and most likely the browser's. So the scripts share one, kept in `~/.cache/amanati/camex.json`, and sign in only when it has ended; a read that meets an ended one is made again on a new one, a declaration or an invoice never is. `doctor.ts` and setup always sign in afresh, to prove the login.
- Room code: one for every origin, on line 2 of the UK address and on the company line of the German one (`?module=profile&c=gb`, `&c=de`). The script does not read those pages (they print the account holder's name and phone), so the profile's `room_codes` is its one source and is required: the address gate and the dashboard's leak check need it.

## Parcels

`?module=profile&lang=en&t=<n>`, one tab per stage:

| Tab | The site's name | Stage here |
|---|---|---|
| `t=6` | On the way to our warehouse | `expected` |
| `t=1` | In our warehouse | `warehouse` |
| `t=2` | On the way | `transit` |
| `t=3` | Received | `arrived` |
| `t=7` | (the history icon) | `delivered` |

A tab lists flights, each a box named like `LON-TB000` (London) or `DE 01.01.2026` (Germany, with its day), its origin in the box's `countrys<cc>` class. A box's heading may add the day Camex expects the flight in Tbilisi, `(Estimated date 30/11/26)`, which the dashboard's timeline takes as the flight's expected day; seen so far only on landed flights, in the history. A parcel row gives:

- its id, in the tracking link `?module=tracking&order_id=<id>` (the same number the declaration and invoice links carry);
- the track code, the shop as typed, and `(amount CUR)`: the declared value in the invoice's currency;
- weight, freight in ₾, the pick-up office;
- a class: `paid`, `to-be-paid`, or `needs-to-declared` (no declaration yet).

A parcel declared before Camex received it (seen 20-11-2026, in tab 6) has a box of its own, its `countryss` class naming no origin and its heading a time (the page's own clock), and a row of no class: the track code as plain text, the shop and `(amount CUR)`, no weight, freight or office, and the id only in its declaration link (`data-id`). That id is from another series than a received parcel's (six digits beside seven). It is read as declared and expected, with no origin and no flight; its stored declaration says `is_pre: 1`, `country_id: 0`.

The history prints the amount without its currency (the flight's origin gives it: `gb` → GBP; `eu`, `de` and `gr` → EUR; `ledger-add` says so in its preview, since a parcel declared in another money would read wrongly), adds the hand-over day, and lists only the latest parcels: eight on the day it was read.

A tab is read whole or refused. Two counts the page itself gives are checked: every tracking link became a parcel, and a stage tab's own counter equals the parcels read (the history has no counter). A parcel missing from the list would read as "nothing on its way".

What Camex's list cannot say stays false or empty: held at customs, split flights, the day a stage began (a German flight's day and a hand-over day are the two it prints), a category. Freight is unknown until a freight figure is printed, whatever the row's class; after that it is paid on a `paid` row and owed on another; a handed-over parcel was paid. A flight's day dates a parcel only once it is on the flight (in transit or arrived).

## The customs limit

The site states neither the 300 GEL limit nor a rate. The limit is the law's (`reference/customs.md`); the rates are the National Bank's own, read from its public JSON by `scripts/core/nbg.ts`. Same-store parcels are summed in GEL, each at its own currency's rate, and only within one origin: the London and German warehouses fly separately, so their parcels never share a flight.

## Filing

Every profile tab carries one declaration form, `#decl`. The site's script sends it urlencoded to `POST ?module=predeclare`:

| Field | What goes in | From the spec |
|---|---|---|
| `tracking` | required, 5 characters or more; the form disables it once stored, so an edit sends none | `trackCode` |
| `shop` | required, free text | the orders' `shop` |
| `product_type` | required, one of the form's package types (`camex.ts categories`; 9 is "Other") | the lines' `categoryId` when they share one, else 9 |
| `price`, `currency` | the declared value; USD, EUR, GBP or TRY | worked out by the script, in the orders' `currency` |
| `quantity` | optional | the units in this parcel |
| `comment` | required with type 9 | the lines' `description`s, each once |
| `id` | empty for a new declaration, the parcel's id for an edit | `update <id>` |

It answers `1` (done) or `2` (the track code exists). The invoice is a second write, possible only once the parcel has an id: `POST ?module=upload`, multipart, with `file`, `tracking` and `package_id`.

The spec is the one every forwarder takes (`boxette.md` § The spec), with three differences: `currency` is the invoice's own, `categoryId` is one of Camex's package types, and there are no `services`. An order whose prices hold their VAT carries `pricesIncludeTax: true` (`camex-rulings.md`). `trackCode` and, on create, `invoice` and `shipTo` are required.

- **`create`** refuses an address without this account's room code (recording the order as not filed when it names another forwarder), a track code any listed parcel carries, a line the ledger holds on another parcel, and a form that is not the one above: a field added or gone would be a declaration sent short. With `--yes` it sends the form, finds the new parcel by its track code, appends the ledger entry, uploads the invoice and checks it is on file.
- **`update <id>`** sends the same form with the id, for a parcel still expected or in the warehouse, or one Camex registered undeclared at any stage. Its preview lists what differs from the stored declaration. `invoice: null` keeps the file stored.
- An answer other than `1` or `2`, or none, is unclear, not failed: the list (for a create) or the stored declaration (for an update) decides, and a filing found there is recorded. A create that may be stored but cannot be found prints its ledger entry before it stops: never file again before `list` has been read.
- A parcel declared but not yet listed has no id: its ledger entry is printed for `ledger-add`, and its invoice waits for `update <id>`. An upload that fails is a warning on a filing that stands; `update` repairs it.
- The customs limit is only warned of (at the limit, within 5 % under it, or reached with a waiting parcel of the same store): Camex has no customs service to switch on. A new parcel's origin is not known until it arrives, so a same-store parcel of either origin counts.

## Commands

```bash
$S/camex.ts list [--all]                      # parcels on their way; --all adds the history
$S/camex.ts categories                        # the form's package types, for a spec's categoryId
$S/camex.ts create spec.json [--yes]          # a preview; --yes declares and uploads the invoice
$S/camex.ts update <id> spec.json [--yes]     # the same for a parcel not flown yet, or not declared yet
$S/camex.ts ledger-add <entry.json> [--yes]   # which order lines a parcel declared by hand holds
```

`ledger-add` takes `{ "parcel": <id>, "lines": [{ "key": "shop #order /1", "title": "…", "qty": 1, "paid": 39.00 }] }`, previews the entry with Camex's track code, currency and declared total, and appends only with `--yes`. It reads its file before signing in, and refuses a parcel the tabs do not show, one not declared yet (whatever amount its row prints), a key listed twice, and a line another parcel already holds. `status`, the dashboard and any add-on then treat the parcel like any other.
