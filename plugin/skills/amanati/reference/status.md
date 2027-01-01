# What needs the user

Every job starts with `status.ts`, and its items go to the user before anything else, most urgent first:
- parcels held at customs (at USA2Georgia with what customs asks and the page to answer it on, or that the page could not be read), not declared, or with freight unpaid in Tbilisi;
- parcels ready for pick-up;
- parcels stuck past their stage's age: 21 days expected, 7 at the warehouse. A stage the forwarder does not date (none dates an expected parcel, nor Camex and USA2Georgia one at the warehouse) is counted from the day the ledger first recorded the parcel: 21 days expected, 28 at the warehouse. One that will never come is silenced by dismissing it (below), and one that arrived as another parcel is not asked about;
- parcels within 5 % under the 300 GEL limit, alone or with same-shop parcels that may share a flight;
- a token of the scripts' own under 30 days from its end (`reference/setup.md` § Changing it later);
- live parcels the ledger lacks;
- order mail with no parcel, when a shop's mail says the order shipped;
- what an add-on raises (its open questions and notes);
- last, orders not shipped yet (`not shipped yet`), each with the day of the mail that says so: nothing to do but wait, so say them as waiting, not as work.

A live parcel with no order on record, or NOT DECLARED, is matched to an expected parcel before any order mail is searched: a carrier can hand a box on to another under a new code, which the forwarder lists as a new parcel. At Boxette two things tell which order it is, and status then names it with what to run: the first carrier's own tracker shows the hand-off, or the parcel's track code is the one an order was last filed under, by a parcel deleted since.

With neither, nothing ties the parcel to an order: tell the user so, and ask what it is before searching mail. Offer first what could arrive with no code known here: expected parcels filed without one, then orders no parcel has. Never offer an expected parcel that has a track code on its shop, dates or weight alone, least of all for a box the forwarder could read no code on (Boxette's `BXN…`, `forwarders/boxette.md`): its own box may still be on its way, and would arrive undeclared with its order on another (28-12-2026). When the user cannot say either, the forwarder can look inside; a guess is a statement to customs.

An item prints as `name: what is true of it — what to run`. The text after ` — ` is yours alone: the user hears what is true and what they can choose, never the command.

Mail and an add-on show what their last whole run stored, with its age; a source older than a day says so, and "Nothing needs you." is said only when every source is fresh. `--all` runs the mail search (a month back) and an add-on's own command first; a mailbox read through the session's Gmail tools it cannot search, and its line names the `mail.ts find` that does (`reference/mail.md`). An order that search finds is kept until it is filed or dismissed, though its mail grow old or be deleted; one whose newest mail was already over a month old is not taken up. When the user waits on an order status does not list, `ledger.ts wait "shop.com #orderId"` adds it (`reference/ledger.md`). A parcel or order that will never be filed here is silenced with `ledger.ts dismiss` (on the user's yes); a sender whose mail is never a shipment (digital or payment receipts) can be offered the same, which silences every mail from that host and its subdomains.
