// Offline tests for amazon-pages.ts. The fixtures are invented orders in the shape of
// document.body.innerText of amazon.com's order details page (16-11-2026).

import { describe, expect, test } from "bun:test";
import {
  checkHost,
  checkOrderId,
  invoiceUrl,
  moneyCents,
  OrderError,
  orderUrl,
  parseOrder as parseOn,
  readTrackPage,
  withTracking,
} from "../plugin/skills/amanati/scripts/amazon/amazon-pages.ts";
import { orderOrWarning, toOrder } from "../plugin/skills/amanati/scripts/amazon/amazon-order.ts";
import { clickExpression } from "../plugin/skills/amanati/scripts/amazon/amazon-signin.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";

// Most pages here are amazon.com's.
const parseOrder = (text: string, host = "amazon.com") => parseOn(text, host);
const fixture = (name: string): Promise<string> => Bun.file(new URL(`./fixtures/${name}.txt`, import.meta.url)).text();

const TWO_SHIPMENTS = await fixture("amazon-order-two-shipments");
const UNSHIPPED = await fixture("amazon-order-unshipped");

const GB_DELIVERED = await fixture("amazon-gb-order-delivered");
const GB_PROMOTION = await fixture("amazon-gb-order-promotion");
const GB_OTHER_RATE = await fixture("amazon-gb-order-other-rate");
const GB_FIVE = await fixture("amazon-gb-order-five-items");

const refuses = (fn: () => unknown, msg: RegExp) => expect(fn).toThrow(msg);

