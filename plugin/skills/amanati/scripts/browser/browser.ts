// browser.ts — one tab of a Chromium, driven over the Chrome DevTools Protocol (CDP): the
// browser's HTTP endpoint opens and closes the tab, a WebSocket carries the commands. Either the
// user's running Chromium, whose tabs share its cookies so a signed-in site stays signed in, or a
// headless one on an empty throwaway profile (browser-launch.ts starts either). Callers get pages, text and PDFs — never CDP.
//
// Nothing here logs or echoes what typeText is given: it carries passwords.

import { ParcelError } from "../core/errors.ts";

const BLANK_PAGE = "about:blank";
const COMMAND_TIMEOUT_MS = 30_000;
const LOAD_TIMEOUT_MS = 60_000;
const MS_PER_SECOND = 1000;
const TAB_GONE = 404;

// A4 in inches, as Page.printToPDF takes them.
const PDF_OPTIONS = {
  paperWidth: 8.27,
  paperHeight: 11.69,
  printBackground: false,
  marginTop: 0.4,
  marginBottom: 0.4,
  marginLeft: 0.4,
  marginRight: 0.4,
} as const;

const PDF_ENCODING = "base64";

// A picture of a page: the viewport it is laid out in before its whole height is measured, and
// two device pixels a CSS pixel, as a phone or a laptop's own screen shows it. `height`: only the
// page's top, that many CSS pixels high, where the whole page would be too tall to show.
const SHOT_VIEWPORT_HEIGHT = 800;
const SHOT_SCALE = 2;
export type Shot = { width: number; scheme: "light" | "dark"; height?: number };
const BODY_ENCODING = "base64";
const REDIRECT_MIN = 300;
const REDIRECT_MAX = 399;
// A cross-site request's CORS preflight, which pauses before the request itself.
const PREFLIGHT = "OPTIONS";
const CONTENT_TYPE = "content-type";
const ABORTED = "Aborted";
const MOUSE_CLICK = ["mouseMoved", "mousePressed", "mouseReleased"] as const;
const POLL_MS = 250;
const LOAD_EVENT = "Page.loadEventFired";

export class BrowserError extends ParcelError {}

// Nothing answers on the debugging port: the browser is not running there.
export class NoBrowserError extends BrowserError {}

export type Tab = {
  // Opens the URL and resolves once the page it ends on (after redirects) has loaded.
  navigate: (url: string) => Promise<void>;
  // Runs an expression that makes the page navigate (a form's submit click) and resolves once
  // the next page has loaded.
  submit: (expression: string) => Promise<void>;
  // The expression's value, copied out of the page; a promise is awaited.
  evaluate: <T>(expression: string) => Promise<T>;
  // Types into the focused element, as a paste would.
  typeText: (text: string) => Promise<void>;
  printToPdf: () => Promise<Uint8Array>;
  // The whole page as a PNG, laid out `width` CSS px wide for a reader whose system theme is `scheme`.
  screenshot: (shot: Shot) => Promise<Uint8Array>;
  // Opens the URL and returns the first answer that is not a redirect, caught before the tab
  // renders or downloads it: an export comes back as text, and nothing lands in Downloads.
  capture: (url: string) => Promise<Captured>;
  // Opens the URL and returns the answer to the first request matching `pattern` (a CDP Fetch
  // urlPattern glob) that the page's own script makes, then lets that request through to the page.
  listen: (url: string, pattern: string, ms: number) => Promise<Captured>;
  // A left click at a point of the page, as a mouse makes it: move, press, release.
  click: (x: number, y: number) => Promise<void>;
  // The expression's value once it is not null, polled until `ms` have passed.
  waitFor: <T>(expression: string, ms: number, what: string) => Promise<T>;
  // Brings the tab forward in its window, for the user to act in it.
  front: () => Promise<void>;
  // Lets go of the tab and leaves it open, for the user: this script can then end.
  release: () => void;
  close: () => Promise<void>;
};

