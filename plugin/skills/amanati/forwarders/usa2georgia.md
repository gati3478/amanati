# USA2Georgia (usa2georgia.com)

A forwarder for shopping in the USA, Turkey, China and Greece: a warehouse address per origin, then freight to Tbilisi. The site, https://usa2georgia.com, is a single-page web app over a JSON API at `https://core.usa2georgia.com/api/client/v1`. No official API is documented: use at your own risk. `scripts/forwarders/usa2georgia/usa2georgia-client.ts` signs in, reads, and holds a filing's four writes; `scripts/forwarders/usa2georgia/usa2georgia-rules.ts` reads the API's answers; `scripts/forwarders/usa2georgia/usa2georgia-plan.ts` decides a filing; `scripts/usa2georgia.ts` is the command line. What a filing declares is `usa2georgia-rulings.md`.

Read on 19-11-2026: the API signed in, reads only, and the web app's public script for what each address does and sends. Everything about a write comes from the script alone, and one real filing has been sent since (21-11-2026).

## Account

- Profile: the `[forwarders.usa2georgia]` table — `name`, `login`, `room_codes`, optional `api` (https, or loopback for a stand-in), and any key an add-on keeps there, which the add-on's own docs name.
- Login: the table's `login`, read by the script from the profile's password manager: the item's login (Proton Pass's email, else its user name; 1Password's and Bitwarden's user name) and its password. Sign-in is `POST auth/login` with JSON `{email, password}`, no captcha and no one-time code. It answers `data.tokens.accessToken`, good for half an hour, which every later request sends as `Authorization: Bearer`; the web app sends the same token as a cookie. A refused sign-in is HTTP 401 `{"success": false, "error": "Invalid email or password"}`; any other answer without a token is the site failing and is said with its status, never as a wrong password. No redirect is followed. The token lives for one run and is stored nowhere.
- Every answer is `{success, data}` or `{success: false, error}`, the error a sentence or `{code, message}`. A request without a session answers 401.
- Room code: `data.customer.suite` of `GET auth/me`, one for every origin. The script reads it live for the dashboard's leak check; the profile's `room_codes` serves the address gate. That answer also carries the account holder's name, phone and personal number, and none of it is printed.

## Parcels

`GET packages/<list>?offset=<n>&limit=<n>`, one list per stage:

| List | The site's name | Stage here | Answer |
|---|---|---|---|
| `awaiting` | Awaiting | `expected` | `{packages, packageCount}` |
| `warehouse` | USA warehouse | `warehouse` | `{packages, packageCount}` |
| `in-transit` | Pending | `transit` | `{shipments, shipmentCount, packageCount}` |
| `arrived` | Arrived | `arrived` | the same |
| `received` | Received | `delivered` | the same |

A shipment is the parcels cleared and picked up together: `{shipmentId, hawb, packages}`, the `hawb` being its flight's number, which two shipments can share. A parcel row gives its id (`packageId`), `tracking`, `shipperName` (the shop), `country` (the warehouse: `DELAWARE`, `TURKEY`, `CHINA`, `GREECE`) and `price`: the declared total as a decimal string in the warehouse's money, or nothing or "0.00" while the parcel is not declared. Two more are strings, empty for none: `comment`, the parcel's note, and `aliasTracking`, a second track code some parcels carry, another carrier's. Either code finds a parcel: a new filing is refused by both, and an `update` takes both.

- A page holds at most 100 of the list's own unit (parcels, or shipments from the flight on), whatever `limit` asks; `offset` counts the same unit.
- The four lists of parcels on their way are read whole and held to their own `packageCount`: a parcel missing from a list would read as "nothing on its way".
- The received list holds every parcel the account ever had (over a thousand on the day it was read), newest first. Only its first page is read, so an older parcel cannot be given a ledger entry through `usa2georgia.ts`.
- `GET shipments/hawb/list` gives the latest 100 flights of every origin with the day each left (`hawbDate`, "November 18, 2026"). It dates a parcel in transit by the day its flight left, and an arrived one by the day its flight's parcels are handed out from, 6 to 14 days later; it is asked for only when a parcel is on a flight. Its `comments` (read 29-11-2026 across the 100) says when a flight in the air is expected in Tbilisi, "Expected Arrival: December 2, 2026. " on 16, or when late "… Expected package delivery date: December 10, 2026. " on 1, and of a landed one "Arrived [1 Day Earlier]. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM." on 83. The first two give a parcel in transit its expected day (`list` prints it as `due`, the dashboard's timeline draws it). A landed one's (read 23-12-2026: "Arrived 4 Day Earlier" on 67, the day always singular, only "Arrived." on 18) gives the dashboard each warehouse's record of landing early, which puts a window around that day. A shipment row of the in-transit list carries the same day as `hawbCommentTemplate` (`en` "Expected Arrival: 02-12-2026. ", `ka` the same in Georgian), unread.

