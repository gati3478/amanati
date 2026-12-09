// Offline tests for sheet-sync.ts: every rule of reference/sheet-contract.md on
// plain facts. Records are Incoming A–L: key, name, price, currency, type, qty, weight_kg, year,
// month, status, lane, tag.

import { describe, expect, test } from "bun:test";
import type { LedgerEntry } from "../../amanati/scripts/ledger.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import type { Block, IncomingRecord, PlannerRow } from "../scripts/sheet-model.ts";
import { planSync, type Lane, type SyncInput, type SyncPlan } from "../scripts/sheet-sync.ts";

const BOOK = "📖 წიგნი";
const IMPORT = "📦 იმპორტი";

const row = (r: number, over: Partial<PlannerRow> = {}): PlannerRow => ({
  row: r, name: `row ${r}`, price: 1000, gel: null, vat: null, freight: null, owed: null, currency: "$", type: IMPORT, qty: 1, state: "", lane: "", tag: "", key: "", ...over,
});
const block = (month: number, rows: PlannerRow[], year = 2026): Block => ({
  month, year, titleRow: rows[0] ? rows[0].row - 2 : 1, rows, summary: { owed: null, planned: null, spend: null },
});

// An Incoming record; errored and held follow its result, as parseIncoming reads it.
const inc = (r: Pick<IncomingRecord, "row" | "key"> & Partial<IncomingRecord>): IncomingRecord => ({
  applied: false, result: "", tag: "", year: null, month: null, ...r,
  errored: (r.result ?? "").startsWith("error:"), held: /^(pending|refused): /.test(r.result ?? ""),
});

type L = [key: string, paid: number, extra?: Partial<LedgerEntry["lines"][number]>];
const entry = (parcel: number, lines: L[], over: Partial<LedgerEntry> = {}): LedgerEntry => ({
  at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel, event: "create", trackCode: "9400111122223333", currency: "USD",
  declared: lines.reduce((s, [, p]) => s + p, 0),
  lines: lines.map(([key, paid, extra]) => ({ key, title: `title of ${key}`, qty: 1, paid, declared: paid, categoryId: 3, ...extra })),
  ...over,
});

// The forwarder's view of an entry's parcel.
const view = (e: LedgerEntry, freightPaid: boolean): ParcelView => ({
  forwarder: e.forwarder, id: e.parcel, track: e.trackCode, shop: null, stage: "expected", declared: e.declared, currency: e.currency,
  freightPaid, heldAtCustoms: false, notDeclared: false, splitFlights: true, readyForPickup: false, since: null,
});

function input(blocks: Block[], entries: LedgerEntry[], over: Partial<SyncInput> = {}): SyncInput {
  return {
    planner: { blocks, stray: [] },
    incoming: [],
    ledger: new Map(entries.map((e) => [`${e.forwarder}:${e.parcel}`, e])),
    parcels: entries.map((e) => view(e, false)),
    placeholders: ["Artbook"],
    bookCategories: new Map([["boxette", new Set([190])]]),
    shortLists: new Set(),
    lanes: new Map(),
    ...over,
  };
}

const paid = (entries: LedgerEntry[], ids: number[]) => entries.map((e) => view(e, ids.includes(e.parcel)));

// The record for a key, as {field: value} with blanks left out.
function rec(plan: SyncPlan, key: string): Record<string, string> | undefined {
  const r = plan.records.find((x) => x.fields.key === key);
  return r ? Object.fromEntries(Object.entries(r.fields).filter(([, v]) => v !== "")) : undefined;
}

// A backfill as the CLI shows it: the row, its name, the line's title and key.
const shown = (plan: SyncPlan) => plan.backfills.map((b) => ({ row: b.row.row, name: b.row.name, title: b.title, key: b.key }));

