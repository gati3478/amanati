// The dashboard's motion (docs/DECISIONS.md § The dashboard, 28-12-2026): one entrance for each
// export, and a phone's screens coming in from their side. None for a reader who turned motion off.

import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import type { Window } from "happy-dom";
import { buildDashboard } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { all, dataOf, loadPage, mountPage, type Node } from "./page.ts";
import { scene } from "./scenes.ts";

const AT = "2026-12-12T08:00:00Z";
const KEY = "parcel-dashboard-entered";
const { html, views, word } = loadPage();
const busy = buildDashboard(scene("busy", AT));

beforeAll(() => setSystemTime(new Date(AT)));
afterAll(() => setSystemTime());

type El = Exclude<Node, string>;
const having = (tree: Node | Node[], name: string): El[] =>
  all(tree).filter((n) =>
    String(n.attrs.class ?? "")
      .split(" ")
      .includes(name),
  );
const styleOf = (n: El) => (n.attrs.style ?? {}) as Record<string, string>;

describe("the entrance", () => {
  type Visit = { entering: () => boolean; end: () => void; waits: number[]; kept: () => string | null; show: () => void };
  const visit = (over: { seen?: string; hidden?: boolean; refused?: boolean } = {}): Visit => {
    const ends: (() => void)[] = [];
    const waits: number[] = [];
    let state = over.hidden ? "hidden" : "visible";
    const page = mountPage(busy, {}, html, {
      before: (w: Window) => {
        if (over.seen) {
          w.localStorage.setItem(KEY, over.seen);
        }
        if (over.refused) {
          Object.defineProperty(w, "localStorage", {
            get() {
              throw new Error("denied");
            },
          });
        }
        Object.defineProperty(w.document, "visibilityState", { get: () => state, configurable: true });
        Object.defineProperty(w, "setTimeout", {
          value: (f: () => void, ms: number) => {
            ends.push(f);
            waits.push(ms);
          },
        });
      },
    });
    return {
      entering: () => page.document.querySelector("#pd")!.classList.contains("pd-enter"),
      end: () => ends.forEach((f) => f()),
      waits,
      kept: () => page.window.localStorage.getItem(KEY),
      show: () => {
        state = "visible";
        page.document.dispatchEvent(new page.window.Event("visibilitychange") as unknown as Event);
      },
    };
  };

  test("plays for an export not seen yet, and is kept once it has ended", () => {
    const page = visit();
    expect([page.entering(), page.waits, page.kept()]).toEqual([true, [1600], null]);
    page.end();
    expect([page.entering(), page.kept()]).toEqual([false, AT]);
  });

  test("plays once for each export: not for the one seen, again for a newer", () => {
    expect(visit({ seen: AT }).entering()).toBe(false);
    expect(visit({ seen: "2026-12-11T08:00:00Z" }).entering()).toBe(true);
  });

  test("an export that comes while the page is open plays; the same one drawn again does not", () => {
    const sets = structuredClone(busy);
    const page = mountPage(sets, {}, html, { before: (w) => Object.defineProperty(w, "setTimeout", { value: (f: () => void) => f() }) });
    const played = () => page.window.localStorage.getItem(KEY);
    expect(played()).toBe(AT);
    page.window.localStorage.removeItem(KEY);
    page.draw();
    expect(played()).toBeNull();
    sets.limits.rows[0]!.exportedAt = "2026-12-12T08:05:00Z";
    page.draw();
    expect(played()).toBe("2026-12-12T08:05:00Z");
  });

  test("waits for a tab opened out of sight, and a browser that keeps nothing still ends it", () => {
    const page = visit({ hidden: true });
    expect([page.entering(), page.waits]).toEqual([false, []]);
    page.show();
    page.show();
    expect([page.entering(), page.waits]).toEqual([true, [1600]]);

    const refused = visit({ refused: true });
    expect(refused.entering()).toBe(true);
    refused.end();
    expect(refused.entering()).toBe(false);
  });

  test("a plane and its trail set out from where the flight took off, and stay together", () => {
    const lanes = having(views.air(dataOf(busy), word), "pd-lane");
    const drawn = lanes.map((lane) => {
      const [air] = having(lane, "pd-air");
      const trail = having(lane, "pd-trail")[0];
      return [
        having(lane, "pd-unknown").length > 0,
        +(+styleOf(air!)["--pd-flown"]! * 100).toFixed(1),
        trail ? +parseFloat(styleOf(trail).width!).toFixed(1) : null,
      ];
    });
    expect(drawn.filter(([unknown]) => !unknown).length).toBe(3);
    for (const [unknown, flown, trail] of drawn) {
      expect(unknown ? trail : flown).toBe(unknown ? null : trail);
    }
    expect(lanes.map((lane) => styleOf(lane)["--pd-l"])).toEqual(["0", "1", "2", "3"]);
  });

  test("nothing is played before there are parcels to play with", () => {
    const early = mountPage(busy, { flights: "loading" }, html, {
      before: (w) => Object.defineProperty(w, "setTimeout", { value: () => 0 }),
    });
    expect(early.document.querySelector("#pd")!.classList.contains("pd-enter")).toBe(false);
  });

  test("boxes and lanes past the tenth and the fifth arrive with them, so a full page takes no longer", () => {
    const many = dataOf(buildDashboard(scene("many", AT)));
    const steps = (nodes: El[], name: string) => Math.max(...nodes.map((n) => +styleOf(n)[name]!));
    const route = views.route(many, word);
    expect(having(route, "pd-tile").length).toBeGreaterThan(20);
    const shipped = { ...many, parcels: Array.from({ length: 20 }, () => ({ ...many.parcels[0]!, station: "shipped" })) };
    expect(steps(having(views.route(shipped, word), "pd-tile"), "--pd-i")).toBe(10);
    const lane = many.flights[0]!;
    const crowded = { ...many, flights: Array.from({ length: 9 }, (_, n) => ({ ...lane, lane: `x${n}` })) };
    expect(having(views.air(crowded, word), "pd-lane").map((n) => styleOf(n)["--pd-l"])).toEqual([
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "5",
      "5",
      "5",
    ]);
  });
});

