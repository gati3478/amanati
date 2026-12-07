// Offline tests for sheet-print.ts: the plan as the user reads it before saying yes.

import { describe, expect, test } from "bun:test";
import { formatPlan, numberPlan } from "../scripts/sheet-print.ts";
import type { PlannerRow } from "../scripts/sheet-model.ts";
import type { SyncPlan } from "../scripts/sheet-sync.ts";

const META = { plannerRows: 246, incomingRows: 20, at: new Date("2026-11-17T12:21:00Z") };

const row = (r: number, over: Partial<PlannerRow> = {}): PlannerRow => ({
  row: r, name: `row ${r}`, price: 1000, gel: null, vat: null, freight: null, owed: null, currency: "$", type: "📦 იმპორტი", qty: 1, state: "", lane: "", tag: "", key: "", ...over,
});

const plan = (over: Partial<SyncPlan> = {}): SyncPlan => ({ records: [], backfills: [], questions: [], warnings: [], ...over });

describe("formatPlan", () => {
  test("the header names the reads and the time in Tbilisi, 12-hour", () => {
    expect(formatPlan(plan(), META).split("\n")[0]).toBe("Sheet plan · Planner rows 1–246 · Incoming rows 1–20 · 17 Nov 2026, 4:21 PM");
  });

  test("a key onto a row at the whole order says so, with its count of lines", () => {
    const out = formatPlan(plan({
      backfills: [{ forwarder: "boxette", parcel: 1, row: row(27, { name: "Shop Drop", price: 8400 }), title: "Canvas Pant", key: "a.com #1001 /1", record: { key: "a.com #1001 /1" }, sums: 2 }],
    }), META);
    expect(out).toContain('  K1  row 27  "Shop Drop"  ⇐  #1001 /1, the whole order (2 lines)  $84.00 ×1');
  });

  test("nothing to do says so", () => {
    expect(formatPlan(plan(), META)).toContain("nothing for the sheet to learn");
  });

  test("questions first with ids, then each parcel's keys, updates and inserts with ids, then notes", () => {
    const out = formatPlan(plan({
      questions: [{ level: "act", parcel: 2, key: "a.com #9 /1", text: "a.com #9 /1 (Kindle cover, $24.99 ×1): no row carries its key, but row 41 may be it" }],
      backfills: [{ forwarder: "boxette", parcel: 1, row: row(13, { name: "Miffy Bag", price: 1200 }), title: "Bag", key: "m.org #M1 /2", record: { key: "m.org #M1 /2", status: "💰", tag: "MoMA" } }],
      records: [
        { forwarder: "boxette", parcel: 1, row: row(12, { name: "Umbrella", state: "💰", tag: "MoMA" }), fields: { key: "m.org #M1 /1", status: "📦" } },
        { forwarder: "boxette", parcel: 1, row: null, fields: { key: "m.org #M1 /3", name: "Poster tube", price: "9.00", currency: "$", type: "📦 იმპორტი", qty: "2", year: "2026", month: "12", status: "💰", tag: "MoMA" } },
      ],
      warnings: [
        { level: "act", parcel: 3, key: "x.com #1 /1", text: "x.com #1 /1: a record is pending in Incoming row 36; run Import Orders first" },
        { level: "info", parcel: 1, key: "m.org #M1 /3", text: "m.org #M1 /3: weight unknown, left blank; its freight (K) counts once one is typed" },
        { level: "info", parcel: 1, key: "m.org #M1 /4", text: "m.org #M1 /4: weight unknown, left blank; its freight (K) counts once one is typed" },
        { level: "info", parcel: 1, text: "parcel 1: no row of m.org carries a tag yet; proposed \"Moma\"" },
      ],
    }), META);

    expect(out.split("\n").slice(1).join("\n")).toBe([
      "1 question · 1 key to write · 1 update · 1 insert — nothing is written until you say yes",
      "",
      "QUESTIONS — the lines they name wait for your answer",
      "  Q1  a.com #9 /1 (Kindle cover, $24.99 ×1): no row carries its key, but row 41 may be it",
      "",
      "parcel 1  m.org  tag MoMA",
      '  K1  row 13  "Miffy Bag"  ⇐  #M1 /2 "Bag"  $12.00 ×1  then planned → 💰, +tag MoMA',
      '  U1  row 12  "Umbrella"  #M1 /1  💰 → 📦',
      '  I1  new  "Poster tube"  #M1 /3  $9.00 ×2  → Dec 2026  💰, tag MoMA  📦 იმპორტი',
      "",
      "NOTES",
      "  ! x.com #1 /1: a record is pending in Incoming row 36; run Import Orders first",
      "  · 2× weight unknown, left blank; its freight (K) counts once one is typed",
      "  · parcel 1: no row of m.org carries a tag yet; proposed \"Moma\"",
      "",
    ].join("\n"));
  });
});

