// Offline tests for plan.ts: every rule of a Boxette filing, decided on plain facts. Each refusal
// keeps the wording boxette.ts printed before the plan was a module of its own.

import { describe, expect, test } from "bun:test";
import { OPEN_STATUS } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { Refusal } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { planFiling, type FilingFacts } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-plan.ts";
import { CATEGORIES, FIRST_USER, SETTINGS, L270, order, spec } from "./specs.ts";

const ROOM = "GE0000";
const WAREHOUSE = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
const SHIPPED_TO = ["Someone", `1 Warehouse Rd ${ROOM}`, "Wilmington, DE"];
const PDF = { ext: "pdf", base64: "AA==" };

type Over = Partial<Omit<FilingFacts, "spec">> & { spec?: Record<string, unknown> };

function facts(over: Over = {}): FilingFacts {
  const raw = over.spec ?? spec([{ price: 20 }], { total: 20 }, { shipTo: SHIPPED_TO });
  return {
    cmd: "create",
    id: null,
    roomCode: ROOM,
    others: [{ id: "other", name: "OtherForwarder", roomCodes: ["OF1234"] }],
    limits: L270,
    parcels: [],
    status: OPEN_STATUS,
    form: null,
    trackTaken: false,
    invoiceFile: PDF,
    policy: FIRST_USER,
    settings: { ...SETTINGS, name: "Boxette", roomCodes: [] },
    categoryIds: CATEGORIES,
    ...over,
    spec: parseSpec(raw),
  };
}

const form = (over: Record<string, unknown> = {}) => ({
  trackCode: null,
  isDeclared: true,
  shipmentServiceIds: [113, 39, 203, 209],
  departIdPreDelivery: 1,
  addressIdPreDelivery: null,
  ...over,
});

const update = (over: Over = {}): FilingFacts =>
  facts({
    cmd: "update",
    id: 4,
    parcels: [{ shipmentId: 4, commonStatusCode: OPEN_STATUS, trCode: null } as never],
    form: form(),
    ...over,
  });

const refused = (f: FilingFacts, msg: RegExp | string) => {
  expect(() => planFiling(f)).toThrow(Refusal);
  expect(() => planFiling(f)).toThrow(msg);
};

describe("the address gate", () => {
  test("an order shipped to this account's room code is filed", () => {
    expect(planFiling(facts()).body.onlineShop).toBe("shop.example.com");
  });

  test("another forwarder's room code is refused, naming it", () => {
    refused(
      facts({ spec: spec([{ price: 20 }], { total: 20 }, { shipTo: ["Someone", "9 Other St OF1234"] }) }),
      "not filed: the order ships to OtherForwarder's warehouse, not Boxette's",
    );
  });

  test("a home address is refused, quoting it", () => {
    refused(
      facts({ spec: spec([{ price: 20 }], { total: 20 }, { shipTo: ["Rua Exemplo 1", "Lisboa"] }) }),
      /no forwarder's room code: Rua Exemplo 1, Lisboa/,
    );
  });

  test("a profile room code that is not the account's stops the filing", () => {
    refused(
      facts({ settings: { ...SETTINGS, name: "Boxette", roomCodes: ["ZZ0000"] } }),
      `the account's room code ${ROOM} is not in [forwarders.boxette] room_codes`,
    );
    // The check is of the account, not the address: it runs on an update that gives no shipTo.
    refused(
      update({ spec: spec([{ price: 20 }], { total: 20 }), settings: { ...SETTINGS, name: "Boxette", roomCodes: ["ZZ0000"] } }),
      `the account's room code ${ROOM} is not in [forwarders.boxette] room_codes`,
    );
  });

  test("create needs shipTo and an invoice file", () => {
    refused(facts({ spec: spec([{ price: 20 }], { total: 20 }) }), "create needs shipTo");
    refused(facts({ spec: spec([{ price: 20 }], { total: 20 }, { shipTo: SHIPPED_TO, invoice: null }) }), "create needs an invoice file");
  });
});

