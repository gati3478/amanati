// status-items.ts: what needs the user, from the forwarders' views, the ledger and the dismissals. Pure.

import { describe, expect, test } from "bun:test";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { lacking } from "./specs.ts";
import {
  itemLine,
  ledgerGaps,
  nearLineItems,
  parcelItems,
  rank,
  STAGE_AGE_DAYS,
  storedItems,
  type Item,
} from "../plugin/skills/amanati/scripts/core/status-items.ts";
import { saysShipped } from "../plugin/skills/amanati/scripts/mail/mail-search.ts";

const view = (id: number, over: Partial<ParcelView> = {}): ParcelView => ({
  forwarder: "boxette",
  id,
  track: null,
  shop: "a.com",
  stage: "transit",
  declared: 1000,
  currency: "USD",
  freightPaid: null,
  heldAtCustoms: false,
  notDeclared: false,
  splitFlights: true,
  readyForPickup: false,
  since: null,
  ...over,
});
const entry = {
  at: "x",
  forwarder: "boxette",
  parcel: 1,
  event: "create",
  trackCode: null,
  currency: "USD",
  declared: 1000,
  lines: [],
} as LedgerEntry;

describe("ledgerGaps", () => {
  test("a live parcel the ledger lacks is raised; filed, delivered or dismissed ones are not", () => {
    const views = [view(1), view(2, { shop: "moma.org", since: "2026-11-10" }), view(3, { stage: "delivered" }), view(4)];
    const items = ledgerGaps(views, new Map([["boxette:1", entry]]), [
      { at: "x", event: "not-filed", forwarder: "boxette", parcel: 4, reason: "r" },
    ]);
    expect(items.map(itemLine)).toEqual([
      "parcel 2 (moma.org): no order on record — `boxette.ts ledger-add` its lines, or `ledger.ts dismiss boxette:2 --reason …`",
    ]);
    // The hint names the parcel's own forwarder: its command records the lines, its key dismisses it.
    expect(itemLine(ledgerGaps([view(7, { forwarder: "usa2georgia" })], new Map(), [])[0]!)).toContain(
      "`usa2georgia.ts ledger-add` its lines, or `ledger.ts dismiss usa2georgia:7 --reason …`",
    );
    expect(items[0]).toMatchObject({
      kind: "ledger-gap",
      name: "parcel 2 (moma.org)",
      text: "no order on record",
      since: "2026-11-10",
      of: { forwarder: "boxette", parcel: 2 },
    });
  });

  // Camex lists a parcel declared before it arrived under another id than the arrived one.
  test("an arrived parcel whose track code a ledgered advance id holds is offered as that pair, at a forwarder that renumbers", () => {
    const advance = {
      ...entry,
      forwarder: "camex",
      parcel: 500,
      trackCode: "GN000000001GB",
      lines: [{ key: "s.co.uk #1 /1", title: "Book", qty: 1, paid: 4499, declared: 4499 }],
    };
    const arrived = view(20000001, {
      forwarder: "camex",
      track: "gn000000001gb",
      stage: "warehouse",
      shop: "s.co.uk",
      arrivalCommand: "camex.ts ledger-move",
    });
    const items = ledgerGaps([arrived], new Map([["camex:500", advance]]), []);
    expect(items.map(itemLine)).toEqual([
      "parcel 20000001 (s.co.uk): arrived as camex:500, declared before it reached the forwarder — `camex.ts ledger-move 500 20000001` moves its lines here (a preview until --yes)",
    ]);
    expect(items[0]).toMatchObject({ kind: "ledger-gap", of: { forwarder: "camex", parcel: 20000001 } });
    // Not a pair: another track code, a closed advance, another forwarder's entry, or a forwarder that never renumbers.
    const gap = "parcel 20000001 (s.co.uk): no order on record";
    expect(ledgerGaps([{ ...arrived, track: "GN000000002GB" }], new Map([["camex:500", advance]]), []).map(itemLine)[0]).toStartWith(gap);
    expect(ledgerGaps([arrived], new Map([["camex:500", { ...advance, event: "delete", lines: [] }]]), []).map(itemLine)[0]).toStartWith(
      gap,
    );
    expect(ledgerGaps([arrived], new Map([["boxette:500", { ...advance, forwarder: "boxette" }]]), []).map(itemLine)[0]).toStartWith(gap);
    expect(
      ledgerGaps([lacking<ParcelView>({ ...arrived, arrivalCommand: undefined })], new Map([["camex:500", advance]]), []).map(itemLine)[0],
    ).toStartWith(gap);
  });

  test("a sender dismissal names no parcel: it neither crashes nor quiets one", () => {
    const items = ledgerGaps([view(2)], new Map(), [{ at: "x", event: "not-filed", shop: "a.com", reason: "digital" }]);
    expect(items.map(itemLine)).toEqual([
      "parcel 2 (a.com): no order on record — `boxette.ts ledger-add` its lines, or `ledger.ts dismiss boxette:2 --reason …`",
    ]);
  });
});

