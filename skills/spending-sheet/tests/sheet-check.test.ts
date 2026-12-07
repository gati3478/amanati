// Offline tests for sheet-check.ts: what Import Orders should have left on Planner, per approved id.

import { describe, expect, test } from "bun:test";
import type { Planner, PlannerRow } from "../scripts/sheet-model.ts";
import { changed, changesOf, landed, parcelPart, type SavedPlan } from "../scripts/sheet-check.ts";
import type { SyncPlan } from "../scripts/sheet-sync.ts";

const row = (r: number, over: Partial<PlannerRow> = {}): PlannerRow => ({
  row: r, name: `row ${r}`, price: 1000, gel: null, vat: null, freight: null, owed: null, currency: "$", type: "📦 იმპორტი", qty: 1, state: "", lane: "", tag: "", key: "", ...over,
});
const planner = (...rows: PlannerRow[]): Planner => ({ blocks: [{ month: 12, year: 2026, titleRow: 1, rows, summary: { owed: null, planned: null, spend: null } }], stray: [] });

// Incoming cells A–L, plus O for a row-keyed record: key, name, price, currency, type, qty, weight_kg, year, month, status, lane, tag.
const cells = (f: { key: string; name?: string; status?: string; lane?: string; tag?: string }, keyedRow?: number): string[] => [
  f.key, f.name ?? "", "", "", "", "", "", "", "", f.status ?? "", f.lane ?? "", f.tag ?? "", ...(keyedRow ? ["", "", String(keyedRow)] : []),
];
const record = (id: string, row: number | null, name: string | null, c: string[]) => ({ id, forwarder: "boxette", parcel: 7, row, name, cells: c });
const plan = (over: Partial<SavedPlan> = {}): SavedPlan => ({ questions: [], backfills: [], records: [], warnings: [], ...over });

const K = record("K1", 32, "Miffy Bag", cells({ key: "a.com #1 /1", name: "Miffy Bag", status: "📦" }, 32));
const U = record("U1", 41, "Umbrella", cells({ key: "a.com #1 /2", status: "📦", tag: "Amazon 1610" }));
const I = record("I1", null, null, cells({ key: "a.com #2 /1", name: "Lamp", status: "💰", lane: "USA2Georgia 🇺🇸" }));

describe("landed", () => {
  test("every kind as approved: nothing to say", () => {
    const now = planner(
      row(32, { name: "Miffy Bag", key: "a.com #1 /1", state: "📦" }),
      row(41, { name: "Umbrella", key: "a.com #1 /2", state: "📦", tag: "Amazon 1610" }),
      row(50, { name: "Lamp", key: "a.com #2 /1", state: "💰", lane: "USA2Georgia 🇺🇸" }),
    );
    expect(landed(plan({ records: [K, U, I] }), now, new Set())).toEqual([]);
  });

  test("a K whose row has no key, or a key under another name", () => {
    expect(landed(plan({ records: [K] }), planner(row(32, { name: "Miffy Bag" })), new Set())).toEqual([
      { id: "K1", row: 32, text: 'no row holds "a.com #1 /1"; it was planned for row 32 "Miffy Bag"' },
    ]);
    expect(landed(plan({ records: [K] }), planner(row(32, { name: "Cup", key: "a.com #1 /1" })), new Set())).toEqual([
      { id: "K1", row: 32, text: 'row 32 is "Cup", not "Miffy Bag"' },
    ]);
  });

  test("a U whose tag did not change", () => {
    const now = planner(row(41, { name: "Umbrella", key: "a.com #1 /2", state: "📦", tag: "Amazon" }));
    expect(landed(plan({ records: [U] }), now, new Set())).toEqual([{ id: "U1", row: 41, text: 'row 41: tag is "Amazon", not "Amazon 1610"' }]);
  });

  test("a U's blank cells are left as they are", () => {
    const now = planner(row(41, { name: "Umbrella", key: "a.com #1 /2", state: "📦", lane: "Boxette 🇺🇸", tag: "Amazon 1610" }));
    expect(landed(plan({ records: [U] }), now, new Set())).toEqual([]);
  });

  test("an I no row holds, or one under another name", () => {
    expect(landed(plan({ records: [I] }), planner(row(50)), new Set())).toEqual([{ id: "I1", row: null, text: 'no row holds "a.com #2 /1"' }]);
    const renamed = planner(row(50, { name: "Desk Lamp", key: "a.com #2 /1", state: "💰", lane: "USA2Georgia 🇺🇸" }));
    expect(landed(plan({ records: [I] }), renamed, new Set())).toEqual([{ id: "I1", row: 50, text: 'row 50 is "Desk Lamp", not "Lamp"' }]);
  });

  test("an id the user left out is not looked for", () => {
    expect(landed(plan({ records: [K, U, I] }), planner(), new Set(["K1", "U1", "I1"]))).toEqual([]);
  });

  test("the old shape: a K under backfills, its key written into P by hand", () => {
    const old = plan({ backfills: [{ id: "K1", forwarder: "boxette", parcel: 7, row: 32, name: "Miffy Bag", title: "Bag", key: "a.com #1 /1", record: cells({ key: "a.com #1 /1", status: "📦" }) }] });
    expect(landed(old, planner(row(32, { name: "Miffy Bag" })), new Set())).toEqual([{ id: "K1", row: 32, text: 'no row holds "a.com #1 /1"; it was planned for row 32 "Miffy Bag"' }]);
    expect(landed(old, planner(row(32, { name: "Miffy Bag", key: "a.com #1 /1", state: "📦" })), new Set())).toEqual([]);
  });

  // Import Orders inserts rows, and the row it keys moves down past them.
  test("a K found by its key under the planned name, wherever an insert moved it", () => {
    const now = planner(row(32, { name: "Lamp", key: "a.com #2 /1" }), row(33, { name: "Miffy Bag", key: "a.com #1 /1", state: "📦" }));
    expect(landed(plan({ records: [K] }), now, new Set())).toEqual([]);
  });

  test("a U whose lane did not change", () => {
    const lane = record("U2", 41, "Umbrella", cells({ key: "a.com #1 /2", lane: "USA2Georgia 🇺🇸" }));
    const now = planner(row(41, { name: "Umbrella", key: "a.com #1 /2", lane: "Boxette 🇺🇸" }));
    expect(landed(plan({ records: [lane] }), now, new Set())).toEqual([{ id: "U2", row: 41, text: 'row 41: lane is "Boxette 🇺🇸", not "USA2Georgia 🇺🇸"' }]);
  });
});

