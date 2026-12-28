// The dashboard as one local file (scripts/dashboard/dashboard-page.ts): the page's source, the look as the
// tokens its CSS names, the datasets inline, and the small `dash` of dashboard/local.js. Built
// here and run whole in a stand-in document, scripts in the order a browser runs them.

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boxetteView, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { buildDashboard, NO_EXTRAS, type DashboardInput } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { GUARANTEED_TOKENS, localPage, readLook, type Look } from "../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { SKILL_ROOT } from "./harness.ts";
import { PAGE } from "./page.ts";

const TRACK = "1Z999AA10000002075";
const parcel = (over: Record<string, unknown>) =>
  boxetteView({
    shipmentId: 1,
    commonStatusCode: "COMMON_STATUS_READY_FOR_PICKUP",
    isPaid: true,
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
const exported = (over: Partial<DashboardInput> = {}) => {
  const at = new Date(Date.now() - 3_600_000).toISOString();
  return buildDashboard({
    parcels: [parcel({})],
    forwarders: [{ id: "boxette", name: "Boxette" }],
    line: { limitGel: 300, rates: { USD: 2.5 } },
    ledger: new Map([["boxette:1", moma]]),
    dismissed: [],
    mail: { at, unfiled: [] },
    extras: NO_EXTRAS,
    at,
    ...over,
  });
};

const source = readFileSync(PAGE, "utf8");
const runtime = readFileSync(join(SKILL_ROOT, "dashboard", "local.js"), "utf8");
const look = readLook(readFileSync(join(SKILL_ROOT, "dashboard", "look.json"), "utf8"));
const built = (datasets = exported(), with_: Look = look) => localPage(source, with_, runtime, datasets);

// The file as a browser would run it: the markup in place, then each script in order, `window`'s
// own names in reach as a page's are.
type Open = { window: Window; document: Document; text: (selector: string) => string[] };
function open(html: string, before: (window: Window) => void = () => {}): Open {
  const window = new Window();
  before(window);
  const document = window.document as unknown as Document;
  document.write(html.replace(/<script>[\s\S]*?<\/script>/g, ""));
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
    new Function("window", "document", `with (window) { ${code} }`)(window, document);
  }

  const shown = (el: Element): boolean => !el.closest("[hidden]");
  return {
    window,
    document,
    text: (selector) =>
      [...document.querySelectorAll(selector)].filter(shown).map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim()),
  };
}

describe("the local page", () => {
  test("is one file that loads nothing: no address, no import, and a policy that lets nothing in from outside", () => {
    const html = built();
    expect(html).toStartWith('<!doctype html><html lang="en"><head><meta charset="utf-8">'); // else ₾ is three other letters
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">`,
    );
    // The one address in it is the name of a language, SVG's, which nothing fetches.
    expect(html.replace('"http://www.w3.org/2000/svg"', "")).not.toMatch(/https?:\/\/|<link|src=|@import|url\(/);
  });

  test("drawn whole from the export inline: the verdict, the list, the parcel under its place, and no fault", () => {
    const page = open(built());
    expect(page.text("#dash-error")).toEqual([]);
    expect(page.text(".pd-verdict")).toEqual(["Pick up Umbrella"]);
    expect(page.text("#tbilisi h2")).toEqual(["In Tbilisi 1declared value"]);
    expect(page.text("#tbilisi .pd-row")).toEqual(["UmbrellaPick up · store.moma.org · Boxettedeclared 300.00 ₾"]);
    // What is shown has its placeholder off; a drawing under `hidden` never ran, as the type leaves it.
    expect(page.text(".dash-skeleton")).toEqual([]);
    expect(page.document.title).toBe("Parcels");
    // Nothing is in the air: that section is hidden, and its drawing was never run.
    expect(page.text("#air")).toEqual([]);
    expect(page.document.querySelector('[data-draw="list-air"]')!.classList.contains("dash-skeleton")).toBe(true);
  });

  // An item's title is a shop's text: it is data in a script, never markup.
  test("text from outside cannot close the script it is carried in, and is shown as written", () => {
    const title = `Umbrella</script><img src=x onerror=alert(1)><!--`;
    const html = built(exported({ ledger: new Map([["boxette:1", { ...moma, lines: [{ ...moma.lines[0]!, title }] }]]) }));
    expect(html).not.toContain("</script><img");
    expect(html.match(/<\/script>/g)!.length).toBe(html.match(/<script>/g)!.length);
    const page = open(html);
    expect(page.text("#dash-error")).toEqual([]);
    expect(page.text("#tbilisi .pd-name")).toEqual([title]);
    expect(page.document.querySelectorAll("img").length).toBe(0);
  });

  // Status, a filing and a refresh rewrite the file: coming back to its tab shows what they wrote.
  test("read again from its file each time its tab is shown, and never while hidden; past its entrance no timer runs", () => {
    const d = exported();
    let reloads = 0;
    let state = "visible";
    const timers: string[] = [];
    const page = open(built(d), (w) => {
      Object.defineProperty(w.location, "reload", { value: () => reloads++ });
      Object.defineProperty(w.document, "visibilityState", { get: () => state, configurable: true });
      Object.defineProperty(w, "setInterval", { value: () => timers.push("interval") });
      Object.defineProperty(w, "setTimeout", { value: () => timers.push("timeout") });
      w.localStorage.setItem("parcel-dashboard-entered", d.limits.rows[0]!.exportedAt as string);
    });
    const turn = (to: string): void => {
      state = to;
      page.document.dispatchEvent(new (page.document.defaultView as unknown as typeof globalThis).Event("visibilitychange"));
    };

    turn("hidden");
    expect(reloads).toBe(0);
    turn("visible");
    expect(reloads).toBe(1);
    expect(timers).toEqual([]);
  });

  test("a fault while drawing is said on the page, not left as a blank one", () => {
    const page = open(built().replace("dash.run();", "dash.draw('exported', () => { throw new Error('boom'); }); dash.run();"));
    expect(page.text("#dash-error")).toEqual(["This page could not be drawn: Error: boom"]);
  });
});

