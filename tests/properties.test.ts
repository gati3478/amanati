// Randomized invariants of the allocation chain (from the 16-11-2026 audit, which ran them at 10×
// these counts). A fixed seed keeps a failure reproducible.

import { expect, test } from "bun:test";
import {
  boxetteRules,
  checkDeclaration,
  type CheckedDeclaration,
} from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { allocate, declare } from "../plugin/skills/amanati/scripts/core/invoice.ts";
import { parseSpec, SpecError } from "../plugin/skills/amanati/scripts/core/order.ts";
import { FIRST_USER } from "./specs.ts";

const CATEGORIES = new Set([16]);
// What Boxette would declare: the allocation, then its form rules ($0 lines refused).
const boxDeclare = (raw: unknown) => checkDeclaration(declare(parseSpec(raw), "USD", FIRST_USER), boxetteRules(CATEGORIES));
// The items' share of tax over every line of the spec, other parcels' included.
const itemTax = (d: { lines: { tax: number }[] }): number => d.lines.reduce((s, l) => s + l.tax, 0);
let seed = 12345;
const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
const ri = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));

test("declared lines add up, stay positive, and split orders add up to the whole", () => {
  const bad: string[] = [];
  let accepted = 0;
  for (let n = 0; n < 20_000 && bad.length < 5; n++) {
    const prices = Array.from({ length: ri(1, 8) }, () => (rnd() < 0.2 ? ri(1, 50) : ri(1, 60_000)));
    const items = prices.reduce((s, x) => s + x, 0);
    const discount = rnd() < 0.5 ? ri(0, items) : 0;
    const tax = rnd() < 0.6 ? ri(0, 5_000) : 0;
    const shipping = rnd() < 0.5 ? ri(0, 3_000) : 0;
    const credit = rnd() < 0.3 ? ri(0, items) : 0;
    const shippingTaxed = rnd() < 0.3;
    const lines = prices.map((p) => ({ title: "x", categoryId: 16, qty: 1, description: "ა", price: p / 100, otherParcel: rnd() < 0.3 }));
    const money = {
      shop: "x.com",
      orderId: "1",
      currency: "USD",
      tax: tax / 100,
      shipping: shipping / 100,
      discount: discount / 100,
      credit: credit / 100,
      shippingTaxed,
      total: (items - discount + tax + shipping) / 100,
    };
    const spec = { invoice: null, orders: [{ ...money, lines }] };

    let d: CheckedDeclaration;
    try {
      d = boxDeclare(spec);
    } catch (e) {
      if (!(e instanceof SpecError)) {
        bad.push(`not a SpecError: ${e}`);
      }
      continue;
    }

    accepted++;
    const all = d.lines.reduce((s, l) => s + l.declared, 0);
    if (all !== items - discount + itemTax(d) - credit) {
      bad.push(`total ${JSON.stringify(spec)}`);
    }

    try {
      const other = boxDeclare({ ...spec, orders: [{ ...money, lines: lines.map((l) => ({ ...l, otherParcel: !l.otherParcel })) }] });
      if (d.declaredCents + other.declaredCents !== all) {
        bad.push(`split ${JSON.stringify(spec)}`);
      }
    } catch {
      // the complement may hold no product: nothing to compare
    }

    for (const l of d.lines) {
      if (l.declared <= 0 || l.discount < 0 || l.discount > l.printed || l.declared > l.printed + l.tax) {
        bad.push(`line ${l.index} ${JSON.stringify(l)}`);
      }
    }

    if (shippingTaxed && Math.abs(itemTax(d) - (tax * (items - discount)) / (items - discount + shipping)) > 0.5 + 1e-9) {
      bad.push(`item tax rounding ${JSON.stringify(spec)}`);
    }
  }

  expect(accepted).toBeGreaterThan(10_000);
  expect(bad).toEqual([]);
});

