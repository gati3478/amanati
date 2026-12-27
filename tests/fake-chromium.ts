// fake-chromium.ts — a stand-in for Chromium's debugging port that answers a Google export
// the way Google does: a 307 to its content host, then the body `exports` holds for the export's
// gid (a CSV, or a sign-in page). A page `heard` holds makes one request of its own once loaded,
// answered with what it holds, after a CORS preflight when the answer asks for one. Records every
// HTTP request and CDP command.

export type Sent = { method: string; params: Record<string, unknown> };
// An export's answer: a body, or a network failure (`errorReason`, as Chromium reports one offline),
// or a navigation the browser refuses after the response has already paused (`failNavigate`).
// `preflight`: a page's request is preceded by its CORS preflight, an OPTIONS answered 204 with no
// body, as YunExpress's tracker's POST was (seen 21-12-2026).
export type ExportAnswer = {
  type: string;
  body: string;
  errorReason?: string;
  failNavigate?: boolean;
  preflight?: boolean;
  status?: number;
  then?: ExportAnswer;
};

export type FakeChromium = {
  url: string;
  sent: Sent[];
  http: string[];
  exports: Map<number, ExportAnswer>; // by gid; a gid it lacks answers 404 text/html
  heard: Map<string, ExportAnswer>; // by the page's URL: the answer to the request its script makes, paused as HEARD
  // Answers Runtime.evaluate: the expression and the clicks so far in, the value out.
  evaluate: (expression: string, clicks: number) => unknown;
  stop: () => void;
};

const LOOPBACK = "127.0.0.1";
const TAB_ID = "TAB1";
const REDIRECT = 307;
const OK = 200;
const NOT_FOUND = 404;
const NOT_ALLOWED = 405;
// The request id of a page's own request, and of its CORS preflight.
export const HEARD = "H1";
export const PREFLIGHT_ID = "P1";
const NO_CONTENT = 204;

export const CSV_TYPE = "text/csv; charset=utf-8";
export const HTML_TYPE = "text/html; charset=utf-8";