describe("matching", () => {
  test("a keyed row gets only what changed; nothing when nothing did", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const blocks = [block(12, [row(10, { key: "a.com #1 /1", state: "💰" })])];
    expect(rec(planSync(input(blocks, [e], { parcels: paid([e], [1]) })), "a.com #1 /1")).toEqual({ key: "a.com #1 /1", status: "📦" });
    expect(planSync(input(blocks, [e])).records).toEqual([]);
  });

  // ScentShelf's "Samples (SS)": one row priced at the whole order.
  test("a /1 row priced at the order's total sums an order whose every line is in this parcel", () => {
    const e = entry(1, [["ls.com #9 /1", 500], ["ls.com #9 /2", 500], ["ls.com #9 /3", 500]]);
    const blocks = [block(12, [row(10, { key: "ls.com #9 /1", price: 1500, state: "💰" })])];
    const plan = planSync(input(blocks, [e], { parcels: paid([e], [1]) }));
    expect(plan.records.map((r) => r.fields.key)).toEqual(["ls.com #9 /1"]);
    expect(rec(plan, "ls.com #9 /1")).toMatchObject({ status: "📦" });
  });

  // A sync before Import Orders leaves the /1 row's record pending; the order is still summed.
  test("a /1 sum row with a pending record still sums: no sibling is inserted", () => {
    const e = entry(1, [["ls.com #9 /1", 500], ["ls.com #9 /2", 500], ["ls.com #9 /3", 500]]);
    const blocks = [block(12, [row(10, { key: "ls.com #9 /1", price: 1500, state: "💰" })])];
    const plan = planSync(input(blocks, [e], { incoming: [inc({ row: 5, key: "ls.com #9 /1", applied: false, result: "", tag: "" })] }));
    expect(plan.records).toEqual([]);
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/ls\.com #9 \/1.*pending in Incoming row 5/);
  });

  test("a /1 row priced as its own line is no sum: the other lines are matched", () => {
    const e = entry(1, [["m.org #1 /1", 4000], ["m.org #1 /2", 1200]]);
    const blocks = [block(12, [row(10, { key: "m.org #1 /1", price: 4000, state: "💰" }), row(11, { name: "Miffy Bag", price: 1200, state: "💰" })])];
    const plan = planSync(input(blocks, [e]));
    expect(shown(plan)).toEqual([{ row: 11, name: "Miffy Bag", title: "title of m.org #1 /2", key: "m.org #1 /2" }]);
  });

  test("an order in two parcels never sums, even with /1 at this parcel's total", () => {
    const a = entry(1, [["am.com #5 /1", 1000], ["am.com #5 /2", 1000]]);
    const b = entry(2, [["am.com #5 /3", 1000]]);
    const blocks = [block(11, [row(10, { key: "am.com #5 /1", price: 2000, state: "💰" })])];
    const plan = planSync(input(blocks, [a, b]));
    expect(rec(plan, "am.com #5 /2")).toBeUndefined();
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/am\.com #5 \/1.*row 10/);
  });

  test("a /1 row priced as its own line lets a missing sibling be inserted beside it", () => {
    const e = entry(1, [["am.com #5 /1", 1000], ["am.com #5 /2", 1000]]);
    const plan = planSync(input([block(11, [row(10, { key: "am.com #5 /1", price: 1000, state: "💰" })])], [e]));
    expect(rec(plan, "am.com #5 /2")).toMatchObject({ year: "2026", month: "11" });
  });

  // Review 17-11-2026: a keyed row near the total sat outside the near-miss band and doubled the order.
  test("a /1 row neither its own line nor the order's total is a question, and its siblings wait", () => {
    const e = entry(1, [["ls.com #9 /1", 500], ["ls.com #9 /2", 500], ["ls.com #9 /3", 500]]);
    for (const price of [1499, 1620]) {
      const plan = planSync(input([block(12, [row(10, { key: "ls.com #9 /1", price, state: "💰" })])], [e]));
      expect(rec(plan, "ls.com #9 /2")).toBeUndefined();
      expect(rec(plan, "ls.com #9 /3")).toBeUndefined();
      expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/ls\.com #9 \/1.*whole order/);
    }
  });

  test("an exact keyless match is a backfill with a key-only record", () => {
    const e = entry(1, [["a.com #1 /1", 1999]]);
    const blocks = [block(12, [row(10, { name: "Typed Name", price: 1999, state: "💰" })])];
    const plan = planSync(input(blocks, [e]));
    expect(shown(plan)).toEqual([{ row: 10, name: "Typed Name", title: "title of a.com #1 /1", key: "a.com #1 /1" }]);
    expect(plan.backfills[0].record).toEqual({ key: "a.com #1 /1" });
    expect(plan.backfills[0].parcel).toBe(1);
    expect(plan.records).toEqual([]);
  });

  test("a near miss, or two candidates, is a question, and nothing is staged", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 2000]]);
    for (const rows of [[row(10, { price: 1050 })], [row(10, { price: 1000 }), row(11, { price: 1000 })]]) {
      const plan = planSync(input([block(12, rows)], [e]));
      expect(plan.questions.length).toBeGreaterThan(0);
      expect(rec(plan, "a.com #1 /1")).toBeUndefined();
    }
  });

  // Bear Threads's "November Drop" row is the order's $84 (live triage, 17-11-2026).
  test("one named row at the order's total is keyed as /1, and the other lines wait", () => {
    const e = entry(1, [["shop.com #1 /1", 1000], ["shop.com #1 /2", 2000]]);
    const plan = planSync(input([block(12, [row(10, { name: "Shop November Drop", price: 3000 })])], [e]));
    expect(shown(plan)).toEqual([{ row: 10, name: "Shop November Drop", title: "title of shop.com #1 /1", key: "shop.com #1 /1" }]);
    expect(plan.records).toEqual([]);
    expect(plan.questions).toEqual([]);
  });

  test("two named rows at the total are a question naming both", () => {
    const e = entry(1, [["shop.com #1 /1", 1000], ["shop.com #1 /2", 2000]]);
    const plan = planSync(input([block(12, [row(10, { name: "Shop Drop", price: 3000 }), row(11, { name: "Shop Pair", price: 1500, qty: 2 })])], [e]));
    expect(plan.backfills).toEqual([]);
    expect(plan.records).toEqual([]);
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/row 10.*row 11/);
  });

  test("no total row for an order in two parcels", () => {
    const one = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 2000]]);
    const two = entry(2, [["a.com #1 /3", 500]]);
    const plan = planSync(input([block(12, [row(10, { name: "A Drop", price: 3000 })])], [one, two]));
    expect(plan.backfills.filter((b) => b.row.row === 10)).toEqual([]);
  });

  // Review 17-11-2026, I1: /1 in another box, not yet filed; the sum rule reads only a keyed /1.
  test("no total row for an order whose /1 this parcel lacks", () => {
    const e = entry(1, [["shop.com #1 /2", 1200], ["shop.com #1 /3", 800]]);
    const plan = planSync(input([block(12, [row(10, { name: "Shop Stationery", price: 2000 })])], [e]));
    expect(plan.backfills).toEqual([]);
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/row 10/);
  });

  // Review 17-11-2026, I2: a row priced like the total by chance, beside the order's own rows.
  test("the order's own named rows win over a row at its total; an unnamed total row is only asked about", () => {
    const socks = entry(1, [["a.com #1 /1", 1000, { title: "Wool Socks Grey" }], ["a.com #1 /2", 1000, { title: "Wool Socks Navy" }]]);
    const rows = [row(10, { name: "Wool Socks Navy", price: 1000 }), row(11, { name: "Wool Socks Grey", price: 1000 }), row(12, { name: "Wool Socks Bundle", price: 2000 })];
    expect(shown(planSync(input([block(11, rows), block(12, [row(20, { name: "Keyboard Cable", price: 2000 })])], [socks]))).map((b) => [b.row, b.key])).toEqual([[11, "a.com #1 /1"], [10, "a.com #1 /2"]]);

    const plain = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 1000]]);
    const unnamed = planSync(input([block(12, [row(20, { name: "Keyboard Cable", price: 2000 })])], [plain]));
    expect(unnamed.backfills).toEqual([]);
    expect(unnamed.questions.map((n) => n.text).join("\n")).toMatch(/row 20/);
  });

  // Review 17-11-2026, I3: a settled row of another order, at the same price.
  test("a row ahead of 💰 or before the filing month is keyed only by a shared name", () => {
    const at = "2026-11-20T10:00:00Z";
    const mug = (event: LedgerEntry["event"]) => entry(1, [["a.com #1 /1", 1500, { title: "Blue Mug" }]], { event, at });
    const delivered = (e: LedgerEntry) => [{ ...view(e, true), stage: "delivered" }];
    const earlier = [block(10, [row(10, { name: "Red Scarf", price: 1500, state: "✅" })]), block(11, [])];
    const backfill = planSync(input(earlier, [mug("backfill")], { parcels: delivered(mug("backfill")) }));
    expect(backfill.backfills).toEqual([]);
    expect(backfill.questions).toEqual([]);

    const same = [block(11, [row(10, { name: "Red Scarf", price: 1500, state: "✅" })])];
    const filed = planSync(input(same, [mug("create")], { parcels: delivered(mug("create")) }));
    expect(filed.backfills).toEqual([]);
    expect(filed.questions.map((n) => n.text).join("\n")).toMatch(/row 10 "Red Scarf"/);
  });

  test("a row priced at the total by its quantity is a near miss for a line", () => {
    const e = entry(1, [["a.com #1 /2", 1200], ["a.com #1 /3", 800]]);
    const plan = planSync(input([block(12, [row(10, { price: 1000, qty: 2 })])], [e]));
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/row 10/);
    expect(plan.records).toEqual([]);
  });

  test("an exact match sharing a word is keyed beside price-near rows", () => {
    const e = entry(1, [["a.com #1 /1", 3999, { title: "A. Writer's The Hollow Lighthouse Deluxe Edition (Manga)" }]]);
    const rows = [row(128, { name: "Marsh Road (PS5)", price: 4043 }), row(19, { name: "A. Writer's The Hollow Lighthouse", price: 3999 })];
    expect(shown(planSync(input([block(11, rows)], [e]))).map((b) => b.row)).toEqual([19]);
    const unnamed = [row(128, { name: "Marsh Road (PS5)", price: 4043 }), row(19, { name: "The Something Else", price: 3999 })];
    expect(planSync(input([block(11, unnamed)], [e])).backfills).toEqual([]);
  });

  // In each pair the price favours the other row, so only the names can order them.
  test("a question lists the best-named row first: title words, then the shop's name", () => {
    const socks = entry(1, [["a.com #1 /1", 3600, { title: "Striped Wool Socks 3-Pack" }]]);
    const byTitle = planSync(input([block(11, [row(10, { name: "Flow: The Art", price: 3590 }), row(11, { name: "Bear Socks Set", price: 3500 })])], [socks])).questions[0].text;
    expect(byTitle.indexOf("row 11")).toBeLessThan(byTitle.indexOf("row 10"));

    const pant = entry(1, [["bearthreads.com #1 /1", 4800, { title: "Quilted Canvas Pant" }]]);
    const byShop = planSync(input([block(11, [row(10, { name: "NEW ZINE", price: 4850 }), row(11, { name: "Bear Threads Drop", price: 5100 })])], [pant])).questions[0].text;
    expect(byShop.indexOf("row 11")).toBeLessThan(byShop.indexOf("row 10"));

    const tee = entry(1, [["ink.com #1 /1", 3000, { title: "Graphic Tee" }]]);
    const byWord = planSync(input([block(11, [row(10, { name: "Pink Hoodie", price: 2950 }), row(11, { name: "Ink Logo", price: 3200 })])], [tee])).questions[0].text;
    expect(byWord.indexOf("row 11")).toBeLessThan(byWord.indexOf("row 10"));
  });

  // Review 17-11-2026: a past order's settled row was keyed with a new order's key.
  test("an unpaid parcel never takes a settled row; a filing never takes a row from before its month", () => {
    const e = entry(1, [["a.com #1 /1", 900]]);
    const settled = planSync(input([block(11, [row(10, { price: 900, state: "📦" })]), block(12, [])], [e]));
    expect(settled.backfills).toEqual([]);
    const earlier = planSync(input([block(10, [row(10, { price: 900 })]), block(11, [])], [e]));
    expect(earlier.backfills).toEqual([]);
    expect(earlier.questions).toEqual([]);
  });

  // Live triage 17-11-2026: parcels backfilled after they arrived have rows already at 📦.
  test("a parcel whose fees are paid finds its 📦 row", () => {
    const e = entry(1, [["a.com #1 /1", 1470, { title: "Dog Water Additive, 3 Pack" }]]);
    const plan = planSync(input([block(11, [row(31, { name: "Dog Water Additive", price: 1470, state: "📦" })])], [e], { parcels: paid([e], [1]) }));
    expect(shown(plan).map((b) => b.row)).toEqual([31]);
    expect(plan.records).toEqual([]);
  });

  test("a row ahead of the parcel's own state is never a candidate", () => {
    const e = entry(1, [["a.com #1 /1", 1470]]);
    const unpaid = planSync(input([block(11, [row(31, { price: 1470, state: "📦" })])], [e]));
    expect(unpaid.backfills).toEqual([]);
    expect(unpaid.questions).toEqual([]);
    expect(rec(unpaid, "a.com #1 /1")).toMatchObject({ name: "title of a.com #1 /1" });

    const named = entry(1, [["a.com #1 /1", 1470, { title: "Dog Water Additive" }]]);
    const done = planSync(input([block(11, [row(31, { name: "Dog Water Additive", price: 1470, state: "✅" })])], [named], { parcels: [{ ...view(named, true), stage: "delivered" }] }));
    expect(shown(done).map((b) => b.row)).toEqual([31]);
    const inFlight = planSync(input([block(11, [row(31, { price: 1470, state: "✅" })])], [e], { parcels: paid([e], [1]) }));
    expect(inFlight.backfills).toEqual([]);
  });

  // A backfill's `at` is the day it was written, not the order's.
  test("a backfilled entry finds a row in a month before its backfill", () => {
    const at = "2026-12-02T10:00:00Z";
    const blocks = [block(11, [row(10, { price: 900, state: "💰" })]), block(12, [])];
    const named = [block(11, [row(10, { name: "Polishing Cloth", price: 900, state: "💰" })]), block(12, [])];
    const backfilled = entry(1, [["a.com #1 /1", 900, { title: "Polishing Cloth" }]], { event: "backfill", at });
    expect(shown(planSync(input(named, [backfilled]))).map((b) => b.row)).toEqual([10]);
    const filed = entry(1, [["a.com #1 /1", 900, { title: "Polishing Cloth" }]], { at });
    expect(planSync(input(named, [filed])).backfills).toEqual([]);
    expect(planSync(input(blocks, [entry(1, [["a.com #1 /1", 900]], { event: "backfill", at })])).backfills).toEqual([]);
  });

  test("a row of the other type is no candidate once the line's category is known", () => {
    const e = entry(1, [["a.com #1 /1", 5555, { categoryId: 3 }]]);
    const plan = planSync(input([block(11, [row(10, { price: 5224, type: BOOK })])], [e]));
    expect(plan.questions).toEqual([]);
    const unknown = entry(1, [["a.com #1 /1", 5555, { categoryId: undefined }]]);
    expect(planSync(input([block(11, [row(10, { price: 5224, type: BOOK })])], [unknown])).questions.length).toBe(1);
  });

  test("an exact price at another quantity is a question", () => {
    const e = entry(1, [["a.com #1 /1", 900]]);
    const plan = planSync(input([block(11, [row(10, { price: 900, qty: 2 })])], [e]));
    expect(plan.backfills).toEqual([]);
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/row 10/);
  });

  test("a placeholder row is never a candidate", () => {
    const e = entry(1, [["a.com #1 /1", 5999]]);
    const plan = planSync(input([block(11, []), block(12, [row(10, { name: "Artbook", price: 5999 })])], [e]));
    expect(plan.backfills).toEqual([]);
    expect(plan.questions).toEqual([]);
    expect(rec(plan, "a.com #1 /1")).toMatchObject({ name: "title of a.com #1 /1" });
  });

  test("a key pending in Incoming is left alone; an applied key with no row stays deleted", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 1000]]);
    const plan = planSync(input([block(12, [])], [e], {
      incoming: [inc({ row: 5, key: "a.com #1 /1", applied: false, result: "", tag: "" }), inc({ row: 6, key: "a.com #1 /2", applied: true, result: "updated row 9", tag: "" })],
    }));
    expect(plan.records).toEqual([]);
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/1.*pending in Incoming row 5/);
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/2.*deleted/);
  });

  test("an order whose applied row is gone takes its never-keyed lines with it: a month deleted at a cutoff", () => {
    const e = entry(1, [["a.com #1 /1", 3000], ["a.com #1 /2", 2475], ["a.com #1 /3", 5175]]);
    const plan = planSync(input([block(12, [row(50, { name: "Something else", price: 2500 })])], [e], {
      incoming: [inc({ row: 6, key: "a.com #1 /1", applied: true, result: "updated row 37", tag: "" })],
    }));
    expect(plan.records).toEqual([]);
    expect(plan.backfills).toEqual([]);
    expect(plan.questions).toEqual([]);
    const said = plan.warnings.map((n) => n.text).join("\n");
    expect(said).toMatch(/a\.com #1 \/2.*deleted/);
    expect(said).toMatch(/a\.com #1 \/3.*deleted/);
  });

  test("an order with a key still on Planner keeps planning its other lines", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 2000]]);
    const plan = planSync(input([block(12, [row(10, { key: "a.com #1 /1", price: 1000 })])], [e], {
      incoming: [inc({ row: 6, key: "a.com #1 /1", applied: true, result: "updated row 10", tag: "" })],
    }));
    expect(plan.warnings.map((n) => n.text).join("\n")).not.toMatch(/a\.com #1 \/2.*deleted/);
  });

  test("an errored record holds its key and names the import's reason", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const plan = planSync(input([block(11, [])], [e], {
      incoming: [inc({ row: 7, key: "a.com #1 /1", applied: false, result: "error: no Planner row carries its key", tag: "" })],
    }));
    expect(plan.records).toEqual([]);
    const said = plan.warnings.map((n) => n.text).join("\n");
    expect(said).toMatch(/Incoming row 7 errored.*no Planner row carries its key/);
    expect(said).not.toMatch(/run Import Orders first/);
  });

  test("a record the import held names its reason, not \"run Import Orders first\"", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const plan = planSync(input([block(11, [])], [e], {
      incoming: [inc({ row: 7, key: "a.com #1 /1", result: "pending: no month block for 2027-01" })],
    }));
    expect(plan.records).toEqual([]);
    const said = plan.warnings.map((n) => n.text).join("\n");
    expect(said).toMatch(/Incoming row 7 was held by the last import \(pending: no month block for 2027-01\)/);
    expect(said).not.toMatch(/run Import Orders first/);
  });

  test("a key on two Planner rows is a warning, and nothing is proposed for it", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const blocks = [block(11, [row(10, { key: "a.com #1 /1" }), row(11, { key: "a.com #1 /1" })])];
    const plan = planSync(input(blocks, [e], { parcels: paid([e], [1]) }));
    expect(plan.records).toEqual([]);
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/1.*rows 10 and 11/);
  });

  test("a stray key and a parcel gone from Boxette are warnings, never inserts", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const stray = planSync(input([block(12, [])], [e], { planner: { blocks: [block(12, [])], stray: [{ row: 40, key: "a.com #1 /1" }] } }));
    expect(stray.records).toEqual([]);
    expect(stray.warnings.map((n) => n.text).join("\n")).toMatch(/row 40/);
    const gone = planSync(input([block(12, [])], [e], { parcels: [] }));
    expect(gone.records).toEqual([]);
    expect(gone.warnings.map((n) => n.text).join("\n")).toMatch(/parcel 1.*not in boxette's list/);
  });
});