The lists are read one after another, and a parcel can move on meanwhile. A list whose count changes between two of its pages, and a parcel found in two lists, stop the run with "run it again": read on, the first would skip a parcel and the second show one twice.

What its lists cannot say stays false or empty: split flights, a category, the day a parcel reached a warehouse or was handed over, and a parcel's freight. Freight is known only for the account: `GET startup?include=balance` gives `payable`, what it owes in all, asked for only when a parcel has arrived. With nothing owed an arrived parcel's freight is paid and `status` raises it as ready for pick-up, unless customs asks something of it (below); with anything owed it is raised as unpaid, whichever parcel the debt is for. A parcel from Turkey or China is declared in a currency the skill holds no rate for: it is listed without a value, and `status` says so.

**What customs asks** is on a page of its own, https://usa2georgia.com/customs-requests: a fee to pay, the whole invoice, an ID card, before a parcel is released. `GET customs/requests?group=waiting` gives each request still to answer as `{shipmentId, demands: [{title: {en}, tracking, state}]}`, read whenever a parcel is on a flight, unless `GET features` says the account has no such page; `group=checking`, the requests answered and not settled yet, is read unless the first answer counts none. A parcel with an ask to answer is held at customs, and `status` and the dashboard say what is asked, in the site's own words, and where to answer. One whose answer customs is still checking is not said to be ready for pick-up, and nothing is asked of the user. An ask that names no parcel on its way is said of every parcel of its shipment. When the page cannot be read, `status` and the dashboard say so of each parcel on a flight, and call none of them ready for pick-up: the user looks at the page first. The user answers on that page; no script does.

More is known about one parcel than its row says. `GET packages/<id>/declaration` gives the stored declaration as `{declaration: {shipper, online, currencyCode, products: [{code, unitPrice, unitCount}]}}`, `shipper` being the shop's name; `GET packages/<id>/orders` lists the files uploaded to it, `{files: [name]}`. A filing reads both. `GET packages/<id>` gives `data.package`: `status`, `weight`, `dimensions`, `invoice` (freight invoice ids), whether its declaration is closed (`declarationClosed`, `declarationClosedState`: `CLOSED` on a received parcel), and `comment`, as its row gives it. The web app shows the comment on the parcel's card as one truncated line, whole when tapped. Of that answer only `comment` is read, just before one is written, since the user may have typed one after the lists were read.

## The customs limit

The site states neither the 300 GEL limit nor a rate. The limit is the law's (`reference/customs.md`), the rates the National Bank's (`scripts/core/nbg.ts`), as for Camex. Same-store parcels are summed only within one warehouse.

## Filing

`usa2georgia.ts create <spec.json>` and `update <id> <spec.json>` preview a declaration; `--yes` sends it. The spec is the one every forwarder takes (`boxette.md` has the fields), with these differences:

- **`categoryId` is one of the site's product codes** (`usa2georgia.ts categories` lists them, read live: 116 on 19-11-2026), written as a whole number: `3303` perfumery, `902` for the code `0902`. There is no free-text description, so no Georgian is written and a line needs no `description`. Under a code, `codes` prints the titles the ledger has filed there under it: reuse a past item's code for the same kind of item. Five codes carry a `-1` suffix (`8519-1` audio equipment parts) and cannot be named: use the code without it.
- **The currency says the warehouse**: USD is `DELAWARE`, EUR is `GREECE`. Another currency is refused.
- **`shop` must be a shop the site lists**, by its exact name (`GET shippers?filter=` answers the shops whose name starts so, 30 at most; amazon.com is one, 108). One it does not list is refused: declare that parcel at the site, then `ledger-add`.
- **A track code is required**, and an invoice file on create. No `services`.

