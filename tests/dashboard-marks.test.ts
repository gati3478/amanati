// The dashboard's marks (docs/DECISIONS.md § The dashboard, ruled 12-12-2026): a status is a shape and
// a word, never a colour alone; a chart colour means one forwarder and nothing else; a row says
// what differs between rows, in the page's words. Run on the rows the export builds from a
// stand-in day (scenes.ts).

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { buildDashboard, SCHEMA } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { all, COLORS, loadPage, mountPage, textOf, type Node } from "./page.ts";
import { scene } from "./scenes.ts";

const page = loadPage();
const { views, word } = page;
const AT = "2026-12-12T08:00:00Z";

// The page tells a stale picture by the clock: each scene is looked at the moment it was exported.
beforeAll(() => setSystemTime(new Date(AT)));
afterAll(() => setSystemTime());
const busy = buildDashboard(scene("busy", AT));
const rows = (id: keyof typeof busy) => busy[id].rows as Record<string, unknown>[];
// The same day without USA2Georgia's landed flights: its lane has the expected day alone.
const lone = buildDashboard({ ...scene("busy", AT), landings: [] });
const loneRows = (id: keyof typeof lone) => lone[id].rows as Record<string, unknown>[];

type El = Exclude<Node, string>;
const cls = (n: El): string => String(n.attrs.class ?? "");
const having = (tree: Node | Node[], name: string): El[] => all(tree).filter((n) => cls(n).split(" ").includes(name));
const one = (tree: Node | Node[], name: string): El => having(tree, name)[0]!;
const summary = views.summary(rows("parcels"), rows("todo"), rows("flights"))[0];

describe("to do", () => {
  const list = views.todo(rows("todo"), word) as El[];
  const said = (li: El) => ({
    mark: one(li, "pd-mark").attrs["data-mark"],
    words: textOf(one(li, "pd-mark")),
    verb: textOf(one(li, "pd-verb")),
    label: textOf(one(li, "pd-ref")),
    detail: having(li, "pd-text").map(textOf).join(""),
  });

  test("one list, the user's own rows first; a row is its mark, its verb, its label and only what the verb lacks", () => {
    expect(list.map(said)).toEqual([
      { mark: "blocked", words: "Blocked", verb: "At customs", label: "lens.example …2222", detail: "" },
      { mark: "move", words: "Your move", verb: "Pay freight", label: "vinyl.example …1111", detail: "" },
      { mark: "move", words: "Your move", verb: "Pick up", label: "zines.example …4004", detail: "since 9 Dec" },
      { mark: "yes", words: "Waits for your yes", verb: "Declare", label: "pins.example …6666", detail: "" },
      { mark: "yes", words: "Waits for your yes", verb: "Identify", label: "keycaps.example …1992", detail: "no order on record" },
      { mark: "yes", words: "Waits for your yes", verb: "File", label: "prints.example #1000000423", detail: "mail of 9 Dec" },
    ]);
  });

  test("no row is a card, and an order its shop has not shipped is not in the list", () => {
    expect(list.every((li) => !cls(li).includes("pd-card"))).toBe(true);
    expect(textOf(list)).not.toContain("cards.example");
  });

  test("rows of an export older than the detail still draw, saying all they said", () => {
    const old = rows("todo").map(({ detail: _, mark: __, ref: ___, ...r }) => r);
    const li = (views.todo(old, word) as El[])[0]!;
    expect(textOf(one(li, "pd-text"))).toBe("held at customs");
    expect(having(li, "pd-mark")).toEqual([]);
  });
});

