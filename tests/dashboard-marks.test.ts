// The dashboard's marks (docs/DECISIONS.md § The dashboard, ruled 28-12-2026): a status is a shape and
// a word, never a colour alone; a chart colour means the place a parcel is at and nothing else.
// Run on the rows the export builds from a stand-in day (scenes.ts).

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { buildDashboard, SCHEMA } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { all, COLORS, dataOf, loadPage, mountPage, textOf, type Node } from "./page.ts";
import { scene, type SceneName } from "./scenes.ts";

const page = loadPage();
const { views, word } = page;
const AT = "2026-12-12T08:00:00Z";

// The page tells a stale picture by the clock: each scene is looked at the moment it was exported.
beforeAll(() => setSystemTime(new Date(AT)));
afterAll(() => setSystemTime());
const busy = buildDashboard(scene("busy", AT));
const d = dataOf(busy);

type El = Exclude<Node, string>;
const cls = (n: El): string => String(n.attrs.class ?? "");
const having = (tree: Node | Node[], name: string): El[] => all(tree).filter((n) => cls(n).split(" ").includes(name));

const css = /<style>([\s\S]*?)<\/style>/.exec(page.html)![1]!.replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m): [string, string] => [m[1]!.trim(), m[2]!]);

describe("one meaning a colour", () => {
  const PLACES = ["ordered", "shipped", "warehouse", "air"];

  test("a chart colour is a place, in the order a parcel passes them, and the fifth the user's move", () => {
    const root = mountPage(busy).document.querySelector("#pd") as HTMLElement;
    expect([...PLACES, "move"].map((name) => root.style.getPropertyValue(`--pd-${name}`))).toEqual(COLORS);
    expect(root.classList.contains("pd-paint")).toBe(true);
    expect(PLACES.map((name) => rules.find(([s]) => s === `.pd [data-station="${name}"]`)?.[1].trim())).toEqual(
      PLACES.map((name) => `--pd-c: var(--pd-${name});`),
    );
    expect(rules.find(([s]) => s === '.pd [data-station="tbilisi"]')?.[1].trim()).toBe("--pd-c: var(--color-ok);");
  });

  test("under a look with no fifth colour a move is outlined in its warning, not filled", () => {
    const root = mountPage(busy, {}, page.html, { colors: COLORS.slice(0, 4) }).document.querySelector("#pd") as HTMLElement;
    expect([root.style.getPropertyValue("--pd-move"), root.classList.contains("pd-paint")]).toEqual(["", false]);
    const filled = rules.filter(([s]) => s.includes(".pd-paint")).map(([s]) => s);
    expect(filled.length).toBeGreaterThan(0);
    expect(rules.filter(([s, body]) => /background: var\(--pd-move\)/.test(body) && !s.includes(".pd-paint"))).toEqual([]);
  });

  test("a look with fewer colours than places uses them again in turn, and none for the move", () => {
    const root = mountPage(busy, {}, page.html, { colors: COLORS.slice(0, 2) }).document.querySelector("#pd") as HTMLElement;
    const colour = (name: string): string => root.style.getPropertyValue(`--pd-${name}`);
    expect(["ordered", "shipped", "warehouse", "air", "move"].map(colour)).toEqual(["c0", "c1", "c0", "c1", ""]);
  });

  test("no view names a colour: a place is said by its station, a status by its mark", () => {
    const trees = [views.errand(d, Date.parse(AT), word), views.route(d, word), views.list("air", d, word), views.customs(d, word)];
    const styles = trees.flatMap((t) => all(t)).flatMap((n) => Object.keys((n.attrs.style ?? {}) as object));
    // The --pd ones are the entrance's: a place in its order, a share of a lane.
    expect([...new Set(styles)].sort()).toEqual(["--pd-flown", "--pd-i", "--pd-l", "flex", "left", "width"]);
    expect(having(views.customs(d, word), "pd-part").every((n) => typeof n.attrs["data-station"] === "string")).toBe(true);
  });

  test("red and the colour of a move are only ever a mark's, a flagged box's and the errand's; late is ink", () => {
    const flagged = rules.filter(([, body]) => /--color-(warn|bad)|--pd-move/.test(body)).map(([selector]) => selector);
    expect(flagged.length).toBeGreaterThan(4);
    expect(flagged.filter((s) => !/\.pd-mark\[|\.pd-tile[\w.-]*\[data-mark|\.pd-errand|^\.pd-paint$/.test(s))).toEqual([]);
    for (const late of [".pd-over", ".pd-late"]) {
      expect(rules.find(([s]) => s === late)![1]).toMatch(/var\(--color-fg\)/);
    }
  });
});

describe("no meaning by colour alone", () => {
  test("the marks differ in shape once their colours are taken away, and a flagged box from a plain one", () => {
    const shape = (selector: string): string =>
      (rules.find(([s]) => s === selector)?.[1] ?? "")
        .replace(/background:[^;]*;/g, "background;")
        .replace(/\s+/g, " ")
        .trim();
    const shapes = ['.pd-mark[data-mark="blocked"]', '.pd-mark[data-mark="move"]', ".pd-mark"].map(shape);
    expect(shapes.every(Boolean)).toBe(true);
    expect(new Set(shapes).size).toBe(3);
    expect(rules.find(([s]) => s === ".pd-tile[data-mark]")![1]).toMatch(/0 0 0 5px var\(--color-fg\)/);
  });

  // Forced colours paint every background in the page's ground and drop every shadow.
  test("what a background alone draws is drawn in the reader's own colours too, and a flagged box still differs", () => {
    const block = /@media \(forced-colors: active\) \{([\s\S]*?)\n {2}\}/.exec(css)![1]!;
    const drawn = rules
      .filter(
        ([s, body]) =>
          /^\.pd-[\w-]+(\[data-mark[^\]]*\])?(::before)?$/.test(s) &&
          /background: (?!var\(--color-bg\))/.test(body) &&
          !/border:/.test(body),
      )
      .map(([s]) => s)
      .filter((s) => ![".pd-errand", ".pd-tile[data-mark]"].includes(s));
    expect(drawn).toEqual(
      expect.arrayContaining([".pd-rail", ".pd-rail::before", ".pd-shore", ".pd-trail", ".pd-togo", ".pd-over", ".pd-part", ".pd-line"]),
    );
    expect(drawn.filter((s) => !block.includes(s.replace(/\[.*/, "")))).toEqual([]);
    expect(block).toMatch(/\.pd-tile\[data-mark\] \{ outline:/);
    // A hollow plane is a flight with no day given: the page's own dark or light must not swap the two.
    expect(block).toMatch(/\.pd-plane path \{ fill: CanvasText; stroke: Canvas; \}/);
    expect(block).toMatch(/\.pd-unknown \.pd-plane path \{ fill: Canvas; stroke: CanvasText; \}/);
    expect(block).toMatch(/\.pd-errand:not\(\.pd-calm\) \{ border:/);
  });

  test("a sign that is drawn is not read out as part of a name", () => {
    const signs = [...css.matchAll(/content: "([^"]+)"([^;]*);/g)].map((m) => [m[1], m[2]]);
    expect(signs).toEqual(
      ["+", "−", "›", "›"].flatMap((sign) => [
        [sign, ""],
        [sign, ' / ""'],
      ]),
    );
  });

  test("every mark stands beside the words for it: a verb in the list, a verb in a flagged row", () => {
    const errand = views.errand(d, Date.parse(AT), word);
    const marked = all(errand).filter((n) => n.children.some((c) => typeof c !== "string" && cls(c) === "pd-mark"));
    expect(marked.map((n) => textOf(n))).toEqual([
      "Pay freight: Soundtrack, 2 LPBoxette",
      "Pick up: Zine, issue 39since 9 Dec · Camex",
      "3 wait for your answerIn the chat",
    ]);
    const rows = ["tbilisi", "air", "warehouse", "shipped"].flatMap((station) => having(views.list(station, d, word), "pd-row"));
    const flagged = rows.filter((row) => having(row, "pd-tile")[0]!.attrs["data-mark"]);
    expect(flagged.map((row) => textOf(having(row, "pd-cap")[0]!).split(" · ")[0])).toEqual(["Held at customs", "Pay freight", "Pick up"]);
  });

  test("what is drawn without words is kept from a screen reader", () => {
    const trees = [views.errand(d, Date.parse(AT), word), views.route(d, word), views.list("tbilisi", d, word), views.customs(d, word)];
    const hidden = (n: Node, under = false): El[] => {
      if (typeof n === "string") {
        return [];
      }

      const inside = under || n.attrs["aria-hidden"] === "true";
      const bare = ["pd-tile", "pd-mark", "pd-rail", "pd-air", "pd-limit", "pd-scale"].some((c) => cls(n).split(" ").includes(c));
      return [...(bare && !inside ? [n] : []), ...n.children.flatMap((c) => hidden(c, inside))];
    };
    expect(trees.flat().flatMap((n) => hidden(n))).toEqual([]);
  });
});

describe("a page and an export of different ages", () => {
  const sets = (schema: number | undefined) => ({ ...busy, limits: { ...busy.limits, rows: [{ ...busy.limits.rows[0], schema }] } });

  test("the page holds the number of the export it was written for", () => {
    expect(Number(/const SCHEMA = (\d+);/.exec(page.html)![1])).toBe(SCHEMA);
    expect([views.older({ schema: SCHEMA }), views.older({ schema: SCHEMA + 1 }), views.older({}), views.older(null)]).toEqual([
      false,
      true,
      false,
      false,
    ]);
    expect([views.behind({ schema: SCHEMA }), views.behind({ schema: SCHEMA - 1 }), views.behind({}), views.behind(null)]).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  test("a later export: the page says it is the older of the two, and draws what it can", () => {
    expect(mountPage(sets(SCHEMA)).text("#older, #behind")).toEqual([]);
    const { text } = mountPage(sets(SCHEMA + 1));
    expect(text("#older, #behind")).toEqual(["This page is older than its data and may draw it wrongly. Ask for the page to be updated."]);
    expect(text(".pd-thing")).toEqual(["35 mm lens"]);
  });

  test("an earlier export: it says so and claims nothing", () => {
    const { text } = mountPage(sets(SCHEMA - 1));
    expect(text("#older, #behind")).toEqual(["The data is older than this page, which cannot draw it. Ask for a refresh."]);
    expect(text(".pd-errand, #route, .pd-sec")).toEqual([]);
  });
});

describe("what a section with nothing to say shows", () => {
  const shown = (name: SceneName) => {
    const { document } = mountPage(buildDashboard(scene(name, AT)));
    return [...document.querySelectorAll("#route, .pd-sec")].filter((el) => !el.closest("[hidden]")).map((el) => el.id);
  };

  test("only the places with something at them, and customs only when a parcel pays or is near the line", () => {
    expect(shown("empty")).toEqual([]);
    expect(shown("one")).toEqual(["route", "air"]);
    expect(shown("busy")).toEqual(["route", "tbilisi", "air", "warehouse", "shipped", "customs", "ordered"]);
  });

  test("a narrow page's links go only where there is something", () => {
    const links = (name: SceneName) => mountPage(buildDashboard(scene(name, AT))).text(".pd-link");
    expect(links("one")).toEqual([]);
    expect(links("busy")).toEqual(["Customs 3 at or near the limit"]);
  });
});
