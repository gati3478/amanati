// The sheet's part of state.ts's file: read back only in the shape `sheet.ts plan` writes.

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readState } from "../../amanati/scripts/state.ts";
import { tempDir } from "../../amanati/tests/harness.ts";
import addon from "../parcel-addon.ts";

const at = "2026-11-17T12:00:00.000Z";
const SHAPES = { [addon.status.source]: addon.status.shape };

describe("stored results", () => {
  test("a part whose contents are not what this version writes is ignored, saying so, never a crash", () => {
    const env = { HOME: tempDir() };
    mkdirSync(join(env.HOME, ".cache", "amanati"), { recursive: true });
    const file = join(env.HOME, ".cache", "amanati", "state.json");
    for (const odd of [{ mail: { at, unfiled: "x" } }, { mail: { at, unfiled: [{ order: 1 }] } }, { mail: { at, unfiled: [{ order: "a.com #1", subject: "s", date: at, account: "g" }] } }, { sheet: { at, questions: [{ text: null }], notes: [] } }, { sheet: { at, questions: [] } }]) {
      writeFileSync(file, JSON.stringify(odd));
      expect(readState(env, SHAPES)).toMatchObject({ state: {}, stale: expect.stringContaining("is not what this version writes") });
    }
  });
});
