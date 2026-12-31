// Offline tests for filing through Camex: the declaration form and a stored declaration as
// camex-rules.ts reads them, every decision of camex-plan.ts, and camex.ts create/update against
// the stand-in on loopback (tests/fake-camex.ts says which of its shapes were captured live: the
// form's markup was; the answers to its writes were not).

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { planCamexFiling, type CamexFacts } from "../plugin/skills/amanati/scripts/forwarders/camex/camex-plan.ts";
import {
  parseDeclForm,
  parseStored,
  parseTab,
  type StoredDeclaration,
} from "../plugin/skills/amanati/scripts/forwarders/camex/camex-rules.ts";
import { NotFiled } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { FIRST_USER } from "./specs.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { DECL_FORM, startFakeCamex, tabPage, type FakeCamex, type FakeParcel } from "./fake-camex.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const TRACK = "GB000000001GB";
const ROOM = "CX0000";
const SHIP_TO = ["A Reader", `Unit 1 ${ROOM}`, "London", "United Kingdom"];
const KA = "ვიდეო თამაში";
const INVOICE = "%PDF-1.4 an invoice";
const LINE_300 = { limitGel: 300, rates: { GBP: 3.5, EUR: 3.1, USD: 2.7 } };
const FORM = parseDeclForm(DECL_FORM);

type L = { price: number; qty?: number; categoryId?: unknown; description?: unknown; otherParcel?: boolean };
const order = (lines: L[], money: Record<string, unknown> = {}, id = "G-1") => {
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  return {
    shop: "games.example",
    orderId: id,
    currency: "GBP",
    lines: lines.map((l) => ({ title: "A game", qty: 1, categoryId: 23, description: KA, ...l })),
    tax: 0,
    shipping: 0,
    total: items / 100,
    ...money,
  };
};
const raw = (lines: L[] = [{ price: 37.2 }], over: Record<string, unknown> = {}, money: Record<string, unknown> = {}) => ({
  trackCode: TRACK,
  shipTo: SHIP_TO,
  invoice: "/x/invoice.pdf",
  orders: [order(lines, money)],
  ...over,
});
const site = (parcels: FakeParcel[], over: Partial<FakeCamex> = {}): FakeCamex => ({
  username: USER,
  password: PASSWORD,
  parcels,
  ...over,
});
const listed = (parcels: FakeParcel[]) => [6, 1, 2, 3, 7].flatMap((tab) => parseTab(tabPage(site(parcels), tab), tab));
const STORED: StoredDeclaration = {
  track: TRACK,
  shop: "games.example",
  price: "37.2",
  currency: "GBP",
  type: "23",
  quantity: "1",
  comment: KA,
  invoice: true,
};

const facts = (spec: unknown, over: Partial<CamexFacts> = {}): CamexFacts => ({
  cmd: "create",
  id: null,
  spec: parseSpec(spec),
  own: { id: "camex", name: "Camex", roomCodes: [ROOM] },
  others: [{ id: "boxette", name: "Boxette", roomCodes: ["BX0000"] }],
  parcels: [],
  form: FORM,
  stored: null,
  line: LINE_300,
  policy: FIRST_USER,
  ...over,
});
const plan = (spec: unknown = raw(), over: Partial<CamexFacts> = {}) => planCamexFiling(facts(spec, over));
const refused = (spec: unknown, msg: RegExp, over: Partial<CamexFacts> = {}) => expect(() => plan(spec, over)).toThrow(msg);
const updating = (parcel: FakeParcel, stored: Partial<StoredDeclaration> = {}): Partial<CamexFacts> => ({
  cmd: "update",
  id: parcel.id,
  parcels: listed([parcel]),
  stored: { ...STORED, ...stored },
});
const WAITING: FakeParcel = {
  id: 20000001,
  tab: 6,
  track: TRACK,
  shop: "games.example",
  amount: "37.2",
  currency: "GBP",
  origin: "gb",
  flight: "LON-TB000",
};

describe("the declaration form", () => {
  test("its package types and currencies, as the page lists them", () => {
    expect([[...FORM.types], FORM.currencies]).toEqual([
      [
        [9, "Other"],
        [1, "Clothing"],
        [23, "CD/ DVD"],
        [8, "Books"],
      ],
      ["USD", "EUR", "GBP", "TRY"],
    ]);
  });

  test("a form that is not the one known is refused: gone, a field added, a field gone, no package types", () => {
    const changed =
      /Camex's declaration form did not read as expected \(.*\): its site changed, and this version of Amanati cannot read it/;
    expect(() => parseDeclForm("<html></html>")).toThrow(/\(no form\)/);
    expect(() =>
      parseDeclForm(DECL_FORM.replace('<input type="hidden" name="id"', '<select name="country"></select><input type="hidden" name="id"')),
    ).toThrow(/its fields are tracking, shop, product_type, price, currency, quantity, comment, country, id/);
    expect(() => parseDeclForm(DECL_FORM.replace('name="quantity"', 'name="items"'))).toThrow(changed);
    expect(() => parseDeclForm(DECL_FORM.replace(/<option value="\d+">[^<]*<\/option>/g, ""))).toThrow(/its package types/);
    expect(() => parseDeclForm(DECL_FORM.replace('name="currency"', 'name="currency2"'))).toThrow(changed);
    expect(() =>
      parseDeclForm(
        DECL_FORM.replace('<input type="hidden" name="id"', '<input type="hidden" name="price"><input type="hidden" name="id"'),
      ),
    ).toThrow(/its fields are .*price.*price/);
    expect(() => parseDeclForm(DECL_FORM.replace('<option value="8">', '<option value="8a">'))).toThrow(/its package types/);
  });

  test("the file inputs and the submit button are not fields the script sends", () => {
    expect(() => parseDeclForm(DECL_FORM.replace('name="receipt_file"', 'name="receipt_file2"'))).toThrow(/receipt_file2/);
  });
});

