// The dashboard page's views, run on rows dashboard-data.ts builds, so the page and its data are
// tested as a pair. The views are pure (rows in, a tree of elements out); what is left untested is
// the dozen lines that turn a tree into elements and the type's own `dash`.

import { describe, expect, test } from "bun:test";
import { boxetteView, type Limits, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import {
  buildDashboard,
  DATASETS,
  NO_EXTRAS,
  TODO_KINDS,
  type DashboardInput,
  type Extras,
} from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { scene } from "./scenes.ts";
import { all, dataOf, loadPage, textOf, writtenIn, type Data, type Node } from "./page.ts";

const page = loadPage();
const { views, word } = page;

const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const WAREHOUSE = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
const FLYING = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
const TRACK = "1Z999AA10000002075";
const AT = "2026-11-17T18:00:00Z";
const HOUR_MS = 3_600_000;
const LIMITS: Limits = { limitGel: 300, rates: { USD: 2.5, EUR: 2.9 }, insuranceAboveUsd: 300, services: {} };
// What an add-on gives the page: a shop's name for its host, and where
// a ledger line is budgeted. The rows below read "MoMA", and the Umbrella "Dec 2026 💰".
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

const built = (over: Partial<DashboardInput> = {}) =>
  buildDashboard({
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
const data = (over: Partial<DashboardInput> = {}): Data => dataOf(built(over));
const summaryOf = (d: Data) => views.summary(d.parcels, d.todo)[0]!;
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
    const d = built({ parcels: [parcel({}), parcel({ shipmentId: 2 })], mail: null });
    const columns: Record<string, string[]> = {
      ...Object.fromEntries(DATASETS.map((id) => [id, Object.keys(d[id].rows[0] ?? {})])),
      summary: Object.keys(summaryOf(dataOf(d))),
    };
    const marks = [...page.html.matchAll(/data-source="([^"]+)"(?: data-field="([^"]+)")?/g)].map((m) => ({
      sources: m[1]!.split(" "),
      field: m[2],
    }));
    expect(marks.length).toBeGreaterThan(10);
    expect(
      marks.filter((m) => m.sources.some((s) => !(s in columns)) || (m.field !== undefined && !columns[m.sources[0]!]!.includes(m.field))),
    ).toEqual([]);
  });

  test("every drawing the script registers has its element, and every such element a drawing", () => {
    const inHtml = [...new Set([...page.html.matchAll(/data-draw="([\w-]+)"/g)].map((m) => m[1]!))].sort();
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

const NOW = Date.parse(AT) + HOUR_MS;
const attrs = (n: Node): Record<string, unknown> => (n as { attrs: Record<string, unknown> }).attrs;
// Every value's mark: its cell, and the text shown for it.
const marksOf = (tree: Node | Node[], source: string) =>
  all(tree)
    .filter((n) => n.attrs["data-source"] === source)
    .map((n) => `${n.attrs["data-field"]}@${n.attrs["data-where"] ?? n.attrs["data-row"]}=${textOf(n)}`);
const ready = (over: Record<string, unknown> = {}) => parcel({ commonStatusCode: READY, isPaid: true, declaredUsd: "20.00", ...over });

describe("the errand", () => {
  const card = (over: Partial<DashboardInput>) => classed(views.errand(data(over), NOW, word), "pd-errand")[0]!;

  test("names the one thing to do, what else is in the parcel, its shop, and the number a counter asks for", () => {
    const tree = card({ parcels: [ready()] });
    expect(attrs(tree)["data-mark"]).toBe("move");
    expect(tree.children.map((c) => textOf(c))).toEqual(["Pick up Umbrella", "and Bag", "MoMA", "Boxette parcel 1"]);
    expect(all(tree).filter((n) => n.tag === "h1")).toHaveLength(1);
    expect(marksOf(tree, "parcels")).toEqual([
      "name@ref=boxette:1=Umbrella",
      "shop@ref=boxette:1=MoMA",
      "forwarder@ref=boxette:1=Boxette",
      "parcel@ref=boxette:1=1",
    ]);
    expect(marksOf(tree, "lines")).toEqual([expect.stringMatching(/^title@id=.+=Bag$/)]);
  });

  test("a hold with nothing said of what customs asks says whom to ask; one that says it does not", () => {
    const held = { ...parcel({}), heldAtCustoms: true };
    expect(texts(card({ parcels: [held] }).children)).toEqual([
      "Held at customs Umbrella",
      "and Bag",
      "Ask Boxette what customs needs",
      "MoMA",
      "Boxette parcel 1",
    ]);
    const asked = { ...held, customsAsks: { what: ["an invoice"], where: "shop.example/customs" } };
    expect(textOf(card({ parcels: [asked] }))).not.toContain("what customs needs");
    // The same among the other errands, where another comes first.
    const second = { ...parcel({ shipmentId: 2 }), heldAtCustoms: true };
    expect(texts(classed(views.errand(data({ parcels: [asked, second] }), NOW, word), "pd-also")).join()).toContain(
      "Ask Boxette what customs needs",
    );
  });

  test("an errand beside the card names its forwarder, and never twice", () => {
    const first = { ...parcel({ shipmentId: 9 }), heldAtCustoms: true };
    const ledger = new Map([
      ["boxette:1", moma],
      ["boxette:9", { ...moma, parcel: 9, lines: [{ ...moma.lines[0]!, title: "Kettle" }] }],
    ]);
    const also = (over: Partial<ParcelView>) =>
      texts(classed(views.errand(data({ parcels: [first, { ...parcel({}), ...over }], ledger }), NOW, word), "pd-also"));
    expect(also({ stage: "arrived", freightPaid: false })).toEqual(["Pay freight: Umbrella and BagBoxette"]);
    expect(also({ heldAtCustoms: true })).toEqual(["Held at customs: KettleAsk Boxette what customs needs"]);
    const where = "boxette.example/customs";
    expect(also({ customsUnread: { where, why: "HTTP 500" } }).join()).not.toContain("Boxette");
  });

  test("the user's other errands stand beside it, by name; past four the rest are behind a fold", () => {
    const parcels = Array.from({ length: 7 }, (_, n) => ready({ shipmentId: n + 1, onlineShop: `shop${n + 1}.example` }));
    const ledger = new Map(
      parcels.map((p, n) => [`boxette:${p.id}`, { ...moma, parcel: n + 1, lines: [{ ...moma.lines[0]!, title: `Thing ${n + 1}` }] }]),
    );
    const tree = views.errand(data({ parcels, ledger }), NOW, word);
    expect(textOf(classed(tree, "pd-thing"))).toBe("Thing 1");
    expect(texts(classed(tree, "pd-also"))).toEqual([2, 3, 4, 5, 6, 7].map((n) => `Pick up: Thing ${n}Boxette`));
    const fold = classed(tree, "pd-fold");
    expect(texts(fold.flatMap((f) => all(f).filter((n) => n.tag === "summary")))).toEqual(["2 more"]);
    expect(texts(classed(fold, "pd-also"))).toEqual(["Pick up: Thing 6Boxette", "Pick up: Thing 7Boxette"]);
  });

  test("parcels that go by the same words are told apart by their number; one of its own name has none beside it", () => {
    const parcels = [1, 2, 3, 4].map((id) => ready({ shipmentId: id, onlineShop: "ink.example" }));
    const named = (id: number, title: string): [string, LedgerEntry] => [
      `boxette:${id}`,
      { ...moma, parcel: id, lines: [{ ...moma.lines[0]!, title }] },
    ];
    const beside = (ledger: Map<string, LedgerEntry>) => texts(classed(views.errand(data({ parcels, ledger }), NOW, word), "pd-also"));
    expect(beside(new Map([named(1, "T-shirt"), named(2, "T-shirt"), named(3, "T-shirt"), named(4, "Bag")]))).toEqual([
      "Pick up: T-shirtBoxette parcel 2",
      "Pick up: T-shirtBoxette parcel 3",
      "Pick up: BagBoxette",
    ]);
    // Two the ledger lacks go by their shop, so they are twins too.
    expect(beside(new Map([named(1, "T-shirt"), named(2, "Bag")])).filter((t) => t.includes("Parcel from"))).toEqual([
      "Pick up: Parcel from ink.exampleBoxette parcel 3",
      "Pick up: Parcel from ink.exampleBoxette parcel 4",
    ]);
    // Two forwarders may number a parcel alike, with no shop and no order to name either by.
    const alike = [1, 5, 9].map((id) => ready({ shipmentId: id, onlineShop: "" }));
    const twins = [...alike, { ...alike[1]!, forwarder: "camex" } as ParcelView];
    const read = texts(classed(views.errand(data({ parcels: twins, ledger: new Map() }), NOW, word), "pd-also"));
    expect(read.slice(0, 3)).toEqual(["Pick up: Parcel 5Boxette parcel 5", "Pick up: Parcel 9Boxette", "Pick up: Parcel 5Camex parcel 5"]);
    // The same for what waits for a yes: here the two parcels the ledger lacks.
    const waiting = data({ parcels: [5, 6].map((id) => parcel({ shipmentId: id, declaredUsd: "20.00" })), ledger: new Map() });
    expect(texts(all(classed(views.errand(waiting, NOW, word), "pd-waiting")).filter((n) => n.tag === "li"))).toEqual([
      "Say what this is: Parcel from MoMAno order on record · Boxette parcel 5",
      "Say what this is: Parcel from MoMAno order on record · Boxette parcel 6",
    ]);
  });

  // Seen 26-11-2026: "10 things need you", nine of them orders not shipped and one an add-on's changes.
  test("what waits for a yes is one line beside an errand, written out where there is none; an order not shipped is in neither", () => {
    const waits = {
      parcels: [parcel({ declaredUsd: "20.00" })],
      mail: { at: AT, unfiled: [order("1001", "Shipping soon"), order("1002", "Order shipped")] },
    };
    const tree = views.errand(data(waits), NOW, word);
    expect(textOf(classed(tree, "pd-verdict"))).toBe("Only your yes is needed.");
    const asked = (t: Node[]) => texts(all(classed(t, "pd-waiting")).filter((n) => n.tag === "li"));
    const behind = (t: Node[]) => texts(all(t).filter((n) => n.tag === "summary"));
    expect([texts(classed(tree, "pd-also")), behind(tree)]).toEqual([["1 thing waits for your yesAnswer in the chat"], []]);
    expect(asked(tree)).toEqual(["File: Order from brandname.comOrder 1002 · last mail 12 Nov"]);
    expect(textOf(tree)).not.toContain("1001");
    const beside = views.errand(data({ ...waits, parcels: [ready({ declaredUsd: "20.00" })] }), NOW, word);
    expect(behind(beside)).toEqual(["1 thing waits for your yesAnswer in the chat"]);
    expect(asked(beside)).toEqual(asked(tree));
    // Many are written out as a long list is: the first of them, and the rest behind a fold.
    const twelve = Array.from({ length: 12 }, (_, n) => order(String(2000 + n), "Order shipped"));
    expect(behind(views.errand(data({ mail: { at: AT, unfiled: twelve } }), NOW, word))).toEqual(["6 more"]);
  });

  // Seen 31-12-2026: "Only your yes is needed." over "Say what this is".
  test("where a parcel needs naming the page asks for an answer, not a yes, whatever else waits with it", () => {
    const shipped = { at: AT, unfiled: [order("1002", "Order shipped")] };
    const said = (over: Partial<DashboardInput>) => {
      const tree = views.errand(data({ parcels: [parcel({ declaredUsd: "20.00" })], ledger: new Map(), ...over }), NOW, word);
      return [textOf(classed(tree, "pd-verdict")), textOf(classed(tree, "pd-also"))];
    };
    expect(said({})).toEqual(["Only your answer is needed.", "1 thing waits for your answerIn the chat"]);
    expect(said({ mail: shipped })).toEqual(["Only your answer is needed.", "2 wait for your answerIn the chat"]);
    const beside = views.errand(data({ parcels: [ready(), parcel({ shipmentId: 2, declaredUsd: "20.00" })] }), NOW, word);
    expect(texts(all(beside).filter((n) => n.tag === "summary"))).toEqual(["1 thing waits for your answerIn the chat"]);
  });

  test("a parcel the ledger lacks is its shop's, or its number", () => {
    expect(textOf(classed([card({ parcels: [ready()], ledger: new Map() })], "pd-thing"))).toBe("Parcel from MoMA");
    expect(textOf(classed([card({ parcels: [ready({ onlineShop: "" })], ledger: new Map() })], "pd-thing"))).toBe("Parcel 1");
  });

  test("with nothing to do it says so, then what lands next; with nothing at all, that", () => {
    const flying = data({
      parcels: [
        parcel({
          commonStatusCode: FLYING,
          commonStatusDate: { date: "2026-11-10 08:00:00" },
          receiveTcountryExpectedDate: { date: "2026-11-21 00:00:00" },
          declaredUsd: "20.00",
        }),
      ],
    });
    expect(texts(views.errand(flying, NOW, word))).toEqual(["Nothing needs you.Next expected, by 21 NovUmbrella and Bag"]);
    expect(texts(views.errand(data({ parcels: [], ledger: new Map() }), NOW, word))).toEqual([
      "Nothing is on its way.An order shows here once its mail is read.",
    ]);
  });

  test("past its freshness the page says only how old its picture is", () => {
    const d = data({ parcels: [ready()] });
    expect(texts(views.errand(d, Date.parse(AT) + 49 * HOUR_MS, word))).toEqual([
      "This picture is 2 days old.It is the picture of 17 Nov. Ask for a refresh.",
    ]);
    expect(texts(views.errand(d, Date.parse(AT) + 48 * HOUR_MS, word))[0]).toStartWith("Pick up Umbrella");
  });

  test("each kind a row can have has a verb", () => {
    const listed = TODO_KINDS.filter((k) => k !== "unshipped");
    expect(listed.filter((k) => word(`verb-${k}`) === `verb-${k}`)).toEqual([]);
  });
});

describe("the route", () => {
  const d = data({
    parcels: [
      ready(),
      parcel({ shipmentId: 2, commonStatusCode: FLYING, declaredUsd: "20.00" }),
      parcel({ shipmentId: 3, commonStatusCode: FLYING, declaredUsd: "20.00" }),
      parcel({ shipmentId: 4, declaredUsd: "20.00" }),
      parcel({ shipmentId: 5, commonStatusCode: "COMMON_STATUS_SOMETHING_NEW", declaredUsd: "20.00" }),
    ],
    mail: { at: AT, unfiled: [order("1001", "Shipping soon")] },
  });

  test("a station for each place, nearest home first, its count the summary's; one with nothing is quiet and opens nothing", () => {
    const stations = views.route(d, word);
    expect(summaryOf(d)).toMatchObject({ all: 6, tbilisi: 1, air: 2, warehouse: 0, shipped: 1, ordered: 1, other: 1 });
    expect(classed(stations, "pd-go").map((n) => [n.tag, n.attrs["data-to"], textOf(n)])).toEqual([
      ["button", "tbilisi", "1 in Tbilisi"],
      ["button", "air", "2 in the air"],
      ["div", undefined, "0 at the warehouse"],
      ["button", "shipped", "1 shipped"],
      ["button", "ordered", "1 not shipped"],
    ]);
    expect(stations.map((n) => String(attrs(n).class).includes("pd-none"))).toEqual([false, false, true, false, false]);
    expect(marksOf(stations, "summary")).toEqual(["tbilisi@0=1", "air@0=2", "warehouse@0=0", "shipped@0=1", "ordered@0=1"]);
  });

  test("one box for each thing there, what is held first, then the user's own moves; past 21 a count of the rest", () => {
    const tiles = (station: string, from: Data) =>
      classed([views.route(from, word).find((n) => attrs(n)["data-station"] === station)!], "pd-tile");
    const marked = [null, "yes", "move", "blocked"].map((mark, n) => ({ ...d.parcels[0]!, station: "tbilisi", ref: `boxette:${n}`, mark }));
    expect(tiles("tbilisi", { ...d, parcels: marked }).map((t) => t.attrs["data-mark"])).toEqual(["blocked", "move", null, null]);
    const many = data({
      parcels: Array.from({ length: 25 }, (_, n) => parcel({ shipmentId: n + 1, declaredUsd: "20.00" })),
      ledger: new Map(),
    });
    expect(tiles("shipped", many)).toHaveLength(21);
    expect(textOf(classed([views.route(many, word)[3]!], "pd-tiles"))).toBe("+4");
  });
});

// The air: every day it draws also printed in it. The rows are the export's (flights.ts decides
// each state); the page only draws them.
describe("the air", () => {
  const day = (d: string) => ({ date: `${d} 00:00:00.000000` });
  // Ten landings 4 to 0 days early (sorted -4 -4 -3 -2 -2 -2 -1 -1 0 0): early -4, likely -2, all inside.
  const landed = (n: number, diff: number) =>
    parcel({
      shipmentId: 100 + n,
      commonStatusCode: "COMMON_STATUS_DELIVERED",
      receiveTcountryExpectedDate: day(`2026-10-${10 + n}`),
      readyForPickupDate: day(`2026-10-${String(10 + n + diff).padStart(2, "0")}`),
    });
  const record = [-4, -4, -3, -2, -2, -2, -1, -1, 0, 0].map((diff, n) => landed(n, diff));
  const flying = (id: number) =>
    parcel({
      shipmentId: id,
      commonStatusCode: FLYING,
      commonStatusDate: day("2026-11-10"),
      receiveTcountryExpectedDate: day("2026-11-21"),
    });
  const camex = (id: number, since: string | null): ParcelView => ({
    ...parcel({ shipmentId: id, commonStatusCode: FLYING }),
    forwarder: "camex",
    since,
  });
  const d = data({ parcels: [...record, flying(1), flying(2), camex(3, "2026-11-05"), camex(4, null), parcel({ shipmentId: 5 })] });
  const [boxette, ,] = d.flights as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  const draw = (...flights: Record<string, unknown>[]) => [views.air({ ...d, flights }, word)];
  const said = (over: Record<string, unknown>) =>
    textOf((classed(draw({ ...boxette, ...over }), "pd-lane-text")[0]!.children as Node[])[1]!);
  const placed = (tree: Node[], name: string) => classed(tree, name).map((n) => n.attrs.style);

  test("a lane for each flight: its forwarder and when it flew, and the days it may land on, each marked to its lane", () => {
    const lanes = classed(draw(...d.flights), "pd-lane-text");
    expect(lanes.map((n) => n.children.map((c) => textOf(c)))).toEqual([
      ["Boxette, flew 10 Nov", "17–21 Nov, likely 19 Nov"],
      ["Camex, flew 5 Nov", "no landing day given"],
      ["Camex", "no landing day given"],
    ]);
    expect(marksOf(lanes[0]!, "flights")).toEqual(
      ["forwarder=Boxette", "flew=10 Nov", "earliest=17", "expected=21 Nov", "likely=19 Nov"].map((m) =>
        m.replace("=", "@lane=boxette||2026-11-10|2026-11-21="),
      ),
    );
  });

  // A phone hides `pd-flew` (tests/dashboard-browser.test.ts).
  test("a phone is told the day a flight flew where its forwarder has another in the air, or no landing day is given", () => {
    const hidden = (...flights: Record<string, unknown>[]) =>
      classed(draw(...flights), "pd-lane").map((n) => classed([n], "pd-flew").length);
    const [first, second] = d.flights as [Record<string, unknown>, Record<string, unknown>];
    expect(hidden(first, second)).toEqual([1, 0]);
    expect(hidden(first, { ...first, lane: "later", flew: "2026-11-12" }, second)).toEqual([0, 0, 0]);
  });

  test("a lane's words break after a comma, never before a day", () => {
    const [lane] = classed(draw(boxette), "pd-lane-text");
    expect(writtenIn(lane!)).toBe("Boxette, flew\u00a010 Nov17–21 Nov, likely\u00a019 Nov");
    expect(writtenIn(classed(draw({ ...boxette, state: "late" }), "pd-lane-text"))).toEndWith("late, expected\u00a021 Nov");
    expect(writtenIn(classed(draw({ ...boxette, ahead: true }), "pd-lane-text"))).toStartWith("Boxette, flies\u00a010 Nov");
    const [across] = classed(
      draw({ ...boxette, state: "ahead", earliest: "2026-11-28", likely: "2026-11-30", expected: "2026-12-02" }),
      "pd-lane-text",
    );
    expect(writtenIn(across!)).toEndWith("28 Nov\u00a0–\u00a02 Dec, likely\u00a030 Nov");
  });

  // The page may be read a day after it was written: it names the day, never "today".
  test("every state in words", () => {
    expect([
      said({ state: "ahead" }),
      said({ state: "likely" }),
      said({ state: "due" }),
      said({ state: "due-today" }),
      said({ state: "late", days: 2 }),
      said({ state: "late", days: 1 }),
      said({ state: "ahead", earliest: "2026-11-28", likely: "2026-11-30", expected: "2026-12-02" }),
    ]).toEqual([
      "17–21 Nov, likely 19 Nov",
      "17–21 Nov, likely 19 Nov",
      "by 21 Nov",
      "due 21 Nov",
      "late, expected 21 Nov",
      "late, expected 21 Nov",
      "28 Nov – 2 Dec, likely 30 Nov",
    ]);
  });

  // Two weeks across at least: a day is a fourteenth of the lane, the right edge is Tbilisi, today the 17th.
  test("a plane stands as many days from Tbilisi as its likely day is away, in the band of the days it may land on, its trail as long as it has flown", () => {
    const tree = draw(boxette);
    expect(placed(tree, "pd-plane")).toEqual([{ left: "85.71%" }]); // the 19th, 2 days away
    expect(placed(tree, "pd-band")).toEqual([{ left: "71.43%", width: "28.57%" }]); // the 21st to the 17th
    expect(placed(tree, "pd-trail")).toEqual([{ left: "35.71%", width: "50%" }]); // 7 days flown
    expect(placed(tree, "pd-togo")).toEqual([{ left: "85.71%", width: "14.29%" }]);
    expect(placed(tree, "pd-week")).toEqual([{ left: "50%" }]);
    // Each week's label stands where its mark does: 23 days across, and 7, 14 and 21 away.
    const long = draw({ ...boxette, flew: "2026-10-28" });
    const labels = all(classed(long, "pd-scale")).filter((n) => n.attrs.style);
    expect(labels.map((n) => [textOf(n), n.attrs.style])).toEqual([
      ["1 week", { left: "69.57%" }],
      ["2 weeks", { left: "39.13%" }],
      ["3 weeks", { left: "8.7%" }],
    ]);
    expect(placed(long, "pd-week")).toEqual(labels.map((n) => n.attrs.style));
    // With no record there is no likely day and no band: the plane stands at the expected day.
    const lone = draw({ ...boxette, earliest: "2026-11-21", likely: null, basis: null, inside: null, state: "due" });
    expect(placed(lone, "pd-plane")).toEqual([{ left: "71.43%" }]);
    expect(placed(lone, "pd-band")).toEqual([]);
  });

  test("past its likely day a plane stands at the last day it may land, and no day gone by is said to be one it may land on", () => {
    const due = { ...boxette, state: "due", today: "2026-11-20", lastDayOnly: true };
    expect(placed(draw(due), "pd-plane")).toEqual([{ left: "92.86%" }]); // the 21st, a day away
    expect(placed(draw(due), "pd-togo")).toEqual([{ left: "92.86%", width: "7.14%" }]);
    expect(placed(draw({ ...due, state: "due-today", today: "2026-11-21" }), "pd-plane")).toEqual([{ left: "100%" }]);

    const at = (flight: Record<string, unknown>) => ({ ...d, flights: [flight] });
    expect(textOf(views.next(at(due), word)!)).toStartWith("Next expected, by 21 Nov");
    // The window has begun, its likely day has not come.
    const begun = { ...boxette, today: "2026-11-18", lastDayOnly: true };
    expect(said({ today: "2026-11-18", lastDayOnly: true })).toBe("by 21 Nov, likely 19 Nov");
    expect(textOf(classed(draw(begun), "pd-sr"))).toBe("Boxette: 2 parcels, flew 10 Nov. Lands by 21 Nov, likely 19 Nov.");
    // One likely today lands before one that may take days yet.
    const today = { ...due, lane: "today", state: "likely", likely: "2026-11-20", expected: "2026-11-22" };
    expect(textOf(views.next({ ...d, flights: [due, today] }, word)!)).toStartWith("Next expected, by 22 Nov");
  });

  test("a flight with no likely day is said to land by its last day at the top, on its lane and in its row alike", () => {
    const late = [-4, -4, 2, 2, 2, 2, 2, 2, 2, 2].map((diff, n) => landed(n, diff)); // two in ten early, the rest late
    const then = data({ parcels: [...late, flying(1)], at: "2026-11-16T10:00:00Z" });
    const [flight] = then.flights;
    expect([flight!.state, flight!.likely]).toEqual(["due", null]);
    expect(textOf(views.next(then, word)!)).toStartWith("Next expected, by 21 Nov");
    expect(textOf(classed([views.air(then, word)], "pd-lane-text"))).toContain("by 21 Nov");
    expect(textOf(views.list("air", then, word))).toContain("lands by 21 Nov");
  });

  test("a window whose likely day is its last says both, until its first day has passed", () => {
    const lane = (over: Record<string, unknown>) => {
      const drawn = [views.air({ ...d, flights: [{ ...boxette, state: "ahead", likely: "2026-11-21", ...over }] }, word)];
      return [textOf(classed(drawn, "pd-lane-text")), textOf(classed(drawn, "pd-sr"))];
    };
    expect(lane({ today: "2026-11-15" })).toEqual([
      "Boxette, flew 10 Nov17–21 Nov, likely 21 Nov",
      "Boxette: 2 parcels, flew 10 Nov. Lands 17–21 Nov, likely 21 Nov.",
    ]);
    expect(lane({ today: "2026-11-18", lastDayOnly: true })).toEqual([
      "Boxette, flew 10 Novby 21 Nov",
      "Boxette: 2 parcels, flew 10 Nov. Lands by 21 Nov.",
    ]);
  });

  test("a flight that has not left says the day it flies, on its lane, to a screen reader and in its row", () => {
    const then = data({ parcels: [flying(1), camex(3, "2026-11-10")], at: "2026-11-08T10:00:00Z" });
    const lanes = [views.air(then, word)];
    expect(texts(classed(lanes, "pd-lane-text"))).toEqual(["Boxette, flies 10 Novby 21 Nov", "Camex, flies 10 Novno landing day given"]);
    expect(texts(classed(lanes, "pd-sr"))).toEqual([
      "Boxette: 1 parcel, flies 10 Nov. Lands by 21 Nov.",
      "Camex: 1 parcel, flies 10 Nov. No landing day given.",
    ]);
    expect(textOf(views.list("air", then, word))).toContain("Camex · flies 10 Nov");
    expect(textOf([views.air(then, word), ...views.list("air", then, word)])).not.toContain("flew");
  });

  test("a forwarder whose parcels all land on the day it expects says that day once", () => {
    const then = data({ parcels: [...Array.from({ length: 10 }, (_, n) => landed(n, 0)), flying(1)], at: "2026-11-16T10:00:00Z" });
    expect(then.flights[0]).toMatchObject({ likely: "2026-11-21", earliest: "2026-11-21" });
    expect(textOf(classed([views.air(then, word)], "pd-lane-text"))).toBe("Boxette, flew 10 Novby 21 Nov");
    expect(textOf(classed([views.air(then, word)], "pd-sr"))).toBe("Boxette: 1 parcel, flew 10 Nov. Lands by 21 Nov.");
    expect(textOf(views.next(then, word)!)).toStartWith("Next expected, by 21 Nov");
    expect(textOf(views.list("air", then, word))).toContain("lands by 21 Nov");
  });

  // The days of a row are the parcels' own data, so it needs no flight beside it to say none gone by.
  test("a parcel's row says the days its lane does, before its window, within it, and with no window at all", () => {
    const rowAt = (at: string, id = 1) => {
      const then = data({ parcels: [...record, flying(1), camex(3, "2026-11-05")], at });
      const parcels = then.parcels.filter((p) => p.parcel === id);
      return textOf(views.list("air", { ...then, flights: [], parcels }, word)[0]!);
    };
    expect(rowAt("2026-11-16T10:00:00Z")).toContain("lands 17–21 Nov");
    expect(rowAt("2026-11-17T10:00:00Z")).toContain("lands 17–21 Nov");
    expect(rowAt("2026-11-18T10:00:00Z")).toContain("lands by 21 Nov");
    expect(rowAt("2026-11-22T10:00:00Z")).toContain("late, expected 21 Nov");
    const unrecorded = data({ parcels: [flying(1)] });
    expect(textOf(views.list("air", { ...unrecorded, flights: [] }, word)[0]!)).toContain("lands by 21 Nov");
  });

  test("next to land: flights said to land by the same day are both named, whatever day their windows began", () => {
    const begun = { ...boxette, state: "due", today: "2026-11-20", lastDayOnly: true }; // 17–21, its first days gone
    const other = { ...begun, lane: "other", earliest: "2026-11-21", likely: null };
    const aboard = (lane: unknown, n: number) => ({ ...d.parcels[0]!, ref: `x:${n}`, lane, name: `Thing ${n}`, others: 0 });
    const parcels = [aboard(boxette.lane, 1), aboard("other", 2)];
    const said = (flights: Record<string, unknown>[]) => textOf(views.next({ ...d, parcels, flights }, word)!);
    expect(said([begun, other])).toBe("Next expected, by 21 NovThing 1Thing 2");
    // The one likely sooner is named first, whatever the data's order and however many the other carries.
    const likely = { ...begun, lane: "likely", state: "likely", likely: "2026-11-20" };
    const crowd = [aboard("other", 1), aboard("other", 2), aboard("other", 3), aboard("likely", 4)];
    expect(textOf(views.next({ ...d, parcels: crowd, flights: [other, likely] }, word)!)).toBe(
      "Next expected, by 21 NovThing 4Thing 1Thing 21 more",
    );
    // Before its window begins the two are said apart, so only the sooner is next.
    expect(
      said([
        { ...boxette, today: "2026-11-16" },
        { ...other, today: "2026-11-16", lastDayOnly: true },
      ]),
    ).toBe("Next expected, 17–21 NovThing 1");
  });

  test("the air is as many days across as the longest flight, from two weeks to four", () => {
    expect(views.reach([boxette])).toBe(14);
    expect(views.reach([{ ...boxette, flew: "2026-10-30" }])).toBe(21); // 18 flown, 2 to go, and one
    expect(views.reach([{ ...boxette, flew: "2026-09-01" }])).toBe(28);
    // Past its likely day it is the last day it may land that the air has to hold: 15 flown, 5 to go, and one.
    expect(views.reach([{ ...boxette, flew: "2026-11-05", today: "2026-11-20", expected: "2026-11-25" }])).toBe(21);
    expect(textOf(classed(draw({ ...boxette, flew: "2026-10-28" }), "pd-scale"))).toBe("1 week2 weeks3 weeksTbilisi");
    // A trail longer than the air is cut at its far edge.
    expect(placed(draw({ ...boxette, flew: "2026-09-01" }), "pd-trail")).toEqual([{ left: "0%", width: "92.86%" }]);
  });

  test("late: the plane is held at Tbilisi in a broken circle, the days past the expected one drawn in ink, and no band", () => {
    const late = draw({ ...boxette, state: "late", days: 2, today: "2026-11-23" });
    expect(placed(late, "pd-plane")).toEqual([{ left: "100%" }]);
    expect(placed(late, "pd-over")).toEqual([{ left: "85.71%", width: "14.29%" }]);
    expect(["pd-late", "pd-band", "pd-togo"].map((c) => classed(late, c).length)).toEqual([1, 0, 0]);
    expect(["pd-late", "pd-over"].map((c) => classed(draw(boxette), c).length)).toEqual([0, 0]);
  });

  test("no day given: a hollow plane on dots alone, as far in as it has flown", () => {
    const tree = draw(...d.flights.slice(1));
    expect(classed(tree, "pd-unknown")).toHaveLength(2);
    expect(["pd-trail", "pd-band"].map((c) => classed(tree, c).length)).toEqual([0, 0]);
    expect(placed(tree, "pd-plane")).toEqual([{ left: "85.71%" }, { left: "0%" }]);
  });

  test("what flies is boxes behind the plane, six at most and then how many; a plane with no room behind has them ahead", () => {
    const of = (n: number, flight = boxette) => {
      const parcels = Array.from({ length: n }, (_, i) => ({ ...d.parcels[0]!, ref: `boxette:${i}`, lane: boxette.lane }));
      const cargo = classed([views.air({ ...d, parcels, flights: [flight] }, word)], "pd-cargo")[0]!;
      return [classed([cargo], "pd-tile").length, textOf(cargo), String(cargo.attrs.class).includes("pd-ahead")];
    };
    expect(of(2)).toEqual([2, "", false]);
    expect(of(6)).toEqual([6, "", false]);
    expect(of(8)).toEqual([6, "+2", false]);
    expect(of(2, { ...boxette, state: "due", flew: "2026-11-16", expected: "2026-12-01", earliest: "2026-12-01", likely: null })).toEqual([
      2,
      "",
      true,
    ]);
  });

  test("a plane with no landing day never stands at Tbilisi, however long it has flown", () => {
    const open = { ...boxette, expected: null, earliest: null, likely: null, state: "open" };
    const at = (days: number) =>
      placed(
        draw({
          ...open,
          days,
          flew: "2026-11-10",
          today: new Date(Date.parse("2026-11-10") + days * 24 * HOUR_MS).toISOString().slice(0, 10),
        }),
        "pd-plane",
      );
    expect([at(12), at(13), at(14), at(40)].flat()).toEqual(["85.71%", "92.86%", "92.86%", "92.86%"].map((left) => ({ left })));
  });

  test("a lane is one sentence to a screen reader, and its drawing is kept from it", () => {
    const states = [{ state: "late", days: 2 }, { state: "due" }, { state: "likely" }, { state: "due-today" }];
    const lanes = classed(draw(...d.flights, ...states.map((s) => ({ ...boxette, ...s }))), "pd-lane");
    expect(lanes.map((lane) => textOf(classed([lane], "pd-sr")))).toEqual([
      "Boxette: 2 parcels, flew 10 Nov. Lands 17–21 Nov, likely 19 Nov.",
      "Camex: 1 parcel, flew 5 Nov. No landing day given.",
      "Camex: 1 parcel, no flight day. In transit, no landing day given.",
      "Boxette: 2 parcels, flew 10 Nov. Late: it was expected 21 Nov.",
      "Boxette: 2 parcels, flew 10 Nov. Lands by 21 Nov.",
      "Boxette: 2 parcels, flew 10 Nov. Lands 17–21 Nov, likely 19 Nov.",
      "Boxette: 2 parcels, flew 10 Nov. Due 21 Nov.",
    ]);
    const drawn = lanes.flatMap((lane) => lane.children.slice(1));
    expect(drawn.every((n) => attrs(n)["aria-hidden"] === "true")).toBe(true);
  });

  test("next to land: everything due on the soonest days, by name, three at most", () => {
    const later = { ...boxette, lane: "later", likely: "2026-11-20", expected: "2026-11-24" };
    const same = { ...boxette, lane: "same" };
    const aboard = (lane: unknown, n: number) => ({ ...d.parcels[0]!, ref: `x:${n}`, lane, name: `Thing ${n}`, others: 0 });
    const parcels = [aboard("later", 1), aboard(boxette.lane, 2), aboard("same", 3), aboard("same", 4), aboard("same", 5)];
    const next = views.next({ ...d, parcels, flights: [later, boxette, same] }, word)!;
    expect(textOf(next)).toBe("Next expected, 17–21 NovThing 2Thing 3Thing 41 more");
    expect(views.next({ ...d, flights: [{ ...boxette, state: "late", days: 2 }, d.flights[1]!] }, word)).toBeNull();
  });

  test("how often the days given are right: one sentence a record, a forwarder's or one of its origins'", () => {
    expect(texts(views.records(d.flights, word))).toEqual([
      "Boxette: 100 % of its last 10 parcels landed within the days given, on or before the day it expected.",
      "“Likely” is the day it lands if it comes as early as half of them did.",
    ]);
    // Where no day is called likely, the word is not explained.
    expect(texts(views.records([{ ...boxette, likely: null }], word))).toHaveLength(1);
    const flight = (lane: string, from: string, unstated: number) => ({
      ...boxette,
      lane,
      forwarder: "USA2Georgia",
      basis: 46,
      inside: 93,
      unstated,
      recordOf: "flight",
      recordFrom: from,
    });
    const tree = views.records(
      [boxette, { ...boxette, lane: "again" }, flight("a", "Delaware", 1), flight("b", "Delaware", 1), flight("c", "Turkey", 0)],
      word,
    );
    expect(texts(tree).slice(1, -1)).toEqual([
      "USA2Georgia, from Delaware: at least 93 % of its last 46 flights landed within the days given, by its own notes; for 1 of them the note says only “arrived”.",
      "USA2Georgia, from Turkey: 93 % of its last 46 flights landed within the days given, on or before the day it expected, by its own notes.",
    ]);
    expect(marksOf(tree[1]!, "flights")).toEqual([
      "forwarder@lane=a=USA2Georgia",
      "recordFrom@lane=a=Delaware",
      "inside@lane=a=93",
      "basis@lane=a=46",
      "unstated@lane=a=1",
    ]);
  });
});

describe("the lists", () => {
  const flying = (id: number, day: string, over: Record<string, unknown> = {}) =>
    parcel({ shipmentId: id, commonStatusCode: FLYING, declaredUsd: "20.00", commonStatusDate: { date: `${day} 10:00:00` }, ...over });
  const d = data({
    parcels: [
      flying(1, "2026-11-10", { declaredUsd: "2120.00" }),
      { ...flying(3, "2026-11-11", { onlineShop: "shop.de" }), forwarder: "camex", currency: "EUR" } as ParcelView,
      parcel({ shipmentId: 4, commonStatusCode: WAREHOUSE, declaredUsd: "20.00", commonStatusDate: { date: "2026-11-15 10:00:00" } }),
      parcel({ shipmentId: 5, isDeclared: false, declaredUsd: null }),
      parcel({ shipmentId: 6, commonStatusCode: "COMMON_STATUS_SOMETHING_NEW", declaredUsd: "20.00" }),
    ],
    mail: { at: AT, unfiled: [order("1001", "Shipping soon"), { ...order("1002", "Ordered: Art Cards"), date: "2026-11-02T08:00:00Z" }] },
  });
  const summaries = (tree: Node[]) => texts(classed(tree, "pd-row"));

  test("a row: what it is, over what needs doing, its shop, its forwarder and how it stands; and its value", () => {
    expect(summaries(views.list("air", d, word))).toEqual([
      "Umbrella and BagMoMA · Boxette · flew 10 Novdeclared 5300.00 ₾",
      "Parcel from shop.deSay what this is · Camex · flew 11 Novdeclared 58.00 ₾",
    ]);
    expect(summaries(views.list("warehouse", d, word))).toEqual([
      "Parcel from MoMASay what this is · Boxette · since 15 Novdeclared 50.00 ₾",
    ]);
    expect(summaries(views.list("shipped", d, word))).toEqual(["Parcel from MoMADeclare · Boxette—"]);
    // A stage unknown here stands under the forwarder's own word for it.
    expect(summaries(views.list("other", d, word))).toEqual(["Parcel from MoMASay what this is · Boxette · something newdeclared 50.00 ₾"]);
    expect(views.list("tbilisi", d, word)).toEqual([]);
    expect(marksOf(classed(views.list("air", d, word), "pd-row")[0]!, "parcels")).toEqual([
      "name@ref=boxette:1=Umbrella",
      "shop@ref=boxette:1=MoMA",
      "forwarder@ref=boxette:1=Boxette",
      "since@ref=boxette:1=10 Nov",
      "declaredGel@ref=boxette:1=5300.00",
    ]);
  });

  test("how a parcel stands: the days it may land on, late, landed, or since when it waits; never a stage's id", () => {
    const air = d.parcels.filter((p) => p.station === "air")[0]!;
    const stands = (over: Record<string, unknown>, station = "air") =>
      textOf(classed(views.list(station, { ...d, parcels: [{ ...air, station, ...over }] }, word), "pd-row")[0]!)
        .split("Boxette · ")[1]!
        .split("declared")[0];
    const window = { landsFrom: "2026-11-17", landsBy: "2026-11-21" };
    expect([
      stands({ ...window, arrival: "ahead" }),
      stands({ landsFrom: "2026-11-21", landsBy: "2026-11-21", arrival: "due-today" }),
      stands({ ...window, arrival: "likely", lastDayOnly: true }),
      stands({ ...window, arrival: "late", arrivalDays: 1 }),
      stands({ ...window, arrival: "late", arrivalDays: 2 }),
      stands({ landsFrom: "2026-11-16", landsBy: "2026-11-16", arrival: "landed" }, "tbilisi"),
    ]).toEqual(["lands 17–21 Nov", "lands 21 Nov", "lands by 21 Nov", "late, expected 21 Nov", "late, expected 21 Nov", "landed 16 Nov"]);
    // The row is the parcels' own: with the flights not loaded it says the same.
    const alone = { ...d, flights: [], parcels: [{ ...air, ...window, arrival: "likely", lastDayOnly: true }] };
    expect(textOf(views.list("air", alone, word)[0]!)).toContain("lands by 21 Nov");
  });

  test("a row opens onto its items, where each is budgeted, and its forwarder's number for it", () => {
    const [first, second] = views.list("air", d, word);
    expect(texts(all(first!).filter((n) => String(n.attrs.class) === "pd-item"))).toEqual([
      "Umbrella · budgeted in Dec 2026 💰$80.00",
      "Bag × 2 · not budgeted$40.00",
    ]);
    expect(textOf(classed([first!], "pd-inside").flatMap((n) => n.children.slice(-1)))).toBe("Boxette parcel 1");
    expect(textOf(classed([second!], "pd-inside"))).toBe("No order on record.Camex parcel 3");
    // With no add-on that reads a budget the page says nothing of one.
    const plain = data({ parcels: [flying(1, "2026-11-10")], extras: NO_EXTRAS });
    expect(texts(classed(views.list("air", plain, word), "pd-item"))).toEqual(["Umbrella$80.00", "Bag × 2$40.00"]);
    const pounds = { ...plain, lines: plain.lines.map((l) => ({ ...l, currency: "£" })) };
    expect(texts(classed(views.list("air", pounds, word), "pd-item"))).toEqual(["Umbrella£80.00", "Bag × 2£40.00"]);
  });

  test("two items are both named, three are the dearest and how many more; two with one title are not one", () => {
    const line = (title: string, paid: number, n: number) => ({
      key: `store.moma.org #M1 /${n}`,
      title,
      qty: 1,
      paid,
      declared: paid,
      categoryId: 17,
    });
    const name = (...lines: ReturnType<typeof line>[]) =>
      textOf(classed(views.list("shipped", data({ ledger: new Map([["boxette:1", { ...moma, lines }]]) }), word), "pd-name"));
    expect(name(line("Card", 100, 1), line("Lamp", 900, 2))).toBe("Lamp and Card");
    expect(name(line("Card", 100, 1), line("Lamp", 900, 2), line("Mug", 300, 3))).toBe("Lamp and 2 more");
    expect(name(line("Mug", 300, 1), line("Mug", 300, 2))).toBe("Mug and Mug");
  });

  test("a list longer than eight shows six, the rest behind a fold", () => {
    const list = (n: number) =>
      views.list(
        "shipped",
        data({ parcels: Array.from({ length: n }, (_, i) => parcel({ shipmentId: i + 1, declaredUsd: "20.00" })), ledger: new Map() }),
        word,
      );
    expect(list(8)).toHaveLength(8);
    expect(list(9)).toHaveLength(7);
    expect(textOf(all(list(9)[6]!).find((n) => n.tag === "summary")!)).toBe("3 more");
    expect(classed(list(9), "pd-row")).toHaveLength(9);
  });

  test("what is held is first in its list and among its boxes, then the user's own moves, then the rest by day", () => {
    const of = (id: number, mark: string | null) => ({
      ...d.parcels[0]!,
      ref: `boxette:${id}`,
      parcel: id,
      name: `P${id}`,
      others: 0,
      station: "tbilisi",
      mark,
    });
    const mixed = { ...d, parcels: [of(1, null), of(2, "move"), of(3, "yes"), of(4, "blocked"), of(5, "move")] };
    const named = classed(views.list("tbilisi", mixed, word), "pd-name").map(textOf);
    expect(named).toEqual(["P4", "P2", "P5", "P1", "P3"]);
    const tbilisi = classed(views.route(mixed, word), "pd-st").find((n) => n.attrs["data-station"] === "tbilisi")!;
    expect(classed([tbilisi], "pd-tile").map((n) => n.attrs["data-mark"])).toEqual(["blocked", "move", "move", null, null]);
  });

  test("a shipped parcel's day is not said: it is no day anything arrived", () => {
    const d = data({ parcels: [parcel({ shipmentId: 1, commonStatusCode: "COMMON_STATUS_AWAITING", dateTime: "2026-11-10T09:00:00" })] });
    expect(
      textOf(views.list("shipped", { ...d, parcels: d.parcels.map((p) => ({ ...p, station: "shipped", since: "2026-11-10" })) }, word)),
    ).not.toContain("since");
    expect(
      textOf(views.list("warehouse", { ...d, parcels: d.parcels.map((p) => ({ ...p, station: "warehouse", since: "2026-11-10" })) }, word)),
    ).toContain("since 10 Nov");
  });

  test("an order no mail has named stands after those with a day", () => {
    const [first] = d.todo.filter((t) => t.tier === "wait");
    const named = (order: string, last: string | null) => ({ ...first!, order, last });
    const rows = views.orders({ ...d, todo: [named("1", null), named("2", "2026-11-12"), named("3", "2026-11-02")] }, word);
    expect(texts(rows).map((t) => /Order (\d)$/.exec(t)?.[1])).toEqual(["3", "2", "1"]);
  });

  test("orders not shipped: what each is called or whose it is, the one longest without word first, its number inside", () => {
    const tree = views.orders(d, word);
    expect(texts(tree)).toEqual([
      "Order from brandname.comlast mail 2 NovOrder 1002",
      "Order from brandname.comlast mail 12 NovOrder 1001",
    ]);
    const at = (id: string) => d.todo.findIndex((t) => t.order === id);
    expect(marksOf(tree, "todo")).toEqual([
      `shop@${at("1002")}=brandname.com`,
      `last@${at("1002")}=2 Nov`,
      `order@${at("1002")}=1002`,
      `shop@${at("1001")}=brandname.com`,
      `last@${at("1001")}=12 Nov`,
      `order@${at("1001")}=1001`,
    ]);
    const named = data({
      mail: { at: AT, unfiled: [order("1001", "Shipping soon")] },
      extras: { ...EXTRAS, names: new Map([["brandname.com #1001", { name: "Art Cards", others: 2 }]]) },
    });
    expect(texts(views.orders(named, word))).toEqual(["Art Cards and 2 morebrandname.com · last mail 12 NovOrder 1001"]);
  });
});

describe("customs", () => {
  const limits = data().limits;

  test("what pays first, with its VAT; then each group once, its parcels under it; then one alone near the line, and what crossing would cost", () => {
    const d = data({
      parcels: [
        parcel({ shipmentId: 1, declaredUsd: "50.00", services: [113] }),
        parcel({ shipmentId: 2, declaredUsd: "66.00", trCode: "1Z0000000000001111" }),
        parcel({ shipmentId: 3, onlineShop: "other.example", declaredUsd: "115.00" }),
        parcel({ shipmentId: 4, onlineShop: "third.example", declaredUsd: "200.00" }),
        parcel({ shipmentId: 5, onlineShop: "low.example", declaredUsd: "20.00" }),
      ],
    });
    const rows = views.customs(d, word);
    expect(texts(rows)).toEqual([
      "Parcel from third.example500.00 ₾At or over 300 ₾: about 110 ₾ VAT and fee.",
      "2 parcels from MoMA290.00 ₾Parcel from MoMA165.00 ₾Umbrella and Bag125.00 ₾Just under 300 ₾ together. If they share a flight, the rate on the day it lands decides; at the limit or over it, about 74 ₾ VAT and fee for all of them.",
      "Parcel from other.example287.50 ₾Just under 300 ₾. The rate on the day it lands decides; at the limit or over it, about 74 ₾ VAT and fee.",
    ]);
    expect(marksOf(rows[1]!, "parcels")).toEqual([
      "shop@ref=boxette:1=MoMA",
      "groupGel@ref=boxette:1=290.00",
      "shop@ref=boxette:2=MoMA",
      "declaredGel@ref=boxette:2=165.00",
      "name@ref=boxette:1=Umbrella",
      "declaredGel@ref=boxette:1=125.00",
      "groupVat@ref=boxette:1=74",
    ]);
    expect(marksOf(rows[1]!, "limits")).toEqual(["line@0=300"]);
  });

  test("the bar: a part for each parcel in its place's colour, adding up toward the line; none on what surely pays", () => {
    const bar = (d: Data) => {
      const rows = views.customs(d, word);
      return {
        sum: classed(rows, "pd-parts").map((n) => n.attrs.style),
        parts: classed(rows, "pd-part").map((n) => [n.attrs["data-station"], (n.attrs.style as { flex: string }).flex]),
        line: classed(rows, "pd-line").map((n) => n.attrs.style),
      };
    };
    // Of a scale that ends at 345, the line and 15 %.
    expect(bar(data({ parcels: [parcel({ declaredUsd: "115.00" })] }))).toEqual({
      sum: [{ width: "83.33%" }],
      parts: [["shipped", "287.5 1 0"]],
      line: [{ left: "86.96%" }],
    });
    // A group past the line: the scale ends 15 % past its sum, 525.
    const past = data({
      parcels: [
        parcel({ declaredUsd: "100.00", services: [113] }),
        parcel({ shipmentId: 2, commonStatusCode: WAREHOUSE, declaredUsd: "110.00", trCode: "1Z0000000000001111" }),
      ],
    });
    expect(bar(past)).toEqual({
      sum: [{ width: "86.96%" }],
      parts: [
        ["warehouse", "275 1 0"],
        ["shipped", "250 1 0"],
      ],
      line: [{ left: "49.69%" }],
    });
    expect(textOf(views.customs(past, word))).toContain(
      "At or over 300 ₾ together. If they share a flight, about 115 ₾ VAT and fee for all of them.",
    );
    expect(bar(data()).parts).toEqual([]);
  });

  test("a sum of exactly the line pays, as customs has it", () => {
    const exact = [
      parcel({ declaredUsd: "60.00", services: [113] }),
      parcel({ shipmentId: 2, declaredUsd: "60.00", trCode: "1Z0000000000001111" }),
    ];
    expect(textOf(views.customs(data({ parcels: exact }), word))).toContain("At or over 300 ₾ together.");
  });

  test("parcels already on one flight are said to be; only the shop is asked about where it is not known", () => {
    const day = (d: string) => ({ date: `${d} 00:00:00.000000` });
    const aboard = (id: number, usd: string, shop = "store.moma.org") =>
      parcel({
        shipmentId: id,
        declaredUsd: usd,
        onlineShop: shop,
        services: [113],
        commonStatusCode: FLYING,
        commonStatusDate: day("2026-11-10"),
        receiveTcountryExpectedDate: day("2026-11-21"),
      });
    const said = (parcels: ParcelView[]) => textOf(views.customs(data({ parcels, ledger: new Map() }), word));
    expect(said([aboard(1, "70.00"), aboard(2, "60.00")])).toContain("At or over 300 ₾ together, on one flight: about 79 ₾ VAT and fee");
    expect(said([aboard(1, "66.00"), aboard(2, "50.00")])).toContain("Just under 300 ₾ together, on one flight. The rate on the day");
    expect(said([aboard(1, "70.00", ""), aboard(2, "60.00", "")])).toContain(
      "At or over 300 ₾ together. If they are from one shop, about 79 ₾",
    );
    expect(said([aboard(1, "70.00"), parcel({ shipmentId: 2, declaredUsd: "60.00", services: [113] })])).not.toContain("on one flight");
  });

  // Seen 28-12-2026: "5 at or near the limit" over five parcels of 57 to 59 ₾ whose sum alone was near it.
  test("the way to customs counts the sums it opens onto, not the parcels in them", () => {
    const five = data({
      parcels: [1, 2, 3, 4, 5].map((id) => parcel({ shipmentId: id, declaredUsd: "23.20", services: [113] })),
      ledger: new Map(),
    });
    expect([views.customs(five, word).length, views.summary(five.parcels, five.todo)[0]!.sums]).toEqual([1, 1]);
    const mixed = data({
      parcels: [
        parcel({ shipmentId: 1, declaredUsd: "116.00", services: [113] }),
        parcel({ shipmentId: 2, declaredUsd: "20.00", services: [113] }),
      ],
      ledger: new Map(),
    });
    expect([views.customs(mixed, word).length, views.summary(mixed.parcels, mixed.todo)[0]!.sums]).toEqual([2, 2]);
  });

  // Seen 28-12-2026: a phone's line that ended in "74", its ₾ on the next.
  test("a sum and its ₾ are never on two lines", () => {
    expect(page.html).not.toMatch(/[}\d] ₾/);
    expect(writtenIn(views.customs(data({ parcels: [parcel({ declaredUsd: "200.00" })] }), word))).toContain("500.00\u00a0₾");
  });

  test("many sums fold as a long list does, what pays before the fold", () => {
    const parcels = Array.from({ length: 12 }, (_, n) =>
      parcel({ shipmentId: n + 1, onlineShop: `s${n}.example`, declaredUsd: n === 11 ? "200.00" : "115.00" }),
    );
    const rows = views.customs(data({ parcels }), word);
    expect(textOf(rows[0]!)).toContain("500.00");
    expect(classed(rows, "pd-fold")).toHaveLength(1);
    expect(rows.length).toBeLessThan(9);
    expect(classed(rows, "pd-sum")).toHaveLength(12);
  });

  test("a sum a hair under the limit is never printed as the limit", () => {
    const hair = [
      parcel({ declaredUsd: "55.55", services: [113] }),
      parcel({ shipmentId: 2, declaredUsd: "54.44", trCode: "1Z0000000000001111" }),
    ];
    const text = textOf(views.customs(data({ parcels: hair, line: { limitGel: 300, rates: { USD: 2.7275, EUR: 2.9 } } }), word)); // 299.9977
    expect(text).toContain("299.99 ₾");
    expect(text).toContain("Just under 300 ₾ together.");
  });

  test("parcels of no known shop are said to be that, and to count together only if one shop's", () => {
    const shopless = [
      parcel({ onlineShop: "", declaredUsd: "60.00", services: [113] }),
      parcel({ shipmentId: 2, onlineShop: "", declaredUsd: "59.00", trCode: "1Z0000000000001111" }),
    ];
    const text = textOf(views.customs(data({ parcels: shopless }), word));
    expect(text).toStartWith("2 parcels, shop not known297.50 ₾");
    expect(text).toContain("If they are from one shop and share a flight, the rate on the day it lands decides");
    expect(text).not.toContain("null");
  });

  test("a parcel in a group's sum and near the limit by itself is said to be so on its own", () => {
    const both = [
      parcel({ declaredUsd: "116.00", services: [113] }),
      parcel({ shipmentId: 2, declaredUsd: "40.00", trCode: "1Z0000000000001111" }),
    ];
    const rows = texts(views.customs(data({ parcels: both }), word));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("At or over 300 ₾ together. If they share a flight, about 90 ₾ VAT and fee for all of them.");
    expect(rows[1]).toContain("On its own just under 300 ₾.");
  });

  test("parcels each near the limit by itself are summed too, with what the sum would cost and not one of them", () => {
    const pair = (first: string, second: string, shop = "store.moma.org") => [
      parcel({ declaredUsd: first, services: [113] }),
      parcel({ shipmentId: 2, declaredUsd: second, onlineShop: shop, trCode: "1Z0000000000001111" }),
    ];
    const said = (parcels: ParcelView[]) => texts(views.customs(data({ parcels }), word));
    const [sum, ...alone] = said(pair("116.00", "116.00"));
    expect(sum).toStartWith("2 parcels from MoMA580.00 ₾");
    expect(sum).toEndWith("At or over 300 ₾ together. If they share a flight, about 124 ₾ VAT and fee for all of them.");
    expect(alone.map((t) => t.includes("On its own just under 300 ₾."))).toEqual([true, true]);
    // One of the two pays by itself: the other is still told what the flight makes of them.
    const pays = said(pair("140.00", "116.00"));
    expect(pays.map((t) => t.replace(/₾.*/, "₾"))).toEqual([
      "Umbrella and Bag350.00 ₾",
      "2 parcels from MoMA640.00 ₾",
      "Parcel from MoMA290.00 ₾",
    ]);
    // A small one beside a near one: the sum's own cost, not the near one's.
    expect(said(pair("116.00", "3.00"))[0]).toContain(
      "Just under 300 ₾ together. If they share a flight, the rate on the day it lands decides; at the limit or over it, about 74 ₾",
    );
    // Two shops are never summed.
    expect(said(pair("116.00", "116.00", "other.example")).join(" ")).not.toContain("together");
  });

  test("parcels that go by the same words are told apart by their number, here and among the next to land", () => {
    const camex = {
      ...parcel({ shipmentId: 7, onlineShop: "", declaredUsd: "116.00", services: [113] }),
      forwarder: "camex",
    } as ParcelView;
    const near = data({
      parcels: [parcel({ shipmentId: 7, onlineShop: "", declaredUsd: "117.00" }), camex, parcel({ declaredUsd: "115.00" })],
    });
    expect(texts(classed(views.customs(near, word), "pd-name"))).toEqual([
      "Parcel 7 · Boxette parcel 7",
      "Parcel 7 · Camex parcel 7",
      "Umbrella and Bag",
    ]);
    const pair = [1, 2].map((id) => parcel({ shipmentId: id, onlineShop: "ink.example", declaredUsd: "60.00", services: [113] }));
    expect(texts(classed(views.customs(data({ parcels: pair, ledger: new Map() }), word), "pd-item"))).toEqual([
      "Parcel from ink.example · Boxette parcel 1150.00 ₾",
      "Parcel from ink.example · Boxette parcel 2150.00 ₾",
    ]);
    const flown = pair.map((p) => ({ ...p, stage: "transit" as const, since: "2026-11-10", eta: "2026-11-21" }));
    expect(textOf(views.next(data({ parcels: flown, ledger: new Map() }), word)!)).toBe(
      "Next expected, by 21 NovParcel from ink.example · Boxette parcel 1Parcel from ink.example · Boxette parcel 2",
    );
  });

  test("more than three parcels in one sum are a count, their names behind a fold", () => {
    const d = data({
      parcels: [1, 2, 3, 4].map((id) =>
        parcel({ shipmentId: id, declaredUsd: "29.00", services: id === 1 ? [113] : [113, 209], trCode: `1Z000000000000111${id}` }),
      ),
      ledger: new Map(),
    });
    const [row] = views.customs(d, word);
    expect(all(row!).filter((n) => n.tag === "details")).toHaveLength(1);
    expect(textOf(all(row!).find((n) => n.tag === "summary")!)).toBe("4 parcels from MoMA290.00 ₾");
    expect(classed([row!], "pd-part")).toHaveLength(4);
  });

  test("nothing at or near the limit is no rows", () => {
    expect(views.customs({ ...data({ parcels: [parcel({ declaredUsd: "20.00" })] }), limits }, word)).toEqual([]);
  });
});

// What `build` turns into elements: a phrase inside a phrase once left an array in the tree.
test("every tree is elements and strings, nothing nested in an array, and every word it uses is on the page", () => {
  const d = dataOf(buildDashboard(scene("busy", AT)));
  const trees = [
    views.errand(d, NOW, word),
    views.route(d, word),
    ...["other", "tbilisi", "air", "warehouse", "shipped"].map((station) => views.list(station, d, word)),
    views.orders(d, word),
    views.customs(d, word),
    views.records(d.flights, word),
  ];
  const whole = (n: unknown): boolean =>
    typeof n === "string" || (!Array.isArray(n) && n !== null && n !== undefined && (n as { children: unknown[] }).children.every(whole));
  expect(trees.flat().every(whole)).toBe(true);
  expect(trees.flat().length).toBeGreaterThan(20);
  const keys = [...page.html.matchAll(/data-word="([\w-]+)"/g)].map((m) => m[1]!);
  const strings = trees.flatMap((t) => all(t)).flatMap((n) => n.children.filter((c): c is string => typeof c === "string"));
  expect(strings.filter((s) => /\{\w+\}|undefined|NaN|null/.test(s) || (keys.includes(s.trim()) && s.includes("-")))).toEqual([]);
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
  // Seen 28-12-2026: a shop's name of 60 letters widened a phone's list past its screen.
  test("the rule that breaks a long word is the card's and the lists', and not the page's or the route's", () => {
    const breaking = [...page.html.matchAll(/^ *([^{}\n]+) \{[^}]*overflow-wrap: anywhere/gm)].map((m) => m[1]);
    expect(breaking).toEqual([".pd-top, .pd-sec", ".pd-name", ".pd .pd-thing", ".pd-item > :first-child"]);
  });

  test("the script writes text only through its views and drawings: no innerHTML, no document.write", () => {
    expect(page.html).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\.html\(/);
  });

  test("it opens with the one-writer line, and names nothing a person could be identified by", () => {
    expect(page.html.startsWith('<meta name="dash-one-writer">')).toBe(true);
    expect(page.html).not.toMatch(/[\w.]+@[\w-]+\.\w+|\bBX\d/);
  });

  test("it uses only the tokens the type guarantees, and its own names for them", () => {
    const allowed =
      /^--(color-(fg|fg-muted|bg|panel|border-line|ok|warn|bad)|font-anthropic-(sans|serif)|cds-(font-size-(caption|body|heading|title)|font-weight-medium|gap-(xs|sm|md|lg|xl)|pad-(xs|sm|md|lg|xl)|radius|chart-(muted|status-critical|grid|axis|reference)|text-secondary)|pd-(c|hole|move|on-move|ordered|shipped|warehouse|air|ease|s|i|l|wait|flown|side))$/;
    const used = [...new Set([...page.html.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))];
    expect(used.filter((t) => !allowed.test(t))).toEqual([]);
  });
});