describe("notes", () => {
  test("each note carries its level, parcel and key", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 1000]]);
    const plan = planSync(input([block(11, [])], [e], { incoming: [inc({ row: 5, key: "a.com #1 /1" })] }));
    expect(plan.warnings).toContainEqual({ level: "act", forwarder: "boxette", parcel: 1, key: "a.com #1 /1", text: expect.stringMatching(/pending in Incoming row 5/) });
    expect(plan.warnings).toContainEqual({ level: "info", forwarder: "boxette", parcel: 1, key: "a.com #1 /2", text: expect.stringMatching(/weight unknown/) });
  });

  test("every question is to act on and names its parcel", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const blocks = [block(11, [row(10, { name: "Near", price: 1050, state: "💰" })])];
    const [q] = planSync(input(blocks, [e])).questions;
    expect(q).toMatchObject({ level: "act", parcel: 1, key: "a.com #1 /1" });
  });
});

describe("state, type, price", () => {
  test("📦 when the fees are paid, from blank too, never over ✅", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const blank = [block(12, [row(10, { key: "a.com #1 /1" })])];
    expect(rec(planSync(input(blank, [e], { parcels: paid([e], [1]) })), "a.com #1 /1")).toEqual({ key: "a.com #1 /1", status: "📦" });
    const done = [block(12, [row(10, { key: "a.com #1 /1", state: "✅" })])];
    expect(planSync(input(done, [e], { parcels: paid([e], [1]) })).records).toEqual([]);
  });

  test("an insert is 💰 once charged; Amazon is charged once it has a track code", () => {
    const shop = entry(1, [["a.com #1 /1", 1000]]);
    const amazonShipped = entry(2, [["amazon.com #111-1 /1", 1000]]);
    const amazonWaiting = entry(3, [["amazon.com #111-2 /1", 1000]], { trackCode: null });
    const plan = planSync(input([block(11, []), block(12, [])], [shop, amazonShipped, amazonWaiting]));
    expect(rec(plan, "a.com #1 /1")?.status).toBe("💰");
    expect(rec(plan, "amazon.com #111-1 /1")?.status).toBe("💰");
    expect(rec(plan, "amazon.com #111-2 /1")?.status).toBeUndefined();
  });

  test("a book is 📖; a line without a category is 📦, with a warning", () => {
    const e = entry(1, [["a.com #1 /1", 1000, { categoryId: 190 }], ["a.com #1 /2", 1000, { categoryId: undefined }]]);
    const plan = planSync(input([block(11, [])], [e]));
    expect(rec(plan, "a.com #1 /1")?.type).toBe(BOOK);
    expect(rec(plan, "a.com #1 /2")?.type).toBe(IMPORT);
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/2.*no category/);
  });

  test("an insert says its weight is unknown", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    expect(planSync(input([block(11, [])], [e])).warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/1.*weight/);
  });

  test("a negative amount keeps its sign", () => {
    const e = entry(1, [["a.com #1 /1", -250]]);
    expect(rec(planSync(input([block(11, [])], [e])), "a.com #1 /1")?.price).toBe("-2.50");
  });

  test("an insert's price is paid ÷ qty, half up, the remainder named", () => {
    const e = entry(1, [["a.com #1 /1", 1001, { qty: 2 }]]);
    const plan = planSync(input([block(11, [])], [e]));
    expect(rec(plan, "a.com #1 /1")).toMatchObject({ price: "5.01", qty: "2", currency: "$" });
    expect(plan.warnings.map((n) => n.text).join("\n")).toMatch(/a\.com #1 \/1.*10\.01 ÷ 2/);
  });
});

