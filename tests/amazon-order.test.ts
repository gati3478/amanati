// Offline tests for amazon-order.ts, on invented orders in the shape of amazon.com's order details page.

import { describe, expect, test } from "bun:test";
import { parseOrder as parseOn } from "../plugin/skills/amanati/scripts/amazon/amazon-pages.ts";
import { itemLines, orderOrWarning, toOrder } from "../plugin/skills/amanati/scripts/amazon/amazon-order.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";

// Most pages here are amazon.com's.
const parseOrder = (text: string, host = "amazon.com") => parseOn(text, host);
const fixture = (name: string): Promise<string> => Bun.file(new URL(`./fixtures/${name}.txt`, import.meta.url)).text();

const TWO_SHIPMENTS = await fixture("amazon-order-two-shipments");
const UNSHIPPED = await fixture("amazon-order-unshipped");
// A delivered order's page, in the shape amazon.com printed on 17-11-2026: a return window under
// "Sold by", a delivery note under the status.
const DELIVERED = await fixture("amazon-order-delivered");
// Two items in one box, the first ×2 under its badge, its title followed by zero-width spaces.
const QUANTITY = await fixture("amazon-order-quantity");

const refuses = (fn: () => unknown, msg: RegExp) => expect(fn).toThrow(msg);

describe("toOrder: the Order model from the page", () => {
  // Claude adds categoryId and description; the rest is the page's.
  const filed = (o: ReturnType<typeof toOrder>["order"]) =>
    parseSpec({
      invoice: "/x/a.pdf",
      orders: [{ ...o, lines: o.lines.map((l) => ({ ...l, categoryId: 3, description: "x" })) }],
    }).orders[0]!;

  test("the order's lines and totals pass parseSpec unchanged", () => {
    const { order, unresolved } = toOrder("amazon.com", parseOrder(TWO_SHIPMENTS));
    expect(unresolved).toEqual([]);
    expect(order).toMatchObject({
      shop: "amazon.com",
      orderId: "111-0000000-0000001",
      currency: "USD",
      shipping: 0,
      tax: 2.85,
      total: 1050.33,
    });
    expect(order.lines.map((l) => [l.line, l.title, l.qty, l.price])).toEqual([
      [1, "Stainless Steel Water Bottle, 24 oz, Blue", 1, 1024.99],
      [2, "Dotted Paperback Notebook", 1, 12.5],
      [3, "USB-C Cable, 2-Pack, 6 ft", 1, 9.99],
    ]);
    expect(filed(order).total).toBe(105033);
  });

  test("a delivered order reads past its return window and delivery note", () => {
    const { order, unresolved } = toOrder("amazon.com", parseOrder(DELIVERED));
    expect(unresolved).toEqual([]);
    expect(order.lines.map((l) => [l.title, l.qty, l.price])).toEqual([["Ceramic Plant Pot, 6 inch", 1, 18]]);
  });

  // amazon.com prints a quantity above 1 as a bare number above the title (the image's badge) and
  // the unit price under it (order page read 17-11-2026).
  test("a quantity badge is the line's qty; its price is unit × qty", () => {
    const { order } = toOrder("amazon.com", parseOrder(QUANTITY));
    expect(order.lines).toEqual([
      { line: 1, title: "Polishing Cloth", qty: 2, price: 18 },
      { line: 2, title: "Desk Lamp Bulb", qty: 1, price: 5 },
    ]);
    expect(filed(order).total).toBe(2300);
  });

  test("a quantity on a later item of the same shipment", () => {
    const later = QUANTITY.replace("2\nPolishing", "Polishing")
      .replace("Desk Lamp Bulb", "3\nDesk Lamp Bulb")
      .replace(/\$23\.00/g, "$33.00");
    expect(parseOrder(later).items.map((i) => [i.title, i.qty, i.priceCents, i.shipmentIndex])).toEqual([
      ["Polishing Cloth", 1, 900, 0],
      ["Desk Lamp Bulb", 3, 500, 0],
    ]);
  });

  test("a word joiner or soft hyphen after a title is dropped too", () => {
    const joined = QUANTITY.replace(/\u200B+/, "\u2060\u00AD");
    expect(parseOrder(joined).items[0]!.title).toBe("Polishing Cloth");
  });

  // Review 17-11-2026, M5: the summary showed $9.00 beside a subtotal holding $18.00.
  test("an item's summary line shows its line number, line total and quantity", () => {
    expect(itemLines(parseOrder(QUANTITY).items, 0)).toEqual([
      "  /1      18.00  Polishing Cloth ×2 at 9.00 (sold by Example Store)",
      "  /2       5.00  Desk Lamp Bulb (sold by Example Store)",
    ]);
  });

  test("the summary lists a shipment's own items, each under its number in the whole order", () => {
    const { items } = parseOrder(TWO_SHIPMENTS);
    const numbers = (shipment: number) => itemLines(items, shipment).map((l) => l.trim().split(" ")[0]);
    expect(numbers(0)).toEqual(["/1", "/3"]);
    expect(numbers(1)).toEqual(["/2"]);
  });

  test("a numeric title with no badge stays a title", () => {
    const numeric = DELIVERED.replace("Ceramic Plant Pot, 6 inch", "1984");
    expect(parseOrder(numeric).items.map((i) => [i.title, i.qty])).toEqual([["1984", 1]]);
  });

  test("a promotion is the order's discount; a gift card its credit, added back to the total", () => {
    // "Promotion applied::" as amazon.com printed it on 17-11-2026 (order 111-7654321-7654321)
    const page = UNSHIPPED.replace("Grand Total:\t$22.25", "Promotion applied::\t-$3.00\nGift Card Amount:\t-$5.00\nGrand Total:\t$14.25");
    const { order, unresolved } = toOrder("amazon.com", parseOrder(page));
    expect(unresolved).toEqual([]);
    expect(order).toMatchObject({ discount: 3, credit: 5, total: 19.25 });
    expect(filed(order).credit).toBe(500);
  });

  test("a clipped coupon is the order's discount like a promotion", () => {
    // "Your Coupon Savings:" as amazon.com printed it on 04-12-2026, between shipping and its free-shipping row
    const page = UNSHIPPED.replace("Grand Total:\t$22.25", "Your Coupon Savings:\t-$3.15\nGrand Total:\t$19.10");
    const { order, unresolved } = toOrder("amazon.com", parseOrder(page));
    expect(unresolved).toEqual([]);
    expect(order).toMatchObject({ discount: 3.15, credit: 0, total: 19.1 });
  });

  test("an unknown summary row is listed unresolved", () => {
    const page = UNSHIPPED.replace("Grand Total:\t$22.25", "Reward Points:\t-$2.00\nGrand Total:\t$20.25");
    expect(toOrder("amazon.com", parseOrder(page)).unresolved).toEqual(["Reward Points: -2.00"]);
  });

  const SHORT = UNSHIPPED.replace("$18.00\n$18.00", "$9.00\n$9.00");

  test("items that do not add up to the subtotal stop the order, not the read", () => {
    refuses(
      () => toOrder("amazon.com", parseOrder(SHORT)),
      /the items, each price × quantity, add up to 9\.00, but Item\(s\) Subtotal is 18\.00/,
    );
    // Above it by less than the tax is not VAT in the prices: amazon.com's are before tax.
    refuses(
      () => toOrder("amazon.com", parseOrder(TWO_SHIPMENTS.replace("$9.99\n$9.99", "$10.99\n$10.99"))),
      /add up to 1048\.48, but Item\(s\) Subtotal is 1047\.48/,
    );
  });

  test("parseOrder reads an order whose items miss the subtotal", () => {
    expect(parseOrder(SHORT).items).toHaveLength(1);
  });
});

