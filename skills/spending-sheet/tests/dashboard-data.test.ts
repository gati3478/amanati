// dashboard-data.ts over the sheet's part (sheet-dashboard.ts's `sheetExtras`): the months, a line's
// Planner month and state, shop names from tags, and the to-do rows Incoming and sheet sync raise,
// from the fixture Planner read.

import { describe, expect, test } from "bun:test";
import { boxetteView, type Limits, type ListedParcel } from "../../amanati/scripts/boxette-rules.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import { buildDashboard as whole, DATASETS, leaksIn, type DashboardInput, type Secret } from "../../amanati/scripts/dashboard-data.ts";
import type { LedgerEntry } from "../../amanati/scripts/ledger.ts";
import { sheetExtras } from "../scripts/sheet-dashboard.ts";
import { parsePlanner, type IncomingRecord, type Planner } from "../scripts/sheet-model.ts";
import type { SyncPlan } from "../scripts/sheet-sync.ts";

const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const TRACK = "1Z999AA10000002075";
const LIMITS: Limits = { limitGel: 300, rates: { USD: 2.5 }, insuranceAboveUsd: 300, services: {} };

const planner = parsePlanner(await Bun.file(new URL("./fixtures/planner-read.json", import.meta.url)).json());

// A parcel as Boxette lists it, seen through the seam the dashboard reads.
const parcel = (over: Partial<ListedParcel> & Record<string, unknown>): ParcelView => boxetteView({
  shipmentId: 1, commonStatusCode: EXPECTED, onlineShop: "store.moma.org", declaredUsd: "120.00", isDeclared: true, services: [113, 209],
  trCode: TRACK, description: "", shipmentTypeId: 3, ...over,
} as ListedParcel);

const moma: LedgerEntry = {
  at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel: 1, event: "create", trackCode: TRACK, currency: "USD", declared: 12000,
  lines: [
    { key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 8000, declared: 8000, categoryId: 17 },
    { key: "store.moma.org #M1 /2", title: "Bag", qty: 2, paid: 4000, declared: 4000, categoryId: 244 },
  ],
};

const AT = "2026-11-17T18:00:00Z";

// The sheet's reads and sheet sync's plan, which the add-on turns into the page's extras.
type Over = Partial<DashboardInput> & { planner?: Planner; incoming?: IncomingRecord[]; sync?: SyncPlan };

function input({ planner: read = planner, incoming = [], sync = { records: [], backfills: [], questions: [], warnings: [] }, ...over }: Over = {}): DashboardInput {
  const at = over.at ?? AT;
  return {
    parcels: [parcel({})],
    forwarders: [{ id: "boxette", name: "Boxette" }, { id: "camex", name: "Camex" }],
    line: LIMITS,
    ledger: new Map([["boxette:1", moma]]),
    dismissed: [],
    mail: { at: "2026-11-17T17:00:00Z", unfiled: [] },
    at,
    ...over,
    extras: sheetExtras(read, incoming, sync, at),
  };
}

// Most tests here are about one row's kind, label and words: its tier has tests of its own.
const buildDashboard = (i: DashboardInput): ReturnType<typeof whole> => {
  const d = whole(i);
  return { ...d, todo: { ...d.todo, rows: d.todo.rows.map((r) => ({ kind: r.kind, label: r.label, text: r.text })) } };
};

