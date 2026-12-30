# Boxette (boxette.ge)

A forwarder for US shopping: a US warehouse address, then air freight to Tbilisi. Web app: https://profile1.boxette.ge (Next.js) over `https://api.boxette.ge/api/v1/`. No official API; `scripts/forwarders/boxette/boxette-client.ts` wraps the web app's own (endpoints and auth in its header), `scripts/forwarders/boxette/boxette-plan.ts` decides every filing, and the pure modules (`order`, `invoice`, `customs`, `track`, `boxette-rules`) hold the arithmetic and checks, tested offline by `bun run check` from the repo root.

## Account

- Profile: the `[forwarders.boxette]` table — `name`, `login`, the settings below, optional `api` and `room_codes` (when given, the account's live room code must be among them), and any key an add-on keeps there, which the add-on's own docs name.
- Login: the table's `login`, read by the script itself from the profile's password manager: the item's login (Proton Pass's email, else its user name; 1Password's and Bitwarden's user name) and its password.
- US address for a shop: the user's Boxette profile page. Line 2 carries the room number (`me` prints it); Boxette matches an unannounced parcel by it, so such a parcel still lands in the profile, `NOT DECLARED`.
- Origin, mode and pick-up office: the profile's `from_country_id`, `delivery_type_id` and `pickup_office_id`: USA is origin 2, **air** is mode 1; the pick-up office is the user's own. An update keeps the parcel's own pick-up office.

## The spec: the invoice as printed

Transcribe; don't compute. The script derives every declared price, so the spec holds the invoice's own figures, one `orders` entry per invoice (even for one). Amounts are decimals as printed; the script reads them into integer cents and refuses more than 2 decimals.

```json
{ "trackCode": "…", "shipTo": ["…as printed…"], "invoice": "x.pdf",
  "orders": [{ "shop": "amazon.com", "orderId": "111-…", "currency": "USD",
               "lines": [{ "title": "…", "qty": 1, "price": 19.99, "categoryId": 21, "description": "…" }],
               "discount": 3.75, "tax": 0, "shipping": 0, "total": 16.24 }] }
```

| Field | What goes in |
|---|---|
| `orders[]` | One per invoice. Several orders in one box: one entry each; each is checked against its own total and its amounts spread over its own lines only. All must share one `shop`. |
| `shop`, `orderId`, `currency` | The store's hostname (reduced, without `www.`), the order number as printed (without spaces, `#`, `/`, `*` or `?`, which the order key cannot carry: refused), and `USD`: Boxette declares in dollars, and the script refuses another currency. |
| `lines[]` | `title` (the item's name, short: `reference/filing.md` § The invoice and the spec), `qty`, `price` = the **line total as printed**, after any discount printed on that line, `categoryId`, `description`; `otherParcel: true` for a line of this order that ships in another box. `line` = its position on the order page or confirmation, from 1 (for an Amazon order, its place in the read's `items`: `stores/amazon.md`) — leave it out when the spec lists every line in the shop's order; give it when a free gift was left out. The order key is `shop #orderId /line`. |
| `discount` | Order-level discounts and coupons not already inside a line price. |
| `tax` | US sales tax as printed. |
| `shipping` | Shipping as printed, after shipping promotions. Declared only where the profile's `[declare] shipping` says so. |
| `shippingTaxed` | `true` when the store taxed shipping (eBay, several states). |
| `pricesIncludeTax` | `true` when the printed prices hold their tax already (British and EU shops' VAT): `tax` is then only what they do not hold, the shipping's, declared only with the shipping. Never together with `shippingTaxed`, never with tax and no shipping, and the same for every order of a box. `amazon.ts` sets it for amazon.co.uk, .de and .es. |
| `credit` | Gift card, store credit or points used to pay. |
| `total` | The invoice's grand total, before gift cards — the one figure to compute when an invoice (Amazon's) prints only the total after the card: add the card back. The script refuses unless lines − discount + tax + shipping equals it to the cent, which catches a dropped tax or a unit price typed as a line total. `amazon.ts`'s `order` does this itself. |
| `invoice` | The PDF (or jpg/png), a path absolute or relative to the spec's folder. `null` on update keeps the stored one: the script sends it back, since Boxette refuses an update of a parcel with 208 that carries no invoice; a parcel with 208 and none stored is refused before the dry run. |
| `trackCode` | As the shipping email prints it, or `null`. On update, `null` or absent keeps the stored code. A USPS code is the same parcel with or without the `420` + ZIP routing prefix of its label barcode; the duplicate check knows both forms. |
| `services` | As below; optional. |
| `shipTo` | The order's ship-to address as printed, one string per line. Required on create, checked on update when given: the script files only an order whose address carries this account's room code, read from the account (`me`). Any other address is refused as not filed, naming the forwarder when a `[forwarders.<id>]` table in the profile lists its room code. |

