// order.ts — what a shop's order says, before any forwarder's rules: the spec as the user approves
// it, one Order per invoice, its amounts as printed in integer minor units. Pure.
//
// A spec: { trackCode, shipTo, invoice, services, orders: [Order, …] }. The declaration fields on
// a line (categoryId, description, otherParcel) are carried here and checked by invoice.ts.

import { extname } from "node:path";
import { SpecError } from "./errors.ts";
import { CURRENCIES, formatMinor, toMinor, type Currency } from "./money.ts";
import { isMailRelay, shopBrand, shopHost } from "./shop.ts";
import { normalizeTrack } from "./track.ts";

export { SpecError } from "./errors.ts";

export const GEORGIAN = /[ა-ჿ]/;

export type OrderLine = {
  line: number; // the line's position on the shop's order page or confirmation, or in amazon.ts's items, from 1
  title: string; // the item's name, short (reference/filing.md): the dashboard and the ledger show it
  qty: number;
  price: number; // the line total as printed, after a discount printed on that line
  categoryId?: unknown;
  description?: unknown;
  otherParcel?: unknown;
};

export type Order = {
  shop: string;
  orderId: string;
  currency: Currency;
  lines: OrderLine[];
  discount: number;
  tax: number;
  shipping: number;
  shippingTaxed: boolean;
  pricesIncludeTax: boolean; // the printed prices hold their tax (VAT): `tax` is only what they do not, the shipping's
  credit: number;
  total: number; // before gift cards
};

export type Spec = {
  trackCode: string | null;
  shipTo: string[] | null;
  invoice: string | null; // null on update keeps the stored invoice
  services: unknown;
  shop: string; // every order's shop: one parcel, one store
  orders: Order[];
};

// A spec's `orders` entry as JSON, decimals as printed: what Claude writes into the spec file and
// order.ts parses into an Order, as a shop's reader builds it (amazon-order.ts, etsy-order.ts). No
// `shippingTaxed`: a shop's page does not say, so Claude adds it.
export type SpecOrder = {
  shop: string;
  orderId: string;
  currency: Currency;
  lines: { line: number; title: string; qty: number; price: number }[];
  discount: number;
  tax: number;
  shipping: number;
  credit: number;
  total: number;
  pricesIncludeTax?: boolean; // a VAT site's: its `tax` is the postage's, never the items'
};

const SPEC_KEYS = ["trackCode", "shipTo", "invoice", "services", "orders"];
const MONEY_KEYS = ["discount", "tax", "shipping", "shippingTaxed", "pricesIncludeTax", "credit", "total"];
const ORDER_KEYS = ["shop", "orderId", "currency", "lines", ...MONEY_KEYS];
const LINE_KEYS = ["line", "title", "qty", "price", "categoryId", "description", "otherParcel"];

const INVOICE_TYPES = ["pdf", "jpg", "jpeg", "png"]; // what forwarders' web apps accept