describe("with no add-on that budgets", () => {
  test("the page says nothing of a budget; one an add-on read says where each item is budgeted", () => {
    expect(open(built()).text("#tbilisi .pd-item")).toEqual(["Umbrella$80.00"]);
    const d = exported();
    d.lines.rows[0]!.month = "2026-12";
    d.limits.rows[0]!.budget = true;
    const page = open(built(d));
    expect(page.text("#tbilisi .pd-item")).toEqual(["Umbrella · budgeted in Dec 2026$80.00"]);
    expect(page.text("#dash-error")).toEqual([]);
  });
});

// The maintainer, 26-11-2026 and 13-12-2026: a switch between light and dark, the page's own on
// every host. It turns the document by `data-theme` on the root, which the frame's CSS reads here
// and the Data type mirrors into its own attribute.
describe("the theme switch", () => {
  const KEY = "parcel-dashboard-theme";
  const theme = (page: { document: Document }) => page.document.documentElement.getAttribute("data-theme");
  const button = (page: { document: Document }) =>
    page.document.querySelector(".pd-bar .pd-theme") as unknown as { textContent: string; click(): void };

  // The maintainer, 28-12-2026: dark comes first, whatever the system says.
  test("dark until pressed, on a light system too; a press turns the page the other way, says what the next press does, and is kept", () => {
    let storage: Storage | null = null;
    const page = open(built(), (w) => {
      storage = w.localStorage as unknown as Storage;
      Object.defineProperty(w, "matchMedia", { value: () => ({ matches: false, addEventListener() {} }) });
    });
    expect([theme(page), button(page).textContent, storage!.getItem(KEY)]).toEqual(["dark", "Switch to Light", null]);
    button(page).click();
    expect([theme(page), button(page).textContent, storage!.getItem(KEY)]).toEqual(["light", "Switch to Dark", "light"]);
    button(page).click();
    expect([theme(page), button(page).textContent, storage!.getItem(KEY)]).toEqual(["dark", "Switch to Light", "dark"]);
    expect(page.text("#dash-error")).toEqual([]);
  });

  test("paper is light, and the reader's theme and choice are back after it, however often a print is announced", () => {
    let storage: Storage | null = null;
    const page = open(built(), (w) => {
      storage = w.localStorage as unknown as Storage;
    });
    const announce = (name: string) => page.window.dispatchEvent(new page.window.Event(name));
    ["beforeprint", "beforeprint"].forEach(announce);
    expect(theme(page)).toBe("light");
    ["afterprint", "afterprint"].forEach(announce);
    expect([theme(page), storage!.getItem(KEY)]).toEqual(["dark", null]);
    button(page).click();
    ["beforeprint", "afterprint"].forEach(announce);
    expect(theme(page)).toBe("light");
  });

  test("the choice kept from a visit before is the page's theme from its first paint; a kept value that is no theme is ignored", () => {
    const kept = open(built(), (w) => w.localStorage.setItem(KEY, "light"));
    expect([theme(kept), button(kept).textContent]).toEqual(["light", "Switch to Dark"]);
    // The frame applies the kept choice before the page's source, and draws no switch of its own.
    expect(built().indexOf(KEY)).toBeLessThan(built().indexOf('<meta name="dash-one-writer">'));
    expect(built()).not.toContain("dash-theme");
    expect(built().split('pd-theme"').length - 1).toBe(1);
    expect(theme(open(built(), (w) => w.localStorage.setItem(KEY, "sepia;}")))).toBe("dark");
  });

  test("with no frame to apply it, as on the claude.ai page, the page applies a kept choice itself", () => {
    const frameless = built().replace(/(<div id="dash-root">)<script>[\s\S]*?<\/script>/, "$1");
    expect(frameless.indexOf(KEY)).toBeGreaterThan(frameless.indexOf('<meta name="dash-one-writer">'));
    const kept = open(frameless, (w) => w.localStorage.setItem(KEY, "light"));
    expect([theme(kept), button(kept).textContent]).toEqual(["light", "Switch to Dark"]);
    expect(theme(open(frameless, (w) => w.localStorage.setItem(KEY, "sepia;}")))).toBe("dark");
  });

  test("where a local file is refused its storage, the switch still works for the visit", () => {
    const page = open(built(), (w) =>
      Object.defineProperty(w, "localStorage", {
        get() {
          throw new Error("denied");
        },
      }),
    );
    expect(page.text("#dash-error")).toEqual([]);
    button(page).click();
    expect([theme(page), button(page).textContent]).toEqual(["light", "Switch to Dark"]);
    expect(page.text(".pd-verdict")).toEqual(["Pick up Umbrella"]);
  });

  test("a theme its host sets while the page is open changes what the button offers", async () => {
    const page = open(built());
    page.document.documentElement.setAttribute("data-theme", "light");
    await new Promise((done) => setTimeout(done, 0));
    expect(button(page).textContent).toBe("Switch to Dark");
  });
});

