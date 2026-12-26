# Amazon

Amazon has no order API and mails no invoice, so `scripts/amazon.ts` reads an order out of the browser: a tab of the debugging browser at the profile's `browser.cdp_url`, which holds the Amazon session; when it does not run, the script starts it with the port. A profile made since 15-12-2026 names its own (`[browser] chromium` and `user_data_dir`: the first found of Chrome, Brave, Edge and Chromium, on a profile of its own); an older one, Chromium on its default profile. `scripts/browser/browser.ts` drives the tab; `scripts/amazon/amazon-pages.ts` reads the order and tracking pages, `scripts/amazon/amazon-signin.ts` says which sign-in step a page is, and `scripts/amazon/amazon-order.ts` turns the page's order into a spec entry; all three are tested offline by `bun run check`.

```bash
A="$S/amazon.ts"   # $S: the skill's scripts folder, as SKILL.md sets it
$A order <orderId> --pdf <scratch>/amazon-<orderId>.pdf --json
```

`--host` reads another Amazon site: amazon.co.uk, amazon.de and amazon.es are mapped beside amazon.com (19-11-2026), each in its own money, and any other host is refused. The pages are read in English only, American or British: the wording is the account's language on that site, not the site's own. Without `--json` it prints a summary; without `--pdf` it saves no invoice. It only reads: nothing is ordered, cancelled or changed.

## What comes back

| Field | Meaning |
|---|---|
| `orderDate`, `shipTo` | The date as `YYYY-MM-DD`; the address lines as printed, the name first. One of them carries the forwarder's room code, which says whose parcel it is (`scripts/forwarders/forwarder.ts`). |
| `totals` | Integer cents: `items`, `shipping`, `shippingDiscount` (free shipping, positive), `tax`, `grandTotal`, `refund` (what Amazon has paid back since, no part of the grand total), and `other` — summary rows the script has no name for (a gift card, a promotion), signed as printed. The rows must add up to the grand total or the run stops. |
| `items[]` | The dearest unit first, then by title, never in the page's order, which changes from one read to the next. An item's place, from 1, is its `line` in `order`, and so its number in the ledger. Each has `title`, `soldBy`, `priceCents` (the unit's price, as printed under the title), `qty` (the number on the item's picture, 1 when there is none) and `shipmentIndex` into `shipments`. |
| `shipments[]` | `status` as Amazon words it; `trackingId` from the shipment's "Track package" page, `null` until there is one; `sharedWith`, the other orders Amazon packed into the same box under that tracking id (the page's "N orders in this package"), `[]` for a box of this order alone. A box with `sharedWith` is one parcel: read each listed order too, and file all their lines in one spec. |
| `invoicePath` | The saved PDF, or `null`. |
| `order` | `null` when the page cannot give one (items that do not add up to the page's subtotal; a refund, below), with the reason on stderr; the rest of the read still comes back, and the spec is written by hand from it and the invoice. Otherwise the order as the spec's `orders` entry, decimals as printed: `shop`, `orderId`, `currency`, `lines` (each with `line`, `title`, `qty` and `price`, the line's total), `discount` (amazon.com's "Promotion applied::" rows), `tax`, `shipping` (after free shipping), `credit` ("Gift Card Amount:", not yet seen live), `total` before the card, and `pricesIncludeTax` on the sites whose prices include VAT. Add each line's `categoryId` and `description`, and `otherParcel` on lines in another box. The page does not say whether shipping was taxed: when `shipping` is above 0 and the invoice taxes it, add `shippingTaxed: true` (with postage left out by the profile's `[declare]`, its tax is left out too). |
| `unresolved` | Summary rows with no known meaning, as `label amount`; the order's `total` leaves them out, so the spec is refused until each is placed by hand. |

**The invoice is Amazon's printable order summary**, saved as an A4 PDF — the document a forwarder's declaration attaches. Several orders in one box are one parcel with one file: merge their PDFs with `pdfunite a.pdf b.pdf box.pdf` (Boxette and Camex take one file; USA2Georgia takes several).

