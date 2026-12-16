// Offline tests for browser.ts against a stand-in for Chromium's debugging port: a loopback
// server that answers the HTTP endpoints and the handful of CDP commands browser.ts sends.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { BrowserError, NoBrowserError, openTab, printPage, withTab, type Tab } from "../plugin/skills/amanati/scripts/browser/browser.ts";

const LOOPBACK = "127.0.0.1";
const TAB_ID = "TAB1";
const PDF_BYTES = "%PDF-1.7 stand-in";
const PNG_BYTES = "PNG stand-in";
const PAGE_HEIGHT = 2140.4; // the stand-in page's whole height, in CSS px
const THROWING_SCRIPT = "boom()";
const UNREACHABLE_URL = "https://unreachable.example/";

type Sent = { method: string; params: Record<string, unknown> };

const sent: Sent[] = [];
const http: string[] = [];
let server: ReturnType<typeof Bun.serve>;
// The page the tab shows: where it was last sent, unless the page itself moved it (driftTo).
let href = "about:blank";
let driftTo: string | null = null;
let base: string;
// What closing the tab answers: Chromium's 200, its 404 for a tab already gone, or a fault.
const CLOSING = 200;
const TAB_GONE = 404;
const SERVER_FAULT = 500;
let closeStatus = CLOSING;
// Each command connection the stand-in saw end.
let disconnects = 0;