describe("parseOrder", () => {
  // Seen 20-11-2026 on an amazon.com order with one item still to ship: the reader stopped at the
  // line as a status it did not know.
  test("'Change Payment Method' under a shipment not yet charged is an action, not a status", () => {
    const unpaid = TWO_SHIPMENTS.replace("Cancel items\n", "Cancel items\nChange Payment Method\n");
    expect(unpaid).not.toBe(TWO_SHIPMENTS);
    expect(parseOrder(unpaid)).toEqual(parseOrder(TWO_SHIPMENTS));
  });

  // Seen 04-12-2026 on a delivered amazon.com order of two items in one box: each item carries its own
  // "Return or replace items" under "Buy it again", so an action stands between two items of one shipment.
  test("an item's own 'Return or replace items' between two items keeps them in one shipment", () => {
    const perItem = TWO_SHIPMENTS.replace("$1,024.99\nBuy it again\n", "$1,024.99\nBuy it again\nReturn or replace items\n");
    expect(perItem).not.toBe(TWO_SHIPMENTS);
    expect(parseOrder(perItem)).toEqual(parseOrder(TWO_SHIPMENTS));
  });

  test("an action other than an item's own between two items still stops the run", () => {
    const shipmentAction = TWO_SHIPMENTS.replace("$1,024.99\nBuy it again\n", "$1,024.99\nBuy it again\nTrack package\n");
    refuses(() => parseOrder(shipmentAction), /after the previous shipment's actions, found null/);
  });

  test("two shipments with free shipping: header, address, totals, items, track links", () => {
    const o = parseOrder(TWO_SHIPMENTS);

    expect(o.orderId).toBe("111-0000000-0000001");
    expect(o.orderDate).toBe("2026-03-03");
    expect(o.shipTo).toEqual(["Alex Example", "100 Test Street", "Suite QX4521", "SPRINGFIELD, OR 97477", "United States"]);
    expect(o.totals).toEqual({ items: 104748, shipping: 699, shippingDiscount: 699, tax: 285, grandTotal: 105033, refund: 0, other: [] });
    expect(o.items).toEqual([
      { title: "Stainless Steel Water Bottle, 24 oz, Blue", soldBy: "Example Goods LLC", priceCents: 102499, qty: 1, shipmentIndex: 0 },
      { title: "Dotted Paperback Notebook", soldBy: "Example Goods LLC", priceCents: 1250, qty: 1, shipmentIndex: 1 },
      { title: "USB-C Cable, 2-Pack, 6 ft", soldBy: "Cable Corner", priceCents: 999, qty: 1, shipmentIndex: 0 },
    ]);
    expect(o.shipments).toEqual([
      { status: "Arriving tomorrow", hasTrackLink: true },
      { status: "Delivered March 5", hasTrackLink: true },
    ]);
  });

  test("the recommendations after the order are cut off", () => {
    expect(parseOrder(TWO_SHIPMENTS).items.map((i) => i.soldBy)).not.toContain("Lamp Depot");
  });

  // Seen 19-11-2026: before it ships, the address carries a link to change it.
  test('an unshipped order\'s "Change shipping address" link is not a line of its address', () => {
    const linked = UNSHIPPED.replace("Payment method", "Change shipping address\nPayment method");
    expect(linked).not.toBe(UNSHIPPED);
    expect(parseOrder(linked).shipTo).toEqual(parseOrder(UNSHIPPED).shipTo);
  });

  test("an unshipped order has no track link; label and amount may share a line", () => {
    const o = parseOrder(UNSHIPPED);

    expect(o.orderId).toBe("222-0000000-0000002");
    expect(o.orderDate).toBe("2026-11-12");
    expect(o.shipTo).toHaveLength(4);
    expect(o.totals).toEqual({ items: 1800, shipping: 425, shippingDiscount: 0, tax: 0, grandTotal: 2225, refund: 0, other: [] });
    expect(o.shipments).toEqual([{ status: "Not yet shipped", hasTrackLink: false }]);
  });

  test("a summary row without a name of its own is kept, signed, and counted toward the total", () => {
    const o = parseOrder(UNSHIPPED.replace("Grand Total:\t$22.25", "Gift Card Amount:\t-$5.00\nGrand Total:\t$17.25"));

    expect(o.totals.other).toEqual([{ label: "Gift Card Amount:", cents: -500 }]);
    expect(o.totals.grandTotal).toBe(1725);
  });

  test("a missing marker is named", () => {
    refuses(() => parseOrder(UNSHIPPED.replace("Ship to", "Deliver to")), /no "Ship to" or "Dispatch to" line/);
    refuses(() => parseOrder(UNSHIPPED.replace("Payment method", "Paid with")), /no "Payment method" line after "Ship to"/);
    refuses(() => parseOrder(UNSHIPPED.replace("Order Summary", "Summary")), /no "Order Summary" line/);
    refuses(() => parseOrder(UNSHIPPED.replace("Order # 222", "Order 222")), /no "Order # <id>"/);
    refuses(() => parseOrder(UNSHIPPED.replace("November 12, 2026", "12.11.2026")), /no "Order placed/);
    refuses(
      () => parseOrder(UNSHIPPED.replace("Grand Total:", "Order Total:")),
      /no grandTotal row \(found: Item\(s\) Subtotal: Shipping & Handling: Total before tax: Estimated tax to be collected: Order Total:\)/,
    );
    refuses(() => parseOrder(UNSHIPPED.replace("Sold by: Green Shelf", "Seller: Green Shelf")), /no items/);
    refuses(() => parseOrder(UNSHIPPED.replace("$18.00\n$18.00", "Price unavailable")), /no price under "Ceramic Plant Pot, 6 inch"/);
  });

  test("rows that do not add up to the grand total are refused", () => {
    refuses(
      () => parseOrder(UNSHIPPED.replace("Shipping & Handling:\t$4.25", "Shipping & Handling:\t$4.35")),
      /add up to 22\.35, but its Grand Total is 22\.25/,
    );
  });

  test("a pre-order whose day moved prints 'Now expected by …': a status like any other (seen live 19-11-2026)", () => {
    expect(parseOrder(UNSHIPPED.replace("Not yet shipped", "Now expected by December 18")).shipments).toEqual([
      { status: "Now expected by December 18", hasTrackLink: false },
    ]);
  });

  test("an unknown line where a shipment status belongs stops the run", () => {
    refuses(
      () => parseOrder(UNSHIPPED.replace("Not yet shipped", "Pending verification")),
      /status above the first item, found "Pending verification"/,
    );
    refuses(
      () => parseOrder(TWO_SHIPMENTS.replace("Delivered March 5", "Handed to a neighbour")),
      /after the previous shipment's actions, found "Handed to a neighbour"/,
    );
  });

  test("every failure is an OrderError", () => {
    expect(() => parseOrder("")).toThrow(OrderError);
  });
});

// Pages of amazon.co.uk, amazon.de and amazon.es as read signed in on 19-11-2026, in the account's
// British English; ids, names, addresses, titles and sellers invented, figures and structure kept.
describe("Amazon's other sites", () => {
  const filed = (o: ReturnType<typeof toOrder>["order"]) =>
    parseSpec({
      invoice: "/x/a.pdf",
      orders: [{ ...o, lines: o.lines.map((l) => ({ ...l, categoryId: 3, description: "x" })) }],
    }).orders[0];

  test("amazon.co.uk: day before month, 'Order No.', 'Dispatch to', pounds, a recommendation's prices never read", () => {
    const page = parseOrder(GB_DELIVERED, "amazon.co.uk");
    expect(page).toEqual({
      orderId: "222-0000000-0000011",
      orderDate: "2026-04-25",
      shipTo: ["Alex Example", "1 TEST ROAD", "EXAMPLE TC / CX0000", "Dagenham, Essex RM00 0AA", "United Kingdom"],
      totals: { items: 3749, shipping: 0, shippingDiscount: 0, tax: 750, grandTotal: 4499, refund: 0, other: [] },
      items: [{ title: "Steelbook Game Bundle - Console Edition", soldBy: "Amazon.co.uk", priceCents: 4499, qty: 1, shipmentIndex: 0 }],
      shipments: [{ status: "Delivered 21 October", hasTrackLink: true }],
    });
    expect(parseOrder(GB_DELIVERED.replace("25 April", "5 April"), "amazon.co.uk").orderDate).toBe("2026-04-05");
  });

  // The price printed under a title includes VAT and the subtotal does not: the order's tax is the
  // VAT those prices do not already hold.
  test("prices that include VAT: the lines are as printed, the order's tax is only the VAT outside them", () => {
    const uk = toOrder("amazon.co.uk", parseOrder(GB_DELIVERED, "amazon.co.uk"));
    expect(uk).toEqual({
      unresolved: [],
      order: {
        shop: "amazon.co.uk",
        orderId: "222-0000000-0000011",
        currency: "GBP",
        lines: [{ line: 1, title: "Steelbook Game Bundle - Console Edition", qty: 1, price: 44.99 }],
        discount: 0,
        tax: 0,
        shipping: 0,
        credit: 0,
        total: 44.99,
        pricesIncludeTax: true,
      },
    });
    expect(filed(uk.order)).toMatchObject({ currency: "GBP", total: 4499 });

    // Postage's VAT (0.64) is outside the item's price; the promotion row sits under "Total:".
    const de = parseOrder(GB_PROMOTION, "amazon.de");
    expect(de.totals).toEqual({
      items: 6134,
      shipping: 335,
      shippingDiscount: 0,
      tax: 1229,
      grandTotal: 7299,
      refund: 0,
      other: [{ label: "Promotion Applied:", cents: -399 }],
    });
    expect(de.shipments).toEqual([{ status: "Delivered 27 August", hasTrackLink: false }]);
    // What a promotion is, the page does not say. One that equals the postage with its VAT
    // (3.35 + 0.64) is free postage: it cancels both and lowers no item (ruled 19-11-2026).
    expect(toOrder("amazon.de", de)).toEqual({
      unresolved: [],
      order: {
        shop: "amazon.de",
        orderId: de.orderId,
        currency: "EUR",
        lines: [{ line: 1, title: de.items[0]!.title, qty: 1, price: 72.99 }],
        discount: 0,
        tax: 0,
        shipping: 0,
        credit: 0,
        total: 72.99,
        pricesIncludeTax: true,
      },
    });
    expect(filed(toOrder("amazon.de", de).order)).toMatchObject({ total: 7299 });
    // Any other amount may be a discount on the items: left to place by hand, never spread unasked.
    const cent = { ...de, totals: { ...de.totals, grandTotal: 7300, other: [{ label: "Promotion Applied:", cents: -398 }] } };
    expect(toOrder("amazon.de", cent)).toMatchObject({
      unresolved: ["Promotion Applied: -3.98"],
      order: { discount: 0, tax: 0.64, shipping: 3.35, total: 73 },
    });
    refuses(() => filed(toOrder("amazon.de", cent).order), /total/);
    // Free postage needs postage: VAT outside the prices that happens to equal a promotion is not it.
    const noPostage = { ...de, totals: { ...de.totals, shipping: 0, tax: 1564, other: [{ label: "Promotion Applied:", cents: -399 }] } };
    expect(toOrder("amazon.de", noPostage).unresolved).toEqual(["Promotion Applied: -3.99"]);
    // On amazon.com a promotion is before tax like the prices, and is the order's discount.
    const us = UNSHIPPED.replace("Grand Total:\t$22.25", "Promotion Applied:\t-$3.00\nGrand Total:\t$19.25");
    expect(toOrder("amazon.com", parseOrder(us))).toMatchObject({ unresolved: [], order: { discount: 3 } });
    // Also when it happens to equal the shipping: only a VAT site's promotion can be its postage.
    const usPage = parseOrder(us);
    const equal = { ...usPage, totals: { ...usPage.totals, shipping: 300, shippingDiscount: 0, tax: 0 } };
    expect(toOrder("amazon.com", equal).order).toMatchObject({ discount: 3, shipping: 3 });
  });

  test("amazon.es to Portugal: 'VAT:', 'Total Before VAT:', a condition line, and the destination's higher rate in the order's tax", () => {
    const es = parseOrder(GB_OTHER_RATE, "amazon.es");
    expect(es.shipTo.at(-1)).toBe("Portugal");
    expect(es.items).toEqual([
      { title: "Pocket Drum Machine and Sampler, Black", soldBy: "Amazon Segunda mano", priceCents: 8562, qty: 1, shipmentIndex: 0 },
    ]);
    expect(es.shipments).toEqual([{ status: "Arriving Monday", hasTrackLink: true }]);
    // 16.83 of VAT, 14.86 of it in the printed price: 0.56 on postage and 1.41 for Portugal's rate.
    expect(toOrder("amazon.es", es)).toMatchObject({
      unresolved: ["Promotion Applied: -2.99"],
      order: { currency: "EUR", discount: 0, tax: 1.97, shipping: 2.43, total: 87.03 },
    });
    const closed = GB_OTHER_RATE.replace("Condition: Used - Mint\n", "Condition: Used - Mint\nReturn window closed on 29 October 2026\n");
    expect(parseOrder(closed, "amazon.es").items[0]!.priceCents).toBe(8562);
  });

  // Seen 20-11-2026 on a dispatched amazon.es order: the open return window is worded "Return or
  // Withdraw", and the reader stopped with "no price under".
  test("amazon.es words an open return window 'Return or Withdraw: Eligible until …'", () => {
    const open = GB_OTHER_RATE.replace("Condition: Used - Mint\n", "Return or Withdraw: Eligible until 6 February 2027\n");
    expect(open).not.toBe(GB_OTHER_RATE);
    expect(parseOrder(open, "amazon.es").items[0]!.priceCents).toBe(8562);
  });

  test("five items of one collected shipment, each closed return window skipped", () => {
    const es = parseOrder(GB_FIVE, "amazon.es");
    expect(es.shipments).toEqual([{ status: "Collected on 28 September", hasTrackLink: false }]);
    expect(es.items.map((i) => [i.priceCents, i.soldBy, i.shipmentIndex])).toEqual([
      [1599, "Example Lab", 0],
      [1190, "Example Store", 0],
      [1190, "Example Store", 0],
      [1090, "Example Store", 0],
      [890, "Example Resins", 0],
    ]);
    expect(toOrder("amazon.es", es)).toMatchObject({
      unresolved: ["Promotion Applied: -5.41"],
      order: { discount: 0, tax: 1.53, shipping: 2.44, total: 58.15 },
    });
  });

  test("a shipment's actions may end in 'Return or Replace Items' or 'Return or Withdraw', and the next status still starts a shipment", () => {
    const three = GB_FIVE.replace(
      "€8.90\n€8.90\nBuy it again\n",
      "€8.90\n€8.90\nBuy it again\nReturn or Replace Items\nDelivered 30 September\n",
    ).replace("Buy it again\nBoswellia", "Buy it again\nReturn or Withdraw\nArriving tomorrow\nBoswellia");
    const es = parseOrder(three, "amazon.es");
    expect(es.shipments.map((s) => s.status)).toEqual(["Collected on 28 September", "Delivered 30 September", "Arriving tomorrow"]);
    expect(es.items.map((i) => i.shipmentIndex)).toEqual([0, 1, 1, 2, 0]);
  });

  test("printed prices that hold less than no VAT, or more than the order's, build no order", () => {
    // A quantity of 2 read as 1: the price is the unit's, the subtotal both units'.
    const unit = orderOrWarning("amazon.de", parseOrder(GB_PROMOTION.replaceAll("€72.99\n€72.99", "€36.50\n€36.50"), "amazon.de"));
    expect(unit.order).toBeNull();
    expect(unit.warning).toBe(
      "order page: the items, each price × quantity, add up to 36.50, below the Item(s) Subtotal of 61.34 before VAT",
    );
    const over = orderOrWarning("amazon.de", parseOrder(GB_PROMOTION.replaceAll("€72.99\n€72.99", "€80.00\n€80.00"), "amazon.de"));
    expect(over.warning).toBe(
      "order page: the items, each price × quantity, add up to 80.00: 18.66 above the Item(s) Subtotal, more than the order's VAT of 12.29",
    );
    // Exactly the subtotal plus all the VAT is still an order.
    const all = GB_PROMOTION.replaceAll("€72.99\n€72.99", "€73.63\n€73.63");
    expect(toOrder("amazon.de", parseOrder(all, "amazon.de")).order.tax).toBe(0);
  });

  test("each site reads its own money only; a site not in the table is refused by name", () => {
    refuses(() => parseOrder(GB_DELIVERED, "amazon.de"), /"£37\.49" is not an amount like €12\.34/);
    refuses(() => parseOrder(GB_PROMOTION, "amazon.co.uk"), /"€61\.34" is not an amount like £12\.34/);
    refuses(() => parseOrder(UNSHIPPED, "amazon.co.uk"), /is not an amount like £12\.34/);
    refuses(
      () => parseOrder(GB_DELIVERED, "amazon.fr"),
      /amazon\.fr is not mapped: only amazon\.com, amazon\.co\.uk, amazon\.de, amazon\.es/,
    );
    refuses(() => parseOrder(GB_DELIVERED), /is not an amount like \$12\.34/);
  });

  test("what the pages did not show stays loud: an old order with no status line, an order with no address, a row named twice", () => {
    refuses(
      () => parseOrder(GB_PROMOTION.replace(/Delivered 27 August\n.*\n.*\n/, ""), "amazon.de"),
      /expected a shipment status above the first item/,
    );
    refuses(() => parseOrder(GB_PROMOTION.replace("Dispatch to", "Sent to"), "amazon.de"), /no "Ship to" or "Dispatch to" line/);
    refuses(
      () => parseOrder(GB_PROMOTION.replace(/Dispatch to\n[\s\S]*?Payment method/, "Dispatch to\nPayment method"), "amazon.de"),
      /no address between "Dispatch to" and "Payment method"/,
    );
    refuses(
      () => parseOrder(GB_PROMOTION.replace("Total before VAT:", "VAT:"), "amazon.de"),
      /"VAT:" appears twice in the Order Summary \(as "Estimated VAT:"\)/,
    );
    // A row with no field of its own is named twice too, whatever its case, even when the rows add up.
    const twice = GB_PROMOTION.replace("Grand Total:\n€72.99", "Promotion applied:\n-€1.00\nGrand Total:\n€71.99");
    refuses(() => parseOrder(twice, "amazon.de"), /"Promotion Applied:" appears twice in the Order Summary \(as "Promotion applied:"\)/);
    refuses(
      () => parseOrder(GB_PROMOTION.replace("Order placed 25 August 2026", "Order placed 25 Augst 2026"), "amazon.de"),
      /unknown month Augst/,
    );
  });
});

// Every shape here was seen on 26-12-2026 on order pages of the four sites read signed in; the orders,
// their amounts and their days are invented.
describe("what older and rarer pages print", () => {
  const status = (o: ReturnType<typeof parseOrder>, title: string) =>
    o.shipments[o.items.find((i) => i.title === title)!.shipmentIndex]!.status;

  // One order's two boxes changed places between two reads, and two items of one box did.
  test("the items come in one order, however Amazon lists the shipments and the items in them", () => {
    const [head, first, second, rest] = TWO_SHIPMENTS.split(/(?=Arriving tomorrow\n|Delivered March 5\n|Items from Your List\n)/) as [
      string,
      string,
      string,
      string,
    ];
    const [arriving, bottle, cable, actions] = first.split(/(?=Stainless Steel|USB-C Cable|Track package\n)/) as [
      string,
      string,
      string,
      string,
    ];
    const boxes = parseOrder([head, second, first, rest].join(""));
    const items = parseOrder([head, arriving, cable, bottle, actions, second, rest].join(""));

    for (const o of [boxes, items]) {
      expect(toOrder("amazon.com", o)).toEqual(toOrder("amazon.com", parseOrder(TWO_SHIPMENTS)));
      expect(status(o, "Dotted Paperback Notebook")).toBe("Delivered March 5");
      expect(status(o, "USB-C Cable, 2-Pack, 6 ft")).toBe("Arriving tomorrow");
    }
  });

  test("items of one price come by title, letter by letter, a quantity not counted into the price", () => {
    const priced = (first: string, second: string, qty = "") =>
      TWO_SHIPMENTS.replaceAll("$1,024.99", "$9.99")
        .replace("Stainless Steel Water Bottle, 24 oz, Blue", first)
        .replace("USB-C Cable, 2-Pack, 6 ft", `${qty}${second}`);

    const titles = (text: string) => parseOrder(text).items.map((i) => i.title);
    expect(titles(priced("b cable", "Z cable"))).toEqual(["Dotted Paperback Notebook", "Z cable", "b cable"]);
    expect(titles(priced("Z cable", "b cable"))).toEqual(["Dotted Paperback Notebook", "Z cable", "b cable"]);
    expect(titles(priced("a cable", "b cable", "2\n"))).toEqual(["Dotted Paperback Notebook", "a cable", "b cable"]);

    // One item's quantity split over two boxes: the larger part first, wherever its box is listed.
    const split = (first: string, second: string) => parseOrder(priced(`${first}paper`, "paper", second)).items.map((i) => i.qty);
    expect(split("2\n", "")).toEqual([1, 2, 1]);
    expect(split("", "2\n")).toEqual([1, 2, 1]);
  });

  test("a refund is read as a refund, never as the shipment's status, and builds no order", () => {
    const refunded = TWO_SHIPMENTS.replace("$1,050.33\n", "$1,050.33\nRefund Total\n$9.99\n");
    const page = parseOrder(refunded);
    expect(page.totals).toEqual({ ...parseOrder(TWO_SHIPMENTS).totals, refund: 999 });
    expect(page.shipments).toEqual(parseOrder(TWO_SHIPMENTS).shipments);
    refuses(() => toOrder("amazon.com", page), /refunded 9\.99 of 1050\.33: the page does not say what for/);
    expect(orderOrWarning("amazon.com", page)).toMatchObject({ order: null, warning: expect.stringMatching(/refunded 9\.99/) });

    refuses(() => parseOrder(refunded.replace("$2.85", "$2.86")), /add up to 1050\.34, but its Grand Total is 1050\.33/);

    const whole = parseOrder(refunded.replace("Refund Total\n$9.99\n", "Refund Total\n$1,050.33\n"));
    refuses(() => toOrder("amazon.com", whole), /refunded 1050\.33 of 1050\.33/);
  });

  test.each(["Cancelled", "Canceled", "Return complete", "Refunded", "Refund issued"])(
    "a shipment that is not coming, or went back, builds no order with no refund printed either: %s",
    (word) => {
      ["Arriving tomorrow\n", "Delivered March 5\n"].forEach((status, i) => {
        const page = parseOrder(TWO_SHIPMENTS.replace(status, `${word}\n`));
        expect(page.shipments[i]!.status).toBe(word);
        refuses(() => toOrder("amazon.com", page), new RegExp(`a shipment's status is "${word}"`));
      });
    },
  );

  test("a refund's amount is read in the site's money, and one with no amount stops the run", () => {
    expect(
      parseOrder(GB_DELIVERED.replace("£44.99\nDelivered", "£44.99\nRefund Total\n£4.00\nDelivered"), "amazon.co.uk").totals.refund,
    ).toBe(400);
    refuses(
      () => parseOrder(TWO_SHIPMENTS.replace("$1,050.33\n", "$1,050.33\nRefund Total\n")),
      /Refund Total: "Arriving tomorrow" is not an amount/,
    );
  });

  test("the health-account note under the summary and under an item is no row, no charge and no status", () => {
    const block = "FSA or HSA eligible:\n(inc. tax and shipping)\n$20.00\n";
    const summary = TWO_SHIPMENTS.replace("$1,050.33\n", `$1,050.33\n${block}`);
    expect(parseOrder(summary)).toEqual(parseOrder(TWO_SHIPMENTS));
    expect(parseOrder(summary.replace(block, `${block}Refund Total\n$9.99\n`)).totals.refund).toBe(999);
    expect(parseOrder(summary.replace(block, `Refund Total\n$9.99\n${block}`)).totals.refund).toBe(999);
    refuses(
      () => parseOrder(summary.replace("$20.00\n", "").replace("Arriving tomorrow\n", "Arriving tomorrow\nDelivered March 4\n")),
      /expected a shipment status above the first item, found "FSA or HSA eligible:"/,
    );
    refuses(
      () => parseOrder(summary.replace(block, "FSA or HSA eligible:\nRefund Total\n$9.99\n")),
      /expected a shipment status above the first item, found "FSA or HSA eligible:"/,
    );

    const item = TWO_SHIPMENTS.replace(
      "$1,024.99\nBuy it again\n",
      "$1,024.99\nFSA or HSA eligible\nBuy it again\nReturn or replace items\n",
    );
    expect(parseOrder(item)).toEqual(parseOrder(TWO_SHIPMENTS));
  });

  test.each([
    "Return or replace items: Eligible through March 1, 2026",
    "Return items: Eligible through March 1, 2026",
    "Return window closed on March 2, 2026",
    "Replacement window closed on March 3, 2026",
    "Product support window closed on 4 March 2026",
    "Return and product support windows have closed",
  ])("an item's note is skipped: %s", (note) => {
    const noted = TWO_SHIPMENTS.replace("Sold by: Example Goods LLC\n", `Sold by: Example Goods LLC\n${note}\n`);
    expect(noted).not.toBe(TWO_SHIPMENTS);
    expect(parseOrder(noted)).toEqual(parseOrder(TWO_SHIPMENTS));
  });

  test("a site whose prices include VAT prints no VAT row for a seller who charges none: the VAT is 0 when the rows still add up", () => {
    const none = GB_DELIVERED.replace("Total before VAT:\n£37.49\nEstimated VAT:\n£7.50\n", "").replace("£37.49", "£44.99");
    const { order, unresolved } = toOrder("amazon.co.uk", parseOrder(none, "amazon.co.uk"));
    expect(unresolved).toEqual([]);
    expect(order).toMatchObject({ tax: 0, shipping: 0, total: 44.99, lines: [{ line: 1, price: 44.99 }] });

    const short = GB_DELIVERED.replace("Total before VAT:\n£37.49\nEstimated VAT:\n£7.50\n", "");
    refuses(() => parseOrder(short, "amazon.co.uk"), /add up to 37\.49, but its Grand Total is 44\.99/);
  });

  test("a summary that speaks of VAT or tax but has no row the reader knows is refused, never read as no VAT", () => {
    const missing = /the Order Summary has no tax row/;
    refuses(() => parseOrder(GB_DELIVERED.replace("Estimated VAT:\n£7.50\n", ""), "amazon.co.uk"), missing);
    refuses(() => parseOrder(GB_DELIVERED.replace("Total before VAT:\n£37.49\nEstimated VAT:", "VAT charged:"), "amazon.co.uk"), missing);
    refuses(() => parseOrder(GB_DELIVERED.replace("Total before VAT:\n£37.49\nEstimated VAT:", "Sales tax:"), "amazon.co.uk"), missing);
    refuses(() => parseOrder(GB_DELIVERED.replace("Total before VAT:\n£37.49\nEstimated VAT:", "Tax charged:"), "amazon.co.uk"), missing);
  });

  test("amazon.com always prints its tax row: a page without one is refused", () => {
    const none = TWO_SHIPMENTS.replace("Estimated tax to be collected:\n$2.85\n", "").replace("$1,050.33", "$1,047.48");
    refuses(() => parseOrder(none), /the Order Summary has no tax row/);
    refuses(() => parseOrder(none.replace(/Total before tax:\n.*\n/, "")), /the Order Summary has no tax row/);
  });

  test("a cancelled order says so: its page has no address", () => {
    const cancelled = TWO_SHIPMENTS.replace(/Ship to\n[\s\S]*?(?=Payment method)/, "")
      .replace(/Order Summary\n[\s\S]*?(?=Arriving tomorrow)/, "")
      .replace("Arriving tomorrow\n", "Cancelled\nYour order was cancelled. You have not been charged for this order.\n");
    refuses(() => parseOrder(cancelled), /order 111-0000000-0000001 was cancelled: nothing to file/);
    refuses(() => parseOrder(cancelled.replace("Cancelled\n", "Canceled\n")), /was cancelled: nothing to file/);
    refuses(() => parseOrder(cancelled.replace("Cancelled\n", "")), /no "Ship to" or "Dispatch to" line/);

    const part = TWO_SHIPMENTS.replace("Arriving tomorrow\n", "Cancelled\n");
    refuses(() => parseOrder(part.replace("Ship to\n", "Send to\n")), /no "Ship to" or "Dispatch to" line/);
    refuses(() => parseOrder(part.replace("Order Summary\n", "Your summary\n")), /no "Order Summary" line/);
  });

  test("an order charged in another money through Amazon's converter is refused by that money's name", () => {
    const chargedIn = (money: string) =>
      TWO_SHIPMENTS.replace(/(?<=Order Summary\n)[\s\S]*?(?=Arriving tomorrow)/, (rows) => rows.replaceAll("$", `${money}\u00a0`));
    expect(chargedIn("GEL")).toContain("-GEL\u00a06.99");
    refuses(() => parseOrder(chargedIn("GEL")), /the Order Summary is in GEL, not USD/);
    refuses(() => parseOrder(chargedIn("USD")), /the Order Summary has no items, shipping, tax, grandTotal row/);
  });
});

describe("moneyCents", () => {
  test("each currency's own symbol", () => {
    expect(moneyCents("£1,103.96", "x", "GBP")).toBe(110396);
    expect(moneyCents("-€6.99", "x", "EUR")).toBe(-699);
    refuses(() => moneyCents("€6.99", "x", "GBP"), /is not an amount like £12\.34/);
  });

  test("reads the printed digits", () => {
    expect(moneyCents("$103.96", "x")).toBe(10396);
    expect(moneyCents("-$6.99", "x")).toBe(-699);
    expect(moneyCents("$1,234,567.08", "x")).toBe(123456708);
    expect(moneyCents("$0.00", "x")).toBe(0);
  });

  test("refuses anything that is not dollars and two decimals", () => {
    for (const bad of ["103.96", "$103.9", "$103", "$1,03.96", "€5.00", "$5.000", ""]) {
      refuses(() => moneyCents(bad, "price"), /price: .* is not an amount/);
    }
  });
});

describe("tracking", () => {
  const alone = (trackingId: string | null) => ({ trackingId, orders: [] });

  test("the id is read from the tracking page, null while there is none", () => {
    expect(readTrackPage("Arriving tomorrow\nShipped with Amazon\nTracking ID: TBA000000000001\nSee all updates").trackingId).toBe(
      "TBA000000000001",
    );
    expect(readTrackPage("Preparing for shipment")).toEqual(alone(null));
  });

  test("a box of several orders lists them all; a box of one lists none", async () => {
    expect(readTrackPage(await fixture("amazon-track-shared"))).toEqual({
      trackingId: "TBA000000000009",
      orders: ["111-0000000-0000001", "111-0000000-0000003", "111-0000000-0000004", "113-0000000-0000005"],
    });
    expect(readTrackPage(await fixture("amazon-track-alone"))).toEqual(alone("TBA000000000008"));
  });

  // A delivered box, as amazon.com showed one on 17-11-2026: no "Order ID" text, one "View order
  // details" link per order, the id only in its address.
  test("a box that links its orders instead of listing them is read from the links", () => {
    const text =
      "Delivered November 13\nTracking ID: TBA000000000010\n2 orders in this package\nView order details\nView order details\nItems from Your List";
    const links = ["111-0000000-0000011", "111-0000000-0000012"].map(
      (id) => `https://www.amazon.com/gp/your-account/order-details?orderID=${id}&ref=x`,
    );
    expect(readTrackPage(text, links)).toEqual({ trackingId: "TBA000000000010", orders: ["111-0000000-0000011", "111-0000000-0000012"] });
    refuses(() => readTrackPage(text, links.slice(0, 1)), /"2 orders in this package", but 1 order id\(s\) listed/);
  });

  test("a box whose listed orders differ from its stated count is refused", async () => {
    const short = (await fixture("amazon-track-shared")).replace("4 orders in this package", "5 orders in this package");
    refuses(() => readTrackPage(short), /"5 orders in this package", but 4 order id\(s\) listed/);
  });

  test("ids go to the shipments that show a link, in page order, each with the box's other orders", () => {
    const shipments = [
      { status: "Not yet shipped", hasTrackLink: false },
      { status: "Arriving tomorrow", hasTrackLink: true },
      { status: "Delivered March 5", hasTrackLink: true },
    ];
    const shared = { trackingId: "TBA1", orders: ["111-0000000-0000001", "111-0000000-0000003"] };

    expect(withTracking("111-0000000-0000001", shipments, [shared, alone(null)])).toEqual([
      { status: "Not yet shipped", trackingId: null, sharedWith: [] },
      { status: "Arriving tomorrow", trackingId: "TBA1", sharedWith: ["111-0000000-0000003"] },
      { status: "Delivered March 5", trackingId: null, sharedWith: [] },
    ]);
  });

  test("a link count that differs from the shipments showing one is refused", () => {
    refuses(
      () => withTracking("111-0000000-0000001", [{ status: "Arriving tomorrow", hasTrackLink: true }], []),
      /0 "Track package" link\(s\) for 1 shipment/,
    );
    refuses(
      () => withTracking("111-0000000-0000001", [{ status: "Not yet shipped", hasTrackLink: false }], [alone("TBA1")]),
      /1 "Track package" link\(s\) for 0 shipment/,
    );
  });

  test("a box that does not list the order being read is refused", () => {
    const other = { trackingId: "TBA1", orders: ["111-0000000-0000003", "111-0000000-0000004"] };
    refuses(
      () => withTracking("111-0000000-0000001", [{ status: "Arriving tomorrow", hasTrackLink: true }], [other]),
      /not 111-0000000-0000001/,
    );
  });
});

describe("addresses and arguments", () => {
  test("order and invoice pages", () => {
    expect(orderUrl("amazon.com", "111-0000000-0000001")).toBe(
      "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001",
    );
    expect(invoiceUrl("amazon.co.uk", "111-0000000-0000001")).toBe(
      "https://www.amazon.co.uk/gp/css/summary/print.html?orderID=111-0000000-0000001",
    );
  });

  test("only an Amazon domain and an order id pass", () => {
    expect(checkHost("amazon.de")).toBe("amazon.de");
    // A site outside the table is refused here, before a tab is opened or a sign-in typed on it.
    refuses(() => checkHost("amazon.fr"), /amazon\.fr is not mapped: only amazon\.com, amazon\.co\.uk, amazon\.de, amazon\.es/);
    expect(checkOrderId("D01-0000000-0000001")).toBe("D01-0000000-0000001");

    for (const bad of ["www.amazon.com", "amazon.com.evil.example", "example.com", "amazon.com/x", ""]) {
      refuses(() => checkHost(bad), /--host must be an Amazon domain/);
    }

    for (const bad of ["111-0000000", "111-0000000-0000001&x=1", "111 0000000 0000001"]) {
      refuses(() => checkOrderId(bad), /orderId must look like/);
    }
  });

  test("a click with no known submit button throws in the page instead of waiting for a load", () => {
    expect(clickExpression(["#a", "#b"])).toContain('throw new Error("no submit button: " + "#a | #b")');
  });
});
