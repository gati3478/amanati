// sheet-browser.ts — the spending sheet read through the debugging Chromium, which is signed in to
// Google: each tab's CSV export, fetched in a tab of its own and caught before it downloads (chosen
// 17-11-2026: no Sheets credential of the scripts' own). The export holds the cells as the
// sheet shows them, ka_GE formatting included, so it parses as a connector read does.

import { NoBrowserError, openTab, type Captured, type Tab } from "../../amanati/scripts/browser.ts";
import { importCounts, parseIncoming, REFUSED, SheetError, type ConnectorRead, type ImportCounts, type IncomingRecord, type SheetReads } from "./sheet-model.ts";

const OK = 200;
const MENU_WAIT_MS = 30_000;

// The sheet's own menu as a live probe found it on 17-11-2026: ids are generated, so items are
// found by their text. Each expression gives a point to click, or null while it is not there.
const centre = "const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };";
const MENU_BUTTON = `(() => { const el = [...document.querySelectorAll('#docs-menubar .menu-button')].find((e) => e.textContent.trim() === 'Spending Plan'); if (!el) return null; ${centre} })()`;
const IMPORT_ITEM = `(() => { const el = [...document.querySelectorAll('.goog-menu .goog-menuitem[role="menuitem"]')].find((e) => e.offsetParent !== null && e.textContent.trim() === 'Import Orders'); if (!el) return null; ${centre} })()`;
// The dialogs on screen, as their text. Import Orders refuses in a new one; one up before the
// click (a "what's new" bubble) is not its answer.
const DIALOGS = `[...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((e) => e.offsetParent !== null && e.innerText.trim()).map((e) => e.innerText)`;
const CSV_TYPE = "text/csv";
const QUOTE = '"';

export type SheetTarget = { cdpUrl: string; sheetId: string; gids: { planner: number; incoming: number } };

// RFC 4180: quoted cells may hold commas, doubled quotes and line breaks; rows end in LF or CRLF.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === QUOTE && text[i + 1] === QUOTE) {
        cell += QUOTE;
        i++;
      } else if (c === QUOTE) {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === QUOTE) {
      quoted = true;
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") {
        i++;
      }

      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += c;
    }
  }

  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }

  return rows;
}

// A tab of the debugging Chromium; with none on the port, how to start it.
async function openTabFor(cdpUrl: string): Promise<Tab> {
  try {
    return await openTab(cdpUrl);
  } catch (e) {
    if (e instanceof NoBrowserError) {
      throw new SheetError(e.message);
    }

    throw e;
  }
}

// How long to wait for Google: after a 429, after each 5xx, for a sign-in, and between tries while signing in.
export type Waits = { rateLimitMs: number; serverErrorMs: readonly number[]; signInMs: number; pollMs: number; sleep: (ms: number) => Promise<void> };

const RATE_LIMITED = 429;
const SERVER_ERRORS_FROM = 500;
const GOOGLE_SIGN_IN = "https://accounts.google.com/";
const SIGN_IN_HOST = new URL(GOOGLE_SIGN_IN).host;
const MS_PER_MIN = 60_000;
export const WAITS: Waits = { rateLimitMs: MS_PER_MIN, serverErrorMs: [5_000, 15_000], signInMs: 5 * MS_PER_MIN, pollMs: 5_000, sleep: (ms) => Bun.sleep(ms) };

const isCsv = (got: Captured): boolean => got.status === OK && got.type.startsWith(CSV_TYPE);

// What one export answers, through a tab opened and closed for it; nothing is tried again.
async function captureExport(cdpUrl: string, sheetId: string, gid: number, range: string): Promise<Captured> {
  const tab = await openTabFor(cdpUrl);
  try {
    return await tab.capture(`https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid}&range=${range}`);
  } finally {
    await tab.close();
  }
}

