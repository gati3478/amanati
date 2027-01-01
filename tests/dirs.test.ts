// dirs.ts — where the user's profile, ledger and caches live: the XDG base directories, read at
// call time from the environment given, so nothing of the user's sits in the code directory.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { cacheDir, configDir, dataDir, SKILL_DIR } from "../plugin/skills/amanati/scripts/core/dirs.ts";
import { loadProfile, overImap, parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { SKILL_ROOT, tempDir } from "./harness.ts";
import { userInfo } from "node:os";

const APP = "amanati";
const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");

// Every path a script takes from where the code sits starts here, so a script moved to a folder
// still finds the dashboard's files, the add-ons beside the skill and the password script.
test("SKILL_DIR is the skill's own folder", () => {
  expect(SKILL_DIR).toBe(SKILL_ROOT);
});

describe("XDG directories", () => {
  const cases = [
    { fn: configDir, variable: "XDG_CONFIG_HOME", fallback: ".config" },
    { fn: dataDir, variable: "XDG_DATA_HOME", fallback: join(".local", "share") },
    { fn: cacheDir, variable: "XDG_CACHE_HOME", fallback: ".cache" },
  ];

  for (const { fn, variable, fallback } of cases) {
    test(`${fn.name}: ${variable} when absolute, else ~/${fallback}`, () => {
      const home = tempDir();
      expect(fn({ HOME: home })).toBe(join(home, fallback, APP));
      expect(fn({ HOME: home, [variable]: "/x" })).toBe(join("/x", APP));
      // The XDG spec: a relative path in one of these variables is invalid and ignored.
      expect(fn({ HOME: home, [variable]: "rel" })).toBe(join(home, fallback, APP));
    });
  }
});

describe("the profile's defaults", () => {
  test("with no AMANATI_PROFILE, the profile is read from the config directory", async () => {
    const home = tempDir();
    await expect(loadProfile({ HOME: home })).rejects.toThrow(`no profile at ${join(home, ".config", APP, "profile.toml")}`);
  });

  test("the ledger defaults to the data directory; a relative path is the profile's folder", async () => {
    const text = await Bun.file(FIXTURE).text();
    const data = join(tempDir(), "data");
    expect(parseProfile(text, "/profile/dir", data).ledgerPath).toBe(join(data, "ledger.jsonl"));
    expect(parseProfile(`${text}\n[ledger]\npath = "x.jsonl"\n`, "/profile/dir", data).ledgerPath).toBe("/profile/dir/x.jsonl");
  });

  test("a mailbox cert named without a folder sits beside the profile", async () => {
    const text = (await Bun.file(FIXTURE).text()).replace(/^(user = .*)$/m, '$1\ncert = "bridge-cert.pem"');
    expect(parseProfile(text, "/profile/dir").mailboxes.filter(overImap)[0]!.cert).toBe("/profile/dir/bridge-cert.pem");
  });
});

test("the suite never reaches the user's own folders: HOME and XDG point at a temp folder", () => {
  const real = userInfo().homedir;
  for (const dir of [configDir(), dataDir(), cacheDir()]) {
    expect(dir.startsWith(real)).toBe(false);
  }
});
