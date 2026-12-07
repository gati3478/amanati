# Rulings for Camex

What the scripts do by a ruling, where Camex's web form and the law would allow another. `camex.md` beside this file holds what is true of Camex for anyone. Each ruling carries its date and its reason, so you can test whether the reason still holds.

What is declared is your profile's `[declare]`, for every forwarder (`boxette-rulings.md` § What is declared). Every ruling here is the **skill's**: enforced by the scripts (`invoice.ts`, `camex-plan.ts`, `amazon-order.ts`) and tested in `tests/`, so changing one is a change to the skill.

## What is declared

- **Boxette's carry over** (`boxette-rulings.md` § What is declared). 19-11-2026. Postage and gift cards as the profile's `[declare]` says; item prices after discount, as charged; a free item is left out; one order over several boxes declares to the cent what it cost; several orders in one box are one parcel. Why: one policy for every forwarder, and it is what the parcels declared there by hand read as.
- **In the invoice's own money.** 19-11-2026. Pounds stay pounds and euros stay euros: Camex's form takes USD, EUR, GBP and TRY, and customs converts at the arrival day's rate. Every order in one box must share a currency.
- **VAT is inside the declared price.** 19-11-2026. British and EU shops print prices with VAT, and that price is what was charged. An order whose prices hold their VAT says `pricesIncludeTax: true`; its `tax` is then only what the prices do not hold (the postage's VAT), declared only with the postage. A shop that prints prices before VAT and adds it on top leaves the flag out: its `tax` is added to the items, as US sales tax is, or only the items' share of it with `shippingTaxed`.
- **A "Promotion Applied" equal to the postage with its VAT is free postage.** 19-11-2026, for amazon.co.uk, amazon.de and amazon.es, whose pages do not say what a promotion is. It cancels the postage and lowers no item. Any other amount stays unresolved and is placed by hand (`stores/amazon.md`). Why: read as a discount, free postage would lower a declared value below what the items cost.
- **A declaration is corrected only until the parcel flies: while expected or in the warehouse.** 21-11-2026, widened from "only while expected" (19-11-2026, as at Boxette). Why: the first parcel declared in advance reached the warehouse declared as the wrong order, and Camex's own page still offers the edit there. From transit on, the declaration stays as it is. A parcel Camex registered on arrival with no declaration is declared at any stage. Kept in the skill on 29-11-2026, not made a profile key: at Boxette a wider window would send an edit never seen live.

## The form

- **The invoice is part of every filing, from both origins.** 19-11-2026. Camex requires one only for Germany. A spec without a readable invoice is refused before anything is sent; an update may keep the one on file with `invoice: null`.
- **One package type for the parcel: its lines' own when they share one, otherwise "Other".** 19-11-2026, a builder's call: the form has one type, and "Other" asks for a comment, which every filing has.
- **The comment is the lines' descriptions, each once.** 19-11-2026, a builder's call, after the parcels declared by hand: a short Georgian phrase per kind of item. Camex's own note on German parcels asks for the invoice's wording copied in full; the uploaded invoice carries that.