describe("the styles", () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!.replace(/\/\*[\s\S]*?\*\//g, "");
  const open = css.indexOf("@media (prefers-reduced-motion: no-preference) {");
  const close = css.indexOf("@keyframes");
  const moving = css.slice(open, close);

  test("everything that moves is behind the reader's own setting, and nothing but place, size and opacity moves", () => {
    expect(css.slice(0, open) + css.slice(css.lastIndexOf("@keyframes"))).not.toMatch(/[\s;{](animation|transition)[\w-]*:/);
    const frames = [...css.matchAll(/@keyframes ([\w-]+) \{ from \{([^}]*)\} \}/g)];
    expect(frames.length).toBe(css.split("@keyframes").length - 1);
    const moved = frames.flatMap(([, , body]) => body!.split(";").map((x) => x.split(":")[0]!.trim())).filter(Boolean);
    expect([...new Set(moved)].sort()).toEqual(["opacity", "scale", "translate"]);
    expect(moving).toContain(".pd-air:not(.pd-unknown) > :is(.pd-plane, .pd-cargo)");
  });

  test("a plane sets out from behind where it stands, toward Tbilisi", () => {
    expect(css).toContain("@keyframes pd-glide { from { opacity: 0; translate: calc(var(--pd-flown) * -100cqw); } }");
  });

  // Seen 28-12-2026: a phone's page 16 px too wide for the quarter second a screen comes in.
  test("a screen coming in from its side makes the page no wider", () => {
    expect(css).toContain(".pd-in, .pd-out { overflow-x: clip; }");
  });

  test("the entrance's last movement ends as its class comes off", () => {
    const latest: Record<string, number> = { "--pd-s": 4, "--pd-i": 10, "--pd-l": 5 };
    const ms = (text: string): number =>
      new Function(
        `return ${text
          .replace(/var\((--pd-[sil])[^)]*\)/g, (_, name: string) => String(latest[name]))
          .replace(/calc/g, "")
          .replace(/(\d)ms/g, "$1")}`,
      )() as number;
    const wait = ms(/--pd-wait: ([^;]+);/.exec(moving)![1]!);
    const ends = [
      ...moving.matchAll(/\.pd-enter [^{}]*\{[^{}]*animation: [\w-]+ (\d+)ms (?:linear|var\(--pd-ease\)) (.+?) backwards;/g),
    ].map(([, long, delay]) => +long! + ms(delay!.replace(/var\(--pd-wait\)/g, String(wait))));
    expect(ends).toEqual([840, 1300, 1300, 1300, 1600]);
  });
});

describe("a phone's screens", () => {
  const ways = (page: ReturnType<typeof mountPage>) =>
    [...page.document.querySelector("#pd")!.classList].filter((c) => c === "pd-in" || c === "pd-out");
  const press = (page: ReturnType<typeof mountPage>, selector: string) =>
    (page.document.querySelector(selector) as unknown as { click(): void }).click();
  const refused = (page: ReturnType<typeof mountPage>) => {
    page.window.history.pushState = () => {
      throw new Error("refused");
    };
  };

  test("one opened comes in from the right, the way back from the left; the page as it opens has neither", () => {
    const page = mountPage(busy);
    refused(page);
    expect(ways(page)).toEqual([]);
    press(page, '[data-to="air"]');
    expect(ways(page)).toEqual(["pd-in"]);
    press(page, ".pd-back");
    expect(ways(page)).toEqual(["pd-out"]);
  });

  test("a way back the browser has drawn itself, a swipe, is not drawn twice", () => {
    const page = mountPage(busy);
    refused(page);
    const back = (drawn: boolean) => {
      press(page, '[data-to="air"]');
      const e = new page.window.PopStateEvent("popstate", { state: null });
      Object.defineProperty(e, "hasUAVisualTransition", { value: drawn });
      page.window.dispatchEvent(e);
      return ways(page);
    };
    expect([back(false), back(true)]).toEqual([["pd-out"], []]);
  });
});
