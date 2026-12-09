// Offline tests for ledger-format.ts and ledger-store.ts on temporary files.

import { describe, expect, test } from "bun:test";
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "../scripts/errors.ts";
import { dismissals, latestEntries, type Dismissal, type LedgerEntry } from "../scripts/ledger-format.ts";
import { appendEntry, readLedger } from "../scripts/ledger-store.ts";
import { tempDir } from "./harness.ts";

const entry = (over: Partial<LedgerEntry>): LedgerEntry => ({
  at: "2026-11-17T10:00:00Z",
  forwarder: "boxette",
  parcel: 1,
  event: "create",
  trackCode: null,
  currency: "USD",
  declared: 100,
  lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 100, declared: 100 }],
  ...over,
});

describe("ledger", () => {
  test("entries append and the latest per parcel wins; delete ends it", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendEntry(path, entry({ parcel: 1 }));
    appendEntry(path, entry({ parcel: 2 }));
    appendEntry(path, entry({ parcel: 1, event: "update", declared: 90 }));
    appendEntry(path, entry({ parcel: 2, event: "delete" }));

    const l = readLedger(path);
    expect([...l.keys()]).toEqual(["boxette:1"]);
    expect(l.get("boxette:1")).toMatchObject({ event: "update", declared: 90 });
  });

  test("the first append on a fresh machine makes the ledger's folder, private", () => {
    const dir = join(tempDir(), "share", "amanati");
    appendEntry(join(dir, "ledger.jsonl"), entry({ parcel: 1 }));
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readLedger(join(dir, "ledger.jsonl")).size).toBe(1);
  });

  test("no file is an empty ledger", () => {
    expect(readLedger(join(tempDir(), "none.jsonl")).size).toBe(0);
  });

  test("a malformed line names its number", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendEntry(path, entry({}));
    appendFileSync(path, "{not json\n");
    expect(() => readLedger(path)).toThrow(ParcelError);
    expect(() => readLedger(path)).toThrow(/line 2/);
  });

  test("a line that is not an object names its number", () => {
    for (const bad of ["null", "[]", "3"]) {
      const path = join(tempDir(), "ledger.jsonl");
      appendEntry(path, entry({}));
      appendFileSync(path, `${bad}\n`);
      expect(() => readLedger(path)).toThrow(ParcelError);
      expect(() => readLedger(path)).toThrow(/line 2 is not a JSON object/);
    }
  });

  test("the ledger file is the owner's alone", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendEntry(path, entry({}));
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("dismissals", () => {
  const notFiled: Dismissal[] = [
    { at: "2026-11-17T10:00:00Z", event: "not-filed", order: "amazon.com #111-1", reason: "ships to USA2Georgia" },
    {
      at: "2026-11-17T10:00:00Z",
      event: "not-filed",
      forwarder: "boxette",
      parcel: 3000000,
      reason: "filed before the ledger, no order mail",
    },
    { at: "2026-11-17T10:00:00Z", event: "not-filed", shop: "email.shop.test", reason: "digital receipts" },
  ];

  test("a not-filed line is a dismissal, never a parcel's entry", () => {
    const text = notFiled.map((d) => JSON.stringify(d)).join("\n");
    expect(latestEntries(text, "l.jsonl").size).toBe(0);
    expect(dismissals(text, "l.jsonl")).toEqual(notFiled);
  });
});