// Rows as Google's export writes them: every cell quoted when it holds a comma, quote or newline.
export function toCsv(rows: string[][]): string {
  const cell = (c: string): string => (/[",\n\r]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c);
  return `${rows.map((r) => r.map(cell).join(",")).join("\n")}\n`;
}

// What every Page.printToPDF answers with.
export const PRINTED = "%PDF-1.4 printed";

export function startFakeChromium(): FakeChromium {
  let lastPage = "";
  const sent: Sent[] = [];
  const http: string[] = [];
  const exports = new Map<number, ExportAnswer>();
  const heard = new Map<string, ExportAnswer>();
  let gid = 0;

  const server = Bun.serve({
    hostname: LOOPBACK,
    port: 0,

    fetch(req, srv) {
      const url = new URL(req.url);
      http.push(`${req.method} ${url.pathname}${url.search}`);

      if (url.pathname === "/json/version") {
        return Response.json({ Browser: "Stand-in/1.0" });
      }

      // Chromium opens a tab by PUT alone (159, seen 27-12-2026).
      if (url.pathname === "/json/new" && req.method !== "PUT") {
        return new Response("Using unsafe HTTP verb", { status: NOT_ALLOWED });
      }

      if (url.pathname === "/json/new") {
        return Response.json({ id: TAB_ID, webSocketDebuggerUrl: `ws://${LOOPBACK}:${srv.port}/devtools/page/${TAB_ID}` });
      }

      if (url.pathname === `/json/close/${TAB_ID}`) {
        return new Response("Target is closing");
      }

      if (url.pathname === `/devtools/page/${TAB_ID}` && srv.upgrade(req)) {
        return undefined;
      }

      return new Response("", { status: NOT_FOUND });
    },

    websocket: {
      message(ws, raw) {
        const { id, method, params } = JSON.parse(String(raw)) as Sent & { id: number };
        sent.push({ method, params });
        const reply = (result: Record<string, unknown>): void => {
          ws.send(JSON.stringify({ id, result }));
        };
        const refuse = (message: string): void => {
          ws.send(JSON.stringify({ id, error: { message } }));
        };
        const paused = (requestId: string, status: number, type: string, requestMethod = "GET"): void => {
          ws.send(
            JSON.stringify({
              method: "Fetch.requestPaused",
              params: {
                requestId,
                request: { method: requestMethod },
                responseStatusCode: status,
                responseHeaders: type ? [{ name: "Content-Type", value: type }] : [],
              },
            }),
          );
        };

        if (method === "Page.navigate" && !String(params.url).includes("/export?")) {
          lastPage = String(params.url);
          reply({ frameId: "F1" });
          ws.send(JSON.stringify({ method: "Page.loadEventFired", params: {} }));
          const h = heard.get(lastPage);
          if (h?.errorReason) {
            ws.send(JSON.stringify({ method: "Fetch.requestPaused", params: { requestId: HEARD, responseErrorReason: h.errorReason } }));
          } else if (h?.preflight) {
            paused(PREFLIGHT_ID, NO_CONTENT, "", "OPTIONS");
          } else if (h) {
            paused(HEARD, h.status ?? OK, h.type, "POST");
          }
        } else if (method === "Runtime.evaluate") {
          const clicks = sent.filter((x) => x.method === "Input.dispatchMouseEvent" && x.params.type === "mouseReleased").length;
          // A page stays where it was opened unless the test's evaluate says otherwise.
          // A test's evaluate that throws is a page between documents: Chromium answers with an error.
          try {
            const value =
              fake.evaluate(String(params.expression), clicks) ?? (params.expression === "location.href" ? lastPage : undefined);
            reply({ result: { type: "object", value } });
          } catch (e) {
            refuse((e as Error).message);
          }
        } else if (method === "Page.printToPDF") {
          reply({ data: Buffer.from(PRINTED).toString("base64") });
        } else if (method === "Page.navigate") {
          gid = Number(new URL(String(params.url)).searchParams.get("gid"));
          if (exports.get(gid)?.failNavigate) {
            paused("R1", OK, CSV_TYPE);
            refuse("net::ERR_ABORTED");
            return;
          }

          reply({ frameId: "F1" });
          paused("R1", REDIRECT, "application/binary");
        } else if (method === "Fetch.continueRequest" && params.requestId === PREFLIGHT_ID) {
          reply({});
          const h = heard.get(lastPage);
          paused(HEARD, h?.status ?? OK, h?.type ?? "", "POST");
        } else if (method === "Fetch.getResponseBody" && params.requestId === PREFLIGHT_ID) {
          reply({ body: "", base64Encoded: false });
        } else if (method === "Fetch.continueRequest" && params.requestId === HEARD) {
          reply({});
        } else if (method === "Fetch.getResponseBody" && params.requestId === HEARD) {
          reply({ body: Buffer.from(heard.get(lastPage)?.body ?? "").toString("base64"), base64Encoded: true });
        } else if (method === "Fetch.continueRequest") {
          reply({});
          const a = exports.get(gid);
          if (a?.errorReason) {
            ws.send(JSON.stringify({ method: "Fetch.requestPaused", params: { requestId: "R2", responseErrorReason: a.errorReason } }));
          } else {
            paused("R2", a ? (a.status ?? OK) : NOT_FOUND, a?.type ?? HTML_TYPE);
          }
        } else if (method === "Fetch.getResponseBody" && exports.get(gid)?.failNavigate) {
          setTimeout(() => refuse("No resource with given identifier found"), 20);
        } else if (method === "Fetch.getResponseBody") {
          const a = exports.get(gid);
          reply({ body: Buffer.from(a?.body ?? "<html>Not found</html>").toString("base64"), base64Encoded: true });
          // An answer with a successor is served once.
          if (a?.then) {
            exports.set(gid, a.then);
          }
        } else {
          reply({});
        }
      },
    },
  });

  const fake: FakeChromium = {
    url: `http://${LOOPBACK}:${server.port}`,
    sent,
    http,
    exports,
    heard,
    evaluate: () => undefined,
    stop: () => server.stop(true),
  };
  return fake;
}
