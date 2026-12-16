// Offline tests for invoice.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { allocate, declare } from "../plugin/skills/amanati/scripts/core/invoice.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { reachesLimit } from "../plugin/skills/amanati/scripts/core/customs.ts";
import { balanced, balancedOrder, decl, declared, FIRST_USER, itemTax, L270, order, refuses, spec, type P } from "./specs.ts";

describe("allocate", () => {
  test("shares add up exactly and leftover cents go to the largest remainders", () => {
    expect(allocate(1000, [1999, 1999, 999])).toEqual([400, 400, 200]);
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]); // tie: earlier line wins
    expect(allocate(0, [5, 7])).toEqual([0, 0]);
  });

  test("never loses or invents a cent", () => {
    for (let n = 1; n <= 40; n++) {
      const weights = Array.from({ length: n }, (_, i) => 97 * (i + 1) + (i % 7) * 13);
      for (const total of [1, 99, 1001, 12345]) {
        expect(allocate(total, weights).reduce((s, x) => s + x, 0)).toBe(total);
      }
    }
  });

  test("refuses fractions and empty weights", () => {
    refuses(() => allocate(10.5, [1]), /whole cents/);
    refuses(() => allocate(10, [0, 0]), /positive weights/);
  });
});

describe("declare — real filing", () => {
  test("ScentShelf #7000000 matches a filing made by hand, 2000000, line for line", () => {
    const prices = [5.4, 5.4, 4.5, 4.5, 10.8, 6.3, 5.4, 4.5];
    const d = decl(
      spec(
        prices.map((price) => ({ price })),
        { shipping: 6, total: 52.8 },
      ),
    );
    expect(d.lines.map((l) => l.declared)).toEqual([540, 540, 450, 450, 1080, 630, 540, 450]);
    expect(d.declaredCents).toBe(4680);
  });
});