beforeAll(() => {
  server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,

    fetch(req, srv) {
      const url = new URL(req.url);
      http.push(`${req.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/json/version") {
        return Response.json({ Browser: "Stand-in/1.0" });
      }

      if (url.pathname === "/json/new") {
        return Response.json({ id: TAB_ID, webSocketDebuggerUrl: `ws://${LOOPBACK}:${srv.port}/devtools/page/${TAB_ID}` });
      }

      if (url.pathname === `/json/close/${TAB_ID}`) {
        return closeStatus === CLOSING
          ? new Response("Target is closing")
          : new Response(`No such target id: ${TAB_ID}`, { status: closeStatus });
      }

      if (url.pathname === `/devtools/page/${TAB_ID}` && srv.upgrade(req, { data: undefined })) {
        return undefined;
      }

      return new Response("", { status: 404 });
    },

    websocket: {
      close() {
        disconnects++;
      },
      message(ws, raw) {
        const { id, method, params } = JSON.parse(String(raw)) as Sent & { id: number };
        sent.push({ method, params });

        const reply = (result: Record<string, unknown>): void => {
          ws.send(JSON.stringify({ id, result }));
        };
        const load = (): void => {
          ws.send(JSON.stringify({ method: "Page.loadEventFired", params: {} }));
        };

        if (method === "Page.navigate") {
          href = String(params.url);
          if (params.url === UNREACHABLE_URL) {
            reply({ errorText: "net::ERR_NAME_NOT_RESOLVED" });
            return;
          }

          reply({ frameId: "F1" });
          load();
        } else if (method === "Runtime.evaluate") {
          if (params.expression === "location.href") {
            reply({ result: { type: "string", value: driftTo ?? href } });
            return;
          }

          if (params.expression === THROWING_SCRIPT) {
            reply({
              exceptionDetails: {
                text: "Uncaught",
                exception: { description: "ReferenceError: boom is not defined\n    at <anonymous>:1:1" },
              },
            });
            return;
          }

          reply({ result: { type: "object", value: { echo: params.expression } } });
          if (String(params.expression).startsWith("click")) {
            load();
          }
        } else if (method === "Page.printToPDF") {
          reply({ data: Buffer.from(PDF_BYTES).toString("base64") });
        } else if (method === "Page.getLayoutMetrics") {
          reply({
            cssContentSize: {
              x: 0,
              y: 0,
              width: Number(sent.findLast((x) => x.method === "Emulation.setDeviceMetricsOverride")?.params.width),
              height: PAGE_HEIGHT,
            },
          });
        } else if (method === "Page.captureScreenshot") {
          reply({ data: Buffer.from(PNG_BYTES).toString("base64") });
        } else {
          reply({});
        }
      },
    },
  });

  base = `http://${LOOPBACK}:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

const methods = (): string[] => sent.map((s) => s.method);

describe("a tab", () => {
  let tab: Tab;

  test("opens after a probe, as a blank tab by PUT", async () => {
    tab = await openTab(base);

    expect(http.slice(0, 2)).toEqual(["GET /json/version", "PUT /json/new?about:blank"]);
    expect(methods()).toEqual(["Page.enable"]);
  });

  test("navigate resolves once the page has loaded", async () => {
    await tab.navigate("https://shop.example/orders");

    expect(sent.at(-1)).toEqual({ method: "Page.navigate", params: { url: "https://shop.example/orders" } });
  });

  test("navigate reports a page that cannot be opened", async () => {
    await expect(tab.navigate(UNREACHABLE_URL)).rejects.toThrow(
      /could not open https:\/\/unreachable\.example\/: net::ERR_NAME_NOT_RESOLVED/,
    );
  });

  test("evaluate returns the value and awaits promises", async () => {
    expect(await tab.evaluate<{ echo: string }>("document.title")).toEqual({ echo: "document.title" });
    expect(sent.at(-1)!.params).toEqual({ expression: "document.title", returnByValue: true, awaitPromise: true });
  });

  test("a script that throws is a BrowserError with its first line", async () => {
    const failure = await tab.evaluate(THROWING_SCRIPT).catch((e) => e);

    expect(failure).toBeInstanceOf(BrowserError);
    if (!(failure instanceof BrowserError)) {
      throw failure;
    }

    expect(failure.message).toBe("the page script failed: ReferenceError: boom is not defined");
  });

  test("submit waits for the page the click leads to", async () => {
    await tab.submit("click()");

    expect(sent.at(-1)!.params.expression).toBe("click()");
  });

  test("a submit whose script throws fails at once", async () => {
    await expect(tab.submit(THROWING_SCRIPT)).rejects.toThrow(/page script failed/);
  });

  test("typeText inserts into the focused element", async () => {
    await tab.typeText("typed text");

    expect(sent.at(-1)).toEqual({ method: "Input.insertText", params: { text: "typed text" } });
  });

  test("printToPdf asks for A4 without backgrounds and returns the bytes", async () => {
    const pdf = await tab.printToPdf();

    expect(new TextDecoder().decode(pdf)).toBe(PDF_BYTES);
    expect(sent.at(-1)).toEqual({
      method: "Page.printToPDF",
      params: {
        paperWidth: 8.27,
        paperHeight: 11.69,
        printBackground: false,
        marginTop: 0.4,
        marginBottom: 0.4,
        marginLeft: 0.4,
        marginRight: 0.4,
      },
    });
  });

  test("screenshot draws the whole page at a width and in a theme, and returns the PNG", async () => {
    const before = sent.length;
    const png = await tab.screenshot({ width: 390, scheme: "dark" });

    expect(new TextDecoder().decode(png)).toBe(PNG_BYTES);
    expect(sent.slice(before)).toEqual([
      { method: "Emulation.setDeviceMetricsOverride", params: { width: 390, height: 800, deviceScaleFactor: 2, mobile: false } },
      { method: "Emulation.setEmulatedMedia", params: { features: [{ name: "prefers-color-scheme", value: "dark" }] } },
      { method: "Page.getLayoutMetrics", params: {} },
      {
        method: "Page.captureScreenshot",
        params: { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 390, height: 2141, scale: 1 } },
      },
    ]);
  });

  test("screenshot with a height draws the page's top that many CSS pixels high, whatever the page's own height", async () => {
    const before = sent.length;
    await tab.screenshot({ width: 1440, scheme: "light", height: 830 });

    expect(sent.slice(before).at(-1)).toEqual({
      method: "Page.captureScreenshot",
      params: { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1440, height: 830, scale: 1 } },
    });
  });

  test("close closes the tab it opened, once", async () => {
    await tab.close();
    await tab.close();

    expect(http.filter((h) => h.startsWith("GET /json/close/"))).toEqual([`GET /json/close/${TAB_ID}`]);
  });
});

describe("a tab left for the user", () => {
  test("release ends the connection and leaves the tab open; a close after it closes nothing", async () => {
    const tab = await openTab(base);
    const before = { disconnects, closes: http.filter((h) => h.startsWith("GET /json/close/")).length };
    tab.release();
    await tab.close();
    for (let i = 0; i < 20 && disconnects === before.disconnects; i++) {
      await Bun.sleep(10);
    }

    expect(disconnects).toBe(before.disconnects + 1);
    expect(http.filter((h) => h.startsWith("GET /json/close/")).length).toBe(before.closes);
  });
});

describe("no browser", () => {
  test("nothing listening is said plainly", async () => {
    const closed = Bun.serve({ hostname: LOOPBACK, port: 0, fetch: () => new Response("") });
    const dead = `http://${LOOPBACK}:${closed.port}`;
    closed.stop(true);

    const failure = await openTab(dead).catch((e) => e);

    expect(failure).toBeInstanceOf(NoBrowserError);
    expect(failure.message).toContain(
      `no Chromium answers at ${dead}: start it from its binary with --remote-debugging-port=${new URL(dead).port} (never open -a)`,
    );
    expect(failure.message).toContain("browser.cdp_url");
  });

  test("a port that is not a debugging port is refused", async () => {
    const other = Bun.serve({ hostname: LOOPBACK, port: 0, fetch: () => new Response("", { status: 404 }) });

    try {
      await expect(openTab(`http://${LOOPBACK}:${other.port}`)).rejects.toThrow(/HTTP 404/);
    } finally {
      other.stop(true);
    }
  });
});