describe("a parcel's row", () => {
  const tree = views.parcels(rows("parcels"), rows("lines"), rows("todo"), COLORS, word);
  const rowOf = (label: string, t: Node[] = tree): El => having(t, "pd-row").find((r) => textOf(one(r, "pd-label")) === label)!;
  const when = (label: string, t: Node[] = tree): string => textOf(one(rowOf(label, t), "pd-when"));

  test("says when it lands, or where it waits, in the page's words: never a stage's id, never a bare day", () => {
    expect(when("store.moma.org …4335")).toBe("lands 14–17 Dec");
    expect(when("perfume.example …5758")).toBe("lands 12–19 Dec");
    expect(when("perfume.example …5758", views.parcels(loneRows("parcels"), loneRows("lines"), loneRows("todo"), COLORS, word))).toBe(
      "lands 19 Dec",
    );
    expect(when("decants.example …6781")).toBe("+2 d late");
    expect(when("uniqlo.example …7568")).toBe("4 days in the air");
    expect(when("crystals.example …3333")).toBe("at forwarder since 9 Dec");
    expect(when("apparel.example …4236")).toBe("awaited by forwarder");
    expect(when("lens.example …2222")).toBe("in Tbilisi since 10 Dec");
    const stages = having(tree, "pd-when").map(textOf);
    expect(stages.filter((t) => /\b(expected|warehouse|arrived|transit)\b/.test(t))).toEqual([]);
  });

  test("carries a mark only when something waits on it: the shape its to-do row has, with its words", () => {
    const mark = (label: string) => having(rowOf(label), "pd-mark").map((m) => [m.attrs["data-mark"], textOf(m)]);
    expect(mark("lens.example …2222")).toEqual([["blocked", "Blocked"]]);
    expect(mark("vinyl.example …1111")).toEqual([["move", "Your move"]]);
    expect(mark("pins.example …6666")).toEqual([["yes", "Waits for your yes"]]);
    expect(mark("store.moma.org …4335")).toEqual([]);
  });

  test("names its forwarder beside a swatch of that forwarder's colour, and says nothing in a sentence", () => {
    const who = (label: string) => {
      const el = one(rowOf(label), "pd-who");
      return [textOf(el), (one(el, "pd-swatch").attrs.style as Record<string, string>).background];
    };
    expect(who("store.moma.org …4335")).toEqual(["Boxette", "c0"]);
    expect(who("perfume.example …5758")).toEqual(["USA2Georgia", "c1"]);
    expect(who("uniqlo.example …7568")).toEqual(["Camex", "c2"]);
    // A forwarder past the look's colours takes one again from the first: never none.
    const sixth = views.parcels([{ ...rows("parcels")[0], hue: 5 }], [], [], COLORS, word);
    expect((one(sixth, "pd-swatch").attrs.style as Record<string, string>).background).toBe("c1");
    expect(having(tree, "pd-flag")).toEqual([]);
    expect(having(tree, "pd-run")).toEqual([]);
    expect(textOf(tree)).not.toMatch(/Filed before the ledger|are not shown/);
  });

  test("a parcel the ledger lacks is a plain row; one with lines opens onto them", () => {
    const parcels = having(tree, "pd-parcel");
    const of = (label: string): El => parcels.find((p) => textOf(one(p, "pd-label")) === label)!;
    expect(of("keycaps.example …1992").tag).toBe("div");
    expect(of("store.moma.org …4335").tag).toBe("details");
  });

  test("one that has landed and is not handed over yet says the day it landed", () => {
    const office = rows("parcels").map((r) =>
      r.label === "store.moma.org …4335" ? { ...r, lane: null, arrival: "landed", landsFrom: "2026-12-11", landsBy: "2026-12-11" } : r,
    );
    const drawn = views.parcels(office, [], [], COLORS, word);
    const row = having(drawn, "pd-row").find((r) => textOf(one(r, "pd-label")) === "store.moma.org …4335")!;
    expect(textOf(one(row, "pd-when"))).toBe("landed 11 Dec");
  });

  test("rows of an export older than the arrival still draw: a flown parcel says the day it flew", () => {
    const old = rows("parcels").map(({ landsFrom: _, landsBy: __, arrival: ___, arrivalDays: ____, mark: _____, hue: ______, ...r }) => r);
    const drawn = views.parcels(old, [], [], COLORS, word);
    const row = having(drawn, "pd-row").find((r) => textOf(one(r, "pd-label")) === "store.moma.org …4335")!;
    expect(textOf(one(row, "pd-when"))).toBe("flew 6 Dec");
    expect(having(drawn, "pd-mark")).toEqual([]);
  });

  test("a parcel its forwarder still awaits says so, and no day", () => {
    const awaited = { ...rows("parcels").find((p) => p.stage === "expected")!, since: "2026-12-01" };
    const drawn = views.parcels([awaited], [], [], COLORS, word);
    expect(textOf(one(drawn, "pd-when"))).toBe("awaited by forwarder");
  });
});

describe("the journey", () => {
  test("four steps in the order a parcel travels, each its glyph, its count and its word; a step with none is quiet", () => {
    const steps = views.journey({ ...summary, tbilisi: 0 }, word) as El[];
    expect(
      steps.map((li) => [
        one(li, "pd-glyph").attrs["data-glyph"],
        textOf(one(li, "pd-n")),
        textOf(one(li, "pd-step-word")),
        cls(li).includes("pd-zero"),
      ]),
    ).toEqual([
      ["ordered", "2", "ordered", false],
      ["abroad", "5", "at forwarder", false],
      ["transit", "5", "in the air", false],
      ["tbilisi", "0", "in Tbilisi", true],
    ]);
  });

  test("it is the legend: each group of parcels is headed by its step's glyph", () => {
    const tree = views.parcels(rows("parcels"), rows("lines"), rows("todo"), COLORS, word);
    const heads = all(tree).filter((n) => n.tag === "h3");
    expect(heads.map((h3) => [one(h3, "pd-glyph").attrs["data-glyph"], textOf(h3)])).toEqual([
      ["tbilisi", "In Tbilisi · 3"],
      ["transit", "In the air · 5"],
      ["abroad", "At forwarder · 5"],
      ["ordered", "Ordered, not shipped · 2"],
    ]);
  });
});

