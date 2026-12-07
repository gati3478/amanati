// sheet-model.ts — the spending sheet as the Sheets connector reads it: Planner's month blocks and
// Incoming's records, from the connector's own answer saved to a file. Pure; the sheet's contract
// is spending-planner's CLAUDE.md § Order Import, its labels copied from scripts/planner.gs.

import { ParcelError } from "../../amanati/scripts/errors.ts";
import { CENTS } from "../../amanati/scripts/money.ts";

export class SheetError extends ParcelError {}

export type ConnectorRead = { range: string; values: string[][] };

// Both tabs as read: Planner B1:P and Incoming A1:O.
export type SheetReads = { planner: ConnectorRead; incoming: ConnectorRead };

export type PlannerRow = {
  row: number;
  name: string;
  price: number | null; // cents of `currency`; null when D holds no amount
  gel: number | null; // C, the unit's GEL value; then H (VAT and fee), K (freight), L (still owed): GEL cents
  currency: string;
  type: string;
  qty: number;
  vat: number | null;
  freight: number | null;
  owed: number | null;
  state: string;
  lane: string;
  tag: string;
  key: string;
};

// The block's summary rows' L, GEL cents: still owed (სულ), planned in full, spent.
export type Summary = { owed: number | null; planned: number | null; spend: number | null };

export type Block = { month: number; year: number; titleRow: number; rows: PlannerRow[]; summary: Summary };

export type Planner = { blocks: Block[]; stray: { row: number; key: string }[] }; // stray: a key outside every block

// year and month are a staged insert's (H, I); null on an update, which carries none.
export type IncomingRecord = {
  row: number;
  key: string;
  applied: boolean;
  result: string;
  tag: string;
  year: number | null;
  month: number | null;
  errored: boolean;
  // Left unapplied by the import until something changes: a missing month block, or a Rebuild owed.
  held: boolean;
};

// Incoming A–L, the fields a record may carry; M (result) and N (applied) are the import's.
export const INCOMING_COLUMNS = ["key", "name", "price", "currency", "type", "qty", "weight_kg", "year", "month", "status", "lane", "tag"] as const;
export type IncomingFields = Record<(typeof INCOMING_COLUMNS)[number], string>;

export const toCells = (f: Partial<IncomingFields>): string[] => INCOMING_COLUMNS.map((c) => f[c] ?? "");

// A record that keys a Planner row itself (planner.gs keyRow_): A–L, M and N left to the import,
// the row in O.
export const rowKeyedCells = (f: Partial<IncomingFields>, row: number): string[] => [...toCells(f), "", "", String(row)];

// planner.gs keys a row from a record only once its Incoming header carries `row` in O; the first
// import after the planner.gs that knows it is deployed adds it.
export const incomingKeysRows = (read: ConnectorRead): boolean => cell(read.values[0] ?? [], INCOMING_ROW) === INCOMING_ROW_HEADER;

// Verbatim from planner.gs TYPE: the types a parcel's rows carry.
export const TYPE_IMPORT = "📦 იმპორტი";
export const TYPE_BOOK = "📖 წიგნი";
export const SHIPPED_TYPES = [TYPE_IMPORT, TYPE_BOOK];

// Verbatim from planner.gs: MONTH_NAMES_GE, the header's first cell, the first summary row.
const MONTH_NAMES_GE = [
  "იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი",
  "ივლისი", "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი",
];
const HEADER = "დასახელება";
const TOTAL = "სულ";
const PLANNED = "სრული ჯამი";
const SPEND = "ხარჯები";

// Planner B:P, as offsets from B.
const COL = { name: 0, gel: 1, amount: 2, currency: 3, type: 4, qty: 5, vat: 6, freight: 9, owed: 10, state: 11, lane: 12, tag: 13, key: 14 } as const;
const PLANNER_WIDTH = 15;
// Incoming A:O.
const INCOMING_KEY = 0;
const INCOMING_YEAR = 7;
const INCOMING_MONTH = 8;
const INCOMING_TAG = 11;
const INCOMING_RESULT = 12;
const INCOMING_APPLIED = 13;
const INCOMING_ROW = 14;
const INCOMING_HEADER = "key";
const INCOMING_ROW_HEADER = "row";
const ERRORED = "error:";
// planner.gs RESULT: what Import Orders writes into a record's result. REFUSED is the whole run's,
// written into every open record; anything else not named here counts as failed.
const ADDED = "added row ";
const UPDATED = "updated row ";
const SKIPPED = "skipped: ";
const PENDING = "pending: ";
export const REFUSED = "refused: ";
const HELD = [PENDING, REFUSED];

export type ImportCounts = { added: number; updated: number; skipped: number; pending: number; failed: number };

// What one import did to its open records, by the prefix of each one's result: the toast's totals.
export function importCounts(records: readonly IncomingRecord[]): ImportCounts {
  const kinds = [[ADDED, "added"], [UPDATED, "updated"], [SKIPPED, "skipped"], [PENDING, "pending"]] as const;
  const counts: ImportCounts = { added: 0, updated: 0, skipped: 0, pending: 0, failed: 0 };
  for (const r of records) {
    counts[kinds.find(([prefix]) => r.result.startsWith(prefix))?.[1] ?? "failed"] += 1;
  }

  return counts;
}

const RANGE = /^'?([^'!]+)'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d*))?$/;
// ka_GE: spaces (plain, no-break, narrow no-break) group thousands, a comma marks decimals.
const KA_NUMBER = /^(-?)(\d+)(?:,(\d{1,2}))?$/;
const NO_AMOUNT = ["", "—"];
const YEAR_MIN = 2000;
const GROUPING = /[   ]/g;

function fail(msg: string): never {
  throw new SheetError(msg);
}

