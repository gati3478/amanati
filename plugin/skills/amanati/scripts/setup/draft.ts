// draft.ts — the profile as setup holds it while a command runs, read and written whole, and the
// helpers every step shares.

import { existsSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { addons, type Addon } from "../addon/addon.ts";
import { render, type Verdict } from "./checks.ts";
import { cacheDir, dataDir } from "../core/dirs.ts";
import { ParcelError } from "../core/errors.ts";
import { writeOwnerOnly } from "../core/files.ts";
import { parseProfile, profilePath, type Profile } from "../core/profile.ts";
import type { ForwarderTable } from "../forwarders/forwarder-table.ts";
import type { Io } from "./setup-io.ts";

export type Env = Record<string, string | undefined>;
export type Registry = Readonly<Record<string, ForwarderTable>>;
// `vault`: --vault's, null when it was not given. `tokenVault`: what the profile's token said, once a run.
export type Draft = {
  path: string;
  text: string;
  profile: Profile | null;
  env: Env;
  vault: string | null;
  tokenVault?: Promise<string>;
  registry: Registry;
  addons: Addon[];
  // The logins found at a site this run, so a site searched to pick the forwarder is not searched again.
  loginsAt?: Map<string, string[]>;
};

export const YES = /^y(es)?$/i;
export const YES_OR_NO = /^(y(es)?|no?)$/i;
// Replaces the Applications folder a manager's app or a browser is looked for in, as AUTOCONFIG_ENV does its address.
export const APPLICATIONS_ENV = "AMANATI_APPLICATIONS";
export const APPLICATIONS = "/Applications";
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

// The profile with `text`, checked by the reader every script loads it with, then written.
export function save(d: Draft, text: string): Profile {
  d.profile = parse(d, text);
  writeOwnerOnly(d.path, text);
  d.text = text;
  return d.profile;
}

// An expected failure inside a step is said, and the step asks again; anything else is a bug.
export async function tried<T>(io: Io, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    io.say(`  FIX  ${e.message}`);
    return null;
  }
}

// The profile as it stands, read by the reader every script loads it with; none yet is an empty draft.
export async function draft(env: Env, vault: string | null, registry: Registry): Promise<Draft> {
  const d: Draft = { path: profilePath(env), text: "", profile: null, env, vault, registry, addons: await addons() };
  if (existsSync(d.path)) {
    d.text = readFileSync(d.path, "utf8");
    d.profile = parse(d, d.text);
  }

  return d;
}
