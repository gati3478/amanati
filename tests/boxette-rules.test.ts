// Offline tests for boxette-rules.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { normalizeStored } from "../plugin/skills/amanati/scripts/core/track.ts";
import {
  keptCents,
  boxetteRules,
  buildBody,
  checkDeclaration,
  diffBodies,
  insuranceAdd,
  parseLimits,
  parseParcels,
  parseTrackExists,
  resolveServices,
} from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { declare } from "../plugin/skills/amanati/scripts/core/invoice.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { FIRST_USER, SERVICES, SETTINGS, rawLimits, L270, balanced, decl, listedParcel, refuses } from "./specs.ts";

describe("services (C13, I4)", () => {
  test("the default follows the line", () => {
    expect(resolveServices(undefined, 11111, L270, SETTINGS)).toEqual([113, 39, 203, 209]);
    expect(resolveServices(undefined, 11112, L270, SETTINGS)).toEqual([113, 39, 203, 209, 208]);
  });

  test("an override may add 2 or 201 but never drop the always-on four", () => {
    expect(resolveServices([113, 39, 203, 209, 201], 5000, L270, SETTINGS)).toEqual([113, 39, 203, 209, 201]);
    refuses(() => resolveServices([39, 203, 209], 5000, L270, SETTINGS), /drops 113/);
  });

  test("bad ids, strings and duplicates are refused", () => {
    refuses(() => resolveServices(["113", 39, 203, 209], 5000, L270, SETTINGS), /list of service ids/);
    refuses(() => resolveServices([113, 39, 203, 209, 999], 5000, L270, SETTINGS), /unknown service id\(s\) 999/);
    refuses(() => resolveServices([113, 39, 39, 203, 209], 5000, L270, SETTINGS), /duplicate/);
  });

  test("208 exactly at the line, both ways", () => {
    refuses(
      () => resolveServices([113, 39, 203, 209, 208], 11111, L270, SETTINGS),
      /\(299\.99 GEL at 2\.7\) is under 300 GEL — the web app rejects/,
    );
    refuses(() => resolveServices([113, 39, 203, 209], 11112, L270, SETTINGS), /208 must be on/);
  });
});

describe("insurance (I)", () => {
  test("additional payment strictly above $300, only with 113", () => {
    expect(insuranceAdd([113], 30000, L270, SETTINGS)).toBe(false);
    expect(insuranceAdd([113], 30001, L270, SETTINGS)).toBe(true);
    expect(insuranceAdd([39], 50000, L270, SETTINGS)).toBe(false);
  });
});