// The tracking ids are worth having even when no order can be built from the page.
describe("orderOrWarning", () => {
  test("an unmapped host gives order null and names why", () => {
    const r = orderOrWarning("amazon.fr", parseOrder(UNSHIPPED));
    expect(r.order).toBeNull();
    expect(r.unresolved).toEqual([]);
    expect(r.warning).toMatch(/amazon\.fr is not mapped/);
  });

  test("items short of the subtotal give order null", () => {
    const r = orderOrWarning("amazon.com", parseOrder(UNSHIPPED.replace("$18.00\n$18.00", "$9.00\n$9.00")));
    expect(r.order).toBeNull();
    expect(r.warning).toMatch(/add up to 9\.00, but Item\(s\) Subtotal is 18\.00/);
  });

  test("rows to place by hand stay listed when no order is built", () => {
    const page = UNSHIPPED.replace("$18.00\n$18.00", "$9.00\n$9.00").replace(
      "Grand Total:\t$22.25",
      "Reward Points:\t-$2.00\nGrand Total:\t$20.25",
    );
    const r = orderOrWarning("amazon.com", parseOrder(page));
    expect(r.order).toBeNull();
    expect(r.unresolved).toEqual(["Reward Points: -2.00"]);
  });

  test("a good page gives the order and no warning", () => {
    const r = orderOrWarning("amazon.com", parseOrder(UNSHIPPED));
    expect(r.order?.orderId).toBe(parseOrder(UNSHIPPED).orderId);
    expect(r.warning).toBeNull();
  });
});