// Whether the sheet gives its cells to this browser, asked once and with no hand-over: "cells", a
// "page" in their place (Google's sign-in, or an account that cannot open the sheet), or the HTTP
// status of anything else.
export async function sheetAnswer(cdpUrl: string, sheetId: string, gid: number): Promise<"cells" | "page" | number> {
  const got = await captureExport(cdpUrl, sheetId, gid, "A1:A1");
  return isCsv(got) ? "cells" : got.status === OK ? "page" : got.status;
}

// One tab's cells in `range` (A1 notation without the sheet's name), through a tab opened and
// closed for each export. A sign-in page opens Google's sign-in in a tab brought forward and waits
// for the user to sign in.
export async function exportTab(cdpUrl: string, sheetId: string, gid: number, range: string, waits: Waits = WAITS): Promise<string[][]> {
  const once = (): Promise<Captured> => captureExport(cdpUrl, sheetId, gid, range);

  // Google's passing failures are tried again, each kind on its own budget: a 429 (limiting the
  // exports) once, a minute later; a 5xx (a one-off server error) after each of serverErrorMs.
  const exported = async (): Promise<Captured> => {
    let limited = 0;
    let failed = 0;
    for (;;) {
      const got = await once();
      if (got.status === RATE_LIMITED) {
        if (limited++ === 1) {
          throw new SheetError("Google is limiting the exports (HTTP 429): wait a minute, then run this again");
        }

        await waits.sleep(waits.rateLimitMs);
      } else if (got.status >= SERVER_ERRORS_FROM) {
        if (failed === waits.serverErrorMs.length) {
          throw new SheetError(`Google's export kept failing (HTTP ${got.status}): run this again in a few minutes`);
        }

        await waits.sleep(waits.serverErrorMs[failed++]);
      } else {
        return got;
      }
    }
  };

  const got = await exported();
  if (isCsv(got) || got.status !== OK) {
    return csvOf(got);
  }

  // A 200 that is not CSV is Google's sign-in page. The sign-in tab is watched, not the export:
  // Google keeps it on its sign-in host until the user is in, then moves it on; one export follows.
  if (!(await signedInWithin(cdpUrl, waits))) {
    throw new SheetError("not signed in to Google: sign in in the Chromium window brought forward, then run this again");
  }

  return csvOf(await exported());
}

function csvOf(got: Captured): string[][] {
  if (isCsv(got)) {
    return parseCsv(got.body);
  }

  if (got.status !== OK) {
    throw new SheetError(`cannot open the sheet: the export answered HTTP ${got.status} (${got.type || "no type"})`);
  }

  throw new SheetError("signed in to Google, but the sheet still answers with a page: is the signed-in account one that can open it?");
}

async function signedInWithin(cdpUrl: string, waits: Waits): Promise<boolean> {
  const signIn = await openTabFor(cdpUrl);
  try {
    await signIn.navigate(GOOGLE_SIGN_IN);
    await signIn.front();
    console.error(`sheet: not signed in to Google; sign in in the Chromium window brought forward (waiting up to ${waits.signInMs / MS_PER_MIN} min)`);
    for (let waited = 0; waited < waits.signInMs; waited += waits.pollMs) {
      await waits.sleep(waits.pollMs);
      // A page between documents has nothing to evaluate in: it is asked again at the next poll.
      const host = await signIn.evaluate<string>("location.host").catch(() => SIGN_IN_HOST);
      if (host !== SIGN_IN_HOST) {
        return true;
      }
    }

    return false;
  } finally {
    await signIn.close();
  }
}

// A tab as a connector read from its first cell, open-ended so no row count can cut it: the export
// stops at the last row with data. sheet-model.ts checks it.
async function read(t: SheetTarget, sheet: string, gid: number, from: string, to: string): Promise<ConnectorRead> {
  const range = `${from}1:${to}`;
  return { range: `${sheet}!${range}`, values: await exportTab(t.cdpUrl, t.sheetId, gid, range) };
}

export async function readSheet(t: SheetTarget): Promise<SheetReads> {
  return { planner: await read(t, "Planner", t.gids.planner, "B", "P"), incoming: await readIncoming(t) };
}

