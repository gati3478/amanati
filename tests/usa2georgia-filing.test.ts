// Offline tests for filing through USA2Georgia: what a declaration is made of (usa2georgia-rules.ts),
// every decision of a filing (usa2georgia-plan.ts), and the command against the stand-in on
// loopback in the sealed harness. No answer to a write has been seen live: the stand-in's are
// shaped after the web app's script (tests/fake-usa2georgia.ts says so).

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { NotFiled } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { FIRST_USER } from "./specs.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import {
  changesAgainst,
  commentAction,
  parcelComment,
  planU2gFiling,
  type U2gFacts,
} from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-plan.ts";
import {
  codeOf,
  parseCodes,
  parseComment,
  parseReading,
  parseShops,
  parseStored,
  type Stored,
  type U2gParcel,
} from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-rules.ts";
import { CODES, SHOPS, startFakeU2g, type FakeU2g } from "./fake-usa2georgia.ts";
import { fakeBin, ledgerFile, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";
import { BUN_FLAGS } from "../plugin/skills/amanati/scripts/core/launch.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const TRACK = "TBA000000000007";
const ROOM = "UG0000";
const SHIP_TO = ["A Reader", "1 Warehouse Dr", `${ROOM} X`, "New Castle, DE 19720", "United States"];
const LINE_300 = { limitGel: 300, rates: { GBP: 3.5, EUR: 3.1, USD: 2.7 } };
const NEW_ID = 20000900;

type L = { price: number; qty?: number; categoryId?: unknown; otherParcel?: boolean; title?: string };
const order = (lines: L[], money: Record<string, unknown> = {}) => {
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  return {
    shop: "books.example",
    orderId: "B-1",
    currency: "USD",
    lines: lines.map((l) => ({ title: "A book", qty: 1, categoryId: 4901, ...l })),
    tax: 0,
    shipping: 0,
    total: items / 100,
    ...money,
  };
};
const raw = (lines: L[] = [{ price: 39 }], over: Record<string, unknown> = {}, money: Record<string, unknown> = {}) => ({
  trackCode: TRACK,
  shipTo: SHIP_TO,
  invoice: "/x/invoice.pdf",
  orders: [order(lines, money)],
  ...over,
});
const parcel = (over: Partial<U2gParcel> = {}): U2gParcel => ({
  id: 20000001,
  stage: "expected",
  track: TRACK,
  alias: null,
  shop: "books.example",
  comment: null,
  priced: true,
  declared: 3900,
  currency: "USD",
  origin: "DELAWARE",
  flight: null,
  shipment: null,
  ...over,
});
const STORED: Stored = { shop: "books.example", items: [{ code: "4901", unitPrice: 3900, unitCount: 1 }] };

const facts = (spec: unknown, over: Partial<U2gFacts> = {}): U2gFacts => ({
  cmd: "create",
  id: null,
  spec: parseSpec(spec),
  own: { id: "usa2georgia", name: "USA2Georgia", roomCodes: [ROOM] },
  others: [{ id: "boxette", name: "Boxette", roomCodes: ["BX0000"] }],
  parcels: [],
  codes: parseCodes(CODES),
  shops: SHOPS,
  stored: null,
  line: LINE_300,
  policy: FIRST_USER,
  ...over,
});
const plan = (spec: unknown = raw(), over: Partial<U2gFacts> = {}) => planU2gFiling(facts(spec, over));
const refused = (spec: unknown, msg: RegExp | string, over: Partial<U2gFacts> = {}) => expect(() => plan(spec, over)).toThrow(msg);
const updating = (p: U2gParcel = parcel(), stored: Stored = STORED): Partial<U2gFacts> => ({
  cmd: "update",
  id: p.id,
  parcels: [p],
  stored,
});

describe("what a declaration is made of", () => {
  test("a product code is the list's own: a stored number gets its leading zero back, a suffix and a long code stay", () => {
    expect([602, 3303, "0902", " 8519-1 ", 21011100000, "961400"].map(codeOf)).toEqual([
      "0602",
      "3303",
      "0902",
      "8519-1",
      "21011100000",
      "961400",
    ]);
    expect([null, undefined, "", " ", 1.5, -1, {}].map(codeOf)).toEqual(Array(7).fill(null));
  });

  test("the product codes, by code; a list that is empty or holds a row without a code or a name is a changed API", () => {
    expect([
      ...parseCodes([
        { code: "0902", description: " Tea " },
        { code: 3303, description: "Perfumery" },
      ]),
    ]).toEqual([
      ["0902", "Tea"],
      ["3303", "Perfumery"],
    ]);
    for (const bad of [[], null, { codes: [] }, [{ code: "0902" }], [{ description: "Tea" }], [null], [{ code: "", description: "Tea" }]]) {
      expect(() => parseCodes(bad)).toThrow("USA2Georgia's list of product codes did not read as expected: its API changed");
    }
  });

  test("the shops a search gives; another shape is a changed API", () => {
    expect(parseShops({ shippers: [{ id: 108, name: " books.example " }] })).toEqual([{ id: 108, name: "books.example" }]);
    expect(parseShops({ shippers: [] })).toEqual([]);
    for (const bad of [null, [], { shippers: [{ id: "108", name: "x" }] }, { shippers: [{ id: 1 }] }, { shippers: [null] }]) {
      expect(() => parseShops(bad)).toThrow("USA2Georgia's list of shops did not read as expected");
    }
  });

  test("a stored declaration, its numeric codes as read live (a suffixed code as a string is a guess): its shop, and each item's code, unit price in cents and count", () => {
    const live = {
      declaration: {
        online: 1,
        shipper: "books.example",
        currencyCode: "USD",
        currencySymbol: "$",
        products: [
          { code: 3303, unitPrice: 4.5, unitCount: 1 },
          { code: 602, unitPrice: 4.35, unitCount: 2 },
          { code: "8519-1", unitPrice: 20, unitCount: 1 },
        ],
      },
    };
    expect(parseStored(live)).toEqual({
      shop: "books.example",
      items: [
        { code: "3303", unitPrice: 450, unitCount: 1 },
        { code: "0602", unitPrice: 435, unitCount: 2 },
        { code: "8519-1", unitPrice: 2000, unitCount: 1 },
      ],
    });
  });

  test("no declaration, or one without products, is an empty one; a malformed item is a changed API", () => {
    expect([
      parseStored({ declaration: null }),
      parseStored({}),
      parseStored({ declaration: { shipper: "", products: [] } }),
      parseStored({ declaration: { shipper: " " } }),
    ]).toEqual(Array(4).fill({ shop: null, items: [] }));
    const item = (over: object) => ({ declaration: { shipper: "x", products: [{ code: 3303, unitPrice: 4.5, unitCount: 1, ...over }] } });
    for (const bad of [
      null,
      { declaration: "none" },
      { declaration: { products: "none" } },
      item({ unitPrice: "4,5" }),
      item({ unitPrice: 4.505 }),
      item({ unitPrice: -1 }),
      item({ unitCount: 0 }),
      item({ unitCount: 1.5 }),
      item({ code: null }),
      { declaration: { products: [null] } },
    ]) {
      expect(() => parseStored(bad)).toThrow("USA2Georgia's stored declaration did not read as expected");
    }
  });

  test("the AI's reading, under either name the web app's script looks for; an answer without one is none", () => {
    const products = [
      { category: " Perfumery ", price: "4.50", quantity: "2.7" },
      null,
      { category: "Toys", price: 29.95 },
      { price: "n/a", quantity: 0 },
    ];
    const read = [
      { category: "Perfumery", unitPrice: 450, unitCount: 2 },
      { category: "Toys", unitPrice: 2995, unitCount: 1 },
      { category: "?", unitPrice: null, unitCount: 1 },
    ];
    expect(parseReading({ order: { aiData: [{ products }] } })).toEqual(read);
    expect(parseReading({ aiData: [{ products: products.slice(0, 2) }, { products: products.slice(2) }, {}, null] })).toEqual(read);
    expect([parseReading({}), parseReading(null), parseReading({ order: {} }), parseReading({ aiData: "soon" })]).toEqual([
      null,
      null,
      null,
      null,
    ]);
    expect(parseReading({ aiData: [] })).toEqual([]);
  });
});

describe("a filing's plan", () => {
  test("create: the site's shop by its exact name, the warehouse of the invoice's money, one item per line", () => {
    const p = plan(raw([{ price: 39 }, { price: 9, categoryId: 902, title: "Tea" }]));
    expect(p.body).toEqual({
      shipper: 108,
      shipperName: "books.example",
      country: "DELAWARE",
      items: [
        { code: "4901", unitPrice: 3900, unitCount: 1 },
        { code: "0902", unitPrice: 900, unitCount: 1 },
      ],
    });
    expect([p.trackCode, p.uploads, p.changes, p.declaration.declaredCents]).toEqual([TRACK, true, null, 4800]);
    expect(p.ledger).toEqual({
      forwarder: "usa2georgia",
      trackCode: TRACK,
      currency: "USD",
      declared: 4800,
      lines: [
        { key: "books.example #B-1 /1", title: "A book", qty: 1, paid: 3900, declared: 3900, categoryId: 4901 },
        { key: "books.example #B-1 /2", title: "Tea", qty: 1, paid: 900, declared: 900, categoryId: 902 },
      ],
    });
  });

  test("a line's quantity is its count; a total that does not divide to the cent is two items, the leftover cents one each on as many units: count and total both hold", () => {
    const p = plan(
      raw(
        [
          { price: 30, qty: 3 },
          { price: 10, qty: 3 },
        ],
        {},
        { tax: 4, total: 44 },
      ),
    );
    expect(p.body.items).toEqual([
      { code: "4901", unitPrice: 1100, unitCount: 3 },
      { code: "4901", unitPrice: 367, unitCount: 2 },
      { code: "4901", unitPrice: 366, unitCount: 1 },
    ]);
    expect(p.body.items.reduce((s, i) => s + i.unitPrice * i.unitCount, 0)).toBe(p.declaration.declaredCents);
    expect(p.body.items.reduce((s, i) => s + i.unitCount, 0)).toBe(6);
    expect(p.warnings).toEqual([]);
    // What was paid before tax is the ledger's `paid`; the declared value holds the tax.
    expect(p.ledger.lines.map((l) => [l.paid, l.declared])).toEqual([
      [3000, 3300],
      [1000, 1100],
    ]);
  });

  test("an order in euros goes to the Greek warehouse; one in money no warehouse declares in is refused", () => {
    expect(plan({ ...raw(), orders: [{ ...order([{ price: 39 }]), currency: "EUR" }] }).body.country).toBe("GREECE");
    refused(
      { ...raw(), orders: [{ ...order([{ price: 39 }]), currency: "GBP" }] },
      "USA2Georgia has no warehouse this skill knows for an order in GBP",
    );
  });

  test("a line in another box is neither declared nor recorded here", () => {
    const p = plan(raw([{ price: 39 }, { price: 9, otherParcel: true }]));
    expect([p.body.items.length, p.ledger.lines.length, p.declaration.declaredCents]).toEqual([1, 1, 3900]);
  });

  test("the address gate comes first: no address on a create, another forwarder's, no forwarder's", () => {
    refused(raw([{ price: 39 }], { shipTo: undefined }), "create needs shipTo");
    const elsewhere = (shipTo: string[]) => {
      try {
        plan({ ...raw([{ price: 39, categoryId: 1 }]), shipTo });
      } catch (e) {
        return e instanceof NotFiled ? [e.reason, e.forwarder] : String(e);
      }

      return "filed";
    };
    expect(elsewhere(["A Reader", "BX0000 Unit 2", "Newark, DE"])).toEqual(["ships to Boxette", "Boxette"]);
    expect(elsewhere(["A Reader", "1 Main St", "Portland, OR"])).toEqual(["ships to an address with no forwarder's room code", null]);
  });

  test("refused: services, a code the list lacks or none, a suffixed code's parent that is not listed, a line declared at nothing", () => {
    refused(raw([{ price: 39 }], { services: [113] }), "USA2Georgia has no services to choose");
    expect(plan(raw([{ price: 39 }], { services: [] })).body.items.length).toBe(1);
    refused(
      raw([{ price: 39, categoryId: 1234 }]),
      "orders[0].lines[0]: categoryId must be one of USA2Georgia's product codes (`usa2georgia.ts categories`), got 1234",
    );
    refused(raw([{ price: 39, categoryId: undefined }]), /categoryId must be one of USA2Georgia's product codes .* got null/);
    refused(raw([{ price: 39, categoryId: 8519 }]), /got 8519/);
    refused(
      raw([{ price: 39 }, { price: 0 }]),
      "orders[0].lines[1]: less than a cent a unit is declared for it after its discount and credit, and USA2Georgia takes no item at 0",
    );
    refused(raw([{ price: 39 }, { price: 0.02, qty: 3 }]), /lines\[1\]: less than a cent a unit/);
  });

  test("refused: a shop the site does not list by that exact name, naming what it does list", () => {
    refused(
      raw(),
      "USA2Georgia lists no shop named books.example (it has books.example.ca): declare this parcel at its site, then `ledger-add`",
      { shops: [SHOPS[1]!] },
    );
    refused(raw(), "USA2Georgia lists no shop named books.example: declare this parcel at its site", { shops: [] });
    expect(plan(raw(), { shops: [{ id: 7, name: "Books.Example" }] }).body).toMatchObject({ shipper: 7, shipperName: "Books.Example" });
  });

  test("refused: no track code, one already in the account (either form of a USPS code), a create without an invoice", () => {
    refused(raw([{ price: 39 }], { trackCode: undefined }), "USA2Georgia takes no new parcel without a track code");
    refused(raw(), `track code ${TRACK} is already on parcel 20000005: \`update 20000005\` instead`, {
      parcels: [parcel({ id: 20000005 })],
    });
    refused(raw([{ price: 39 }], { trackCode: "9400100000000000000017" }), /already on parcel 20000001/, {
      parcels: [parcel({ track: "420197209400100000000000000017" })],
    });
    refused(raw([{ price: 39 }], { invoice: null }), "create needs an invoice file");
  });

  test("a parcel already holding the track code is sent to `update` only where `update` would take it", () => {
    // Of those it would take, only one at the warehouse the order's money names: a parcel's warehouse is fixed.
    const twin = (over: Partial<U2gParcel>) => {
      try {
        plan(raw(), { parcels: [parcel({ id: 20000005, ...over })] });
      } catch (e) {
        return (e as Error).message.replace(`track code ${TRACK} is already on parcel 20000005`, "");
      }

      return "filed";
    };
    expect([
      twin({}),
      twin({ stage: "warehouse", priced: false, declared: null }),
      twin({ stage: "warehouse" }),
      twin({ stage: "delivered" }),
      twin({ origin: "GREECE", currency: "EUR" }),
      twin({ origin: "TURKEY", currency: null, priced: false, declared: null }),
    ]).toEqual([
      ": `update 20000005` instead",
      ": `update 20000005` instead",
      ", warehouse and declared",
      ", delivered and declared",
      ", at its GREECE warehouse",
      ", at its TURKEY warehouse",
    ]);
  });

  test("a parcel's second track code is its own too: no order is added again under it, and an update's spec may give either", () => {
    const second = "9400100000000000000017";
    const two = parcel({ alias: second });
    refused(raw([{ price: 39 }], { trackCode: second }), `track code ${second} is already on parcel 20000001`, { parcels: [two] });
    refused(raw([{ price: 39 }], { trackCode: `42019720${second}` }), "already on parcel 20000001", { parcels: [two] });
    expect(plan(raw([{ price: 39 }], { trackCode: second }), updating(two)).trackCode).toBe(TRACK);
    refused(
      raw([{ price: 39 }], { trackCode: "TBA000000000008" }),
      `parcel 20000001's track code is ${TRACK}: no call changes it`,
      updating(two),
    );
    // One the site lists with no main code is known by the second.
    expect(plan(raw([{ price: 39 }], { trackCode: undefined }), updating(parcel({ track: null, alias: second }))).trackCode).toBe(second);
  });

  test("update: a parcel still expected is declared again; its track code is its own, and what differs is listed", () => {
    const same = plan(raw([{ price: 39 }], { trackCode: undefined, shipTo: undefined, invoice: null }), updating());
    expect([same.trackCode, same.uploads, same.changes]).toEqual([TRACK, false, []]);
    const changed = plan(
      raw([{ price: 35 }, { price: 9, categoryId: 3303 }]),
      updating(parcel(), { shop: "Old.Example", items: STORED.items }),
    );
    expect(changed.changes).toEqual(['shop: "Old.Example" → "books.example"', "items: 4901 1 × 39.00 → 4901 1 × 35.00, 3303 1 × 9.00"]);
    expect(plan(raw(), updating(parcel(), { shop: null, items: [] })).changes).toEqual([
      'shop: null → "books.example"',
      "items: none → 4901 1 × 39.00",
    ]);
  });

  test("update: the track code is the parcel's own, in the form the site holds, whichever form the spec gives", () => {
    const long = parcel({ track: "420197209400100000000000000017" });
    const own = plan(raw([{ price: 39 }], { trackCode: undefined }), updating(long)).trackCode;
    expect(plan(raw([{ price: 39 }], { trackCode: "9400100000000000000017" }), updating(long)).trackCode).toBe(own);
    expect(own).not.toBe("9400100000000000000017");
  });

  test("update refused: a parcel not listed, one declared and past expected, another track code, another warehouse's money, a declaration not read", () => {
    refused(raw(), "no parcel 20000009 in this account's lists", { cmd: "update", id: 20000009, parcels: [parcel()], stored: STORED });
    refused(
      raw(),
      "parcel 20000001 is transit and already declared: USA2Georgia takes no change to a declaration once it has the parcel",
      updating(parcel({ stage: "transit" })),
    );
    refused(
      raw([{ price: 39 }], { trackCode: "TBA000000000008" }),
      `parcel 20000001's track code is ${TRACK}: no call changes it`,
      updating(),
    );
    refused(
      raw(),
      "parcel 20000001 is at USA2Georgia's GREECE warehouse, which does not declare in USD",
      updating(parcel({ origin: "GREECE", currency: "EUR" })),
    );
    refused(
      raw(),
      "parcel 20000001 is at USA2Georgia's TURKEY warehouse, which does not declare in USD",
      updating(parcel({ origin: "TURKEY", currency: null, declared: null })),
    );
    refused(raw(), "parcel 20000001's declaration was not read", { cmd: "update", id: 20000001, parcels: [parcel()], stored: null });
  });

  test("update: a parcel that was never declared is declared at any stage", () => {
    expect(
      plan(raw(), updating(parcel({ stage: "transit", priced: false, declared: null }), { shop: null, items: [] })).body.items.length,
    ).toBe(1);
  });

  test("warnings: at the customs line, and same-store parcels waiting at the same warehouse only", () => {
    expect(plan(raw([{ price: 120 }])).warnings).toEqual([
      "324.00 GEL at NBG 2.7 reaches the 300 GEL limit: customs will charge this parcel",
    ]);
    const waiting = (origin: string) =>
      plan(raw([{ price: 60 }]), { parcels: [parcel({ id: 20000002, track: "TBA000000000002", declared: 6000, origin })] }).warnings;
    expect(waiting("DELAWARE").length).toBe(1);
    expect(waiting("DELAWARE")[0]).toContain("20000002");
    expect(waiting("GREECE")).toEqual([]);
    // An update's own parcel is not its neighbour; just under the line is said too.
    expect(plan(raw([{ price: 60 }]), updating(parcel({ declared: 6000 }), { shop: "books.example", items: [] })).warnings).toEqual([]);
    expect(plan(raw([{ price: 108 }])).warnings.length).toBe(1);
  });

  test("what differs between a stored declaration and one to send: the shop without regard to case, the items in order", () => {
    const body = { shipper: 108, shipperName: "books.example", country: "DELAWARE", items: STORED.items };
    expect(changesAgainst({ shop: "BOOKS.example", items: STORED.items }, body)).toEqual([]);
    expect(changesAgainst(STORED, { ...body, items: [{ code: "4901", unitPrice: 1950, unitCount: 2 }] })).toEqual([
      "items: 4901 1 × 39.00 → 4901 2 × 19.50",
    ]);
    expect(changesAgainst(STORED, { ...body, items: [{ code: "3303", unitPrice: 3900, unitCount: 1 }] }).length).toBe(1);
    const two = [
      { code: "4901", unitPrice: 3900, unitCount: 1 },
      { code: "0902", unitPrice: 900, unitCount: 2 },
    ];
    expect(changesAgainst({ shop: "books.example", items: [two[1]!, two[0]!] }, { ...body, items: two })).toEqual([]);
  });
});

describe("a parcel's comment", () => {
  const line = (key: string, title: string, qty = 1) => ({ key, title, qty });

  test('each order\'s items, a count only above one, then the order; several orders in the order first met, joined by "; "', () => {
    expect(parcelComment([line("scents.example #2886 /1", "Cedar Mist")])).toBe("Cedar Mist · scents.example #2886");
    expect(
      parcelComment([
        line("scents.example #2925 /1", "Wonderwood"),
        line("scents.example #2925 /2", "Hinoki"),
        line("scents.example #2925 /3", "Tears", 2),
      ]),
    ).toBe("Wonderwood, Hinoki, Tears ×2 · scents.example #2925");
    const two = [line("b.example #2 /1", "Kettle"), line("a.example #1 /1", "Tea", 3), line("b.example #2 /2", "Mug")];
    expect(parcelComment(two)).toBe("Kettle, Mug · b.example #2; Tea ×3 · a.example #1");
  });

  test("a title's runs of spaces are one; an empty title is left out, and an order of none is named alone", () => {
    expect(parcelComment([line("a.example #1 /1", "  Green\n tea  "), line("a.example #1 /2", " ", 2)])).toBe("Green tea · a.example #1");
    expect(parcelComment([line("a.example #1 /1", "")])).toBe("a.example #1");
  });

  test("a filing's comment holds only the lines in this box", () => {
    expect(
      plan(
        raw([
          { price: 39, title: "Kept" },
          { price: 9, otherParcel: true, title: "Away" },
        ]),
      ).comment,
    ).toBe("Kept · books.example #B-1");
    const second = { ...order([{ price: 9, title: "Tea", qty: 2 }]), orderId: "B-2" };
    expect(plan({ ...raw(), orders: [order([{ price: 39 }]), second] }).comment).toBe(
      "A book · books.example #B-1; Tea ×2 · books.example #B-2",
    );
  });

  test("written where the parcel has none or one an earlier filing gave it; the same text is already set, any other is the user's and kept", () => {
    const written = new Set(["x", "old x"]);
    expect([null, "x", "old x", "old x, for mum", "mine"].map((current) => commentAction(current, "x", written))).toEqual([
      "write",
      "already set",
      "replace (ours)",
      "kept (yours)",
      "kept (yours)",
    ]);
  });

  test("a parcel's detail gives its comment, none when null, absent or blank; another shape is a changed API", () => {
    expect([
      parseComment({ package: { comment: " fragile " } }),
      parseComment({ package: { comment: null } }),
      parseComment({ package: {} }),
      parseComment({ package: { comment: "  " } }),
    ]).toEqual(["fragile", null, null, null]);
    for (const bad of [null, {}, { package: null }, { package: { comment: 7 } }]) {
      expect(() => parseComment(bad)).toThrow("USA2Georgia's parcel did not read as expected");
    }
  });
});

describe("the command", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const WAITING = { packageId: 20000001, tracking: TRACK, shipperName: "books.example", price: "39.00" };
  const site = (over: Partial<FakeU2g> = {}): FakeU2g => ({ email: USER, password: PASSWORD, ...over });

  function setup(state: FakeU2g = site(), ledger: object[] = []) {
    const fake = startFakeU2g(state);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://core.usa2georgia.com/"] })}'`);
    writeFileSync(
      join(dir, "profile.toml"),
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["${ROOM}"]\napi = "${fake.url}"\n\n[forwarders.elsewhere]\nname = "Elsewhere"\nroom_codes = ["BX0000"]\n`,
    );
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 a book");
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), `${ledger.map((e) => JSON.stringify(e)).join("\n")}\n`);
    }

    // The spec's invoice is the file of that name in the test's folder.
    const spec = (body: Record<string, unknown> = raw()) => {
      writeFileSync(
        join(dir, "spec.json"),
        JSON.stringify({ ...body, invoice: body.invoice === null ? null : join(dir, basename(String(body.invoice))) }),
      );
      return join(dir, "spec.json");
    };
    const entries = (): Record<string, unknown>[] =>
      existsSync(ledgerFile(dir))
        ? readFileSync(ledgerFile(dir), "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [];
    const writes = () => fake.requests.filter((r) => r.method === "POST" && r.path !== "auth/login");
    return {
      dir,
      fake,
      state,
      spec,
      entries,
      writes,
      run: (args: string[], script = "usa2georgia.ts") => runScript(script, args, env),
      start: (args: string[]) =>
        Bun.spawn([process.execPath, ...BUN_FLAGS, join(SCRIPTS, "usa2georgia.ts"), ...args], { env, stdout: "ignore", stderr: "ignore" }),
    };
  }

  test("categories: every product code with its name, and under it what the ledger filed there under that code", async () => {
    const filed = {
      at: "2026-01-01T00:00:00Z",
      parcel: 20000001,
      event: "create",
      trackCode: TRACK,
      currency: "USD",
      declared: 4800,
      lines: [
        { key: "books.example #B-1 /1", title: "A book", qty: 1, paid: 3900, declared: 3900, categoryId: 4901 },
        { key: "books.example #B-1 /2", title: "Green tea", qty: 1, paid: 900, declared: 900, categoryId: 902 },
      ],
    };
    const s = setup(site(), [
      { ...filed, forwarder: "usa2georgia" },
      {
        ...filed,
        forwarder: "camex",
        parcel: 20000002,
        lines: [{ ...filed.lines[0], key: "books.example #B-2 /1", title: "Elsewhere", categoryId: 3303 }],
      },
    ]);
    const named = await s.run(["categories"]);
    expect(named.out.trim().split("\n")).toEqual([
      "0902  Tea",
      "      filed: Green tea",
      "3303  Perfumery",
      "4901  Printed Books",
      "      filed: A book",
      "8519-1  Audio equipment parts",
      "9503  Toys",
    ]);
    // `codes`, its name before 4.5.0, is refused with its replacement, and usage no longer names it.
    expect(await s.run(["codes"])).toEqual({ code: 1, out: "", err: "usa2georgia: codes is now usa2georgia.ts categories\n" });
    const usage = (await s.run(["nope"])).err;
    expect(usage).toContain("| categories |");
    expect(usage).not.toContain("codes");
  });

  test("create previews the declaration and sends nothing", async () => {
    const s = setup();
    const r = await s.run(["create", s.spec(raw([{ price: 39 }, { price: 9, categoryId: 902, qty: 2, title: "Tea" }]))]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("declared 48.00 USD = 129.60 GEL at NBG 2.7 (limit 300 GEL)");
    // Just under the line it is said under it: 299.997 GEL, cut to the tetri.
    const under = await s.run(["create", s.spec(raw([{ price: 111.11 }]))]);
    expect(under.out).toContain("declared 111.11 USD = 299.99 GEL at NBG 2.7 (limit 300 GEL)");
    expect(r.out).toContain(`track code ${TRACK}, warehouse DELAWARE, shop books.example (108)`);
    expect(r.out).toContain("  4901 Printed Books: 1 × 39.00\n  0902 Tea: 2 × 4.50\n");
    expect(r.out).toContain(
      'invoice.pdf, uploaded once the declaration is stored, for the site\'s AI to read\ncomment: "A book, Tea ×2 · books.example #B-1", written last unless the parcel has its own\n',
    );
    expect(r.out.trim().endsWith("nothing sent: on the user's yes, run it again with --yes")).toBe(true);
    expect([s.writes(), s.entries()]).toEqual([[], []]);
  });

  test("postage the profile declares reaches the command: in the items' prices", async () => {
    const s = setup();
    const profile = join(s.dir, "profile.toml");
    writeFileSync(profile, readFileSync(profile, "utf8").replace("shipping = false", "shipping = true"));
    const r = await s.run(["create", s.spec(raw([{ price: 39 }], {}, { shipping: 5, total: 44 }))]);
    expect(r.out).toContain("  4901 Printed Books: 1 × 44.00\n");
  });

  test("create --yes: the track code is added, the parcel found by it and declared, the entry recorded, the invoice uploaded and the AI's reading printed", async () => {
    const s = setup(
      site({
        awaiting: [{ packageId: 20000002, tracking: "TBA000000000002", shipperName: "toys.example", price: null }],
        reading: [
          { category: "Printed Books", price: "39.00", quantity: "1" },
          { category: "Tea", price: "4.5", quantity: 2 },
        ],
      }),
    );
    const r = await s.run(["create", s.spec(raw([{ price: 39 }, { price: 9, categoryId: 902, qty: 2, title: "Tea" }])), "--yes"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(s.writes().map((w) => w.path)).toEqual([
      "packages",
      `packages/${NEW_ID}/declare`,
      `packages/${NEW_ID}/orders`,
      `packages/${NEW_ID}/comment`,
    ]);
    expect(s.writes()[0]!.body).toEqual({ tracking: TRACK, country: "DELAWARE" });
    expect(s.writes()[1]!.body).toEqual({
      shipper: 108,
      shipperName: "books.example",
      country: "DELAWARE",
      items: [
        { code: "4901", unitPrice: 39, unitCount: 1 },
        { code: "0902", unitPrice: 4.5, unitCount: 2 },
      ],
    });
    expect(s.writes()[2]!.body).toEqual({ file: Buffer.from("%PDF-1.4 a book").toString("base64"), extension: "pdf", analyze: true });
    expect(s.writes()[3]!.body).toEqual({ comment: "A book, Tea ×2 · books.example #B-1" });
    expect(s.entries()).toMatchObject([
      {
        forwarder: "usa2georgia",
        parcel: NEW_ID,
        event: "create",
        trackCode: TRACK,
        declared: 4800,
        lines: [{ categoryId: 4901 }, { categoryId: 902 }],
      },
    ]);
    expect(r.out).toBe(
      `invoice on file\nthe site's AI read it as:\n  Printed Books: 1 × 39.00\n  Tea: 2 × 4.50\ncomment on file: "A book, Tea ×2 · books.example #B-1"\nfiled: ${NEW_ID}  ${TRACK}  books.example  $48.00\n`,
    );
    // The declaration is read back once, last: no answer to a write has been seen.
    expect(s.fake.requests.at(-1)).toMatchObject({ method: "GET", path: `packages/${NEW_ID}/declaration` });
    expect(s.state.declarations?.[NEW_ID]?.products).toEqual([
      { code: 4901, unitPrice: 39, unitCount: 1 },
      { code: 902, unitPrice: 4.5, unitCount: 2 },
    ]);
  });

  test("the AI's reading is a cross-check: another total, or a price it could not read, is a warning on a filing that stands; no reading is said", async () => {
    const differs = setup(site({ reading: [{ category: "Printed Books", price: "44.99", quantity: 1 }] }));
    const r = await differs.run(["create", differs.spec(), "--yes"]);
    expect([r.code, r.err.trim()]).toEqual([
      0,
      "usa2georgia: warning: the site's AI reads the invoice at $44.99, the declaration is $39.00: look at both; `update` corrects the declaration",
    ]);
    expect(differs.entries().length).toBe(1);
    const unread = setup(
      site({
        reading: [
          { category: "Printed Books", price: "39.00", quantity: 1 },
          { category: "Toys", price: "", quantity: 1 },
        ],
      }),
    );
    expect((await unread.run(["create", unread.spec(), "--yes"])).err).toContain(
      "the site's AI reads the invoice at $39.00, the declaration is $39.00",
    );
    const nothing = setup(site({ reading: [{ category: "Printed Books", price: "0", quantity: 1 }] }));
    expect((await nothing.run(["create", nothing.spec(), "--yes"])).err).toContain(
      "the site's AI reads the invoice at $0.00, the declaration is $39.00",
    );
    for (const reading of [null, []]) {
      const none = setup(site({ reading }));
      const out = await none.run(["create", none.spec(), "--yes"]);
      expect([out.code, out.err, out.out.split("\n").slice(0, 2)]).toEqual([
        0,
        "",
        ["invoice on file", "the site's AI gave no reading of it"],
      ]);
    }
  });

  test("an unclear answer to the track code: the lists decide. Added, the filing goes on; not added, it stops with nothing declared", async () => {
    const applied = setup(site({ break: { path: "packages", applied: true } }));
    const r = await applied.run(["create", applied.spec(), "--yes"]);
    expect([r.code, applied.writes().length, applied.entries().length]).toEqual([0, 4, 1]);
    const lost = setup(site({ break: { path: "packages", applied: false } }));
    const stopped = await lost.run(["create", lost.spec(), "--yes"]);
    expect(stopped.code).toBe(1);
    expect(stopped.err.trim()).toMatch(
      /^usa2georgia: HTTP 502, but the parcel was not found in the lists, and nothing is declared: run `list`; if it shows the parcel, `update <id> .*spec\.json --yes` declares it, else run this again$/,
    );
    expect([lost.writes().map((w) => w.path), lost.entries()]).toEqual([["packages"], []]);
    // A 200 that does not say success is no success: unclear, as any answer not known.
    const soft = setup(site({ soft: "packages" }));
    expect((await soft.run(["create", soft.spec(), "--yes"])).err.trim()).toMatch(
      /^usa2georgia: HTTP 200 Try later, but the parcel was not found in the lists/,
    );
    expect(soft.writes().length).toBe(1);
  });

  test("a list that cannot be read after the track code is sent stops naming `list` and `update`, with nothing declared", async () => {
    const s = setup(site({ failAfterWrite: "packages/awaiting" }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toMatch(
      /^usa2georgia: the track code was sent, but the parcel was not found in the lists, and nothing is declared: run `list`; if it shows the parcel, `update <id> .*spec\.json --yes` declares it, else run this again$/,
    );
    expect([s.writes().map((w) => w.path), s.entries()]).toEqual([["packages"], []]);
  });

  test("a 4xx answer to the track code without the API's own refusal is unclear: the lists decide", async () => {
    const s = setup(site({ break: { path: "packages", applied: false, status: 403 } }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toMatch(/^usa2georgia: HTTP 403, but the parcel was not found in the lists, and nothing is declared/);
    const applied = setup(site({ break: { path: "packages", applied: true, status: 403 } }));
    expect([(await applied.run(["create", applied.spec(), "--yes"])).code, applied.entries().length]).toEqual([0, 1]);
  });

  test("a session ended at the track code is said as such, not as a refusal: nothing else is sent", async () => {
    const s = setup(site({ endSessionAt: "packages" }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, r.err.trim()]).toEqual([1, "usa2georgia: USA2Georgia ended the session before the track code was sent"]);
    expect([s.writes().map((w) => w.path), s.entries()]).toEqual([["packages"], []]);
  });

  test("a refused track code or declaration is said as the site said it; a refused declaration leaves the parcel added, named for `update`", async () => {
    const taken = setup(site({ refuse: "packages" }));
    expect((await taken.run(["create", taken.spec(), "--yes"])).err.trim()).toBe(
      "usa2georgia: USA2Georgia refused the track code (HTTP 400 Not accepted)",
    );
    expect(taken.writes().length).toBe(1);
    const s = setup(site({ refuse: `packages/${NEW_ID}/declare` }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.err.trim()).toMatch(
      new RegExp(
        `^usa2georgia: USA2Georgia refused the declaration \\(HTTP 400 Not accepted\\): parcel ${NEW_ID} is added but not declared: once what it names is fixed, run \`update ${NEW_ID} .*spec\\.json --yes\`$`,
      ),
    );
    expect([r.code, s.writes().length, s.entries()]).toEqual([1, 2, []]);
  });

  test("an unclear answer to the declaration: the stored declaration decides. Held, the filing goes on; not held or unreadable, it stops, names `update` and records nothing", async () => {
    const held = setup(site({ break: { path: `packages/${NEW_ID}/declare`, applied: true } }));
    const r = await held.run(["create", held.spec(), "--yes"]);
    expect([r.code, r.out.split("\n")[0], held.entries().length, held.writes().length]).toEqual([
      0,
      "HTTP 502, but USA2Georgia holds the declaration",
      1,
      4,
    ]);
    for (const over of [
      { break: { path: `packages/${NEW_ID}/declare`, applied: false } },
      { break: { path: `packages/${NEW_ID}/declare`, applied: true }, noStoredAfter: true },
    ]) {
      const s = setup(site(over));
      const stopped = await s.run(["create", s.spec(), "--yes"]);
      expect(stopped.err.trim()).toMatch(
        new RegExp(
          `^usa2georgia: HTTP 502: parcel ${NEW_ID} is added, and its declaration may not be stored: run \`update ${NEW_ID} .*spec\\.json --yes\`, which declares it again$`,
        ),
      );
      expect([stopped.code, s.entries(), s.writes().length]).toEqual([1, [], 2]);
    }
  });

  test("an upload that fails is a warning: the declaration is filed and recorded", async () => {
    const s = setup(site({ break: { path: `packages/${NEW_ID}/orders`, applied: false } }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.err.trim()).toMatch(
      new RegExp(
        `^usa2georgia: warning: the declaration is filed, but its invoice may not have gone up \\(HTTP 502: the invoice may or may not have been stored\\): the parcel has 0 files on record; if this one is not among them, run \`update ${NEW_ID} .*spec\\.json --yes\`, or upload it at its site$`,
      ),
    );
    expect([s.entries().length, r.out.trim()]).toEqual([
      1,
      `comment on file: "A book · books.example #B-1"\nfiled: ${NEW_ID}  ${TRACK}  books.example  $39.00`,
    ]);
    const went = setup(site({ break: { path: `packages/${NEW_ID}/orders`, applied: true } }));
    expect((await went.run(["create", went.spec(), "--yes"])).err).toContain(
      "the parcel has 1 file on record; if this one is not among them",
    );
  });

  test("the entry is recorded before the invoice goes up: an upload that never answers has not cost it", async () => {
    const s = setup(site({ hang: `packages/${NEW_ID}/orders` }));
    const proc = s.start(["create", s.spec(), "--yes"]);
    const deadline = Date.now() + 10_000;
    while (!s.writes().some((w) => w.path === `packages/${NEW_ID}/orders`) && Date.now() < deadline) {
      await Bun.sleep(20);
    }

    const entries = s.entries();
    proc.kill();
    await proc.exited;
    expect(s.writes().map((w) => w.path)).toEqual(["packages", `packages/${NEW_ID}/declare`, `packages/${NEW_ID}/orders`]);
    expect(entries).toMatchObject([{ parcel: NEW_ID, event: "create" }]);
  });

  test("the invoice goes up with its own type, in lower case", async () => {
    for (const [name, extension] of [
      ["invoice.png", "png"],
      ["invoice.PDF", "pdf"],
    ] as const) {
      const s = setup();
      writeFileSync(join(s.dir, name), "an invoice");
      expect((await s.run(["create", s.spec(raw([{ price: 39 }], { invoice: name })), "--yes"])).code).toBe(0);
      expect(s.writes()[2]).toMatchObject({
        path: `packages/${NEW_ID}/orders`,
        body: { file: Buffer.from("an invoice").toString("base64"), extension },
      });
    }
  });

  test("update previews what differs and how many files are on record; --yes declares the parcel again without adding it, and uploads only a named invoice", async () => {
    const state = site({
      awaiting: [WAITING],
      declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
      files: { 20000001: ["a.pdf"] },
    });
    const s = setup(state);
    const preview = await s.run(["update", "20000001", s.spec(raw([{ price: 35 }], { invoice: null }))]);
    expect(preview.out).toContain(
      'invoice: none uploaded (1 already on file stays)\ncomment: "A book · books.example #B-1", written last unless the parcel has its own\n--- changes against the declaration as USA2Georgia has it:\n  items: 4901 1 × 39.00 → 4901 1 × 35.00\n',
    );
    expect(s.writes()).toEqual([]);
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 35 }], { invoice: null })), "--yes"]);
    expect([r.code, r.out]).toEqual([
      0,
      `comment on file: "A book · books.example #B-1"\nfiled: 20000001  ${TRACK}  books.example  $35.00\n`,
    ]);
    expect(s.writes().map((w) => w.path)).toEqual(["packages/20000001/declare", "packages/20000001/comment"]);
    expect(s.entries()).toMatchObject([{ parcel: 20000001, event: "update", declared: 3500 }]);
    // Its comment is already on file: not written again.
    expect((await s.run(["update", "20000001", s.spec(raw([{ price: 35 }])), "--yes"])).out).toContain("comment already on file\n");
    expect(
      s
        .writes()
        .map((w) => w.path)
        .slice(2),
    ).toEqual(["packages/20000001/declare", "packages/20000001/orders"]);
    expect((await s.run(["update", "20000001", s.spec(raw([{ price: 35 }], { invoice: null }))])).out).toContain(
      "--- no change against the declaration as USA2Georgia has it\n",
    );
  });

  test("a parcel never declared is declared by update at any stage, and nothing of it is read first: it holds nothing", async () => {
    const s = setup(
      site({
        inTransit: [{ hawb: "H0000001", packages: [{ packageId: 20000003, tracking: TRACK, shipperName: "", price: null }] }],
        flights: [],
        noStoredAfter: true,
      }),
    );
    const preview = await s.run(["update", "20000003", s.spec()]);
    expect(preview.out).toContain(
      '--- changes against the declaration as USA2Georgia has it:\n  shop: null → "books.example"\n  items: none → 4901 1 × 39.00\n',
    );
    expect(s.fake.requests.filter((r) => /^packages\/\d+\//.test(r.path))).toEqual([]);
    const r = await s.run(["update", "20000003", s.spec(), "--yes"]);
    expect(r.out).toContain(`filed: 20000003  ${TRACK}  books.example  $39.00`);
    expect(s.entries()).toMatchObject([{ parcel: 20000003, event: "update" }]);
  });

  test("what the site holds after the filing is read back: another declaration than the one sent, or none readable, is a warning", async () => {
    const s = setup(site({ noStoredAfter: true }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, s.entries().length]).toEqual([0, 1]);
    expect(r.err).toContain(
      `warning: the declaration USA2Georgia now holds is not the one sent (it could not be read back): look at it at its site; \`update ${NEW_ID} `,
    );
  });

  test("the warnings of the preview are said again when it is sent; an update of an order shipped elsewhere sends nothing and records nothing", async () => {
    const s = setup();
    expect((await s.run(["create", s.spec(raw([{ price: 120 }])), "--yes"])).err).toContain("reaches the 300 GEL limit");
    const u = setup(
      site({
        awaiting: [WAITING],
        declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
      }),
    );
    const r = await u.run([
      "update",
      "20000001",
      u.spec(raw([{ price: 39 }], { shipTo: ["A Reader", "BX0000 Unit 2", "Newark, DE"] })),
      "--yes",
    ]);
    expect(r.err).toContain("not filed: the order");
    expect([u.writes(), u.entries()]).toEqual([[], []]);
  });

  test("a refused or unclear declaration on an update leaves the parcel as it was, or names `update` again", async () => {
    const base = {
      awaiting: [WAITING],
      declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
    };
    const no = setup(site({ ...structuredClone(base), refuse: "packages/20000001/declare" }));
    // Refused though the site already holds exactly this: a refusal is never read as "held".
    expect((await no.run(["update", "20000001", no.spec(), "--yes"])).err).toContain(
      "parcel 20000001 is as it was: once what it names is fixed, run `update 20000001 ",
    );
    const lost = setup(site({ ...structuredClone(base), break: { path: "packages/20000001/declare", applied: false } }));
    expect((await lost.run(["update", "20000001", lost.spec(raw([{ price: 35 }])), "--yes"])).err).toContain(
      "HTTP 502: parcel 20000001: its declaration may not be stored: run `update 20000001 ",
    );
    expect([no.entries(), lost.entries()]).toEqual([[], []]);
  });

  test("an order the ledger holds under another site of its shop is warned of, and goes through", async () => {
    const s = setup(site(), [
      {
        at: "2026-01-01T00:00:00Z",
        forwarder: "boxette",
        parcel: 10000001,
        event: "create",
        trackCode: "TBA000000000009",
        currency: "USD",
        declared: 3900,
        lines: [{ key: "books.test #B-1 /1", title: "Held", qty: 1, paid: 3900, declared: null }],
      },
    ]);
    const r = await s.run(["create", s.spec()]);
    expect([r.code, r.err.split("\n").filter((l) => l.includes("books.test"))]).toEqual([
      0,
      [
        "usa2georgia: warning: books.example #B-1 may be filed already, as books.test #B-1 on boxette:10000001: if they are one order, name its shop books.test here too; if they are two, go on",
      ],
    ]);
  });

  test("nothing is sent for a line the ledger holds on another parcel, an order shipped to another forwarder (recorded as not filed), or an update of no parcel", async () => {
    const s = setup(site(), [
      {
        at: "2026-01-01T00:00:00Z",
        forwarder: "boxette",
        parcel: 10000001,
        event: "create",
        trackCode: "TBA000000000009",
        currency: "USD",
        declared: 3900,
        lines: [{ key: "books.example #B-1 /1", title: "Held", qty: 1, paid: 3900, declared: null }],
      },
    ]);
    expect((await s.run(["create", s.spec(), "--yes"])).err.trim()).toBe(
      "usa2georgia: books.example #B-1 /1 is already in the ledger on boxette:10000001: one order line is in one parcel",
    );
    const gate = setup();
    const r = await gate.run(["create", gate.spec(raw([{ price: 39 }], { shipTo: ["A Reader", "BX0000 Unit 2", "Newark, DE"] })), "--yes"]);
    expect(r.err).toContain("not filed: the order");
    expect(gate.entries()).toMatchObject([{ event: "not-filed", order: "books.example #B-1", reason: "ships to Elsewhere" }]);
    expect((await gate.run(["update", "20000009", gate.spec(), "--yes"])).err.trim()).toBe(
      "usa2georgia: no parcel 20000009 in this account's lists",
    );
    expect((await gate.run(["update", "soon", gate.spec()])).err.trim()).toBe("usa2georgia: update: id must be a number, got soon");
    expect([s.writes(), gate.writes()]).toEqual([[], []]);
  });

  test("the user's own comment is kept: the filing writes none over it and says so", async () => {
    const s = setup(
      site({
        awaiting: [WAITING],
        declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
        comments: { 20000001: "for mum" },
      }),
    );
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 39 }], { invoice: null })), "--yes"]);
    expect([r.code, r.err, s.writes().map((w) => w.path)]).toEqual([0, "", ["packages/20000001/declare"]]);
    expect(r.out).toContain('comment kept: the parcel has its own, "for mum"\n');
    expect(s.state.comments?.[20000001]).toBe("for mum");
  });

  const TEA = (qty: number) => raw([{ price: 39, qty, title: "Tea" }], { invoice: null });
  test("a corrected filing replaces the comment an earlier one wrote, and says what it replaced; one the user has changed since is kept", async () => {
    const start = () =>
      setup(
        site({
          awaiting: [WAITING],
          declarations: { 20000001: { shipper: "books.example", products: [{ code: 4901, unitPrice: 39, unitCount: 1 }] } },
        }),
      );
    const s = start();
    await s.run(["update", "20000001", s.spec(TEA(1)), "--yes"]);
    expect(s.state.comments?.[20000001]).toBe("Tea · books.example #B-1");
    const r = await s.run(["update", "20000001", s.spec(TEA(3)), "--yes"]);
    expect([r.code, r.err, s.state.comments?.[20000001]]).toEqual([0, "", "Tea ×3 · books.example #B-1"]);
    expect(r.out).toContain('comment on file: "Tea ×3 · books.example #B-1", in place of "Tea · books.example #B-1"\n');
    // The first filing's comment, left on file by a second whose own did not go through, is still ours.
    s.state.comments![20000001] = "Tea · books.example #B-1";
    await s.run(["update", "20000001", s.spec(TEA(2)), "--yes"]);
    expect(s.state.comments![20000001]).toBe("Tea ×2 · books.example #B-1");
    s.state.comments![20000001] = "Tea ×3 · books.example #B-1, for mum";
    expect((await s.run(["update", "20000001", s.spec(TEA(3)), "--yes"])).out).toContain("comment kept: the parcel has its own");
    expect(s.state.comments![20000001]).toBe("Tea ×3 · books.example #B-1, for mum");
  });

  test("a new parcel the site lists under another code, the one sent its second, is found and declared", async () => {
    const s = setup(site({ renames: "TBA000000000099" }));
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, s.entries()]).toMatchObject([0, [{ parcel: NEW_ID, event: "create", trackCode: TRACK }]]);
    // The entry holds the code that was sent, now the parcel's second: that is no mismatch.
    const checked = await s.run(["check"], "ledger.ts");
    expect([checked.code, checked.out]).toEqual([0, "1 entry matches USA2Georgia\n"]);
  });

  describe("what customs asks, in status", () => {
    const PARCEL = { packageId: 20000001, tracking: "TBA000000000001", aliasTracking: "9400100000000000000017" };
    const status = async (over: Partial<FakeU2g>) => {
      const s = setup(site({ arrived: [{ hawb: "H0000001", packages: [PARCEL] }], ...over }));
      const r = await s.run([], "status.ts");
      const file = join(s.dir, ".cache/amanati/dashboard/dashboard.json");
      return {
        ...r,
        lines: r.out.split("\n").filter((l) => l.includes("books.example")),
        page: existsSync(file) ? readFileSync(file, "utf8") : null,
      };
    };

    // Customs seldom asks anything: a read of it that breaks must cost the user no other item, nor pass unsaid.
    test("a list that fails, or is not one, is said of each parcel on a flight, which is not called ready; the rest is said as ever", async () => {
      const unread = "books.example …0001: what customs asks could not be read: look at usa2georgia.com/customs-requests — ";
      for (const [over, why] of [
        [{ customsBroken: { waiting: "fails" } }, "Server error"],
        [{ customsBroken: { waiting: "odd" } }, "did not read as expected"],
        [{ fail: "features" }, "HTTP 500"],
      ] as const) {
        const r = await status(over);
        expect([r.code, r.err, r.lines.length]).toEqual([0, "", 2]);
        expect(r.lines[0]).toStartWith(`  ${unread}`);
        expect(r.lines[0]).toContain(why);
        expect(r.lines[1]).toContain("no order on record");
        expect(r.page).toContain("what customs asks could not be read: look at usa2georgia.com/customs-requests");
        expect(r.page).not.toContain("ready for pick-up");
      }
    });

    test("what was read before a group failed still holds its parcels", async () => {
      const r = await status({
        customs: [{ demands: [{ tracking: PARCEL.tracking }] }],
        noCounts: true,
        customsBroken: { checking: "fails" },
      });
      expect(r.lines[0]).toContain("held at customs: Revenue Service fee (answer it at");
    });

    test("a request without its asks still holds its parcels", async () => {
      expect((await status({ customs: [{}] })).lines[0]).toContain(
        "books.example …0001: held at customs: a question (answer it at usa2georgia.com/customs-requests)",
      );
    });

    // The site's words are not the user's to fix, and one ask must not stop the page.
    test("words that hold an address or either track code are said by status and left out of the page", async () => {
      // The last is an address once its invisible character is gone, as it is before it is shown.
      for (const word of ["customs@rs.example", PARCEL.tracking, PARCEL.aliasTracking, "customs\u00ad@rs.example"]) {
        const demands = [
          { title: "A fee", tracking: PARCEL.tracking },
          { title: `Invoice, ${word}`, tracking: PARCEL.tracking },
        ];
        const r = await status({ customs: [{ demands }] });
        const shown = word.replace("\u00ad", "");
        expect([r.code, r.err]).toEqual([0, ""]);
        expect(r.lines[0]).toContain(`held at customs: A fee, Invoice, ${shown} (answer it at`);
        expect(r.page).toContain("held at customs: A fee, a question (answer it at usa2georgia.com/customs-requests)");
        expect(r.page).not.toContain(shown);
      }
    });
  });

  test("a comment that fails to write or to read is a warning naming `comment --yes`: the filing stands and is recorded", async () => {
    for (const over of [
      { break: { path: `packages/${NEW_ID}/comment`, applied: false } },
      { refuse: `packages/${NEW_ID}/comment` },
      { fail: `packages/${NEW_ID}` },
    ]) {
      const s = setup(site(over));
      const r = await s.run(["create", s.spec(), "--yes"]);
      expect([r.code, s.entries().length]).toEqual([0, 1]);
      expect(r.err.trim()).toMatch(
        /^usa2georgia: warning: the declaration is filed, but its comment may not be on file \(.+\): `comment --yes` writes it$/,
      );
      expect(r.out).toContain(`filed: ${NEW_ID}  ${TRACK}  books.example  $39.00`);
    }
  });

  const filed = (parcel: number, lines: [string, string, number][]) => ({
    at: "2026-01-01T00:00:00Z",
    forwarder: "usa2georgia",
    parcel,
    event: "create",
    trackCode: TRACK,
    currency: "USD",
    declared: 3900,
    lines: lines.map(([key, title, qty]) => ({ key, title, qty, paid: 3900, declared: 3900 })),
  });
  const BACKFILL = {
    awaiting: [
      { packageId: 20000001, tracking: "TBA000000001111" },
      { packageId: 20000002, tracking: "TBA000000002222" },
      { packageId: 20000003, tracking: "TBA000000003333" },
      { packageId: 20000004, tracking: "TBA000000004444" },
    ],
    received: [{ hawb: "H0000009", packages: [{ packageId: 20000009, tracking: "TBA000000009999" }] }],
    comments: { 20000002: "Kettle · b.example #2", 20000003: "for mum" },
  };
  const LEDGER = [
    filed(20000001, [
      ["a.example #1 /1", "Tea", 2],
      ["a.example #1 /2", "Cup", 1],
    ]),
    filed(20000002, [["b.example #2 /1", "Kettle", 1]]),
    filed(20000003, [["c.example #3 /1", "Soap", 1]]),
    filed(20000009, [["d.example #4 /1", "Old", 1]]),
  ];

  test("comment: every parcel on its way with its comment, ours from the ledger and what --yes does; nothing is sent", async () => {
    const s = setup(site(structuredClone(BACKFILL)), LEDGER);
    const r = await s.run(["comment"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.out.trim().split("\n")).toEqual([
      "4 parcels on their way",
      '20000001  …1111  -  "Tea ×2, Cup · a.example #1"  write',
      '20000002  …2222  "Kettle · b.example #2"  "Kettle · b.example #2"  already set',
      '20000003  …3333  "for mum"  "Soap · c.example #3"  kept (yours)',
      "20000004  …4444  -  -  not in ledger",
      "nothing sent: on the user's yes, run it again with --yes",
    ]);
    expect(s.writes()).toEqual([]);
    // The lists carry every comment: no parcel is opened for its own.
    expect(s.fake.requests.filter((q) => /^packages\/\d+$/.test(q.path))).toEqual([]);
  });

  test("comment --yes replaces one an earlier entry gave; one typed since the lists were read is left and said", async () => {
    const earlier = [filed(20000001, [["a.example #1 /1", "Pot", 1]]), filed(20000001, [["a.example #1 /1", "Tea", 1]]), ...LEDGER];
    const state = (over: Partial<FakeU2g> = {}) =>
      site({ ...structuredClone(BACKFILL), comments: { 20000001: "Tea · a.example #1", 20000002: "Kettle · b.example #2" }, ...over });
    const only = { awaiting: BACKFILL.awaiting.slice(0, 2) };
    const s = setup(state(only), earlier);
    expect((await s.run(["comment"])).out.split("\n")[1]).toBe(
      '20000001  …1111  "Tea · a.example #1"  "Tea ×2, Cup · a.example #1"  replace (ours)',
    );
    expect((await s.run(["comment", "--yes"])).code).toBe(0);
    expect(s.state.comments).toEqual({ 20000001: "Tea ×2, Cup · a.example #1", 20000002: "Kettle · b.example #2" });
    const late = setup(state({ ...only, typed: { 20000001: "for mum" } }), earlier);
    const r = await late.run(["comment", "--yes"]);
    expect([r.code, late.writes()]).toEqual([0, []]);
    expect(r.err).toBe(
      'usa2georgia: warning: parcel 20000001: its comment is "for mum" since the lists were read: nothing written over it\n',
    );
    // Typed as ours meanwhile: there is nothing left to write, and it is confirmed.
    const same = setup(state({ ...only, typed: { 20000001: "Tea ×2, Cup · a.example #1" } }), earlier);
    expect([(await same.run(["comment", "--yes"])).code, same.writes()]).toEqual([0, []]);
  });

  test("comment --yes writes only where none is, reads each back, and says so; one not confirmed stops the run naming `comment`", async () => {
    const s = setup(site(structuredClone(BACKFILL)), LEDGER);
    const r = await s.run(["comment", "--yes"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(s.writes()).toEqual([{ method: "POST", path: "packages/20000001/comment", body: { comment: "Tea ×2, Cup · a.example #1" } }]);
    expect(r.out.trim().split("\n").at(-1)).toBe("20000001: holds it");
    expect(s.state.comments?.[20000003]).toBe("for mum");
    expect((await s.run(["comment", "--yes"])).out.trim().split("\n").at(-1)).toBe("nothing to write");
    const lost = setup(site({ ...structuredClone(BACKFILL), break: { path: "packages/20000001/comment", applied: false } }), LEDGER);
    const stopped = await lost.run(["comment", "--yes"]);
    expect(stopped.code).toBe(1);
    expect(stopped.out.trim().split("\n").at(-1)).toBe("20000001: holds no comment");
    expect(stopped.err.trim().split("\n")).toEqual([
      "usa2georgia: warning: parcel 20000001: HTTP 502: the comment may or may not have been stored",
      "usa2georgia: 1 of 1 comment not confirmed on file: `comment` shows where each stands",
    ]);
  });

  test("a spec that does not add up, or names no invoice file, stops before the sign-in", async () => {
    const s = setup();
    expect((await s.run(["create", s.spec(raw([{ price: 39 }], {}, { total: 40 }))])).err).toContain("but the invoice total is 40.00");
    writeFileSync(join(s.dir, "invoice.pdf"), "");
    expect((await s.run(["create", s.spec()])).err).toContain("(or it is empty)");
    expect(s.fake.requests).toEqual([]);
  });
});

test("the profile's [declare] reaches the declaration: postage declared is in the items' prices", () => {
  const withPostage = raw([{ price: 39 }], {}, { shipping: 5, total: 44 });
  expect(plan(withPostage).body.items).toEqual([{ code: "4901", unitPrice: 3900, unitCount: 1 }]);
  expect(plan(withPostage, { policy: { shipping: true, giftCards: false } }).body.items).toEqual([
    { code: "4901", unitPrice: 4400, unitCount: 1 },
  ]);
});
