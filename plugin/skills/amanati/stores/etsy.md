# Etsy

Etsy is a marketplace: each order is one seller's, shipped by that seller, and mailed about by Etsy. Its mail lacks what a filing needs: the purchase mail gives the order's money but names no item (the listings it shows are recommendations), and the shipping mail names the item but carries no track code. Both are on the order's purchase page, which `scripts/etsy.ts` reads in the debugging browser Amazon's orders are read in (`stores/amazon.md`), where the user signs in to Etsy once. A profile set up without Amazon has no such browser yet: no step makes one for Etsy alone.

```bash
E="$S/etsy.ts"   # $S: the skill's scripts folder, as SKILL.md sets it
$E order <orderId> --pdf <scratch>/etsy-<orderId>.pdf --json
```

Without `--json` it prints a summary; without `--pdf` it saves no invoice. It only reads: nothing is ordered, changed or sent to the seller.

## What comes back

| Field | Meaning |
|---|---|
| `orderDate` | The day it was bought, as `YYYY-MM-DD`. |
| `state`, `note` | Etsy's own words for where the order is ("In the works", "Getting ready to ship", "On the way", "Delivered") and the sentence under them: when it should ship or arrive, and how ("… via La Poste."). |
| `carrier`, `trackCode` | The carrier the note names, and the code of its tracker's link on the page. Both `null` before it ships; a parcel shipped untracked has a carrier and no code. |
| `shipTo` | The ship-to address as the page prints it, the line under "Shipping to" ("Shipped to" once delivered): the spec's `shipTo` as it is. `null` when the page shows none; then copy the "Shipping to" block of Etsy's purchase mail, a line each. |
| `items[]` | `title`, `priceCents` (as printed beside it), `qty`, and `options` such as "Color: Teal". |
| `totals` | Integer cents: `items`, `discount` (a shop's, as an amount ≥ 0), `shipping`, `tax` (sales tax, or a row "VAT 20% of $…"), `total`, and `other`, rows the script has no name for. A `Subtotal` row must restate the rows above it and is not added. The rows must add up to the total or the run stops. |
| `invoicePath` | The page printed as an A4 PDF, or `null`. |
| `order` | `null` when the page cannot give one, with the reason on stderr: a quantity above 1, which no page read so far showed, or items that do not add up to Item(s) total; the rest still comes back, and the spec is written by hand. Otherwise the spec's `orders` entry: `shop` `etsy.com`, `currency` `USD`, each line's price as printed, `discount` and `tax` from `totals`. Add each line's `categoryId` and `description`; the spec's `trackCode` and `shipTo` are the fields above. |
| `unresolved` | Summary rows with no known meaning (a gift card: not seen), as `label amount`. The order's `total` leaves them in, so the spec is refused until each is placed by hand. |

- **The order id** is the number in the mail's subject, in brackets with no `#` (`Your Etsy Purchase from <Seller> (1000000001)`); `mail.ts find` reads it from the body.
- **The spec's `shop` is `etsy.com`**, whoever the seller is: the mail comes from `account.etsy.com`, and `status` names an unfiled Etsy order `etsy.com`, that host's site.
- **Before it ships**, the page already names the items, so an order can be written down the day it is placed.
- **A seller may ship untracked**, even when the order paid for tracking: `trackCode` stays `null` beside a carrier. File the parcel with `"trackCode": null`: Boxette has nothing to match the box by, so when it arrives, check it landed on the filed parcel and not on a new `NOT DECLARED` one.
- **The invoice** is the page printed (`--pdf`): it names each item with its price and the totals, which neither mail does alone. Etsy's print leaves out the status block, so it shows neither the address nor the track code.

## Sign-in

Etsy's login is the user's alone: it is in no password manager here, and Etsy mails a code to sign in. When the page shows no purchase (not signed in, or a check of Etsy's own), the script brings its tab forward, says why, and waits up to five minutes for the purchase page to show: the user signs in there, and opens the order again if Etsy lands elsewhere. When the wait runs out it stops with exit code 2, the tab left open: the user finishes there, then the command is run again. A cancelled order is no sign-in: Etsy sends its purchase page to the cancelled orders, and the script says so and stops at once with exit code 1, nothing read.

Pages read 23-12-2026: seven orders, each one item bought once, in US dollars, and one cancelled order's redirect; on 24-12-2026, the address of four, and a shipped order filed from what the read gave; later that day, one account's whole history, 19 orders: two items in one order on three, a shop's discount with its Subtotal on two, VAT on one, the address on all 17 not cancelled. Not seen: a quantity above 1, sales tax, a gift card, another money.