// A read from the sheet's first cell through its last column, and longer than its data: the
// connector drops trailing empty rows, so an answer that fills its range may have been clipped.
function checkRead(read: unknown, sheet: string, column: string, lastColumn: string, orLastColumn: string = lastColumn): string[][] {
  const r = read as Partial<ConnectorRead> | null;
  if (typeof r !== "object" || r === null || typeof r.range !== "string" || !Array.isArray(r.values)) {
    fail(`not a saved read of ${sheet}: needs {"range", "values"}, as a Sheets read answers`);
  }

  const m = RANGE.exec(r.range);
  if (!m || m[1] !== sheet || m[2] !== column || m[3] !== "1") {
    fail(`read ${r.range} must start at ${sheet}!${column}1, so row numbers follow the sheet's`);
  }

  if (m[4] !== lastColumn && m[4] !== orLastColumn) {
    fail(`read ${r.range} must run through column ${orLastColumn}`);
  }

  if (m[5] && r.values.length >= Number(m[5])) {
    fail(`read ${r.range} may be cut short (it fills every row it asked for): read a wider range, e.g. ${sheet}!${column}1:${lastColumn}${Number(m[5]) * 2}`);
  }

  return r.values.map((row) => (Array.isArray(row) ? row.map((c) => String(c ?? "")) : []));
}

// ka_GE text to cents; anything else (blank, —, text) is no amount.
export function kaNumber(text: string): number | null {
  const m = KA_NUMBER.exec(text.trim().replace(GROUPING, ""));
  if (!m) {
    return null;
  }

  const cents = Number(m[2]) * CENTS + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -cents : cents;
}

const cell = (row: string[], col: number): string => (row[col] ?? "").trim();
const wholeNumber = (text: string): number | null => (/^\d+$/.test(text) ? Number(text) : null);

// The scan rule of planner.gs's scanMonthBlocks_: a month name directly above the header opens a
// block, and its total row ends it. A block's year is on its title row, in P.
export function parsePlanner(read: ConnectorRead): Planner {
  const values = checkRead(read, "Planner", "B", "P");
  const blocks: Block[] = [];
  const stray: Planner["stray"] = [];
  let open: Block | null = null;
  let closed: Block | null = null; // the block whose summary rows may follow

  values.forEach((raw, i) => {
    const row = i + 1;
    const r = [...raw, ...Array(Math.max(0, PLANNER_WIDTH - raw.length)).fill("")];
    const name = cell(r, COL.name);
    const month = MONTH_NAMES_GE.indexOf(name);

    if (month >= 0 && cell(values[i + 1] ?? [], COL.name) === HEADER) {
      const year = Number(cell(r, COL.key));
      if (!Number.isInteger(year) || year < YEAR_MIN) {
        fail(`Planner row ${row}: the title ${name} carries no year in P`);
      }

      open = { month: month + 1, year, titleRow: row, rows: [], summary: { owed: null, planned: null, spend: null } };
      blocks.push(open);
      return;
    }

    if (!open) {
      if (closed && (name === PLANNED || name === SPEND)) {
        closed.summary[name === PLANNED ? "planned" : "spend"] = kaNumber(cell(r, COL.owed));
        return;
      }

      closed = null;
      if (cell(r, COL.key) && month < 0) {
        stray.push({ row, key: cell(r, COL.key) });
      }

      return;
    }

    if (name === HEADER) {
      return;
    }

    if (name === TOTAL) {
      open.summary.owed = kaNumber(cell(r, COL.owed));
      closed = open;
      open = null;
      return;
    }

    if (!name && !cell(r, COL.key)) {
      return;
    }

    const amount = cell(r, COL.amount);
    const price = kaNumber(amount);
    if (price === null && !NO_AMOUNT.includes(amount)) {
      fail(`Planner row ${row}: amount "${amount}" is not ka_GE text (1 500,00): read the sheet with its own formatting`);
    }

    const qty = Number(cell(r, COL.qty));
    open.rows.push({
      row,
      name,
      price,
      gel: kaNumber(cell(r, COL.gel)),
      vat: kaNumber(cell(r, COL.vat)),
      freight: kaNumber(cell(r, COL.freight)),
      owed: kaNumber(cell(r, COL.owed)),
      currency: cell(r, COL.currency),
      type: cell(r, COL.type),
      qty: Number.isInteger(qty) && qty >= 1 ? qty : 1,
      state: cell(r, COL.state),
      lane: cell(r, COL.lane),
      tag: cell(r, COL.tag),
      key: cell(r, COL.key),
    });
  });

  if (open) {
    fail(`the read ends inside the ${MONTH_NAMES_GE[(open as Block).month - 1]} block, before its ${TOTAL} row: read the whole sheet`);
  }

  return { blocks, stray };
}

// Incoming's records below its header; one with anything in `applied` is settled.
export function parseIncoming(read: ConnectorRead): IncomingRecord[] {
  // Through O, its row column; a read through N is from before planner.gs had one.
  const values = checkRead(read, "Incoming", "A", "N", "O");
  if (cell(values[0] ?? [], INCOMING_KEY) !== INCOMING_HEADER) {
    fail(`Incoming row 1 is not its header (key, name, …)`);
  }

  return values.slice(1).flatMap((r, i) => {
    const key = cell(r, INCOMING_KEY);
    if (!key) {
      return [];
    }

    const result = cell(r, INCOMING_RESULT);
    return [{
      row: i + 2,
      key,
      applied: cell(r, INCOMING_APPLIED) !== "",
      result,
      tag: cell(r, INCOMING_TAG),
      year: wholeNumber(cell(r, INCOMING_YEAR)),
      month: wholeNumber(cell(r, INCOMING_MONTH)),
      errored: result.startsWith(ERRORED),
      held: HELD.some((h) => result.startsWith(h)),
    }];
  });
}
