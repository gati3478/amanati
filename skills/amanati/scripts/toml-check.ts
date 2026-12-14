// toml-check.ts — reading the profile's TOML tables strictly: exactly the keys a table may have,
// each of its type, every refusal naming the key. Shared by the profile and each forwarder's table.

import type { Line300 } from "./customs.ts";
import { ParcelError } from "./errors.ts";

export class ProfileError extends ParcelError {}

export type Table = Record<string, unknown>;

export function fail(msg: string): never {
  throw new ProfileError(`profile: ${msg}`);
}

// One TOML table with exactly these keys; `at` names it in errors.
export function table(v: unknown, at: string, required: string[], optional: string[] = []): Table {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    fail(`${at || "the file"} must be a table`);
  }

  const t = v as Table;
  const unknown = Object.keys(t).find((k) => !required.includes(k) && !optional.includes(k));
  if (unknown) {
    fail(`${at ? `${at}: ` : ""}unknown key "${unknown}" (known: ${[...required, ...optional].join(", ")})`);
  }

  const missing = required.find((k) => t[k] === undefined);
  if (missing) {
    fail(`${at ? `${at}.` : ""}${missing} is missing`);
  }

  return t;
}

export function str(v: unknown, at: string): string {
  if (typeof v !== "string" || !v.trim()) {
    fail(`${at} must be a non-empty string`);
  }

  return v.trim();
}

export function int(v: unknown, at: string): number {
  if (!Number.isInteger(v) || (v as number) < 0) {
    fail(`${at} must be a whole number`);
  }

  return v as number;
}

// `minLength` 0 for a list whose emptiness is itself a setting.
export function list<T>(v: unknown, at: string, item: (x: unknown, at: string) => T, minLength = 1): T[] {
  if (!Array.isArray(v) || v.length < minLength) {
    fail(`${at} must be a ${minLength ? "non-empty " : ""}list`);
  }

  return v.map((x, i) => item(x, `${at}[${i}]`));
}

export function bool(v: unknown, at: string): boolean {
  if (typeof v !== "boolean") {
    fail(`${at} must be true or false`);
  }

  return v;
}

export const optionalStr = (v: unknown, at: string, fallback: string): string => (v === undefined ? fallback : str(v, at));

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];

// A forwarder's address: the login goes there with the password in its body, so https only, except
// a loopback stand-in; and a trailing slash, so paths append cleanly.
export function apiUrl(raw: string, at: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    fail(`${at} must be https://…, got ${raw}`);
  }

  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.includes(url.hostname))) {
    fail(`${at} must be https://… (http only on loopback), got ${raw}`);
  }

  return raw.endsWith("/") ? raw : `${raw}/`;
}

// What setup asks for a key it writes, in the user's words and few of them (docs/VOICE.md): `ask`
// the question, `why` a line on what it is for where the question does not say. Yes or no, with
// what each answer does, yes being what the law counts or what keeps a parcel insured and
// declared; or several of a list the forwarder itself gives once signed in (`choices`, from its
// customs line as read), none of it being an answer too.
export type Choice = { id: number; label: string; note?: string };
// What an account holds of an `account` question: its own answer (null when it holds none) and
// what it offers to pick one from.
export type AccountAnswer = { own: number | null; choices: Choice[] };
// A yes or a no; several picked off the forwarder's own list; or `account`, an answer the user's
// account there may hold already (named so when said): read, and asked only where it holds none.
// `byDefault`: the answer a new profile takes unasked, and the ruling it makes in words (D17).
export type ByDefault<V> = { value: V; said: string };
export type Question = { key: string; ask: string; why?: string } & (
  | { yes: string; no: string; byDefault?: ByDefault<boolean> }
  | { choices(line: Line300): Choice[]; byDefault?: ByDefault<number[]> }
  | { account: string }
);

// A table's keys beyond name and room_codes, and its settings from them; `ref` checks a password
// manager reference. For setup: the forwarder's `name` and `site` as the user knows them, the
// settings written as shipped (`defaults`), and where its room code comes from: asked of the user,
// read from the signed-in account, or not kept in the profile at all. `ships`: from where.
// `S`: its settings as `parse` gives them, known only where the forwarder is opened
// (parcel-sources.ts); every other reader takes the table with its settings unnamed.
export type ForwarderTable<S = unknown> = {
  name: string;
  site: string;
  ships: string;
  defaults: Record<string, string | number | number[]>; // written as shipped
  questions: readonly Question[]; // asked, so a user's own rulings are never the plugin's
  roomCode: "asked" | "read" | "none";
  required: string[];
  optional: string[];
  parse(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string): S;
};
