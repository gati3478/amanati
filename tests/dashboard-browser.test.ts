// The dashboard in a real Chromium, for what only a browser decides: which screen of a phone's page
// is seen, where the reader's place is on return, and what the CSS draws a meaning with. The other
// tests read its trees and its text, and pass with a phone's way back hidden (seen 28-12-2026).
// Skipped where no Chromium is installed, and on GitHub's machine, whose own cannot start its
// sandbox. It opens a file, and nothing on the network.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { launchHeadless, type Headless } from "../plugin/skills/amanati/scripts/browser/browser-launch.ts";
import { buildDashboard } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { localPage, readLook, withPanels } from "../plugin/skills/amanati/scripts/dashboard/dashboard-page.ts";
import { chromiumAt } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { SKILL_ROOT } from "./harness.ts";
import { scene } from "./scenes.ts";

const CHROMIUM = chromiumAt(process.platform, existsSync);
const DASHBOARD = join(SKILL_ROOT, "dashboard");
const PHONE = 390;
const TABLET = 800;
const WIDE = 1440;
const HEIGHT = 844;
const START_MS = 30_000;
const TEST_MS = 20_000;
// A window lower than any screen, so each can be scrolled, and a page told that the browser gives no
// scroll back: a frame may not, and then the page's own is all there is.
const LOW = 300;
const UNHELPED = '(history.scrollRestoration = "manual")';
// An add-on's section, which a day with nothing on its way still shows.
const PANEL = '<section class="pd-sec" id="extra"><h2>Extra</h2></section>';
const WAIT_MS = 5_000;
const POLL_MS = 20;

type Reader = { width: number; height?: number; timezone?: string; day?: "busy" | "evening" | "empty" };
type Page = {
  run: <T>(expression: string) => Promise<T>;
  until: (expression: string) => Promise<void>;
  send: (method: string, params?: object) => Promise<Record<string, unknown>>;
  reload: () => Promise<void>;
  close: () => void;
};