describe("update", () => {
  test("a parcel not in the account is refused", () => {
    refused(update({ parcels: [], status: "" }), "no parcel 4 in this account");
  });

  test("a shipped parcel (no edit form) is refused", () => {
    refused(update({ form: null }), "parcel 4 can no longer be edited");
  });

  test("past expected, a declared parcel is refused", () => {
    refused(update({ status: WAREHOUSE }), "parcel 4 is RECEIVED_AT_THE_INSTOCK and already declared");
  });

  test("past expected, a NOT DECLARED parcel keeps its locked services and track code", () => {
    const locked = { status: WAREHOUSE, form: form({ isDeclared: false, trackCode: "1Z999", shipmentServiceIds: [113, 39, 203, 209] }) };
    const p = planFiling(update(locked));
    expect(p.services).toEqual([113, 39, 203, 209]);
    expect(p.body.shipmentServiceIds).toEqual([113, 39, 203, 209]);
    expect(p.body.trackCode).toBe("1Z999");

    refused(update({ ...locked, form: form({ isDeclared: false, shipmentServiceIds: [113] }) }), "its services are locked at 113");
    refused(update({ ...locked, spec: spec([{ price: 20 }], { total: 20 }, { trackCode: "1Z000" }) }), "its track code is locked at 1Z999");
  });

  test("a null track code keeps the stored one; a USPS twin of it is no change", () => {
    expect(planFiling(update({ form: form({ trackCode: "9300100000000000000258" }) })).body.trackCode).toBe("9300100000000000000258");
    const twin = spec([{ price: 20 }], { total: 20 }, { trackCode: "420197209300100000000000000258" });
    expect(planFiling(update({ spec: twin, form: form({ trackCode: "9300100000000000000258" }) })).body.trackCode).toBe(
      "9300100000000000000258",
    );
  });

  test("changes list what differs from the edit form; a create has none", () => {
    const p = planFiling(update({ spec: spec([{ price: 20 }], { total: 20 }, { trackCode: "1Z123" }) }));
    expect(p.changes!.some((c) => c.startsWith('trackCode: null -> "1Z123"'))).toBe(true);
    expect(planFiling(facts()).changes).toBeNull();
  });

  test("invoice null sends the stored invoice back, and says so", () => {
    const stored = { fileExtension: "pdf", fileContentInBase64: "QkI=" };
    const p = planFiling(
      update({ spec: spec([{ price: 20 }], { total: 20 }, { invoice: null }), invoiceFile: null, form: form({ invoiceFile: stored }) }),
    );
    expect(p.body.invoiceFile).toEqual(stored);
    expect(p.invoiceNote).toBe("invoiceFile: the stored one, sent back unchanged");
  });

  test("208 with no invoice anywhere is refused before Boxette sees it", () => {
    const big = spec([{ price: 200 }], { total: 200 }, { invoice: null });
    refused(update({ spec: big, invoiceFile: null }), "parcel 4 has no invoice stored and 208 needs one");
  });
});

describe("duplicates", () => {
  test("a code Boxette already holds is refused", () => {
    refused(
      facts({ spec: spec([{ price: 20 }], { total: 20 }, { shipTo: SHIPPED_TO, trackCode: "1Z123" }), trackTaken: true }),
      "track code 1Z123 is already on a parcel; update that one instead",
    );
  });

  test("a USPS twin in the account's list is a duplicate", () => {
    const parcels = [{ shipmentId: 3, commonStatusCode: OPEN_STATUS, trCode: "420197209300100000000000000258" } as never];
    const s = spec([{ price: 20 }], { total: 20 }, { shipTo: SHIPPED_TO, trackCode: "9300100000000000000258" });
    refused(facts({ spec: s, parcels }), "is already on parcel 3 (420197209300100000000000000258)");
  });
});

describe("the ledger entry", () => {
  // An add-on tells a book from it (category 190).
  test("the ledger draft carries each line's categoryId", () => {
    const p = planFiling(
      facts({
        spec: spec(
          [
            { price: 12, categoryId: 190 },
            { price: 8, categoryId: 3 },
          ],
          { total: 20 },
          { shipTo: SHIPPED_TO },
        ),
      }),
    );
    expect(p.ledger.lines.map((l) => l.categoryId)).toEqual([190, 3]);
  });

  test("it carries this parcel's lines only, each under its order key", () => {
    const o = {
      ...order(
        [
          { price: 30, title: "Magnet" },
          { price: 10, otherParcel: true },
          { price: 20, title: "Calendar", line: 4 },
        ],
        { total: 60 },
        "MPR-1",
      ),
      shop: "mapprints.com",
    };
    const p = planFiling(facts({ spec: { trackCode: "9434", shipTo: SHIPPED_TO, invoice: "/x/i.pdf", orders: [o] } }));
    expect(p.ledger).toEqual({
      forwarder: "boxette",
      trackCode: "9434",
      currency: "USD",
      declared: 5000,
      lines: [
        { key: "mapprints.com #MPR-1 /1", title: "Magnet", qty: 1, paid: 3000, declared: 3000, categoryId: 16 },
        { key: "mapprints.com #MPR-1 /4", title: "Calendar", qty: 1, paid: 2000, declared: 2000, categoryId: 16 },
      ],
    });
  });
});

test("the profile's [declare] reaches the declaration: postage declared is in the body's prices", () => {
  const withPostage = spec([{ price: 20 }], { shipping: 5, total: 25 }, { shipTo: SHIPPED_TO });
  expect(planFiling(facts({ spec: withPostage })).body.shipmentProducts).toMatchObject([{ productPriceUsd: 20 }]);
  expect(planFiling(facts({ spec: withPostage, policy: { shipping: true, giftCards: false } })).body.shipmentProducts).toMatchObject([
    { productPriceUsd: 25 },
  ]);
});

test("customs_service false: a parcel at the line is filed without 208, and warned of, since the user clears customs", () => {
  const settings = { ...SETTINGS, customsService: false };
  const plan = planFiling(facts({ spec: spec([{ price: 200 }], { total: 200 }, { shipTo: SHIPPED_TO }), settings }));
  expect(plan.services).not.toContain(208);
  expect(plan.warnings).toContain(
    "540.00 GEL at NBG 2.7 reaches the 300 GEL limit: customs will charge this parcel, and your profile files it without Boxette's customs service (208): clear it with the Revenue Service yourself",
  );
  expect(planFiling(facts({ spec: spec([{ price: 200 }], { total: 200 }, { shipTo: SHIPPED_TO }) })).warnings.join("\n")).not.toContain(
    "clear it",
  );
});
