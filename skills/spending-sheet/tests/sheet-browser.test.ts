// Offline tests for sheet-browser.ts: the CSV parser, and the sheet's export read through a stand-in
// for Chromium's debugging port that answers the export the way Google does (a 307 to its content
// host, then the CSV) or the way a signed-out browser does (a sign-in page).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { BrowserError } from "../../amanati/scripts/browser.ts";
import { exportTab, parseCsv, readIncoming, readSheet, runImport } from "../scripts/sheet-browser.ts";
import { SheetError } from "../scripts/sheet-model.ts";
import { CSV_TYPE, HTML_TYPE, startFakeChromium, toCsv, type ExportAnswer, type FakeChromium } from "../../amanati/tests/fake-chromium.ts";

const TAB_ID = "TAB1";
const SHEET_ID = "SHEET";
const CSV = 'ნოემბერი,,2026\n"Gift ""Fresh"", Drop","3 700,00"\n';

let chromium: FakeChromium;
let base: string;

beforeAll(() => {
  chromium = startFakeChromium();
  base = chromium.url;
});

afterAll(() => {
  chromium.stop();
});

beforeEach(() => {
  chromium.sent.length = 0;
  chromium.http.length = 0;
  chromium.exports.clear();
  chromium.exports.set(11, { type: CSV_TYPE, body: CSV });
  chromium.exports.set(22, { type: CSV_TYPE, body: CSV });
  chromium.evaluate = () => undefined;
});

const methods = (): string[] => chromium.sent.map((s) => s.method);

// The sign-in wait tells the user on stderr; captured, so the suite prints nothing.
let said: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  said = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  said.mockRestore();
});

describe("parseCsv", () => {
  test("quotes, doubled quotes, commas inside quotes, CRLF rows", () => {
    expect(parseCsv('a,"b ""c"", d"\r\ne')).toEqual([["a", 'b "c", d'], ["e"]]);
  });

  test("a line break inside quotes stays in its cell; no empty row after the last newline", () => {
    expect(parseCsv('"one\ntwo",x\n')).toEqual([["one\ntwo", "x"]]);
  });

  test("empty cells and ka_GE amounts are kept verbatim", () => {
    expect(parseCsv(",,2026\n\"3 700,00\"")).toEqual([["", "", "2026"], ["3 700,00"]]);
  });
});

