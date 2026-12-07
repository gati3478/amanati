// sheet.ts on a profile with no [sheet]: the skill's own commands there are in the skill's
// tests/minimal-profile.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette } from "../../amanati/tests/fake-boxette.ts";
import { startFakeChromium } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";

const FIXTURE = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures", "profile-proton.toml");
const PASSWORD = secret("invented-password");
const USER = "test@example.test";
const TRACK = "1Z9990001999";
const SHEET_TS = "../../spending-sheet/scripts/sheet.ts"; // runScript resolves a script against the skill's scripts/

let stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((s) => s());
});

// The fixture as it is, bar the stand-ins' addresses: no [sheet], no [dashboard]. A [browser] on a
// stand-in Chromium records any sheet read a command would make.
function minimal(over: (toml: string) => string = (t) => t) {
  const boxette = startFakeBoxette({ token: "t", roomCode: "BX5555", parcels: [{ shipmentId: 7, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE", onlineShop: "store.moma.org", declaredUsd: "52.00", isDeclared: true, services: [113, 209], trCode: TRACK, description: "", shipmentTypeId: 3, isPaid: null }] });
  const chromium = startFakeChromium();
  stops.push(boxette.stop, chromium.stop);

  const dir = tempDir();
  const calls = join(dir, "calls");
  fakeBin(dir, "pass-cli", `echo "pass-cli $*" >> "${calls}"\ncase "$*" in "item view"*) echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`);
  const toml = readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${boxette.url}"`) + `\n[browser]\ncdp_url = "${chromium.url}"\nchromium = "/nonexistent/chromium"\n`;
  expect(toml).not.toMatch(/^\[(sheet|dashboard)\]/m);
  writeFileSync(join(dir, "profile.toml"), over(toml));

  // NBG's address on a closed port: a rate read none of these commands should make fails loudly.
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: "http://127.0.0.1:1/nbg" };
  const called = (): string[] => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { boxette, chromium, dir, env, called, run: (script: string, args: string[]) => runScript(script, args, env) };
}

describe("sheet.ts", () => {
  for (const cmd of ["plan", "import"]) {
    test(`${cmd} refuses in one line naming the missing [sheet], with no stack trace, and opens no browser`, async () => {
      const t = minimal();
      const r = await t.run(SHEET_TS, [cmd]);
      expect(r.code).not.toBe(0);
      expect(r.err.trim().split("\n")).toEqual([expect.stringMatching(/^sheet: the profile has no \[sheet\] with spreadsheet_id, planner_gid and incoming_gid: add them/)]);
      expect(r.out).toBe("");
      expect(t.chromium.http).toEqual([]);
    });
  }
});
