// The dashboard page's views, run on rows dashboard-data.ts builds, so the page and its data are
// tested as a pair. The views are pure (rows in, a tree of elements out); what is left untested is
// the dozen lines that turn a tree into elements and the type's own `dash`.

import { describe, expect, test } from "bun:test";
import { boxetteView, type Limits, type ListedParcel } from "../scripts/boxette-rules.ts";
import { buildDashboard, DATASETS, NO_EXTRAS, TODO_KINDS, type DashboardInput, type Extras } from "../scripts/dashboard-data.ts";
import type { LedgerEntry } from "../scripts/ledger-format.ts";
import type { ParcelView } from "../scripts/parcel.ts";
import { all, loadPage, textOf, type Node } from "./page.ts";

const page = loadPage();
const { views, word } = page;
const COLORS = ["c0", "c1", "c2"];

const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const WAREHOUSE = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
const FLYING = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
const TRACK = "1Z999AA10000002075";
const AT = "2026-11-17T18:00:00Z";
const HOUR_MS = 3_600_000;
const LIMITS: Limits = { limitGel: 300, rates: { USD: 2.5, EUR: 2.9 }, insuranceAboveUsd: 300, services: {} };
// What an add-on gives the page (the spending sheet does): a shop's name for its host, and where
// a ledger line is budgeted. The rows below read "MoMA", and the Umbrella "Dec 2026" and "💰".
const EXTRAS: Extras = {
  ...NO_EXTRAS,
  shops: new Map([["store.moma.org", "MoMA"]]),
  where: new Map([["store.moma.org #M1 /1", { month: "2026-12", state: "💰" }]]),
};

const parcel = (over: Partial<ListedParcel> & Record<string, unknown>): ParcelView =>
  boxetteView({
    shipmentId: 1,
    commonStatusCode: EXPECTED,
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
  lines: [
    { key: "store.moma.org #M1 /1", title: "Umbrella", qty: 1, paid: 8000, declared: 8000, categoryId: 17 },
    { key: "store.moma.org #M1 /2", title: "Bag", qty: 2, paid: 4000, declared: 4000, categoryId: 244 },
  ],
};

const data = (over: Partial<DashboardInput> = {}) => {
  const d = buildDashboard({
    parcels: [parcel({})],
    forwarders: [
      { id: "boxette", name: "Boxette" },
      { id: "camex", name: "Camex" },
    ],
    line: LIMITS,
    ledger: new Map([["boxette:1", moma]]),
    dismissed: [],
    mail: { at: AT, unfiled: [] },
    extras: EXTRAS,
    at: AT,
    ...over,
  });
  return Object.fromEntries(DATASETS.map((id) => [id, d[id].rows])) as Record<(typeof DATASETS)[number], Record<string, unknown>[]>;
};
const summaryOf = (d: ReturnType<typeof data>) => views.summary(d.parcels, d.todo, d.flights)[0];
const classed = (tree: Node[], cls: string) =>
  all(tree).filter((n) =>
    String(n.attrs.class ?? "")
      .split(" ")
      .includes(cls),
  );

describe("the page and the data agree on names", () => {
  test("the page declares a loader per dataset and the one calc", () => {
    expect(page.declared.loaders).toEqual([...DATASETS]);
    expect(page.declared.calcs).toEqual(["summary"]);
  });

  // A mark naming a dataset or column the export lacks is silently dead on the page.
  test("every mark in the HTML names a dataset, and a column that dataset has", () => {
    const d = data({ parcels: [parcel({}), parcel({ shipmentId: 2 })], mail: null });
    const columns: Record<string, string[]> = {
      ...Object.fromEntries(DATASETS.map((id) => [id, Object.keys(d[id][0] ?? {})])),
      summary: Object.keys(summaryOf(d)),
    };
    const marks = [...page.html.matchAll(/data-source="([^"]+)"(?: data-field="([^"]+)")?/g)].map((m) => ({
      sources: m[1].split(" "),
      field: m[2],
    }));
    expect(marks.length).toBeGreaterThan(10);
    expect(
      marks.filter((m) => m.sources.some((s) => !(s in columns)) || (m.field !== undefined && !columns[m.sources[0]].includes(m.field))),
    ).toEqual([]);
  });

  test("every drawing the script registers has its element, and every such element a drawing", () => {
    const inHtml = [...new Set([...page.html.matchAll(/data-draw="([\w-]+)"/g)].map((m) => m[1]))].sort();
    expect([...new Set(page.declared.drawings)].sort()).toEqual(inHtml);
  });
});

