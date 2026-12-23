// etsy-page.ts and etsy-order.ts on made-up purchase pages shaped like the seven read on
// 23-12-2026: EXTRACT run in a stand-in document, where the address after the progress bar must
// never come out, then the blocks read into an order and a spec entry.

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { orderOrWarning } from "../plugin/skills/amanati/scripts/etsy/etsy-order.ts";
import {
  type Blocks,
  checkOrderId,
  EXTRACT,
  isPurchasePage,
  OrderError,
  parsePage,
  purchaseUrl,
} from "../plugin/skills/amanati/scripts/etsy/etsy-page.ts";

const ID = "1000000001";
const ADDRESS = "Jane Example, 1 Made-Up Street, Room XX0000, Testville";

type Shape = { state: string; note: string; tracker?: string; items?: string; summary?: string; bar?: boolean };

// A purchase page in the shape Etsy prints, the address placed after the progress bar as there.
function page(s: Shape): string {
  const items =
    s.items ??
    `<div class="receipt-product-details"><div class="receipt-product-header"><div class="receipt-text-title"><a href="https://www.etsy.com/listing/1/a-made-up-mod">A Made-Up Mod</a></div><div>$13.99</div></div>
      <p>Qty: 1; Color: Teal</p><p>Height: Low; Style: Round</p><p>Transaction #2000000001</p><p>No returns or exchanges accepted</p><div><a href="https://www.etsy.com/listing/1">Buy it again</a></div></div>`;
  const summary =
    s.summary ??
    `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$7.05</p><p>USPS First-Class Mail</p><p>Total</p><p>$21.04</p><p>This item was part of a $68.77 purchase from multiple shops.</p>`;
  const bar =
    s.bar === false ? "" : `<div class="receipt-subway"><p>Confirmed</p><p>Shipped</p><p>Out for delivery</p><p>Delivered</p></div>`;
  return `<body>
    <div class="receipt-print-order-info"><div>Order #${ID}</div><div>Purchased on Dec 22, 2026</div></div>
    <div class="order-tracking-details">
      <div><p>Order status</p><p>${s.state}</p><p><span>${s.note}${s.tracker ?? ""}</span></p></div>
      <div><div>${bar}</div><p>Shipped from</p><p>Somewhere, CA</p><p>Shipping to</p><p>${ADDRESS}</p></div>
    </div>
    ${items}
    <div class="receipt-order-summary">${summary}</div>
  </body>`;
}

function extract(html: string): Blocks {
  const window = new Window({ url: purchaseUrl(ID) });
  window.document.write(html);
  return new Function("document", "Node", "URL", `return ${EXTRACT}`)(window.document, window.Node, window.URL) as Blocks;
}

const WORKS = { state: "In the works", note: "Crafted for you, with an estimated delivery of Dec 26–Jan 7." };
const POSTE = { state: "On the way", note: "Shipped on Nov 10 and expected to arrive Nov 12–23 via La Poste." };
const USPS = {
  state: "Delivered",
  note: "Arrived on Nov 25 via USPS · ",
  tracker: `<a href="https://tools.usps.com/go/TrackConfirmAction_input?tLabels=9400100000000000000001">9400100000000000000001</a>`,
};

describe("EXTRACT", () => {
  test("hands out the receipt's blocks and nothing of the status block after its progress bar", () => {
    const b = extract(page(USPS));
    expect(JSON.stringify(b)).not.toContain("Made-Up Street");
    expect(JSON.stringify(b)).not.toContain("Somewhere");
    expect(b.info).toEqual([`Order #${ID}`, "Purchased on Dec 22, 2026"]);
    expect(b.status).toEqual(["Order status", "Delivered", "Arrived on Nov 25 via USPS · 9400100000000000000001"]);
    expect(b.links).toEqual([{ host: "tools.usps.com", text: "9400100000000000000001" }]);
    expect(b.items).toEqual([
      [
        "A Made-Up Mod",
        "$13.99",
        "Qty: 1; Color: Teal",
        "Height: Low; Style: Round",
        "Transaction #2000000001",
        "No returns or exchanges accepted",
        "Buy it again",
      ],
    ]);
    expect(b.summary[0]).toBe("Order summary");
  });

  test("a status block without its progress bar gives nothing of it, since the address could follow anywhere", () => {
    const b = extract(page({ ...USPS, bar: false }));
    expect(b.status).toEqual([]);
    expect(b.links).toEqual([]);
    expect(JSON.stringify(b)).not.toContain("Made-Up Street");
  });

  test("a page with no receipt (signed out, or a check) is no purchase page", () => {
    const b = extract("<body><p>etsy.com</p></body>");
    expect(b).toEqual({ info: [], items: [], summary: [], status: [], links: [] });
    expect(isPurchasePage(b)).toBe(false);
    expect(isPurchasePage(extract(page(WORKS)))).toBe(true);
  });

  test("a summary showing before its items is no purchase page yet", () => {
    const b = extract(page({ ...WORKS, items: "" }));
    expect(b.summary).not.toEqual([]);
    expect(isPurchasePage(b)).toBe(false);
  });
});