describe("one meaning a colour", () => {
  const lanes = views.flights(rows("flights"), rows("parcels"), COLORS, word);
  const track = (n: number): El => having(lanes, "pd-track")[n]!;
  const style = (el: El): Record<string, string> => (el.attrs.style ?? {}) as Record<string, string>;

  test("a lane is its forwarder's colour by its place in the profile, round the colours the look gives: none is drawn muted", () => {
    expect(having(lanes, "pd-track").map((t) => style(t).color)).toEqual(["c0", "c0", "c1", "c2"]);
    const fifth = views.flights([{ ...rows("flights")[0], hue: 5 }], [], COLORS, word);
    expect(style(one(fifth, "pd-track")).color).toBe("c1");
    expect(JSON.stringify(lanes)).not.toContain("chart-muted");
  });

  test("late is a shape and words, in ink: the overrun past the expected day, and by how many days", () => {
    const late = track(0);
    expect(having(late, "pd-late").length).toBe(1);
    expect(style(one(late, "pd-late")).background).toBeUndefined();
    expect(style(one(late, "pd-plane")).background).toBeUndefined();
    const arrival = having(lanes, "pd-lane-arrival")[0]!;
    expect(textOf(arrival)).toBe("+2 d late");
    expect(style(arrival).color).toBeUndefined();
    expect(page.html).toMatch(/\.pd-late\s*\{[^}]*background:\s*var\(--color-fg\)/);
  });

  test("the customs meter is ink: neither the gold of a move nor a forwarder's colour", () => {
    const customs = views.customs(rows("parcels"), rows("limits")[0], word);
    expect(having(customs, "pd-meter").length).toBeGreaterThan(0);
    expect([...having(customs, "pd-fill"), ...having(customs, "pd-ghost")].filter((el) => style(el).background)).toEqual([]);
    expect(page.html).toMatch(/\.pd-fill, \.pd-ghost\s*\{[^}]*background:\s*var\(--color-fg\)/);
  });

  test("a status colour is only ever a mark's or a glyph's, and the verdict's count", () => {
    const css = /<style>([\s\S]*?)<\/style>/.exec(page.html)![1]!;
    const rules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].map((m): [string, string] => [m[1]!.trim(), m[2]!]);
    const coloured = rules.filter(([, body]) => /--color-(warn|bad|ok)/.test(body)).map(([selector]) => selector);
    expect(coloured.filter((s) => !/\.pd-mark\[|\.pd-glyph|\.pd-verdict b|\.pd-here/.test(s))).toEqual([]);
  });
});