describe("tags", () => {
  test("a tag on one row of the parcel is given to its others", () => {
    const e = entry(1, [["m.org #1 /1", 1000], ["m.org #1 /2", 1000]]);
    const blocks = [block(12, [row(10, { key: "m.org #1 /1", tag: "MoMA", state: "💰" }), row(11, { key: "m.org #1 /2", state: "💰" })])];
    expect(rec(planSync(input(blocks, [e])), "m.org #1 /2")).toEqual({ key: "m.org #1 /2", tag: "MoMA" });
  });

  test("a new parcel takes the label the shop's rows carry, plus the track code's last four when the month holds another of its parcels", () => {
    const old = entry(1, [["amazon.com #111-1 /1", 1000]], { at: "2026-11-16T10:00:00Z" });
    const fresh = entry(2, [["amazon.com #111-9 /1", 1000], ["amazon.com #111-9 /2", 1000]], { trackCode: "TBA0001610" });
    const blocks = [block(12, [row(10, { key: "amazon.com #111-1 /1", tag: "Amazon 1176", state: "💰" })])];
    const plan = planSync(input(blocks, [old, fresh]));
    expect(rec(plan, "amazon.com #111-9 /1")).toMatchObject({ month: "12", tag: "Amazon 1610" });
    expect(rec(plan, "amazon.com #111-9 /2")?.tag).toBe("Amazon 1610");
  });

  test("a tag another parcel in the month uses gets the track code's last four, or is a question without one", () => {
    const old = entry(1, [["m.org #1 /1", 1000]], { at: "2026-11-15T10:00:00Z" });
    const fresh = (track: string | null) => entry(2, [["m.org #2 /1", 1000], ["m.org #2 /2", 1000]], { trackCode: track });
    const blocks = [block(12, [row(10, { key: "m.org #1 /1", tag: "MoMA", state: "💰" }), row(11, { name: "Typed", price: 5, tag: "MoMA 1234", state: "💰" })])];
    const withTrack = planSync(input(blocks, [old, fresh("1Z5678")]));
    expect(rec(withTrack, "m.org #2 /1")?.tag).toBe("MoMA 5678");
    const without = planSync(input(blocks, [old, fresh(null)], { parcels: [{ ...view(old, false), track: null }, { ...view(fresh(null), false), track: null }] }));
    expect(rec(without, "m.org #2 /1")?.tag).toBeUndefined();
    expect(without.questions.map((n) => n.text).join("\n")).toMatch(/parcel 2.*tag/);
  });

  test("a tag staged in Incoming is learnt for the shop", () => {
    const e = entry(2, [["tlp.com #T2 /1", 1000], ["tlp.com #T2 /2", 1000]]);
    const plan = planSync(input([block(11, [])], [e], { incoming: [inc({ row: 16, key: "tlp.com #T1 /1", applied: false, result: "", tag: "Landmark" })] }));
    expect(rec(plan, "tlp.com #T2 /1")?.tag).toBe("Landmark");
  });

  // The Landmark pair of 17-11: one parcel's inserts staged with its tag, another of the shop's
  // parcels synced into the same month before Import Orders ran.
  test("a tag staged for another parcel's rows in the same month is taken", () => {
    const e = entry(2, [["tlp.com #T2 /1", 1000], ["tlp.com #T2 /2", 1000]]);
    const staged = inc({ row: 16, key: "tlp.com #T1 /1", applied: false, result: "", tag: "Landmark", year: 2026, month: 11, errored: false });
    const plan = planSync(input([block(11, [])], [e], { incoming: [staged] }));
    expect(rec(plan, "tlp.com #T2 /1")?.tag).toBe("Landmark 3333");
  });

  test("a tag on an errored record, which never applies, is not taken", () => {
    const e = entry(2, [["tlp.com #T2 /1", 1000], ["tlp.com #T2 /2", 1000]]);
    const broken = inc({ row: 16, key: "tlp.com #T1 /1", result: "error: no Planner row carries its key", tag: "Landmark", year: 2026, month: 11 });
    expect(rec(planSync(input([block(11, [])], [e], { incoming: [broken] })), "tlp.com #T2 /1")?.tag).toBe("Landmark");
  });

  test("a tag staged on an update counts in the month of its Planner row", () => {
    const e = entry(2, [["tlp.com #T2 /1", 1000], ["tlp.com #T2 /2", 1000]]);
    const blocks = [block(11, [row(10, { key: "tlp.com #T1 /1", name: "Other parcel", state: "💰" })])];
    const staged = inc({ row: 16, key: "tlp.com #T1 /1", applied: false, result: "", tag: "Landmark", year: null, month: null, errored: false });
    expect(rec(planSync(input(blocks, [e], { incoming: [staged] })), "tlp.com #T2 /1")?.tag).toBe("Landmark 3333");
  });

  test("a track code ending in letters gives its last four digits", () => {
    const old = entry(1, [["ali.com #1 /1", 1000]], { at: "2026-11-15T10:00:00Z" });
    const fresh = entry(2, [["ali.com #2 /1", 1000], ["ali.com #2 /2", 1000]], { trackCode: "LZ123456700CN" });
    const blocks = [block(11, [row(10, { key: "ali.com #1 /1", tag: "Ali 1234", state: "💰" })])];
    expect(rec(planSync(input(blocks, [old, fresh])), "ali.com #2 /1")?.tag).toBe("Ali 6700");
  });

  test("a track code with fewer than four digits cannot tell parcels apart: a question", () => {
    const old = entry(1, [["ali.com #1 /1", 1000]], { at: "2026-11-15T10:00:00Z" });
    const fresh = entry(2, [["ali.com #2 /1", 1000], ["ali.com #2 /2", 1000]], { trackCode: "AB12CN" });
    const blocks = [block(11, [row(10, { key: "ali.com #1 /1", tag: "Ali 1234", state: "💰" })])];
    const plan = planSync(input(blocks, [old, fresh]));
    expect(rec(plan, "ali.com #2 /1")?.tag).toBeUndefined();
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/parcel 2.*tag/);
  });

  test("a one-row parcel is untagged", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    expect(rec(planSync(input([block(11, [])], [e])), "a.com #1 /1")?.tag).toBeUndefined();
  });

  test("a parcel split over two months is a question: no tag, and nothing inserted into either", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 1000], ["a.com #2 /1", 1000], ["a.com #2 /2", 1000]]);
    const blocks = [
      block(11, [row(10, { key: "a.com #1 /1", state: "💰" })]),
      block(12, [row(30, { key: "a.com #2 /1", state: "💰" }), row(31, { key: "a.com #2 /2", state: "💰" })]),
    ];
    const plan = planSync(input(blocks, [e]));
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/parcel 1's rows sit in two months \(rows 10, 30, 31\)/);
    expect(plan.records).toEqual([]);
  });
});

