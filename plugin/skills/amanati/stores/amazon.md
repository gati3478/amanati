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
| `orderDate`, `shipTo` | The date as `YYYY-MM-DD`; the address lines as printed. Line 2 carries the forwarder's room code, which says whose parcel it is (`scripts/forwarders/forwarder.ts`). |
| `totals` | Integer cents: `items`, `shipping`, `shippingDiscount` (free shipping, positive), `tax`, `grandTotal`, and `other` — summary rows the script has no name for (a gift card, a promotion), signed as printed. The rows must add up to the grand total or the run stops. |
| `items[]` | `title`, `soldBy`, `priceCents` (the unit's price, as printed under the title), `qty` (the number on the item's picture, 1 when there is none) and `shipmentIndex` into `shipments`. |
| `shipments[]` | `status` as Amazon words it; `trackingId` from the shipment's "Track package" page, `null` until there is one; `sharedWith`, the other orders Amazon packed into the same box under that tracking id (the page's "N orders in this package"), `[]` for a box of this order alone. A box with `sharedWith` is one parcel: read each listed order too, and file all their lines in one spec. |
| `invoicePath` | The saved PDF, or `null`. |
| `order` | `null` when the page cannot give one (items that do not add up to the page's subtotal), with the reason on stderr; the shipments and tracking ids still come back, and the spec is written by hand from the invoice. Otherwise the order as the spec's `orders` entry, decimals as printed: `shop`, `orderId`, `currency`, `lines` (each with `line`, `title`, `qty` and `price`, the line's total), `discount` (amazon.com's "Promotion applied::" rows), `tax`, `shipping` (after free shipping), `credit` ("Gift Card Amount:", not yet seen live), `total` before the card, and `pricesIncludeTax` on the sites whose prices include VAT. Add each line's `categoryId` and `description`, and `otherParcel` on lines in another box. The page does not say whether shipping was taxed: when `shipping` is above 0 and the invoice taxes it, add `shippingTaxed: true` (with postage left out by the profile's `[declare]`, its tax is left out too). |
| `unresolved` | Summary rows with no known meaning, as `label amount`; the order's `total` leaves them out, so the spec is refused until each is placed by hand. |

**The invoice is Amazon's printable order summary**, saved as an A4 PDF — the document a forwarder's declaration attaches. Several orders in one box are one parcel with one file: merge their PDFs with `pdfunite a.pdf b.pdf box.pdf` (Boxette and Camex take one file; USA2Georgia takes several).

**Prices that include VAT** (amazon.co.uk, amazon.de, amazon.es): the price under a title includes VAT while "Item(s) Subtotal" does not. The order's lines are the prices as printed, and its `tax` is only the VAT those prices do not already hold: the postage's, plus the difference when the destination's rate is above the site's (an amazon.es order sent to Portugal). The order says so with `pricesIncludeTax: true`, so that `tax` is declared only with the postage (the profile's `[declare] shipping`). Lines − discount + tax + shipping still equals the total. When the printed prices hold more VAT than the order was charged (a destination with a lower rate), or fall below the subtotal, `order` is `null` with the reason. A quantity read as 1 is caught this way only when the missed units cost more than the VAT in all the prices: check the quantities against the invoice.

**"Promotion Applied" on these sites** includes VAT, and the page does not say whether it is the free postage or a discount. One that equals the postage (above 0) plus the postage's VAT is the free postage (ruled 19-11-2026): the order comes back with `shipping` and `tax` at 0 and nothing unresolved. Any other amount comes back in `unresolved`, and the spec is refused until it is placed by hand: as the order's `discount` when it is one.

Not read: an old order whose page prints no status line, and an order with no address (a gift card); both stop with that reason.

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