describe("a stored declaration", () => {
  const body = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      id: "20000001",
      track: TRACK,
      shop: "games.example",
      shen: "37.2",
      invoice_ccy: "GBP",
      comment: KA,
      package_type_id: "23",
      item_count: "1",
      invoice_file: "https://camex.example/?module=invoice",
      ...over,
    });

  test("the fields the form is filled from", () => {
    expect(parseStored(body(), 20000001)).toEqual(STORED);
  });

  test("no count, no track code and no invoice read as none", () => {
    expect(parseStored(body({ item_count: null, track: "", invoice_file: null }), 20000001)).toMatchObject({
      quantity: "",
      track: null,
      invoice: false,
    });
    expect(parseStored(body({ item_count: "0" }), 20000001).quantity).toBe("");
    expect(parseStored(body({ invoice_file: "" }), 20000001).invoice).toBe(false);
  });

  test("another parcel's answer, an empty one, or the site's Error! is refused", () => {
    for (const answer of [body({ id: "20000002" }), "", "Error!", "null"]) {
      expect(() => parseStored(answer, 20000001)).toThrow(/Camex did not give parcel 20000001's declaration/);
    }
  });
});

describe("a create's plan", () => {
  test("one line: the form as the site's script sends it, and the ledger's draft", () => {
    const p = plan();
    expect(p.fields).toEqual({
      tracking: TRACK,
      shop: "games.example",
      product_type: "23",
      price: "37.20",
      currency: "GBP",
      quantity: "1",
      comment: KA,
      id: "",
    });
    expect(p).toMatchObject({ trackCode: TRACK, uploads: true, changes: null, warnings: [] });
    expect(p.ledger).toEqual({
      forwarder: "camex",
      trackCode: TRACK,
      currency: "GBP",
      declared: 3720,
      lines: [{ key: "games.example #G-1 /1", title: "A game", qty: 1, paid: 3720, declared: 3720, categoryId: 23 }],
    });
  });

  // Ruled 19-11-2026: item prices as charged, VAT inside; postage and its VAT never.
  test("prices with VAT inside: the postage and its VAT stay out; a discount and a credit come off", () => {
    expect(plan(raw([{ price: 44.99 }], {}, { shipping: 3.32, tax: 0.67, pricesIncludeTax: true, total: 48.98 })).fields.price).toBe(
      "44.99",
    );
    expect(plan(raw([{ price: 40 }, { price: 10 }], {}, { discount: 5, credit: 9, total: 45 })).fields.price).toBe("36.00");
  });

  test("the ledger keeps each line's paid and declared apart: a discount lowers both, a credit only the declared", () => {
    const { ledger } = plan(raw([{ price: 40 }, { price: 10 }], {}, { discount: 5, credit: 9, total: 45 }));
    expect([ledger.declared, ledger.lines.map((l) => [l.paid, l.declared])]).toEqual([
      3600,
      [
        [3600, 2880],
        [900, 720],
      ],
    ]);
  });

  test("the invoice's own money: euros are declared in euros", () => {
    const p = plan({ ...raw(), orders: [{ ...order([{ price: 39 }]), currency: "EUR" }] });
    expect([p.fields.currency, p.fields.price, p.ledger.currency]).toEqual(["EUR", "39.00", "EUR"]);
  });

  test("several lines: the units add up, each description once, and only this parcel's lines count", () => {
    const p = plan(
      raw(
        [
          { price: 10, qty: 2 },
          { price: 5, description: "წიგნი", categoryId: 23 },
          { price: 7 },
          { price: 99, otherParcel: true, description: "სხვა", categoryId: 1 },
        ],
        {},
        { total: 121 },
      ),
    );
    expect([p.fields.quantity, p.fields.comment, p.fields.product_type, p.fields.price]).toEqual(["4", `${KA}, წიგნი`, "23", "22.00"]);
    expect(p.ledger.lines.map((l) => l.key)).toEqual(["games.example #G-1 /1", "games.example #G-1 /2", "games.example #G-1 /3"]);
  });

  test("one package type for the parcel: the lines' own when they share it, else Other", () => {
    expect(
      plan(
        raw(
          [
            { price: 10, categoryId: 8 },
            { price: 5, categoryId: 8 },
          ],
          {},
          { total: 15 },
        ),
      ).fields.product_type,
    ).toBe("8");
    expect(
      plan(
        raw(
          [
            { price: 10, categoryId: 8 },
            { price: 5, categoryId: 23 },
          ],
          {},
          { total: 15 },
        ),
      ).fields.product_type,
    ).toBe("9");
    const noOther = { ...FORM, types: new Map([...FORM.types].filter(([id]) => id !== 9)) };
    refused(
      raw(
        [
          { price: 10, categoryId: 8 },
          { price: 5, categoryId: 23 },
        ],
        {},
        { total: 15 },
      ),
      /the lines are of 2 package types and Camex's form has no "Other" \(9\)/,
      { form: noOther },
    );
  });

  test("the address gate: a create needs the address; another forwarder's is named; none is not recorded", () => {
    refused(raw(undefined, { shipTo: undefined }), /create needs shipTo/);
    const elsewhere = (shipTo: string[]) => {
      try {
        plan(raw(undefined, { shipTo }));
      } catch (e) {
        return e instanceof NotFiled ? [e.message, e.reason, e.forwarder] : e;
      }
    };
    expect(elsewhere(["A Reader", "Suite BX0000", "Newark"])).toEqual([
      "not filed: the order ships to Boxette's warehouse, not Camex's",
      "ships to Boxette",
      "Boxette",
    ]);
    expect(elsewhere(["A Reader", "1 High St"])).toEqual([
      "not filed: the order ships to an address with no forwarder's room code: A Reader, 1 High St",
      "ships to an address with no forwarder's room code",
      null,
    ]);
  });

  test("the gate speaks before the money and the lines", () => {
    const wrong = {
      ...raw([{ price: 5, description: "" }], { shipTo: ["Suite BX0000"], services: [1] }),
      orders: [{ ...order([{ price: 5, description: "" }]), currency: "USD" }],
    };
    refused(wrong, /ships to Boxette's warehouse/, { form: { ...FORM, currencies: ["GBP"] } });
  });

  test("refused: services, a currency the form does not take, a line without its words or its type", () => {
    refused(raw(undefined, { services: [113] }), /Camex has no services to choose: leave `services` out of the spec/);
    expect(plan(raw(undefined, { services: [] })).fields.price).toBe("37.20");
    refused(raw(), /Camex's form takes USD, EUR, not GBP/, { form: { ...FORM, currencies: ["USD", "EUR"] } });
    refused(raw([{ price: 5, description: " " }]), /orders\[0\]\.lines\[0\]: needs a description/);
    refused(
      raw([{ price: 5, categoryId: 190 }]),
      /orders\[0\]\.lines\[0\]: categoryId must be one of Camex's package types \(`camex.ts categories`\), got 190/,
    );
    refused(raw([{ price: 5, categoryId: undefined }]), /categoryId must be one of Camex's package types .* got null/);
    // A line in another box needs neither.
    expect(
      plan(raw([{ price: 5 }, { price: 6, otherParcel: true, description: "", categoryId: 190 }], {}, { total: 11 })).fields.price,
    ).toBe("5.00");
  });

  test("a free line is left out of the spec, not declared at nothing", () => {
    refused(raw([{ price: 5 }, { price: 0 }]), /orders\[0\]\.lines\[1\]: nothing was paid for it: a free item is left out of the spec/);
  });

  // A free item is one printed at nothing. A paid line a credit rounds to nothing stays: the form
  // takes the parcel's total, and leaving the line out would break the invoice's own sum.
  test("a paid line a credit rounds down to nothing is still in the parcel", () => {
    const p = plan(raw([{ price: 0.01 }, { price: 0.01 }], {}, { credit: 0.01, total: 0.02 }));
    expect([p.fields.price, p.fields.quantity, p.ledger.lines.map((l) => l.declared)]).toEqual(["0.01", "2", [0, 1]]);
  });

  test("the track code: required, five characters, and on no other parcel in either of its forms", () => {
    refused(raw(undefined, { trackCode: null }), /Camex takes no declaration without a track code/);
    refused(raw(undefined, { trackCode: "AB12" }), /a track code of 5 characters or more, got AB12/);
    expect(plan(raw(undefined, { trackCode: "AB123" })).fields.tracking).toBe("AB123");
    refused(raw(), /track code GB000000001GB is already on parcel 20000001: `update 20000001` instead/, {
      parcels: listed([{ ...WAITING, track: TRACK.toLowerCase(), tab: 7, currency: "" }]),
    });
    expect(plan(raw(), { parcels: listed([{ ...WAITING, track: "GB000000002GB" }]) }).trackCode).toBe(TRACK);
  });

  test("a create needs its invoice", () => {
    refused(raw(undefined, { invoice: null }), /create needs an invoice file/);
  });
});

describe("the customs line", () => {
  test("a parcel at the line is said, with its GEL and the rate; just under it, how near", () => {
    expect(plan(raw([{ price: 85.72 }])).warnings).toEqual([
      "300.02 GEL at NBG 3.5 reaches the 300 GEL limit: customs will charge this parcel",
    ]);
    // 299.985 GEL: under the line, cut to the tetri, never rounded up toward it.
    expect(plan(raw([{ price: 85.71 }])).warnings).toEqual([
      "299.98 GEL today is within 5% of 300; customs uses the NBG rate of the arrival day",
    ]);
    expect(plan(raw([{ price: 81 }])).warnings).toEqual([]);
  });

  test("a waiting parcel of the same store counts toward the line, whatever its money; one already flying does not", () => {
    const eur: FakeParcel = { id: 20000002, tab: 6, track: "DE000000002DE", shop: "games.example", amount: "60", currency: "EUR" };
    expect(plan(raw([{ price: 40 }]), { parcels: listed([eur]) }).warnings).toEqual([
      "with 20000002 (€60.00, NO split flights) from games.example, the same-store total is 326.00 GEL ≥ 300 GEL if they share a flight; this parcel has NO split flights",
    ]);
    expect(plan(raw([{ price: 40 }]), { parcels: listed([{ ...eur, tab: 2 }]) }).warnings).toEqual([]);
    expect(plan(raw([{ price: 40 }]), { parcels: listed([{ ...eur, shop: "other.example" }]) }).warnings).toEqual([]);
  });

  // A review, 25-12-2026: London and Germany fly apart, and only the parcel's own warehouse counts.
  test("an update's parcel counts with those of its own warehouse, and with one whose warehouse is not known yet", () => {
    const here: FakeParcel = { ...WAITING, tab: 1, origin: "gb" };
    const beside = (over: Partial<FakeParcel>): FakeParcel => ({ ...here, id: 20000002, track: "GB000000002GB", amount: "50", ...over });
    const with50 = (p: FakeParcel) => plan(raw([{ price: 40 }]), { ...updating(here), parcels: listed([here, p]) }).warnings;
    const said = [
      "with 20000002 (£50.00, NO split flights) from games.example, the same-store total is £90.00 ≥ 300 GEL if they share a flight; this parcel has NO split flights",
    ];
    expect([with50(beside({})), with50(beside({ tab: 6, pre: true })), with50(beside({ origin: "eu", flight: "DE 01.01.2026" }))]).toEqual([
      said,
      said,
      [],
    ]);
  });

  test("a new parcel may fly from either warehouse, never both: each one's parcels are counted apart, each warning said once", () => {
    const at = (id: number, origin: string, amount: string, over: Partial<FakeParcel> = {}): FakeParcel => ({
      id,
      tab: 1,
      track: `XX00000000${id % 10}XX`,
      shop: "games.example",
      amount,
      currency: "GBP",
      origin,
      flight: `${origin} flight`,
      ...over,
    });
    const said = (...parcels: FakeParcel[]) =>
      plan(raw([{ price: 30 }]), { parcels: listed(parcels) }).warnings.map((w) => w.replace(/,? ?NO split flights/g, ""));
    expect(said(at(20000002, "gb", "30"), at(20000003, "eu", "30"))).toEqual([]);
    expect(said(at(20000002, "gb", "60"), at(20000003, "eu", "30"))).toEqual([
      "with 20000002 (£60.00) from games.example, the same-store total is £90.00 ≥ 300 GEL if they share a flight; this parcel has",
    ]);
    // One declared in advance flies with either; a parcel of another shop, or one handed over, makes no flight to count apart.
    const either = at(20000004, "", "60", { tab: 6, pre: true });
    const all = [either, at(20000002, "gb", "10")];
    for (const other of [at(20000005, "eu", "10", { shop: "other.example" }), at(20000006, "eu", "10", { tab: 7 })]) {
      expect(said(...all, other)).toEqual([
        "with 20000004 (£60.00), 20000002 (£10.00) from games.example, the same-store total is £100.00 ≥ 300 GEL if they share a flight; this parcel has",
      ]);
    }

    // The one warning both flights share is said once.
    expect(said(either, at(20000002, "gb", ""), at(20000003, "eu", ""))).toHaveLength(3);
  });

  test("an update is not its own neighbour", () => {
    expect(plan(raw([{ price: 50 }]), updating({ ...WAITING, amount: "50" })).warnings).toEqual([]);
  });
});

describe("an update's plan", () => {
  test("a stored track code is not sent back, the id is; what differs is listed, a price by its value", () => {
    const p = plan(
      raw([{ price: 37.2, qty: 2, description: "წიგნი", categoryId: 8 }], { trackCode: null, invoice: null, shipTo: undefined }),
      updating(WAITING),
    );
    expect(p.fields).toEqual({
      shop: "games.example",
      product_type: "8",
      price: "37.20",
      currency: "GBP",
      quantity: "2",
      comment: "წიგნი",
      id: "20000001",
    });
    expect(p.changes).toEqual(['product_type: "23" → "8"', 'quantity: "1" → "2"', `comment: "${KA}" → "წიგნი"`]);
    expect([p.uploads, p.trackCode]).toEqual([false, TRACK]);
    expect(plan(raw([{ price: 40 }], { invoice: null }), updating(WAITING)).changes).toEqual(['price: "37.2" → "40.00"']);
    expect(
      plan({ ...raw(), orders: [{ ...order([{ price: 37.2 }]), shop: "other.example", currency: "EUR" }] }, updating(WAITING)).changes,
    ).toEqual(['shop: "games.example" → "other.example"', 'currency: "GBP" → "EUR"']);
  });

  test("the track code is locked once stored; its other spelling is the same code; a parcel without one takes the spec's", () => {
    refused(raw(undefined, { trackCode: "GB000000009GB" }), /parcel 20000001's track code is locked at GB000000001GB/, updating(WAITING));
    expect(plan(raw(undefined, { trackCode: TRACK.toLowerCase() }), updating(WAITING)).fields.tracking).toBeUndefined();
    expect(plan(raw(), updating(WAITING, { track: null })).fields.tracking).toBe(TRACK);
    refused(raw(undefined, { trackCode: null }), /Camex takes no declaration without a track code/, updating(WAITING, { track: null }));
  });

  test("a stored track code in USPS's long form is the one declared and recorded, not the spec's short form", () => {
    const long = "420000009300000000000000000001";
    const p = plan(raw(undefined, { trackCode: long.slice(8) }), updating({ ...WAITING, track: long }, { track: long }));
    expect([p.fields.tracking, p.trackCode, p.declaration.trackCode, p.ledger.trackCode]).toEqual([undefined, long, long, long]);
  });

  test("only until it flies; a parcel Camex registered undeclared is declared at any stage", () => {
    expect(plan(raw(), updating({ ...WAITING, tab: 1 })).fields.id).toBe("20000001");
    for (const tab of [2, 3]) {
      refused(
        raw(),
        /parcel 20000001 is (transit|arrived) and already declared: Camex takes no change to a declaration once the parcel flies/,
        updating({ ...WAITING, tab }),
      );
    }
    for (const tab of [1, 2, 3]) {
      expect(plan(raw(), updating({ ...WAITING, tab, state: "needs-to-declared" })).fields.id).toBe("20000001");
    }
    refused(raw(), /no parcel 20000009 in this account's tabs/, { ...updating(WAITING), id: 20000009 });
    refused(raw(), /parcel 20000001's declaration was not read/, { ...updating(WAITING), stored: null });
  });

  test("the invoice: the one on file stays when the spec names none; with none on file the spec must", () => {
    refused(
      raw(undefined, { invoice: null }),
      /parcel 20000001 has no invoice on file: give the spec an invoice file/,
      updating(WAITING, { invoice: false }),
    );
    expect(plan(raw(), updating(WAITING, { invoice: false })).uploads).toBe(true);
  });

  test("an update's address is held to the gate when given", () => {
    refused(raw(undefined, { shipTo: ["Suite BX0000"] }), /ships to Boxette's warehouse/, updating(WAITING));
  });
});

describe("camex.ts create and update", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  function setup(parcels: FakeParcel[] = [], over: Partial<FakeCamex> = {}, ledger: object[] = []) {
    const state = site(parcels, over);
    const fake = startFakeCamex(state);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://camex.ge/"] })}'`);
    writeFileSync(
      join(dir, "profile.toml"),
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["${ROOM}"]\napi = "${fake.url}"\n\n[forwarders.boxette-like]\nname = "Elsewhere"\nroom_codes = ["EL0000"]\n`,
    );
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), `${ledger.map((e) => JSON.stringify(e)).join("\n")}\n`);
    }

    writeFileSync(join(dir, "invoice.pdf"), INVOICE);
    const spec = (body: Record<string, unknown> = raw()) => {
      writeFileSync(
        join(dir, "spec.json"),
        JSON.stringify({ ...body, ...(body.invoice === null ? {} : { invoice: join(dir, "invoice.pdf") }) }),
      );
      return join(dir, "spec.json");
    };
    const entries = () =>
      existsSync(ledgerFile(dir))
        ? readFileSync(ledgerFile(dir), "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [];
    const writes = () => fake.requests.filter((r) => r.method === "POST" && !r.query.includes("module=login"));
    return { dir, fake, state, spec, entries, writes, run: (args: string[]) => runScript("camex.ts", args, env) };
  }

  test("postage the profile declares has its own column in the preview, and is in the price", async () => {
    const s = setup();
    const profile = join(s.dir, "profile.toml");
    writeFileSync(profile, readFileSync(profile, "utf8").replace("shipping = false", "shipping = true"));
    const r = await s.run(["create", s.spec(raw([{ price: 37.2 }], {}, { shipping: 3, total: 40.2 }))]);
    expect(r.out.split("\n").slice(0, 5)).toEqual([
      "Set for you, until you rule otherwise:",
      "  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`",
      " # description                    printed     −disc      +tax     +ship   −credit  declared",
      ` 1 ${KA.padEnd(28)}     37.20      0.00      0.00      3.00      0.00     40.20`,
      "declared 40.20 GBP = 140.70 GEL at NBG 3.5 (limit 300 GEL)",
    ]);
  });

  test("a total just under the line is said under it: 299.985 GEL prints as 299.98", async () => {
    const s = setup();
    const r = await s.run(["create", s.spec(raw([{ price: 85.71 }]))]);
    expect(r.out).toContain("declared 85.71 GBP = 299.98 GEL at NBG 3.5 (limit 300 GEL)");
  });

  test("categories: the form's package types, for a spec's categoryId; `types` and `arrived`, names before 4.5.0, are refused with their replacement", async () => {
    const s = setup();
    const named = await s.run(["categories"]);
    expect(named.out.trim().split("\n")).toEqual(["9  Other", "1  Clothing", "23  CD/ DVD", "8  Books"]);
    expect(await s.run(["types"])).toEqual({ code: 1, out: "", err: "camex: types is now camex.ts categories\n" });
    expect(await s.run(["arrived", "5000000", "20000001", "--yes"])).toEqual({
      code: 1,
      out: "",
      err: "camex: arrived is now camex.ts ledger-move\n",
    });
    const usage = (await s.run(["nope"])).err;
    expect(usage).toContain("| categories |");
    expect(usage).toContain("| ledger-move <advance> <id> [--yes]");
    expect(usage).not.toMatch(/types|arrived/);
  });

  test("create previews the lines, the customs line, the form and the invoice, and sends nothing", async () => {
    const s = setup();
    const r = await s.run(["create", s.spec()]);
    expect(r.out.trimEnd().split("\n")).toEqual([
      // A new profile's rulings at their defaults, said until Camex has an order on record (D17).
      "Set for you, until you rule otherwise:",
      "  postage is left out of a declaration — `setup.ts set declare.shipping true`",
      "  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`",
      " # description                    printed     −disc      +tax   −credit  declared",
      ` 1 ${KA.padEnd(28)}     37.20      0.00      0.00      0.00     37.20`,
      "declared 37.20 GBP = 130.20 GEL at NBG 3.5 (limit 300 GEL)",
      "{",
      ` "tracking": "${TRACK}",`,
      ' "shop": "games.example",',
      ' "product_type": "23 (CD/ DVD)",',
      ' "price": "37.20",',
      ' "currency": "GBP",',
      ' "quantity": "1",',
      ` "comment": "${KA}",`,
      ' "id": ""',
      "}",
      `invoice: ${join(s.dir, "invoice.pdf")}, uploaded once the declaration is stored`,
      "nothing sent: on the user's yes, run it again with --yes",
    ]);
    expect([r.code, s.writes(), s.entries()]).toEqual([0, [], []]);
    expect(s.fake.requests.filter((q) => q.query.includes("module=profile")).length).toBe(5);
  });

  test("create --yes declares, records the parcel under the id Camex gave it, and uploads the invoice", async () => {
    const s = setup();
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.out.trim().split("\n")).toEqual([
      "invoice on file: invoice.pdf",
      `filed: 20000100  expected  ${TRACK}  games.example  £37.20`,
    ]);
    const [declared, uploaded] = s.writes();
    expect([declared!.query, Object.fromEntries(new URLSearchParams(declared!.body))]).toEqual([
      "?module=predeclare",
      { tracking: TRACK, shop: "games.example", product_type: "23", price: "37.20", currency: "GBP", quantity: "1", comment: KA, id: "" },
    ]);
    expect(uploaded!.query).toBe("?module=upload");
    for (const part of [
      `name="tracking"\r\n\r\n${TRACK}\r\n`,
      'name="package_id"\r\n\r\n20000100\r\n',
      'name="file"; filename="invoice.pdf"',
      "%PDF-1.4 an invoice",
    ]) {
      expect(uploaded!.body).toContain(part);
    }
    expect(s.writes().length).toBe(2);
    expect(s.entries()).toMatchObject([
      {
        forwarder: "camex",
        parcel: 20000100,
        event: "create",
        trackCode: TRACK,
        currency: "GBP",
        declared: 3720,
        lines: [{ key: "games.example #G-1 /1", declared: 3720, categoryId: 23 }],
      },
    ]);
  });

  // The harness runs every command from the skill's folder, not the spec's.
  test("a spec's relative invoice is read beside the spec, wherever the command runs from", async () => {
    const s = setup();
    writeFileSync(join(s.dir, "spec.json"), JSON.stringify(raw(undefined, { invoice: "invoice.pdf" })));
    expect((await s.run(["create", join(s.dir, "spec.json"), "--yes"])).code).toBe(0);
    expect(s.writes().some((w) => w.body.includes("%PDF-1.4 an invoice"))).toBe(true);
    writeFileSync(join(s.dir, "spec.json"), JSON.stringify(raw(undefined, { invoice: "" })));
    expect((await s.run(["create", join(s.dir, "spec.json")])).err).toContain("invoice must be a file path");
  });

  test("a spec that does not add up, or an invoice that is not there, costs no sign-in", async () => {
    const s = setup();
    expect((await s.run(["create", s.spec(raw([{ price: 5 }], {}, { total: 6 }))])).err).toContain("but the invoice total is 6.00");
    writeFileSync(join(s.dir, "invoice.pdf"), "");
    expect((await s.run(["create", s.spec(), "--yes"])).err).toContain(`no invoice at ${join(s.dir, "invoice.pdf")} (or it is empty)`);
    expect(s.fake.requests).toEqual([]);
  });

  test("Camex's own refusal of the track code files nothing", async () => {
    const s = setup([], { declare: { answer: "2" } });
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, r.err.trim(), s.entries(), s.writes().length]).toEqual([
      1,
      `camex: Camex refused the declaration: Camex says a parcel with this track code already exists`,
      [],
      1,
    ]);
  });

  test("an unclear answer is settled by the list: stored is recorded, not stored says to look before filing again", async () => {
    const stored = setup([], { declare: { answer: "<html>oops</html>", stores: true } });
    const r = await stored.run(["create", stored.spec(), "--yes"]);
    expect(r.out).toContain('Camex answered "<html>oops</html>", but Camex holds the declaration');
    expect([r.code, stored.entries().map((e) => e.parcel), stored.writes().length]).toEqual([0, [20000100], 2]);

    for (const declare of [{ answer: "" }, { answer: "1", status: 502 }]) {
      const lost = setup([], { declare });
      const q = await lost.run(["create", lost.spec(), "--yes"]);
      expect([q.code, lost.entries(), lost.writes().length]).toEqual([1, [], 1]);
      expect(q.err).toContain("the declaration may have been stored: run `list` before filing again");
    }
  });

  test("a filing signs in once, its two writes included, and the run after it not at all", async () => {
    const s = setup();
    const signIns = () => s.fake.requests.filter((r) => r.query.includes("module=login")).length;
    expect((await s.run(["create", s.spec(), "--yes"])).code).toBe(0);
    expect([s.writes().map((w) => w.query), signIns()]).toEqual([["?module=predeclare", "?module=upload"], 1]);
    expect((await s.run(["list"])).out).toContain("20000100");
    expect(signIns()).toBe(1);
  });

  // Another sign-in to the account may end the session at any step of a filing.
  test("a session ended in a filing: the declaration is never sent twice, and the read-back still settles it", async () => {
    const DECLARE = "POST ?module=predeclare";
    const TAB_6 = "GET ?module=profile&lang=en&t=6";
    const sent = (s: ReturnType<typeof setup>) => s.writes().map((w) => w.query);

    const before = setup([], { signedInElsewhere: (q) => q === DECLARE });
    const lost = await before.run(["create", before.spec(), "--yes"]);
    expect([lost.code, sent(before), before.entries(), before.state.parcels]).toEqual([1, ["?module=predeclare"], [], []]);
    expect(lost.err).toContain('Camex answered "": the declaration may have been stored: run `list` before filing again');
    expect(before.fake.requests.at(-1)!.query).toBe("?module=profile&lang=en&t=7"); // the list was read whole, on a new session
    stop?.();

    const after = setup([], { declare: { answer: "?", stores: true }, signedInElsewhere: (q, nth) => q === TAB_6 && nth === 2 });
    const held = await after.run(["create", after.spec(), "--yes"]);
    expect(held.out).toContain('Camex answered "?", but Camex holds the declaration');
    expect([held.code, sent(after), after.entries().map((e) => e.parcel)]).toEqual([
      0,
      ["?module=predeclare", "?module=upload"],
      [20000100],
    ]);
  });

  // The parcel's old invoice must not pass for the new one: the file Camex holds is what tells.
  test("a session ended before the invoice goes up: it is not sent twice, and the filing says how to repair it", async () => {
    const updated: FakeParcel = { ...WAITING, invoice: true, comment: KA, type: "23" };
    for (const [parcels, command, id] of [
      [[], ["create"], 20000100],
      [[updated], ["update", "20000001"], 20000001],
    ] as const) {
      const s = setup([...parcels], { signedInElsewhere: (q) => q === "POST ?module=upload" });
      const r = await s.run([...command, s.spec(raw([{ price: 30 }])), "--yes"]);
      expect([r.code, s.writes().map((w) => w.query), s.entries().length]).toEqual([0, ["?module=predeclare", "?module=upload"], 1]);
      expect(r.out).not.toContain("invoice on file");
      expect(r.err).toContain(
        `its invoice did not go up (Camex ended the session before it, and may not have kept the file): run \`update ${id}`,
      );
    }
  });

  // A review, 19-11-2026: whenever Camex may hold the declaration and the run cannot name its
  // parcel, the entry is printed, so the record is never lost with the answer.
  test("stored, and then the list cannot say so: the entry is printed whatever the answer was", async () => {
    const printed = '{"parcel":null,"lines":[{"key":"games.example #G-1 /1"';
    for (const [declare, code, says] of [
      [{ breaksTabs: true }, 0, "the list does not show the parcel yet"],
      [{ answer: "", stores: true, breaksTabs: true }, 1, "the declaration may have been stored: run `list` before filing again"],
      [{ answer: "", stores: true, hidden: true }, 1, "the declaration may have been stored: run `list` before filing again"],
    ] as const) {
      const s = setup([], { declare });
      const r = await s.run(["create", s.spec(), "--yes"]);
      expect([r.code, r.err.includes(says), r.err.includes(printed), s.entries(), s.state.parcels.length]).toEqual([
        code,
        true,
        true,
        [],
        1,
      ]);
    }
  });

  test("an update's unclear answer is settled by the stored declaration even when the list cannot be read", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }], { declare: { answer: "?", stores: true, breaksTabs: true } });
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([r.code, r.out.trim().split("\n"), s.entries().map((e) => [e.parcel, e.event, e.declared])]).toEqual([
      0,
      ['Camex answered "?", but Camex holds the declaration', "filed: 20000001"],
      [[20000001, "update", 3000]],
    ]);
  });

  // The stored declaration is what settles an update's unclear answer: when that read fails too,
  // the run says what the write may have done, never the read's own failure.
  test("an update's unclear answer with the stored declaration unreadable says it may have been stored, and records nothing", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }], {
      declare: { answer: "?", stores: true, breaksStored: true },
    });
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([r.code, r.err.trim(), s.entries()]).toEqual([
      1,
      'camex: Camex answered "?": the declaration may have been stored: run `list` before filing again',
      [],
    ]);
  });

  test("declared but not listed yet: the entry is printed for ledger-add and the invoice waits for update", async () => {
    const s = setup([], { declare: { hidden: true } });
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, s.entries(), s.writes().length]).toEqual([0, [], 1]);
    expect(r.err).toContain('first replace "parcel": null with the id `list` shows');
    expect(r.err).toContain(
      '{"parcel":null,"lines":[{"key":"games.example #G-1 /1","title":"A game","qty":1,"paid":37.2,"declared":37.2,"categoryId":23}]}',
    );
    expect(r.err).toContain(`so its invoice is not uploaded: once \`list\` shows it, \`update <id> ${join(s.dir, "spec.json")} --yes\``);
  });

  test("an upload that fails, or leaves no file, is a warning on a filing that stands", async () => {
    const failed = setup([], { upload: { status: 500 } });
    const r = await failed.run(["create", failed.spec(), "--yes"]);
    expect([r.code, failed.entries().length]).toEqual([0, 1]);
    expect(r.err).toContain(
      `camex: warning: the declaration is filed, but its invoice did not go up (Camex's invoice upload: HTTP 500): run \`update 20000100 ${join(failed.dir, "spec.json")} --yes\`, or upload it in Camex's web form`,
    );
    expect(r.out).toContain("filed: 20000100");

    const dropped = setup([], { upload: { stores: false } });
    const q = await dropped.run(["create", dropped.spec(), "--yes"]);
    expect(q.err).toContain("camex: warning: the invoice was sent, but Camex does not show one on file for 20000100");
    expect(q.out).not.toContain("invoice on file");
  });

  // A review, 25-12-2026: Camex answered the upload and kept the old file, and the run said the new
  // one was on file, since any file at all answered its check. This one differs in its last byte.
  test("an update whose new invoice Camex does not keep says so, never that it is on file", async () => {
    const old = new TextEncoder().encode(INVOICE);
    old[old.length - 1]! ^= 1;
    const s = setup([{ ...WAITING, invoice: old, comment: KA, type: "23" }], { upload: { stores: false } });
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 30 }])), "--yes"]);
    expect([r.code, r.out.trim(), s.entries().length]).toEqual([0, `filed: 20000001  expected  ${TRACK}  games.example  £30.00`, 1]);
    expect(r.err.trim()).toBe(
      `camex: warning: the invoice was sent, but Camex holds another file for 20000001: run \`update 20000001 ${join(s.dir, "spec.json")} --yes\`, or upload it in Camex's web form`,
    );
  });

  // The maintainer, 25-12-2026: the file Camex holds settles an upload whose answer does not.
  test("an upload that fails with the file kept all the same is on file, and is not sent twice", async () => {
    const s = setup([], { upload: { status: 500, stores: true } });
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, r.err, s.writes().map((w) => w.query)]).toEqual([0, "", ["?module=predeclare", "?module=upload"]]);
    expect(r.out).toContain("invoice on file: invoice.pdf");
  });

  test("a stored file that cannot be read is said with its why; after a failed upload, the upload's, and that it may be there", async () => {
    for (const [upload, says] of [
      [
        { breaksFile: true },
        "the invoice was sent, but the file Camex holds for 20000100 could not be read (Camex's ?module=invoice: HTTP 500)",
      ],
      [
        { breaksFile: true, status: 502 },
        "the declaration is filed, but its invoice may not have gone up (Camex's invoice upload: HTTP 502)",
      ],
    ] as const) {
      const s = setup([], { upload });
      const r = await s.run(["create", s.spec(), "--yes"]);
      expect([r.code, r.err.includes(`camex: warning: ${says}: run \`update 20000100`), r.out.includes("invoice on file")]).toEqual([
        0,
        true,
        false,
      ]);
    }
  });

  test("a stored file whose read breaks off midway is a warning on a filing that stands", async () => {
    const s = setup([], { upload: { cutsFile: true } });
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect(r.err).toMatch(
      /camex: warning: the invoice was sent, but the file Camex holds for 20000100 could not be read \(.+\): run `update 20000100/,
    );
    expect([r.code, r.out.includes("filed: 20000100"), s.entries().length]).toEqual([0, true, 1]);
  });

  test("a line the ledger holds on another parcel is refused before anything is sent", async () => {
    const held = {
      at: "2026-11-01T00:00:00Z",
      forwarder: "boxette",
      parcel: 5,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 100,
      lines: [{ key: "games.example #G-1 /1", title: "A game", qty: 1, paid: 100, declared: 100 }],
    };
    const s = setup([], {}, [held]);
    const r = await s.run(["create", s.spec(), "--yes"]);
    expect([r.code, r.err.trim(), s.writes()]).toEqual([
      1,
      "camex: games.example #G-1 /1 is already in the ledger on boxette:5: one order line is in one parcel",
      [],
    ]);
  });

  test("an order the ledger holds under another site of its shop is warned of, dry and with --yes, and goes through", async () => {
    const held = {
      at: "2026-11-01T00:00:00Z",
      forwarder: "boxette",
      parcel: 5,
      event: "create",
      trackCode: null,
      currency: "GBP",
      declared: 100,
      lines: [{ key: "games.test #G-1 /1", title: "A game", qty: 1, paid: 100, declared: 100 }],
    };
    const WARNED =
      "camex: warning: games.example #G-1 may be filed already, as games.test #G-1 on boxette:5: if they are one order, name its shop games.test here too; if they are two, go on";
    for (const args of [[], ["--yes"]]) {
      const s = setup([], {}, [held]);
      const r = await s.run(["create", s.spec(), ...args]);
      expect([r.code, r.err.split("\n").filter((l) => l.includes("games.test"))]).toEqual([0, [WARNED]]);
    }
  });

  test("an order shipped to another forwarder is recorded as not filed; one to no forwarder is only said", async () => {
    const s = setup();
    const r = await s.run(["create", s.spec(raw(undefined, { shipTo: ["Suite EL0000"] }))]);
    expect(r.err).toContain("camex: recorded games.example #G-1 as not filed (ships to Elsewhere)");
    expect(s.entries()).toMatchObject([{ event: "not-filed", order: "games.example #G-1", reason: "ships to Elsewhere" }]);
    const t = setup();
    const q = await t.run(["create", t.spec(raw(undefined, { shipTo: ["1 High St"] }))]);
    expect([
      q.err.includes('camex: if it truly ships elsewhere: `ledger.ts dismiss "games.example #G-1" --reason …`'),
      t.entries(),
    ]).toEqual([true, []]);
  });

  test("update previews what differs, then sends the form with the id and no track code, and replaces the invoice", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }]);
    const path = s.spec(raw([{ price: 30 }]));
    const r = await s.run(["update", "20000001", path]);
    expect(r.out).toContain('--- changes against the declaration as Camex has it:\n  price: "37.2" → "30.00"\n');
    expect(s.writes()).toEqual([]);
    const done = await s.run(["update", "20000001", path, "--yes"]);
    expect(Object.fromEntries(new URLSearchParams(s.writes()[0]!.body))).toEqual({
      shop: "games.example",
      product_type: "23",
      price: "30.00",
      currency: "GBP",
      quantity: "1",
      comment: KA,
      id: "20000001",
    });
    expect(done.out.trim().split("\n")).toEqual([
      "invoice on file: invoice.pdf",
      `filed: 20000001  expected  ${TRACK}  games.example  £30.00`,
    ]);
    expect(s.entries()).toMatchObject([{ parcel: 20000001, event: "update", declared: 3000 }]);
  });

  test("update with invoice null keeps the one on file: one write", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }]);
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([r.code, s.writes().length, r.out.trim()]).toEqual([0, 1, `filed: 20000001  expected  ${TRACK}  games.example  £30.00`]);
    expect((await s.run(["update", "20000001", s.spec(raw([{ price: 30 }], { invoice: null }))])).out).toContain(
      "invoice: the one on file stays\n--- no change against the declaration as Camex has it",
    );
  });

  test("an update's unclear answer is settled by the stored declaration", async () => {
    const applied = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }], { declare: { answer: "?", stores: true } });
    const r = await applied.run(["update", "20000001", applied.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([r.code, applied.entries().length]).toEqual([0, 1]);
    const lost = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }], { declare: { answer: "?" } });
    const q = await lost.run(["update", "20000001", lost.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([q.code, lost.entries()]).toEqual([1, []]);
  });

  test("an update Camex refuses as a taken track code files nothing", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }], { declare: { answer: "2" } });
    const r = await s.run(["update", "20000001", s.spec(raw([{ price: 30 }], { invoice: null })), "--yes"]);
    expect([r.code, r.err.trim(), s.entries(), s.writes().length]).toEqual([
      1,
      "camex: Camex refused the declaration: Camex says a parcel with this track code already exists",
      [],
      1,
    ]);
  });

  test("an update shipped to another forwarder is refused and records nothing", async () => {
    const s = setup([{ ...WAITING, invoice: true, comment: KA, type: "23" }]);
    const r = await s.run(["update", "20000001", s.spec(raw(undefined, { shipTo: ["Suite EL0000"] }))]);
    expect([r.code, r.err.includes("not filed: the order ships to Elsewhere's warehouse"), s.entries(), s.writes()]).toEqual([
      1,
      true,
      [],
      [],
    ]);
  });

  test("update: an id that is no number, or no parcel of the account", async () => {
    const s = setup([WAITING]);
    expect((await s.run(["update", "x1", s.spec()])).err).toContain("update: id must be a number, got x1");
    expect((await s.run(["update", "20000009", s.spec()])).err).toContain("no parcel 20000009 in this account's tabs");
    expect(s.writes()).toEqual([]);
  });
});

test("the profile's [declare] reaches the declaration: postage declared is in the price", () => {
  const withPostage = raw([{ price: 37.2 }], {}, { shipping: 3, total: 40.2 });
  expect(plan(withPostage).declaration.declaredCents).toBe(3720);
  expect(plan(withPostage, { policy: { shipping: true, giftCards: false } }).declaration.declaredCents).toBe(4020);
});