describe("a tab that never attaches", () => {
  test("a WebSocket that never opens fails within the timeout, and the tab is closed", async () => {
    // Accepts the TCP connection and never answers the upgrade.
    const silent = Bun.listen({ hostname: LOOPBACK, port: 0, socket: { data() {} } });
    const closes: string[] = [];
    const port = Bun.serve({
      hostname: LOOPBACK,
      port: 0,
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path === "/json/version") {
          return Response.json({});
        }

        if (path === "/json/new") {
          return Response.json({ id: "T", webSocketDebuggerUrl: `ws://${LOOPBACK}:${silent.port}/devtools/page/T` });
        }

        closes.push(path);
        return new Response("");
      },
    });

    try {
      const failure = await openTab(`http://${LOOPBACK}:${port.port}`, 200).catch((e) => e);
      expect(failure).toBeInstanceOf(BrowserError);
      expect(failure.message).toMatch(/attaching to the tab took over 0.2 s/);
      expect(closes).toEqual(["/json/close/T"]);
    } finally {
      port.stop(true);
      silent.stop(true);
    }
  });
});
describe("closing a tab the browser no longer has", () => {
  test("a tab already gone is closed: Chromium's 404 for its id is no error", async () => {
    const t = await openTab(base);
    closeStatus = TAB_GONE;
    try {
      await t.close();
    } finally {
      closeStatus = CLOSING;
    }
  });

  test("any other answer to a close still fails", async () => {
    const t = await openTab(base);
    closeStatus = SERVER_FAULT;
    try {
      await expect(t.close()).rejects.toThrow(`/json/close/${TAB_ID}: HTTP 500`);
    } finally {
      closeStatus = CLOSING;
    }
  });
});

describe("withTab", () => {
  const tab = (closeFails: boolean) => ({
    closed: 0,
    async close() {
      this.closed++;
      if (closeFails) {
        throw new Error("browser gone");
      }
    },
  });

  test("a close that fails never replaces the error the work threw", async () => {
    const t = tab(true);
    await expect(
      withTab(t, async () => {
        throw new Error("page marker missing");
      }),
    ).rejects.toThrow("page marker missing");
  });

  test("the tab is closed after the work, and kept open when the error asks for it", async () => {
    const t = tab(false);
    expect(await withTab(t, async () => 42)).toBe(42);
    expect(t.closed).toBe(1);
    const kept = tab(false);
    await withTab(
      kept,
      async () => {
        throw new RangeError("hand over");
      },
      (e) => e instanceof RangeError,
    ).catch(() => undefined);
    expect(kept.closed).toBe(0);
  });
});

describe("printPage", () => {
  test("prints a page that stayed where it was sent", async () => {
    const t = await openTab(base);
    driftTo = null;
    expect(new TextDecoder().decode(await printPage(t, "file:///tmp/message.html"))).toBe(PDF_BYTES);
    await t.close();
  });

  test("refuses a page that navigated itself elsewhere", async () => {
    const t = await openTab(base);
    driftTo = "https://elsewhere.example/";
    try {
      await expect(printPage(t, "file:///tmp/message.html")).rejects.toThrow(
        "the page navigated away from itself to https://elsewhere.example/; not printed",
      );
    } finally {
      driftTo = null;
      await t.close();
    }
  });
});