describe("limits", () => {
  test("a figure no check reads cannot stop a filing: duty percent may vanish", () => {
    expect(() => parseLimits(rawLimits({ parcelDutyPercent: undefined }), SETTINGS)).not.toThrow();
  });

  test("a missing, renamed or odd figure stops the run instead of turning into NaN", () => {
    refuses(() => parseLimits(rawLimits({ currentRateNationalBank: undefined }), SETTINGS), /currentRateNationalBank/);
    refuses(() => parseLimits(rawLimits({ customPriceLimitNational: "300" }), SETTINGS), /customPriceLimitNational/);
    refuses(() => parseLimits(rawLimits({ customPriceLimitNational: 0 }), SETTINGS), /customPriceLimitNational is 0/);
    refuses(() => parseLimits(rawLimits({ currentRateNationalBank: -2.5 }), SETTINGS), /currentRateNationalBank is -2.5/);
    refuses(() => parseLimits(rawLimits({ currentRateNationalBank: 2.59345 }), SETTINGS), /4 decimals/);
    refuses(() => parseLimits(rawLimits({ shipmentServices: { 113: SERVICES[113] } }), SETTINGS), /no longer offered/);
  });

  test("the service list is read whole though the profile requires no service: one missing stops the run", () => {
    const none = { ...SETTINGS, alwaysOnServices: [], customsService: false };
    expect(() => parseLimits(rawLimits(), none)).not.toThrow();
    refuses(() => parseLimits(rawLimits({ shipmentServices: undefined }), none), /limits: shipmentServices is undefined — the API changed/);
    refuses(() => parseLimits(rawLimits({ shipmentServices: null }), none), /limits: shipmentServices is null — the API changed/);
  });

  test("a limits error names the client's call, not an endpoint path", () => {
    expect(() => parseLimits(rawLimits({ currentRateNationalBank: undefined }), SETTINGS)).toThrow(/limits\(\)/);
    expect(() => parseLimits(rawLimits({ currentRateNationalBank: undefined }), SETTINGS)).not.toThrow(/common\//);
  });
});

describe("the parcel list (the v5 plan's TEST-3)", () => {
  // Every key the code reads off a row and cannot do without.
  const NEEDED = [
    "shipmentId",
    "commonStatusCode",
    "isDeclared",
    "declaredUsd",
    "onlineShop",
    "trCode",
    "description",
    "services",
    "shipmentTypeId",
    "isPaid",
    "isDetainedAtCustoms",
    "commonStatusDate",
    "receiveTcountryExpectedDate",
  ];

  test("a row as Boxette serves it is read, and handed on as served, its other keys with it", () => {
    const row = listedParcel();
    expect(parseParcels([row])[0] as unknown).toBe(row);
    expect(parseParcels([])).toEqual([]);
  });

  test("a parcel not in Tbilisi yet has no readyForPickupDate, and one there may hold none", () => {
    expect(() => parseParcels([listedParcel({ readyForPickupDate: undefined })])).not.toThrow();
    expect(() => parseParcels([listedParcel({ readyForPickupDate: null })])).not.toThrow();
  });

  test("null is read where a filing leaves a field empty, and on a parcel not billed or not flown yet", () => {
    const empty = { onlineShop: null, trCode: null, description: null, services: null, shipmentTypeId: null };
    const early = { isPaid: null, commonStatusDate: null, receiveTcountryExpectedDate: null };
    expect(() => parseParcels([listedParcel({ ...empty, ...early })])).not.toThrow();
  });

  test("a total is a number or a number as text; a parcel Boxette has not declared may have none", () => {
    expect(() => parseParcels([listedParcel({ declaredUsd: "36.90" }), listedParcel({ declaredUsd: 37 })])).not.toThrow();
    expect(() => parseParcels([listedParcel({ isDeclared: false, declaredUsd: null })])).not.toThrow();
    refuses(() => parseParcels([listedParcel({ declaredUsd: null })]), /parcel 20000001 is declared, but its declaredUsd is null/);
  });

  test("what is not a list, and a row that is not an object, are refused", () => {
    refuses(() => parseParcels({}), /Boxette's parcel list is not a list: \{\}/);
    refuses(() => parseParcels([listedParcel(), "a row"]), /Boxette's parcel list: row 2 is "a row"/);
    refuses(() => parseParcels([null]), /row 1 is null/);
  });

  test.each(NEEDED)("a row without %s is refused, naming the key and the parcel", (key) => {
    const at = key === "shipmentId" ? "row 1" : "parcel 20000001";
    refuses(
      () => parseParcels([listedParcel({ [key]: undefined })]),
      new RegExp(`Boxette's parcel list: ${at} has no ${key} — the API changed`),
    );
  });

  test("a key that goes by another name is a key that is not there", () => {
    refuses(() => parseParcels([listedParcel({ shipmentId: undefined, shipmentID: 20000001 })]), /row 1 has no shipmentId/);
    refuses(() => parseParcels([listedParcel({ trCode: undefined, trackCode: "1Z1" })]), /parcel 20000001 has no trCode/);
  });

  test.each([
    ["shipmentId", "20000001"],
    ["shipmentId", 7.5],
    ["commonStatusCode", 3],
    ["commonStatusCode", ""],
    ["isDeclared", "true"],
    ["isDeclared", 1],
    ["declaredUsd", "abc"],
    ["declaredUsd", ""],
    ["declaredUsd", true],
    ["onlineShop", 5],
    ["trCode", 94000000000000],
    ["description", 0],
    ["services", "113"],
    ["services", [113, "39"]],
    ["shipmentTypeId", "16"],
    ["isPaid", "yes"],
    ["isDetainedAtCustoms", null],
    ["commonStatusDate", "2026-11-20"],
    ["commonStatusDate", { date: 20261120 }],
    ["receiveTcountryExpectedDate", {}],
    ["readyForPickupDate", { date: null }],
    ["dateCreated", "2026-11-01"],
  ])("a row whose %s is %j is refused", (key, value) => {
    const at = key === "shipmentId" ? "row 1" : "parcel 20000001";
    refuses(
      () => parseParcels([listedParcel({ [key]: value })]),
      new RegExp(`Boxette's parcel list: ${at}'s ${key} is .+, not .+ — the API changed`),
    );
  });

  test("a refusal names the client's call, not an endpoint path", () => {
    expect(() => parseParcels([listedParcel({ isPaid: undefined })])).toThrow(/parcels\(\)/);
    expect(() => parseParcels([listedParcel({ isPaid: undefined })])).not.toThrow(/shipment\//);
  });
});

describe("Boxette's own check of a track code", () => {
  test("answers yes or no", () => {
    expect([parseTrackExists({ exists: true }), parseTrackExists({ exists: false })]).toEqual([true, false]);
  });

  // A check that read "no" off an answer it could not read would let a second parcel take the code.
  test("an answer that does not say is refused, never read as no", () => {
    for (const answer of [{}, { exist: true }, { exists: "true" }, { exists: 1 }, { exists: null }, null, [], "true"]) {
      refuses(() => parseTrackExists(answer), /Boxette's track code check answered .+, not \{exists: true \| false\} — the API changed/);
    }
  });
});

// Seen on 10-12-2026: three totals the ledger had as sent, each a cent above Boxette's list.
describe("what Boxette keeps of a total", () => {
  test("the three totals seen live each lose their last cent", () => {
    expect([3691, 1799, 3773].map(keptCents)).toEqual([3690, 1798, 3772]);
  });

  test("most totals are kept whole, and none loses more than a cent or gains one", () => {
    expect([0, 1, 1000, 1001, 2000, 29999].map(keptCents)).toEqual([0, 1, 1000, 1001, 2000, 29999]);
    const all = Array.from({ length: 100_000 }, (_, sent) => sent - keptCents(sent));
    expect([Math.min(...all), Math.max(...all)]).toEqual([0, 1]);
    expect(all.filter((lost) => lost === 1).length).toBe(4586);
  });

  // Why the rule is asked of a total as sent, never of one read back off the list.
  test("a kept total may itself be one that loses a cent", () => {
    expect([58, 57].map(keptCents)).toEqual([57, 56]);
  });
});

describe("request body and update diff (L8, L9)", () => {
  const d = decl(balanced([{ price: 19.99 }, { price: 19.99 }, { price: 9.99 }], { discount: 10 }));

  test("prices go out as exact 2-decimal numbers; a null invoice leaves invoiceFile out", () => {
    const body = buildBody(d, [113, 39, 203, 209], L270, null, SETTINGS);
    expect(body.shipmentProducts.map((p) => p.productPriceUsd)).toEqual([15.99, 15.99, 7.99]);
    expect("invoiceFile" in body).toBe(false);
    expect(body.isInsuranceAddPayment).toBe(false);
    expect(buildBody(d, [113], L270, { ext: "pdf", base64: "AA==" }, SETTINGS).invoiceFile).toEqual({
      fileExtension: "pdf",
      fileContentInBase64: "AA==",
    });
  });

  test("the diff ignores number formatting and service order, and shows drops", () => {
    const next = { declaredPriceUsd: 350, shipmentServiceIds: [113, 39, 203, 209], shipmentProducts: [{ productPriceUsd: 350 }] };
    const current = {
      declaredPriceUsd: "350.00",
      shipmentServiceIds: [209, 203, 39, 113],
      shipmentProducts: [{ productPriceUsd: "350.00", productId: 9 }],
      extra: 1,
    };
    expect(diffBodies(current, next)).toEqual(["extra: 1 -> (not sent; the replacement drops it)"]);
    expect(diffBodies({ ...current, declaredPriceUsd: 351 }, next)[0]).toMatch(/^declaredPriceUsd: 351 -> 350/);
  });

  test("a no-change round trip is silent: Boxette's stored forms and edit-form-only fields", () => {
    // the shape `show` returned for parcel 4000000 on 16-11-2026
    const current = {
      serviceDivideInformation: [],
      isInsuranceAddPayment: null,
      isDeclared: true,
      isHasInvoicePhoto: true,
      phoneCount: null,
      preNationalDeliveryPayTypeId: null,
    };
    expect(diffBodies(current, { serviceDivideInformation: null, isInsuranceAddPayment: false })).toEqual([]);
    // null whatever was sent, so it says nothing of a parcel that has the extra insurance.
    expect(diffBodies(current, { serviceDivideInformation: null, isInsuranceAddPayment: true })).toEqual([]);
    expect(diffBodies({ isInsuranceAddPayment: false }, { isInsuranceAddPayment: true })).toEqual(["isInsuranceAddPayment: false -> true"]);
  });

  test("a long numeric track code compares as text, so a changed last digit shows", () => {
    expect(diffBodies({ trackCode: "9400100000000000000167" }, { trackCode: "9400100000000000000168" })).toHaveLength(1);
  });
});

describe("the profile's settings", () => {
  const d = decl(balanced([{ price: 19.99 }], {}));

  test("a settings change reaches the body", () => {
    const elsewhere = { ...SETTINGS, fromCountryId: 5, deliveryTypeId: 2, pickupOfficeId: 3 };
    expect(buildBody(d, [113], L270, null, elsewhere)).toMatchObject({
      fromCountryId: 5,
      deliveryFromFcountryTypeId: 2,
      departIdPreDelivery: 3,
    });
  });

  test("the always-on list is the profile's", () => {
    const only = { ...SETTINGS, alwaysOnServices: [113] };
    expect(resolveServices(undefined, 5000, L270, only)).toEqual([113]);
    refuses(() => resolveServices([39], 5000, L270, only), /drops 113, which are on every parcel by your profile's ruling/);
  });

  test("customs_service false: 208 is never added nor required at the line, may be asked for there, and is still refused below it", () => {
    const own = { ...SETTINGS, customsService: false };
    expect(resolveServices(undefined, 11112, L270, own)).toEqual([113, 39, 203, 209]);
    expect(resolveServices([113, 39, 203, 209], 11112, L270, own)).toEqual([113, 39, 203, 209]);
    expect(resolveServices([113, 39, 203, 209, 208], 11112, L270, own)).toEqual([113, 39, 203, 209, 208]);
    refuses(() => resolveServices([113, 39, 203, 209, 208], 11111, L270, own), /web app rejects/);
  });

  test("insurance_top_up false: the additional payment is never accepted", () => {
    expect(insuranceAdd([113], 50000, L270, { ...SETTINGS, insuranceTopUp: false })).toBe(false);
  });

  test("208 must be offered only where the profile files with it", () => {
    const no208 = rawLimits({ shipmentServices: Object.fromEntries(Object.entries(SERVICES).filter(([id]) => id !== "208")) });
    refuses(() => parseLimits(no208, SETTINGS), /service\(s\) 208 no longer offered/);
    expect(() => parseLimits(no208, { ...SETTINGS, customsService: false })).not.toThrow();
  });

  test("limits stop when an always-on service is no longer offered", () => {
    refuses(() => parseLimits(rawLimits(), { ...SETTINGS, alwaysOnServices: [113, 77] }), /service\(s\) 77 no longer offered/);
  });

  test("a stored track code is read leniently: anything but a string is no code", () => {
    expect(normalizeStored(" 1z 999 aa1 ")).toBe("1Z999AA1");
    expect(normalizeStored("")).toBeNull();
    expect(normalizeStored(null)).toBeNull();
    expect(normalizeStored(42)).toBeNull();
  });
});

describe("Boxette's form rules on a declaration", () => {
  const bare = (line: Record<string, unknown>) =>
    declare(
      parseSpec({
        invoice: null,
        orders: [
          {
            shop: "x.com",
            orderId: "1",
            currency: "USD",
            tax: 0,
            shipping: 0,
            total: 10,
            lines: [{ title: "a", qty: 1, price: 10, ...line }],
          },
        ],
      }),
      "USD",
      FIRST_USER,
    );
  const rules = boxetteRules(new Set([16]));

  test("each rule refuses with today's words, naming the line", () => {
    expect(() => checkDeclaration(bare({ description: "ა" }), rules)).toThrow(
      "orders[0].lines[0]: unknown categoryId undefined (boxette.ts categories)",
    );
    expect(() => checkDeclaration(bare({ categoryId: 16 }), rules)).toThrow("orders[0].lines[0]: description is empty");
    expect(() => checkDeclaration(bare({ categoryId: 16, description: "ა".repeat(256) }), rules)).toThrow(
      "orders[0].lines[0]: description is over 255 characters",
    );
  });

  test("an English description is a warning, kept with the declaration's own", () => {
    expect(checkDeclaration(bare({ categoryId: 16, description: "soap" }), rules).warnings).toEqual([
      'orders[0].lines[0]: description is not Georgian: "soap" (phrases lists past ones)',
    ]);
  });
});
