// What `setup.ts set` may write, read from its own refusal on a profile holding every forwarder,
// and held against the profile's shape: a key whose value is a command line, an address or a
// program is never one of them. Order mail is untrusted text the model reads, and a line of it
// taken as an instruction must not be able to point a sign-in at another host or name what is run.

import { expect, test } from "bun:test";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addons } from "../plugin/skills/amanati/scripts/addon/addon.ts";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { runScript, tempDir } from "./harness.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "compat", "profile.toml");
const NOT_A_KEY = "no.such-key";
// The address of the user's own dashboard page: the scripts print it and send nothing to it.
const ADDRESS_ALLOWED = ["dashboard.url"];
// A forwarder's keys that say where its sign-in goes, whether or not a profile writes them.
const SIGN_IN_KEYS = ["api", "site"];
// Keys naming a path a program is started on that the fixture, in the first user's shape, does not write.
const UNWRITTEN_PROGRAM_KEYS = ["browser.user_data_dir"];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isAddress = (v: string): boolean => v.includes("://");
const isProgram = (v: string): boolean => v.startsWith("/") || v.startsWith("~");

// Every key of the profile as `set` would name it, a list of tables counted once under its name.
function keys(table: Record<string, unknown>, at = ""): [string, unknown][] {
  return Object.entries(table).flatMap(([name, v]): [string, unknown][] => {
    const key = at ? `${at}.${name}` : name;
    const tables = Array.isArray(v) && v.every(isObject) ? (v as Record<string, unknown>[]) : isObject(v) ? [v] : null;
    return tables ? tables.flatMap((t) => keys(t, key)) : [[key, v]];
  });
}

const shaped = (v: unknown): boolean =>
  typeof v === "string" ? isAddress(v) || isProgram(v) : Array.isArray(v) && v.every((x) => typeof x === "string") && v.length > 1;

async function settable(): Promise<string[]> {
  const dir = tempDir();
  const profile = join(dir, "profile.toml");
  copyFileSync(FIXTURE, profile);

  const r = await runScript("setup.ts", ["set", NOT_A_KEY, "x"], { PATH: dir, HOME: dir, AMANATI_PROFILE: profile });
  const said = `setup: set writes an answer setup asked for, or an add-on's key for a forwarder, not ${NOT_A_KEY}: `;
  expect(r.err.trim()).toStartWith(said);

  return r.err.trim().slice(said.length).split(", ");
}

test("set writes no key that holds a command line, an address or a program, on a profile with every forwarder", async () => {
  const profile = Bun.TOML.parse(readFileSync(FIXTURE, "utf8")) as Record<string, unknown>;
  const dangerous = [
    ...keys(profile)
      .filter(([, v]) => shaped(v))
      .map(([key]) => key),
    ...Object.keys(FORWARDER_TABLES).flatMap((id) => SIGN_IN_KEYS.map((key) => `forwarders.${id}.${key}`)),
    ...UNWRITTEN_PROGRAM_KEYS,
  ];
  // The scan sees the kinds it is for: a command line, a program, a mail server's address.
  expect(dangerous).toEqual(
    expect.arrayContaining(["secrets.token_command", "browser.chromium", "mailboxes.imap", "forwarders.boxette.api"]),
  );

  const may = await settable();
  expect(Object.keys(FORWARDER_TABLES).filter((id) => !may.includes(`forwarders.${id}.login`))).toEqual([]);
  expect(may.filter((key) => dangerous.includes(key) && !ADDRESS_ALLOWED.includes(key))).toEqual([]);
});

// An add-on's table keyed by forwarder id is written only by a forwarder's id: never another key
// of the add-on's, which may say where a secret is sent.
test("set names only keys of [declare], [dashboard] and a forwarder's table, of a mailbox its archiving alone, and of an add-on's table by forwarder id a forwarder's: of Amazon its login alone: none of [secrets], [browser] or [ledger]", async () => {
  const may = await settable();
  const byForwarder = (await addons()).flatMap((a) => a.byForwarder);
  const ids = Object.keys(FORWARDER_TABLES);
  const addonKey = (key: string): boolean => byForwarder.some((t) => key.startsWith(`${t}.`) && ids.includes(key.slice(t.length + 1)));
  const core = may.filter((key) => !addonKey(key));
  expect([...new Set(core.map((key) => key.split(".")[0]))].sort()).toEqual(["amazon", "dashboard", "declare", "forwarders", "mailboxes"]);
  expect(may.filter((key) => key.startsWith("amazon."))).toEqual(["amazon.login"]);
  // A mailbox's archiving is a yes or a no: its folder is the one the server marks, never a value given.
  expect(may.filter((key) => key.startsWith("mailboxes.") && !key.endsWith(".archive"))).toEqual([]);
});
