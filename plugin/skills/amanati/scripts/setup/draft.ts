// draft.ts — the profile as setup holds it while a command runs, read and written whole, and the
// helpers every step shares.

import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { addons, type Addon } from "../addon/addon.ts";
import { render, type Verdict } from "./checks.ts";
import { cacheDir, dataDir, profilePath } from "../core/dirs.ts";
import { ParcelError } from "../core/errors.ts";
import { underLock, writeOwnerOnly } from "../core/files.ts";
import { parseProfile, type Profile } from "../core/profile.ts";
import { append } from "../core/profile-text.ts";
import { CredentialError, type Located } from "../managers/credentials.ts";
import type { ForwarderTable } from "../forwarders/forwarder-table.ts";
import { type Io, Refused } from "./setup-io.ts";

export type Env = Record<string, string | undefined>;
export type Registry = Readonly<Record<string, ForwarderTable>>;
// `read`: the file as this command last saw it; `text`: the same with plain line ends, and with a
// first profile's [secrets], held until the part that follows is written with it. `vault`:
// --vault's, null when it was not given. `tokenVault`: what the profile's token said, once a run.
export type Draft = {
  path: string;
  read: string;
  text: string;
  profile: Profile | null;
  env: Env;
  vault: string | null;
  tokenVault?: Promise<string>;
  registry: Registry;
  addons: Addon[];
  // The logins found at a site this run, so a site searched to pick the forwarder is not searched again.
  loginsAt?: Map<string, Located[]>;
};

export const YES = /^y(es)?$/i;
export const YES_OR_NO = /^(y(es)?|no?)$/i;
// Replaces Homebrew's folders, where brew is looked for when PATH lacks it.
export const HOMEBREW_ENV = "AMANATI_HOMEBREW";
// The flags of the yes that installs what is missing, and of the password manager's question.
export const INSTALL = "install";
export const MANAGER = "manager";

export const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
export const parse = (d: Draft, text: string): Profile =>
  parseProfile(text, dirname(d.path), dataDir(d.env), d.registry, cacheDir(d.env), d.addons);
// A check's verdict, said; true when it is ok.
export function said(io: Io, v: Verdict): boolean {
  io.say(render([v])[0]!);
  return v.state === "ok";
}

// A yes-or-no question as it is put: the question, a line on what it is for where one is needed,
// what each answer does.
export const yn = (ask: string, why: string | undefined, yes: string, no: string): string =>
  [ask, ...(why ? [`  ${why}`] : []), `  y  ${yes}`, `  n  ${no}`].join("\n");

// Its answer; anything but y or n is no answer.
export async function yes(io: Io, key: string, question: string): Promise<boolean> {
  for (;;) {
    const typed = await io.ask(key, question);
    if (YES_OR_NO.test(typed)) {
      return YES.test(typed);
    }

    io.say(`  ${typed} is not y or n`);
  }
}

const onDisk = (path: string): string => (existsSync(path) ? readFileSync(path, "utf8") : "");

// A profile saved with Windows' line ends is edited without them, and written back with them. One
// that mixes both keeps each line's own.
const CRLF = "\r\n";
const BARE_END = /(?<!\r)\n/;
const windows = (text: string): boolean => text.includes(CRLF) && !BARE_END.test(text);
const plain = (text: string): string => (windows(text) ? text.replaceAll(CRLF, "\n") : text);
const endedAs = (was: string, text: string): string => (windows(was) ? text.replaceAll("\n", CRLF) : text);

const CHANGED = "the profile changed while this ran, and what was left to write no longer fits it: that is not written, run this again";

// One edit of the profile, made on the file as it stands now and not as this command read it:
// another may have written it since (a harness runs several at once, and each takes seconds to
// prove its part), or the user's own hand. Checked by the reader every script loads it with, then
// written. One that no longer fits (the same table from both) stops, and nothing is written.
export function save(d: Draft, edit: (text: string) => string): Profile {
  return underLock(d.path, () => {
    const now = onDisk(d.path);
    const moved = now !== d.read;
    try {
      // What was proven was read through this command's [secrets], not through another's.
      if (moved && !Bun.deepEquals(parse(d, now).secrets, d.profile?.secrets)) {
        throw new ParcelError(CHANGED);
      }

      const text = edit(moved ? plain(now) : d.text);
      const profile = parse(d, text);
      const read = endedAs(now, text);
      writeOwnerOnly(d.path, read);
      Object.assign(d, { read, text, profile });
      return profile;
    } catch (e) {
      throw moved && e instanceof ParcelError ? new ParcelError(CHANGED) : e;
    }
  });
}

// An edit that tells the profile of what has already happened elsewhere (a login moved): made on the
// file as it stands, whatever a hand did to it meanwhile, since refusing it would leave the profile
// wrong. One that finds nothing to edit there is said, and writes nothing. The draft stays as it was
// read, so the next `save` still sees the hand's change.
export function follow(d: Draft, edit: (text: string) => string): void {
  underLock(d.path, () => {
    const now = onDisk(d.path);
    const text = edit(plain(now));
    if (text === plain(now)) {
      throw new ParcelError("It is on no line of the profile that setup can edit");
    }

    writeOwnerOnly(d.path, endedAs(now, text));
  });
}

// What a hand wrote in a way the line edits of profile-text.ts do not reach (a table on one line, a
// value over several, a key in quotes) is left to that hand.
export const anotherWay = (d: Draft, what: string): ParcelError =>
  new ParcelError(`${what} is written another way in ${d.path}: edit it there`);

export type Toml = Record<string, unknown>;
export const atKey =
  (key: string) =>
  (toml: Toml): unknown =>
    key.split(".").reduce<unknown>((at, part) => (at as Toml | undefined)?.[part], toml);

function tomlOf(text: string): Toml | null {
  try {
    return Bun.TOML.parse(text) as Toml;
  } catch {
    return null;
  }
}

// A table can be added under `header` only where the hand did not write the ones beside it, `what`,
// on one line.
export function takesTable(d: Draft, what: string, header: string): void {
  if (!tomlOf(append(d.text, `${header}\n`))) {
    throw anotherWay(d, what);
  }
}

// An edit's `text`, once it reads back with `value` where `at` looks, or with nothing there for
// undefined. `what` is the part a stop names, the key itself unless the hand wrote the one above it.
export function readsBack(d: Draft, text: string, what: string, value: unknown, at: (toml: Toml) => unknown = atKey(what)): string {
  const toml = tomlOf(text);
  if (!toml || !Bun.deepEquals(at(toml), value)) {
    throw anotherWay(d, what);
  }

  return text;
}

// A password manager that is locked or signed out: no answer given to setup is at fault.
export const managerShut = (e: unknown): boolean => e instanceof CredentialError && e.state !== null;

// An expected failure inside a step is said, and the step asks again; one no other answer would
// help stops the command, and anything else is a bug.
export async function tried<T>(io: Io, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof ParcelError) || e instanceof Refused || managerShut(e)) {
      throw e;
    }

    io.say(`  FIX  ${e.message}`);
    return null;
  }
}

// The profile as it stands, read by the reader every script loads it with; none yet is an empty draft.
export async function draft(env: Env, vault: string | null, registry: Registry): Promise<Draft> {
  const path = profilePath(env);
  const read = onDisk(path);
  const d: Draft = { path, read, text: plain(read), profile: null, env, vault, registry, addons: await addons() };
  if (existsSync(path)) {
    d.profile = parse(d, read);
  }

  return d;
}