What `--yes` sends, in order:

1. **`POST packages` `{tracking, country}`** adds the parcel (create only). Its id is then found by the track code in the lists, as either of a parcel's two.
2. **`POST packages/<id>/declare` `{shipper, shipperName, country, items: [{code, unitPrice, unitCount}]}`**: the shop's id and name, and one item per order line. `code` is sent as a string, `unitPrice` as a decimal in the warehouse's money. A line's count is its quantity; when its declared total does not divide into it to the cent, the line is two items of its code, the leftover cents one each on as many units, so count and total both hold. The same call declares again, which is what `update` sends.
3. **`POST packages/<id>/orders` `{file: <base64>, extension, analyze: true}`** uploads the invoice and has the site's AI read it. The answer carries its reading (`order.aiData[].products[].{category, price, quantity}`), printed beside the declaration; a total that differs is a warning (`usa2georgia-rulings.md`). The file stays on the parcel, and an `update` with an invoice adds another; `"invoice": null` uploads none. An upload that fails or is unclear is a warning that says how many files the parcel then has on record.
4. **`POST packages/<id>/comment` `{comment}`** writes what the box holds (`usa2georgia-rulings.md`), when `GET packages/<id>` shows none, or shows word for word what a ledger entry of that parcel gives; any other is the user's, kept and said. The comment is informative only: a read or write that fails is a warning naming `comment --yes`, never a failed filing.
5. **`GET packages/<id>/declaration`**, last: what the site now holds is read back and compared with what was sent, in any order of its items. A difference, or a read that fails, is a warning: no answer to a write has been seen, and whether the AI's reading touches the declaration is not known.

An answer that is neither a success nor the API's own refusal (a 5xx, none in time, a page) is unclear, and the account decides: after the track code, the lists; after the declaration, the stored declaration. A parcel added but not declared, or a declaration that may not be stored, stops the run naming `update <id> <spec.json> --yes`, which is safe to send twice; nothing is recorded in the ledger until the declaration is known stored. A create whose track code is already in the lists read (every parcel on its way, and the newest page of the received) is refused, naming that parcel's `update` where it would still be taken, else its stage or its warehouse. An `update` corrects a declared parcel only while it is expected; one never declared is declared at any stage, and holds no declaration to compare with.

Not used: the site's chat assistant (a WebSocket at `chat.usa2georgia.com`) answers in free text only. The web app itself checks little: at least one item, every price above 0, a shop; above 1,000 USD it asks for a confirmation and still sends.

## Commands

```bash
$S/usa2georgia.ts list [--all]                      # parcels on their way; --all adds the latest received
$S/usa2georgia.ts categories                        # the product codes, a spec's categoryId, with what was filed under each
$S/usa2georgia.ts create <spec.json> [--yes]        # a preview; --yes adds the parcel, declares it, uploads its invoice
$S/usa2georgia.ts update <id> <spec.json> [--yes]   # the same for a parcel still expected, or one not declared yet
$S/usa2georgia.ts ledger-add <entry.json> [--yes]   # which order lines a parcel declared by hand holds
$S/usa2georgia.ts comment [--yes]                   # each parcel on its way with the comment its ledger entry gives; --yes writes it
```

`comment` lists every parcel on its way: its id, the track code's last four, its comment now, the comment its latest ledger entry gives, and what `--yes` does: `write` where it has none, `replace (ours)` where it has what an earlier entry of the same parcel gave, `already set`, `kept (yours)` where it has any other, `not in ledger`. `--yes` reads each parcel's comment again just before its write and leaves one typed meanwhile, saying so, then reads each one written back and says whether it holds the text.

`ledger-add` takes `{ "parcel": <id>, "lines": [{ "key": "shop #order /1", "title": "…", "qty": 1, "paid": 39.00, "categoryId": 3303 }] }` (`categoryId`, optional: the product code the line was declared under, which is what `categories` prints as precedent), previews the entry with the site's track code, currency and declared total, and appends only with `--yes`. It reads its file before signing in, and refuses a parcel the lists do not show, one not declared, one in a currency without a rate, and a line another parcel already holds. `status`, the dashboard and any add-on then treat the parcel like any other.