describe("parsePage", () => {
  test("an order not shipped: its day, its item with options, its totals, no tracking", () => {
    const p = parsePage(extract(page(WORKS)), ID);
    expect(p).toEqual({
      orderId: ID,
      orderDate: "2026-12-22",
      state: "In the works",
      note: WORKS.note,
      carrier: null,
      trackCode: null,
      items: [{ title: "A Made-Up Mod", priceCents: 1399, qty: 1, options: ["Color: Teal", "Height: Low", "Style: Round"] }],
      totals: { items: 1399, shipping: 705, tax: 0, total: 2104, other: [] },
    });
  });

  test("shipped untracked: the carrier from the note, no code", () => {
    const p = parsePage(extract(page(POSTE)), ID);
    expect(p.state).toBe("On the way");
    expect(p.carrier).toBe("La Poste");
    expect(p.trackCode).toBeNull();
  });

  test("tracked: the code is the carrier's link, the carrier the note's", () => {
    const p = parsePage(extract(page(USPS)), ID);
    expect(p.carrier).toBe("USPS");
    expect(p.trackCode).toBe("9400100000000000000001");
  });

  test("a link out of Etsy that is not a code is no track code", () => {
    const b = { ...extract(page(WORKS)), links: [{ host: "etsy.app.link", text: "App Store" }] };
    expect(parsePage(b, ID).trackCode).toBeNull();
  });

  test("free shipping, sales tax and a row with no known meaning", () => {
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$0.00</p><p>Free shipping (USPS First-Class Mail)</p><p>Sales tax</p><p>$1.12</p><p>Shop discount</p><p>-$1.40</p><p>Total</p><p>$13.71</p>`;
    const p = parsePage(extract(page({ ...WORKS, summary })), ID);
    expect(p.totals).toEqual({ items: 1399, shipping: 0, tax: 112, total: 1371, other: [{ label: "Shop discount", cents: -140 }] });
  });

  test("a page for another order is refused", () => {
    expect(() => parsePage(extract(page(WORKS)), "1000000002")).toThrow(/asked for order 1000000002, but the page shows 1000000001/);
  });

  test("a summary that does not add up stops the read", () => {
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$7.05</p><p>Total</p><p>$22.04</p>`;
    expect(() => parsePage(extract(page({ ...WORKS, summary })), ID)).toThrow(OrderError);
    expect(() => parsePage(extract(page({ ...WORKS, summary })), ID)).toThrow(/add up to 21.04, but Total is 22.04/);
  });

  test("a summary with no Total, an item with no Qty line, a price in another money: each refused by name", () => {
    const noTotal = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$7.05</p>`;
    expect(() => parsePage(extract(page({ ...WORKS, summary: noTotal })), ID)).toThrow(/no "Total" row/);

    const noQty = `<div class="receipt-product-details"><a href="https://www.etsy.com/listing/1/x">A Made-Up Mod</a><div>$13.99</div><p>Transaction #2</p></div>`;
    expect(() => parsePage(extract(page({ ...WORKS, items: noQty })), ID)).toThrow(/item 1: no "Qty:" line/);

    const euro = `<div class="receipt-product-details"><a href="https://www.etsy.com/listing/1/x">A Made-Up Mod</a><div>€13.99</div><p>Qty: 1</p></div>`;
    expect(() => parsePage(extract(page({ ...WORKS, items: euro })), ID)).toThrow(/item 1's price: "€13.99" is not an amount like \$12.34/);
  });

  test("an order day Etsy words another way is refused by name", () => {
    const b = extract(page(WORKS));
    expect(() => parsePage({ ...b, info: [`Order #${ID}`, "Bought on 22 December 2026"] }, ID)).toThrow(
      /no "Purchased on <Mon D, YYYY>" line/,
    );
  });

  test("no status block: the order still reads, its state unknown", () => {
    const p = parsePage({ ...extract(page(WORKS)), status: [], links: [] }, ID);
    expect([p.state, p.note, p.carrier, p.trackCode]).toEqual([null, null, null, null]);
  });
});

describe("orderOrWarning", () => {
  test("the order as a spec entry: shop etsy.com, decimals as printed", () => {
    const { order, unresolved, warning } = orderOrWarning(parsePage(extract(page(WORKS)), ID));
    expect(warning).toBeNull();
    expect(unresolved).toEqual([]);
    expect(order).toEqual({
      shop: "etsy.com",
      orderId: ID,
      currency: "USD",
      lines: [{ line: 1, title: "A Made-Up Mod", qty: 1, price: 13.99 }],
      discount: 0,
      tax: 0,
      shipping: 7.05,
      credit: 0,
      total: 21.04,
    });
  });

  test("sales tax is the spec's tax; a row with no known meaning is left to place by hand", () => {
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$0.00</p><p>Sales tax</p><p>$1.12</p><p>Shop discount</p><p>-$1.40</p><p>Total</p><p>$13.71</p>`;
    const { order, unresolved } = orderOrWarning(parsePage(extract(page({ ...WORKS, summary })), ID));
    expect(unresolved).toEqual(["Shop discount -1.40"]);
    expect(order?.tax).toBe(1.12);
    expect(order?.total).toBe(13.71);
  });

  test("items that fall short of Item(s) total give no order, and say why", () => {
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$27.98</p><p>Shipping</p><p>$7.05</p><p>Total</p><p>$35.03</p>`;
    const r = orderOrWarning(parsePage(extract(page({ ...WORKS, summary })), ID));
    expect(r.order).toBeNull();
    expect(r.warning).toMatch(/the items add up to 13.99, but Item\(s\) total is 27.98/);
  });

  test("a quantity above 1 gives no order: whether its price is the unit's or the line's is unseen", () => {
    const items = `<div class="receipt-product-details"><a href="https://www.etsy.com/listing/1/x">A Made-Up Mod</a><div>$13.99</div><p>Qty: 2</p></div>`;
    const r = orderOrWarning(parsePage(extract(page({ ...WORKS, items })), ID));
    expect(r.order).toBeNull();
    expect(r.warning).toMatch(/item 1 is bought 2 times/);
  });
});

describe("checkOrderId", () => {
  test("Etsy's digits pass, anything else is refused", () => {
    expect(checkOrderId("4000000001")).toBe("4000000001");
    expect(() => checkOrderId("#4000000001")).toThrow(/orderId must be Etsy's digits/);
    expect(() => checkOrderId("../x")).toThrow(OrderError);
  });
});
