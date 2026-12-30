// The dashboard page whole, in a stand-in document: what its script does with the type's `dash`
// beyond the views (tests/dashboard-page.test.ts) — which sections show, each single value, the
// states while a source loads or fails, the screens of a narrow page, the place it keeps, and that
// nothing is written outside a drawing.

import { describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { readFileSync } from "node:fs";
import { boxetteView, type ListedParcel } from "../plugin/skills/amanati/scripts/forwarders/boxette/boxette-rules.ts";
import { buildDashboard, NO_EXTRAS, type DashboardInput, type Extras } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { mountPage, PAGE } from "./page.ts";
import { scene } from "./scenes.ts";

const TRACK = "1Z999AA10000002075";
const HOUR_MS = 3_600_000;
// What an add-on names a shop: the rows below read "MoMA".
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

  test("the errand, the day it was drawn, and a station for each place", () => {
    expect(page.text(".pd-verdict")).toEqual(["Only your answer is needed."]);
    expect(page.text(".pd-fresh")[0]).toMatch(/^Parcels · \d{1,2} \w{3}, \d{1,2}:\d{2} (AM|PM)$/);
    expect(page.text(".pd-go")).toEqual(["0 in Tbilisi", "0 in the air", "0 at the warehouse", "2 shipped", "0 not shipped"]);
  });

  test("how often a forwarder's days are right is there to unfold where a flight rests on a record, and only there", () => {
    const sets = buildDashboard(scene("busy", new Date().toISOString()));
    const hidden = () => mountPage(sets).document.querySelector("#records")!.hasAttribute("hidden");
    expect(hidden()).toBe(false);
    sets.flights.rows.forEach((f) => Object.assign(f, { basis: null }));
    expect(hidden()).toBe(true);
  });

  test("a parcel at a stage the page has no place for is still on it", () => {
    const sets = exported();
    expect(mountPage(sets).document.querySelector("#other")!.hasAttribute("hidden")).toBe(true);
    Object.assign(sets.parcels.rows[0]!, { station: "other" });
    const { document, text } = mountPage(sets);
    expect(document.querySelector("#other")!.hasAttribute("hidden")).toBe(false);
    expect(text('[data-draw="list-other"] .pd-name')).toHaveLength(1);
  });

  test("a list for each place there is something at, headed by the summary's count", () => {
    expect(page.text("#main h2")).toEqual(["Shipped 2declared value"]);
    expect(page.text("#shipped .pd-name")).toEqual(["Umbrella", "Parcel from other.example"]);
    const where = [...page.document.querySelectorAll('#shipped [data-field="declaredGel"]')].map((el) => el.getAttribute("data-where"));
    expect(where).toEqual(["ref=boxette:1", "ref=boxette:2"]);
  });

  test("customs, and the rules it is counted by, whose numbers are the export's", () => {
    expect(page.text("#customs li")).toEqual(["Umbrella300.00 ₾At or over 300 ₾: about 74 ₾ VAT and fee."]);
    expect(page.text("#rules p")).toEqual([
      "A parcel declared at or over 300 ₾ pays 18 % VAT and a 20 ₾ fee. Values here are at the National Bank's rate on the day this page was made, 2.5 ₾ per $; customs uses the rate on the day a parcel lands, and may sum same-shop parcels that share a flight.",
    ]);
  });

  // One-writer: outside a drawing a script may set only class, style, hidden and open.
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
  expect([page.document.documentElement.getAttribute("data-theme"), button.textContent]).toEqual(["dark", "Switch to Light"]);
  button.click();
  expect([page.document.documentElement.getAttribute("data-theme"), button.textContent]).toEqual(["light", "Switch to Dark"]);
});

test("a parcel to pick up is the errand, by name, and a flagged row in Tbilisi", () => {
  const page = mountPage(exported({ parcels: [parcel({ commonStatusCode: READY, isPaid: true, declaredUsd: "20.00" })] }));
  expect(page.text(".pd-verdict")).toEqual(["Pick up Umbrella"]);
  expect(page.document.querySelector(".pd-errand")!.getAttribute("data-mark")).toBe("move");
  expect(page.text("#tbilisi .pd-row")).toEqual(["UmbrellaPick up · MoMA · Boxettedeclared 50.00 ₾"]);
  expect(page.document.querySelector("#tbilisi .pd-tile")!.getAttribute("data-mark")).toBe("move");
});

