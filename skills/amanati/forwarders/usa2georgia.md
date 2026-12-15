# USA2Georgia (usa2georgia.com)

A forwarder for shopping in the USA, Turkey, China and Greece: a warehouse address per origin, then freight to Tbilisi. The site, https://usa2georgia.com, is a single-page web app over a JSON API at `https://core.usa2georgia.com/api/client/v1`. No official API is documented: use at your own risk. `scripts/forwarders/usa2georgia/usa2georgia-client.ts` signs in, reads, and holds a filing's four writes; `scripts/forwarders/usa2georgia/usa2georgia-rules.ts` reads the API's answers; `scripts/forwarders/usa2georgia/usa2georgia-plan.ts` decides a filing; `scripts/usa2georgia.ts` is the command line. What a filing declares is `usa2georgia-rulings.md`.

Read on 19-11-2026: the API signed in, reads only, and the web app's public script for what each address does and sends. Rows marked "seen" below were answered live; everything about a write comes from the script alone. One real filing has been sent since (21-11-2026); § Not known says what it showed.

## Account

- Profile: the `[forwarders.usa2georgia]` table — `name`, `login`, `room_codes`, optional `api` (https, or loopback for a stand-in), and any key an add-on keeps there, which the add-on's own docs name.
- Login: the table's `login`, read by the script from the profile's password manager (Proton Pass fields `email`, `password`). Sign-in is `POST auth/login` with JSON `{email, password}`, no captcha and no one-time code. It answers `data.tokens.accessToken`, good for half an hour, which every later request sends as `Authorization: Bearer`; the web app sends the same token as a cookie. A refused sign-in is HTTP 401 `{"success": false, "error": "Invalid email or password"}`; any other answer without a token is the site failing and is said with its status, never as a wrong password. No redirect is followed. The token lives for one run and is stored nowhere.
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

A shipment is one flight's parcels for one pick-up: `{shipmentId, hawb, packages}`, the `hawb` being the flight's number. A parcel row gives its id (`packageId`), `tracking`, `shipperName` (the shop), `country` (the warehouse: `DELAWARE`, `TURKEY`, `CHINA`, `GREECE`) and `price`: the declared total as a decimal string in the warehouse's money, or nothing while the parcel is not declared.

