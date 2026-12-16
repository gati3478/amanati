// mail-ids.ts: which order ids each mail's body named, so a body is read once.

import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheKey, readIdCache, writeIdCache, type IdCache } from "../plugin/skills/amanati/scripts/mail/mail-ids.ts";
import { READER_VERSION } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";
import { tempDir } from "./harness.ts";

const KEEP_FROM = "2026-01-01";
const RECENT = "Tue, 17 Nov 2026 12:00:00 +0000";
const OLD = "Mon, 15 Dec 2025 12:00:00 +0000";
const folder = (env: { HOME: string }): string => join(env.HOME, ".cache", "amanati");
const file = (env: { HOME: string }): string => join(folder(env), "mail-ids.json");
const seed = (env: { HOME: string }, text: string): void => {
  mkdirSync(folder(env), { recursive: true });
  writeFileSync(file(env), text);
};
const entry = (ids: unknown, date = RECENT): unknown => ({ ids, date });
const stored = (entries: unknown, version: unknown = 1, reader: unknown = READER_VERSION): string =>
  JSON.stringify({ version, reader, entries });

describe("the id cache", () => {
  test("a written cache reads back equal, an empty ids list included; the file is owner-only", () => {
    const env = { HOME: tempDir() };
    const cache: IdCache = new Map([
      [cacheKey("gmail", "<a@shop.test>"), { ids: ["M0000000001", "AB-12"], date: RECENT }],
      [cacheKey("gmail", "<b@shop.test>"), { ids: [], date: RECENT }],
    ]);
    writeIdCache(cache, KEEP_FROM, env);
    expect(readIdCache(env)).toEqual(cache);
    expect(statSync(file(env)).mode & 0o777).toBe(0o600);
  });

  test("a write drops entries dated before keepFrom and entries whose date does not parse", () => {
    const env = { HOME: tempDir() };
    const cache: IdCache = new Map([
      ["old", { ids: ["M0000000001"], date: OLD }],
      ["new", { ids: ["M0000000002"], date: RECENT }],
      ["odd", { ids: ["M0000000003"], date: "not a date" }],
      ["edge", { ids: ["M0000000004"], date: "2026-01-01T00:00:00Z" }],
    ]);
    writeIdCache(cache, KEEP_FROM, env);
    expect([...readIdCache(env).keys()].sort()).toEqual(["edge", "new"]);
  });

  test("a keepFrom that is not an ISO day prunes nothing, though an undated entry still goes", () => {
    const env = { HOME: tempDir() };
    const cache: IdCache = new Map([
      ["old", { ids: ["M0000000001"], date: OLD }],
      ["odd", { ids: ["M0000000003"], date: "not a date" }],
    ]);
    for (const bad of ["", "soon", "2026-13-45", "2026-1-1", "2026-02-30"]) {
      writeIdCache(cache, bad, env);
      expect([...readIdCache(env).keys()]).toEqual(["old"]);
    }
  });

  test("a read drops an entry whose date does not parse, keeping the others", () => {
    const env = { HOME: tempDir() };
    seed(env, stored({ good: entry(["M0000000001"]), odd: entry(["M0000000002"], "not a date") }));
    expect([...readIdCache(env).keys()]).toEqual(["good"]);
  });

  test("a file that cannot be used reads as empty, never throwing or printing", () => {
    const env = { HOME: tempDir() };
    const odd = [
      "{half",
      "[]",
      stored({}, 2),
      stored([]),
      stored({ k: entry(["M0000000001", 5]) }),
      stored({ k: entry(["m0000000001"]) }),
      stored({ k: entry(["A".repeat(41)]) }),
      stored({ k: entry([""]) }),
      stored({ k: entry("M0000000001") }),
      stored({ k: { ids: [] } }),
      stored({ good: entry(["M0000000001"]), bad: entry(["no good"]) }),
    ];
    const err = console.error;
    const log = console.log;
    const printed: unknown[] = [];
    console.error = (...a: unknown[]) => void printed.push(a);
    console.log = (...a: unknown[]) => void printed.push(a);
    try {
      expect(readIdCache(env)).toEqual(new Map());
      for (const text of odd) {
        seed(env, text);
        expect(readIdCache(env)).toEqual(new Map());
      }

      seed(env, stored({ k: entry(["M0000000001"]) }));
      chmodSync(file(env), 0o000);
      expect(readIdCache(env)).toEqual(new Map());
      chmodSync(file(env), 0o600);
    } finally {
      console.error = err;
      console.log = log;
    }

    expect(printed).toEqual([]);
  });

  // Review 18-11-2026, I1: ids another reader derived may be ones this reader would not give.
  test("a file written by another reader version, or before the reader had one, reads as empty", () => {
    const env = { HOME: tempDir() };
    const entries = { k: entry(["M0000000001"]) };
    seed(env, stored(entries));
    expect([...readIdCache(env).keys()]).toEqual(["k"]);

    for (const text of [
      stored(entries, 1, READER_VERSION - 1),
      stored(entries, 1, String(READER_VERSION)),
      JSON.stringify({ version: 1, entries }),
    ]) {
      seed(env, text);
      expect(readIdCache(env)).toEqual(new Map());
    }
  });

  test("a write stores this reader's version", () => {
    const env = { HOME: tempDir() };
    writeIdCache(new Map([["k", { ids: ["M0000000001"], date: RECENT }]]), KEEP_FROM, env);
    expect(JSON.parse(readFileSync(file(env), "utf8")).reader).toBe(READER_VERSION);
  });

  test("an id of the longest accepted length is kept", () => {
    const env = { HOME: tempDir() };
    const longest = "A".repeat(40);
    seed(env, stored({ k: entry([longest]) }));
    expect(readIdCache(env).get("k")?.ids).toEqual([longest]);
  });

  test("two different account and message pairs never share a key", () => {
    expect(cacheKey("ab", "c")).not.toBe(cacheKey("a", "bc"));
    expect(cacheKey("gmail", "<x@shop.test>")).not.toBe(cacheKey("gmail", "<y@shop.test>"));
  });
});