describe("parcel items", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const items = (views: ParcelView[]) => parcelItems(views, now, STAGE_AGE_DAYS).map((i) => [i.kind, itemLine(i)]);

  test("held, undeclared, unpaid, ready: each said with its label", () => {
    expect(items([view(1, { stage: "arrived", heldAtCustoms: true, track: "1Z9991234" })])).toContainEqual([
      "customs",
      "a.com …1234: held at customs",
    ]);
    // How to declare is the forwarder's to say: its view carries the hint, and one without says none.
    expect(items([view(2, { notDeclared: true, declareHint: "declare it in the web form" })])).toContainEqual([
      "declare",
      "a.com: NOT DECLARED — declare it in the web form",
    ]);
    expect(items([view(2, { notDeclared: true })])).toContainEqual(["declare", "a.com: NOT DECLARED"]);
    expect(items([view(3, { stage: "arrived", freightPaid: false })])).toContainEqual([
      "pay-freight",
      "a.com: in Tbilisi with freight unpaid",
    ]);
    // Freight not yet billed is not paid either.
    expect(items([view(3, { stage: "arrived", freightPaid: null })])).toContainEqual([
      "pay-freight",
      "a.com: in Tbilisi with freight unpaid",
    ]);
    expect(items([view(4, { stage: "arrived", freightPaid: true, readyForPickup: true, since: "2026-11-15" })])).toContainEqual([
      "pick-up",
      "a.com: ready for pick-up since 15 Nov",
    ]);
  });

  test("a parcel past its stage's age is stuck; one within it is not", () => {
    expect(items([view(5, { stage: "expected", since: "2026-10-20" })])).toContainEqual([
      "stuck",
      "a.com: expected for 28 days (since 20 Oct): has the shop shipped it?",
    ]);
    expect(items([view(6, { stage: "expected", since: "2026-11-10" })])).toEqual([]);
    // Exactly the stage's age (21 days) is not yet stuck.
    expect(items([view(6, { stage: "expected", since: "2026-10-27" })])).toEqual([]);
    expect(items([view(7, { stage: "warehouse", since: "2026-11-01" })])).toContainEqual([
      "stuck",
      "a.com: at the forwarder's warehouse for 16 days (since 1 Nov): ask the forwarder",
    ]);
  });

  // Only `status --json` reads these.
  test("an item carries its parcel's day in its stage and which parcel it is", () => {
    const [item] = parcelItems([view(8, { forwarder: "camex", stage: "arrived", since: "2026-11-15" })], now, STAGE_AGE_DAYS);
    expect(item).toMatchObject({ kind: "pay-freight", since: "2026-11-15", of: { forwarder: "camex", parcel: 8 } });
  });
});