test("past two days the errand says only how old the picture is, in whole days", () => {
  const page = mountPage(exported({}, 75));
  expect(page.text(".pd-errand")[0]).toMatch(/^This picture is 3 days old\.It is the picture of \d{1,2} \w{3}\. Ask for a refresh\.$/);
});

// 21:30 UTC is already the next day in Tbilisi. A fixed time is long past, so the errand is stale and prints the day.
test("the export's day is Tbilisi's, wherever the page is read", () => {
  const at = "2026-10-01T21:30:00Z";
  const page = mountPage(exported({ at, mail: { at, unfiled: [] } }));
  expect(page.text(".pd-errand p")).toEqual(["It is the picture of 2 Oct. Ask for a refresh."]);
  expect(page.text('[data-draw="exported"]')).toEqual(["2 Oct, 1:30 AM"]);
});

describe("while a source loads or fails", () => {
  test("loading keeps the placeholder and claims nothing", () => {
    const page = mountPage(exported(), { parcels: "loading", todo: "loading" });
    expect(page.text('[data-draw="errand"], [data-draw="route"], [data-draw="list-air"]')).toEqual(["", "", ""]);
    expect(page.document.querySelector('[data-draw="errand"]')!.classList.contains("dash-skeleton")).toBe(true);
    expect(page.text(".pd-count")[0]).toBe("—");
  });

  test("a failure says so where the data would be, and the placeholder comes off", () => {
    const page = mountPage(exported(), { parcels: "error" });
    // The next step once, at the top, which any failure but the rates' reaches.
    expect(page.text('[data-draw="errand"], [data-draw="route"]')).toEqual(["Failed to load. Ask for a refresh.", "Failed to load"]);
    expect(page.document.querySelector('[data-draw="errand"]')!.classList.contains("dash-skeleton")).toBe(false);
  });
});