test("under any [declare], the lines add up to what it counts: postage and all tax, or the items' tax; credit off or not", () => {
  const bad: string[] = [];
  let accepted = 0;
  for (let n = 0; n < 8_000 && bad.length < 5; n++) {
    const policy = { shipping: rnd() < 0.5, giftCards: rnd() < 0.5 };
    const prices = Array.from({ length: ri(1, 6) }, () => ri(1, 40_000));
    const items = prices.reduce((s, x) => s + x, 0);
    const discount = rnd() < 0.5 ? ri(0, items - 1) : 0;
    const shipping = rnd() < 0.6 ? ri(1, 3_000) : 0;
    const tax = rnd() < 0.6 ? ri(0, 5_000) : 0;
    const credit = rnd() < 0.4 ? ri(0, items - discount) : 0;
    const shippingTaxed = shipping > 0 && rnd() < 0.3;
    const pricesIncludeTax = !shippingTaxed && shipping > 0 && rnd() < 0.2;
    const money = {
      shop: "x.com",
      orderId: "1",
      currency: "USD",
      tax: tax / 100,
      shipping: shipping / 100,
      discount: discount / 100,
      credit: credit / 100,
      shippingTaxed,
      pricesIncludeTax,
      total: (items - discount + tax + shipping) / 100,
    };
    const lines = prices.map((p) => ({ title: "x", categoryId: 16, qty: 1, description: "ა", price: p / 100 }));

    let d: CheckedDeclaration;
    try {
      d = checkDeclaration(declare(parseSpec({ invoice: null, orders: [{ ...money, lines }] }), "USD", policy), boxetteRules(CATEGORIES));
    } catch (e) {
      if (!(e instanceof SpecError)) {
        bad.push(`not a SpecError: ${e}`);
      }
      continue;
    }

    accepted++;
    const counted = items - discount + (policy.shipping ? tax + shipping : itemTax(d)) - (policy.giftCards ? 0 : credit);
    if (d.declaredCents !== counted || (policy.shipping && itemTax(d) !== tax)) {
      bad.push(`${JSON.stringify(policy)} ${JSON.stringify(money)} ${prices}`);
    }
  }

  expect(accepted).toBeGreaterThan(4_000);
  expect(bad).toEqual([]);
});

test("several orders: each order's lines come out as if it were declared alone", () => {
  let ids = 0;
  const order = () => {
    const prices = Array.from({ length: ri(1, 5) }, () => ri(1, 30_000));
    const items = prices.reduce((s, x) => s + x, 0);
    const discount = rnd() < 0.5 ? ri(0, items - 1) : 0;
    const tax = rnd() < 0.5 ? ri(0, 3_000) : 0;
    const shipping = rnd() < 0.5 ? ri(0, 2_000) : 0;
    const credit = rnd() < 0.3 ? ri(0, items - discount - 1) : 0;
    return {
      shop: "x.com",
      orderId: String(++ids),
      currency: "USD",
      tax: tax / 100,
      shipping: shipping / 100,
      discount: discount / 100,
      credit: credit / 100,
      shippingTaxed: rnd() < 0.3,
      total: (items - discount + tax + shipping) / 100,
      lines: prices.map((p) => ({ title: "x", categoryId: 16, qty: 1, description: "ა", price: p / 100, otherParcel: rnd() < 0.2 })),
    };
  };

  const strip = (l: { index: number; at: string }) => ({ ...l, index: 0, at: "" });
  let compared = 0;
  for (let n = 0; n < 3_000; n++) {
    const orders = Array.from({ length: ri(2, 4) }, order);
    let alone: CheckedDeclaration[];
    let box: CheckedDeclaration;
    try {
      const here = (o: ReturnType<typeof order>) => ({ ...o, lines: o.lines.map((l) => ({ ...l, otherParcel: false })) });
      alone = orders.map((o) => boxDeclare({ invoice: null, orders: [here(o)] }));
      box = boxDeclare({ invoice: null, orders: orders.map(here) });
    } catch (e) {
      expect(e).toBeInstanceOf(SpecError);
      continue;
    }

    compared++;
    expect(box.lines.map(strip)).toEqual(alone.flatMap((d) => d.lines).map(strip));
    expect(box.declaredCents).toBe(alone.reduce((s, d) => s + d.declaredCents, 0));
  }

  expect(compared).toBeGreaterThan(1_000);
});

test("allocate stays within a cent of the exact share and sums exactly", () => {
  for (let n = 0; n < 5_000; n++) {
    const weights = Array.from({ length: ri(1, 10) }, () => ri(0, 100_000));
    const sum = weights.reduce((a, b) => a + b, 0);
    if (!sum) {
      continue;
    }

    const total = ri(0, 200_000);
    const shares = allocate(total, weights);
    shares.forEach((x, i) => expect(Math.abs(x - (total * weights[i]!) / sum)).toBeLessThan(1));
    expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
  }
});
