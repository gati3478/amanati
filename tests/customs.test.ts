// Offline tests for customs.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  gelText,
  nearLimitWarning,
  neighbourWarnings,
  reachesLimit,
  type Neighbour,
} from "../plugin/skills/amanati/scripts/core/customs.ts";
import { neighbours, type Parcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { SCRIPTS } from "./harness.ts";
import { at, L270 } from "./specs.ts";
import detentions from "./fixtures/detentions.json";

describe("customs line (C)", () => {
  test("C1–C3 ≥ 300 GEL in integers", () => {
    expect(reachesLimit(11111, "USD", L270)).toBe(false); // 299.997
    expect(reachesLimit(11112, "USD", L270)).toBe(true); // 300.024
    expect(reachesLimit(12000, "USD", at(2.5))).toBe(true); // exactly 300.00
    expect(reachesLimit(11999, "USD", at(2.5))).toBe(false);
  });

  test("C4 the near-line warning starts at 95 % of the line", () => {
    expect(nearLimitWarning(10555, "USD", L270)).toBeNull(); // 284.985 GEL
    expect(nearLimitWarning(10556, "USD", L270)).toMatch(/within 5%/); // 285.012 GEL
    expect(nearLimitWarning(11112, "USD", L270)).toBeNull(); // over: 208 handles it
  });

  test("backtest: the rule predicts every customs detention in one account's delivered parcels", () => {
    const rows = detentions as [number, number, boolean][];
    const wrong = rows.filter(([cents, rate, detained]) => reachesLimit(cents, "USD", at(rate)) !== detained);
    expect(rows.length).toBeGreaterThan(250);
    expect(wrong).toEqual([]);
  });
});

describe("same-store neighbours (C6–C9)", () => {
  const parcel = (over: Partial<Parcel>): Parcel => ({
    shipmentId: 1,
    commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
    onlineShop: "amazon.com",
    declaredUsd: 66.34,
    isDeclared: true,
    services: [113, 39, 203, 209],
    ...over,
  });

  const around = (...ps: Partial<Parcel>[]) => neighbours(ps.map(parcel));

  test("C6/C7 a neighbour written with www. still counts", () => {
    const w = neighbourWarnings("amazon.com", 4500, "USD", true, L270, around({ onlineShop: "www.amazon.com" }));
    expect(w[0]).toMatch(/same-store total is \$111\.34/);
  });

  test("C8 an undeclared neighbour is named, not counted as $0 silently", () => {
    const w = neighbourWarnings("amazon.com", 4500, "USD", false, L270, around({ isDeclared: false, declaredUsd: null }));
    expect(w[0]).toMatch(/no declared value yet/);
  });

  test("C9 in-transit parcels and the parcel itself are left out; a neighbour without 209 is flagged", () => {
    expect(
      neighbourWarnings("amazon.com", 4500, "USD", false, L270, around({ commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" })),
    ).toEqual([]);
    expect(neighbourWarnings("amazon.com", 4500, "USD", false, L270, around({ shipmentId: 7 }), 7)).toEqual([]);
    expect(neighbourWarnings("amazon.com", 4500, "USD", false, L270, around({ services: [113] }))[0]).toMatch(
      /NO split flights.*this parcel has NO split flights/,
    );
  });

  // A forwarder with euro and pound parcels of one brand: each neighbour in its own money, the sum in GEL.
  test("neighbours in another currency are summed in GEL, each at its own rate", () => {
    const line = { limitGel: 300, rates: { EUR: 3, GBP: 4 } };
    const pound = (declared: number): Neighbour[] => [
      { id: 2, shop: "amazon.co.uk", declared, currency: "GBP", waiting: true, splitFlights: false },
    ];
    expect(neighbourWarnings("amazon.de", 4000, "EUR", false, line, pound(5000))).toEqual([
      "with 2 (£50.00, NO split flights) from amazon.de, the same-store total is 320.00 GEL ≥ 300 GEL if they share a flight; this parcel has NO split flights",
    ]);
    expect(neighbourWarnings("amazon.de", 4000, "EUR", false, line, pound(4499))).toEqual([]); // 299.96 GEL; 84.99 of either money would read as over
  });
});

describe("forwarder-neutral", () => {
  test("customs.ts imports nothing Boxette", async () => {
    const text = await Bun.file(join(SCRIPTS, "core", "customs.ts")).text();
    const imports = text.split("\n").filter((l) => l.startsWith("import "));
    expect(imports.filter((l) => /boxette/i.test(l))).toEqual([]);
  });
});

describe("a currency's own rate", () => {
  const line = { limitGel: 300, rates: { USD: 2.7, EUR: 2.73 } };

  test("a € value is read at the € rate", () => {
    expect(reachesLimit(11_000, "EUR", line)).toBe(true); // 300.30 GEL
    expect(reachesLimit(10_989, "EUR", line)).toBe(false); // 299.99 GEL
  });

  test("a currency with no rate stops, naming it", () => {
    expect(() => reachesLimit(100, "GBP", line)).toThrow("no NBG rate for GBP");
  });

  test("warnings print the currency's own symbol", () => {
    const near = nearLimitWarning(10_600, "EUR", line);
    expect(near).toContain("GEL");
    const w = neighbourWarnings("shop.de", 6_000, "EUR", true, line, [
      { id: 2, shop: "shop.de", declared: 6_000, currency: "EUR", waiting: true, splitFlights: true },
    ]);
    expect(w[0]).toContain("€60.00");
  });
});

describe("one shop, however it is written", () => {
  const line = { limitGel: 300, rates: { USD: 2.7 } };
  const near = (shop: string): Neighbour[] => [{ id: 2, shop, declared: 10_000, currency: "USD", waiting: true, splitFlights: false }];

  test("a neighbour typed 'Amazon' in the web app is the same store as amazon.com", () => {
    expect(neighbourWarnings("amazon.com", 2_000, "USD", false, line, near("Amazon"))).toHaveLength(1);
    expect(neighbourWarnings("amazon.co.uk", 2_000, "USD", false, line, near("www.amazon.co.uk"))).toHaveLength(1);
  });

  test("free text with more words is not guessed at: 'MoMA Design Store' is not store.moma.org", () => {
    expect(neighbourWarnings("store.moma.org", 2_000, "USD", false, line, near("MoMA Design Store"))).toEqual([]);
  });
});

describe("the line's edges", () => {
  test("a four-decimal rate is rounded, not cut: 149.87 USD at 2.0018 reaches 300 GEL", () => {
    expect(reachesLimit(14_987, "USD", { limitGel: 300, rates: { USD: 2.0018 } })).toBe(true);
  });

  test("exactly 95 % of the line is near it", () => {
    expect(nearLimitWarning(11_400, "USD", { limitGel: 300, rates: { USD: 2.5 } })).toContain("285.00 GEL today");
  });
});

// The dashboard's rule since 19-11-2026, for every figure printed beside the line: one under it is
// cut to the tetri, so it never reads as the line; one at or over it is rounded.
describe("a parcel's GEL as printed", () => {
  test("under the line it is cut: 299.997 is 299.99, never the line's 300.00", () => {
    expect(gelText(11111, "USD", L270)).toBe("299.99");
    expect(gelText(3101, "USD", L270)).toBe("83.72"); // 83.727
    expect(nearLimitWarning(11111, "USD", L270)).toContain("299.99 GEL today");
  });

  test("at or over the line it is rounded", () => {
    expect(gelText(12000, "USD", at(2.5))).toBe("300.00");
    expect(gelText(11114, "USD", L270)).toBe("300.08"); // 300.078
  });

  test("a figure with two decimals is itself, at a four-decimal rate too", () => {
    expect(gelText(1168, "USD", at(2.5))).toBe("29.20");
    expect(gelText(10000, "USD", at(2.6129))).toBe("261.29"); // 100 × 2.6129 is 261.28999… in floating point
  });
});

test("a same-store total in euros is said in euros", () => {
  const near: Neighbour[] = [{ id: 2, shop: "shop.de", declared: 9_000, currency: "EUR", waiting: true, splitFlights: false }];
  const w = neighbourWarnings("shop.de", 3_000, "EUR", false, { limitGel: 300, rates: { EUR: 2.9 } }, near);
  expect(w.join("\n")).toContain("the same-store total is €120.00");
});