// A stored order is read again as the search read it, so its subject names it.
const order = (id: string, subject: string) => ({
  order: `brandname.com #${id}`,
  from: "orders@brandname.com",
  fromName: "Brand Name",
  subject: `${subject}, order #${id}`,
  date: "2026-11-12T08:00:00Z",
  account: "gmail",
});
const texts = (nodes: Node[]) => nodes.map((n) => textOf(n));

describe("the verdict", () => {
  const limits = data().limits[0];
  const now = Date.parse(AT) + HOUR_MS;
  const said = (over: Partial<DashboardInput>) => views.lede(summaryOf(data(over)), limits, now);

  test("counts only what the user must do: nothing, one thing, several", () => {
    expect(said({ parcels: [parcel({ declaredUsd: "20.00" })] })).toEqual(["you-none", "no-vat"]);
    expect(said({ parcels: [parcel({ declaredUsd: "20.00", commonStatusCode: READY, isPaid: true })] })).toEqual(["you-one", "no-vat"]);
    expect(
      said({
        parcels: [
          parcel({ declaredUsd: "20.00", commonStatusCode: READY, isPaid: true }),
          parcel({ shipmentId: 2, declaredUsd: "20.00", commonStatusCode: READY, isPaid: true }),
        ],
        ledger: new Map([
          ["boxette:1", moma],
          ["boxette:2", { ...moma, parcel: 2 }],
        ]),
      }),
    ).toEqual(["you-many", "no-vat"]);
  });

  test("then what customs will cost: of several, of the one, none over the line, no parcel at all", () => {
    expect(said({ parcels: [parcel({}), parcel({ shipmentId: 2, declaredUsd: "20.00" })] }).at(-1)).toBe("vat");
    expect(said({}).at(-1)).toBe("vat-only");
    expect(said({ parcels: [] })).toEqual(["you-none", "none"]);
  });

  test("past its freshness the page says only how old its picture is; while the data loads it claims nothing", () => {
    expect(views.lede(summaryOf(data()), limits, Date.parse(AT) + 49 * HOUR_MS)).toEqual(["stale"]);
    expect(views.lede(summaryOf(data()), limits, Date.parse(AT) + 48 * HOUR_MS)).not.toContain("stale");
    expect(views.lede(null, null, now)).toEqual(["you-many", "vat"]);
    expect(views.lede(summaryOf(data()), null, now)).toEqual(["you-many", "vat"]);
  });
});

describe("the two lists", () => {
  test("red is for what is blocked, held at customs or stuck; every other kind is the user's gold; each listed kind has a verb", () => {
    const tone = (kind: string) =>
      (views.todo([{ kind, tier: "you", label: null, text: "t" }], "you", word)[0] as { attrs: Record<string, unknown> }).attrs[
        "data-tone"
      ];
    const listed = TODO_KINDS.filter((k) => k !== "unshipped");
    expect(listed.filter((k) => tone(k) === "bad")).toEqual(["customs", "stuck"]);
    expect(listed.filter((k) => tone(k) !== "bad").map(tone)).toEqual(listed.filter((k) => tone(k) !== "bad").map(() => "warn"));
    expect(listed.filter((k) => word(`verb-${k}`) === `verb-${k}`)).toEqual([]);
  });
});

describe("the strip", () => {
  test("four counts, nearest first: Tbilisi, in transit, abroad, ordered; a zero is quiet, and Tbilisi with a parcel is here", () => {
    const d = data({
      parcels: [
        parcel({ commonStatusCode: READY, isPaid: true }),
        parcel({ shipmentId: 2, commonStatusCode: FLYING }),
        parcel({ shipmentId: 3, commonStatusCode: FLYING }),
        parcel({ shipmentId: 4, commonStatusCode: "COMMON_STATUS_SOMETHING_NEW" }),
      ],
      mail: { at: AT, unfiled: [order("1001", "Shipping soon")] },
    });
    expect(summaryOf(d)).toMatchObject({ inFlight: 4, tbilisi: 1, transit: 2, abroad: 0, other: 1, ordered: 1 });
    const cells = views.strip(summaryOf(d), word);
    expect(texts(cells)).toEqual(["1Tbilisi", "2In transit", "0Abroad", "1Ordered"]);
    expect(cells.map((n) => (n as { attrs: Record<string, unknown> }).attrs.class)).toEqual([
      "pd-cell pd-here",
      "pd-cell",
      "pd-cell pd-zero",
      "pd-cell",
    ]);
    expect(
      all(cells)
        .filter((n) => n.tag === "b")
        .map((n) => n.attrs),
    ).toEqual(
      ["tbilisi", "transit", "abroad", "ordered"].map((field) => ({ "data-source": "summary", "data-field": field, "data-row": "0" })),
    );
    expect((views.strip(summaryOf(data({ parcels: [] })), word)[0] as { attrs: Record<string, unknown> }).attrs.class).toBe(
      "pd-cell pd-zero",
    );
  });
});

