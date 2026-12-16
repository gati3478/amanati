# Etsy

Etsy is a marketplace: each order is one seller's, shipped by that seller, and mailed about by Etsy. No script reads Etsy; this is where its facts are, for filing an Etsy order by hand. Met on two orders, 17 and 18-11-2026.

- **The track code is not in the mail.** Etsy's shipping notice links to "Track package", which leads to the purchase page. The code and the carrier are on that page: `https://www.etsy.com/your/purchases/<order id>`, open in the debugging Chromium (signed in to Etsy), under the order's shipping status. Read it there and put it in the spec's `trackCode`.
- **A seller may ship untracked**, even when the order paid for tracking. The purchase page then shows no code. File the parcel with `"trackCode": null`: Boxette has nothing to match the box by, so when it arrives, check it landed on the filed parcel and not on a new `NOT DECLARED` one.
- **The order id** is the number in the mail's subject, in brackets with no `#` (`Your Etsy Purchase from <Seller> (1000000001)`); `mail.ts find` reads it from the body.
- **The spec's `shop` is `etsy.com`**, whoever the seller is: the mail comes from `account.etsy.com`, and `status` names an unfiled Etsy order by that host.
- **The invoice** is the purchase confirmation mail, printed by `mail.ts invoice`; it lists each item, the shop's discount, shipping and tax.
