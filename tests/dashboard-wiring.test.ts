// The dashboard page whole, in a stand-in document: what its script does with the type's `dash`
// beyond the views (tests/dashboard-page.test.ts) — which sentences show, each single value, the
// states while a source loads or fails, and that nothing is written outside a drawing.

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { boxetteView, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { buildDashboard, NO_EXTRAS, type DashboardInput, type Extras } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { mountPage, PAGE } from "./page.ts";

const TRACK = "1Z999AA10000002075";
const HOUR_MS = 3_600_000;
// What an add-on names a shop: the labels below read "MoMA".
const EXTRAS: Extras = { ...NO_EXTRAS, shops: new Map([["store.moma.org", "MoMA"]]) };
const parcel = (over: Record<string, unknown>) =>
  boxetteView({
    shipmentId: 1,
    commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
    onlineShop: "store.moma.org",
    declaredUsd: "120.00",
    isDeclared: true,
    services: [113, 209],
    trCode: TRACK,
    description: "",
    shipmentTypeId: 3,
    ...over,
  } as ListedParcel);
const moma: LedgerEntry = {
  at: "2026-11-17T10:00:00Z",
  forwarder: "boxette",
  parcel: 1,
  event: "create",
  trackCode: TRACK,
  currency: "USD",
  declared: 12000,
  lines: [{ key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 8000, declared: 8000, categoryId: 17 }],
};

// Exported `hoursAgo` before the test runs: the page reads the clock for its age.
const exported = (over: Partial<DashboardInput> = {}, hoursAgo = 1) => {
  const at = new Date(Date.now() - hoursAgo * HOUR_MS).toISOString();
  return buildDashboard({
    parcels: [parcel({}), parcel({ shipmentId: 2, onlineShop: "other.example", declaredUsd: "20.00" })],
    forwarders: [{ id: "boxette", name: "Boxette" }],
    line: { limitGel: 300, rates: { USD: 2.5 } },
    ledger: new Map([["boxette:1", moma]]),
    dismissed: [],
    mail: { at, unfiled: [] },
    extras: EXTRAS,
    at,
    ...over,
  });
};

const READY = "COMMON_STATUS_READY_FOR_PICKUP";

describe("a fresh export", () => {
  const page = mountPage(exported());

  test("the verdict counts what the user must do; the lede says what waits for a yes; the heading says when", () => {
    expect(page.text(".pd-verdict .pd-v")).toEqual(["Nothing needs you."]);
    expect(page.text(".pd-lede .pd-v")).toEqual(["1 thing waits for your yes."]);
    expect(page.text(".pd-fresh")[0]).toMatch(/^Parcels · \d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} (AM|PM)$/);
  });

  test("to do lists its rows under its count", () => {
    expect(page.text("#todo h2")).toEqual(["To do · 1"]);
    expect(page.text("#todo li")).toEqual(["Waits for your yesIdentifyother.example …2075no order on record"]);
  });

  test("the parcels: their count, the journey, a group per place", () => {
    expect(page.text("#parcels h2")).toEqual(["Parcels · 2"]);
    expect(page.text(".pd-journey li")).toEqual(["0ordered", "2at forwarder", "0in the air", "0in Tbilisi"]);
    expect(page.text("#parcels h3")).toEqual(["At forwarder · 2"]);
  });

  test("a row's mark finds its row by the parcel's ref", () => {
    const where = [...page.document.querySelectorAll('#parcels [data-field="declaredGel"]')].map((el) => el.getAttribute("data-where"));
    expect(where).toEqual(["ref=boxette:1", "ref=boxette:2"]);
  });

  // One-writer: outside a drawing a script may set only class, style and hidden.
  test("outside its drawings the page's text is the HTML's own", async () => {
    const strip = (doc: Document): string => {
      const copy = doc.body.cloneNode(true) as Element;
      copy.querySelectorAll("[data-draw]").forEach((el) => {
        el.textContent = "";
      });
      return (copy.textContent ?? "").replace(/\s+/g, " ");
    };
    // The page as stored, its script never run.
    const stored = new Window().document as unknown as Document;
    stored.body.innerHTML = (await Bun.file(PAGE).text()).replace(/<script>[\s\S]*<\/script>/, "");
    expect(strip(page.document)).toBe(strip(stored));
  });
});

// The Data type turns its whole document by `data-theme` on the root, so the page's switch sets that.
test("the page's own switch between light and dark: a press sets the root's theme and offers the other", () => {
  const page = mountPage(exported());
  const button = page.document.querySelector(".pd-theme") as unknown as { textContent: string; click(): void };
  expect([page.document.documentElement.getAttribute("data-theme"), button.textContent]).toEqual([null, "Dark"]);
  button.click();
  expect([page.document.documentElement.getAttribute("data-theme"), button.textContent]).toEqual(["dark", "Light"]);
});