describe("declare — discounts (D)", () => {
  test("D1 percent off a line, printed already discounted; tax spread by net price", () => {
    // A 40.00 −25% printed as 30.00, B 20.00, tax 4.00 → 2.40 / 1.60
    expect(declared(balanced([{ price: 30 }, { price: 20 }], { tax: 4 }))).toEqual([3240, 2160]);
  });

  test("D2 fixed off a line; tax shares round to the cent and still sum", () => {
    // tax 3.99 over 39.99 / 15.00: 2.9016 / 1.0884 → 2.90 / 1.09
    expect(declared(balanced([{ price: 39.99 }, { price: 15 }], { tax: 3.99 }))).toEqual([4289, 1609]);
  });

  test("D3 order coupon spread in proportion", () => {
    // −10.00 over 19.99/19.99/9.99: floors 4.00/4.00/1.99, leftover cent to the largest remainder
    expect(declared(balanced([{ price: 19.99 }, { price: 19.99 }, { price: 9.99 }], { discount: 10 }))).toEqual([1599, 1599, 799]);
  });

  test("D4 buy-one-get-one folds into one line; a $0 line is refused with the fold advice", () => {
    expect(declared(balanced([{ price: 12, qty: 2 }], {}))).toEqual([1200]);
    refuses(() => decl(balanced([{ price: 12 }, { price: 0 }], {})), /refuses \$0 lines; fold/);
  });

  test("D8 a store discount larger than its line is re-spread over the order", () => {
    // A 8.00, B 30.00, −10.00 → 2.11 / 7.89
    expect(declared(balanced([{ price: 8 }, { price: 30 }], { discount: 10 }))).toEqual([589, 2211]);
  });

  test("D9 coupon after tax: the tax as printed is what is declared", () => {
    // A 60, B 40, −20 on the order, tax 8.00 printed on the pre-discount amount
    const d = decl(balanced([{ price: 60 }, { price: 40 }], { discount: 20, tax: 8 }));
    expect(d.declaredCents).toBe(8800);
  });

  test("D10 shipping promotions never reach the items", () => {
    // items 45.00, shipping 5.99 − free-shipping promo printed as shipping 0.00, tax 3.60
    expect(decl(balanced([{ price: 45 }], { tax: 3.6 })).declaredCents).toBe(4860);
  });

  test("D11 eBay best offer with taxed shipping: only the items' share of tax", () => {
    // 102.50 + ship 12.00, tax 9.16 on 114.50 → items' share 9.16 × 102.50 / 114.50 = 8.20
    const d = decl(balanced([{ price: 102.5 }], { shipping: 12, tax: 9.16, shippingTaxed: true }));
    expect(itemTax(d)).toBe(820);
    expect(d.declaredCents).toBe(11070);
    expect(reachesLimit(d.declaredCents, "USD", L270)).toBe(false); // 298.89 GEL; all tax would be 301.48
    expect(reachesLimit(11166, "USD", L270)).toBe(true);
  });

  // A British order: 44.99 with its VAT inside, postage 3.32 + its VAT 0.67. Only the postage's
  // VAT is outside the prices, so none of the order's `tax` is the items'.
  test("prices that include tax: the tax row is the postage's, and none of it is declared", () => {
    const d = decl(balanced([{ price: 44.99 }], { shipping: 3.32, tax: 0.67, pricesIncludeTax: true }));
    expect([itemTax(d), d.declaredCents]).toEqual([0, 4499]);
    // A discount and a credit still come off the items.
    expect(
      decl(balanced([{ price: 40 }, { price: 10 }], { discount: 5, credit: 9, shipping: 3.32, tax: 0.67, pricesIncludeTax: true }))
        .declaredCents,
    ).toBe(3600);
    refuses(
      () => decl(balanced([{ price: 44.99 }], { shipping: 3.32, tax: 0.67, pricesIncludeTax: true, shippingTaxed: true })),
      /orders\[0\]: pricesIncludeTax and shippingTaxed both: with tax inside the prices, the tax row is the shipping's already/,
    );
    // The tax outside the prices is the postage's: without postage there is none to leave out.
    refuses(
      () => decl(balanced([{ price: 44.99 }], { tax: 0.67, pricesIncludeTax: true })),
      /orders\[0\]: pricesIncludeTax with tax 0.67 and no shipping: with tax inside the prices only the shipping's is outside them/,
    );
    // One shop prints its prices one way: two orders of a box that disagree are a slip.
    const two = (flag: boolean) => ({
      ...balanced([{ price: 44.99 }], {}),
      orders: [
        balancedOrder([{ price: 44.99 }], { shipping: 3.32, tax: 0.67, pricesIncludeTax: true }, "1"),
        balancedOrder([{ price: 20 }], { shipping: 3.32, tax: 0.67, pricesIncludeTax: flag }, "2"),
      ],
    });
    expect(decl(two(true)).declaredCents).toBe(6499);
    refuses(() => decl(two(false)), /the orders disagree on pricesIncludeTax: one shop prints its prices one way/);
    refuses(
      () =>
        decl({ ...balanced([{ price: 44.99 }], {}), orders: [{ ...balanced([{ price: 44.99 }], {}).orders[0], pricesIncludeTax: "yes" }] }),
      /orders\[0\]: pricesIncludeTax must be true or false/,
    );
  });

  test("D12 Subscribe & Save and a clipped coupon, printed per line", () => {
    // A 24.99 −15% −2.00 = 19.24, B 12.49, tax 1.90 → 1.15 / 0.75
    expect(declared(balanced([{ price: 19.24 }, { price: 12.49 }], { tax: 1.9 }))).toEqual([2039, 1324]);
  });

  test("D13 one order in two parcels: order-level amounts spread over the whole order", () => {
    const products = [{ price: 60 }, { price: 30 }, { price: 10 }];
    const money = { discount: 10, tax: 7.2 };
    const first = decl(
      balanced(
        products.map((p, i) => ({ ...p, otherParcel: i > 0 })),
        money,
      ),
    );
    const second = decl(
      balanced(
        products.map((p, i) => ({ ...p, otherParcel: i === 0 })),
        money,
      ),
    );
    expect(first.declaredCents).toBe(5832);
    expect(second.declaredCents).toBe(2916 + 972);
    expect(first.declaredCents + second.declaredCents).toBe(9720);
    refuses(() => decl(balanced([{ price: 5, otherParcel: true }], {})), /nothing in this parcel/);
  });

  test("D14 several orders in one box: each order's discount stays on its own lines", () => {
    // Boxette 5000000 (17-11-2026): the ornament order's $3.75 promotion over its $91.94, two of
    // its lines in 4000000; the AirPods order had no discount and must stay at its printed price.
    const ornamentLines: P[] = [
      { price: 27.99, otherParcel: true },
      { price: 16.98, otherParcel: true },
      { price: 19.99 },
      { price: 16.99 },
      { price: 9.99 },
    ];
    const ornaments = balancedOrder(ornamentLines, { discount: 3.75 }, "A");
    const airpods = balancedOrder([{ price: 179.99 }], { shipping: 10.18 }, "B");
    const box = { trackCode: null, invoice: null, orders: [ornaments, airpods] };

    const d = decl(box);
    expect(d.lines.map((l) => (l.otherParcel ? null : l.declared))).toEqual([null, null, 1917, 1630, 958, 17999]);
    expect(d.lines.map((l) => l.index)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(d.declaredCents).toBe(1917 + 1630 + 958 + 17999);
    // the other box's spec, one order, gets the rest of the same promotion: 4000000's $43.14
    const flipped = balancedOrder(
      ornamentLines.map((l) => ({ ...l, otherParcel: !l.otherParcel })),
      { discount: 3.75 },
      "A",
    );
    expect(decl({ trackCode: null, invoice: null, orders: [flipped] }).declaredCents).toBe(4314);
  });

  test("D14b an orders spec checks each order on its own and keeps money inside the orders", () => {
    const one = order([{ price: 10 }], { total: 10 });
    const box = (orders: unknown, extra: Record<string, unknown> = {}) => ({ invoice: null, orders, ...extra });
    refuses(() => decl(box([one, { ...one, orderId: "2", total: 11 }])), /orders\[1\]: lines 10\.00 .* invoice total is 11\.00/);
    refuses(() => decl(box([one], { tax: 0 })), /tax goes inside each order/);
    refuses(() => decl(box([])), /orders must be a non-empty list/);
    refuses(() => decl(box([{ ...one, trackCode: "X" }])), /orders\[0\]: unknown field\(s\) trackCode/);
    refuses(
      () => decl(box([{ ...one, lines: [{ ...one.lines[0], categoryId: 999 }] }])),
      /orders\[0\]\.lines\[0\]: unknown categoryId 999/,
    );
    expect(decl(box([one, { ...one, orderId: "2" }])).declaredCents).toBe(2000);
  });

  test("a non-USD order is refused for Boxette", () => {
    refuses(() => decl(spec([{ price: 10 }], { total: 10, currency: "EUR" })), /EUR.*USD/);
  });

  test("paid is the printed line less its discount share", () => {
    const d = decl(balanced([{ price: 19.99 }, { price: 19.99 }, { price: 9.99 }], { discount: 10 }));
    expect(d.lines.map((l) => l.paid)).toEqual(d.lines.map((l) => l.printed - l.discount));
    expect(d.lines.map((l) => l.paid)).toEqual([1599, 1599, 799]);
  });

  test("D7 gift card or store credit lowers the declared value (ruled 16-11-2026)", () => {
    // items 60.00, tax 4.80, gift card 25.00 → card charged 39.80
    expect(decl(balanced([{ price: 60 }], { tax: 4.8, credit: 25 })).declaredCents).toBe(3980);
    // two lines: credit spread in proportion to the taxed lines
    expect(declared(balanced([{ price: 30 }, { price: 10 }], { credit: 10 }))).toEqual([2250, 750]);
    refuses(() => decl(balanced([{ price: 20 }], { credit: 20 })), /nothing left to declare/);
  });

  test("a discount that eats the whole order is refused", () => {
    refuses(() => decl(balanced([{ price: 10 }], { discount: 10 })), /leaves nothing/);
  });
});

describe("declare — transcription checks (V)", () => {
  test("V1 many lines: tax spread to the cent", () => {
    const d = decl(
      balanced(
        Array.from({ length: 16 }, () => ({ price: 4.25 })),
        { tax: 6.04 },
      ),
    );
    expect(d.declaredCents).toBe(7404);
    expect(d.lines.filter((l) => l.declared === 463)).toHaveLength(12);
    expect(d.lines.filter((l) => l.declared === 462)).toHaveLength(4);
  });

  test("V2 a unit price typed where the line total belongs fails the invoice total", () => {
    refuses(() => decl(spec([{ price: 5, qty: 3 }], { total: 15 })), /invoice total is 15.00/);
  });

  test("V5 tax left out of the spec fails the invoice total", () => {
    refuses(() => decl(spec([{ price: 90 }], { tax: 0, total: 97.2 })), /invoice total/);
  });

  test("V6 negative amounts, fractional quantity and string numbers are refused", () => {
    refuses(() => decl(spec([{ price: 110 }], { tax: -10, total: 100 })), /≥ 0/);
    refuses(() => decl(balanced([{ price: 10, qty: 1.5 }], {})), /whole number/);
    refuses(() => decl(spec([{ price: "10.00" as unknown as number }], { total: 10 })), /must be a number/);
  });
});

describe("declare — input robustness (R)", () => {
  test("R1 unknown fields are refused, so a typo can't silently drop a value", () => {
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), subtotalUsd: 10 }), /unknown spec field\(s\) subtotalUsd/);
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), taxUSD: 1 }), /taxUSD/);
    refuses(() => decl(balanced([], {})), /non-empty/);
  });

  test("R1b shipTo is carried as printed, or refused when it is not a list of lines", () => {
    const lines = ["Alex Example", "100 Test Street", "Suite QX4521"];
    expect(decl({ ...balanced([{ price: 10 }], {}), shipTo: lines }).shipTo).toEqual(lines);
    expect(decl(balanced([{ price: 10 }], {})).shipTo).toBeNull();
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), shipTo: "100 Test Street" }), /shipTo must be/);
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), shipTo: [] }), /shipTo must be/);
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), shipTo: ["Alex", " "] }), /shipTo must be/);
  });

  test("R2 unknown category", () => {
    refuses(() => decl(balanced([{ price: 10, categoryId: 999 }], {})), /unknown categoryId 999/);
  });

  test("R3 English description warns, empty or over 255 characters is refused", () => {
    expect(decl(balanced([{ price: 10, description: "perfume" }], {})).warnings[0]).toMatch(/not Georgian/);
    refuses(() => decl(balanced([{ price: 10, description: " " }], {})), /empty/);
    refuses(() => decl(balanced([{ price: 10, description: "ა".repeat(256) }], {})), /over 255/);
  });

  test("R4 invoice type; null only means keep the stored one", () => {
    refuses(() => decl({ ...balanced([{ price: 10 }], {}), invoice: "/x/a.heic" }), /not \.heic/);
    expect(() => decl({ ...balanced([{ price: 10 }], {}), invoice: "/x/A.PDF" })).not.toThrow();
    expect(() => decl({ ...balanced([{ price: 10 }], {}), invoice: null })).not.toThrow();
  });
});