describe("the whole list", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const fresh = "2026-11-17T09:00:00Z";

  test("a stored order is shown only from the 30 days before its search, and once however many senders named it", () => {
    const mailed = (order: string, date: string, from = "o@a.com") => ({
      order,
      from,
      fromName: "",
      subject: "Order shipped",
      date,
      account: "gmail",
    });
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          mailed("a.com #OLD", "2026-10-17 09:00+00:00"),
          mailed("a.com #EDGE", "2026-10-18 09:00+00:00"),
          mailed("a.com #9", "2026-11-12 09:00+00:00"),
          mailed("mail.a.com #9", "2026-11-13 09:00+00:00", "o@mail.a.com"),
          mailed("a.com #NODATE", ""),
        ],
      },
    };
    expect(storedItems(state, now).items.map((i) => [i.name, i.since])).toEqual([
      ["a.com #EDGE", "2026-10-18"],
      ["a.com #9", "2026-11-12"],
      ["a.com #NODATE", ""],
    ]);
  });

  test("most urgent first: customs, declare, freight, pick-up, then the rest", () => {
    const list = [
      { kind: "ledger-gap", name: null, text: "g", hint: null, since: null },
      { kind: "pick-up", name: null, text: "p", hint: null, since: null },
      { kind: "customs", name: null, text: "c", hint: null, since: null },
      { kind: "pay-freight", name: null, text: "f", hint: null, since: null },
    ] as Item[];
    expect(rank(list).map((i) => i.kind)).toEqual(["customs", "pay-freight", "pick-up", "ledger-gap"]);
    // A token near its end is an errand of the user's, after a stuck parcel and before the ledger's gaps.
    const token = [{ ...list[0] }, { ...list[0], kind: "token" }, { ...list[0], kind: "stuck" }] as Item[];
    expect(rank(token).map((i) => i.kind)).toEqual(["stuck", "token", "ledger-gap"]);
  });
});

describe("near the line", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };

  test("a waiting parcel within 5% under the line, and same-shop parcels that reach it together", () => {
    const near = nearLineItems([view(1, { stage: "expected", declared: 10_800, since: "2026-11-12" })], line);
    expect(near.map((i) => i.kind)).toEqual(["near-line"]);
    expect(near[0]).toMatchObject({ name: "a.com", since: "2026-11-12", of: { forwarder: "boxette", parcel: 1 } });
    expect(itemLine(near[0]!)).toStartWith("a.com: 291.60 GEL today is within");
    const pair = nearLineItems(
      [
        view(2, { stage: "expected", declared: 6_000, splitFlights: false }),
        view(3, { stage: "warehouse", declared: 6_000, splitFlights: false }),
      ],
      line,
    );
    expect(pair.some((i) => i.text.includes("same-store total"))).toBe(true);
    expect(nearLineItems([view(4, { stage: "transit", declared: 10_800 })], line)).toEqual([]);
  });
});

test("same-shop parcels all kept on separate flights raise nothing; a pair that may share one is said once", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };
  const split = nearLineItems([view(2, { stage: "expected", declared: 6_000 }), view(3, { stage: "warehouse", declared: 6_000 })], line);
  expect(split).toEqual([]);
  const shared = nearLineItems(
    [view(2, { stage: "expected", declared: 6_000, splitFlights: false }), view(3, { stage: "warehouse", declared: 6_000 })],
    line,
  );
  expect(shared.filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
});

