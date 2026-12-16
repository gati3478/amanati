// Offline tests for track.ts. Scenario ids (D = discounts, V = value arithmetic, C = customs line,
// I = insurance, L = lifecycle, R = robustness) follow the 16-11-2026 scenario matrix.

import { describe, expect, test } from "bun:test";
import { normalizeTrack, sameTrack } from "../plugin/skills/amanati/scripts/core/track.ts";
import { refuses } from "./specs.ts";

describe("track codes (R5, L10)", () => {
  test("track codes lose spaces and case, numbers are refused", () => {
    expect(normalizeTrack(" 1z 999 aa1 ")).toBe("1Z999AA1");
    expect(normalizeTrack("")).toBeNull();
    expect(normalizeTrack(null)).toBeNull();
    refuses(() => normalizeTrack(420197204150), /must be a string/);
  });
});

describe("track codes across forms (L5)", () => {
  test("a USPS code with and without its 420+ZIP routing prefix is one parcel", () => {
    expect(sameTrack("420197209300100000000000000258", "9300100000000000000258")).toBe(true);
    expect(sameTrack("9400100000000000000167", "420197209400100000000000000167")).toBe(true);
    expect(sameTrack("4201972012349400100000000000000167", "9400100000000000000167")).toBe(true); // ZIP+4
  });

  test("other suffix overlaps and empties are different parcels", () => {
    expect(sameTrack("1Z999AA10123456784", "10123456784")).toBe(false);
    expect(sameTrack("999129400100000000000000167", "9400100000000000000167")).toBe(false);
    expect(sameTrack(null, "X")).toBe(false);
  });
});
