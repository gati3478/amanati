// hand-over.ts — the record that the dashboard's data is not on the user's own page yet. While a page
// of theirs waits for it (the profile's [dashboard] url), or is still to be made (no url, and none
// declined), the cache's dashboard folder holds one file: the export's moment, its data file, and
// `update` with the page or `make`; then, a line each, who could not bring it, an account or a
// session. hooks/stop.sh reads it, and holds nobody in that list.

import { readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ensureCacheDir } from "../core/cache.ts";
import { cacheDir } from "../core/dirs.ts";
import { writeOwnerOnly } from "../core/files.ts";

type Env = Record<string, string | undefined>;

export const DASHBOARD_FOLDER = "dashboard"; // in the cache: its files are rebuilt by the next write
const FILE = "hand-over";
const path = (): string => join(cacheDir(), DASHBOARD_FOLDER, FILE);
const write = (lines: string[]): void => writeOwnerOnly(path(), `${lines.join("\n")}\n`);

// Who runs a script, as hooks/stop.sh spells it, which compares the two as text. An account of the
// user's is its Claude Code config folder; a session that gives no id stands for its account.
export const thisAccount = (env: Env = process.env): string => env.CLAUDE_CONFIG_DIR || `${env.HOME || homedir()}/.claude`;
export const thisSession = (env: Env = process.env): string => env.CLAUDE_CODE_SESSION_ID || thisAccount(env);

export function leave(at: string, file: string, page: string | null): void {
  ensureCacheDir();
  write([at, file, page === null ? "make" : `update ${page}`]);
}

export const drop = (): void => rmSync(path(), { force: true });

// The record of the data written at `at`, or why there is none: a later write left its own, or none is left.
function recordOf(at: string): string[] | "newer" | "none" {
  let lines: string[];
  try {
    lines = readFileSync(path(), "utf8").trimEnd().split("\n");
  } catch {
    return "none";
  }

  return lines[0] === at ? lines : "newer";
}

// The data written at `at` is on the page.
export function handed(at: string): "handed" | "newer" | "none" {
  const record = recordOf(at);
  if (typeof record === "string") {
    return record;
  }

  drop();
  return "handed";
}

// `who` could not bring the data written at `at`: it stays for the others.
export function keep(at: string, who: string): "kept" | "newer" | "none" {
  const record = recordOf(at);
  if (typeof record === "string") {
    return record;
  }

  write(record.includes(who) ? record : [...record, who]);
  return "kept";
}