// One filing's part of a sheet plan, and whether it is still what the user approved.
describe("a filing's part of the plan", () => {
  const note = (parcel: number, text: string) => ({ level: "act" as const, forwarder: "boxette", parcel, text });
  const syncPlan = (parcel: number, name = "Miffy Bag", tag = "MoMA"): SyncPlan => ({
    backfills: [{ forwarder: "boxette", parcel, row: row(32, { name }), title: "Bag", key: "a.com #1 /1", record: { key: "a.com #1 /1", status: "📦", tag } }],
    records: [
      { forwarder: "boxette", parcel, row: null, fields: { key: "a.com #1 /2", name: "Lamp", status: "💰", tag } },
      { forwarder: "boxette", parcel: 9, row: row(40), fields: { key: "b.com #9 /1", status: "📦" } },
    ],
    questions: [note(9, "another parcel's question")],
    warnings: [note(parcel, "this parcel's note"), note(9, "another parcel's note")],
  });

  test("parcelPart keeps one parcel's changes and notes", () => {
    const part = parcelPart(syncPlan(0), "boxette", 0);
    expect(part.backfills).toHaveLength(1);
    expect(part.records.map((r) => r.fields.key)).toEqual(["a.com #1 /2"]);
    expect(part.questions).toEqual([]);
    expect(part.warnings.map((w) => w.text)).toEqual(["this parcel's note"]);
  });

  test("the same changes under another parcel number are the same", () => {
    expect(changed(changesOf(parcelPart(syncPlan(0), "boxette", 0)), changesOf(parcelPart(syncPlan(1463999), "boxette", 1463999)))).toEqual([]);
  });

  test("a row renamed or a tag changed between preview and filing is named", () => {
    const before = changesOf(parcelPart(syncPlan(0), "boxette", 0));
    const after = changesOf(parcelPart(syncPlan(1463999, "Cup", "MoMA 2"), "boxette", 1463999));
    expect(changed(before, after)).toEqual([
      'was: K row 32 "Miffy Bag": key a.com #1 /1 · status 📦 · tag MoMA',
      'was: I: key a.com #1 /2 · name Lamp · status 💰 · tag MoMA',
      'now: K row 32 "Cup": key a.com #1 /1 · status 📦 · tag MoMA 2',
      'now: I: key a.com #1 /2 · name Lamp · status 💰 · tag MoMA 2',
    ]);
  });

  test("a value moved to another column is a change; a key at the whole order says so; a question is a change", () => {
    const lane = { ...syncPlan(0), backfills: [], records: [{ forwarder: "boxette", parcel: 0, row: null, fields: { key: "a.com #1 /2", lane: "X" } }] };
    const tag = { ...lane, records: [{ forwarder: "boxette", parcel: 0, row: null, fields: { key: "a.com #1 /2", tag: "X" } }] };
    expect(changed(changesOf(lane), changesOf(tag))).toHaveLength(2);
    const whole = { ...syncPlan(0), records: [], backfills: [{ ...syncPlan(0).backfills[0], sums: 3 }] };
    expect(changesOf(parcelPart(whole, "boxette", 0))[0]).toStartWith('K row 32 "Miffy Bag", the whole order (3 lines):');
    const asked = { ...syncPlan(0), questions: [note(0, "which month?")] };
    expect(changesOf(parcelPart(asked, "boxette", 0))).toContain("Q: which month?");
  });
});