describe("the neutral allocation", () => {
  test("lines with no category and no description allocate: what a forwarder that reads the invoice itself needs", () => {
    const raw = {
      invoice: null,
      orders: [
        {
          shop: "x.com",
          orderId: "1",
          currency: "USD",
          tax: 1,
          shipping: 0,
          total: 31,
          lines: [
            { title: "a", qty: 1, price: 10 },
            { title: "b", qty: 1, price: 20 },
          ],
        },
      ],
    };
    const d = declare(parseSpec(raw), "USD", FIRST_USER);
    expect(d.lines.map((l) => l.declared)).toEqual([1033, 2067]);
    expect(d.lines.map((l) => [l.categoryId, l.description])).toEqual([
      [null, null],
      [null, null],
    ]);
  });
});

describe("the profile's [declare]", () => {
  const SHIPPING = { shipping: true, giftCards: false };
  const GIFT_CARDS = { shipping: false, giftCards: true };

  test("shipping declared: postage spreads over the lines by what each paid, and all of the tax is declared", () => {
    // 30 / 10, tax 4.00, postage 8.00: tax 3.00 / 1.00, postage 6.00 / 2.00
    const d = decl(balanced([{ price: 30 }, { price: 10 }], { tax: 4, shipping: 8 }), SHIPPING);
    expect(d.lines.map((l) => [l.tax, l.shipping, l.declared])).toEqual([
      [300, 600, 3900],
      [100, 200, 1300],
    ]);
    expect(d.declaredCents).toBe(5200);
  });

  test("shipping declared: tax on the postage is declared too", () => {
    // 30 / 10, postage 12.00, tax 5.20 on both: all 5.20 declared, 3.90 / 1.30
    const d = decl(balanced([{ price: 30 }, { price: 10 }], { tax: 5.2, shipping: 12, shippingTaxed: true }), SHIPPING);
    expect(d.lines.map((l) => l.declared)).toEqual([4290, 1430]);
  });

  test("shipping declared: where the prices hold their VAT, the tax row is the postage's, and declared with it", () => {
    const d = decl(balanced([{ price: 20 }, { price: 10 }], { tax: 0.6, shipping: 3, pricesIncludeTax: true }), SHIPPING);
    expect(d.lines.map((l) => l.declared)).toEqual([2240, 1120]);
  });

  test("shipping declared: credit as large as the items is no refusal while postage is left to declare", () => {
    // 30 / 10, postage 8.00, a 40.00 card: 36 / 12 before it, 6.00 / 2.00 after
    expect(decl(balanced([{ price: 30 }, { price: 10 }], { shipping: 8, credit: 40 }), SHIPPING).lines.map((l) => l.declared)).toEqual([
      600, 200,
    ]);
    refuses(
      () => decl(balanced([{ price: 30 }, { price: 10 }], { shipping: 8, credit: 48 }), SHIPPING),
      /credit 48\.00 covers all of the items' and postage's 48\.00/,
    );
  });

  test("shipping left out: each line's shipping is 0", () => {
    expect(decl(balanced([{ price: 30 }, { price: 10 }], { tax: 4, shipping: 8 })).lines.map((l) => l.shipping)).toEqual([0, 0]);
  });

  test("gift cards declared: nothing comes off for credit, and a credit that paid for everything is no refusal", () => {
    expect(decl(balanced([{ price: 30 }, { price: 10 }], { credit: 10 }), GIFT_CARDS).lines.map((l) => [l.credit, l.declared])).toEqual([
      [0, 3000],
      [0, 1000],
    ]);
    expect(decl(balanced([{ price: 30 }, { price: 10 }], { credit: 40 }), GIFT_CARDS).declaredCents).toBe(4000);
    refuses(() => decl(balanced([{ price: 30 }, { price: 10 }], { credit: 40 })), /credit 40\.00 covers all/);
  });
});

test("a negative line as printed is refused before anything is allocated, saying where a refund goes", () => {
  const raw = {
    invoice: null,
    orders: [
      {
        shop: "x.com",
        orderId: "1",
        currency: "USD",
        tax: 0,
        shipping: 0,
        total: 15,
        lines: [
          { title: "a", qty: 1, price: -5 },
          { title: "b", qty: 1, price: 20 },
        ],
      },
    ],
  };
  expect(() => declare(parseSpec(raw), "USD", FIRST_USER)).toThrow(
    "orders[0].lines[0]: price -5.00 is below 0 as printed; a refund or a credit goes in `credit`",
  );
});