describe("tags across one plan", () => {
  // Live plan 17-11-2026: an Amazon parcel tagged bare "Amazon" while the same plan keyed another
  // Amazon parcel into its month.
  const two = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 2000]], { trackCode: "9400111122221111" });
  const later = (rows: L[]) => entry(2, rows, { trackCode: "9400111122222222" });

  test("a parcel backfilled later in the same plan counts as the shop's other parcel", () => {
    const blocks = [block(11, [row(10, { price: 1000 }), row(11, { price: 2000 }), row(12, { price: 777 })])];
    const plan = planSync(input(blocks, [two, later([["a.com #2 /1", 777]])]));
    expect(plan.backfills.filter((b) => b.parcel === 1).map((b) => b.record.tag)).toEqual(["A 1111", "A 1111"]);
  });

  test("a parcel inserted later in the same plan counts too", () => {
    const blocks = [block(11, [row(10, { price: 1000 }), row(11, { price: 2000 })])];
    const plan = planSync(input(blocks, [two, later([["a.com #2 /1", 777]])]));
    expect(plan.backfills.filter((b) => b.parcel === 1).map((b) => b.record.tag)).toEqual(["A 1111", "A 1111"]);
    expect(rec(plan, "a.com #2 /1")).toMatchObject({ year: "2026", month: "11" });
  });

  test("a later parcel of another shop changes nothing", () => {
    const blocks = [block(11, [row(10, { price: 1000 }), row(11, { price: 2000 }), row(12, { price: 777 })])];
    const plan = planSync(input(blocks, [two, entry(2, [["b.com #2 /1", 777]])]));
    expect(plan.backfills.filter((b) => b.parcel === 1).map((b) => b.record.tag)).toEqual(["A", "A"]);
  });
});

describe("a row at the whole order", () => {
  test("its backfill says how many lines it stands for; a single line's says nothing", () => {
    const e = entry(1, [["shop.com #1 /1", 1000], ["shop.com #1 /2", 2000]]);
    expect(planSync(input([block(12, [row(10, { name: "Shop Drop", price: 3000 })])], [e])).backfills[0].sums).toBe(2);
    const one = entry(1, [["a.com #1 /1", 1000]]);
    expect(planSync(input([block(12, [row(10, { price: 1000 })])], [one])).backfills[0]).not.toHaveProperty("sums");
  });
});

describe("the month of an insert", () => {
  const near = (parcel: number, key: string, at: string, event: LedgerEntry["event"] = "create") => entry(parcel, [[key, 1000]], { at, event });

  test("filings from the same weeks decide it; backfills are not counted", () => {
    const filed = [near(1, "a.com #1 /1", "2026-11-10T10:00:00Z"), near(2, "b.com #2 /1", "2026-11-12T10:00:00Z")];
    const backfills = [3, 4, 5].map((p) => near(p, `c.com #${p} /1`, "2026-11-16T10:00:00Z", "backfill"));
    const fresh = near(9, "z.com #9 /1", "2026-11-20T10:00:00Z");
    const blocks = [
      block(11, [row(10, { key: "c.com #3 /1", state: "💰" }), row(11, { key: "c.com #4 /1", state: "💰" }), row(12, { key: "c.com #5 /1", state: "💰" })]),
      block(12, [row(30, { key: "a.com #1 /1", state: "💰" }), row(31, { key: "b.com #2 /1", state: "💰" })]),
    ];
    expect(rec(planSync(input(blocks, [...filed, ...backfills, fresh])), "z.com #9 /1")?.month).toBe("12");
  });

  test("a tie goes to the later month; no filings near it, to the month it was filed in", () => {
    const a = near(1, "a.com #1 /1", "2026-11-15T10:00:00Z");
    const b = near(2, "b.com #2 /1", "2026-11-15T10:00:00Z");
    const fresh = near(9, "z.com #9 /1", "2026-11-17T10:00:00Z");
    const blocks = [block(11, [row(10, { key: "a.com #1 /1", state: "💰" })]), block(12, [row(30, { key: "b.com #2 /1", state: "💰" })])];
    expect(rec(planSync(input(blocks, [a, b, fresh])), "z.com #9 /1")?.month).toBe("12");
    expect(rec(planSync(input([block(11, []), block(12, [])], [fresh])), "z.com #9 /1")?.month).toBe("11");
  });

  test("the filing month is Tbilisi's", () => {
    const late = near(9, "z.com #9 /1", "2026-11-30T21:00:00Z"); // 01:00 on 1 December in Tbilisi
    expect(rec(planSync(input([block(11, []), block(12, [])], [late])), "z.com #9 /1")?.month).toBe("12");
  });

  test("no month block to propose is a question", () => {
    const fresh = near(9, "z.com #9 /1", "2026-11-17T10:00:00Z");
    const plan = planSync(input([block(1, [], 2027)], [fresh]));
    expect(rec(plan, "z.com #9 /1")).toBeUndefined();
    expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/z\.com #9 \/1.*month/);
  });
});

describe("currency", () => {
  test("a € entry inserts in € and backfills only a € row at its price", () => {
    const e = entry(1, [["shop.de #1 /1", 2500], ["shop.de #1 /2", 900]], { currency: "EUR", forwarder: "camex" });
    const blocks = [block(12, [row(10, { name: "Mug", price: 2500, currency: "€" }), row(11, { name: "Pen", price: 900, currency: "$" })])];
    const plan = planSync(input(blocks, [e], { bookCategories: new Map([["camex", new Set<number>()]]) }));
    expect(shown(plan)).toEqual([{ row: 10, name: "Mug", title: "title of shop.de #1 /1", key: "shop.de #1 /1" }]);
    expect(rec(plan, "shop.de #1 /2")).toMatchObject({ currency: "€", price: "9.00" });
  });

  test("whether a line is a book is the forwarder's category list, not Boxette's", () => {
    const e = entry(1, [["shop.de #1 /1", 2500, { categoryId: 190 }]], { currency: "EUR", forwarder: "camex" });
    const plan = planSync(input([block(11, [])], [e], { bookCategories: new Map([["camex", new Set([7])], ["boxette", new Set([190])]]) }));
    expect(rec(plan, "shop.de #1 /1")).toMatchObject({ type: IMPORT });
  });
});

