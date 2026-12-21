// state.ts — what the commands last found, for `status`: the order mail not yet filed, when the
// dashboard was last exported, what carriers' trackers answered status, and what an add-on's
// command stored. Rebuilt by running them again,
// so it lives in the cache folder; a file `status` cannot read is ignored, with a note.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheDir } from "./dirs.ts";
import { writeOwnerOnly } from "./files.ts";
import { isObject } from "./order.ts";
import type { State, Stored } from "./status-items.ts";

export type { State } from "./status-items.ts";

type Env = Record<string, string | undefined>;

const STATE_FILE = "state.json";

const file = (env: Env): string => join(cacheDir(env), STATE_FILE);

// What this version writes for each part; status reads nothing else.
const strings = (o: unknown, keys: string[]): boolean => isObject(o) && keys.every((k) => typeof o[k] === "string");
const listOf = (v: unknown, keys: string[]): boolean => Array.isArray(v) && v.every((x) => strings(x, keys));
type Shapes = Record<string, (v: unknown) => boolean>;
const SHAPES: Shapes = {
  mail: (v) =>
    strings(v, ["at"]) && listOf((v as { unfiled?: unknown }).unfiled, ["order", "from", "fromName", "subject", "date", "account"]),
  dashboard: (v) => strings(v, ["at"]),
  handoffs: (v) => strings(v, ["at"]) && listOf((v as { looked?: unknown }).looked, ["code", "carrier", "next", "nextCarrier", "at"]),
};

// `stale` says why a file was ignored; null when it was read, or there was none. `addons`: the
// shape of each add-on source's part, by its name; a part nobody names here is not looked at.
export function readState(env: Env = process.env, addons: Shapes = {}): { state: State; stale: string | null } {
  if (!existsSync(file(env))) {
    return { state: {}, stale: null };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file(env), "utf8"));
  } catch {
    return { state: {}, stale: `${file(env)} is not JSON; the next runs rewrite it` };
  }

  const shapes = { ...addons, ...SHAPES };
  const odd = isObject(raw) ? Object.keys(shapes).find((p) => raw[p] !== undefined && !shapes[p]!(raw[p])) : "the file";
  return odd
    ? { state: {}, stale: `${file(env)}: ${odd} is not what this version writes; the next runs rewrite it` }
    : { state: raw as State, stale: null };
}

export function saveState<K extends "mail" | "dashboard" | "handoffs">(part: K, value: NonNullable<State[K]>, env?: Env): void;
export function saveState(addon: string, value: Stored, env?: Env): void;
export function saveState(part: string, value: Stored, env: Env = process.env): void {
  const { state } = readState(env);
  writeOwnerOnly(file(env), `${JSON.stringify({ ...state, [part]: value }, null, 1)}\n`);
}