function fail(msg: string): never {
  throw new SpecError(msg);
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// The order key for a line: "scentshelf.com #7000000 /3".
export const lineKey = (o: Order, l: OrderLine): string => `${o.shop} #${o.orderId} /${l.line}`;

// The order key: three parts, one space between, no * or ? (a lookup by key reads them as
// wildcards). A shop or orderId part may hold none of the separators either.
const KEY_PART = /^[^\s#/*?]+$/;
export const KEY = /^[^\s#/*?]+ #([^\s#/*?]+) \/[1-9]\d*$/; // group 1: the orderId

export type KeyParts = { host: string; orderId: string; order: string; line: number };

// An order key's parts: "amazon.com #111-1 /3" → amazon.com, 111-1, "amazon.com #111-1", 3.
export function parseKey(key: string): KeyParts | null {
  const m = KEY.exec(key);
  if (!m) {
    return null;
  }

  const host = key.slice(0, key.indexOf(" "));
  return { host, orderId: m[1]!, order: `${host} #${m[1]}`, line: Number(key.slice(key.lastIndexOf("/") + 1)) };
}

// One number at two sites of one shop, "shop.com #1" and "shop.eu #1": one order written under two
// names, or two orders that share a number. The keys cannot say which.
export const atAnotherSite = (a: KeyParts, b: KeyParts): boolean =>
  a.orderId === b.orderId && a.host !== b.host && shopBrand(a.host) === shopBrand(b.host);

function unknownKeys(o: Record<string, unknown>, known: string[], at: string, what: string): void {
  const extra = Object.keys(o).filter((k) => !known.includes(k));
  if (extra.length) {
    fail(`${at}unknown ${what}(s) ${extra.join(", ")} — known: ${known.join(", ")}`);
  }
}

function parseLine(raw: unknown, at: string, index: number): OrderLine {
  if (!isObject(raw)) {
    fail(`${at} must be an object`);
  }

  unknownKeys(raw, LINE_KEYS, `${at}: `, "field");

  const line = raw.line === undefined ? index + 1 : raw.line;
  if (!Number.isInteger(line) || (line as number) < 1) {
    fail(`${at}: line must be a whole number ≥ 1`);
  }

  if (typeof raw.title !== "string" || !raw.title.trim()) {
    fail(`${at}: title is empty`);
  }

  if (!Number.isInteger(raw.qty) || (raw.qty as number) < 1) {
    fail(`${at}: qty must be a whole number ≥ 1`);
  }

  return {
    line: line as number,
    title: raw.title.trim(),
    qty: raw.qty as number,
    price: toMinor(raw.price, `${at}.price`),
    categoryId: raw.categoryId,
    description: raw.description,
    otherParcel: raw.otherParcel,
  };
}

function parseOrder(raw: unknown, at: string): Order {
  if (!isObject(raw)) {
    fail(`${at} must be an object`);
  }

  unknownKeys(raw, ORDER_KEYS, `${at}: `, "field");
  const shop = typeof raw.shop === "string" ? shopHost(raw.shop) : "";
  if (!shop || !KEY_PART.test(shop)) {
    fail(`${at}.shop must be the store's hostname`);
  }

  if (isMailRelay(shop)) {
    fail(`${at}.shop: ${shop} sends mail for many shops: name the shop's own site`);
  }

  if (typeof raw.orderId !== "string" || !raw.orderId.trim()) {
    fail(`${at}.orderId must be the order number as the shop prints it`);
  }

  if (!KEY_PART.test(raw.orderId.trim())) {
    fail(
      `${at}.orderId ${JSON.stringify(raw.orderId)} must be written without spaces, #, /, * or ?: it is part of the order key "shop #orderId /line"`,
    );
  }

  if (!CURRENCIES.includes(raw.currency as Currency)) {
    fail(`${at}.currency must be ${CURRENCIES.slice(0, -1).join(", ")} or ${CURRENCIES.at(-1)}, got ${JSON.stringify(raw.currency)}`);
  }

  const amount = (k: string, optional: boolean): number => (optional && raw[k] === undefined ? 0 : toMinor(raw[k], `${at}.${k}`));
  const discount = amount("discount", true);
  const tax = amount("tax", false);
  const shipping = amount("shipping", false);
  const credit = amount("credit", true);
  const total = amount("total", false);
  if ([discount, tax, shipping, credit].some((c) => c < 0)) {
    fail(`${at}: discount, tax, shipping and credit are amounts as printed, ≥ 0`);
  }

  for (const flag of ["shippingTaxed", "pricesIncludeTax"]) {
    if (raw[flag] !== undefined && typeof raw[flag] !== "boolean") {
      fail(`${at}: ${flag} must be true or false`);
    }
  }

  if (raw.pricesIncludeTax && tax > 0 && shipping === 0) {
    fail(
      `${at}: pricesIncludeTax with tax ${formatMinor(tax)} and no shipping: with tax inside the prices only the shipping's is outside them`,
    );
  }

  if (raw.shippingTaxed && raw.pricesIncludeTax) {
    fail(`${at}: pricesIncludeTax and shippingTaxed both: with tax inside the prices, the tax row is the shipping's already`);
  }

  if (!Array.isArray(raw.lines) || !raw.lines.length) {
    fail(`${at}.lines must be a non-empty list`);
  }

  const lines = raw.lines.map((l, i) => parseLine(l, `${at}.lines[${i}]`, i));
  const twice = lines.find((l, i) => lines.findIndex((m) => m.line === l.line) !== i);
  if (twice) {
    fail(`${at}: line ${twice.line} twice`);
  }

  const items = lines.reduce((s, l) => s + l.price, 0);
  if (items - discount + tax + shipping !== total) {
    fail(
      `${at}: lines ${formatMinor(items)} − discount ${formatMinor(discount)} + tax ${formatMinor(tax)} + shipping ${formatMinor(shipping)} = ${formatMinor(items - discount + tax + shipping)}, but the invoice total is ${formatMinor(total)}`,
    );
  }

  return {
    shop,
    orderId: raw.orderId.trim(),
    currency: raw.currency as Currency,
    lines,
    discount,
    tax,
    shipping,
    shippingTaxed: raw.shippingTaxed === true,
    pricesIncludeTax: raw.pricesIncludeTax === true,
    credit,
    total,
  };
}

// The spec as the user approved it, checked field by field: a typo or an old field name stops the
// run rather than dropping a value, and each order's figures must add up to its invoice total.
export function parseSpec(raw: unknown): Spec {
  if (!isObject(raw)) {
    fail("the spec must be a JSON object");
  }

  const money = MONEY_KEYS.filter((k) => k in raw);
  if (money.length) {
    fail(`${money.join(", ")} ${money.length > 1 ? "go" : "goes"} inside each order`);
  }

  unknownKeys(raw, SPEC_KEYS, "", "spec field");

  const shipTo = raw.shipTo;
  if (shipTo !== undefined && (!Array.isArray(shipTo) || !shipTo.length || shipTo.some((l) => typeof l !== "string" || !l.trim()))) {
    fail("shipTo must be the ship-to address as printed, a list of its non-empty lines");
  }

  if (raw.invoice !== null && (typeof raw.invoice !== "string" || !raw.invoice)) {
    fail("invoice must be a file path (or null on update, to keep the stored one)");
  }

  if (typeof raw.invoice === "string") {
    const ext = extname(raw.invoice).slice(1).toLowerCase();
    if (!INVOICE_TYPES.includes(ext)) {
      fail(`invoice must be ${INVOICE_TYPES.join("/")}, not .${ext}`);
    }
  }

  if (!Array.isArray(raw.orders) || !raw.orders.length) {
    fail("orders must be a non-empty list, one entry per invoice");
  }

  const orders = raw.orders.map((o, i) => parseOrder(o, `orders[${i}]`));
  const shops = [...new Set(orders.map((o) => o.shop))];
  if (shops.length > 1) {
    fail(`one parcel comes from one store, but the orders name ${shops.join(" and ")}`);
  }

  if (new Set(orders.map((o) => o.pricesIncludeTax)).size > 1) {
    fail("the orders disagree on pricesIncludeTax: one shop prints its prices one way");
  }

  const ids = orders.map((o) => o.orderId);
  const repeated = ids.find((id, i) => ids.indexOf(id) !== i);
  if (repeated) {
    fail(`order ${repeated} twice`);
  }

  return {
    trackCode: normalizeTrack(raw.trackCode),
    shipTo: (shipTo as string[] | undefined) ?? null,
    invoice: raw.invoice as string | null,
    services: raw.services,
    shop: shops[0]!,
    orders,
  };
}
