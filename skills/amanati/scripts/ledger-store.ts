// ledger-store.ts — the ledger's file: ledger.jsonl in the data directory, or the profile's
// [ledger] path. Only its owner may read it.

import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { OWNER_DIR, OWNER_FILE } from "./files.ts";
import { dismissals, latestEntries, type Dismissal, type LedgerEntry } from "./ledger-format.ts";

// One line, appended: an earlier entry is never rewritten, and a malformed one elsewhere in the
// file cannot stop a filing from being recorded.
export function appendEntry(path: string, e: LedgerEntry): void {
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_DIR });
  appendFileSync(path, `${JSON.stringify(e)}\n`, { mode: OWNER_FILE });
  chmodSync(path, OWNER_FILE);
}

// The latest entry per parcel; no file is an empty ledger.
export function readLedger(path: string): Map<string, LedgerEntry> {
  return existsSync(path) ? latestEntries(readFileSync(path, "utf8"), path) : new Map();
}

export function readDismissals(path: string): Dismissal[] {
  return existsSync(path) ? dismissals(readFileSync(path, "utf8"), path) : [];
}

export function appendDismissal(path: string, d: Dismissal): void {
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_DIR });
  appendFileSync(path, `${JSON.stringify(d)}\n`, { mode: OWNER_FILE });
  chmodSync(path, OWNER_FILE);
}