describe("the parcels", () => {
  const camex = (p: ParcelView): ParcelView => ({ ...p, forwarder: "camex", currency: "EUR" });
  const flying = (id: number, day: string, over: Record<string, unknown> = {}) =>
    parcel({ shipmentId: id, commonStatusCode: FLYING, declaredUsd: "20.00", commonStatusDate: { date: `${day} 10:00:00` }, ...over });
  const d = data({
    parcels: [
      flying(1, "2026-11-10", { declaredUsd: "120.00" }),
      flying(2, "2026-11-12"),
      camex(flying(3, "2026-11-11", { onlineShop: "shop.de" })),
      parcel({ shipmentId: 4, commonStatusCode: WAREHOUSE, declaredUsd: "20.00", commonStatusDate: { date: "2026-11-15 10:00:00" } }),
      parcel({ shipmentId: 5, declaredUsd: "20.00", trCode: null }),
    ],
    mail: { at: AT, unfiled: [order("1001", "Shipping soon"), order("1002", "Ordered: Art Cards")] },
  });
  const groups = views.parcels(d.parcels, d.lines, d.todo, word);
  const heads = (tree: Node[]) =>
    all(tree)
      .filter((n) => n.tag === "h3")
      .map((n) => textOf(n));

  test("grouped by where they are, nearest first, each group's count from the summary; an empty group is not drawn", () => {
    expect(heads(groups)).toEqual(["In transit · 3", "Abroad, with the forwarder · 2", "Ordered, not shipped · 2"]);
    expect(
      all(groups)
        .filter((n) => n.tag === "h3")
        .map((n) => all(n).find((x) => x.attrs["data-field"])!.attrs["data-field"]),
    ).toEqual(["transit", "abroad", "ordered"]);
    expect(heads(views.parcels([], [], [], word))).toEqual([]);
  });

  test("within a group, a run per forwarder under its name and count", () => {
    expect(classed(groups, "pd-run").map((n) => textOf(n))).toEqual(["Boxette · 2", "Camex · 1", "Boxette · 2"]);
    expect(classed(groups, "pd-run").map((n) => all(n)[1].attrs)).toEqual(
      ["boxette:1", "camex:3", "boxette:4"].map((ref) => ({
        "data-source": "parcels",
        "data-field": "forwarder",
        "data-where": `ref=${ref}`,
      })),
    );
  });

  test("a row: the shop with its tail apart, what is true of it, its day and its value; abroad it also says its stage", () => {
    const rows = classed(groups, "pd-row").map((n) => textOf(n));
    expect(rows).toEqual([
      "MoMA …2075pays about 74 ₾10 Nov300.00 ₾",
      "MoMA …207512 Nov50.00 ₾",
      "shop.de …207511 Nov58.00 ₾",
      "MoMA …2075warehouse since 15 Nov50.00 ₾",
      "MoMAexpected50.00 ₾",
    ]);
    expect(classed(groups, "pd-tail").map((n) => textOf(n))).toEqual([" …2075", " …2075", " …2075", " …2075"]);
    const marked = (field: string) =>
      all(groups)
        .filter((n) => n.attrs["data-field"] === field && n.attrs["data-source"] === "parcels")
        .map((n) => `${textOf(n)}@${n.attrs["data-where"]}`);
    expect(marked("stage")).toEqual(["warehouse@ref=boxette:4", "expected@ref=boxette:5"]);
    expect(marked("since")).toEqual(["10 Nov@ref=boxette:1", "12 Nov@ref=boxette:2", "11 Nov@ref=camex:3", "15 Nov@ref=boxette:4"]);
    expect(marked("vatGel")).toEqual(["74@ref=boxette:1"]);
    expect(marked("declaredGel")).toHaveLength(5);
  });

  test("a parcel with order lines opens onto them and its forwarder's number; one the ledger lacks is a plain row saying so, never an empty disclosure", () => {
    const open = all(groups).filter((n) => n.tag === "details" && String(n.attrs.class).includes("pd-parcel"));
    expect(open).toHaveLength(1);
    expect(
      all(open[0])
        .filter((n) => n.tag === "th")
        .map((n) => textOf(n)),
    ).toEqual(["Item", "Qty", "Paid $", "Budgeted in", "State"]);
    expect(
      all(open[0])
        .filter((n) => n.tag === "tr")
        .slice(1)
        .map((n) =>
          all(n)
            .filter((c) => c.tag === "td")
            .map((c) => textOf(c)),
        ),
    ).toEqual([
      ["Umbrella", "1", "80.00", "Dec 2026", "💰"],
      ["Bag", "2", "40.00", "not budgeted", "—"],
    ]);
    expect(textOf(classed([open[0]], "pd-id"))).toBe("Boxette parcel 1");
    const flat = classed(groups, "pd-flat");
    expect(flat).toHaveLength(4);
    expect(textOf(classed([flat[0]], "pd-id"))).toBe("Filed before the ledger: no order lines on record. Boxette parcel 2");
  });

  test("what is true of a parcel: held, not declared with no value, freight unpaid on arrival, near the line; red only for the hold", () => {
    const flags = (p: ParcelView, ledger = new Map([["boxette:1", moma]])) =>
      classed(views.parcels(data({ parcels: [p], ledger }).parcels, [], [], word), "pd-flag").map(
        (n) => `${textOf(n)}:${n.attrs["data-tone"] ?? ""}`,
      );
    expect(flags(parcel({ commonStatusCode: READY, isPaid: false, isDetainedAtCustoms: true, declaredUsd: "20.00" }))).toEqual([
      "held at customs:bad",
      "freight unpaid:warn",
    ]);
    expect(flags(parcel({ commonStatusCode: READY, isPaid: true, declaredUsd: "20.00" }))).toEqual([]);
    expect(flags(parcel({ isDeclared: false, declaredUsd: null }))).toEqual(["not declared:warn"]);
    expect(flags(parcel({ declaredUsd: "115.00" }))).toEqual(["near the line:"]);
    expect(flags(parcel({}))).toEqual(["pays about 74 ₾:"]);
    expect(
      textOf(
        classed(views.parcels(data({ parcels: [parcel({ isDeclared: false, declaredUsd: null })] }).parcels, [], [], word), "pd-amount"),
      ),
    ).toBe("—");
  });

  test("a stage unknown here is its own group on top, each row under the forwarder's own word for it", () => {
    const odd = data({ parcels: [parcel({ commonStatusCode: "COMMON_STATUS_SOMETHING_NEW" }), flying(2, "2026-11-12")] });
    const tree = views.parcels(odd.parcels, [], [], word);
    expect(heads(tree)).toEqual(["Elsewhere · 1", "In transit · 1"]);
    expect(textOf(classed(tree, "pd-row")[0])).toBe("MoMA …2075pays about 74 ₾something_new300.00 ₾");
  });

  test("orders not shipped are the last group, closed until opened: the order and its mail's day, each marked to its row", () => {
    const ordered = all(groups).filter((n) => n.tag === "details" && String(n.attrs.class).includes("pd-ordered"));
    expect(ordered).toHaveLength(1);
    expect(ordered[0].attrs.open).toBeUndefined();
    expect(
      all(ordered[0])
        .filter((n) => n.tag === "li")
        .map((n) => textOf(n)),
    ).toEqual(["brandname.com #1001not shipped yet (mail of 12 Nov)", "brandname.com #1002not shipped yet (mail of 12 Nov)"]);
    // Four live parcels the ledger lacks come before them in the list.
    expect(
      all(ordered[0])
        .filter((n) => n.attrs["data-field"] === "label")
        .map((n) => n.attrs["data-row"]),
    ).toEqual(["4", "5"]);
  });
});

