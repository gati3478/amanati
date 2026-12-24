// etsy-page.ts and etsy-order.ts on made-up purchase pages shaped like the seven read on
// 23-12-2026: EXTRACT run in a stand-in document, where of the status block after its progress bar
// only the ship-to line under its heading may come out (as four orders showed it on 24-12-2026),
// then the blocks read into an order and a spec entry. A cancelled order's page is Etsy's redirect
// to /your/purchases/canceled, as one showed on 23-12-2026.

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { orderOrWarning } from "../plugin/skills/amanati/scripts/etsy/etsy-order.ts";
import {
  type Blocks,
  checkOrderId,
  EXTRACT,
  isCanceled,
  isPurchasePage,
  OrderError,
  parsePage,
  purchaseUrl,
  READY,
} from "../plugin/skills/amanati/scripts/etsy/etsy-page.ts";

const ID = "1000000001";
const ADDRESS = "Jane Example, 1 Made-Up Street, Room XX0000, Testville";

type Shape = {
  state: string;
  note: string;
  tracker?: string;
  items?: string;
  summary?: string;
  bar?: boolean;
  shipHead?: string;
};

// A purchase page in the shape Etsy prints, the address placed after the progress bar as there, its
// heading "Shipping to" until delivered, then the shipping updates, which the print hides.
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
      <div><div>${bar}</div><div><p>Shipped from</p><p>Somewhere, CA</p><p>${s.shipHead ?? "Shipping to"}</p><p>${ADDRESS}</p></div>
        <div class="receipt-hide-print"><p>Shipping updates</p><p>Nov 25, 10:12am</p><p>Elsewhere, DE</p></div></div>
    </div>
    ${items}
    <div class="receipt-order-summary">${summary}</div>
  </body>`;
}

const CANCELED_URL = "https://www.etsy.com/your/purchases/canceled";
const SIGN_IN_URL = "https://www.etsy.com/signin?from_page=https%3A%2F%2Fwww.etsy.com%2Fyour%2Fpurchases%2F1000000001";
const CANCELED_PAGE = "<body><h1>This order was canceled on Dec 23, 2026</h1><p>Refunded</p></body>";

// An expression the tab would evaluate, run in a stand-in document at `url`, where Etsy landed.
function inPage<T>(expression: string, html: string, url: string): T {
  const window = new Window({ url });
  window.document.write(html);
  return new Function("document", "Node", "URL", `return ${expression}`)(window.document, window.Node, window.URL) as T;
}

const extract = (html: string, url: string = purchaseUrl(ID)): Blocks => inPage<Blocks>(EXTRACT, html, url);

const WORKS = { state: "In the works", note: "Crafted for you, with an estimated delivery of Dec 26–Jan 7." };
const POSTE = { state: "On the way", note: "Shipped on Nov 10 and expected to arrive Nov 12–23 via La Poste." };
const USPS = {
  state: "Delivered",
  note: "Arrived on Nov 25 via USPS · ",
  tracker: `<a href="https://tools.usps.com/go/TrackConfirmAction_input?tLabels=9400100000000000000001">9400100000000000000001</a>`,
};

describe("EXTRACT", () => {
  test("hands out the receipt's blocks, and of the status block after its progress bar only the ship-to line", () => {
    const b = extract(page(USPS));
    expect(b.shipTo).toBe(ADDRESS);
    expect(JSON.stringify(b).split("Made-Up Street")).toHaveLength(2);
    for (const after of ["Somewhere", "Shipped from", "Shipping to", "Shipping updates", "Elsewhere"]) {
      expect(JSON.stringify(b)).not.toContain(after);
    }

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

  test(`a delivered order's heading is "Shipped to": the line under it is the address too`, () => {
    expect(extract(page({ ...USPS, shipHead: "Shipped to" })).shipTo).toBe(ADDRESS);
  });

  test("no ship-to heading after the bar, or one worded otherwise: no address, and the rest still read", () => {
    for (const shipHead of ["Shipped from", "Shipping to:", "Ship to", "shipping to"]) {
      const b = extract(page({ ...USPS, shipHead }));
      expect(b.shipTo).toBeNull();
      expect(JSON.stringify(b)).not.toContain("Made-Up Street");
      expect(b.status).toEqual(["Order status", "Delivered", "Arrived on Nov 25 via USPS · 9400100000000000000001"]);
    }
  });

  test("a ship-to heading outside the status block, in the seller's note, is not the address", () => {
    const note = `<div><p>Order notes with A Made-Up Shop</p><p>Shipping to</p><p>A Note's Line</p></div></body>`;
    expect(extract(page({ ...USPS, shipHead: "Shipped from" }).replace("</body>", note)).shipTo).toBeNull();
    expect(extract(page(USPS).replace("</body>", note)).shipTo).toBe(ADDRESS);
  });

  test("a heading with nothing under it gives no address", () => {
    const html = page(WORKS)
      .replace(`<p>${ADDRESS}</p>`, "")
      .replace(/<div class="receipt-hide-print">.*?<\/div>/s, "");
    expect(extract(html).shipTo).toBeNull();
  });

  test("a status block without its progress bar gives nothing of it, since the address could follow anywhere", () => {
    const b = extract(page({ ...USPS, bar: false }));
    expect(b.status).toEqual([]);
    expect(b.links).toEqual([]);
    expect(b.shipTo).toBeNull();
    expect(JSON.stringify(b)).not.toContain("Made-Up Street");
  });

  test("a page with no receipt (signed out, or a check) is no purchase page", () => {
    const b = extract("<body><p>etsy.com</p></body>", SIGN_IN_URL);
    expect(b).toEqual({ path: "/signin", info: [], items: [], summary: [], status: [], links: [], shipTo: null });
    expect(isPurchasePage(b)).toBe(false);
    expect(isPurchasePage(extract(page(WORKS)))).toBe(true);
  });

  test("a summary showing before its items is no purchase page yet", () => {
    const b = extract(page({ ...WORKS, items: "" }));
    expect(b.summary).not.toEqual([]);
    expect(isPurchasePage(b)).toBe(false);
  });

  test("hands out the path Etsy landed on, and nothing of its query", () => {
    expect(extract(page(WORKS)).path).toBe(`/your/purchases/${ID}`);
    expect(extract(CANCELED_PAGE, `${CANCELED_URL}?ref=made-up`).path).toBe("/your/purchases/canceled");
  });

  test("a cancelled order's page is Etsy's cancelled orders, which is no purchase page and no sign-in", () => {
    const canceled = extract(CANCELED_PAGE, CANCELED_URL);
    expect(isCanceled(canceled)).toBe(true);
    expect(isPurchasePage(canceled)).toBe(false);
    expect(isCanceled(extract(page(WORKS)))).toBe(false);
    expect(isCanceled(extract("<body><p>etsy.com</p></body>", SIGN_IN_URL))).toBe(false);
    expect(isCanceled(extract(CANCELED_PAGE, "https://www.etsy.com/your/purchases/canceled-made-up"))).toBe(false);
  });
});

