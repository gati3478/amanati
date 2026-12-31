// Offline tests for order.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { formatMinor, toMinor } from "../plugin/skills/amanati/scripts/core/money.ts";
import { atAnotherSite, KEY, lineKey, parseKey, parseSpec, SpecError } from "../plugin/skills/amanati/scripts/core/order.ts";
import { hasWordRun, shopHost } from "../plugin/skills/amanati/scripts/core/shop.ts";
import { balanced, order, spec } from "./specs.ts";
import { refuses } from "./specs.ts";

describe("toMinor (V3, X3)", () => {
  test("two-decimal numbers convert exactly", () => {
    expect(toMinor(87.2, "x")).toBe(8720);
    expect(toMinor(0.29, "x")).toBe(29); // 0.29 * 100 = 28.999999999999996
    expect(toMinor(1234.56, "x")).toBe(123456);
  });

  test("more than 2 decimals, strings and NaN are refused, not coerced", () => {
    refuses(() => toMinor(10.004, "p"), /more than 2 decimals/);
    refuses(() => toMinor(1.005, "p"), /more than 2 decimals/);
    refuses(() => toMinor("87.20", "p"), /must be a number/);
    refuses(() => toMinor(Number.NaN, "p"), /must be a number/);
  });
});

// One matcher for mail senders and an add-on's row names: a brand is whole words, alone or run together.
test("hasWordRun: whole words alone or run together, never inside a word", () => {
  expect(hasWordRun("Bear Threads Drop", "bearthreads")).toBe(true);
  expect(hasWordRun("orders@moma.org MoMA Design Store", "moma")).toBe(true);
  expect(hasWordRun("Pink Hoodie", "ink")).toBe(false);
  expect(hasWordRun("Pineapple Store", "apple")).toBe(false);
  expect(hasWordRun("Bear Threadsness", "bearthreads")).toBe(false);
});

describe("shopHost (C7)", () => {
  test("one store however it is written", () => {
    for (const s of ["amazon.com", "Amazon.com/", "www.amazon.com", "https://www.amazon.com/gp/your-orders", " amazon.com "]) {
      expect(shopHost(s)).toBe("amazon.com");
    }

    expect(shopHost("store.newyorker.com/")).toBe("store.newyorker.com");
  });
});

