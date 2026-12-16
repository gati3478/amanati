// run.ts — files the same generated orders through this tree and through <ref>'s, and fails on
// any difference in what would be declared or sent. Run after any change to the pure modules:
//   bun skills/amanati/tests/differential/run.ts u0-baseline [--n 40000]

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileOne, ROOM, type Facts, type Filed } from "./entry.ts";

const SHOWN = 5;
const SEEDED_RATE = 2.7;
const WAREHOUSE_STATUS = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
// The profile's always-on services as Boxette stored them on a live parcel (10-12-2026), and in
// the profile's own order.
const LOCKED_ORDERS = [
  [203, 39, 113, 209],
  [113, 39, 203, 209],
];
// The entry under <ref>: at the repository's top since the plugin moved into plugin/ (16-12-2026);
// before, in the skill, under its old name before the rename (07-12-2026).
const ENTRY = [
  join("tests", "differential", "entry.ts"),
  ...["amanati", "parcel" + "-forwarding"].map((skill) => join("skills", skill, "tests", "differential", "entry.ts")),
];

const [ref, flag, count] = process.argv.slice(2);
if (!ref || (flag !== undefined && flag !== "--n")) {
  console.error("usage: run.ts <git ref> [--n <specs>]");
  process.exit(2);
}

const n = count ? Number(count) : 40_000;
const repo = (await Bun.$`git rev-parse --show-toplevel`.text()).trim();
const tree = mkdtempSync(join(tmpdir(), "parcel-diff-"));
try {
  await Bun.$`git -C ${repo} archive ${ref} | tar -x -C ${tree}`;
  const entry = ENTRY.map((at) => join(tree, at)).find(existsSync);
  if (!entry) {
    throw new Error(`${ref} holds no tests/differential/entry.ts: it is older than the differential`);
  }

  const base = (await import(entry)) as {
    fileOne: (raw: unknown, rate: number, facts?: Facts) => Filed;
  };

  // A fixed seed keeps a difference reproducible.
  let seed = 20261117;
  const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const ri = (lo: number, hi: number): number => lo + Math.floor(rnd() * (hi - lo + 1));
  const cents = (c: number): number => c / 100;

  const order = (i: number) => {
    // Now and then a line Boxette's rules refuse or warn about ($0, negative, an unknown category,
    // an empty, English or over-long description), so their messages are compared too.
    const lines = Array.from({ length: ri(1, 6) }, () => {
      const base = rnd() < 0.2 ? ri(1, 60) : ri(100, 40_000);
      const odd = rnd();
      return {
        title: "x",
        qty: ri(1, 3),
        otherParcel: rnd() < 0.15,
        cents: odd < 0.01 ? 0 : odd < 0.02 ? -base : base,
        categoryId: odd >= 0.02 && odd < 0.03 ? 999 : 16,
        description:
          odd >= 0.03 && odd < 0.04 ? "" : odd >= 0.04 && odd < 0.05 ? "soap" : odd >= 0.05 && odd < 0.055 ? "ა".repeat(256) : "ა",
      };
    });
    const items = lines.reduce((s, l) => s + l.cents, 0);
    const discount = rnd() < 0.4 && items > 1 ? ri(0, items - 1) : 0;
    const tax = rnd() < 0.6 ? ri(0, 4_000) : 0;
    const shipping = rnd() < 0.5 ? ri(0, 2_500) : 0;
    return {
      shop: "shop.example",
      orderId: `O${i}`,
      currency: "USD",
      lines: lines.map(({ cents: c, ...l }) => ({ ...l, price: cents(c) })),
      discount: cents(discount),
      tax: cents(tax),
      shipping: cents(shipping),
      shippingTaxed: rnd() < 0.3,
      credit: rnd() < 0.2 && items - discount > 0 ? cents(ri(0, items - discount)) : 0,
      total: cents(items - discount + tax + shipping),
    };
  };

  const differences: string[] = [];
  let refused = 0;
  let compared = 0;
  const compare = (label: string, raw: unknown, rate: number, facts: Facts): void => {
    const filed = fileOne(raw, rate, facts);
    compared += 1;
    refused += "refused" in filed ? 1 : 0;
    const now = JSON.stringify(filed);
    const then = JSON.stringify(base.fileOne(raw, rate, facts));
    if (now !== then) {
      differences.push(`${label} at ${rate}:\n  ${ref}: ${then}\n  HEAD: ${now}`);
    }
  };

  for (let k = 0; k < n; k++) {
    // Track codes: none, UPS, or a USPS label barcode with its 420 + ZIP routing prefix.
    const track = rnd() < 0.5 ? null : rnd() < 0.5 ? `1Z${ri(100_000, 999_999)}` : `420${ri(10_000, 99_999)}9400${ri(100_000, 999_999)}`;
    // Now and then another forwarder's warehouse, which the address gate refuses.
    const shipTo =
      rnd() < 0.05 ? ["Someone", "1 Other Rd U00001", "Wilmington, DE"] : ["Someone", `1 Warehouse Rd ${ROOM}`, "Wilmington, DE"];
    const raw = {
      shipTo,
      invoice: rnd() < 0.1 ? null : "x.pdf",
      trackCode: track,
      orders: Array.from({ length: rnd() < 0.2 ? ri(2, 4) : 1 }, (_, i) => order(i)),
      ...(rnd() < 0.1 ? { services: [201] } : {}),
    };
    // Rates around the 300 GEL line, so 208 and the near-line warning are exercised.
    // NBG publishes four decimals; the limits parser refuses more.
    const rate = Math.round((2.5 + rnd() * 0.5) * 10_000) / 10_000;
    // A same-store neighbour, sometimes; an update over another filing's body, sometimes.
    const neighbour = {
      shipmentId: 50,
      commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
      onlineShop: "shop.example",
      declaredUsd: String(ri(1_000, 90_000) / 100),
      isDeclared: true,
      services: rnd() < 0.5 ? [209] : [],
      trCode: null,
      description: "",
      shipmentTypeId: 16,
      isPaid: null,
      isDetainedAtCustoms: false,
      commonStatusDate: null,
      receiveTcountryExpectedDate: null,
    };
    const prior = rnd() < 0.3 ? fileOne({ ...raw, invoice: "x.pdf", orders: [order(9)] }, rate) : null;
    const facts: Facts = {
      parcels: rnd() < 0.3 ? [neighbour] : [],
      trackTaken: track !== null && rnd() < 0.05,
      ...(prior && "body" in prior
        ? {
            update: {
              id: 77,
              form: { ...(prior.body as object), shipmentId: 77, invoiceFile: { fileExtension: "pdf", fileContentInBase64: "U1RPUkVE" } },
            },
          }
        : {}),
    };
    compare(`spec ${k}`, raw, rate, facts);
  }

  // Seeded, after the generated ones so their sequence stands: a parcel Boxette registered itself,
  // at the warehouse and not declared, whose locked services are stored out of numeric order
  // (4.3.3: re-sent as stored, where a sorted copy was refused by Boxette). No generated update
  // is past expected.
  const lockedRaw = {
    shipTo: ["Someone", `1 Warehouse Rd ${ROOM}`, "Wilmington, DE"],
    invoice: "x.pdf",
    trackCode: null,
    orders: [
      {
        shop: "shop.example",
        orderId: "LOCKED",
        currency: "USD",
        lines: [{ title: "x", qty: 1, price: 25, categoryId: 16, description: "ა" }],
        discount: 0,
        tax: 0,
        shipping: 0,
        total: 25,
      },
    ],
  };
  const opened = fileOne(lockedRaw, SEEDED_RATE);
  if (!("body" in opened)) {
    throw new Error(`the seeded case's own create was refused: ${opened.refused}`);
  }

  for (const shipmentServiceIds of LOCKED_ORDERS) {
    const form = { ...(opened.body as object), shipmentId: 78, isDeclared: false, trackCode: "1Z555555", shipmentServiceIds };
    compare(`seeded locked services ${shipmentServiceIds.join(",")}`, lockedRaw, SEEDED_RATE, {
      update: { id: 78, form, status: WAREHOUSE_STATUS },
    });
  }

  if (differences.length) {
    console.log(
      `${differences.length} of ${compared} differ from ${ref}; the first ${Math.min(SHOWN, differences.length)}:\n${differences.slice(0, SHOWN).join("\n")}`,
    );
    process.exitCode = 1;
  } else {
    console.log(`${compared} compared with ${ref} (${refused} refused by both), no difference`);
  }
} finally {
  rmSync(tree, { recursive: true, force: true });
}
