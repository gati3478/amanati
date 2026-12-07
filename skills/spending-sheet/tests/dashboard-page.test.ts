// The dashboard page's views over the sheet's part: the months it draws, and the to-do rows
// Incoming and sheet sync add to the verdict and the lists, run on rows dashboard-data.ts builds
// with the add-on's `sheetExtras`, from the fixture Planner read.

import { describe, expect, test } from "bun:test";
import { boxetteView, type Limits, type ListedParcel } from "../../amanati/scripts/boxette-rules.ts";
import { buildDashboard, DATASETS, type DashboardInput } from "../../amanati/scripts/dashboard-data.ts";
import type { LedgerEntry } from "../../amanati/scripts/ledger.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import { all, loadPage, textOf, type Node } from "../../amanati/tests/page.ts";
import { sheetExtras } from "../scripts/sheet-dashboard.ts";
import { parsePlanner, type IncomingRecord, type Planner } from "../scripts/sheet-model.ts";
import type { SyncPlan } from "../scripts/sheet-sync.ts";

const page = loadPage();
const { views, word } = page;

const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const TRACK = "1Z999AA10000002075";
const AT = "2026-11-17T18:00:00Z";
const HOUR_MS = 3_600_000;
const LIMITS: Limits = { limitGel: 300, rates: { USD: 2.5, EUR: 2.9 }, insuranceAboveUsd: 300, services: {} };
const planner = parsePlanner(await Bun.file(new URL("./fixtures/planner-read.json", import.meta.url)).json());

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

// The sheet's reads and sheet sync's plan, which the add-on turns into the page's extras.
type Over = Partial<DashboardInput> & { planner?: Planner; incoming?: IncomingRecord[]; sync?: SyncPlan };

const data = ({ planner: read = planner, incoming = [], sync = { records: [], backfills: [], questions: [], warnings: [] }, ...over }: Over = {}) => {
  const at = over.at ?? AT;
  const d = buildDashboard({
    parcels: [parcel({})], forwarders: [{ id: "boxette", name: "Boxette" }, { id: "camex", name: "Camex" }], line: LIMITS, ledger: new Map([["boxette:1", moma]]), dismissed: [], mail: { at: AT, unfiled: [] },
    at, ...over, extras: sheetExtras(read, incoming, sync, at),
  });
  return Object.fromEntries(DATASETS.map((id) => [id, d[id].rows])) as Record<(typeof DATASETS)[number], Record<string, unknown>[]>;
};
const summaryOf = (d: ReturnType<typeof data>) => views.summary(d.parcels, d.todo, d.flights)[0];
const classed = (tree: Node[], cls: string) => all(tree).filter((n) => String(n.attrs.class ?? "").split(" ").includes(cls));

// A stored order is read again as the search read it, so its subject names it.
const order = (id: string, subject: string) => ({ order: `brandname.com #${id}`, from: "orders@brandname.com", fromName: "Brand Name", subject: `${subject}, order #${id}`, date: "2026-11-12T08:00:00Z", account: "gmail" });
const record = (key: string) => ({ row: 3, key, applied: false, result: "", tag: "", year: null, month: null, errored: false, held: false });
const texts = (nodes: Node[]) => nodes.map((n) => textOf(n));

describe("the verdict", () => {
  const limits = data().limits[0];
  const now = Date.parse(AT) + HOUR_MS;
  const said = (over: Over) => views.lede(summaryOf(data(over)), limits, now);

  // Seen 26-11-2026: "10 things need you", nine of them orders not shipped and one the sheet's changes.
  test("what waits for a yes is the next sentence, never the verdict; an order not shipped is in neither", () => {
    const waits = { parcels: [parcel({ declaredUsd: "20.00" })], mail: { at: AT, unfiled: [order("1001", "Shipping soon"), order("1002", "Order shipped")] } };
    expect(summaryOf(data(waits))).toMatchObject({ you: 0, yes: 1, ordered: 1 });
    expect(said(waits)).toEqual(["you-none", "yes-one", "no-vat"]);
    expect(said({ ...waits, incoming: [record("a.com #1 /1")] })).toEqual(["you-none", "yes-many", "no-vat"]);
    const both = { ...waits, parcels: [parcel({ declaredUsd: "20.00", commonStatusCode: READY, isPaid: true })] };
    expect(said(both)).toEqual(["you-one", "more-one", "no-vat"]);
    expect(said({ ...both, incoming: [record("a.com #1 /1")] })).toEqual(["you-one", "more-many", "no-vat"]);
  });
});

describe("the two lists", () => {
  const d = data({
    parcels: [parcel({ commonStatusCode: READY, isPaid: false, isDetainedAtCustoms: true })],
    mail: { at: AT, unfiled: [order("1001", "Shipping soon"), order("1002", "Order shipped")] },
    sync: { records: [], backfills: [], questions: [{ level: "act", text: "which month?" }], warnings: [] },
  });

  test("Needs you: a card a row, its tone's mark, the kind's verb, the label and the fact, marked to their cells by the row's place in the data", () => {
    const rows = views.todo(d.todo, "you", word);
    expect(texts(rows)).toEqual(["At customsMoMA …2075held at customs", "Pay freightMoMA …2075in Tbilisi with freight unpaid", "Answerwhich month?"]);
    expect(rows.map((n) => (n as { attrs: Record<string, unknown> }).attrs)).toEqual([{ class: "pd-card", "data-tone": "bad" }, { class: "pd-card", "data-tone": "warn" }, { class: "pd-card", "data-tone": "warn" }]);
    expect(classed(rows, "pd-ref").map((n) => n.attrs)).toEqual([0, 1].map((row) => ({ class: "pd-ref", "data-source": "todo", "data-field": "label", "data-row": String(row) })));
    expect(classed(rows, "pd-text")[2].attrs).toMatchObject({ "data-field": "text", "data-row": "2" });
  });

  test("Needs your yes: plain rows, each marked by its own place in the data, after the user's", () => {
    const rows = views.todo(d.todo, "yes", word);
    expect(texts(rows)).toEqual(["Filebrandname.com #1002has no parcel (mail of 12 Nov)"]);
    expect((rows[0] as { attrs: Record<string, unknown> }).attrs).toEqual({ class: null, "data-tone": "warn" });
    expect(classed(rows, "pd-ref")[0].attrs).toMatchObject({ "data-row": "3" });
    expect(views.todo(d.todo, "wait", word)).toHaveLength(1);
  });
});

describe("months", () => {
  test("a row per month, the parcels' total second so it never leaves a narrow screen, every figure printed", () => {
    const rows = views.months(data().months);
    expect(rows.map((n) => all(n).filter((c) => c.tag === "td").map((c) => textOf(c)))).toEqual([["Nov 2026", "487.05", "324.15", "0.00", "162.90", "487.05"], ["Dec 2026", "3490.69", "3319.50", "113.36", "57.83", "689.87"]]);
    expect(rows.map((n) => (n as { attrs: Record<string, unknown> }).attrs["data-key"])).toEqual(["2026-11", "2026-12"]);
    expect(textOf(views.months([{ month: "2026-11", imports: 1, vat: 0, freight: 0, total: 1, owed: null }]))).toBe("Nov 20261.001.000.000.00—");
  });
});