export type Captured = { status: number; type: string; body: string };

type Json = Record<string, unknown>;
type Waiter<T> = { resolve: (v: T) => void; reject: (e: Error) => void };

// A URL as an error says it: without its query, which can carry a track code or a token.
const pageOf = (url: string): string => url.split("?")[0]!;

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BrowserError(`${what} took over ${ms / MS_PER_SECOND} s`)), ms);
  });

  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

// `alsoFine` names a status that is no failure for this request, beside the 2xx.
async function http(base: string, path: string, method = "GET", alsoFine?: number): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(base + path, { method });
  } catch {
    throw new NoBrowserError(
      `no Chromium answers at ${base}: start it from its binary with --remote-debugging-port=${new URL(base).port} (never open -a), or set browser.cdp_url in the profile to the one running`,
    );
  }

  if (!res.ok && res.status !== alsoFine) {
    throw new BrowserError(`${base}${path.split("?")[0]}: HTTP ${res.status} — is that a Chromium debugging port?`);
  }

  return res;
}

function connect(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => resolve(ws);
    ws.onerror = () => reject(new BrowserError(`could not attach to the new tab at ${url}`));
  });
}

// The command channel of one tab: replies are matched to commands by id, and a page load is the
// one event anything waits for.
class Session {
  private nextId = 1;
  private readonly pending = new Map<number, Waiter<Json>>();
  private readonly loads = new Set<Waiter<void>>();
  private readonly listeners = new Map<string, Set<(params: Json) => void>>();

  constructor(private readonly ws: WebSocket) {
    ws.onmessage = (m) => this.receive(JSON.parse(String(m.data)) as Json);
    ws.onclose = () => this.fail(new BrowserError("the browser closed the tab"));
  }

  send(method: string, params: Json = {}): Promise<Json> {
    const id = this.nextId++;
    const reply = new Promise<Json>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    this.ws.send(JSON.stringify({ id, method, params }));

    return within(reply, COMMAND_TIMEOUT_MS, method).finally(() => this.pending.delete(id));
  }

  // Runs an action that starts a navigation and waits for the page it ends on. The wait is
  // registered first: a fast page can load before the action's own reply arrives.
  async untilLoaded(act: () => Promise<void>): Promise<void> {
    let waiter!: Waiter<void>;
    const loaded = new Promise<void>((resolve, reject) => {
      waiter = { resolve, reject };
    });
    loaded.catch(() => {}); // a tab closed while act() is failing must not surface a second error
    this.loads.add(waiter);

    try {
      await act();
      await within(loaded, LOAD_TIMEOUT_MS, "loading the page");
    } finally {
      this.loads.delete(waiter);
    }
  }

  // Calls `fn` with each event of `method` until the returned function is called.
  on(method: string, fn: (params: Json) => void): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(fn);
    this.listeners.set(method, set);

    return () => set.delete(fn);
  }

  close(): void {
    this.ws.close();
  }

  private receive(msg: Json): void {
    if (msg.method === LOAD_EVENT) {
      this.loads.forEach((w) => w.resolve());
      return;
    }

    if (typeof msg.method === "string") {
      this.listeners.get(msg.method)?.forEach((fn) => fn((msg.params ?? {}) as Json));
      return;
    }

    const waiter = typeof msg.id === "number" ? this.pending.get(msg.id) : undefined;
    if (!waiter) {
      return;
    }

    const error = msg.error as { message?: string } | undefined;
    if (error) {
      waiter.reject(new BrowserError(`the browser refused a command: ${error.message ?? "no reason given"}`));
      return;
    }

    waiter.resolve((msg.result ?? {}) as Json);
  }

  private fail(e: Error): void {
    this.pending.forEach((w) => w.reject(e));
    this.loads.forEach((w) => w.reject(e));
  }
}

