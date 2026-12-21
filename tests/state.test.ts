// state.ts: what the commands last found, kept for `status` in the cache folder.

import { describe, expect, test } from "bun:test";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readState, saveState } from "../plugin/skills/amanati/scripts/core/state.ts";
import { tempDir } from "./harness.ts";

const at = "2026-11-17T12:00:00.000Z";

describe("stored results", () => {
  test("a part saved is read back, the others kept; the file is owner-only", () => {
    const env = { HOME: tempDir() };
    saveState("dashboard", { at }, env);
    saveState(
      "mail",
      { at, unfiled: [{ order: "a.com #1", from: "o@a.com", fromName: "", subject: "Your order", date: at, account: "gmail" }] },
      env,
    );
    expect(readState(env)).toEqual({
      state: {
        dashboard: { at },
        mail: { at, unfiled: [{ order: "a.com #1", from: "o@a.com", fromName: "", subject: "Your order", date: at, account: "gmail" }] },
      },
      stale: null,
    });
    expect(statSync(join(env.HOME, ".cache", "amanati", "state.json")).mode & 0o777).toBe(0o600);
  });

  test("what the carriers' trackers answered is kept beside the rest, strings only", () => {
    const env = { HOME: tempDir() };
    saveState("dashboard", { at }, env);
    const looked = { code: "YT2600000000000001", carrier: "YunExpress", next: "SWX260000000000000099", nextCarrier: "", at };
    saveState("handoffs", { at, looked: [looked] }, env);
    expect(readState(env)).toEqual({ state: { dashboard: { at }, handoffs: { at, looked: [looked] } }, stale: null });

    for (const odd of [
      { at, looked: "x" },
      { at, looked: [{ ...looked, nextCarrier: null }] },
    ]) {
      writeFileSync(join(env.HOME, ".cache", "amanati", "state.json"), JSON.stringify({ handoffs: odd }));
      expect(readState(env)).toMatchObject({ state: {}, stale: expect.stringContaining("handoffs is not what this version writes") });
    }
  });

  test("no file is no state; a corrupt or foreign one is ignored, saying so", () => {
    const env = { HOME: tempDir() };
    expect(readState(env)).toEqual({ state: {}, stale: null });
    mkdirSync(join(env.HOME, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(env.HOME, ".cache", "amanati", "state.json"), "{half");
    expect(readState(env).stale).toContain("not JSON");
    writeFileSync(join(env.HOME, ".cache", "amanati", "state.json"), JSON.stringify({ mail: { at: 5 } }));
    expect(readState(env)).toMatchObject({ state: {}, stale: expect.stringContaining("mail") });
  });

  test("a part whose contents are not what this version writes is ignored, saying so, never a crash", () => {
    const env = { HOME: tempDir() };
    mkdirSync(join(env.HOME, ".cache", "amanati"), { recursive: true });
    const file = join(env.HOME, ".cache", "amanati", "state.json");
    for (const odd of [
      { mail: { at, unfiled: "x" } },
      { mail: { at, unfiled: [{ order: 1 }] } },
      { mail: { at, unfiled: [{ order: "a.com #1", subject: "s", date: at, account: "g" }] } },
    ]) {
      writeFileSync(file, JSON.stringify(odd));
      expect(readState(env)).toMatchObject({ state: {}, stale: expect.stringContaining("is not what this version writes") });
    }
  });
});