describe("exportTab", () => {
  test("follows Google's redirect, takes the CSV, aborts it, and closes its tab", async () => {
    const rows = await exportTab(base, SHEET_ID, 11, "B1:P100");

    expect(rows).toEqual([["ნოემბერი", "", "2026"], ['Gift "Fresh", Drop', "3 700,00"]]);
    const nav = chromium.sent.find((s) => s.method === "Page.navigate")!;
    expect(nav.params.url).toBe(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=csv&gid=11&range=B1:P100`);
    expect(methods()).toContain("Fetch.continueRequest");
    expect(chromium.sent.find((s) => s.method === "Fetch.failRequest")!.params).toEqual({ requestId: "R2", errorReason: "Aborted" });
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("a browser signed out of Google is named, and its tab still closed", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>" });
    const failure = await exportTab(base, SHEET_ID, 11, "B1:P100", { rateLimitMs: 0, serverErrorMs: [], signInMs: 0, pollMs: 1, sleep: async () => undefined }).catch((e) => e);

    expect(failure).toBeInstanceOf(SheetError);
    expect(failure.message).toMatch(/not signed in to Google/);
    expect(said).toHaveBeenCalledWith("sheet: not signed in to Google; sign in in the Chromium window brought forward (waiting up to 0 min)");
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("an offline browser names the network failure, and its tab still closed", async () => {
    chromium.exports.set(11, { type: "", body: "", errorReason: "InternetDisconnected" });
    const failure = await exportTab(base, SHEET_ID, 11, "B1:P").catch((e) => e);

    expect(failure).toBeInstanceOf(BrowserError);
    expect(failure.message).toMatch(/could not load .*InternetDisconnected/);
    expect(methods()).not.toContain("Fetch.getResponseBody");
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("interception ends with the read", async () => {
    await exportTab(base, SHEET_ID, 11, "B1:P");
    expect(methods()).toContain("Fetch.disable");
  });

  test("a response still being read when the navigation fails leaves no unhandled rejection", async () => {
    let unhandled: unknown = null;
    const onRejection = (e: unknown): void => {
      unhandled = e;
    };
    process.on("unhandledRejection", onRejection);
    try {
      chromium.exports.set(11, { type: CSV_TYPE, body: CSV, failNavigate: true });
      const failure = await exportTab(base, SHEET_ID, 11, "B1:P").catch((e) => e);
      expect(failure).toBeInstanceOf(BrowserError);
      await Bun.sleep(100);
      expect(unhandled).toBeNull();
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  test("no browser on the port says how to start it", async () => {
    const closed = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
    const port = closed.port;
    closed.stop(true);

    const failure = await exportTab(`http://127.0.0.1:${port}`, SHEET_ID, 11, "B1:P100").catch((e) => e);
    expect(failure).toBeInstanceOf(SheetError);
    expect(failure.message).toContain(`start it from its binary with --remote-debugging-port=${port} (never open -a)`);
  });
});

describe("readSheet", () => {
  test("both tabs, in the shape of a connector read from the first cell", async () => {
    const reads = await readSheet({ cdpUrl: base, sheetId: SHEET_ID, gids: { planner: 11, incoming: 22 } });

    // Open-ended, so the sheet can grow past any row count without a read being cut.
    expect(reads.planner.range).toBe("Planner!B1:P");
    expect(reads.incoming.range).toBe("Incoming!A1:O");
    expect(reads.planner.values[0]).toEqual(["ნოემბერი", "", "2026"]);
    const urls = chromium.sent.filter((s) => s.method === "Page.navigate").map((s) => String(s.params.url));
    expect(urls[0]).toMatch(/gid=11&range=B1:P$/);
    expect(urls[1]).toMatch(/gid=22&range=A1:O$/);
  });

  test("Incoming alone, for a read of what the import wrote", async () => {
    const read = await readIncoming({ cdpUrl: base, sheetId: SHEET_ID, gids: { planner: 11, incoming: 22 } });
    expect(read.range).toBe("Incoming!A1:O");
    const urls = chromium.sent.filter((s) => s.method === "Page.navigate").map((s) => String(s.params.url));
    expect(urls).toEqual([expect.stringMatching(/gid=22&range=A1:O$/)]);
  });
});

// The menu as the live probe of 17-11-2026 found it: the menu bar's "Spending Plan" button, then
// its "Import Orders" item. Since planner.gs of 29-11-2026 a run that applies reports in a toast,
// which the command does not read, and only a refusal in a dialog: the run's end is its results on
// Incoming. `incoming` is Incoming's rows after each poll from the click on, the last one standing;
// `dialog` comes up after the click; `shown` are dialogs on screen before it ("what's new").
const INCOMING_HEADER = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag", "result", "applied"];
const record = (key: string, result = "", applied = ""): string[] => [key, "", "", "", "", "", "", "", "", "📦", "", "", result, applied];
const TARGET = { cdpUrl: "", sheetId: SHEET_ID, gids: { planner: 11, incoming: 22 } };

function sheetsPage(before: string[][], incoming: string[][][], dialog: string | null = null, shown: string[] = []): void {
  chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([INCOMING_HEADER, ...before]) });
  let polls = 0;
  chromium.evaluate = (expression, clicks) => {
    if (expression.includes("Spending Plan")) {
      return { x: 600, y: 45 };
    }

    if (expression.includes("Import Orders") && expression.includes("menuitem")) {
      return clicks >= 1 ? { x: 620, y: 300 } : null;
    }

    if (expression.includes("dialog")) {
      // Each look for a dialog after the click is one poll; Incoming then reads as that poll's.
      if (clicks >= 2) {
        const rows = incoming[Math.min(polls++, incoming.length - 1)] ?? before;
        chromium.exports.set(22, { type: CSV_TYPE, body: toCsv([INCOMING_HEADER, ...rows]) });
      }

      return [...shown, ...(clicks >= 2 && dialog ? [dialog] : [])];
    }

    return null;
  };
}