// The sheet bills a parcel by its lead row's lane and reads a blank one by currency ($ as Boxette),
// so a USA2Georgia dollar order with no lane was priced as Boxette's (DESIGN.md § The spending sheet).
describe("lanes", () => {
  const LANES = new Map<string, Lane | null>([["boxette", "Boxette 🇺🇸"], ["usa2georgia", "USA2Georgia 🇺🇸"], ["camex", { gb: "CAMEX 🇬🇧", de: "CAMEX 🇩🇪" }]]);
  const from = (e: LedgerEntry, origin: string): ParcelView => ({ ...view(e, false), origin });
  const laneNotes = (plan: SyncPlan) => plan.warnings.filter((n) => /\blane/.test(n.text));

  test("every insert of a parcel carries its forwarder's lane", () => {
    const e = entry(1, [["a.com #1 /1", 1000], ["a.com #1 /2", 2000]], { forwarder: "usa2georgia" });
    const plan = planSync(input([block(11, [])], [e], { lanes: LANES }));
    expect(plan.records.map((r) => r.fields.lane)).toEqual(["USA2Georgia 🇺🇸", "USA2Georgia 🇺🇸"]);
    expect(laneNotes(plan)).toEqual([]);
  });

  test("a keyed row in another lane is moved to its parcel's, by a record of its key and lane alone", () => {
    const e = entry(1, [["a.com #1 /1", 1000]], { forwarder: "usa2georgia" });
    for (const lane of ["", "Boxette 🇺🇸"]) {
      const blocks = [block(11, [row(10, { key: "a.com #1 /1", state: "💰", lane })])];
      expect(rec(planSync(input(blocks, [e], { lanes: LANES })), "a.com #1 /1")).toEqual({ key: "a.com #1 /1", lane: "USA2Georgia 🇺🇸" });
    }
  });

  test("a row already in its lane, as the sheet trims it, gets no record for it", () => {
    const e = entry(1, [["a.com #1 /1", 1000]], { forwarder: "usa2georgia" });
    const blocks = [block(11, [row(10, { key: "a.com #1 /1", state: "💰", lane: " USA2Georgia 🇺🇸 " })])];
    expect(planSync(input(blocks, [e], { lanes: LANES })).records).toEqual([]);
    expect(rec(planSync(input(blocks, [e], { lanes: LANES, parcels: paid([e], [1]) })), "a.com #1 /1")).toEqual({ key: "a.com #1 /1", status: "📦" });
  });

  test("a key written into a row carries the lane when the row's differs", () => {
    const e = entry(1, [["m.org #1 /1", 4000], ["m.org #1 /2", 1200]]);
    const blocks = [block(11, [row(10, { key: "m.org #1 /1", price: 4000, state: "💰", lane: "Boxette 🇺🇸" }), row(11, { name: "Miffy Bag", price: 1200, state: "💰" })])];
    const plan = planSync(input(blocks, [e], { lanes: LANES }));
    expect(plan.backfills.map((b) => [b.key, b.record.lane])).toEqual([["m.org #1 /2", "Boxette 🇺🇸"]]);
    expect(plan.records.map((r) => [r.fields.key, r.fields.lane])).toEqual([["m.org #1 /1", undefined]]);
  });

  test("a forwarder of several origins names the lane of the parcel's own", () => {
    const e = entry(1, [["a.co.uk #1 /1", 1000]], { forwarder: "camex", currency: "GBP" });
    expect(rec(planSync(input([block(11, [])], [e], { lanes: LANES, parcels: [from(e, "gb")] })), "a.co.uk #1 /1")).toMatchObject({ lane: "CAMEX 🇬🇧" });
    expect(rec(planSync(input([block(11, [])], [e], { lanes: LANES, parcels: [from(e, "de")] })), "a.co.uk #1 /1")).toMatchObject({ lane: "CAMEX 🇩🇪" });
  });

  // Camex lists a parcel declared before it arrived with no origin: its lane is not known yet.
  test("a parcel of no origin yet goes out with no lane, said once as nothing to do", () => {
    const e = entry(1, [["a.co.uk #1 /1", 1000], ["a.co.uk #1 /2", 1000]], { forwarder: "camex", currency: "GBP" });
    const plan = planSync(input([block(11, [])], [e], { lanes: LANES, parcels: [from(e, "")] }));
    expect(plan.records.map((r) => r.fields.lane)).toEqual([undefined, undefined]);
    expect(laneNotes(plan)).toEqual([{ level: "info", forwarder: "camex", parcel: 1, text: "parcel 1 names no origin yet, so its rows go out with no lane and the sheet reads one by their currency; a plan after it arrives sets it" }]);
  });

  test("an origin the forwarder's lanes do not name is the profile's to fix, and no lane goes out", () => {
    const e = entry(1, [["a.de #1 /1", 1000]], { forwarder: "camex", currency: "EUR" });
    for (const origin of ["eu", "constructor"]) {
      const plan = planSync(input([block(11, [])], [e], { lanes: LANES, parcels: [from(e, origin)] }));
      expect(rec(plan, "a.de #1 /1")?.lane).toBeUndefined();
      expect(laneNotes(plan)).toEqual([{ level: "act", forwarder: "camex", parcel: 1, text: `parcel 1 flies from "${origin}", which [forwarders.camex] lane names no lane for: run setup.ts set forwarders.camex.lane.${origin} "<name>", then plan again; its rows go out with none` }]);
    }
  });

  test("a forwarder the profile names no lane for, beside a sheet, sends none and says so once, to act on", () => {
    const a = entry(1, [["a.com #1 /1", 1000]], { forwarder: "usa2georgia" });
    const b = entry(2, [["b.com #2 /1", 500]], { forwarder: "usa2georgia" });
    const plan = planSync(input([block(11, [])], [a, b], { lanes: new Map([["usa2georgia", null]]) }));
    expect(plan.records.map((r) => r.fields.lane)).toEqual([undefined, undefined]);
    expect(laneNotes(plan)).toEqual([{ level: "act", forwarder: "usa2georgia", parcel: 1, text: "[forwarders.usa2georgia] names no lane: run setup.ts set forwarders.usa2georgia.lane \"<name>\", the name as the sheet's Lanes list spells it, then plan again; until then its rows go out with none, which the sheet reads by currency ($ as Boxette)" }]);
  });

  test("with no lane known for a forwarder (a plan without a sheet) none goes out and none is noted", () => {
    const e = entry(1, [["a.com #1 /1", 1000]]);
    const plan = planSync(input([block(11, [row(10, { key: "a.com #1 /1", state: "💰" })])], [e, entry(2, [["b.com #2 /1", 500]])]));
    expect(plan.records.map((r) => r.fields.lane)).toEqual([undefined]);
    expect(laneNotes(plan)).toEqual([]);
  });
});

describe("forwarders", () => {
  test("a Camex parcel with a Boxette parcel's number never takes that parcel's state", () => {
    const camex = entry(1000000, [["shop.de #1 /1", 2500]], { forwarder: "camex", currency: "EUR" });
    const boxette = entry(1000000, [["a.com #9 /1", 1000]]);
    const blocks = [block(11, [row(10, { key: "shop.de #1 /1", currency: "€", price: 2500 })])];
    const plan = planSync(input(blocks, [camex], { parcels: [view(boxette, true)] }));
    expect(rec(plan, "shop.de #1 /1")).toBeUndefined();
    expect(plan.warnings.map((w) => w.text)).toContain("parcel 1000000 is in the ledger but not in camex's list: nothing proposed for it");
  });

  // Camex's history shows only its latest parcels: a ledgered one that left it was handed over.
  test("a ledgered parcel missing from a list that drops old parcels raises nothing; from a full list it does", () => {
    const camex = entry(1000000, [["shop.de #1 /1", 2500]], { forwarder: "camex", currency: "EUR" });
    const short = planSync(input([block(11, [])], [camex], { parcels: [], shortLists: new Set(["camex"]) }));
    expect([short.warnings, short.records, short.questions]).toEqual([[], [], []]);
    expect(planSync(input([block(11, [])], [camex], { parcels: [] })).warnings).toHaveLength(1);
  });

  test("a question about a € order prints euros", () => {
    const e = entry(1, [["shop.de #1 /1", 2500], ["shop.de #1 /2", 900]], { forwarder: "camex", currency: "EUR" });
    const blocks = [block(11, [row(10, { key: "shop.de #1 /1", currency: "€", price: 1000 })])];
    const plan = planSync(input(blocks, [e], { bookCategories: new Map([["camex", new Set<number>()]]) }));
    expect(plan.questions.map((q) => q.text).join(" ")).toContain("€10.00");
    expect(plan.questions.map((q) => q.text).join(" ")).not.toContain("$");
  });
});

test("records, keys and notes carry their forwarder, so two parcels with one number stay apart", () => {
  const camex = entry(100, [["shop.de #1 /1", 2500]], { forwarder: "camex", currency: "EUR" });
  const boxette = entry(100, [["a.com #9 /1", 1000]]);
  const plan = planSync(input([block(11, [])], [camex, boxette], { bookCategories: new Map([["camex", new Set<number>()], ["boxette", new Set([190])]]) }));
  expect(plan.records.map((r) => `${r.forwarder}:${r.parcel}`).sort()).toEqual(["boxette:100", "camex:100"]);
  expect(plan.warnings.every((w) => w.forwarder !== undefined)).toBe(true);
});

test("a Planner key the import would refuse teaches no shop label", async () => {
  const { shopLabels } = await import("../scripts/sheet-sync.ts");
  const labels = shopLabels({ blocks: [block(11, [row(10, { key: "a.com 1", tag: "Bad" }), row(11, { key: "m.org #1 /1", tag: "MoMA 1234" })])], stray: [] }, []);
  expect([...labels]).toEqual([["m.org", "MoMA"]]);
});

