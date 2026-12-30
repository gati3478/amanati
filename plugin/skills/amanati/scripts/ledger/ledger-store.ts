// ledger-store.ts — the ledger's file: ledger.jsonl in the data directory, or the profile's
// [ledger] path. Only its owner may read it.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { OWNER_DIR, OWNER_FILE } from "../core/files.ts";
import { dismissals, endedFilings, entryHistory, latestEntries, recordedDays, type Dismissal, type LedgerEntry } from "./ledger-format.ts";

// One line, appended: an earlier line is never rewritten, and a malformed one elsewhere in the
// file cannot stop a filing from being recorded.
function appendLine(path: string, line: LedgerEntry | Dismissal): void {
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_DIR });
  appendFileSync(path, `${JSON.stringify(line)}\n`, { mode: OWNER_FILE });
  chmodSync(path, OWNER_FILE);
}

export const appendEntry = (path: string, e: LedgerEntry): void => appendLine(path, e);
export const appendDismissal = (path: string, d: Dismissal): void => appendLine(path, d);

// The latest entry per parcel; no file is an empty ledger.
export function readLedger(path: string): Map<string, LedgerEntry> {
  return existsSync(path) ? latestEntries(readFileSync(path, "utf8"), path) : new Map();
}

// Every entry per parcel, oldest first.
export function readHistory(path: string): Map<string, LedgerEntry[]> {
  return existsSync(path) ? entryHistory(readFileSync(path, "utf8"), path) : new Map();
}

// The last filing of each parcel deleted since.
export function readEndedFilings(path: string): LedgerEntry[] {
  return existsSync(path) ? endedFilings(readFileSync(path, "utf8"), path) : [];
}

// The day each parcel was first recorded.
export function readRecordedDays(path: string): Map<string, string> {
  return existsSync(path) ? recordedDays(readFileSync(path, "utf8"), path) : new Map();
}

export function readDismissals(path: string): Dismissal[] {
  return existsSync(path) ? dismissals(readFileSync(path, "utf8"), path) : [];
}