// A clock that moves only when the command sleeps.
function clock(): { waits: { capMs: number; pollMs: number; sleep: (ms: number) => Promise<void>; now: () => number }; slept: number[] } {
  let t = 0;
  const slept: number[] = [];
  return { slept, waits: { capMs: 390_000, pollMs: 10_000, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } } };
}

const clicked = (): boolean => chromium.sent.some((s) => s.method === "Input.dispatchMouseEvent");

describe("runImport", () => {
  test("opens Planner, clicks Spending Plan then Import Orders, and ends when the new records have results", async () => {
    sheetsPage([record("a.com #1 /1")], [[record("a.com #1 /1")], [record("a.com #1 /1", "updated row 12", "2026-11-30 18:00")]]);
    const { waits, slept } = clock();
    const run = (await runImport({ ...TARGET, cdpUrl: base }, waits))!;

    expect(run.counts).toEqual({ added: 0, updated: 1, skipped: 0, pending: 0, failed: 0 });
    expect(run.records.map((r) => [r.row, r.result])).toEqual([[2, "updated row 12"]]);
    expect(slept).toEqual([10_000]);
    const nav = chromium.sent.find((s) => s.method === "Page.navigate" && String(s.params.url).includes("/edit"))!;
    expect(nav.params.url).toBe(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=11`);
    const presses = chromium.sent.filter((s) => s.method === "Input.dispatchMouseEvent" && s.params.type === "mousePressed").map((s) => [s.params.x, s.params.y]);
    expect(presses).toEqual([[600, 45], [620, 300]]);
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("an older pending record keeps its text and is not waited on; the counts are every open record's, by prefix", async () => {
    const old = record("b.com #2 /1", "pending: no block for January 2027");
    const after = [
      old,
      record("a.com #1 /1", "added row 40", "2026-11-30 18:00"),
      record("a.com #1 /2", "skipped: row deleted", "2026-11-30 18:00"),
      record("c.com #3 /1", "error: lane \"Mars\" is not one of: Boxette 🇺🇸"),
      record("d.com #4 /1", "updated row 7", "2026-11-30 18:00"),
    ];
    sheetsPage([old, record("a.com #1 /1"), record("a.com #1 /2"), record("c.com #3 /1"), record("d.com #4 /1")], [after]);
    const run = (await runImport({ ...TARGET, cdpUrl: base }, clock().waits))!;

    expect(run.counts).toEqual({ added: 1, updated: 1, skipped: 1, pending: 1, failed: 1 });
    expect(run.records.map((r) => r.row)).toEqual([2, 3, 4, 5, 6]);
  });

  test("a record applied before the click is neither waited on nor counted", async () => {
    const settled = record("z.com #9 /1", "added row 3", "2026-11-01 10:00");
    sheetsPage([settled, record("a.com #1 /1")], [[settled, record("a.com #1 /1", "added row 41", "2026-11-30 18:00")]]);
    const run = (await runImport({ ...TARGET, cdpUrl: base }, clock().waits))!;
    expect(run.counts).toEqual({ added: 1, updated: 0, skipped: 0, pending: 0, failed: 0 });
    expect(run.records.map((r) => r.row)).toEqual([3]);
  });

  test("a dialog after the click is a refusal in its own words, and the tab is closed", async () => {
    sheetsPage([record("a.com #1 /1")], [[record("a.com #1 /1")]], "Spending Plan\nAnother run is writing to the spreadsheet. Try again in a moment.\nOK");
    const failure = await runImport({ ...TARGET, cdpUrl: base }, clock().waits).catch((e) => e);
    expect(failure).toBeInstanceOf(SheetError);
    expect(failure.message).toBe("Import Orders did not run: Spending Plan Another run is writing to the spreadsheet. Try again in a moment. OK");
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("a dialog already on screen before the click is not taken for a refusal", async () => {
    sheetsPage([record("a.com #1 /1")], [[record("a.com #1 /1", "updated row 12", "2026-11-30 18:00")]], null, ["What's new in Sheets\nGot it"]);
    expect((await runImport({ ...TARGET, cdpUrl: base }, clock().waits))!.counts.updated).toBe(1);
  });

  test("a run refused by its guards, written as `refused:` on the records, is a refusal in the sheet's words", async () => {
    sheetsPage([record("a.com #1 /1")], [[record("a.com #1 /1", "refused: Run Rebuild All Months first.")]]);
    await expect(runImport({ ...TARGET, cdpUrl: base }, clock().waits)).rejects.toThrow("Import Orders did not run: Run Rebuild All Months first.");
  });

  test("records a refused run left are waited on until a run rewrites them", async () => {
    const refused = record("a.com #1 /1", "refused: Run Rebuild All Months first.");
    sheetsPage([refused], [[refused], [record("a.com #1 /1", "added row 40", "2026-11-30 18:00")]]);
    const { waits, slept } = clock();
    expect((await runImport({ ...TARGET, cdpUrl: base }, waits))!.counts.added).toBe(1);
    expect(slept).toEqual([10_000]);
  });

  test("a refused record whose result is cleared while waiting is still waited on, not counted as done", async () => {
    const refused = record("a.com #1 /1", "refused: Run Rebuild All Months first.");
    sheetsPage([refused], [[record("a.com #1 /1")], [record("a.com #1 /1", "added row 40", "2026-11-30 18:00")]]);
    const { waits, slept } = clock();
    expect((await runImport({ ...TARGET, cdpUrl: base }, waits))!.counts.added).toBe(1);
    expect(slept).toEqual([10_000]);
  });

  test("no result within the cap is said, about six and a half minutes on, and the tab is closed", async () => {
    sheetsPage([record("a.com #1 /1")], [[record("a.com #1 /1")]]);
    const { waits, slept } = clock();
    const failure = await runImport({ ...TARGET, cdpUrl: base }, waits).catch((e) => e);

    expect(failure).toBeInstanceOf(SheetError);
    expect(failure.message).toBe("Import Orders wrote no result on Incoming within 6.5 min: read Incoming's result column before running it again");
    expect(slept.reduce((a, b) => a + b, 0)).toBe(390_000);
    expect(chromium.http).toContain(`GET /json/close/${TAB_ID}`);
  });

  test("with no open record nothing is clicked", async () => {
    sheetsPage([record("z.com #9 /1", "added row 3", "2026-11-01 10:00")], []);
    expect(await runImport({ ...TARGET, cdpUrl: base }, clock().waits)).toBeNull();
    expect(clicked()).toBe(false);
  });

  test("open records that all carry a pending or failed result are refused before the click: a run would rewrite them unseen", async () => {
    sheetsPage([record("b.com #2 /1", "pending: no block for January 2027"), record("c.com #3 /1", "error: lane \"Mars\" is not one of: Boxette 🇺🇸")], []);
    const failure = await runImport({ ...TARGET, cdpUrl: base }, clock().waits).catch((e) => e);
    expect(failure).toBeInstanceOf(SheetError);
    expect(failure.message).toBe("Incoming's 2 open records all carry a result already (rows 2, 3), which a run rewrites as it was, so its end cannot be read: fix what they name, then clear their result cells (M) and run this again, or run Import Orders from the sheet's menu");
    expect(clicked()).toBe(false);
  });
});

describe("when Google holds the export back", () => {
  const slept: number[] = [];
  const waits = { rateLimitMs: 60_000, serverErrorMs: [5_000, 15_000], signInMs: 30_000, pollMs: 5_000, sleep: async (ms: number) => { slept.push(ms); } };
  beforeEach(() => {
    slept.length = 0;
  });

  test("a 429 waits a minute and tries once more", async () => {
    chromium.exports.set(11, { status: 429, type: HTML_TYPE, body: "Too Many Requests", then: { type: CSV_TYPE, body: CSV } });
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(slept).toEqual([60_000]);
  });

  test("a second 429 is named as one, never as a sign-out", async () => {
    chromium.exports.set(11, { status: 429, type: HTML_TYPE, body: "x", then: { status: 429, type: HTML_TYPE, body: "x" } });
    await expect(exportTab(base, SHEET_ID, 11, "B1:P", waits)).rejects.toThrow("Google is limiting the exports (HTTP 429): wait a minute, then run this again");
  });

  const failed = (status: number, then?: ExportAnswer): ExportAnswer => ({ status, type: HTML_TYPE, body: "Server Error", ...(then ? { then } : {}) });

  test("a 5xx is tried again after 5 s, then 15 s", async () => {
    chromium.exports.set(11, failed(500, failed(502, { type: CSV_TYPE, body: CSV })));
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(slept).toEqual([5_000, 15_000]);
  });

  test("a third 5xx stops, naming its status", async () => {
    chromium.exports.set(11, failed(500, failed(502, failed(503))));
    await expect(exportTab(base, SHEET_ID, 11, "B1:P", waits)).rejects.toThrow("Google's export kept failing (HTTP 503): run this again in a few minutes");
  });

  test("a 429 and a 5xx keep their own budgets", async () => {
    chromium.exports.set(11, { status: 429, type: HTML_TYPE, body: "x", then: failed(500, failed(502, { type: CSV_TYPE, body: CSV })) });
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(slept).toEqual([60_000, 5_000, 15_000]);
  });

  test("a 5xx then a 429: each waits on its own budget", async () => {
    chromium.exports.set(11, failed(500, { status: 429, type: HTML_TYPE, body: "x", then: failed(502, { type: CSV_TYPE, body: CSV }) }));
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(slept).toEqual([5_000, 60_000, 15_000]);
  });

  // The sign-in tab's host, poll by poll: Google keeps it on accounts.google.com until the user is in.
  const hosts = (...seq: string[]) => {
    chromium.evaluate = (expression) => (expression === "location.host" ? (seq.length > 1 ? seq.shift() : seq[0]) : undefined);
  };
  const exportLoads = () => chromium.sent.filter((s) => s.method === "Page.navigate" && String(s.params.url).includes("/export?")).length;

  test("a sign-in page opens Google's sign-in in a tab brought forward, watches it, and exports once the user is in", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>", then: { type: CSV_TYPE, body: CSV } });
    hosts("accounts.google.com", "accounts.google.com", "myaccount.google.com");
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(chromium.sent.some((s) => s.method === "Page.navigate" && String(s.params.url).startsWith("https://accounts.google.com"))).toBe(true);
    expect(methods()).toContain("Page.bringToFront");
    expect(exportLoads()).toBe(2);
    expect(said).toHaveBeenCalledWith("sheet: not signed in to Google; sign in in the Chromium window brought forward (waiting up to 0.5 min)");
  });

  test("signed in, then a 5xx: retried like any export", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>", then: failed(500, { type: CSV_TYPE, body: CSV }) });
    hosts("myaccount.google.com");
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
    expect(exportLoads()).toBe(3);
  });

  test("still signed out when the wait runs out: says so, and what to do, with no export tried meanwhile", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>" });
    hosts("accounts.google.com");
    await expect(exportTab(base, SHEET_ID, 11, "B1:P", waits)).rejects.toThrow("not signed in to Google: sign in in the Chromium window brought forward, then run this again");
    expect(exportLoads()).toBe(1);
  });

  test("a page between documents mid-sign-in is asked again at the next poll, not taken for an end", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>", then: { type: CSV_TYPE, body: CSV } });
    const seq = ["accounts.google.com", "gone", "myaccount.google.com"];
    chromium.evaluate = (expression) => {
      const host = expression === "location.host" ? (seq.length > 1 ? seq.shift() : seq[0]) : undefined;
      if (host === "gone") {
        throw new Error("Execution context was destroyed.");
      }

      return host;
    };
    expect((await exportTab(base, SHEET_ID, 11, "B1:P", waits))[0][0]).toBe("ნოემბერი");
  });

  test("signed in, then Google limits the export: named as a limit, never as the wrong account", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>", then: { status: 429, type: HTML_TYPE, body: "x", then: { status: 429, type: HTML_TYPE, body: "x" } } });
    hosts("myaccount.google.com");
    await expect(exportTab(base, SHEET_ID, 11, "B1:P", waits)).rejects.toThrow("Google is limiting the exports (HTTP 429): wait a minute, then run this again");
  });

  test("signed in, and the export is still a sign-in page: the account may not open the sheet", async () => {
    chromium.exports.set(11, { type: HTML_TYPE, body: "<html>Sign in</html>" });
    hosts("myaccount.google.com");
    await expect(exportTab(base, SHEET_ID, 11, "B1:P", waits)).rejects.toThrow("signed in to Google, but the sheet still answers with a page: is the signed-in account one that can open it?");
  });
});

