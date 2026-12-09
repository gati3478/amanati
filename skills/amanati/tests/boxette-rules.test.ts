// Offline tests for boxette-rules.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { normalizeStored } from "../scripts/track.ts";
import {
  boxetteRules,
  buildBody,
  checkDeclaration,
  diffBodies,
  insuranceAdd,
  parseLimits,
  resolveServices,
} from "../scripts/boxette-rules.ts";
import { declare } from "../scripts/invoice.ts";
import { parseSpec } from "../scripts/order.ts";
import { FIRST_USER, SERVICES, SETTINGS, rawLimits, L270, balanced, decl, refuses } from "./specs.ts";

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
    refuses(() => resolveServices([113, 39, 203, 209, 208], 11111, L270, SETTINGS), /web app rejects/);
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

  test("a limits error names the client's call, not an endpoint path", () => {
    expect(() => parseLimits(rawLimits({ currentRateNationalBank: undefined }), SETTINGS)).toThrow(/limits\(\)/);
    expect(() => parseLimits(rawLimits({ currentRateNationalBank: undefined }), SETTINGS)).not.toThrow(/common\//);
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
    expect(diffBodies(current, { serviceDivideInformation: null, isInsuranceAddPayment: true })).toEqual([
      "isInsuranceAddPayment: null -> true",
    ]);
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