describe("the Order model", () => {
  test("two shops in one spec are refused, naming both", () => {
    const raw = {
      invoice: null,
      orders: [order([{ price: 10 }], { total: 10 }), { ...order([{ price: 10 }], { total: 10 }, "2"), shop: "other.example" }],
    };
    expect(() => parseSpec(raw)).toThrow(/shop\.example\.com.*other\.example/);
  });

  test("line defaults to position and must be distinct", () => {
    expect(parseSpec(balanced([{ price: 1 }, { price: 2 }], {})).orders[0]!.lines.map((l) => l.line)).toEqual([1, 2]);
    expect(
      parseSpec(
        balanced(
          [
            { price: 1, line: 3 },
            { price: 2, line: 5 },
          ],
          {},
        ),
      ).orders[0]!.lines.map((l) => l.line),
    ).toEqual([3, 5]);
    expect(() =>
      parseSpec(
        balanced(
          [
            { price: 1, line: 2 },
            { price: 2, line: 2 },
          ],
          {},
        ),
      ),
    ).toThrow(/line 2 twice/);
    expect(() => parseSpec(balanced([{ price: 1, line: 0 }], {}))).toThrow(/line must be a whole number ≥ 1/);
  });

  test("the sum check runs per order", () => {
    expect(() => parseSpec(spec([{ price: 5, qty: 3 }], { total: 15 }))).toThrow(/invoice total is 15\.00/);
    expect(() => parseSpec(spec([{ price: 90 }], { tax: 0, total: 97.2 }))).toThrow(/invoice total/);
  });

  test("money is read as printed into minor units", () => {
    const o = parseSpec(spec([{ price: 19.99 }], { tax: 1.6, shipping: 5, total: 26.59 })).orders[0]!;
    expect([o.lines[0]!.price, o.tax, o.shipping, o.discount, o.credit, o.total]).toEqual([1999, 160, 500, 0, 0, 2659]);
  });

  test("orderIds are unique within a spec", () => {
    const one = order([{ price: 10 }], { total: 10 });
    expect(() => parseSpec({ invoice: null, orders: [one, one] })).toThrow(/order 1 twice/);
  });

  test("currency must be USD, EUR or GBP", () => {
    expect(() => parseSpec(spec([{ price: 10 }], { total: 10, currency: "JPY" }))).toThrow(/currency must be USD, EUR or GBP/);
    expect(parseSpec(spec([{ price: 10 }], { total: 10, currency: "GBP" })).orders[0]!.currency).toBe("GBP");
  });

  test("a title and an orderId are required", () => {
    expect(() => parseSpec(spec([{ price: 10, title: " " }], { total: 10 }))).toThrow(/title is empty/);
    expect(() => parseSpec({ invoice: null, orders: [{ ...order([{ price: 10 }], { total: 10 }), orderId: "" }] })).toThrow(/orderId/);
  });

  // The order key is three space-separated parts with no * or ?; a part the key cannot carry
  // would be refused later by ledger-add.
  test("an orderId or shop the key cannot carry is refused", () => {
    const one = order([{ price: 10 }], { total: 10 });
    for (const orderId of ["TLP 135822", "A*1", "A?1", "A#1", "A/1"]) {
      expect(() => parseSpec({ invoice: null, orders: [{ ...one, orderId }] })).toThrow(/orderId/);
    }
    expect(() => parseSpec({ invoice: null, orders: [{ ...one, shop: "a b.com" }] })).toThrow(/shop/);
  });

  // A relay's key would name every shop behind it, and status would fold their orders as this one.
  test("a mail relay is not a shop: the spec names the shop's own site", () => {
    const one = order([{ price: 10 }], { total: 10 });
    for (const shop of ["t.shopifyemail.com", "squarespace.info", "getpurpledot.com"]) {
      expect(() => parseSpec({ invoice: null, orders: [{ ...one, shop }] })).toThrow(
        `${shop} sends mail for many shops: name the shop's own site`,
      );
    }
  });

  test("KEY captures the orderId", () => {
    expect(KEY.exec("mapprints.com #MPR-0000001 /2")?.[1]).toBe("MPR-0000001");
  });

  test("KEY takes every key lineKey writes and refuses the rest", () => {
    expect(KEY.test("scentshelf.com #7000000 /3")).toBe(true);
    expect(KEY.test("mapprints.com #MPR-0000001 /1")).toBe(true);
    for (const bad of ["a.com 1", "a.com #1 2 /1", "a.com #1 /0", "a.com #A*1 /1", "a b.com #1 /1"]) {
      expect(KEY.test(bad)).toBe(false);
    }
  });

  test("lineKey", () => {
    const o = parseSpec({
      invoice: null,
      orders: [{ ...order([{ price: 1 }, { price: 1 }, { price: 1 }], { total: 3 }, "7000000"), shop: "www.ScentShelf.com" }],
    }).orders[0]!;
    expect(lineKey(o, o.lines[2]!)).toBe("scentshelf.com #7000000 /3");
  });

  test("malformed specs fail with SpecError, never a TypeError", () => {
    const one = order([{ price: 10 }], { total: 10 });
    for (const raw of [
      {},
      null,
      [],
      { invoice: null, orders: [{ ...one, shop: 5 }] },
      { invoice: null, orders: [{ ...one, lines: [null] }] },
      { invoice: null, orders: [null] },
    ]) {
      expect(() => parseSpec(raw)).toThrow(SpecError);
    }
  });
});

describe("parseKey", () => {
  test("an order key into its host, order id, order and line", () => {
    expect(parseKey("amazon.com #111-1 /3")).toEqual({ host: "amazon.com", orderId: "111-1", order: "amazon.com #111-1", line: 3 });
    expect(parseKey("x.com #AB:12 /1")?.orderId).toBe("AB:12");
  });

  test("anything not shaped shop #order /line is null", () => {
    expect(parseKey("bad")).toBeNull();
    expect(parseKey("a.com #1 /0")).toBeNull();
  });
});

describe("atAnotherSite", () => {
  const at = (a: string, b: string): boolean => atAnotherSite(parseKey(`${a} /1`)!, parseKey(`${b} /2`)!);

  test("one number at two sites of one shop, whichever line", () => {
    expect(at("shop.com #1", "shop.eu #1")).toBe(true);
    expect(at("amazon.com #111-1", "amazon.co.uk #111-1")).toBe(true);
    expect(at("moma.org #1", "store.moma.org #1")).toBe(true);
  });

  test("not one site, another shop, or another number", () => {
    expect(at("shop.com #1", "shop.com #1")).toBe(false);
    expect(at("shop.com #1", "shopper.com #1")).toBe(false);
    expect(at("shop.com #1", "shop.eu #11")).toBe(false);
  });
});

describe("formatMinor", () => {
  test("negatives keep their sign and two decimals", () => {
    expect(formatMinor(-150)).toBe("-1.50");
    expect(formatMinor(-5)).toBe("-0.05");
    expect(formatMinor(123456)).toBe("1234.56");
  });
});