describe("the look", () => {
  test("the shipped look is the Data type's own document: a light and a dark palette, corners, four sizes, two faces", () => {
    expect(Object.keys(look)).toEqual(["system", "light", "dark", "corners", "sizes", "fonts"]);
    for (const palette of [look.light, look.dark]) {
      expect(Object.keys(palette)).toEqual(["ground", "card", "text", "muted", "border", "good", "warning", "bad", "charts"]);
      expect([...Object.values(palette).flat()].filter((c) => !/^#[0-9a-f]{6}$/.test(String(c)))).toEqual([]);
    }

    expect(
      Object.values(look.sizes)
        .concat(look.corners)
        .filter((v) => !/^\d+px$/.test(v)),
    ).toEqual([]);
    // No font file loads: each stack ends in faces every reader has.
    expect([look.fonts.text, look.fonts.display].filter((f) => !f.endsWith("sans-serif"))).toEqual([]);
  });

  test("every token the type guarantees is filled, dark and, where the reader chose it, light; the series colours follow the theme too", () => {
    const html = built();
    const dark = /:root\{([^}]*)\}/.exec(html)![1]!;
    const light = /:root\[data-theme="light"\]\{(--[^}]*)\}/.exec(html)![1]!;
    expect(html).not.toContain("prefers-color-scheme");
    const names = (css: string) => css.split(";").map((d) => d.split(":")[0]);
    expect(GUARANTEED_TOKENS.filter((t) => !names(dark).includes(t))).toEqual([]);
    expect(light).toContain(`--color-bg:${look.light.ground}`);
    expect(light).toContain(`--color-warn:${look.light.warning}`);
    expect(dark).toContain(`--cds-font-size-body:${look.sizes.body}`);
    expect(light).toContain(`--dash-chart-0:${look.light.charts[0]}`);
    expect(dark).toContain(`--color-bg:${look.dark.ground}`);
    expect(dark).toContain(`--color-fg:${look.dark.text}`);
    expect(dark).toContain(`--dash-chart-0:${look.dark.charts[0]}`);
    expect(html).toContain(
      '["var(--dash-chart-0)","var(--dash-chart-1)","var(--dash-chart-2)","var(--dash-chart-3)","var(--dash-chart-4)"]',
    );
  });

  test("every token the page's CSS names is one the local page fills, or the page's own", () => {
    const used = [...new Set([...source.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]!))];
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter((t) => !t.startsWith("--pd-") && !(GUARANTEED_TOKENS as readonly string[]).includes(t))).toEqual([]);
  });

  test("a look that is not the type's document is refused by what it lacks, and a value cannot carry CSS of its own", () => {
    expect(() => readLook("{")).toThrow(/look\.json/);
    expect(() => readLook(JSON.stringify({ ...look, dark: undefined }))).toThrow("look.json: dark is missing");
    expect(() => readLook(JSON.stringify({ ...look, light: { ...look.light, ground: "red;} body{display:none" } }))).toThrow(
      "look.json: light.ground is not a colour as #rrggbb",
    );
    expect(() => readLook(JSON.stringify({ ...look, corners: "4px;}" }))).toThrow("look.json: corners is not a length in px");
    expect(() => readLook(JSON.stringify({ ...look, fonts: { ...look.fonts, text: "x;} *{}" } }))).toThrow(
      "look.json: fonts.text is not a list of font names",
    );
  });

  test("a look whose two themes hold different numbers of chart colours is refused, naming both counts", () => {
    const fewer = (theme: "light" | "dark") => ({ ...look, [theme]: { ...look[theme], charts: look[theme].charts.slice(0, 2) } });
    expect(() => readLook(JSON.stringify(fewer("dark")))).toThrow(
      "look.json: light.charts holds 5 colours and dark.charts 2: give both the same number",
    );
    expect(() => readLook(JSON.stringify(fewer("light")))).toThrow(
      "look.json: light.charts holds 2 colours and dark.charts 5: give both the same number",
    );
  });
});
