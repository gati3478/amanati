// The dashboard page whole, in a stand-in document, with the sheet's part: the months table drawn
// from the fixture Planner read through the add-on's `sheetExtras`, and the sentence in its place
// when no month holds parcel money.

import { describe, expect, test } from "bun:test";
import { tbilisiMonth } from "../../amanati/scripts/calendar.ts";
import { boxetteView, type ListedParcel } from "../../amanati/scripts/boxette-rules.ts";
import { buildDashboard, type DashboardInput } from "../../amanati/scripts/dashboard-data.ts";
import type { LedgerEntry } from "../../amanati/scripts/ledger.ts";
import { mountPage } from "../../amanati/tests/page.ts";
import { sheetExtras } from "../scripts/sheet-dashboard.ts";
import { parsePlanner, type Planner } from "../scripts/sheet-model.ts";

const TRACK = "1Z999AA10000002075";
const HOUR_MS = 3_600_000;
const planner = parsePlanner(await Bun.file(new URL("./fixtures/planner-read.json", import.meta.url)).json());
// The fixture's two months, moved to this month and the next: the export lists the months from its own day on.
const thisMonth = tbilisiMonth(Date.now());
planner.blocks.forEach((b, n) => {
  const m = new Date(Date.UTC(thisMonth.year, thisMonth.month - 1 + n, 1));
  [b.year, b.month] = [m.getUTCFullYear(), m.getUTCMonth() + 1];
});
const parcel = (over: Record<string, unknown>) => boxetteView({
  shipmentId: 1, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE", onlineShop: "store.moma.org", declaredUsd: "120.00", isDeclared: true,
  services: [113, 209], trCode: TRACK, description: "", shipmentTypeId: 3, ...over,
} as ListedParcel);
const moma: LedgerEntry = {
  at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel: 1, event: "create", trackCode: TRACK, currency: "USD", declared: 12000,
  lines: [{ key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 8000, declared: 8000, categoryId: 17 }],
};

// Exported `hoursAgo` before the test runs: the page reads the clock for its age. `planner`: the
// sheet's Planner as read, which the add-on turns into the page's extras.
const exported = ({ planner: read = planner, ...over }: Partial<DashboardInput> & { planner?: Planner } = {}, hoursAgo = 1) => {
  const at = new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  return buildDashboard({
    parcels: [parcel({}), parcel({ shipmentId: 2, onlineShop: "other.example", declaredUsd: "20.00" })], forwarders: [{ id: "boxette", name: "Boxette" }], line: { limitGel: 300, rates: { USD: 2.5 } },
    ledger: new Map([["boxette:1", moma]]), dismissed: [], mail: { at, unfiled: [] }, at, ...over,
    extras: sheetExtras(read, [], { records: [], backfills: [], questions: [], warnings: [] }, over.at ?? at),
  });
};

describe("a fresh export", () => {
  const page = mountPage(exported());

  test("customs, the months and the rules are drawn", () => {
    expect(page.text(".pd-r")).toEqual(["1 parcel pays about 74 ₾ in VAT and fee.", "1 parcel is under the line, at 50.00 ₾."]);
    expect(page.text("#customs-rows li")).toEqual(["MoMA …2075300.00 ₾about 74 ₾ VAT and fee"]);
    expect(page.text("#rules")[0]).toStartWith("A parcel declared at or over 300 ₾ pays 18 % VAT and a 20 ₾ fee. Values are at the export day's NBG rate, 2.5 ₾ per $;");
    expect(page.text("#money-empty")).toEqual([]);
    expect(page.text(".pd-months tbody tr").length).toBe(2);
  });

  test("every mark in the drawn page names a dataset and a column it has", () => {
    const d = exported();
    const columns: Record<string, string[]> = { summary: ["inFlight", "tbilisi", "transit", "abroad", "other", "ordered", "you", "yes", "vatParcels", "vatGel", "charted", "rest", "restMax", "lanes"] };
    for (const [id, set] of Object.entries(d)) {
      columns[id] = Object.keys(set.rows[0] ?? {});
    }

    const marks = [...page.document.querySelectorAll("[data-field]")].map((el) => {
      const source = (el.closest("[data-source]")?.getAttribute("data-source") ?? "").split(" ")[0];
      return `${source}.${el.getAttribute("data-field")}`;
    });
    expect(marks.length).toBeGreaterThan(30);
    expect([...new Set(marks)].filter((m) => !columns[m.split(".")[0]]?.includes(m.split(".")[1]))).toEqual([]);
  });
});

test("no month with parcel money: the table gives way to a sentence", () => {
  const page = mountPage(exported({ planner: { blocks: [], stray: [] } }));
  expect(page.text("#money-empty")).toEqual(["No month from this one on holds parcel money."]);
  expect(page.text("#money-table")).toEqual([]);
});
