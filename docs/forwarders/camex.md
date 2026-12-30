# Camex: what its site serves

For the maintainer: every address the site's own scripts call, and what no run has shown. The agent reads `plugin/skills/amanati/forwarders/camex.md`, which a job needs whole; this is not in an installed copy.

## Every address the site's scripts call

The skill requests only the rows marked ✓. The rest are listed so that none is called by accident: several change something with a plain GET.

| Address | Does |
|---|---|
| ✓ `POST ?module=login` | signs in, and ends the account's session before it. Its `id` and `hash` cookies are set to last 30 days |
| ✓ `GET ?module=profile&t=<n>` | reads a parcel tab, and the declaration form every tab carries |
| `GET ?module=profile&c=<cc>` | reads an origin's warehouse address (not requested: read once, by hand) |
| ✓ `GET ?module=predeclare&id=<id>` | reads a parcel's declaration as JSON, for a parcel not yet handed over and only with the header `X-Requested-With: XMLHttpRequest` (without it: `Error!`): `country_id`, `id`, `track`, `is_pre`, `shop`, `comment`, `shen` (the price), `invoice_ccy`, `item_count`, `package_type_id`, `user_id_card`, `invoice_file`, `receipt_file`, and about thirty more, the holder's name among them: print none of it whole. `invoice_file` is a link built from the id, so it does not tell a replaced invoice |
| ✓ `GET ?module=invoice&package_id=<id>` | reads a parcel's invoice file, as it was uploaded (`application/octet-stream`, `Content-Disposition: attachment`), with no header needed. For a parcel in the history: 200, `text/html`, 3 bytes |
| `GET ?module=check_invoice&id=<id>` | reads whether an invoice is on file (`invoice == 1`), with the header; it says 1 for an old one too, so since 5.13.0 the scripts read the file instead. Germany (`country_id` 2) requires one |
| `GET ?module=parcel_invoice…` | Camex's own bill, linked on a warehouse row |
| `GET ?module=office&act=get&id=<flight>`, `GET ?module=tnt&act=get…`, `GET ?module=getbalance` | read a flight's pick-up office, a courier note, the balance |
| ✓ `POST ?module=predeclare` | **writes** a declaration, new or edited: answers `1` done, `2` the track code exists. Only `create` and `update` with `--yes` |
| `GET ?module=predeclare_delete&id=<id>` | **deletes** a declaration |
| ✓ `POST ?module=upload` | **writes** a parcel's invoice file (jpg, jpeg, png, bmp, gif, pdf). Only after a declaration sent with `--yes` |
| `?module=upload_receipt` | **writes** a receipt file, Germany's "proof of purchase" |
| `?module=office&act=set`, `?module=tnt&act=set` | **write** a flight's pick-up office, a courier order |
| `POST ?module=pay`, `POST ?module=balance`, the bank forms | **pay** freight from the balance, top the balance up |
| `POST ?module=calc` | reads a freight estimate as HTML |

## An ended session

Read 24-12-2026, with two sign-ins and reads only: the first session read for 12 idle seconds, and its next request after the second sign-in found it ended. A tab then answers 302 to `?module=login`; `predeclare` and `check_invoice` answer HTTP 200 with an empty page, as `predeclare` does for a parcel in the history. All three delete the cookies `id` and `hash`, which no answer on a live session did; so does `invoice`, asked with a wrong `hash` on 25-12-2026, with its 3-byte page. Requests made side by side on one session were all answered. A kept session still answered after 23 minutes unused; how long one lasts is not known.

## Not known

- What a declaration or an upload sent on an ended session answers, and whether it is applied: the scripts take it as unclear and never send it twice. An upload is settled by the file Camex holds after it (§ Every address, `invoice`), whatever it answered. Whether a script's sign-in signs the user's browser out: most likely, since the browser holds a session like any other.
- What the upload answers: the stand-in shapes it after the site's own script, whose page ignores the body too. The first declaration, on 20-11-2026, was taken (`1`) and gave the pre-declared row above. The first `create` to reach its upload ran on 08-12-2026, and the parcel was listed once, expected, with its amount. Read back on 25-12-2026, two days after their uploads: the files of two parcels, one of them replaced by an `update`, each equal to the PDF sent. Not seen yet: the file read straight after its upload; what the address gives for a parcel not handed over that has none; whether an image is kept byte for byte.
- ~~Whether a stored declaration dates a London flight~~ Seen 30-12-2026: it does not. Its `reisisdate` is null in the warehouse (25-12-2026) and still null in the air, on both parcels of the first London flight read; `reisi` names the flight. `date` looks like the moment Camex registered the parcel, and `decl_wdt` like the day of an advance declaration. None is used.
- ~~Whether a pre-declared parcel keeps its id~~ Seen 21-11-2026: it does not. Received, it took an id of the received series (583322 → 2339899) with the declaration carried over, in a classed row that keeps the advance shape: the track code as plain text, the id only in the declaration link. `status` then offers the pair by its track code, and `camex.ts ledger-move <advance> <new id>` moves the advance id's ledger lines onto the new id and closes the advance, a preview until `--yes`; nothing is sent to Camex. Seen again 24-12-2026, on a London parcel: the track code and the declared amount kept, and the first live `ledger-move` joined the pair.
- Whether Germany's "proof of purchase" (`upload_receipt`) is ever needed beside the invoice: the four parcels declared by hand have none.
- A comment's longest length. An edit in the warehouse is taken (21-11-2026: type and comment changed, invoice replaced); one in transit is not sent.
- What a refused sign-in answers; a `to-be-paid` or `needs-to-declared` row outside the history; a parcel Camex registered itself in tab 6 or 1. The stand-in (`tests/fake-camex.ts`) shapes those after the captured rows and says so.
- Whether the history ever shows more than its latest parcels. An older parcel cannot be given a ledger entry through `camex.ts`.
- Whether a flight in the air prints Camex's estimate. Read 23-12-2026 under `lang=en`, the history's headings add `(Estimated date dd/mm/yy)` on 10 of its 12 flights (the two newest Germany flights none); the in-transit heading captured 19-11-2026 holds only the pick-up office link. The heading of a London flight in the air, read 30-12-2026, prints none. The skill reads the whole heading, so an estimate printed before the link or after it is taken; one in other words is none.
- A currency other than EUR, GBP and USD (a Turkish or Chinese parcel): it is listed without a declared value, and `status` says its value cannot be read.
