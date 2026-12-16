// Offline tests for ledger-format.ts and ledger-store.ts on temporary files.

import { describe, expect, test } from "bun:test";
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { dismissals, latestEntries, type Dismissal, type LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { appendEntry, readDismissals, readLedger } from "../plugin/skills/amanati/scripts/ledger/ledger-store.ts";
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

  // A line read as an entry is one: a reader past this point (a filing's check of held lines, the
  // ledger check, the dashboard) takes its fields as typed.
  test.each([
    ["no lines", { lines: undefined }, "lines must be a list"],
    ["lines that are no list", { lines: "a.com #1 /1" }, "lines must be a list"],
    ["a line with no key", { lines: [{ title: "x", qty: 1, paid: 100, declared: 100 }] }, "lines[0].key must be text"],
    ["a line that is no object", { lines: [null] }, "lines[0] must be an object"],
    [
      "a line's amount as text",
      { lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: "100", declared: 100 }] },
      "lines[0].paid must be a number",
    ],
    ["a parcel that is no whole number", { parcel: "1" }, "parcel must be a whole number"],
    ["no forwarder", { forwarder: undefined }, "forwarder must be text"],
    ["an event it does not know", { event: "moved" }, "event must be create, update, delete or backfill"],
    ["no time", { at: undefined }, "at must be text"],
    ["a total as text", { declared: "1.00" }, "declared must be a number"],
    ["a track code that is a number", { trackCode: 5 }, "trackCode must be text or null"],
    ["no currency", { currency: undefined }, "currency must be text"],
  ])("an entry with %s is refused by its line number and what is wrong", (_what, over, why) => {
    const path = join(tempDir(), "ledger.jsonl");
    appendEntry(path, entry({}));
    appendFileSync(path, `${JSON.stringify({ ...entry({ parcel: 2 }), ...over })}\n`);

    expect(() => readLedger(path)).toThrow(ParcelError);
    expect(() => readLedger(path)).toThrow(`ledger ${path}: line 2 is not a ledger entry (${why}) — fix or remove it by hand`);
    expect(() => readDismissals(path)).toThrow(`line 2 is not a ledger entry (${why})`);
  });

  test("a line holding more than the reader knows is read: a field is added without a refusal", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendFileSync(path, `${JSON.stringify({ ...entry({}), note: "kept", lines: [{ ...entry({}).lines[0], codes: [4901] }] })}\n`);

    expect(readLedger(path).get("boxette:1")).toMatchObject({ note: "kept", lines: [{ codes: [4901] }] });
  });

  test.each([
    ["no reason", { at: "2026-11-17T10:00:00Z", event: "not-filed", order: "a.com #1" }, "reason must be text"],
    [
      "nothing it dismisses",
      { at: "2026-11-17T10:00:00Z", event: "not-filed", reason: "r" },
      "it must name an order, a shop, or a forwarder and its parcel",
    ],
    [
      "a parcel and no forwarder",
      { at: "2026-11-17T10:00:00Z", event: "not-filed", parcel: 3, reason: "r" },
      "it must name an order, a shop, or a forwarder and its parcel",
    ],
  ])("a dismissal with %s is refused by its line number", (_what, line, why) => {
    const path = join(tempDir(), "ledger.jsonl");
    appendFileSync(path, `${JSON.stringify(line)}\n`);

    expect(() => readDismissals(path)).toThrow(`ledger ${path}: line 1 is not a dismissal (${why}) — fix or remove it by hand`);
    expect(() => readLedger(path)).toThrow("line 1 is not a dismissal");
  });

  test("a last line cut short, with no line end, is said to be a write that did not finish", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendEntry(path, entry({}));
    appendFileSync(path, JSON.stringify(entry({ parcel: 2 })).slice(0, 40));

    expect(() => readLedger(path)).toThrow(
      `ledger ${path}: line 2, its last, is cut short: a write that did not finish — remove that line by hand, then record its filing again`,
    );
  });

  test("a whole last line with no line end is read", () => {
    const path = join(tempDir(), "ledger.jsonl");
    appendFileSync(path, JSON.stringify(entry({})));

    expect(readLedger(path).size).toBe(1);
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
