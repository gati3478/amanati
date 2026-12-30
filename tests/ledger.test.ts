// Offline tests for ledger-format.ts and ledger-store.ts on temporary files.

import { describe, expect, test } from "bun:test";
import { appendFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import type { ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { arrivalEntries } from "../plugin/skills/amanati/scripts/ledger/ledger-entry.ts";
import {
  dismissals,
  endedFilings,
  latestEntries,
  recordedDays,
  type Dismissal,
  type LedgerEntry,
} from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { appendEntry, readDismissals, readHistory, readLedger } from "../plugin/skills/amanati/scripts/ledger/ledger-store.ts";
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

  test("a parcel's history is every entry it was given, oldest first; a delete ends it, and a dismissal is no part of it", () => {
    const path = join(tempDir(), "ledger.jsonl");
    expect(readHistory(path).size).toBe(0);
    appendEntry(path, entry({ parcel: 1 }));
    appendEntry(path, entry({ parcel: 2 }));
    appendEntry(path, entry({ parcel: 1, event: "update", declared: 90 }));
    appendEntry(path, entry({ parcel: 2, event: "delete" }));
    appendFileSync(
      path,
      `${JSON.stringify({ at: "2026-11-17T10:00:00Z", event: "not-filed", forwarder: "boxette", parcel: 1, reason: "x" })}\n`,
    );
    expect([...readHistory(path)].map(([k, es]) => [k, es.map((e) => [e.event, e.declared])])).toEqual([
      [
        "boxette:1",
        [
          ["create", 100],
          ["update", 90],
        ],
      ],
    ]);
    appendEntry(path, entry({ parcel: 2, declared: 70 }));
    expect(
      readHistory(path)
        .get("boxette:2")!
        .map((e) => e.declared),
    ).toEqual([70]);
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

// What a forwarder that dates no stage is counted from (status-items.ts).
describe("the day each parcel was recorded", () => {
  const line = (at: string, event: string, parcel = 1, forwarder = "camex") =>
    JSON.stringify({ at, forwarder, parcel, event, trackCode: null, currency: "GBP", declared: 1, lines: [] });
  const days = (...lines: string[]) => Object.fromEntries(recordedDays(lines.join("\n"), "l.jsonl"));

  test("is its first entry's in Tbilisi, which an update does not move; each parcel has its own", () => {
    expect(
      days(
        line("2026-11-01T21:30:00Z", "create"),
        line("2026-11-20T10:00:00Z", "update"),
        line("2026-11-05T10:00:00Z", "backfill", 1, "usa2georgia"),
      ),
    ).toEqual({ "camex:1": "2026-11-02", "usa2georgia:1": "2026-11-05" });
  });

  test("goes with a parcel its forwarder renumbers, an update before the move included", () => {
    const [filed, updated, moved] = ["2026-10-01T10:00:00.111Z", "2026-11-20T10:00:00.222Z", "2026-11-25T10:00:00.333Z"];
    const parcel = entry({ forwarder: "camex", parcel: 10000001, trackCode: "GB000000001GB" });
    const text = [
      { ...parcel, at: filed },
      { ...parcel, at: updated, event: "update" },
    ].map((e) => JSON.stringify(e));
    const listed: ParcelView = {
      forwarder: "camex",
      id: 20000001,
      track: parcel.trackCode,
      shop: "a.com",
      stage: "warehouse",
      declared: parcel.declared,
      currency: parcel.currency,
      freightPaid: null,
      heldAtCustoms: false,
      notDeclared: false,
      splitFlights: false,
      readyForPickup: false,
      since: null,
    };
    const move = arrivalEntries(latestEntries(text.join("\n"), "l.jsonl"), listed, 10000001, moved!, "Camex");
    expect(days(...text, ...move.map((e) => JSON.stringify(e)))).toEqual({ "camex:20000001": "2026-10-01" });
  });

  test("is not taken from another forwarder's parcel recorded at the same moment", () => {
    const moment = "2026-11-20T10:00:00.222Z";
    expect(days(line("2026-10-01T10:00:00Z", "create"), line(moment, "update"), line(moment, "create", 2, "boxette"))).toEqual({
      "camex:1": "2026-10-01",
      "boxette:2": "2026-11-20",
    });
  });

  test("ends with the parcel's own dismissal, and a filing after it begins again", () => {
    const dismissed = (over: Record<string, unknown>) =>
      JSON.stringify({ at: "2026-11-10T10:00:00Z", event: "not-filed", reason: "never came", ...over });
    const filed = line("2026-11-01T10:00:00Z", "create");
    expect(days(filed, dismissed({ forwarder: "camex", parcel: 1 }))).toEqual({});
    expect(days(filed, dismissed({ forwarder: "camex", parcel: 1 }), line("2026-11-12T10:00:00Z", "update"))).toEqual({
      "camex:1": "2026-11-12",
    });
    for (const other of [
      { forwarder: "camex", parcel: 2 },
      { forwarder: "boxette", parcel: 1 },
      { order: "a.com #1" },
      { shop: "a.com" },
    ]) {
      expect(days(filed, dismissed(other))).toEqual({ "camex:1": "2026-11-01" });
    }
  });

  test("begins again after a delete, and a line that is no date, or a dismissal, gives none", () => {
    expect(days(line("2026-11-01T10:00:00Z", "create"), line("2026-11-03T10:00:00Z", "delete"))).toEqual({});
    expect(
      days(line("2026-11-01T10:00:00Z", "create"), line("2026-11-03T10:00:00Z", "delete"), line("2026-11-09T10:00:00Z", "create")),
    ).toEqual({ "camex:1": "2026-11-09" });
    expect(
      days(
        line("by hand", "backfill"),
        JSON.stringify({ at: "2026-11-01T10:00:00Z", event: "not-filed", forwarder: "camex", parcel: 2, reason: "r" }),
      ),
    ).toEqual({});
  });
});

describe("endedFilings", () => {
  const of = (parcel: number, over: Partial<LedgerEntry> = {}) =>
    JSON.stringify({
      at: "2026-12-24T10:00:00Z",
      forwarder: "boxette",
      parcel,
      event: "create",
      trackCode: "9300120111400000001234",
      currency: "USD",
      declared: 1500,
      lines: [{ key: "widgets.example #5150 /1", title: "Widget", qty: 1, paid: 1500, declared: 1500 }],
      ...over,
    });
  const ended = (...lines: string[]) => endedFilings(lines.join("\n"), "l.jsonl").map((e) => [e.parcel, e.event, e.trackCode]);
  const gone = (parcel: number) => of(parcel, { event: "delete", lines: [] });

  test("a deleted parcel's last filing, with the code and lines its delete drops; a live one's is none", () => {
    expect(ended(of(4), of(5), gone(4))).toEqual([[4, "create", "9300120111400000001234"]]);
    // The code of its last filing, not of its first.
    expect(ended(of(4, { trackCode: null }), of(4, { event: "update" }), gone(4))).toEqual([[4, "update", "9300120111400000001234"]]);
  });

  test("none for a delete with nothing filed before it, of a filing with no code, or of one with no lines", () => {
    expect(ended(gone(4))).toEqual([]);
    expect(ended(of(4, { trackCode: null }), gone(4))).toEqual([]);
    expect(ended(of(4, { lines: [] }), gone(4))).toEqual([]);
    expect(ended(of(4), gone(4), gone(4))).toHaveLength(1);
  });

  test("another forwarder's parcel of the same id is another parcel", () => {
    expect(ended(of(4), of(4, { forwarder: "camex", event: "delete", lines: [] }))).toEqual([]);
  });
});