describe("no meaning by colour alone", () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(page.html)![1]!;
  const shape = (mark: string): string =>
    (new RegExp(`\\.pd-mark\\[data-mark="${mark}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "")
      .replace(/var\(--color-[\w-]+\)/g, "")
      .replace(/\s+/g, " ")
      .trim();

  test("the marks differ in shape once their colours are taken away", () => {
    const shapes = ["blocked", "move", "yes", "wait"].map(shape);
    expect(new Set(shapes).size).toBe(4);
  });

  test("every mark a view draws says its meaning in words, and every glyph and swatch stands beside its word", () => {
    const trees = [
      views.todo(rows("todo"), word),
      views.parcels(rows("parcels"), rows("lines"), rows("todo"), COLORS, word),
      views.journey(summary, word),
      views.flights(rows("flights"), rows("parcels"), COLORS, word),
    ];
    const marks = trees.flatMap((t) => having(t, "pd-mark"));
    expect(marks.length).toBeGreaterThan(5);
    expect(marks.filter((m) => textOf(m).trim() === "")).toEqual([]);
    const parents = trees
      .flatMap((t) => all(t))
      .filter((n) => n.children.some((c) => typeof c !== "string" && /pd-(glyph|swatch)/.test(cls(c))));
    expect(parents.length).toBeGreaterThan(10);
    expect(parents.filter((p) => textOf(p).trim() === "")).toEqual([]);
  });

  test("a lane is one sentence to a screen reader, and its drawing and pieces are kept from it", () => {
    const lanes = views.flights(rows("flights"), rows("parcels"), COLORS, word);
    const read = having(lanes, "pd-lane").map((lane) => textOf(one(lane, "pd-sr")));
    expect(read).toEqual([
      "Boxette: 1 parcel, flew 28 Nov. 2 days late: it was expected 10 Dec.",
      "Boxette: 2 parcels, flew 6 Dec. Lands 14–17 Dec, most likely 16 Dec.",
      "USA2Georgia: 1 parcel, flew 5 Dec. Lands 12–19 Dec, most likely 15 Dec.",
      "Camex: 1 parcel, flew 8 Dec. 4 days in the air, no arrival day given.",
    ]);
    const alone = views.flights(loneRows("flights"), loneRows("parcels"), COLORS, word);
    expect(having(alone, "pd-lane").map((lane) => textOf(one(lane, "pd-sr")))[2]).toBe(
      "USA2Georgia: 1 parcel, flew 5 Dec. Lands by 19 Dec.",
    );
    for (const lane of having(lanes, "pd-lane")) {
      const seen = lane.children.filter((c): c is El => typeof c !== "string" && !cls(c).includes("pd-sr"));
      expect(seen.every((c) => c.attrs["aria-hidden"] === "true")).toBe(true);
    }
  });

  test("an unfolded lane lists its parcels by label and value, and no item twice", () => {
    const lanes = views.flights(rows("flights"), rows("parcels"), COLORS, word);
    expect(having(lanes, "pd-cargo").map(textOf)).toContain("store.moma.org …4335129.44 ₾");
    expect(having(lanes, "pd-items")).toEqual([]);
  });
});

describe("the lede", () => {
  const limits = { exportedAt: AT, staleHours: 48 };
  const now = Date.parse(AT);
  const of = (over: Record<string, number>) => views.lede({ inFlight: 3, you: 0, yes: 0, ...over }, limits, now);

  test("after the verdict, only what waits for a yes; with no parcel, one sentence", () => {
    expect(of({})).toEqual(["you-none"]);
    expect(of({ yes: 1 })).toEqual(["you-none", "yes-one"]);
    expect(of({ you: 2, yes: 3 })).toEqual(["you-many", "more-many"]);
    expect(of({ inFlight: 0 })).toEqual(["you-none", "none"]);
    expect(page.html).not.toMatch(/data-variant="(next|vat|vat-only|no-vat)"/);
  });
});

describe("a page older than its data", () => {
  test("holds the number of the export it was written for, and says so when the export's is higher", () => {
    expect(Number(/const SCHEMA = (\d+);/.exec(page.html)![1])).toBe(SCHEMA);
    expect(views.older({ schema: SCHEMA })).toBe(false);
    expect(views.older({ schema: SCHEMA + 1 })).toBe(true);
    expect(views.older({})).toBe(false);
    expect(views.older(null)).toBe(false);
  });

  test("the notice is on the page only then", () => {
    const sets = (schema: number) => ({ ...busy, limits: { ...busy.limits, rows: [{ ...busy.limits.rows[0], schema }] } });
    expect(mountPage(sets(SCHEMA)).text("#older")).toEqual([]);
    expect(mountPage(sets(SCHEMA + 1)).text("#older")).toEqual([
      "This page is older than its data and may draw it wrongly. Ask for the page to be updated.",
    ]);
  });
});

describe("what a section with nothing to say shows", () => {
  const shown = (name: "busy" | "one" | "empty") => {
    const { document } = mountPage(buildDashboard(scene(name, AT)));
    return ["flights", "todo", "customs", "parcels", "rules"].filter((id) => !document.getElementById(id)!.closest("[hidden]"));
  };

  test("no parcel: the verdict and one sentence, and no section", () => {
    const { text } = mountPage(buildDashboard(scene("empty", AT)));
    expect(shown("empty")).toEqual([]);
    expect(text(".pd-verdict .pd-v")).toEqual(["Nothing needs you."]);
    expect(text(".pd-lede .pd-v")).toEqual(["No parcel is on its way."]);
  });

  test("customs is there only when a parcel pays or is near the limit; to do only when something waits", () => {
    expect(shown("one")).toEqual(["flights", "parcels", "rules"]);
    expect(shown("busy")).toEqual(["flights", "todo", "customs", "parcels", "rules"]);
  });

  test("customs to show and nothing waiting: to do is gone, heading and all, and customs stays", () => {
    const { document } = mountPage({ ...busy, todo: { ...busy.todo, rows: [] } });
    expect(["pair", "todo", "customs"].map((id) => document.getElementById(id)!.hidden)).toEqual([false, true, false]);
  });
});