describe("READY", () => {
  test("waits on a page that is neither, and ends on a purchase page or a cancelled order's", () => {
    expect(inPage<boolean | null>(READY, "<body><p>etsy.com</p></body>", SIGN_IN_URL)).toBeNull();
    expect(inPage<boolean | null>(READY, page({ ...WORKS, items: "" }), purchaseUrl(ID))).toBeNull();
    expect(inPage<boolean | null>(READY, page(WORKS), purchaseUrl(ID))).toBe(true);
    expect(inPage<boolean | null>(READY, CANCELED_PAGE, CANCELED_URL)).toBe(true);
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
      shipTo: [ADDRESS],
      items: [{ title: "A Made-Up Mod", priceCents: 1399, qty: 1, options: ["Color: Teal", "Height: Low", "Style: Round"] }],
      totals: { items: 1399, discount: 0, shipping: 705, tax: 0, total: 2104, other: [] },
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
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$0.00</p><p>Free shipping (USPS First-Class Mail)</p><p>Sales tax</p><p>$1.12</p><p>Gift card</p><p>-$1.40</p><p>Total</p><p>$13.71</p>`;
    const p = parsePage(extract(page({ ...WORKS, summary })), ID);
    expect(p.totals).toEqual({
      items: 1399,
      discount: 0,
      shipping: 0,
      tax: 112,
      total: 1371,
      other: [{ label: "Gift card", cents: -140 }],
    });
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

  test("no address on the page: shipTo is null, the rest still read", () => {
    const p = parsePage({ ...extract(page(WORKS)), shipTo: null }, ID);
    expect(p.shipTo).toBeNull();
    expect(p.items).toHaveLength(1);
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
    const summary = `<p>Order summary</p><p>Item(s) total</p><p>$13.99</p><p>Shipping</p><p>$0.00</p><p>Sales tax</p><p>$1.12</p><p>Gift card</p><p>-$1.40</p><p>Total</p><p>$13.71</p>`;
    const { order, unresolved } = orderOrWarning(parsePage(extract(page({ ...WORKS, summary })), ID));
    expect(unresolved).toEqual(["Gift card -1.40"]);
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

// The summaries of two orders read on 24-12-2026, their figures made up: a shop's discount is
// followed by a Subtotal of the rows above it, and a VAT row names the amount it is of.
describe("a shop's discount, its Subtotal and VAT", () => {
  const DISCOUNTED = `<p>Order summary</p><p>Item(s) total</p><p>$40.00</p><p>Shop discount</p><p>-$4.00</p><p>Subtotal</p><p>$36.00</p><p>Shipping</p><p>$9.00</p><p>Standard (with tracking)</p><p>Total</p><p>$45.00</p><p>* Additional duties and taxes may apply</p>`;
  const product = (title: string, price: string) =>
    `<div class="receipt-product-details"><a href="https://www.etsy.com/listing/1/x">${title}</a><div>${price}</div><p>Qty: 1; Size: Small</p><p>Transaction #2</p></div>`;
  const TWO = product("A Made-Up Mod", "$30.00") + product("A Made-Up Decal", "$20.00");
  const VAT = `<p>Order summary</p><p>Item(s) total</p><p>$50.00</p><p>Shop discount</p><p>-$5.00</p><p>Subtotal</p><p>$45.00</p><p>Shipping</p><p>$15.00</p><p>Free tracking upgrade</p><p>VAT 20% of $60.00</p><p>$12.00</p><p>Total</p><p>$72.00</p>`;

  // Claude adds categoryId and description; the rest is the read's.
  const filed = (order: ReturnType<typeof orderOrWarning>["order"]) =>
    parseSpec({ invoice: "/x/a.pdf", orders: [{ ...order, lines: order!.lines.map((l) => ({ ...l, categoryId: 3, description: "x" })) }] })
      .orders[0]!;

  test("the discount is the spec's, and the Subtotal is checked, never added", () => {
    const p = parsePage(extract(page({ ...POSTE, items: product("A Made-Up Mod", "$40.00"), summary: DISCOUNTED })), ID);
    expect(p.totals).toEqual({ items: 4000, discount: 400, shipping: 900, tax: 0, total: 4500, other: [] });

    const { order, unresolved, warning } = orderOrWarning(p);
    expect([warning, unresolved]).toEqual([null, []]);
    expect(order).toMatchObject({ discount: 4, tax: 0, shipping: 9, total: 45 });
    expect(filed(order)).toMatchObject({ discount: 400, shipping: 900, total: 4500 });
  });

  test("two items, a discount and VAT: the VAT is the spec's tax", () => {
    const p = parsePage(extract(page({ ...POSTE, items: TWO, summary: VAT })), ID);
    expect(p.totals).toEqual({ items: 5000, discount: 500, shipping: 1500, tax: 1200, total: 7200, other: [] });

    const { order, unresolved, warning } = orderOrWarning(p);
    expect([warning, unresolved]).toEqual([null, []]);
    expect(order).toMatchObject({ discount: 5, tax: 12, shipping: 15, total: 72 });
    expect(order?.lines.map((l) => [l.line, l.title, l.price])).toEqual([
      [1, "A Made-Up Mod", 30],
      [2, "A Made-Up Decal", 20],
    ]);
    expect(filed(order)).toMatchObject({ discount: 500, tax: 1200, total: 7200 });
  });

  test("a Subtotal that is not the rows above it is refused, naming both", () => {
    const summary = DISCOUNTED.replace("<p>$36.00</p>", "<p>$37.00</p>");
    expect(() => parsePage(extract(page({ ...POSTE, summary })), ID)).toThrow(/Subtotal is 37.00, but the rows above it add up to 36.00/);
  });

  test("a shop's discount printed as a charge is refused", () => {
    const summary = DISCOUNTED.replace("<p>-$4.00</p>", "<p>$4.00</p>");
    expect(() => parsePage(extract(page({ ...POSTE, summary })), ID)).toThrow(/Shop discount: \$4.00 is no discount/);
  });

  test("a VAT row worded another way is a row of no known meaning", () => {
    const summary = VAT.replace("VAT 20% of $60.00", "VAT");
    const { order, unresolved } = orderOrWarning(parsePage(extract(page({ ...POSTE, items: TWO, summary })), ID));
    expect(unresolved).toEqual(["VAT 12.00"]);
    expect(order?.tax).toBe(0);
  });
});

describe("checkOrderId", () => {
  test("Etsy's digits pass, anything else is refused", () => {
    expect(checkOrderId("4000000001")).toBe("4000000001");
    expect(() => checkOrderId("#4000000001")).toThrow(/orderId must be Etsy's digits/);
    expect(() => checkOrderId("../x")).toThrow(OrderError);
  });
});