// A stand-in document has no width, so the page is a narrow one unless a test says otherwise.
describe("the screens of a narrow page", () => {
  const frame = () => new Promise((done) => setTimeout(done, 40));
  type Mounted = ReturnType<typeof mountPage>;
  const press = (page: Mounted, selector: string) => (page.document.querySelector(selector) as unknown as { click(): void }).click();
  const at = (page: Mounted) => ({
    away: page.document.querySelector("#pd")!.classList.contains("pd-away"),
    here: [...page.document.querySelectorAll(".pd-here")].map((el) => el.id),
    focus: page.document.activeElement?.textContent?.replace(/\s+/g, " ").trim(),
  });
  const KEY = "parcel-dashboard-place";
  const left = (place: object) => ({ before: (w: Window) => w.sessionStorage.setItem(KEY, JSON.stringify(place)) });
  const source = () => readFileSync(PAGE, "utf8");

  test("a station opens its list, under its heading; the way back returns to the station it was opened from", () => {
    const page = mountPage(exported());
    press(page, '.pd-go[data-to="shipped"]');
    expect(at(page)).toEqual({ away: true, here: ["shipped"], focus: "Shipped 2declared value" });
    page.window.history.replaceState(null, ""); // as in a frame that keeps no history
    press(page, ".pd-back");
    expect(at(page)).toEqual({ away: false, here: [], focus: "2 shipped" });
  });

  test("the browser's own way back does the same, and a step in is a step of its history", () => {
    const page = mountPage(exported());
    const steps: unknown[] = [];
    page.window.history.pushState = (state: unknown) => {
      steps.push(state);
    };
    press(page, '.pd-link[data-to="customs"]');
    expect([steps, at(page).here]).toEqual([[{ pd: "customs" }], ["customs"]]);
    page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: null }));
    expect(at(page)).toEqual({ away: false, here: [], focus: "Customs 1 at or near the limit" });
  });

  test("where the frame refuses a history the screens still work", () => {
    const page = mountPage(exported());
    page.window.history.pushState = () => {
      throw new Error("denied");
    };
    press(page, '.pd-go[data-to="shipped"]');
    expect(at(page).here).toEqual(["shipped"]);
    press(page, ".pd-back");
    expect(at(page).away).toBe(false);
  });

  test("on a wide page a station leads down to its list, and no screen is opened", () => {
    const page = mountPage(exported());
    Object.defineProperty(page.document.querySelector("#pd")!, "clientWidth", { value: 1200 });
    let scrolled = "";
    page.document.querySelector("#shipped")!.scrollIntoView = function (this: Element) {
      scrolled = this.id;
    };
    press(page, '.pd-go[data-to="shipped"]');
    expect([scrolled, at(page)]).toEqual(["shipped", { away: false, here: [], focus: "Shipped 2declared value" }]);
  });

  test("a page read again is where it was left: its screen, its open rows and folds", async () => {
    const d = exported();
    const of = d.limits.rows[0]!.exportedAt;
    const page = mountPage(d, {}, source(), left({ of, screen: "shipped", home: 120, y: 0, open: ["boxette:1", "rules"] }));
    await frame();
    expect(at(page).here).toEqual(["shipped"]);
    const open = [...page.document.querySelectorAll("details")].filter((el) => el.open).map((el) => (el as HTMLElement).dataset.keep);
    expect(open).toEqual(["boxette:1", "rules"]);
  });

  // What needs the reader may have changed since: the new picture opens on it, not on the screen of the old one.
  test("a newer export opens on the home screen, its rows and folds as they were left", async () => {
    const place = { of: "2026-10-01T08:00:00Z", screen: "shipped", home: 120, y: 300, open: ["boxette:1"] };
    const page = mountPage(exported(), {}, source(), {
      before: (w) => {
        left(place).before(w);
        w.history.replaceState({ pd: "shipped" }, "");
      },
    });
    await frame();
    expect(at(page)).toMatchObject({ away: false, here: [] });
    expect([page.window.history.state, page.window.scrollY]).toEqual([null, 0]);
    expect((page.document.querySelector('[data-keep="boxette:1"]') as unknown as { open: boolean }).open).toBe(true);
  });

  test("a reader at the keyboard is back at what had the focus; one who was not is given none", async () => {
    const d = exported();
    const back = async (focus: string | null) => {
      const page = mountPage(
        d,
        {},
        source(),
        left({ of: d.limits.rows[0]!.exportedAt, screen: "shipped", home: 0, y: 0, open: [], focus }),
      );
      await frame();
      return page.document.activeElement?.closest("details")?.getAttribute("data-keep") ?? null;
    };
    const row = '[data-keep="boxette:2"] > summary';
    expect([await back(row), await back('[data-keep="gone"] > summary'), await back(null)]).toEqual(["boxette:2", null, null]);

    const page = mountPage(d);
    const kept = (selector: string) => {
      (page.document.querySelector(selector) as HTMLElement).focus();
      page.window.dispatchEvent(new page.window.Event("pagehide"));
      return JSON.parse(page.window.sessionStorage.getItem(KEY)!).focus;
    };
    const each = [row, '[data-to="shipped"]', "#shipped > h2"];
    expect(each.map(kept)).toEqual(each);
  });

  test("turned from a screen to the wide page, the reader is at that screen's list, not at the top", () => {
    let turn = () => {};
    let width = 390;
    const page = mountPage(exported(), {}, source(), {
      before: (w) =>
        Object.defineProperty(w, "ResizeObserver", {
          value: class {
            constructor(f: () => void) {
              turn = f;
            }
            observe() {}
          },
        }),
    });
    Object.defineProperty(page.document.querySelector("#pd")!, "clientWidth", { get: () => width });
    const scrolled: string[] = [];
    page.document.querySelector("#shipped")!.scrollIntoView = function (this: Element) {
      scrolled.push(this.id);
    };
    const to = (next: number) => {
      width = next;
      turn();
      return scrolled.length;
    };
    expect([to(932), to(390)]).toEqual([0, 0]); // from the home screen: nothing to go to
    press(page, '.pd-go[data-to="shipped"]');
    expect([to(430), to(932), to(1000), to(390), to(932)]).toEqual([0, 1, 1, 1, 2]);
  });

  test("a browser that keeps nothing but its history is still where it was left", async () => {
    const page = mountPage(exported(), {}, source(), {
      before: (w) => {
        w.history.replaceState({ pd: "shipped" }, "");
        Object.defineProperty(w, "sessionStorage", {
          get: () => {
            throw new Error("denied");
          },
        });
      },
    });
    await frame();
    expect(at(page).here).toEqual(["shipped"]);
  });

  test("the reader is taken to the kept place once, and no refresh after moves them", async () => {
    const page = mountPage(exported(), {}, source(), left({ screen: null, home: 0, y: 40, open: [] }));
    const moves: number[] = [];
    page.window.scrollTo = ((_: number, y: number) => void moves.push(y)) as never;
    await frame();
    page.draw();
    await frame();
    expect(moves).toEqual([40]);
  });

  test("the place is kept as the tab is hidden, which a phone may never show again", () => {
    let state = "visible";
    const page = mountPage(exported(), {}, source(), {
      before: (w) => Object.defineProperty(w.document, "visibilityState", { get: () => state }),
    });
    press(page, '.pd-go[data-to="shipped"]');
    expect(page.window.sessionStorage.getItem(KEY)).toBeNull();
    state = "hidden";
    page.document.dispatchEvent(new page.window.Event("visibilitychange") as unknown as Event);
    expect(JSON.parse(page.window.sessionStorage.getItem(KEY)!).screen).toBe("shipped");
  });

  // The claude.ai page is not read again when its tab is come back to, as the local one is.
  test("a page left open says how old its picture has grown once it is shown again, and nothing before that", () => {
    let state = "visible";
    const sets = exported();
    const page = mountPage(sets, {}, source(), {
      before: (w) => Object.defineProperty(w.document, "visibilityState", { get: () => state }),
    });
    const shown = (now: string) => {
      state = now;
      page.document.dispatchEvent(new page.window.Event("visibilitychange") as unknown as Event);
      return page.text(".pd-verdict");
    };
    expect(shown("visible")).toEqual(["Only your answer is needed."]);
    Object.assign(sets.limits!.rows[0]!, { exportedAt: new Date(Date.now() - 75 * HOUR_MS).toISOString() });
    expect(shown("hidden")).toEqual(["Only your answer is needed."]);
    expect(shown("visible")).toEqual(["This picture is 3 days old."]);
  });

  test("paper has what a list folds away, and the page after it is folded as it was", () => {
    const page = mountPage(buildDashboard(scene("many", new Date().toISOString())));
    const folds = () => [...page.document.querySelectorAll("details.pd-fold")].map((el) => el.hasAttribute("open"));
    page.document.querySelector("details.pd-fold")!.setAttribute("open", "");
    const before = folds();
    expect(before.length).toBeGreaterThan(1);
    expect(before.slice(1)).not.toContain(true);
    const announce = (name: string) => page.window.dispatchEvent(new page.window.Event(name));
    ["beforeprint", "beforeprint"].forEach(announce);
    expect(folds()).not.toContain(false);
    announce("afterprint");
    expect(folds()).toEqual(before);
  });

  test("a kept place that cannot be read is no place: the page opens at home", async () => {
    const page = mountPage(exported(), {}, source(), { before: (w) => w.sessionStorage.setItem(KEY, "{oops") });
    await frame();
    expect(at(page)).toMatchObject({ away: false, here: [] });
    expect(page.text('[data-draw="errand"] h1')).toHaveLength(1);
  });

  test("a picture gone old says so on every screen, not at home alone", () => {
    const said = (hoursAgo: number) => mountPage(exported({}, hoursAgo)).document.querySelectorAll(".pd-home .pd-stale").length;
    expect([said(1), said(72)]).toEqual([0, 1]);
    expect(source()).toContain(".pd-away .pd-home:not(:has(.pd-stale))");
  });

  test("a screen whose last parcel is gone since is the home screen, never a blank one", async () => {
    const page = mountPage(exported(), {}, source(), left({ screen: "air", home: 0, y: 0, open: [] }));
    await frame();
    expect(at(page)).toMatchObject({ away: false, here: [] });
  });

  test("the place is kept as the page is left", () => {
    const d = exported();
    const page = mountPage(d);
    press(page, '.pd-go[data-to="shipped"]');
    const row = page.document.querySelector('[data-keep="boxette:1"]') as unknown as { open: boolean; dispatchEvent(e: unknown): void };
    const turn = (open: boolean) => {
      row.open = open;
      row.dispatchEvent(new page.window.Event("toggle"));
      page.window.dispatchEvent(new page.window.Event("pagehide"));
      return JSON.parse(page.window.sessionStorage.getItem(KEY)!);
    };
    expect(turn(true)).toMatchObject({ of: d.limits.rows[0]!.exportedAt, screen: "shipped", open: ["boxette:1"] });
    expect(turn(false)).toMatchObject({ screen: "shipped", open: [] });
  });

  test("a browser that keeps nothing still shows the page", () => {
    const denied = {
      before: (w: Window) =>
        Object.defineProperty(w, "sessionStorage", {
          get() {
            throw new Error("denied");
          },
        }),
    };
    expect(mountPage(exported(), {}, source(), denied as never).text(".pd-verdict")).toEqual(["Only your answer is needed."]);
  });
});