describe("numberPlan", () => {
  // Parcel 1's insert is emitted first, but parcel 2 prints first: it has a key to write.
  const mixed = plan({
    backfills: [{ forwarder: "boxette", parcel: 2, row: row(13, { name: "Miffy Bag" }), title: "Bag", key: "m.org #M1 /2", record: { key: "m.org #M1 /2" } }],
    records: [
      { forwarder: "boxette", parcel: 1, row: null, fields: { key: "a.com #9 /1", name: "Kindle cover", price: "24.99", currency: "$", qty: "1", year: "2026", month: "12" } },
      { forwarder: "boxette", parcel: 2, row: null, fields: { key: "m.org #M1 /3", name: "Poster tube", price: "9.00", currency: "$", qty: "1", year: "2026", month: "12" } },
    ],
  });

  test("ids follow the printed order, not the order the plan emitted them in", () => {
    const ids = numberPlan(mixed).flatMap((p) => [...p.backfills, ...p.updates, ...p.inserts]).map((c) => [c.id, "b" in c ? c.b.key : c.r.fields.key]);
    expect(ids).toEqual([["K1", "m.org #M1 /2"], ["I1", "m.org #M1 /3"], ["I2", "a.com #9 /1"]]);
  });

  test("the printout carries the same ids", () => {
    const out = formatPlan(mixed, META);
    expect(out).toContain('  I2  new  "Kindle cover"  #9 /1');
    expect(out).toContain('  I1  new  "Poster tube"  #M1 /3');
  });
});

test("a lane prints where it moves a row, and on an insert", () => {
  const p = plan({
    backfills: [{ forwarder: "camex", parcel: 1, row: row(13, { name: "Mug", lane: "CAMEX 🇩🇪" }), title: "Mug", key: "s.co.uk #1 /2", record: { key: "s.co.uk #1 /2", lane: "CAMEX 🇬🇧" } }],
    records: [
      { forwarder: "camex", parcel: 1, row: row(12, { name: "Umbrella", state: "💰" }), fields: { key: "s.co.uk #1 /1", lane: "CAMEX 🇬🇧" } },
      { forwarder: "camex", parcel: 1, row: null, fields: { key: "s.co.uk #1 /3", name: "Pen", price: "9.00", currency: "£", qty: "1", year: "2026", month: "12", status: "💰", lane: "CAMEX 🇬🇧" } },
    ],
  });
  const out = formatPlan(p, META);
  expect(out).toContain('  K1  row 13  "Mug"  ⇐  #1 /2 "Mug"  $10.00 ×1  then lane CAMEX 🇩🇪 → CAMEX 🇬🇧');
  expect(out).toContain('  U1  row 12  "Umbrella"  #1 /1  lane none → CAMEX 🇬🇧');
  expect(out).toContain('  I1  new  "Pen"  #1 /3  £9.00 ×1  → Dec 2026  💰, lane CAMEX 🇬🇧');
});

test("an insert prints its own currency", () => {
  const p = plan({ records: [{ forwarder: "boxette", parcel: 1, row: null, fields: { key: "shop.de #1 /1", name: "Mug", price: "25.00", currency: "€", qty: "1", year: "2026", month: "11", type: "📦 იმპორტი" } }] });
  expect(formatPlan(p, META)).toContain("€25.00 ×1");
  expect(formatPlan(p, META)).not.toContain("$25.00");
});

test("two forwarders' parcels with one number print as two blocks, each named", () => {
  const rec = (forwarder: string, key: string) => ({ forwarder, parcel: 100, row: null, fields: { key, name: "x", price: "1.00", currency: "$", qty: "1", year: "2026", month: "11" } });
  const p = plan({ records: [rec("boxette", "a.com #1 /1"), rec("camex", "b.de #2 /1")] });
  expect(numberPlan(p).map((n) => `${n.forwarder}:${n.parcel}`)).toEqual(["boxette:100", "camex:100"]);
  expect(formatPlan(p, META)).toContain("camex parcel 100");
});