describe("customs", () => {
  const limits = data().limits[0];

  test("which sentences: who pays and about what, then the parcels under the line and the closest of them", () => {
    const says = (parcels: ParcelView[]) => views.customsSays(summaryOf(data({ parcels })));
    expect(
      says([
        parcel({}),
        parcel({ shipmentId: 2 }),
        parcel({ shipmentId: 3, declaredUsd: "20.00" }),
        parcel({ shipmentId: 4, declaredUsd: "30.00" }),
      ]),
    ).toEqual(["pay-many", "rest-many"]);
    expect(says([parcel({}), parcel({ shipmentId: 3, declaredUsd: "20.00" })])).toEqual(["pay-one", "rest-one"]);
    expect(says([parcel({})])).toEqual(["pay-one"]);
    expect(says([parcel({ declaredUsd: "20.00" }), parcel({ shipmentId: 2, declaredUsd: "30.00" })])).toEqual(["rest-many"]);
    expect(says([parcel({ isDeclared: false, declaredUsd: null })])).toEqual(["none-declared"]);
    expect(views.customsSays(null)).toEqual([]);
    expect(summaryOf(data({ parcels: [parcel({ declaredUsd: "20.00" }), parcel({ shipmentId: 2, declaredUsd: "30.00" })] }))).toMatchObject(
      { rest: 2, restMax: 75 },
    );
  });

  test("a row per parcel at or near the line: one that pays first with its VAT and no meter; then near, then with its group, the higher first", () => {
    const d = data({
      parcels: [
        parcel({ shipmentId: 1, declaredUsd: "60.00", services: [113] }),
        parcel({ shipmentId: 2, declaredUsd: "70.00", trCode: "1Z0000000000001111" }),
        parcel({ shipmentId: 3, onlineShop: "other.example", declaredUsd: "115.00" }),
        parcel({ shipmentId: 4, onlineShop: "third.example", declaredUsd: "200.00" }),
        parcel({ shipmentId: 5, onlineShop: "low.example", declaredUsd: "20.00" }),
      ],
    });
    const rows = views.customs(d.parcels, limits, COLORS, word);
    expect(texts(rows)).toEqual([
      "third.example …2075500.00 ₾about 110 ₾ VAT and fee",
      "other.example …2075287.50 ₾within 5 % under the line: the arrival day's rate decides",
      "MoMA …1111175.00 ₾with MoMA …2075: 325.00 ₾ if they share a flight",
      "MoMA …2075150.00 ₾with MoMA …1111: 325.00 ₾ if they share a flight",
    ]);
    expect(rows.map((n) => classed([n], "pd-meter").length)).toEqual([0, 1, 1, 1]);
  });

  test("the meter: the parcel's share of a scale just past the line, the line ticked, its group's sum behind it in the first series colour", () => {
    const near = views.customs(data({ parcels: [parcel({ declaredUsd: "115.00" })] }).parcels, limits, COLORS, word);
    // 287.50 of a scale that ends at 315 (the line and 5 %); the tick at 300.
    expect(classed(near, "pd-fill")[0].attrs.style).toEqual({ width: "91.27%" });
    expect(classed(near, "pd-tick")[0].attrs.style).toEqual({ left: "95.24%" });
    expect(classed(near, "pd-ghost")).toEqual([]);
    const group = views.customs(
      data({
        parcels: [
          parcel({ declaredUsd: "60.00", services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: "70.00", trCode: "1Z0000000000001111" }),
        ],
      }).parcels,
      limits,
      COLORS,
      word,
    );
    // 175 and 325 of a scale that ends at 341.25.
    expect(classed(group, "pd-fill")[0].attrs.style).toEqual({ width: "51.28%" });
    expect(classed(group, "pd-ghost")[0].attrs.style).toEqual({ width: "95.24%", background: "c0" });
    // A group far past the line: the scale ends at one and a half lines.
    const far = views.customs(
      data({
        parcels: [
          parcel({ declaredUsd: "100.00", services: [113] }),
          parcel({ shipmentId: 2, declaredUsd: "110.00", trCode: "1Z0000000000001111" }),
        ],
      }).parcels,
      limits,
      COLORS,
      word,
    );
    expect(classed(far, "pd-ghost")[0].attrs.style).toEqual({ width: "100%", background: "c0" });
    expect(classed(far, "pd-tick")[0].attrs.style).toEqual({ left: "66.67%" });
  });

  test("nothing at or near the line is no rows; marks name the parcel", () => {
    expect(views.customs(data({ parcels: [parcel({ declaredUsd: "20.00" })] }).parcels, limits, COLORS, word)).toEqual([]);
    expect(views.customs(data().parcels, null, COLORS, word)).toEqual([]);
    const rows = views.customs(data().parcels, limits, COLORS, word);
    expect(
      all(rows)
        .filter((n) => n.attrs["data-field"])
        .map((n) => `${n.attrs["data-source"]}.${n.attrs["data-field"]}@${n.attrs["data-where"]}`),
    ).toEqual(["parcels.label@ref=boxette:1", "parcels.declaredGel@ref=boxette:1", "parcels.vatGel@ref=boxette:1"]);
  });
});