test("parcels of one shop at two of a forwarder's warehouses never share a flight; a pound parcel near the line is read in pounds", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 3, GBP: 4 } };
  const at = (id: number, origin: string) =>
    view(id, { forwarder: "camex", stage: "warehouse", declared: 6_000, currency: "EUR", splitFlights: false, origin });
  expect(nearLineItems([at(2, "eu"), at(3, "gb")], line)).toEqual([]);
  // One declared before it arrived names no origin yet: it may fly with either, as its filing warned.
  expect(nearLineItems([at(2, ""), at(3, "gb")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  expect(nearLineItems([at(2, "eu"), at(3, "")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  // gb and eu never fly together: the one of no origin may fly with either, so two groups, each said
  // once from its lowest parcel, and never one summing gb and eu.
  const three = nearLineItems([at(2, "gb"), at(3, ""), at(4, "eu")], line).filter((i) => i.text.includes("same-store total"));
  expect(three.map((i) => [i.of?.parcel, i.text.match(/with ([\d, ]+) \(/)?.[1]])).toEqual([
    [2, "3"],
    [3, "4"],
  ]);
  expect(nearLineItems([at(2, "eu"), at(3, "eu")], line).filter((i) => i.text.includes("same-store total"))).toHaveLength(1);
  expect(nearLineItems([view(4, { stage: "expected", declared: 7_200, currency: "GBP" })], line).map((i) => i.text)).toEqual([
    "288.00 GEL today is within 5% of 300; customs uses the NBG rate of the arrival day",
  ]);
});

test("a parcel of no origin between a gb and an eu parcel of one shop is no warning when only all three would reach the line", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 3 } };
  const at = (id: number, origin: string) =>
    view(id, { forwarder: "camex", stage: "warehouse", declared: 4_000, currency: "EUR", splitFlights: false, origin });
  // 120 GEL each: any two make 240, all three 360, and gb and eu never share a flight.
  expect(nearLineItems([at(2, "gb"), at(3, ""), at(4, "eu")], line)).toEqual([]);
});

test("another shop's parcel at the same origin neither joins a group nor hides one", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };
  const of = (id: number, shop: string) => view(id, { stage: "warehouse", declared: 6_000, splitFlights: false, shop });
  const said = nearLineItems([of(1, "b.com"), of(2, "a.com"), of(3, "a.com")], line).filter((i) => i.text.includes("same-store total"));
  expect(said.map((i) => [i.of?.parcel, i.text.match(/with ([\d, ]+) \(/)?.[1]])).toEqual([[2, "3"]]);
});

// A currency the skill holds no rate for: the forwarder has a value, the skill cannot weigh it.
test("a parcel declared in a way the skill cannot read is said, once, and never as NOT DECLARED", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const lines = (over: Partial<ParcelView>) => parcelItems([view(1, over)], now, STAGE_AGE_DAYS).map(itemLine);
  expect(lines({ declared: null })).toEqual(["a.com: its declared value cannot be read: check it against the 300 GEL limit by hand"]);
  expect(lines({ declared: null, notDeclared: true })).toEqual(["a.com: NOT DECLARED"]);
  expect(lines({ declared: 1_000 })).toEqual([]);
});

describe("what reaches status is current and plain", () => {
  const now = Date.parse("2026-11-17T09:00:00Z");
  const fresh = "2026-11-17T08:00:00Z";

  test("a stored unfiled order filed or dismissed since is not raised", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          { order: "a.com #9", from: "o@a.com", fromName: "", subject: "Order shipped", date: fresh, account: "gmail" },
          { order: "b.com #8", from: "o@b.com", fromName: "", subject: "Order shipped", date: fresh, account: "gmail" },
        ],
      },
    };
    const { items } = storedItems(state, now, (u) => u.order !== "a.com #9");
    expect(items.map(itemLine)).toEqual([
      'b.com #8: shipped, not filed — "Order shipped": file it, or `ledger.ts dismiss "b.com #8" --reason …`',
    ]);
  });

  test("an order a relay mailed names the shop by its display name, and the dismissal asks for the shop's own site", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          {
            order: "squarespace.info #1234",
            from: "no-reply@squarespace.info",
            fromName: "Brand Name",
            subject: "Order shipped",
            date: fresh,
            account: "gmail",
          },
        ],
      },
    };
    expect(itemLine(storedItems(state, now).items[0]!)).toBe(
      'Brand Name #1234 (via squarespace.info): shipped, not filed — "Order shipped": file it under the shop\'s own site, which its invoice names, or `ledger.ts dismiss "<that site> #1234" --reason …`',
    );
  });

  test("an order is named by the shop's site, not the address its mail came from", () => {
    const stored = (order: string) => ({
      order,
      from: `x@${order.split(" #")[0]}`,
      fromName: "",
      subject: "Order shipped",
      date: fresh,
      account: "gmail",
    });
    const items = storedItems(
      {
        mail: { at: fresh, unfiled: [stored("account.marketplace.com #77"), stored("orders.shop.co.uk #88"), stored("shop.example #99")] },
      },
      now,
    ).items;
    expect(items.map((i) => i.name)).toEqual(["marketplace.com #77", "shop.co.uk #88", "shop.example #99"]);
    expect(items[0]!.hint).toBe('"Order shipped": file it, or `ledger.ts dismiss "marketplace.com #77" --reason …`');
  });

  test("a shop on a store platform is named by its own host there, so two such shops sharing an order number stay two", () => {
    const stored = (order: string) => ({
      order,
      from: `x@${order.split(" #")[0]}`,
      fromName: "",
      subject: "Order shipped",
      date: fresh,
      account: "gmail",
    });
    const items = storedItems(
      { mail: { at: fresh, unfiled: [stored("small-press.myshopify.com #1001"), stored("mail.zine-shop.myshopify.com #1001")] } },
      now,
    ).items;
    expect(items.map((i) => i.name)).toEqual(["small-press.myshopify.com #1001", "zine-shop.myshopify.com #1001"]);
    expect(items[0]!.hint).toBe('"Order shipped": file it, or `ledger.ts dismiss "small-press.myshopify.com #1001" --reason …`');
  });

  test("a relayed order is named once, without the relay's own words in the shop's name", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [
          {
            order: "getpurpledot.com #PD1",
            from: "no-reply@getpurpledot.com",
            fromName: "Brand Name via Purple Dot",
            subject: "Your pre-order has shipped",
            date: fresh,
            account: "gmail",
          },
        ],
      },
    };
    expect(itemLine(storedItems(state, now).items[0]!)).toBe(
      'Brand Name #PD1 (via getpurpledot.com): shipped, not filed — "Your pre-order has shipped": file it under the shop\'s own site, which its invoice names, or `ledger.ts dismiss "<that site> #PD1" --reason …`',
    );
  });

  test("a subject is shown at most 80 characters long", () => {
    const state = {
      mail: {
        at: fresh,
        unfiled: [{ order: "a.com #9", from: "o@a.com", fromName: "", subject: "z".repeat(300), date: fresh, account: "gmail" }],
      },
    };
    expect(storedItems(state, now).items[0]!.hint).toStartWith(`"${"z".repeat(79)}…": `);
  });

  test("a line is the name, the fact, then the hint; a part an item lacks is left out", () => {
    const item = (over: Partial<Item>): Item => ({ kind: "notes", name: "n", text: "t", hint: "h", since: null, ...over });
    expect(itemLine(item({}))).toBe("n: t — h");
    expect(itemLine(item({ name: null }))).toBe("t — h");
    expect(itemLine(item({ hint: null }))).toBe("n: t");
  });
});