// A new blank tab in the browser at `base`. close() closes that tab and no other. `attachMs`
// bounds the WebSocket handshake, which a wedged browser can leave hanging.
export async function openTab(base: string, attachMs: number = COMMAND_TIMEOUT_MS): Promise<Tab> {
  await http(base, "/json/version");

  // Chromium takes the new tab's address as the bare query string, and only by PUT.
  const target = (await (await http(base, `/json/new?${BLANK_PAGE}`, "PUT")).json()) as { id?: string; webSocketDebuggerUrl?: string };
  if (!target.id || !target.webSocketDebuggerUrl) {
    throw new BrowserError(`${base} opened a tab without a debugger address`);
  }

  // Chromium answers 404 ("No such target id") for a tab already gone, which is the state asked for:
  // a close in a `finally` must not replace the result of work that finished.
  const closeTab = async (): Promise<void> => {
    await http(base, `/json/close/${target.id}`, "GET", TAB_GONE);
  };

  let session: Session;
  try {
    session = new Session(await within(connect(target.webSocketDebuggerUrl), attachMs, "attaching to the tab"));
    await session.send("Page.enable");
  } catch (e) {
    await closeTab();
    throw e;
  }

  let closed = false;

  const evaluate = async <T>(expression: string): Promise<T> => {
    const r = await session.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    const thrown = r.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    if (thrown) {
      throw new BrowserError(
        `the page script failed: ${(thrown.exception?.description ?? thrown.text ?? "no reason given").split("\n")[0]}`,
      );
    }

    return (r.result as { value?: unknown } | undefined)?.value as T;
  };

  // Opens the URL with the answers to requests matching `pattern` paused, and returns the first
  // that is not a redirect or a preflight, read before `release` lets it go. Those two go on. A
  // network failure (offline, DNS) pauses with a reason and no status.
  const intercept = async (
    url: string,
    pattern: string,
    ms: number,
    what: string,
    open: () => Promise<unknown>,
    release: (requestId: unknown) => Promise<unknown>,
  ): Promise<Captured> => {
    let stop = (): void => {};
    const caught = new Promise<Captured>((resolve, reject) => {
      stop = session.on("Fetch.requestPaused", (p) => {
        void answer(p).then((got) => got && resolve(got), reject);
      });
    });
    // A response still being read when the navigation fails rejects after nobody waits for it.
    caught.catch(() => {});

    const answer = async (p: Json): Promise<Captured | null> => {
      if (p.responseErrorReason) {
        throw new BrowserError(`the browser could not load ${pageOf(url)}: ${String(p.responseErrorReason)}`);
      }

      const status = Number(p.responseStatusCode);
      const method = (p.request as { method?: unknown } | undefined)?.method;
      if ((status >= REDIRECT_MIN && status <= REDIRECT_MAX) || method === PREFLIGHT) {
        await session.send("Fetch.continueRequest", { requestId: p.requestId });
        return null;
      }

      const headers = (p.responseHeaders ?? []) as { name: string; value: string }[];
      const type = headers.find((h) => h.name.toLowerCase() === CONTENT_TYPE)?.value ?? "";
      const r = await session.send("Fetch.getResponseBody", { requestId: p.requestId });
      await release(p.requestId);
      const body = r.base64Encoded ? Buffer.from(String(r.body), BODY_ENCODING).toString("utf8") : String(r.body ?? "");

      return { status, type, body };
    };

    try {
      await session.send("Fetch.enable", { patterns: [{ urlPattern: pattern, requestStage: "Response" }] });
      await open();
      return await within(caught, ms, what);
    } finally {
      stop();
      await session.send("Fetch.disable").catch(() => {});
    }
  };

  return {
    navigate: (url) =>
      session.untilLoaded(async () => {
        const r = await session.send("Page.navigate", { url });
        if (r.errorText) {
          throw new BrowserError(`could not open ${url}: ${r.errorText}`);
        }
      }),

    submit: (expression) =>
      session.untilLoaded(async () => {
        await evaluate(expression);
      }),

    evaluate,

    typeText: async (text) => {
      await session.send("Input.insertText", { text });
    },

    printToPdf: async () => {
      const r = await session.send("Page.printToPDF", { ...PDF_OPTIONS });
      if (typeof r.data !== "string" || !r.data) {
        throw new BrowserError("the browser printed no PDF");
      }

      return new Uint8Array(Buffer.from(r.data, PDF_ENCODING));
    },

    screenshot: async ({ width, scheme, height }) => {
      await session.send("Emulation.setDeviceMetricsOverride", {
        width,
        height: SHOT_VIEWPORT_HEIGHT,
        deviceScaleFactor: SHOT_SCALE,
        mobile: false,
      });
      await session.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
      const { cssContentSize } = (await session.send("Page.getLayoutMetrics")) as { cssContentSize?: { height?: number } };
      const r = await session.send("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width, height: height ?? Math.ceil(cssContentSize?.height ?? SHOT_VIEWPORT_HEIGHT), scale: 1 },
      });
      if (typeof r.data !== "string" || !r.data) {
        throw new BrowserError("the browser drew no picture");
      }

      return new Uint8Array(Buffer.from(r.data, PDF_ENCODING));
    },

    capture: (url) =>
      intercept(
        url,
        "*",
        LOAD_TIMEOUT_MS,
        `fetching ${pageOf(url)}`,
        () => session.send("Page.navigate", { url }),
        // Aborted once read, so it never renders.
        (requestId) => session.send("Fetch.failRequest", { requestId, errorReason: ABORTED }),
      ),

    listen: (url, pattern, ms) =>
      intercept(
        url,
        pattern,
        ms,
        `the request ${pageOf(url)} makes`,
        async () => {
          const r = await session.send("Page.navigate", { url });
          if (r.errorText) {
            throw new BrowserError(`could not open ${pageOf(url)}: ${r.errorText}`);
          }
        },
        (requestId) => session.send("Fetch.continueRequest", { requestId }),
      ),

    click: async (x, y) => {
      for (const type of MOUSE_CLICK) {
        await session.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
      }
    },

    waitFor: async <T>(expression: string, ms: number, what: string): Promise<T> => {
      const until = Date.now() + ms;
      for (;;) {
        const value = await evaluate<T | null>(expression);
        if (value !== null && value !== undefined) {
          return value;
        }

        if (Date.now() >= until) {
          throw new BrowserError(`${what}: nothing within ${ms / MS_PER_SECOND} s`);
        }

        await Bun.sleep(POLL_MS);
      }
    },

    front: async () => {
      await session.send("Page.bringToFront");
    },
    release: () => {
      closed = true;
      session.close();
    },
    close: async () => {
      if (closed) {
        return;
      }

      closed = true;
      session.close();
      await closeTab();
    },
  };
}

// Runs `work` with a tab, then closes it, unless `keepOpen` says the error wants it left (a
// sign-in handed over). A close that fails after the work failed never replaces the work's error.
export async function withTab<T>(
  tab: { close(): Promise<void> },
  work: () => Promise<T>,
  keepOpen: (e: unknown) => boolean = () => false,
): Promise<T> {
  let result: T;
  try {
    result = await work();
  } catch (e) {
    if (!keepOpen(e)) {
      await tab.close().catch(() => undefined);
    }

    throw e;
  }

  await tab.close();
  return result;
}

// Prints the page at `url` to an A4 PDF, after checking it is still there: a page that moved
// itself (a meta refresh) would print something other than what was asked for.
export async function printPage(tab: Tab, url: string): Promise<Uint8Array> {
  await tab.navigate(url);
  const printed = await tab.printToPdf();
  const at = await tab.evaluate<string>("location.href");
  if (at !== url) {
    throw new BrowserError(`the page navigated away from itself to ${at}; not printed`);
  }

  return printed;
}