describe("lines, months and rates", () => {
  test("lines: numbered within their parcel, with the month and state of their Planner row, blank when none", () => {
    const d = buildDashboard(input());
    expect(d.lines.rows).toEqual([
      { id: "boxette:1/1", ref: "boxette:1", title: "Umbrella", qty: 1, paid: 80, month: "2026-12", state: "💰" },
      { id: "boxette:1/2", ref: "boxette:1", title: "Bag", qty: 2, paid: 40, month: null, state: null },
    ]);
  });

  test("months: Σ C × qty of 📦/📖 rows as imports, Σ H, Σ K, their total, and the block's still-owed, in GEL", () => {
    expect(buildDashboard(input()).months.rows).toEqual([
      { month: "2026-11", imports: 324.15, vat: 0, freight: 162.9, total: 487.05, owed: 487.05 },
      { month: "2026-12", imports: 3319.5, vat: 113.36, freight: 57.83, total: 3490.69, owed: 689.87 },
    ]);
  });

  test("only the month of the export, in Tbilisi, and the ones after it", () => {
    expect(buildDashboard(input({ at: "2026-11-30T21:00:00Z" })).months.rows.map((m) => m.month)).toEqual(["2026-12"]);
    expect(buildDashboard(input({ at: "2026-11-17T10:00:00Z" })).months.rows.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
  });

  test("a month with no parcel money is left out", () => {
    const quiet = { ...planner.blocks[1], year: 2027, month: 1, rows: [] };
    expect(buildDashboard(input({ planner: { ...planner, blocks: [...planner.blocks, quiet] } })).months.rows.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
  });
});

describe("what needs the user: status's whole list", () => {
  const order = (id: string, over: Record<string, string> = {}) => ({ order: `brandname.com #${id}`, from: "orders@brandname.com", fromName: "Brand Name", subject: `Jane, your order #${id} shipped`, date: "2026-11-12T08:00:00Z", account: "gmail", ...over });

  test("freight unpaid only for an arrived parcel; held at customs; one todo per thing; info notes are not to-dos", () => {
    const d = buildDashboard(input({
      parcels: [parcel({ isPaid: null }), parcel({ shipmentId: 5, commonStatusCode: READY, isPaid: false, isDetainedAtCustoms: true })],
      ledger: new Map([["boxette:1", moma], ["boxette:5", { ...moma, parcel: 5 }]]),
      incoming: [{ row: 16, key: "tlp.com #T1 /1", applied: false, result: "", tag: "Landmark", year: null, month: null, errored: false, held: false }],
      sync: { records: [], backfills: [], questions: [{ level: "act", parcel: 9, text: "parcel 9's rows sit in two months" }], warnings: [
        { level: "act", parcel: 9, key: "tlp.com #T1 /1", text: "tlp.com #T1 /1: a record is pending in Incoming row 16; run Import Orders first" },
        { level: "info", parcel: 9, key: "x.com #1 /1", text: "x.com #1 /1: weight unknown" },
      ] },
    }));
    expect(d.todo.rows).toEqual([
      { kind: "customs", label: "MoMA …2075", text: "held at customs" },
      { kind: "pay-freight", label: "MoMA …2075", text: "in Tbilisi with freight unpaid" },
      { kind: "answer", label: null, text: "parcel 9's rows sit in two months" },
      { kind: "import", label: "tlp.com #T1 /1", text: "Incoming row 16 waits for Import Orders" },
    ]);
  });

  test("the list comes by tier, what needs the user first; within a tier as status ranks it, then the sheet's, then what is stale", () => {
    const d = buildDashboard(input({
      parcels: [parcel({ shipmentId: 3 }), parcel({ shipmentId: 1, commonStatusCode: READY, isPaid: true })],
      mail: null,
      sync: { records: [], backfills: [], questions: [{ level: "act", text: "which month?" }], warnings: [] },
    }));
    expect(d.todo.rows.map((r) => r.kind)).toEqual(["pick-up", "answer", "ledger-gap", "stale"]);
  });

  test("a record the import held is a Fix record row quoting its reason", () => {
    const d = buildDashboard(input({
      incoming: [{ row: 5, key: "a.com #3 /1", applied: false, result: "pending: no month block for 2027-01", tag: "", year: 2027, month: 1, errored: false, held: true }],
    }));
    expect(d.todo.rows).toEqual([{ kind: "fix-record", label: "a.com #3 /1", text: "Incoming row 5: pending: no month block for 2027-01" }]);
  });

  test("an applied Incoming record is not listed; two open records with one key are one row", () => {
    const record = { row: 3, key: "a.com #3 /1", applied: false, result: "", tag: "", year: null, month: null, errored: false, held: false };
    expect(buildDashboard(input({ incoming: [{ ...record, applied: true }] })).todo.rows).toEqual([]);
    expect(buildDashboard(input({ incoming: [record, { ...record, row: 4 }] })).todo.rows).toEqual([{ kind: "import", label: "a.com #3 /1", text: "Incoming row 3 waits for Import Orders" }]);
  });

  test("a sheet note about no parcel is labelled by its key", () => {
    const d = buildDashboard(input({
      sync: { records: [], backfills: [], questions: [], warnings: [{ level: "act", key: "a.com #1 /1", text: "a.com #1 /1: two rows hold this key" }] },
    }));
    expect(d.todo.rows).toEqual([{ kind: "check", label: "a.com #1 /1", text: "a.com #1 /1: two rows hold this key" }]);
  });

  test("sheet sync's words name a parcel by its label, as the rest of the page does, and lose their backticks", () => {
    const d = buildDashboard(input({
      sync: { records: [], backfills: [], questions: [{ level: "act", forwarder: "boxette", parcel: 1, text: "parcel 1's rows sit in two months; parcel 12 is another; run `sheet.ts plan`" }], warnings: [] },
    }));
    expect(d.todo.rows).toEqual([{ kind: "answer", label: "MoMA …2075", text: "MoMA …2075's rows sit in two months; parcel 12 is another; run sheet.ts plan" }]);
  });

  test("a colon in an order id does not duplicate a pending record", () => {
    const key = "x.com #AB:12 /1";
    const d = buildDashboard(input({
      incoming: [{ row: 3, key, applied: false, result: "", tag: "", year: null, month: null, errored: false, held: false }],
      sync: { records: [], backfills: [], questions: [], warnings: [{ level: "act", parcel: 2, key, text: `${key}: a record is pending in Incoming row 3; run Import Orders first` }] },
    }));
    expect(d.todo.rows.filter((r) => r.label === key)).toHaveLength(1);
  });

  test("a plan with changes to write is one Sync the sheet row", () => {
    const row = { row: 12 } as never;
    const d = buildDashboard(input({
      sync: { records: [{ forwarder: "boxette", parcel: 1, row, fields: { key: "a.com #1 /1", status: "📦" } }], backfills: [{ forwarder: "boxette", parcel: 1, row, title: "t", key: "a.com #1 /2", record: { key: "a.com #1 /2" } }], questions: [], warnings: [] },
    }));
    expect(d.todo.rows).toEqual([{ kind: "sync", label: null, text: "2 changes to write" }]);

    const one = buildDashboard(input({ sync: { records: [{ forwarder: "boxette", parcel: 1, row, fields: { key: "a.com #1 /1", status: "📦" } }], backfills: [], questions: [], warnings: [] } }));
    expect(one.todo.rows).toEqual([{ kind: "sync", label: null, text: "1 change to write" }]);
  });

  // Seen 26-11-2026: "10 things need you", nine of them orders whose newest mail was "Ordered: …" or "Shipping soon: …".
  test("each row carries its tier, and an order not shipped yet waits, last, with its mail's day", () => {
    const d = whole(input({
      parcels: [parcel({ commonStatusCode: READY, isPaid: true })],
      mail: { at: "2026-11-17T17:00:00Z", unfiled: [order("1001", { subject: "Shipping soon: Art Cards" }), order("1002")] },
      sync: { records: [{ forwarder: "boxette", parcel: 1, row: { row: 12 } as never, fields: { key: "a.com #1 /1", status: "📦" } }], backfills: [], questions: [], warnings: [] },
    }));
    expect(d.todo.rows).toEqual([
      { kind: "pick-up", tier: "you", label: "MoMA …2075", text: "ready for pick-up" },
      { kind: "unfiled-mail", tier: "yes", label: "brandname.com #1002", text: "has no parcel (mail of 12 Nov)" },
      { kind: "sync", tier: "yes", label: null, text: "1 change to write" },
      { kind: "unshipped", tier: "wait", label: "brandname.com #1001", text: "not shipped yet (mail of 12 Nov)" },
    ]);
  });
});

// The columns nobody reads are gone (order ids, counts, the per-row line): a new one is added on purpose.
test("each dataset carries exactly its columns", () => {
  const d = whole(input({
    parcels: [parcel({ shipmentId: 3 })], mail: null,
  }));
  const columns = Object.fromEntries(DATASETS.map((id) => [id, Object.keys(d[id].rows[0] ?? {})]));
  expect(Object.keys(d)).toEqual(["parcels", "lines", "months", "todo", "limits", "rates", "flights"]);
  expect(columns).toMatchObject({
    todo: ["kind", "tier", "label", "text"],
    months: ["month", "imports", "vat", "freight", "total", "owed"],
    limits: ["line", "vatPercent", "feeGel", "nearPercent", "exportedAt", "staleHours", "budget"],
    rates: ["currency", "rate"],
  });
});

describe("nothing identifying leaves in the file", () => {
  const SECRETS: Secret[] = [{ kind: "track code", value: TRACK }, { kind: "room code", value: "BX5555" }, { kind: "mailbox login", value: "jane.roe" }];
  const hits = (over: Over) => leaksIn(buildDashboard(input(over)), SECRETS);

  test("a full track code in a sheet tag reaches a label, and is found there without being printed", () => {
    const found = hits({
      parcels: [parcel({ onlineShop: "tagged.example" })],
      incoming: [{ row: 2, key: "tagged.example #T1 /1", applied: true, result: "", tag: `Tagged ${TRACK}`, year: null, month: null, errored: false, held: false }],
    });
    expect(found).toContain("parcels row 1 label: a full track code (…2075)");
    expect(found.join()).not.toContain(TRACK);
  });

  test("in a sheet note: a room code, written either way, and anything shaped like an email address", () => {
    const note = (text: string) => hits({ sync: { records: [], backfills: [], questions: [{ level: "act", text }], warnings: [] } });
    expect(note("ship to room BX5555")).toEqual(["todo row 1 text: a room code"]);
    expect(note("ship to room bx-5555")).toEqual(["todo row 1 text: a room code"]);
    expect(note("write to someone@example.test")).toEqual(["todo row 1 text: an email address"]);
    expect(note("ask Jane Roe")).toEqual(["todo row 1 text: a mailbox login"]);
  });

  test("ordinary text is not refused: a price after an @, the export's own dates, a code too short to tell from text", () => {
    const note = (text: string) => hits({ sync: { records: [], backfills: [], questions: [{ level: "act", text }], warnings: [] } });
    expect(note("2 mugs @4.99 each, see row 2075")).toEqual([]);
    const own = buildDashboard(input({ mail: null }));
    // A short login or code is not looked for: "mail" and "list" are in the export's own words.
    expect(leaksIn(own, [{ kind: "mailbox login", value: "mail" }, { kind: "mailbox login", value: "list" }, { kind: "room code", value: "2026" }, { kind: "track code", value: "2075" }])).toEqual([]);
  });
});
