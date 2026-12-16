// specs.ts — shared fixtures for the pure modules' tests: categories, one user's Boxette settings,
// limits at a given NBG rate, and spec builders.

import { expect } from "bun:test";
import {
  boxetteRules,
  checkDeclaration,
  parseLimits,
  type BoxetteSettings,
  type Limits,
} from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { declare, type DeclarePolicy } from "../plugin/skills/amanati/scripts/core/invoice.ts";
import { parseSpec } from "../plugin/skills/amanati/scripts/core/order.ts";

// What the first user's [declare] says: postage and what a gift card paid are left out.
export const FIRST_USER: DeclarePolicy = { shipping: false, giftCards: false };

export const CATEGORIES = new Set([3, 6, 16, 17, 21, 45, 190, 230]);
// The items' share of tax over every line of the spec, other parcels' included.
export const itemTax = (d: { lines: { tax: number }[] }): number => d.lines.reduce((s, l) => s + l.tax, 0);
export const KA = "სუნამოს ტესტერი";

// A fixture's override may give a field as undefined, to leave it out: an optional field holds no
// undefined (exactOptionalPropertyTypes), as a row read from JSON never does.
export type Loose<T> = { [K in keyof T]?: T[K] | undefined };
export const lacking = <T>(o: Loose<T>): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export const SERVICES = Object.fromEntries(
  [2, 39, 113, 201, 203, 208, 209].map((id) => [id, { serviceId: id, labelEn: "", servicePriceUsd: 0 }]),
);

// A settings fixture, a hand copy of the values one user files with; the profile itself may change.
export const SETTINGS: BoxetteSettings = {
  name: "Boxette",
  roomCodes: [],
  login: "Personal/Boxette",
  api: "https://api.boxette.ge/api/v1/",
  fromCountryId: 2,
  deliveryTypeId: 1,
  pickupOfficeId: 1,
  alwaysOnServices: [113, 39, 203, 209],
  insuranceTopUp: true,
  customsService: true,
};

export function rawLimits(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customPriceLimitNational: 300,
    currentRateNationalBank: 2.7,
    shipmentDeclaredCostForMinInsuranceInUsd: 300,
    parcelDutyPercent: 18,
    shipmentServices: SERVICES,
    ...over,
  };
}

export const at = (rate: number): Limits => parseLimits(rawLimits({ currentRateNationalBank: rate }), SETTINGS);
export const L270 = at(2.7);

export type P = {
  price: number;
  qty?: number;
  categoryId?: number;
  description?: string;
  otherParcel?: boolean;
  line?: number;
  title?: string;
};

// One order as a spec holds it, every declaration field filled.
export function order(lines: P[], money: Record<string, unknown>, id = "1") {
  return {
    shop: "shop.example.com",
    orderId: id,
    currency: "USD",
    lines: lines.map((l) => ({ title: "item", categoryId: 16, qty: 1, description: KA, ...l })),
    tax: 0,
    shipping: 0,
    ...money,
  };
}

export function spec(lines: P[], money: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { trackCode: null, invoice: "/x/invoice.pdf", orders: [order(lines, money)], ...extra };
}

type Money = { discount?: number; tax?: number; shipping?: number; credit?: number; shippingTaxed?: boolean; pricesIncludeTax?: boolean };

// An order whose total is the arithmetic total, for tests about allocation rather than
// transcription.
export function balancedOrder(lines: P[], money: Money, id = "1") {
  const items = lines.reduce((s, l) => s + Math.round(l.price * 100), 0);
  const total =
    items - Math.round((money.discount ?? 0) * 100) + Math.round((money.tax ?? 0) * 100) + Math.round((money.shipping ?? 0) * 100);
  return order(lines, { ...money, total: total / 100 }, id);
}

export function balanced(lines: P[], money: Money) {
  return { trackCode: null, invoice: "/x/invoice.pdf", orders: [balancedOrder(lines, money)] };
}

// A raw spec through the order model and Boxette's declaration, as boxette.ts runs them.
// The declaration Boxette would file: the neutral allocation, then Boxette's form rules.
export const decl = (raw: unknown, policy: DeclarePolicy = FIRST_USER) =>
  checkDeclaration(declare(parseSpec(raw), "USD", policy), boxetteRules(CATEGORIES));
export const declared = (raw: unknown) => decl(raw).lines.map((l) => (l.otherParcel ? null : l.declared));
export const refuses = (fn: () => unknown, msg: RegExp) => expect(fn).toThrow(msg);

// A row of Boxette's parcel list as served on 11-12-2026: the 24 keys every delivered parcel's row
// carried that day, the values made up. `readyForPickupDate` comes with a parcel in Tbilisi: a row
// not there yet has no such key. An override given as undefined leaves its key out.
const stamp = (day: string) => ({ date: `${day} 12:00:00.000000`, timezone_type: 3, timezone: "Asia/Tbilisi" });
export const listedParcel = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  lacking({
    shipmentId: 20000001,
    countryId: 2,
    mainAddressId: 1,
    deliveryFromFromcountryTypeId: 1,
    commonStatusCode: "COMMON_STATUS_DELIVERED",
    commonStatusDate: stamp("2026-11-20"),
    dateCreated: stamp("2026-11-01"),
    receiveTcountryExpectedDate: stamp("2026-11-18"),
    readyForPickupDate: stamp("2026-11-17"),
    onlineShop: "shop.example",
    trCode: "1Z999AA10000000009",
    description: KA,
    shipmentTypeId: 16,
    services: [113, 39, 203, 209],
    isDeclared: true,
    declaredUsd: 36.9,
    declaredPriceUsd: 36.9,
    isPaid: true,
    isDetainedAtCustoms: false,
    isDutyCharged: false,
    priceUsd: 9.5,
    priceNational: 25.65,
    weight: 0.5,
    boardNumber: 1,
    outstockDepartment: 1,
    ...over,
  });
