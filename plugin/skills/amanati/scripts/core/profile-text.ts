// profile-text.ts — a profile's tables as TOML text, for setup: a table written whole, appended
// under what is there, and the one edit in place, a key of a table. Nothing else in a profile is
// rewritten, so its comments and order stay the user's. Pure.

import { ParcelError } from "./errors.ts";

export type Value = string | number | boolean | Value[];

// A JSON string is a valid TOML basic string.
const toml = (v: Value): string =>
  Array.isArray(v) ? `[${v.map(toml).join(", ")}]` : typeof v === "string" ? JSON.stringify(v) : String(v);

// `header` as it stands in a file: "[secrets]", "[forwarders.boxette]", "[[mailboxes]]". A key with
// no value is left out.
export const keyLine = (key: string, value: Value): string => `${key} = ${toml(value)}`;

export function table(header: string, values: Record<string, Value | null | undefined>): string {
  const lines = Object.entries(values).flatMap(([key, v]) => (v === null || v === undefined ? [] : [keyLine(key, v)]));
  return `${[header, ...lines].join("\n")}\n`;
}

export const append = (text: string, tableText: string): string => (text.trim() ? `${text.trimEnd()}\n\n${tableText}` : tableText);

const SECRETS = "[secrets]";
const HEADER = /^\s*\[/;
const KEY_LINE = /^\s*([\w.-]+)\s*=/; // a dotted key (lane.gb) is a key line too

// `key` of the table under `header`: its line replaced where it stands, else added after the
// table's last key; no value takes the line out. A table the text lacks is added whole, under what
// is there. Of several tables with one header, the one holding the line `own`: none is an error.
export function setKey(text: string, header: string, key: string, value: Value | null, own?: string): string {
  const lines = text.split("\n");
  const endOf = (start: number): number => {
    const next = lines.findIndex((l, i) => i > start && HEADER.test(l));
    return next < 0 ? lines.length : next;
  };
  const start = lines.findIndex(
    (l, i) => l.trim() === header && (own === undefined || lines.slice(i, endOf(i)).some((x) => x.trim() === own)),
  );
  if (start < 0) {
    if (own !== undefined) {
      throw new Error(`no ${header} holding ${own}`);
    }

    return value === null ? text : append(text, table(header, { [key]: value }));
  }

  const end = endOf(start);
  const mine = new RegExp(`^\\s*${key.replaceAll(".", "\\.")}\\s*=`);
  const at = lines.findIndex((l, i) => i > start && i < end && mine.test(l));
  if (value === null) {
    if (at >= 0) {
      lines.splice(at, 1);
    }
  } else if (at >= 0) {
    lines[at] = keyLine(key, value);
  } else {
    lines.splice(lines.findLastIndex((l, i) => i < end && (i === start || KEY_LINE.test(l))) + 1, 0, keyLine(key, value));
  }

  return lines.join("\n");
}

// `values` into the table under `header`: added whole where the text has none, else each key after
// the table's last. A key it holds is refused: what the user wrote is never overwritten here.
export function addToTable(text: string, header: string, values: Record<string, Value>): string {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => l.trim() === header);
  if (start < 0) {
    return append(text, table(header, values));
  }

  const next = lines.findIndex((l, i) => i > start && HEADER.test(l));
  const own = lines.slice(start + 1, next < 0 ? lines.length : next);
  const held = Object.keys(values).find((key) => own.some((l) => KEY_LINE.exec(l)?.[1] === key));
  if (held) {
    throw new ParcelError(`${header} holds ${held} already: edit it in the profile, which setup does not overwrite`);
  }

  return Object.entries(values).reduce((t, [key, value]) => setKey(t, header, key, value), text);
}

const BLANK_OR_COMMENT = /^\s*(#.*)?$/;

// The table under `header` taken out: of several with one header, the one holding the line `own`.
// It ends where the next table's blank and comment lines begin, and the blank lines above it go
// with it, so what is left reads as if it had never been there.
export function removeTable(text: string, header: string, own?: string): string {
  const lines = text.split("\n");
  const ends = (start: number): number => {
    const next = lines.findIndex((l, i) => i > start && HEADER.test(l));
    let end = next < 0 ? lines.length : next;
    while (end > start + 1 && BLANK_OR_COMMENT.test(lines[end - 1]!)) {
      end--;
    }

    return end;
  };
  const start = lines.findIndex(
    (l, i) => l.trim() === header && (own === undefined || lines.slice(i, ends(i)).some((x) => x.trim() === own)),
  );
  if (start < 0) {
    throw new ParcelError(`the profile has no ${header} table${own ? ` with ${own}` : ""}`);
  }

  let from = start;
  while (from > 0 && lines[from - 1]!.trim() === "") {
    from--;
  }

  lines.splice(from, ends(start) - from);
  return lines.join("\n");
}

// A key under [secrets], which every profile has.
export function setSecret(text: string, key: string, value: Value): string {
  if (!text.split("\n").some((l) => l.trim() === SECRETS)) {
    throw new ParcelError(`the profile has no ${SECRETS} table`);
  }

  return setKey(text, SECRETS, key, value);
}