- A page holds at most 100 of the list's own unit (parcels, or shipments from the flight on), whatever `limit` asks; `offset` counts the same unit.
- The four lists of parcels on their way are read whole and held to their own `packageCount`: a parcel missing from a list would read as "nothing on its way".
- The received list holds every parcel the account ever had (over a thousand on the day it was read), newest first. Only its first page is read, so an older parcel cannot be given a ledger entry through `usa2georgia.ts`.
- `GET shipments/hawb/list` gives the latest 100 flights of every origin with the day each left (`hawbDate`, "November 18, 2026"). It dates a parcel in transit or arrived; it is asked for only when a parcel is on a flight. Its `comments` (read 29-11-2026 across the 100) says when a flight in the air is expected in Tbilisi, "Expected Arrival: December 2, 2026. " on 16, or when late "… Expected package delivery date: December 10, 2026. " on 1, and of a landed one "Arrived [1 Day Earlier]. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM." on 83. The first two give a parcel in transit its expected day (`list` prints it as `due`, the dashboard's timeline draws it). A shipment row of the in-transit list carries the same day as `hawbCommentTemplate` (`en` "Expected Arrival: 02-12-2026. ", `ka` the same in Georgian), unread.

The lists are read one after another, and a parcel can move on meanwhile. A list whose count changes between two of its pages, and a parcel found in two lists, stop the run with "run it again": read on, the first would skip a parcel and the second show one twice.

What its lists cannot say stays false or empty: held at customs, split flights, a category, the day a parcel reached a warehouse or was handed over, and a parcel's freight. Freight is known only for the account: `GET startup?include=balance` gives `payable`, what it owes in all, asked for only when a parcel has arrived. With nothing owed an arrived parcel's freight is paid and `status` raises it as ready for pick-up; with anything owed it is raised as unpaid, whichever parcel the debt is for. A parcel from Turkey or China is declared in a currency the skill holds no rate for: it is listed without a value, and `status` says so.

More is known about one parcel than its row says. `GET packages/<id>/declaration` gives the stored declaration as `{declaration: {shipper, online, currencyCode, products: [{code, unitPrice, unitCount}]}}`, `shipper` being the shop's name; `GET packages/<id>/orders` lists the files uploaded to it, `{files: [name]}`. A filing reads both. `GET packages/<id>` gives `data.package`: `status`, `weight`, `dimensions`, `invoice` (freight invoice ids), whether its declaration is closed (`declarationClosed`, `declarationClosedState`: `CLOSED` on a received parcel), and `comment`, the parcel's note (null or absent when none). The web app shows the comment on the parcel's card as one truncated line, whole when tapped. Of that answer only `comment` is read, before a comment is written.

## The customs limit

The site states neither the 300 GEL limit nor a rate. The limit is the law's (`reference/customs.md`), the rates the National Bank's (`scripts/core/nbg.ts`), as for Camex. Same-store parcels are summed only within one warehouse.

## Filing

`usa2georgia.ts create <spec.json>` and `update <id> <spec.json>` preview a declaration; `--yes` sends it. The spec is the one every forwarder takes (`boxette.md` has the fields), with these differences:

- **`categoryId` is one of the site's product codes** (`usa2georgia.ts categories` lists them, read live: 116 on 19-11-2026), written as a whole number: `3303` perfumery, `902` for the code `0902`. There is no free-text description, so no Georgian is written and a line needs no `description`. Under a code, `codes` prints the titles the ledger has filed there under it: reuse a past item's code for the same kind of item. Five codes carry a `-1` suffix (`8519-1` audio equipment parts) and cannot be named: use the code without it.
- **The currency says the warehouse**: USD is `DELAWARE`, EUR is `GREECE`. Another currency is refused.
- **`shop` must be a shop the site lists**, by its exact name (`GET shippers?filter=`; amazon.com is one, 108). One it does not list is refused: declare that parcel at the site, then `ledger-add`.
- **A track code is required**, and an invoice file on create. No `services`.

What `--yes` sends, in order:

1. **`POST packages` `{tracking, country}`** adds the parcel (create only). Its id is then found by the track code in the lists.
2. **`POST packages/<id>/declare` `{shipper, shipperName, country, items: [{code, unitPrice, unitCount}]}`**: the shop's id and name, and one item per order line. `code` is sent as a string, `unitPrice` as a decimal in the warehouse's money. A line's count is its quantity; when its declared total does not divide into it to the cent, the line is two items of its code, the leftover cents one each on as many units, so count and total both hold. The same call declares again, which is what `update` sends.
3. **`POST packages/<id>/orders` `{file: <base64>, extension, analyze: true}`** uploads the invoice and has the site's AI read it. The answer carries its reading (`order.aiData[].products[].{category, price, quantity}`), printed beside the declaration; a total that differs is a warning (`usa2georgia-rulings.md`). The file stays on the parcel, and an `update` with an invoice adds another; `"invoice": null` uploads none. An upload that fails or is unclear is a warning that says how many files the parcel then has on record.
4. **`POST packages/<id>/comment` `{comment}`** writes what the box holds (`usa2georgia-rulings.md`), only when `GET packages/<id>` shows no comment; one the user wrote is kept and said. The comment is informative only: a read or write that fails is a warning naming `comment --yes`, never a failed filing.
5. **`GET packages/<id>/declaration`**, last: what the site now holds is read back and compared with what was sent, in any order of its items. A difference, or a read that fails, is a warning: no answer to a write has been seen, and whether the AI's reading touches the declaration is not known.

An answer that is neither a success nor the API's own refusal (a 5xx, none in time, a page) is unclear, and the account decides: after the track code, the lists; after the declaration, the stored declaration. A parcel added but not declared, or a declaration that may not be stored, stops the run naming `update <id> <spec.json> --yes`, which is safe to send twice; nothing is recorded in the ledger until the declaration is known stored. A create whose track code is already in the lists read (every parcel on its way, and the newest page of the received) is refused with that parcel's `update` named. An `update` corrects a declared parcel only while it is expected; one never declared is declared at any stage, and nothing of it is read first: what the site answers for its stored declaration and files is not known.

Not used: the site's chat assistant (a WebSocket at `chat.usa2georgia.com`) answers in free text only. The web app itself checks little: at least one item, every price above 0, a shop; above 1,000 USD it asks for a confirmation and still sends.

## Commands

```bash
bun $S/usa2georgia.ts list [--all]                      # parcels on their way; --all adds the latest received
bun $S/usa2georgia.ts categories                        # the product codes, a spec's categoryId, with what was filed under each
bun $S/usa2georgia.ts create <spec.json> [--yes]        # a preview; --yes adds the parcel, declares it, uploads its invoice
bun $S/usa2georgia.ts update <id> <spec.json> [--yes]   # the same for a parcel still expected, or one not declared yet
bun $S/usa2georgia.ts ledger-add <entry.json> [--yes]   # which order lines a parcel declared by hand holds
bun $S/usa2georgia.ts comment [--yes]                   # each parcel on its way with the comment its ledger entry gives; --yes writes it
```

`comment` lists every parcel on its way: its id, the track code's last four, its comment now, the comment its latest ledger entry gives, and what `--yes` does: `write` where it has none, `already set`, `kept (yours)` where it has another, `not in ledger`. `--yes` reads each one written back and says whether it holds the text.

`ledger-add` takes `{ "parcel": <id>, "lines": [{ "key": "shop #order /1", "title": "…", "qty": 1, "paid": 39.00, "categoryId": 3303 }] }` (`categoryId`, optional: the product code the line was declared under, which is what `categories` prints as precedent), previews the entry with the site's track code, currency and declared total, and appends only with `--yes`. It reads its file before signing in, and refuses a parcel the lists do not show, one not declared, one in a currency without a rate, and a line another parcel already holds. `status`, the dashboard and any add-on then treat the parcel like any other.

## Every address the web app calls

The skill requests only the rows marked ✓. The rest are listed so that none is called by accident. Paths are under the API's address; a write is in bold.

| Address | Does |
|---|---|
| ✓ `POST auth/login` | signs in (seen) |
| ✓ `GET auth/me` | reads the account: room code, name, phone (seen) |
| ✓ `GET packages/awaiting`, `warehouse`, `in-transit`, `arrived`, `received` | read a stage's parcels (seen) |
| ✓ `GET shipments/hawb/list` | reads the latest flights, the day each left and the day each is expected (seen) |
| ✓ `GET startup?include=balance` | reads the balance and what the account owes (seen, with nothing owed) |
| `GET packages/summary` | reads the five lists' counts (seen) |
| ✓ `GET packages/<id>/declaration`, `…/orders` | read one parcel's stored declaration and its uploaded files (seen) |
| ✓ `GET descriptions`, `GET shippers?filter=` | read the product codes and the shops a declaration names (seen) |
| ✓ `GET packages/<id>` | reads one parcel's detail, of which only its comment is used (seen; `comment` known from the web app's script) |
| `GET packages/<id>/settings`, `…/repacking`, `GET shippers/favorite?country=` | read one parcel's settings, repacking photos; the shops the site suggests (seen) |
| `GET addresses/warehouses`, `GET transactions`, `GET prompts`, `GET prompts/check`, `GET chatbot/history` | read the warehouse addresses, payments, the site's notices, the chat (seen) |
| `POST auth/refresh`, `POST auth/logout` | **renew or end the session** |
| ✓ `POST packages` | **adds a track code** (a filing's first write; never sent) |
| ✓ `POST packages/<id>/declare` | **writes a declaration**, new or corrected (never sent) |
| ✓ `POST packages/<id>/orders` | **uploads an invoice** and has the AI read it (never sent) |
| `DELETE packages/<id>/orders/<name>`, `DELETE packages/<id>` | **delete** an uploaded file, an awaiting parcel |
| ✓ `POST packages/<id>/comment` | **writes a parcel's comment** `{comment}`, the web app trimming it first (never sent) |
| `PUT packages/<id>/settings` | **writes** a parcel's repacking or transport setting |
| `POST prompts/<id>/respond`, `DELETE prompts/<id>` | **answer or delete** a site notice |
| `POST branch-locker/assign`, `POST branch-locker/request`, `PUT courier/address`, `POST courier/request` | **choose** a pick-up point, **order** a courier |
| `POST payments/pay`, `POST payments/pay-saved`, `POST payments/cards` and the card routes | **pay** freight, top the balance up, save or delete a card |
| `PUT settings…`, `PUT profile/email`, `PUT profile/mobile`, `POST auth/change-password`, `DELETE auth/terminate`, the avatar and address-book routes | **change the account**, up to deleting it |
| `POST tickets/…`, `POST intake/…`, `POST chatbot/attachments/upload`, the chat's WebSocket | **write to support** or the assistant |
| `GET notifications/unsubscribe?hash=` | **unsubscribes**, though a GET |
| `/api/oauth/v1/authorize` | an OAuth consent screen with scopes for declaring on a customer's behalf: a partner API may exist; none is documented |

## Not known

- **Seen on the first filing** (21-11-2026, one parcel of one item, created with an invoice): the awaiting list showed the parcel once, by its track code, with the declared total as its `price`. The declaration's answer was taken as done, and the declaration read back afterwards was the one sent, after the upload with `analyze: true` as well. The upload's answer carried `order.aiData[].products[]`, one product per invoice line, the two free lines at `0.00`. The raw answers were not logged, so the stand-in is unchanged: it already answers in these shapes.
- Still not known: whether the track code's answer was a success or was settled by the lists (an unclear add prints nothing once the lists show the parcel); any part of a write's answer the script does not read; whether the AI's `price` is a unit's (the web app fills its unit-price field from it; the one product read had a quantity of 1).
- A comment's write: never sent, its shape from the web app's script (26-11-2026), as is the `comment` field of a parcel's detail; whether the site caps its length (the web app's box sets none).
- What a refusal looks like (a track code already known, a closed declaration): only "a 4xx carrying `{success: false}`" is taken as one, and only a 2xx carrying `{success: true}` as done.
- How long the AI's reading takes: the upload waits two minutes for it.
- The stored declaration of a parcel that was never declared; how a stored declaration gives a code with a `-1` suffix; whether the site keeps a declaration's items in the order sent, or merges two of one code; whether an upload with `analyze: true` changes the stored declaration when its reading differs from what was declared (on the first filing the reading's total matched, and the declaration stayed).
- What the web app does for a shop its list lacks.
- A row in the warehouse or arrived list: both were empty on 19-11-2026. An awaiting row was read through the script on 21-11-2026 and fit the stand-in's shape. The stand-in (`tests/fake-usa2georgia.ts`) shapes them after the in-transit rows, whose fields the web app reads in every list.
- A parcel that is not declared, held at customs, or owing freight, and whether any list says so beyond an empty `price`; `payable` above zero, and whether it is freight alone. `noticeStatus` (`NONE`, `DONE`) and `declarationClosedState` `REQUEST` on a parcel's detail are unexplained.
- Whether signing in here ends a session of the web app or the phone app. The web app's own sign-in clears and resets its cookies; the script sends none.
- Whether the server holds a declaration to the 300 GEL limit or to its own limits.