Unknown fields are refused, named beside the fields known, so a typo cannot drop a value.

## Declared value

What goes into a declared price is the user's policy, not Boxette's: `boxette-rulings.md` holds each ruling with its date and reason, and `tests/` pins them (the arithmetic directly, the refund rule through `boxette.ts`'s update path against a stand-in for Boxette). In short: item prices after discount plus US sales tax; never shipping or the tax on it; a gift card or credit comes off. The script refuses an invoice in a currency other than dollars: Boxette declares in dollars.

## Products

One line per product, or per unit where the user's past filings list each one (perfume samples repeat `სუნამოს ტესტერი` once per vial).

- `description`: a short Georgian noun phrase as the user's past filings word it (`ბიჟუტერიული ქვა`, `ეკრანის დამცავი`), taken from `phrases`. A new phrase is never the model's own (`SKILL.md` § Rules that never bend). The script warns on a description with no Georgian and refuses one over 255 characters (the web app's limit).
- `categoryId`: from `boxette-categories.json` (table below). Pick the closest; ask the user when two fit.
- `qty`: a whole quantity. Boxette sums line prices and ignores it.

## Services

| id | Service | Rule |
|---|---|---|
| 113 | Guarantee (insurance): $1, plus 2.99 % of the declared value above $300 (`limits` lists the 2.99 as its "price"; every US bill since 05-2026 fits) | On where the profile's `always_on_services` lists it. Strictly above $300 the web app asks about the additional payment; the profile's `insurance_top_up` answers (`isInsuranceAddPayment`). |
| 39 | Repack into poly bag, $0.5 | On where the profile's `always_on_services` lists it. |
| 203 | Parcel registration, $0 | On where the profile's `always_on_services` lists it. |
| 209 | Ship on different flights, $0 | On where the profile's `always_on_services` lists it, even when 208 is on. |
| 208 | Customs declaration, $7.5 | Never below 300 GEL at the NBG rate: the web app rejects it there. At and above, required when the profile's `customs_service` is true, else the spec's choice. The script refuses 208 below the limit, and its absence above it while `customs_service` is true. |
| 2 | Decrease box, $0 | On where the profile's `always_on_services` lists it, as a new profile's does in place of 39 (14-12-2026); whether Boxette takes the two together is unseen. |
| 201 | Content photo, $4 | Off unless the user asks. |

`[forwarders.boxette] always_on_services` is the one home of that list, with `insurance_top_up` and `customs_service` beside it (`boxette-rulings.md` says what each does). A spec's `services` replaces the default list: it may add any service `limits` lists, but one that drops an always-on service, names an unknown id or repeats one is refused, and the 208 check still applies.

## Warnings the script prints

- **Near the limit** — 95 % to 100 % of 300 GEL: the arrival-day rate decides. Tell the user.
- **Same-store neighbours** — expected or warehouse parcels from the same shop that, with this one, reach 300 GEL, with whether each has 209; a neighbour with no declared value yet is named separately. Name them in the declaration.

## Categories

`boxette-categories.json` (cached; `categories --refresh` only if one goes missing):

| id | Category | | id | Category |
|---|---|---|---|---|
| 6 | ტექნიკა/ელექტრონიკა — electronics | | 220 | კომპიუტერის ნაწილები — computer parts |
| 260 | კომპიუტერული ტექნიკა — computers | | 280 | აიპადი/პლანშეტი — iPad/tablet |
| 168 | მობილური ტელეფონი — mobile phone | | 270 | ტელეფონის ნაწილები — phone parts |
| 246 | ყურთსასმენები — headphones | | 248 | საათი — watch |
| 250 | ელექტრონული წიგნები — e-readers | | 190 | წიგნები — books |
| 200 | თამაშები — games | | 210 | ფილმები/მუსიკა — films/music |
| 45 | ტანსაცმელი — clothing | | 46 | ფეხსაცმელი — footwear |
| 244 | ჩანთები — bags | | 242 | სათვალეები — glasses |
| 230 | ბიჟუტერია — jewellery | | 16 | კოსმეტიკა და თავის მოვლა — cosmetics, personal care |
| 290 | ვიტამინები/ბადები — vitamins/supplements | | 17 | სახლის აქსესუარები — home accessories |
| 21 | სათამაშოები და ბავშვთა პროდუქცია — toys, kids | | 11 | ავტო-მოტო პროდუქცია — auto/moto |
| 3 | სხვა — other | | | |

## Updating a parcel

`update <shipmentId> spec.json --yes` sends the whole parcel again (PUT `shipment/update-shipment`, the create body plus `shipmentId`); it replaces. Without `--yes` it only previews: every field that changes against the edit form, nothing sent; a no-change round trip lists nothing. Two are never in that list: the extra insurance, which Boxette does not give back (the breakdown says what is sent), and an invoice file of the spec's, which replaces the stored one. The edit form exists only until the parcel ships; after that `show` falls back to the read-only view the web app opens on a click (`shipment/get-data-about-shipment-for-view`), taken from the upstream skill at `f4232cd`.

- **Expected:** everything can change, the track code included (a new code is checked for duplicates).
- **At the warehouse or later:** a declared parcel is refused (the refund ruling). A `NOT DECLARED` one is declared with the stored services and track code re-sent, since the web app locks both there; a declaration needing different services (208 crossing the limit) is refused — ask Boxette then. The services go back **in the order the edit form returns them**: Boxette compares the list in order, and refused a sorted copy with HTTP 400 "მიმდინარე სტატუსში სერვისების შეცვლა შეუძლებელია". The web app's own submit sends that order (read from its bundle, 10-12-2026). Verified live the same day: a `NOT DECLARED` parcel at the warehouse declared this way.
- **Arrived under a new id:** when a carrier hands a parcel declared in advance to another carrier, Boxette reads the new label and lists a second, `NOT DECLARED` parcel, while the declaration stays on the expected one. `update <new id> spec.json --replaces <expected id>` declares the new parcel, then deletes the expected one and moves its ledger lines there, on one dry run and one yes; the spec carries every line the expected one holds, and the new parcel's own track code, which Boxette has locked. A delete that fails leaves the filing standing, and its warning names the `boxette.ts delete` to run. The dry run warns when nothing ties the two parcels, neither one track code nor a carrier's hand-off that status found: show the user that warning first: a yes deletes the expected parcel, and its box may still come.
- **No readable code:** a track code of `BXN` and ten digits is Boxette's own, seen on six of 334 parcels (30-12-2026), all of 0.2 kg or less. That it stands for a label with no readable code is inferred, not stated by Boxette. Such a box is more likely an order sent without tracking than one whose code is known.
- **An order on the wrong box:** when a parcel arrives under the very track code an order was last filed under, and the ledger has that whole order on another box by now, `--replaces <that box>` takes it off that one, whatever stage it is at. The code alone says so: ask the user whether that box is known to hold the order. Past expected, that box is not deleted: it keeps its declaration, which nobody can change now, and has no order on record until someone says what it holds; `status` asks until it is delivered. Without that proof a parcel past expected is refused: `ledger-add` what it really holds, without declared values, or `"lines": []` when nobody knows. That also splits an order that came in two boxes and is on record whole in the first. If Boxette took the update and the ledger did not, `ledger-add` of the new parcel's lines takes the order off the box.

Verified live 16-11-2026 on a throwaway parcel: a $350 filing stored 208, then an update added a track code, lowered it to $46.80 (208 dropped) and kept the stored invoice. `isInsuranceAddPayment` is sent but never readable back: the edit form returns `null` whatever was sent, and the view endpoint shows no cost until the parcel is weighed.

A create answers `{"shipmentId": <id>}` (seen in the first live filing, 17-11-2026), which the ledger records; when an answer lacks it, the script takes the one new expected parcel with this filing's track code from the list, else prints the entry for `ledger-add`.

## Deleting a parcel

`delete <shipmentId>` previews; `--yes` sends DELETE `shipment/delete-shipment` with the JSON body `{shipmentId}`. Only while the parcel is expected, as in the web app, and only on the user's yes.

## Parcel states

`list --status`: `flight` by default, every parcel not yet delivered; one stage, `expected` (added, not yet at the US warehouse), `warehouse` (received, processed or prepared there), `transit` (shipped, or at the Tbilisi office) or `arrived` (ready for pick-up, delivery, delivered); or `all`, which `--all` also gives. `isDetainedAtCustoms` marks a parcel customs taxed; `isDutyCharged` is false on every parcel and means nothing here.

Two days of the list date a flight (read 29-11-2026, on 308 and 296 of 320 parcels): `receiveTcountryExpectedDate`, the day Boxette expects a parcel in Tbilisi, set once it flies (its flight's day + 11 on every parcel in transit that day), and `readyForPickupDate`, the day it got there. Of the 296 that landed, 92 % came on the expected day or up to 4 days before it. The dashboard's timeline reads both (`flights.ts`).

`arrived [--all]` lists the parcels in Tbilisi (delivered ones only with `--all`) with what is left before pick-up: freight unpaid, held at customs, `NOT DECLARED`.