export async function readIncoming(t: SheetTarget): Promise<ConnectorRead> {
  return read(t, "Incoming", t.gids.incoming, "A", "O");
}

// How long an import is waited for: Apps Script stops a run at six minutes, so the cap is a little
// past that; Incoming is read again every pollMs.
export type ImportWaits = { capMs: number; pollMs: number; sleep: (ms: number) => Promise<void>; now: () => number };
export const IMPORT_WAITS: ImportWaits = { capMs: 390_000, pollMs: 10_000, sleep: (ms) => Bun.sleep(ms), now: () => Date.now() };

// What a run did: its counts, and each record open before it as it reads after.
export type ImportRun = { counts: ImportCounts; records: IncomingRecord[] };

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

// Spending Plan → Import Orders on the Planner tab, in a tab opened and closed for it. It asks
// nothing first, so it runs only on the user's yes; null when Incoming holds no open record.
//
// Since planner.gs of 29-11-2026 a run that applies says so in a toast, which is not read here,
// and only a refusal in a dialog. A run writes the result (M) and `applied` of every open record in
// one write, then flushes: so the run is over once each open record whose result was blank before
// the click has one (settled with the sheet's owner, 30-11-2026). A record a refused run marked
// `refused: …` is waited on too, since any later run rewrites it. One whose result is pending or
// failed may be rewritten word for word, which nothing can tell from not yet written.
export async function runImport(t: SheetTarget, waits: ImportWaits = IMPORT_WAITS): Promise<ImportRun | null> {
  const open = parseIncoming(await readIncoming(t)).filter((r) => !r.applied);
  if (!open.length) {
    return null;
  }

  const watched = open.filter((r) => !r.result || r.result.startsWith(REFUSED));
  if (!watched.length) {
    const rows = open.map((r) => r.row).join(", ");
    throw new SheetError(`Incoming's ${open.length} open records all carry a result already (rows ${rows}), which a run rewrites as it was, so its end cannot be read: fix what they name, then clear their result cells (M) and run this again, or run Import Orders from the sheet's menu`);
  }

  const tab = await openTabFor(t.cdpUrl);
  try {
    await tab.navigate(`https://docs.google.com/spreadsheets/d/${t.sheetId}/edit#gid=${t.gids.planner}`);
    const menu = await tab.waitFor<{ x: number; y: number }>(MENU_BUTTON, MENU_WAIT_MS, "the Spending Plan menu");
    await tab.click(menu.x, menu.y);
    const item = await tab.waitFor<{ x: number; y: number }>(IMPORT_ITEM, MENU_WAIT_MS, "its Import Orders item");
    const before = new Set((await tab.evaluate<string[] | null>(DIALOGS)) ?? []);
    await tab.click(item.x, item.y);
    console.error(`sheet: Import Orders is running; waiting for its results on Incoming (up to ${waits.capMs / MS_PER_MIN} min)`);

    const until = waits.now() + waits.capMs;
    for (;;) {
      const refusal = ((await tab.evaluate<string[] | null>(DIALOGS)) ?? []).find((d) => !before.has(d));
      if (refusal) {
        throw new SheetError(`Import Orders did not run: ${oneLine(refusal)}`);
      }

      const after = new Map(parseIncoming(await readIncoming(t)).map((r) => [r.row, r]));
      const results = watched.map((r) => [r.result, after.get(r.row)?.result ?? ""] as const);
      if (results.every(([was, is]) => is && is !== was)) {
        const refused = results.map(([, is]) => is).find((is) => is.startsWith(REFUSED));
        if (refused) {
          throw new SheetError(`Import Orders did not run: ${refused.slice(REFUSED.length)}`);
        }

        const records = open.map((r) => after.get(r.row) ?? r);
        return { counts: importCounts(records), records };
      }

      if (waits.now() >= until) {
        throw new SheetError(`Import Orders wrote no result on Incoming within ${waits.capMs / MS_PER_MIN} min: read Incoming's result column before running it again`);
      }

      await waits.sleep(waits.pollMs);
    }
  } finally {
    await tab.close();
  }
}
