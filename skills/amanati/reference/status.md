# What needs the user

Every job starts with `status.ts`, and its items go to the user before anything else, most urgent first:
- parcels held at customs, not declared, or with freight unpaid in Tbilisi;
- parcels ready for pick-up;
- parcels stuck past their stage's age (21 days expected, 7 at the warehouse);
- parcels within 5 % under the 300 GEL line, alone or with same-shop parcels that may share a flight;
- a token of the scripts' own under 30 days from its end (`reference/setup.md` § Changing it later);
- live parcels the ledger lacks;
- order mail with no parcel, when its newest mail says the order shipped;
- what an add-on raises (the spending sheet's open questions and notes);
- last, orders not shipped yet (`not shipped yet`): nothing to do but wait, so say them as waiting, not as work.

Mail and an add-on show what their last whole run stored, with its age; a source older than a day says so, and "Nothing needs you." is said only when every source is fresh. `--all` runs the mail search (30 days) and an add-on's own command first. A stored order shows only when its mail is from the 30 days before its search, and once. A parcel or order that will never be filed here is silenced with `boxette.ts dismiss` (on the user's yes); a sender whose mail is never a shipment (digital or payment receipts) can be offered the same, which silences every mail from that host and its subdomains.
