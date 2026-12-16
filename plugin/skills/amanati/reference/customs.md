# Georgian customs, for every forwarder

Researched from primary law on 15-11-2026 (Tax Code, Customs Code, Finance Ministry Order №257), then backtested on 16-11-2026 against one account's 290 delivered Boxette parcels: the per-parcel rule below predicts all 25 customs detentions, none wrong (`tests/fixtures/detentions.json`).

- **300 GEL limit.** A parcel worth 300 GEL or more pays **18 % VAT on its declared value** (not duty on the excess) plus a 20 GEL Revenue Service fee. The forwarder's freight is neither counted toward the limit nor taxed (seen on a paid VAT bill, 16-11-2026). Exactly 300.00 is ambiguous in the law and untested in the data: treat it as over. `customs.ts` holds the rate and the fee as `VAT_RATE` and `REVENUE_FEE_GEL`.
- **What is summed:** one recipient's parcels **from the same store on the same flight**. Different stores on one flight are not summed (the backtest rules that out); same-store summing is the law, untested because no same-store flight group reached the limit. Boxette's service 209, on every parcel where the profile's `always_on_services` lists it (`forwarders/boxette-rulings.md`), ships them on different flights.
- **Rate:** an NBG-like official rate that moves daily; the arrival day fits best. Near the limit, today's figure can flip, so the dry run warns within 5 % below it.
- **The under-300 exemption ends 01-01-2028** (Tax Code Art. 309 §132) unless extended again.
- Forwarder FAQs also cite "3+ identical items = cleared"; no primary source, and the backtested account's history (many-sample perfume parcels never held) contradicts it. Not enforced.