**Prices that include VAT** (amazon.co.uk, amazon.de, amazon.es): the price under a title includes VAT while "Item(s) Subtotal" does not. The order's lines are the prices as printed, and its `tax` is only the VAT those prices do not already hold: the postage's, plus the difference when the destination's rate is above the site's (an amazon.es order sent to Portugal). The order says so with `pricesIncludeTax: true`, so that `tax` is declared only with the postage (the profile's `[declare] shipping`). Lines − discount + tax + shipping still equals the total. When the printed prices hold more VAT than the order was charged (a destination with a lower rate), or fall below the subtotal, `order` is `null` with the reason. A quantity read as 1 is caught this way only when the missed units cost more than the VAT in all the prices: check the quantities against the invoice.

**"Promotion Applied" on these sites** includes VAT, and the page does not say whether it is the free postage or a discount. One that equals the postage (above 0) plus the postage's VAT is the free postage (ruled 19-11-2026): the order comes back with `shipping` and `tax` at 0 and nothing unresolved. Any other amount comes back in `unresolved`, and the spec is refused until it is placed by hand: as the order's `discount` when it is one.

**No VAT row** is printed on these sites for a seller who charges none: the order's `tax` is then 0. A summary with no VAT row the script knows, but another that names VAT or tax, is refused.

**A refund, a return or a cancelled shipment** builds no order: the page says how much came back, not what for. Ask the user what is in the box, then write the spec from the read's `items` and `totals`: every line, its place in `items` as its `line`, and `otherParcel: true` on each one not in the box, so the figures still add up. Of a line with only some of its units in the box make two, the second under an unused number and with `otherParcel: true`. Where prices include VAT, add `pricesIncludeTax: true`, and `tax` is only what the prices do not hold: `totals.tax`, less what the items' prices × quantities add up to above `totals.items`. Each row of `totals.other` is placed as for any order: a promotion as above, a gift card as `credit`. What to declare for an item they keep after a refund on it (a late delivery, a price adjustment) is the user's to say. With nothing left to come, there is nothing to file.

**An order with a parcel filed already** (its next box, or an `update` of the first): read its lines in the ledger before writing the spec (`reference/ledger.md`). They keep the numbers they have there, matched by item and quantity, whatever their place in `items`; the other lines take unused numbers, and the spec lists them all in the order of their numbers. The two differ when the order was filed before 5.15.1 (26-12-2026), by its page's order that day, and when Amazon has since split a quantity over two boxes, which makes two lines of it, the larger part first, and moves every line after them. If the filed parcel declares that quantity whole, `update` it first to what it holds, that part under the number the line has, while its forwarder still takes a correction, and tell the user if it no longer does: the units in the next box would otherwise be declared twice.

Not read, each stopped with its reason: an old order whose page prints no status line, an order with no address (a gift card), a cancelled order, one whose page no longer names its item's seller, and one Amazon's currency converter charged in the card's money, whose summary is in that money and its items in the site's. For the last, the user opens the order's page and saves its invoice, and the spec is written by hand in the site's money, from the items' prices and the exchange rate the page prints, its lines numbered dearest unit first, then by title. One thing is not caught: where prices include VAT, an item with no seller named beside others that have one can be missing from `items`. Check them against the invoice.

Money is read, not interpreted: the forwarder's rules file decides what goes into a declaration. On amazon.com each item's price × quantity must add up to the page's Item(s) Subtotal, or `order` is `null`: a quantity the page shows some other way is caught there rather than declared at a unit's price.

## Sign-in

Amazon asks to sign in again about every hour. The script then types the email, password and authenticator code itself, each at most once, from the profile's `amazon.login` in its password manager: Proton Pass fields `email` (else its user name), `password` and the item's TOTP; 1Password fields `username`, `password`, `one-time password`; Bitwarden's user name, password and `bw get totp`.

## Hand-over: the user signs in, the run waits

When Amazon asks for something only the user can give, the script brings its tab forward, says why, and waits up to five minutes for the user to get past the sign-in; then it carries on. Run it with a Bash timeout above five minutes, or in the background. If the wait runs out it stops with exit code 2, the tab left open: the user finishes there, then the command is run again.

- a captcha
- a code sent by SMS or email instead of an authenticator code
- a notice to approve the sign-in from a notification or email
- a refused sign-in (Amazon's error box), or the same field asked twice — a password is never typed a second time
- a sign-in page the script does not know

A passkey offer after the code is no hand-over: the sign-in is done, and the script opens the page it wanted over the offer without answering it.

Every other failure exits 1 and names the page marker that was missing, the browser that did not answer, or the locked password manager.
