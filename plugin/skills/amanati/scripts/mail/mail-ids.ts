// mail-ids.ts — which order ids each mail's body named, so a body costs one IMAP read while the
// reader stays the same. Rebuilt by reading the bodies again, so it lives in the cache folder; a
// file this version cannot read, or another reader's, is treated as empty and rewritten by the next
// write.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isIsoDay } from "../core/calendar.ts";
import { cacheDir } from "../core/dirs.ts";
import { writeOwnerOnly } from "../core/files.ts";
import { ORDER_ID_MAX, READER_VERSION } from "./mail-orders.ts";
import { isObject } from "../core/order.ts";

type Env = Record<string, string | undefined>;

// An empty `ids` is a real entry: the body was read and named no order.
export type IdCache = Map<string, { ids: string[]; date: string }>;

const ID_FILE = "mail-ids.json";
const VERSION = 1;
const JSON_INDENT = 1;
const ID_SHAPE = new RegExp(`^[A-Z0-9-]{1,${ORDER_ID_MAX}}$`);
// An account name is [a-z0-9_-]+ (the profile's MAILBOX_NAME enforces it), so it holds no
// newline: the first newline in a key ends the account, whatever the (trimmed) Message-ID holds
// after it. ("ab","c") and ("a","bc") differ.
const KEY_SEPARATOR = "\n";

const file = (env: Env): string => join(cacheDir(env), ID_FILE);

export const cacheKey = (account: string, messageId: string): string => `${account}${KEY_SEPARATOR}${messageId}`;

type Entry = { ids: string[]; date: string };

const UNUSABLE = Symbol("unusable");

// An entry whose ids are not order ids means the file is not what this version wrote: UNUSABLE.
// One whose date does not parse is just dropped (null): pruning by date needs an instant.
function parseEntry(v: unknown): Entry | null | typeof UNUSABLE {
  if (!isObject(v) || !Array.isArray(v.ids) || !v.ids.every((id): id is string => typeof id === "string" && ID_SHAPE.test(id))) {
    return UNUSABLE;
  }

  return typeof v.date === "string" && !Number.isNaN(Date.parse(v.date)) ? { ids: v.ids, date: v.date } : null;
}

// Anything unusable reads as empty: the cache only saves work, so a bad file costs a re-read.
export function readIdCache(env: Env = process.env): IdCache {
  try {
    const raw: unknown = JSON.parse(readFileSync(file(env), "utf8"));
    if (!isObject(raw) || raw.version !== VERSION || raw.reader !== READER_VERSION || !isObject(raw.entries)) {
      return new Map();
    }

    const cache: IdCache = new Map();
    for (const [key, value] of Object.entries(raw.entries)) {
      const entry = parseEntry(value);
      if (entry === UNUSABLE) {
        return new Map();
      }

      if (entry) {
        cache.set(key, entry);
      }
    }

    return cache;
  } catch {
    return new Map();
  }
}

// `keepFrom` is an ISO day, YYYY-MM-DD: Date.parse reads it as that day's start, UTC. Anything
// else prunes nothing: a bad bound must not lose the whole cache.
export function writeIdCache(cache: IdCache, keepFrom: string, env: Env = process.env): void {
  const from = isIsoDay(keepFrom) ? Date.parse(keepFrom) : Number.NEGATIVE_INFINITY;
  const entries = Object.fromEntries([...cache].filter(([, v]) => Date.parse(v.date) >= from));
  writeOwnerOnly(file(env), `${JSON.stringify({ version: VERSION, reader: READER_VERSION, entries }, null, JSON_INDENT)}\n`);
}