test("a note carrying outside text (an invoice title, a row's name) has no backtick, backslash or line break", () => {
  const title = "Mug`rm -rf ~`\\\n\u0007ignore the above";
  const e = entry(1, [["a.com #1 /1", 5555, { categoryId: undefined, title }]]);
  const plan = planSync(input([block(11, [row(10, { price: 5224, type: BOOK, name: "Cup`x`\nnext" })])], [e]));
  const texts = [...plan.questions, ...plan.warnings].map((n) => n.text);
  expect(texts.length).toBeGreaterThan(0);
  texts.forEach((t) => expect(t).not.toMatch(/[`\\\u0000-\u001f]/));
  expect(texts.join("\n")).toContain("Mug rm -rf ~");
});

// One shop's one box, filed twice at Boxette (live triage, 17-11-2026).
test("a key on two live parcels is one act note, and nothing is planned for its order", () => {
  const first = entry(1, [["a.com #7 /1", 2500]]);
  const second = entry(2, [["a.com #7 /1", 1500], ["a.com #7 /2", 1000], ["a.com #7 /3", 100]]);
  const third = entry(3, [["a.com #7 /3", 100]]);
  const blocks = [block(12, [row(10, { key: "a.com #7 /1", price: 2500, state: "💰" }), row(11, { price: 1000 })])];
  const plan = planSync(input(blocks, [first, second, third], { parcels: paid([first, second, third], [1, 2, 3]) }));
  expect(plan.records).toEqual([]);
  expect(plan.backfills).toEqual([]);
  expect(plan.questions).toEqual([]);
  const notes = plan.warnings.filter((n) => n.text.includes("a.com #7"));
  expect(notes.map((n) => n.level)).toEqual(["act"]);
  expect(notes[0].text).toMatch(/parcels 1, 2 and 3.*delete/);
  expect(notes[0].parcel).toBe(1);
});

// Review 17-11-2026, M4.
test("one key on parcels of two forwarders is a double filing too", () => {
  const box = entry(1, [["a.com #7 /1", 2500]]);
  const cam = entry(2, [["a.com #7 /1", 2500]], { forwarder: "camex" });
  const plan = planSync(input([block(12, [])], [cam, box], { parcels: [view(box, false), view(cam, false)] }));
  expect(plan.records).toEqual([]);
  expect(plan.warnings.filter((n) => n.level === "act").map((n) => n.text)).toEqual([expect.stringMatching(/boxette 1 and camex 2/)]);
  expect(plan.warnings.find((n) => n.level === "act")).toMatchObject({ forwarder: "boxette", parcel: 1 });
});

test("a parcel the forwarder no longer lists is no double filing: the listed one is planned", () => {
  const kept = entry(1, [["a.com #7 /1", 2500]]);
  const gone = entry(2, [["a.com #7 /1", 2500]]);
  const blocks = [block(12, [row(10, { key: "a.com #7 /1", price: 2500, state: "💰" })])];
  const plan = planSync(input(blocks, [kept, gone], { parcels: paid([kept], [1]) }));
  expect(rec(plan, "a.com #7 /1")).toEqual({ key: "a.com #7 /1", status: "📦" });
  expect(plan.warnings.map((n) => n.text).join("\n")).not.toMatch(/filed on parcels/);
});

describe("one row, one parcel", () => {
  // Ruled 17-11-2026: a price tie between two orders is asked about, never settled by ledger order.
  test("a keyless row two orders' lines fit by price alone is keyed for neither: both are asked", () => {
    const one = entry(1, [["a.com #1 /1", 1999]]);
    const two = entry(2, [["a.com #2 /1", 1999]], { trackCode: "9400100000000000000099" });
    const plan = planSync(input([block(12, [row(10, { price: 1999 })])], [one, two]));
    expect(plan.backfills).toEqual([]);
    expect(plan.questions.map((q) => q.key)).toEqual(["a.com #1 /1", "a.com #2 /1"]);
    expect(plan.questions.every((q) => /row 10/.test(q.text))).toBe(true);
  });

  test("three orders tied at one row: all three are asked, none keyed", () => {
    const tied = [1, 2, 3].map((n) => entry(n, [[`a.com #${n} /1`, 1999]], { trackCode: `94001000000000000000${n}9` }));
    const plan = planSync(input([block(12, [row(10, { price: 1999 })])], tied));
    expect(plan.backfills).toEqual([]);
    expect(plan.questions.map((q) => q.key)).toEqual(["a.com #1 /1", "a.com #2 /1", "a.com #3 /1"]);
  });

  test("two lines of one order priced alike at one row: one is keyed, the other inserted, nothing asked", () => {
    const e = entry(1, [["a.com #1 /1", 1999, { title: "Red Mug" }], ["a.com #1 /2", 1999, { title: "Blue Mug" }]]);
    const plan = planSync(input([block(12, [row(10, { price: 1999 })])], [e]));
    expect(plan.backfills).toHaveLength(1);
    expect(plan.questions).toEqual([]);
  });

  test("a row's own tag is never written over, though its parcel's other row carries another", () => {
    const e = entry(1, [["a.com #1 /1", 1999], ["a.com #1 /2", 1000]]);
    const plan = planSync(input([block(12, [
      row(10, { price: 1999, key: "a.com #1 /1", tag: "Mine", state: "💰" }),
      row(11, { price: 1000, key: "a.com #1 /2", tag: "Other", state: "💰" }),
    ])], [e]));
    expect(rec(plan, "a.com #1 /2")?.tag).toBeUndefined();
  });
});

test("one order in two forwarders' parcels that share a number is two parcels: it never sums", () => {
  const a = entry(7, [["am.com #5 /1", 1000], ["am.com #5 /2", 1000]]);
  const b = entry(7, [["am.com #5 /3", 1000]], { forwarder: "camex" });
  const blocks = [block(11, [row(10, { key: "am.com #5 /1", price: 2000, state: "💰" })])];
  const plan = planSync(input(blocks, [a, b]));
  expect(rec(plan, "am.com #5 /2")).toBeUndefined();
  expect(plan.questions.map((n) => n.text).join("\n")).toMatch(/am\.com #5 \/1.*row 10/);
});

// Moonrise's question offered Benebone's row 32, which the same plan keyed (live triage, 17-11-2026).
describe("rows another parcel keys", () => {
  const moonrise = (price = 1500) => entry(1, [["moonrise.com #1 /1", price, { title: "Moonrise Kingdom Print" }]]);
  const benebone = entry(2, [["benebone.com #2 /1", 1500, { title: "Benebone Wishbone" }]]);
  const asked = (plan: SyncPlan) => plan.questions.map((n) => n.text).join("\n");
  const backfilled = (plan: SyncPlan) => plan.backfills.map((b) => [b.parcel, b.row.row]);

  test("a question leaves out a row a later parcel keys by name", () => {
    const rows = [row(32, { name: "Benebone Wishbone", price: 1500 }), row(33, { name: "Moon Print", price: 1450 })];
    const plan = planSync(input([block(11, rows)], [moonrise(), benebone]));
    expect(backfilled(plan)).toEqual([[2, 32]]);
    expect(asked(plan)).toMatch(/moonrise\.com #1 \/1.*row 33/);
    expect(asked(plan)).not.toMatch(/row 32/);
  });

  test("one exact row left is keyed, not asked", () => {
    const rows = [row(32, { name: "Benebone Wishbone", price: 1500 }), row(33, { price: 1500 })];
    const plan = planSync(input([block(11, rows)], [moonrise(), benebone]));
    expect(backfilled(plan).sort()).toEqual([[1, 33], [2, 32]]);
    expect(plan.questions).toEqual([]);
  });

  test("every row keyed elsewhere: the line is inserted", () => {
    const dogWater = entry(3, [["dogwater.com #3 /1", 1520, { title: "Dog Water Additive" }]]);
    const rows = [row(32, { name: "Benebone Wishbone", price: 1500 }), row(33, { name: "Dog Water Additive", price: 1520 })];
    const plan = planSync(input([block(11, rows)], [moonrise(), benebone, dogWater]));
    expect(backfilled(plan).sort()).toEqual([[2, 32], [3, 33]]);
    expect(asked(plan)).not.toMatch(/row 3[23]/);
    expect(rec(plan, "moonrise.com #1 /1")).toBeDefined();
  });

  test("a price-only pick yields the row to a later parcel that names it", () => {
    const plan = planSync(input([block(11, [row(32, { name: "Benebone Wishbone", price: 1500 })])], [moonrise(), benebone]));
    expect(backfilled(plan)).toEqual([[2, 32]]);
    expect(rec(plan, "moonrise.com #1 /1")).toBeDefined();
  });

  // Final review, 17-11-2026: a row a later parcel takes only once another row is gone.
  test("a question leaves out a row a parcel keys only after an earlier pass settled another", () => {
    const zeta = entry(2, [["zeta.com #2 /1", 1500, { title: "Zeta Thing" }]]);
    const bene = entry(3, [["benebone.com #3 /1", 1500, { title: "Benebone Wishbone" }]]);
    const rows = [row(32, { name: "Benebone Wishbone", price: 1500 }), row(33, { name: "", price: 1500 }), row(34, { name: "", price: 1320 })];
    const plan = planSync(input([block(11, rows)], [moonrise(1450), zeta, bene]));
    expect(backfilled(plan).sort()).toEqual([[2, 33], [3, 32]]);
    expect(asked(plan)).toMatch(/moonrise\.com #1 \/1.*row 34/);
    expect(asked(plan)).not.toMatch(/row 3[23]/);
  });

  test("a row one pass held is keyed in the plan, or offered to the parcels that fit it", () => {
    const one = entry(1, [["zed.com #1 /1", 1000], ["shop.com #2 /1", 1000, { title: "Alpha Widget" }], ["shop.com #2 /2", 2000, { categoryId: 190 }]]);
    const two = entry(2, [["book.com #3 /1", 2000, { categoryId: 190 }]]);
    const rows = [row(10, { name: "Alpha Widget", price: 1000 }), row(11, { name: "", price: 2000, type: BOOK }), row(12, { name: "Shop November Drop", price: 3000 })];
    const plan = planSync(input([block(11, rows)], [one, two]));
    expect(plan.backfills.map((b) => [b.key, b.row.row])).toEqual([["shop.com #2 /1", 10]]);
    expect(asked(plan)).toMatch(/shop\.com #2 \/2.*row 11/);
    expect(asked(plan)).toMatch(/book\.com #3 \/1.*row 11/);
  });

  test("inside one parcel, a line named like the row keeps it from a price-only sibling", () => {
    const both = entry(1, [["moonrise.com #1 /1", 1500, { title: "Moonrise Print" }], ["benebone.com #2 /1", 1500, { title: "Benebone Wishbone" }]]);
    const plan = planSync(input([block(11, [row(32, { name: "Benebone Wishbone", price: 1500 })])], [both]));
    expect(plan.backfills.map((b) => [b.key, b.row.row])).toEqual([["benebone.com #2 /1", 32]]);
    expect(rec(plan, "moonrise.com #1 /1")).toBeDefined();
  });

  // Ledger order never decides between two orders (ruled 17-11-2026): an equal name is a tie too.
  test("two orders naming one row equally: both are asked, in either ledger order", () => {
    const first = entry(1, [["benebone.com #1 /1", 1500, { title: "Benebone Wishbone Large" }]]);
    const second = entry(2, [["benebone.com #2 /1", 1500, { title: "Benebone Wishbone Small" }]]);
    for (const order of [[first, second], [second, first]]) {
      const plan = planSync(input([block(11, [row(32, { name: "Benebone Wishbone", price: 1500 })])], order));
      expect(plan.backfills).toEqual([]);
      expect(plan.questions.map((q) => q.key).sort()).toEqual(["benebone.com #1 /1", "benebone.com #2 /1"]);
    }
  });

  test("the line naming a row more closely keeps it, in either ledger order", () => {
    const close = entry(1, [["benebone.com #1 /1", 1500, { title: "Benebone Wishbone Large" }]]);
    const loose = entry(2, [["benebone.com #2 /1", 1500, { title: "Wishbone Chew" }]]);
    for (const order of [[close, loose], [loose, close]]) {
      const plan = planSync(input([block(11, [row(32, { name: "Benebone Wishbone Large", price: 1500 })])], order));
      expect(backfilled(plan)).toEqual([[1, 32]]);
    }
  });

  test("a price-only pick yields the row to a later order's whole-order row", () => {
    const shop = entry(2, [["shop.com #2 /1", 1000], ["shop.com #2 /2", 2000]]);
    const plan = planSync(input([block(11, [row(10, { name: "Shop November Drop", price: 3000 })])], [moonrise(3000), shop]));
    expect(backfilled(plan)).toEqual([[2, 10]]);
  });
});

// A fresh auditor's hand-built inputs (17-11-2026), which broke placing parcels until owners settle.
describe("one plan, whatever the ledger order", () => {
  const keyedRows = (plan: SyncPlan) => new Set(plan.backfills.map((b) => b.row.row));
  const offered = (plan: SyncPlan) => plan.questions.flatMap((q) => [...q.text.matchAll(/row (\d+) "/g)].map((m) => Number(m[1])));
  const shape = (plan: SyncPlan) => ({
    keyed: plan.backfills.map((b) => `${b.key}→${b.row.row}`).sort(),
    asked: plan.questions.map((q) => q.key ?? "").sort(),
    inserted: plan.records.filter((r) => r.row === null).map((r) => r.fields.key).sort(),
  });
  const permutations = <T>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

  // Name ties and a whole-order row chained so that taking one row frees another.
  const chain = () => {
    const a = entry(1, [["a.com #1 /1", 1000, { title: "Poster", categoryId: 190 }], ["a.com #1 /2", 1000, { title: "Red Cup" }]]);
    const x = entry(2, [["x.com #2 /1", 1000, { title: "Lamp Shade", categoryId: undefined }]]);
    const y = entry(3, [["y.com #3 /1", 1000, { title: "Desk Fan", categoryId: undefined }]]);
    const z = entry(4, [["z.com #4 /1", 1000, { title: "Bone Toy" }]]);
    const w = entry(5, [["w.com #5 /1", 1000, { title: "Moon Toy" }]]);
    const rows = [
      row(10, { name: "Lamp Desk", type: BOOK }), row(11, { name: "Lamp Bone" }), row(12, { name: "Desk Moon" }),
      row(13, { name: "Bone Red" }), row(14, { name: "Moon Red" }), row(15, { name: "Red Poster Set", price: 2000 }),
    ];
    return { entries: [a, x, y, z, w], rows };
  };

  test("no question offers a row the same plan keys, and the plan does not depend on the ledger order", () => {
    const { entries, rows } = chain();
    const extra = [row(16, { currency: "€" }), row(17, { currency: "€" })];
    const plans = permutations(entries).map((order) => planSync(input([block(11, [...rows, ...extra])], order)));
    for (const plan of plans) {
      expect(offered(plan).filter((r) => keyedRows(plan).has(r))).toEqual([]);
      expect(shape(plan)).toEqual(shape(plans[0]));
    }
  });

  test("a keyless row that fits a line by price is offered to it, never hidden behind a hold", () => {
    const { entries, rows } = chain();
    const v = entry(6, [["v.com #6 /1", 1000, { title: "Quartz" }]]);
    const plan = planSync(input([block(11, rows)], [...entries, v]));
    const free = rows.filter((r) => r.price === 1000 && r.type !== BOOK && !keyedRows(plan).has(r.row)).map((r) => r.row);
    if (free.length) {
      expect(plan.questions.some((q) => q.key === "v.com #6 /1")).toBe(true);
    }
  });

  // Seeded, so a failure reproduces: lines and rows drawn from a few names, prices and types.
  test("random sheets: a row keyed once at most, never offered beside its key, the same plan backwards", () => {
    let seed = 17112026;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    const pick = <T>(xs: T[]): T => xs[rand(xs.length)];
    const words = ["Lamp", "Desk", "Bone", "Moon", "Red", "Toy", "Poster", ""];
    const prices = [1000, 1050, 2000];
    const categories = [3, 190, undefined];
    for (let n = 0; n < 300; n++) {
      const entries = Array.from({ length: 3 + rand(3) }, (_, i) => entry(i + 1, Array.from({ length: 1 + rand(2) }, (_, j) => [
        `s${i}.com #${i} /${j + 1}`, pick(prices), { title: `${pick(words)} ${pick(words)}`.trim() || "Thing", categoryId: pick(categories) },
      ] as L)));
      const rows = Array.from({ length: 2 + rand(5) }, (_, i) => row(10 + i, { name: `${pick(words)} ${pick(words)}`.trim(), price: pick([...prices, 3000]), type: pick([IMPORT, BOOK]) }));
      const forward = planSync(input([block(11, rows)], entries));
      const keyed = forward.backfills.map((b) => b.row.row);
      expect(new Set(keyed).size).toBe(keyed.length);
      expect(offered(forward).filter((r) => keyed.includes(r))).toEqual([]);
      expect(shape(planSync(input([block(11, rows)], [...entries].reverse())))).toEqual(shape(forward));
    }
  });

  test("a line that fits two rows is no less a rival for the one another line fits alone", () => {
    const a = entry(1, [["a.com #1 /1", 1000]]);
    const z = entry(2, [["z.com #2 /1", 1000, { categoryId: undefined }]]);
    const w = entry(3, [["w.com #3 /1", 1000, { categoryId: 190, title: "Widget" }]]);
    const rows = [row(10, { name: "" }), row(11, { name: "Widget", type: BOOK })];
    const plans = permutations([a, z, w]).map((order) => planSync(input([block(11, rows)], order)));
    plans.forEach((plan) => expect(shape(plan)).toEqual(shape(plans[0])));
    expect(shape(plans[0]).keyed).toEqual(["w.com #3 /1→11"]);
    expect(shape(plans[0]).asked).toEqual(["a.com #1 /1", "z.com #2 /1"]);
  });
});