describe("months", () => {
  test("the table's columns are the data's, in the order drawn", () => {
    expect([...page.html.matchAll(/<th[^>]*data-field="(\w+)"/g)].map((m) => m[1])).toEqual([
      "month",
      "total",
      "imports",
      "vat",
      "freight",
      "owed",
    ]);
  });
});

test("the rates read as a sentence's part, each marked to its currency", () => {
  const rows = views.rates(
    [
      { currency: "$", rate: 2.5 },
      { currency: "€", rate: 2.9 },
    ],
    word,
  );
  expect(textOf(rows)).toBe("2.5 ₾ per $, 2.9 ₾ per €");
  expect(all(rows).map((n) => n.attrs["data-where"])).toEqual(["currency=$", "currency=€"]);
});

describe("the page stays inside the type's rules", () => {
  test("the script writes text only through its views and drawings: no innerHTML, no document.write", () => {
    expect(page.html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.html\(/);
  });

  test("it opens with the one-writer line, and names nothing a person could be identified by", () => {
    expect(page.html.startsWith('<meta name="dash-one-writer">')).toBe(true);
    expect(page.html).not.toMatch(/[\w.]+@[\w-]+\.\w+|\bBX\d/);
  });

  test("it uses only the tokens the type guarantees", () => {
    const allowed =
      /^--(color-(fg|fg-muted|bg|panel|border-line|ok|warn|bad)|font-anthropic-(sans|serif)|cds-(font-size-(caption|body|heading|title)|font-weight-medium|gap-(xs|sm|md|lg|xl)|pad-(xs|sm|md|lg|xl)|radius|chart-(muted|status-critical|grid|axis|reference)|text-secondary))$/;
    const used = [...new Set([...page.html.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
    expect(used.filter((t) => !allowed.test(t))).toEqual([]);
  });
});

// The timeline: a lane per flight, every day it draws also printed in it. The rows are the
// export's (flights.ts decides each state); the page only draws them.
describe("the timeline", () => {
  const FLYING_ = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
  const DELIVERED = "COMMON_STATUS_DELIVERED";
  const day = (d: string) => ({ date: `${d} 00:00:00.000000` });
  // Ten landings 4 to 0 days early (sorted -4 -4 -3 -2 -2 -2 -1 -1 0 0): early -4, likely -2, all inside.
  const record = [-4, -4, -3, -2, -2, -2, -1, -1, 0, 0].map((diff, n) =>
    parcel({
      shipmentId: 100 + n,
      commonStatusCode: DELIVERED,
      receiveTcountryExpectedDate: day(`2026-10-${10 + n}`),
      readyForPickupDate: day(`2026-10-${String(10 + n + diff).padStart(2, "0")}`),
    }),
  );
  const flying = (id: number) =>
    parcel({
      shipmentId: id,
      commonStatusCode: FLYING_,
      commonStatusDate: day("2026-11-10"),
      receiveTcountryExpectedDate: day("2026-11-21"),
    });
  const camex = (id: number, since: string | null): ParcelView => ({
    ...parcel({ shipmentId: id, commonStatusCode: FLYING_ }),
    forwarder: "camex",
    since,
  });
  const d = data({
    parcels: [...record, flying(1), flying(2), camex(3, "2026-11-05"), camex(4, null), parcel({ shipmentId: 5 })],
    ledger: new Map([["boxette:1", moma]]),
  });
  const tree = (rows = d.flights, w = word) => views.flights(rows, d.parcels, d.lines, summaryOf(d), COLORS, w);
  const lanesOf = (rows = d.flights) =>
    classed(tree(rows), "pd-lane").map((li) =>
      ["pd-lane-name", "pd-lane-cap", "pd-lane-arrival", "pd-lane-says"].map((c) => textOf(classed([li], c))),
    );

  test("a lane per flight: its forwarder, how many parcels and when it flew; its arrival and what is true of it", () => {
    expect(lanesOf()).toEqual([
      ["Boxette", "2 parcels · flew 10 Nov", "17–21 Nov", "most likely 19 Nov"],
      ["Camex", "1 parcel · flew 5 Nov", "day 12", "no arrival day given"],
      ["Camex", "1 parcel · no flight day", "in transit", "no arrival day given"],
    ]);
  });

  // What is on its way, and when: a lane unfolds onto its parcels, and each onto the items the ledger holds for it.
  test("a lane unfolds onto its parcels, each with its value and its items; one the ledger lacks says so", () => {
    const flights = classed(tree(), "pd-flight");
    expect(flights.map((f) => f.children.map((c) => (c as Exclude<Node, string>).tag))).toEqual([["details"], ["details"], ["details"]]);
    expect(classed([flights[0]], "pd-cargo").map((c) => textOf(c))).toEqual([
      "MoMA …2075300.00 ₾UmbrellaBag × 2",
      "MoMA …2075300.00 ₾Filed before the ledger: no order lines on record.",
    ]);
    // Each item is marked by its line's id, each value by its parcel's ref.
    const marks = all(classed([flights[0]], "pd-items"))
      .filter((n) => n.attrs["data-field"])
      .map((n) => `${n.attrs["data-source"]}.${n.attrs["data-field"]}@${n.attrs["data-where"]}`);
    expect(marks).toEqual(["lines.title@id=boxette:1/1", "lines.title@id=boxette:1/2", "lines.qty@id=boxette:1/2"]);
  });

  test("under the lanes: the parcels not flown yet, and what each forwarder's window rests on, once per forwarder", () => {
    const notes = [
      "1 parcel has not flown yet.",
      "Boxette: 100 % of its last 10 parcels landed inside the window, on or before the day it expected.",
    ];
    expect(texts(classed(tree(), "pd-note"))).toEqual(notes);
    expect(
      classed(classed(tree(), "pd-note"), "pd-note")
        .flatMap((n) => all(n))
        .filter((n) => n.attrs["data-field"] === "forwarder")
        .map((n) => textOf(n)),
    ).toEqual(["Boxette"]);
    expect(texts(classed(tree([d.flights[0], { ...d.flights[0], lane: "boxette||2026-11-12|2026-11-23" }]), "pd-note"))).toEqual(notes);
  });

  test("every state in words; a window's days within a month, across two, or one day", () => {
    const lane = d.flights[0];
    const says = (over: Record<string, unknown>) => lanesOf([{ ...lane, ...over }])[0].slice(2);
    expect([
      says({ state: "ahead" }),
      says({ state: "likely" }),
      says({ state: "due" }),
      says({ state: "due-today" }),
      says({ state: "late", days: 2 }),
      says({ state: "late", days: 1 }),
      says({ state: "ahead", earliest: "2026-11-28", likely: "2026-11-30", expected: "2026-12-02" }),
      says({ state: "due", earliest: "2026-11-21", likely: null, basis: null, inside: null }),
    ]).toEqual([
      ["17–21 Nov", "most likely 19 Nov"],
      ["17–21 Nov", "most likely today"],
      ["17–21 Nov", "due by 21 Nov"],
      ["17–21 Nov", "due today"],
      ["2 days late", "expected 21 Nov"],
      ["1 day late", "expected 21 Nov"],
      ["28 Nov – 2 Dec", "most likely 30 Nov"],
      ["21 Nov", "due by 21 Nov"],
    ]);
  });

  test("the axis: from the day before the first flight to the day after the last expected one, two weeks at least; a label each Monday; today marked", () => {
    // 4 Nov (the day before Camex's flight) to 22 Nov, 19 days: a day sits at the middle of its
    // column, so today (the 17th) is at 13.5 / 19.
    const style = (n: Node) => (n as Exclude<Node, string>).attrs.style;
    const { ticks, today } = views.axis(d.flights, word);
    expect(texts(ticks)).toEqual(["9 Nov", "16 Nov"]);
    expect(ticks.map(style)).toEqual([{ left: "28.95%" }, { left: "65.79%" }]);
    expect(texts(today)).toEqual(["today"]);
    expect(style(today[0])).toEqual({ left: "71.05%" });
    // Two weeks at least: one flight of the 10th expected on the 21st, today the 17th, runs 9 to 22 Nov.
    expect(views.axis([d.flights[0]], word).ticks.map(style)).toEqual([{ left: "3.57%" }, { left: "53.57%" }]);
    // No further back than three weeks before today (27 Oct): a flight older than that starts at the
    // edge, with no take-off drawn, and its day is still printed.
    const old = [{ ...d.flights[0], flew: "2026-10-01" }];
    expect(texts(views.axis(old, word).ticks)[0]).toBe("2 Nov");
    expect(classed(tree(old), "pd-takeoff")).toEqual([]);
    expect(classed(tree(old), "pd-flown").map(style)).toEqual([{ left: "0%", width: "79.63%" }]);
    expect(lanesOf(old)[0][1]).toBe("2 parcels · flew 1 Oct");
    // A bar that starts before the axis is cut at its edge, not shifted: 27 Oct to 21 Nov is 26 days.
    const early = [{ ...d.flights[0], flew: "2026-10-10", earliest: "2026-10-26", expected: "2026-11-20" }];
    expect(classed(tree(early), "pd-window").map(style)).toEqual([{ left: "0%", width: "94.23%" }]);
    const late = [
      { ...d.flights[0], flew: "2026-10-01", earliest: "2026-10-08", likely: null, expected: "2026-10-12", state: "late", days: 36 },
    ];
    expect(classed(tree(late), "pd-late").map(style)).toEqual([{ left: "0%", width: "82.69%", background: "c2" }]);
    // Still to fly: dotted from today to the window (or the lone expected day), so the plane can be followed to its landing.
    const lone = [{ ...d.flights[0], earliest: "2026-11-21", likely: null, basis: null, inside: null, state: "due" }];
    expect(classed(tree(lone), "pd-open").map(style)).toEqual([{ left: "60.71%", width: "28.57%" }]);
    expect(classed(tree([{ ...d.flights[0], today: "2026-11-18" }]), "pd-open")).toEqual([]);
    // A dotted end runs from today where the flight day is known, across the whole track where not.
    expect(classed(tree(), "pd-open").map(style)).toEqual([
      { left: "71.05%", right: "0" },
      { left: "0", right: "0" },
    ]);
    // A label near the right edge stands to its left.
    expect(
      views.axis([{ ...d.flights[0], flew: "2026-11-04", expected: "2026-11-08", today: "2026-11-05" }], word).ticks.map(style),
    ).toEqual([{ left: "46.43%" }, { right: "3.57%" }]);
  });

  test("a lane is drawn in its forwarder's colour by its place in the profile, a third and later muted; a late stretch in the third colour", () => {
    const tracks = (rows: Record<string, unknown>[]) => classed(tree(rows), "pd-track").map((t) => t.attrs.style);
    expect(tracks([0, 1, 2].map((hue) => ({ ...d.flights[0], hue })))).toEqual([
      { color: "c0" },
      { color: "c1" },
      { color: "var(--cds-chart-muted)" },
    ]);
    const late = classed(tree([{ ...d.flights[0], state: "late", days: 2, today: "2026-11-23" }]), "pd-late");
    expect(late.map((m) => (m.attrs.style as Record<string, string>).background)).toEqual(["c2"]);
    expect(classed(tree(), "pd-late")).toEqual([]);
    // Drawn: a window and a likely day only where there is a record; a dotted end where no day is given.
    expect(["pd-window", "pd-likely", "pd-expected", "pd-open"].map((c) => classed(tree(), c).length)).toEqual([1, 1, 1, 2]);
    // A likely day is drawn only while its day is printed; a late lane's window, whose start no longer is, is not drawn.
    const drawn = (state: string) => ["pd-window", "pd-likely"].map((c) => classed(tree([{ ...d.flights[0], state, days: 1 }]), c).length);
    expect(["ahead", "likely", "due", "due-today", "late"].map(drawn)).toEqual([
      [1, 1],
      [1, 1],
      [1, 0],
      [1, 0],
      [0, 0],
    ]);
  });

  // What `build` turns into elements: a phrase inside a phrase once left an array in the tree.
  test("every tree is elements and strings, nothing nested in an array", () => {
    const whole = (n: unknown): boolean =>
      typeof n === "string" || (!Array.isArray(n) && (n as { children: unknown[] }).children.every(whole));
    expect(tree().every(whole)).toBe(true);
    expect(views.next(d.flights[0], word).every(whole)).toBe(true);
  });

  // A mark's class styles a 10 px shape: on the page's own markup it would shrink a section (seen 29-11-2026: `pd-head`).
  test("no class of the drawing is one the page's markup uses", () => {
    const markup = page.html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<script>[\s\S]*<\/script>/, "");
    const used = new Set([...markup.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(" ")));
    const drawn = new Set(
      classed(tree(), "pd-track").flatMap((t) =>
        (t as { children: Node[] }).children.flatMap((c) => String((c as Exclude<Node, string>).attrs.class).split(" ")),
      ),
    );
    expect([...drawn].filter((c) => used.has(c))).toEqual([]);
  });

  test("the drawing is not read out: every day it draws is printed beside it", () => {
    expect(classed(tree(), "pd-track").every((t) => t.attrs["aria-hidden"] === "true")).toBe(true);
  });

  test("the lede names the next flight in, or says it is late; with none expected, no sentence", () => {
    const summary = summaryOf(d);
    const limits = d.limits[0];
    const now = Date.parse(AT);
    // Before the VAT sentence, the lede's last.
    const said = views.lede(summary, limits, now, d.flights[0]);
    expect(said.indexOf("next")).toBe(said.length - 2);
    expect(views.lede(summary, limits, now, d.flights[1])).not.toContain("next");
    expect(views.lede(summary, limits, now, null)).not.toContain("next");
    expect(textOf(views.next(d.flights[0], word))).toBe("Next in Tbilisi: 2 parcels, by 21 Nov.");
    expect(textOf(views.next({ ...d.flights[0], parcels: 1, state: "late", days: 3 }, word))).toBe("Late: 1 parcel, expected 21 Nov.");
    expect(summary.lanes).toBe(3);
  });
});