// Every subject here was an order's or a parcel's mail in the first user's month of 26-11-2026, ids and names made up.
test("a subject says the parcel has left the shop, or does not: what tells an order to file from one still waiting", () => {
  const shipped = [
    'Shipped: "Old World Christmas..." and 1 more item',
    'Delivered: "Old World Christmas..."',
    "Dispatched: ‘Pocket Sampler...’",
    "Your Etsy Order Shipped (Receipt 1000000001)",
    "A shipment from order #1001 is on the way",
    "A shipment from order #1001 is out for delivery",
    "Brand Name: Order Shipped #01001",
    "Your order has been shipped!",
    "Brand Name tracking number for order #10000001",
    "Good Design Is On Its Way",
    "Your parcel from Brand Name is on its way",
    "Your items are on their way",
    "Shipping confirmation for order 1001-A",
    "It's here! Your order from BrandName has been delivered.",
    "YOUR ORDER HAS BEEN DESPATCHED",
    "Your Crystals Are In The Mail!",
  ];
  const waiting = [
    'Ordered: "Wireless Wrist Rest..."',
    "Brand Name is preparing your pre-order #PD10000001",
    "Shipping soon: Art Cards",
    "Delivery estimate update for your order #100-1000000-1000001",
    "Thank you for your order!",
    "Order #1001 confirmed",
    "Your pre-order 01001: Art for Animation",
    "Your Etsy Purchase from BrandName (1000000001)",
    "Backorder Notice",
    "",
  ];
  shipped.forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, true]));
  waiting.forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, false]));
});

// The same two mails of 08-12-2026: "versandbereit" is ready to ship, "versandt" is shipped.
test("a German subject says shipped once the parcel has left, not while it is being readied", () => {
  [
    "Ihre Bestellung #M0000000007 wurde versandt",
    "Ihr Paket wurde versendet",
    "Ihre Sendung ist unterwegs",
    "Ihr Paket wurde zugestellt",
  ].forEach((subject) => expect([subject, saysShipped(subject)]).toEqual([subject, true]));
  ["Ihre Bestellung #M0000000007 ist versandbereit", "Bestellbestätigung #M0000000007"].forEach((subject) =>
    expect([subject, saysShipped(subject)]).toEqual([subject, false]),
  );
});