describe.skipIf(!existsSync(CHROMIUM) || Boolean(process.env.CI))("the page in a real browser", () => {
  let browser: Headless;
  let urls: Record<NonNullable<Reader["day"]>, string>;

  beforeAll(async () => {
    const shipped = (name: string) => readFileSync(join(DASHBOARD, name), "utf8");
    const dir = mkdtempSync(join(tmpdir(), "amanati-page-"));
    const pageOf = (day: NonNullable<Reader["day"]>): string => {
      const sets = buildDashboard(scene(day, new Date().toISOString()));
      const file = join(dir, `${day}.html`);
      writeFileSync(file, localPage(withPanels(shipped("index.html"), [PANEL]), readLook(shipped("look.json")), shipped("local.js"), sets));
      return pathToFileURL(file).href;
    };
    urls = { busy: pageOf("busy"), evening: pageOf("evening"), empty: pageOf("empty") };
    browser = await launchHeadless(CHROMIUM);
  }, START_MS);

  afterAll(() => browser?.stop());

  // The page as a reader has it, in a tab of its own. Motion is off, so each thing stands where it ends.
  const open = async ({ width, height = HEIGHT, timezone = "Asia/Tbilisi", day = "busy" }: Reader): Promise<Page> => {
    const target = (await (await fetch(`${browser.base}/json/new?about:blank`, { method: "PUT" })).json()) as {
      webSocketDebuggerUrl: string;
    };
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, failed) => {
      socket.onopen = done;
      socket.onerror = failed;
    });

    const waiting = new Map<number, (answer: { result?: Record<string, unknown>; error?: { message: string } }) => void>();
    socket.onmessage = (m) => {
      const answer = JSON.parse(String(m.data));
      waiting.get(answer.id)?.(answer);
    };
    let sent = 0;
    const send: Page["send"] = (method, params = {}) =>
      new Promise((done, failed) => {
        const id = ++sent;
        waiting.set(id, ({ result, error }) => (error ? failed(new Error(`${method}: ${error.message}`)) : done(result!)));
        socket.send(JSON.stringify({ id, method, params }));
      });

    const run: Page["run"] = async <T>(expression: string) => {
      const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error(`in the page: ${JSON.stringify(r.exceptionDetails)}`);
      }

      return (r.result as { value: T }).value;
    };
    const until: Page["until"] = async (expression) => {
      const end = Date.now() + WAIT_MS;
      while (!(await run<boolean>(`Boolean(${expression})`))) {
        if (Date.now() > end) {
          throw new Error(`never came: ${expression}`);
        }

        await Bun.sleep(POLL_MS);
      }
    };
    // A page left is marked, so the wait is for the next one.
    const go = async (method: string, params?: object): Promise<void> => {
      await run("(window.left = true)");
      await send(method, params);
      await until(`!window.left && document.readyState === "complete" && document.querySelector(".pd-errand, .pd-verdict")`);
      // The place is given back a frame after the page is drawn.
      await run(FRAMES);
    };

    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width === PHONE });
    await send("Emulation.setTimezoneOverride", { timezoneId: timezone });
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await go("Page.navigate", { url: urls[day] });
    return { run, until, send, reload: () => go("Page.reload"), close: () => socket.close() };
  };

  const SEEN = "(el) => el.getClientRects().length > 0";
  const PLACE = `(() => ({
    screens: [...document.querySelectorAll(".pd-screen")].filter(${SEEN}).map((el) => el.id),
    home: [...document.querySelectorAll(".pd-home")].some(${SEEN}),
    back: (${SEEN})(document.querySelector(".pd-back")),
    y: Math.round(window.scrollY),
  }))()`;
  type Place = { screens: string[]; home: boolean; back: boolean; y: number };
  const press = (selector: string) => `document.querySelector(${JSON.stringify(selector)}).click()`;
  const FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
  const HOME = `!document.querySelector(".pd-away")`;

  test(
    "a phone gets a page of its own width, a margin at its sides, its letters right and nothing of what is hidden",
    async () => {
      for (const width of [PHONE, TABLET, WIDE]) {
        const page = await open({ width });
        const seen = await page.run<Record<string, unknown>>(`({
          width: window.innerWidth,
          sideways: document.documentElement.scrollWidth > window.innerWidth,
          margin: document.querySelector(".pd-page").getBoundingClientRect().left >= 16,
          letters: document.characterSet,
          hidden: [...document.querySelectorAll("[hidden]")].filter(${SEEN}).length,
          forReaders: [...document.querySelectorAll(".pd-sr")].every((el) => el.offsetWidth <= 1 && el.offsetHeight <= 1),
        })`);
        page.close();
        expect(seen).toEqual({ width, sideways: false, margin: true, letters: "UTF-8", hidden: 0, forReaders: true });
      }
    },
    TEST_MS,
  );

  test(
    "each place opens alone and at its top, with a way back in view, which returns to where the page stood and adds no step",
    async () => {
      for (const width of [PHONE, TABLET]) {
        const page = await open({ width, height: LOW });
        await page.run(UNHELPED);
        const steps = await page.run<number>("history.length");
        const places = await page.run<string[]>(
          `[...new Set([...document.querySelectorAll("[data-to]")].filter((el) => el.dataset.to && (${SEEN})(el)).map((el) => el.dataset.to))]`,
        );
        expect(places).toEqual(expect.arrayContaining(["tbilisi", "air", "warehouse", "shipped", "ordered", "customs"]));
        for (const id of places) {
          await page.run("window.scrollTo(0, 150)");
          await page.run(press(`[data-to="${id}"]`));
          expect(await page.run<Place>(PLACE)).toEqual({ screens: [id], home: false, back: true, y: 0 });
          await page.run(press(".pd-back"));
          await page.until(HOME);
          expect(await page.run<Place>(PLACE)).toEqual({ screens: [], home: true, back: false, y: 150 });
        }
        expect(await page.run<number>("history.length")).toBeLessThanOrEqual(steps + 1);
        page.close();
      }
    },
    TEST_MS,
  );

  test(
    "the browser's back and forward go the same way, and a reload stays on the screen, as far down as it was",
    async () => {
      const page = await open({ width: PHONE, height: LOW });
      await page.run(UNHELPED);
      await page.run(press('[data-to="air"]'));
      await page.run("history.back()");
      await page.until(HOME);
      await page.run("history.forward()");
      await page.until('document.querySelector("#air.pd-here")');
      expect(await page.run<string>("document.activeElement.textContent")).toStartWith("In the air");
      await page.run("(document.querySelectorAll('#air details').forEach((d) => { d.open = true; }), window.scrollTo(0, 120))");
      await page.reload();
      expect(await page.run<Place>(PLACE)).toEqual({ screens: ["air"], home: false, back: true, y: 120 });
      page.close();
    },
    TEST_MS,
  );

  test(
    "forward on a page turned wide since moves no focus out of sight",
    async () => {
      const page = await open({ width: TABLET, height: LOW });
      await page.run(press('[data-to="shipped"]'));
      await page.run("history.back()");
      await page.until(HOME);
      await page.send("Emulation.setDeviceMetricsOverride", { width: WIDE, height: LOW, deviceScaleFactor: 1, mobile: false });
      await page.until(`window.innerWidth === ${WIDE}`);
      await page.run(FRAMES); // the turn is over before the reader goes forward
      await page.run("history.forward()");
      await page.until("history.state && history.state.pd");
      await page.run(FRAMES);
      expect(await page.run<boolean>('document.activeElement.closest("#shipped") === null')).toBe(true);
      page.close();
    },
    TEST_MS,
  );

  test(
    "a page turned between wide and narrow stays at the list it was asked for, unless the reader has left it",
    async () => {
      const page = await open({ width: 1180, height: LOW });
      const turn = async (width: number): Promise<void> => {
        await page.send("Emulation.setDeviceMetricsOverride", { width, height: LOW, deviceScaleFactor: 1, mobile: false });
        await page.until(`window.innerWidth === ${width}`);
        await page.run(FRAMES);
      };
      const top = `Math.abs(document.querySelector("#warehouse").getBoundingClientRect().top)`;
      await page.run(press('.pd-go[data-to="warehouse"]'));
      await page.run(FRAMES);
      await turn(TABLET);
      expect(await page.run<Place>(PLACE)).toEqual({ screens: ["warehouse"], home: false, back: true, y: 0 });
      await turn(1180);
      expect(await page.run<number>(top)).toBeLessThanOrEqual(1);
      await page.run("window.scrollTo(0, 0)");
      await page.run(FRAMES);
      await turn(TABLET);
      expect(await page.run<Place>(PLACE)).toMatchObject({ screens: ["warehouse"] });
      page.close();

      const left = await open({ width: 1180, height: LOW });
      await left.run(press('.pd-go[data-to="warehouse"]'));
      await left.run(FRAMES);
      await left.run("window.scrollTo(0, 0)");
      await left.run(FRAMES);
      await left.send("Emulation.setDeviceMetricsOverride", { width: TABLET, height: LOW, deviceScaleFactor: 1, mobile: false });
      await left.until(`window.innerWidth === ${TABLET}`);
      await left.run(FRAMES);
      expect(await left.run<Place>(PLACE)).toMatchObject({ screens: [], home: true });
      // One they went back from is left too, though a turn had kept it once and it is still in view.
      await left.run(press('.pd-go[data-to="shipped"]'));
      await left.run(FRAMES);
      const turned = async (width: number): Promise<void> => {
        await left.send("Emulation.setDeviceMetricsOverride", { width, height: 3000, deviceScaleFactor: 1, mobile: false });
        await left.until(`window.innerWidth === ${width}`);
        await left.run(FRAMES);
      };
      await turned(1180);
      await turned(TABLET);
      expect(await left.run<Place>(PLACE)).toMatchObject({ screens: ["shipped"] });
      await left.run(press(".pd-back"));
      await left.until(HOME);
      await turned(1180);
      await turned(TABLET);
      expect(await left.run<Place>(PLACE)).toMatchObject({ screens: [], home: true });
      left.close();
    },
    TEST_MS,
  );

  test(
    "the focus the keyboard moves is seen: whole at the page's edge, and on the heading a station leads to",
    async () => {
      const page = await open({ width: PHONE });
      const key = async (name: string, code: number, text?: string): Promise<void> => {
        for (const type of ["keyDown", "keyUp"]) {
          await page.send("Input.dispatchKeyEvent", {
            type,
            key: name,
            code: name,
            windowsVirtualKeyCode: code,
            ...(type === "keyDown" && text ? { text } : {}),
          });
        }
      };
      const ring = `getComputedStyle(document.activeElement).outlineStyle + " " + document.activeElement.tagName`;
      const cut = `getComputedStyle(document.querySelector("#pd")).overflowX`;
      while (!(await page.run<boolean>(`document.activeElement.matches('[data-to="tbilisi"]')`))) {
        await key("Tab", 9);
      }
      expect([await page.run(ring), await page.run(cut)]).toEqual(["solid BUTTON", "visible"]);
      await key("Enter", 13, "\r");
      expect(await page.run<Place>(PLACE)).toMatchObject({ screens: ["tbilisi"] });
      expect([await page.run(ring), await page.run(cut)]).toEqual(["solid H2", "visible"]);
      page.close();
      // A finger's press moves the focus too, and draws nothing.
      const touched = await open({ width: PHONE });
      await touched.run(press('[data-to="tbilisi"]'));
      expect(await touched.run<string>(ring)).toBe("none H2");
      touched.close();
    },
    TEST_MS,
  );

  test(
    "on a wide page the places are named over what stands at them, on one line, however many flights there are",
    async () => {
      const page = await open({ width: WIDE });
      const [names, below] = await page.run<[number[], boolean]>(`(() => {
        const box = (el) => el.getBoundingClientRect();
        const names = [...document.querySelectorAll("#route .pd-go")].map((el) => Math.round(box(el).top));
        const things = [...document.querySelectorAll("#route .pd-tiles, #route .pd-lanes")].filter((el) => box(el).height > 0);
        return [names, things.length > 0 && things.every((el) => box(el).top > box(el.closest(".pd-st").querySelector(".pd-go")).bottom)];
      })()`);
      page.close();
      expect(new Set(names).size).toBe(1);
      expect(below).toBe(true);
    },
    TEST_MS,
  );

  test(
    "no two sections touch at any width, the wide page's columns are one pair, and the switch stays beside the way back",
    async () => {
      const page = await open({ width: WIDE });
      const at = (width: number, mobile = false) =>
        page.send("Emulation.setDeviceMetricsOverride", { width, height: HEIGHT, deviceScaleFactor: 1, mobile });
      for (const width of [PHONE, TABLET, 945, 1024, WIDE]) {
        await at(width);
        await page.run(FRAMES);
        const gaps = await page.run<number[]>(`(() => {
          const boxes = [...document.querySelectorAll(".pd-sec")].map((el) => el.getBoundingClientRect()).filter((b) => b.height > 0);
          const over = (a, b) => a.left < b.right && b.left < a.right;
          return boxes.flatMap((a) => boxes.filter((b) => b.top > a.top && over(a, b)).map((b) => Math.round(b.top - a.bottom)));
        })()`);
        expect(gaps.filter((gap) => gap < 24)).toEqual([]);
      }

      const left = (selector: string) => `document.querySelector("${selector}").getBoundingClientRect().left`;
      expect(await page.run<number>(`Math.abs(${left(".pd-more")} - ${left("#customs")})`)).toBeLessThan(1);
      page.close();
      const phone = await open({ width: PHONE });
      await phone.send("Emulation.setDeviceMetricsOverride", { width: 320, height: HEIGHT, deviceScaleFactor: 1, mobile: true });
      await phone.run(press('[data-to="air"]'));
      const beside = await phone.run<boolean>(
        `document.querySelector(".pd-theme").getBoundingClientRect().top < document.querySelector(".pd-back").getBoundingClientRect().bottom`,
      );
      phone.close();
      expect(beside).toBe(true);
    },
    TEST_MS,
  );

  test(
    "a wide page shows every list at once and no way back; Tbilisi is the route's end there, and a phone's first place",
    async () => {
      const order = `[...document.querySelectorAll(".pd-st")].map((el) => [el.dataset.station, el.getBoundingClientRect()])`;
      const wide = await open({ width: WIDE });
      const all = await wide.run<Place>(PLACE);
      expect([all.home, all.back, all.screens]).toEqual([true, false, expect.arrayContaining(["tbilisi", "air", "customs", "ordered"])]);
      expect(await wide.run<string>(`${order}.sort((a, b) => a[1].left - b[1].left).at(-1)[0]`)).toBe("tbilisi");
      wide.close();
      const phone = await open({ width: PHONE });
      expect(await phone.run<string>(`${order}.sort((a, b) => a[1].top - b[1].top)[0][0]`)).toBe("tbilisi");
      phone.close();
    },
    TEST_MS,
  );

  test(
    "what blocks is red, a move is filled and a yes is a ring, Tbilisi's shore is green, a flight with no day is hollow, a zero is marked",
    async () => {
      const page = await open({ width: WIDE });
      for (const theme of ["dark", "light"]) {
        const drawn = await page.run<Record<string, unknown>>(`(() => {
          document.documentElement.setAttribute("data-theme", "${theme}");
          const probe = document.querySelector(".pd").appendChild(document.createElement("i"));
          const token = (name) => { probe.style.color = \`var(\${name})\`; return getComputedStyle(probe).color; };
          const of = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
          const hole = (mark) => { probe.style.color = getComputedStyle(document.querySelector(\`.pd-tile[data-mark="\${mark}"]\`)).getPropertyValue("--pd-hole"); return getComputedStyle(probe).color; };
          const seen = {
            blockedTile: hole("blocked") === token("--color-bad"),
            blockedErrand: of('.pd-errand[data-mark="blocked"]', "boxShadow").includes(token("--color-bad")),
            move: of('.pd-mark[data-mark="move"]', "backgroundColor") !== "rgba(0, 0, 0, 0)",
            yes: of('.pd-mark[data-mark="yes"]', "backgroundColor") === "rgba(0, 0, 0, 0)",
            shore: of(".pd-shore", "backgroundColor") === token("--color-ok"),
            hollow: of(".pd-unknown .pd-plane path", "fill") === token("--color-bg"),
            solid: of(".pd-air:not(.pd-unknown) .pd-plane path", "fill") === token("--color-fg"),
            zero: of(".pd-page", "fontVariantNumeric").includes("slashed-zero"),
          };
          probe.remove();
          return seen;
        })()`);
        expect(drawn).toEqual({
          blockedTile: true,
          blockedErrand: true,
          move: true,
          yes: true,
          shore: true,
          hollow: true,
          solid: true,
          zero: true,
        });
      }
      page.close();
    },
    TEST_MS,
  );

  test(
    "a phone says the day a flight flew only where that tells two apart, a wider page always",
    async () => {
      const flew = `[...document.querySelectorAll(".pd-lane-text")].map((el) => el.firstElementChild.innerText)`;
      const read = async (width: number): Promise<string[]> => {
        const page = await open({ width });
        const lanes = await page.run<string[]>(flew);
        page.close();
        return lanes.map((text) => text.replace(/\d+\s\w+$/, "").trim());
      };
      expect(await read(PHONE)).toEqual(["Boxette, flew", "USA2Georgia", "Boxette, flew", "Camex, flew"]);
      expect(await read(TABLET)).toEqual(["Boxette, flew", "USA2Georgia, flew", "Boxette, flew", "Camex, flew"]);
    },
    TEST_MS,
  );

  test(
    "with nothing on its way, a wide page's sections stand under its headline; else beside the lists",
    async () => {
      const edges = `["#extra", ".pd-verdict"].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().left))`;
      const read = async (day: "empty" | "busy"): Promise<number[]> => {
        const page = await open({ width: WIDE, day });
        const [section, headline] = await page.run<number[]>(edges);
        page.close();
        return [section!, headline!];
      };
      const [section, headline] = await read("empty");
      expect(section).toBe(headline!);
      expect((await read("busy"))[0]).toBeGreaterThan(WIDE / 2);
    },
    TEST_MS,
  );

  // Each of these was taken out of the page on 28-12-2026, and every other test passed.
  test(
    "what a drawing says with a shape, a pattern or an ink is there to be seen",
    async () => {
      const page = await open({ width: WIDE });
      const seen = await page.run<Record<string, unknown>>(`(() => {
        const css = (selector) => getComputedStyle(document.querySelector(selector));
        const colours = (selector) => new Set([...document.querySelectorAll(selector)].map((el) => getComputedStyle(el).backgroundColor)).size;
        const mark = (kind) => {
          const el = document.querySelector(".pd").appendChild(document.createElement("i"));
          el.className = "pd-mark";
          el.dataset.mark = kind;
          const { borderRadius } = getComputedStyle(el);
          el.remove();
          return borderRadius;
        };
        const stations = [...document.querySelectorAll(".pd-st")].map((el) => [el.getBoundingClientRect().left, el.dataset.station]);
        // One held on its way keeps its box and its red, in the middle of its lane.
        const aboard = document.querySelector(".pd-cargo .pd-tile");
        aboard.dataset.mark = "blocked";
        const inItsMiddle = () => {
          const [tile, lane] = [aboard, aboard.closest(".pd-air")].map((el) => el.getBoundingClientRect());
          return Math.abs(tile.top + tile.height / 2 - (lane.top + lane.height / 2)) <= 1;
        };
        const behind = inItsMiddle();
        aboard.parentElement.classList.add("pd-ahead"); // where a plane has only just left
        const ahead = inItsMiddle();
        aboard.parentElement.classList.remove("pd-ahead");
        return {
          heldInTheAir: getComputedStyle(aboard).backgroundColor !== getComputedStyle(aboard).color,
          inItsMiddle: [behind, ahead],
          daysItMayLand: css(".pd-band").height !== "0px" && css(".pd-band").backgroundColor !== "rgba(0, 0, 0, 0)",
          customsLine: css(".pd-line").backgroundColor === css(".pd-page").color,
          blockedIsNoDisc: mark("blocked") !== mark("move"),
          daysToGo: css(".pd-togo").backgroundImage.startsWith("repeating-linear-gradient"),
          tetri: parseFloat(css(".pd-tetri").fontSize) >= 11,
          partsApart: colours(".pd-part") > 1,
          notShippedIsHollow: css(".pd-dashed").fill === "none",
          route: stations.sort((a, b) => a[0] - b[0]).map(([, station]) => station),
          browsersOwnParts: css(":root").colorScheme,
        };
      })()`);
      page.close();
      expect(seen).toEqual({
        heldInTheAir: true,
        inItsMiddle: [true, true],
        daysItMayLand: true,
        customsLine: true,
        blockedIsNoDisc: true,
        daysToGo: true,
        tetri: true,
        partsApart: true,
        notShippedIsHollow: true,
        route: ["ordered", "shipped", "warehouse", "air", "tbilisi"],
        browsersOwnParts: "dark",
      });
    },
    TEST_MS,
  );

  test(
    "the errand's words are read on its colour, a finger anywhere on a station opens it, and a title turns no words around it",
    async () => {
      const page = await open({ width: PHONE, day: "evening" });
      const ink = await page.run<Record<string, unknown>>(`(() => {
        const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        const light = (colour) => {
          canvas.fillStyle = colour;
          canvas.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...canvas.getImageData(0, 0, 1, 1).data].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const { color, backgroundColor } = getComputedStyle(document.querySelector('.pd-errand[data-mark="move"]'));
        const [dim, bright] = [light(color), light(backgroundColor)].sort((a, b) => a - b);
        return {
          readable: (bright + 0.05) / (dim + 0.05) >= 4.5,
          titleApart: getComputedStyle(document.querySelector('.pd-errand [data-field="name"]')).unicodeBidi,
        };
      })()`);
      page.close();
      expect(ink).toEqual({ readable: true, titleApart: "isolate" });

      const busy = await open({ width: PHONE });
      const under = await busy.run<boolean[]>(`[...document.querySelectorAll(".pd-st:not(.pd-none)")].map((station) => {
        station.scrollIntoView({ block: "center" });
        const { right, bottom } = station.getBoundingClientRect();
        return document.elementFromPoint(right - 4, bottom - 4)?.closest("button")?.dataset.to === station.dataset.station;
      })`);
      busy.close();
      expect(under).toEqual(under.map(() => true));
      expect(under.length).toBeGreaterThan(3);
    },
    TEST_MS,
  );

  test(
    "a page drawn again, with more above what is being read, leaves the reader where they were",
    async () => {
      for (const width of [PHONE, WIDE]) {
        const page = await open({ width, height: LOW });
        const moved = await page.run<number>(`(async () => {
          // An engine that holds no place by itself, as Safari's was seen not to.
          document.documentElement.style.overflowAnchor = "none";
          const read = document.querySelector("${width === PHONE ? "#to-customs" : "#shipped"}");
          window.scrollTo(0, window.scrollY + read.getBoundingClientRect().top + 20);
          const top = read.getBoundingClientRect().top;
          const drawn = window.dash.draw;
          drawn("errand", (el) => el.append(Object.assign(document.createElement("p"), { style: "height: 90px" })));
          window.dash.run();
          await ${FRAMES};
          return Math.abs(Math.round(read.getBoundingClientRect().top - top));
        })()`);
        page.close();
        expect(moved).toBeLessThanOrEqual(1);
      }
    },
    TEST_MS,
  );

  test(
    "a plane stands on its day, its parcels behind it",
    async () => {
      const page = await open({ width: WIDE });
      const off = await page.run<
        { plane: number; behind: boolean; clear: boolean }[]
      >(`[...document.querySelectorAll(".pd-air")].map((air) => {
        const lane = air.getBoundingClientRect();
        const plane = air.querySelector(".pd-plane");
        const box = plane.getBoundingClientRect();
        const cargo = air.querySelector(".pd-cargo:not(.pd-ahead)");
        return {
          plane: Math.round(box.left + box.width / 2 - lane.left - (parseFloat(plane.style.left) / 100) * lane.width),
          behind: !cargo || cargo.getBoundingClientRect().right <= box.left + box.width / 2,
          // Ahead of it, as where the lane has no room behind, they stand clear of it too.
          clear: !cargo || (cargo.classList.add("pd-ahead"), cargo.querySelector(".pd-tile").getBoundingClientRect().left >= box.left + box.width / 2 + 14),
        };
      })`);
      page.close();
      expect(off.length).toBeGreaterThan(2);
      expect(off.filter((o) => Math.abs(o.plane) > 1 || !o.behind || !o.clear)).toEqual([]);
    },
    TEST_MS,
  );

  test(
    "paper has every list, the colours of the route and no room at its foot for an empty page",
    async () => {
      const page = await open({ width: PHONE });
      await page.send("Emulation.setEmulatedMedia", { media: "print" });
      const paper = await page.run<Record<string, unknown>>(`({
        lists: ${PLACE}.screens.length >= 6,
        links: [...document.querySelectorAll(".pd-link")].some(${SEEN}),
        colours: getComputedStyle(document.querySelector(".pd")).printColorAdjust,
        foot: getComputedStyle(document.body).paddingBottom,
      })`);
      page.close();
      expect(paper).toEqual({ lists: true, links: false, colours: "exact", foot: "0px" });
      // Paper on its side is wide: its columns' grids, cut by a page's end, laid their rows over one another.
      const wide = await open({ width: WIDE });
      await wide.send("Emulation.setEmulatedMedia", { media: "print" });
      const cuts = await wide.run<string[][]>(`[
        [...document.querySelectorAll(".pd-lists, .pd-main, .pd-side, .pd-sec")].map((el) => getComputedStyle(el).display),
        [...document.querySelectorAll(".pd-row, .pd-sum, .pd-orders > li, .pd-lane")].map((el) => getComputedStyle(el).breakInside),
      ]`);
      wide.close();
      expect(cuts.map((all) => [...new Set(all.filter((x) => x !== "none"))])).toEqual([["block"], ["avoid"]]);
    },
    TEST_MS,
  );

  test(
    "a reader who chose light is never shown dark first, and a day is the same day west of London",
    async () => {
      const lanes = `[...document.querySelectorAll(".pd-lane-text")].map((el) => el.textContent)`;
      const page = await open({ width: WIDE });
      const here = await page.run<string[]>(lanes);
      await page.run(`localStorage.setItem("parcel-dashboard-theme", "light")`);
      await page.send("Page.enable");
      await page.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `new MutationObserver((_, seen) => { if (document.querySelector(".pd-page")) { window.first = document.documentElement.dataset.theme; seen.disconnect(); } }).observe(document, { childList: true, subtree: true })`,
      });
      await page.reload();
      expect(await page.run<string>("window.first")).toBe("light");
      await page.run("localStorage.clear()");
      page.close();
      const west = await open({ width: WIDE, timezone: "America/Los_Angeles" });
      expect(await west.run<string[]>(lanes)).toEqual(here);
      west.close();
    },
    TEST_MS,
  );
});