test("a parcel to pick up: the verdict counts it, its row is the user's move under To do, and it is in Tbilisi", () => {
  const page = mountPage(exported({ parcels: [parcel({ commonStatusCode: READY, isPaid: true, declaredUsd: "20.00" })] }));
  expect(page.text(".pd-verdict .pd-v")).toEqual(["1 thing needs you."]);
  expect(page.text("#todo h2")).toEqual(["To do · 1"]);
  expect(page.text("#todo li")).toEqual(["Your movePick upMoMA …2075"]);
  expect(page.document.querySelector("#todo li .pd-mark")!.getAttribute("data-mark")).toBe("move");
  expect(page.text("#parcels h3")).toEqual(["In Tbilisi · 1"]);
});

test("several things, and more that wait: both counts are the summary's", () => {
  const two = [
    parcel({ commonStatusCode: READY, isPaid: true, declaredUsd: "20.00" }),
    parcel({ shipmentId: 2, commonStatusCode: READY, isPaid: false, declaredUsd: "20.00" }),
    parcel({ shipmentId: 3, declaredUsd: "20.00" }),
    parcel({ shipmentId: 4, declaredUsd: "20.00" }),
  ];
  const page = mountPage(
    exported({
      parcels: two,
      ledger: new Map([
        ["boxette:1", moma],
        ["boxette:2", { ...moma, parcel: 2 }],
      ]),
    }),
  );
  expect(page.text(".pd-verdict .pd-v")).toEqual(["2 things need you."]);
  expect(page.text(".pd-lede .pd-v")[0]).toBe("2 more wait for your yes.");
});

test("nothing waits and nothing is near the line: to do, customs and the band that holds them are gone", () => {
  const page = mountPage(exported({ parcels: [parcel({ declaredUsd: "20.00" })] }));
  expect(page.text(".pd-v")).toEqual(["Nothing needs you."]);
  expect(page.text("#todo, #customs, #pair")).toEqual([]);
});

test("past two days the verdict says only how old the picture is, in whole days", () => {
  const page = mountPage(exported({}, 75));
  expect(page.text(".pd-v")).toEqual([
    "This picture is 3 days old.",
    `It is the picture of ${page.text('[data-draw="stale-day"]')[0]}. Ask for a refresh.`,
  ]);
});

// 21:30 UTC is already the next day in Tbilisi. A fixed time is long past, so the lede is stale and prints the day.
test("the export's day is Tbilisi's, wherever the page is read", () => {
  const at = "2026-10-01T21:30:00Z";
  const page = mountPage(exported({ at, mail: { at, unfiled: [] } }));
  expect(page.text('[data-draw="stale-day"]')).toEqual(["2 Oct"]);
  expect(page.text('[data-draw="exported"]')).toEqual(["2 Oct 2026, 1:30 AM"]);
});

describe("while a source loads or fails", () => {
  test("loading keeps the placeholder and claims nothing", () => {
    const page = mountPage(exported(), { parcels: "loading", todo: "loading" });
    expect(page.text('[data-draw="todo"]')).toEqual(["—"]);
    expect(page.document.querySelector('[data-draw="todo"]')!.classList.contains("dash-skeleton")).toBe(true);
    expect(page.text(".pd-v").join(" ")).not.toContain("Nothing needs you");
    expect(page.text(".pd-verdict .pd-v")).toEqual(["— things need you."]);
  });

  test("a failure says so where the data would be, and the placeholder comes off", () => {
    const page = mountPage(exported(), { parcels: "error" });
    expect(page.text('[data-draw="parcels"]')).toEqual(["Failed to load"]);
    expect(page.document.querySelector('[data-draw="parcels"]')!.classList.contains("dash-skeleton")).toBe(false);
  });
});

// The timeline shows when a parcel is in the air.
describe("the timeline", () => {
  const plus = (n: number) => new Date(Date.now() + 4 * HOUR_MS + n * 86_400_000).toISOString().slice(0, 10);
  const flying = (id: number) =>
    parcel({
      shipmentId: id,
      commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY",
      commonStatusDate: { date: `${plus(-8)} 08:00:00` },
      receiveTcountryExpectedDate: { date: `${plus(3)} 00:00:00.000000` },
    });

  test("a flight in the air: the section and its lane", () => {
    const page = mountPage(exported({ parcels: [flying(1), flying(2), parcel({ shipmentId: 3 })] }));
    expect(page.text("#flights h2")).toEqual(["Flights · 1"]);
    expect(page.text("#flights .pd-lane-cap")).toEqual([`2 parcels · flew ${page.text("#flights .pd-lane-cap")[0]!.split("flew ")[1]}`]);
    // Unfolded: the flight's parcels, each with its value.
    expect(page.text("#flights .pd-cargo")).toEqual(["MoMA …2075300.00 ₾", "MoMA …2075300.00 ₾"]);
  });

  test("none in the air: no section", () => {
    const page = mountPage(exported());
    expect(page.text("#flights h2")).toEqual([]);
  });
});
