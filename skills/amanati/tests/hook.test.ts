// The plugin's session-start hook: one line for the model while the skill cannot file yet (no
// profile, or one with no forwarder), one when bun is missing, and nothing otherwise. It is a
// shell script, so a machine without bun still gets its lines; it must look for the profile where
// setup.ts writes it.

import { describe, expect, test } from "bun:test";
import { install } from "../scripts/machine.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeBin, runScript, tempDir } from "./harness.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const HOOKS = join(ROOT, "hooks", "hooks.json");
const SCRIPT = join(ROOT, "hooks", "session-start.sh");

const NO_PROGRAMS = "/nonexistent";

// A PATH holding bun and nothing else: the hook may lean on no other program.
function onlyBun(): string {
  const dir = tempDir();
  fakeBin(dir, "bun", "exit 0");
  return dir;
}

const hook = (env: Record<string, string>) => {
  const ran = Bun.spawnSync(["/bin/sh", SCRIPT], { env: { PATH: onlyBun(), ...env } });
  return { out: ran.stdout.toString(), err: ran.stderr.toString(), code: ran.exitCode };
};

function profileAt(home: string, toml: string): void {
  const profile = join(home, ".config", "amanati", "profile.toml");
  mkdirSync(dirname(profile), { recursive: true });
  writeFileSync(profile, toml);
}

// Where setup.ts looks, said by setup.ts itself.
async function setupLooksAt(env: Record<string, string>): Promise<string> {
  const r = await runScript("setup.ts", ["show"], { PATH: "/nonexistent", ...env });
  return /^setup: no profile at (.*): begin with/.exec(r.err.trim())![1];
}

describe("the session-start hook", () => {
  test("Claude Code loads it: hooks.json wraps its events in `hooks`, and the command is the script, under the plugin's root", () => {
    const { hooks } = JSON.parse(readFileSync(HOOKS, "utf8"));
    expect(hooks).toEqual({
      SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"' }] }],
    });
    expect(existsSync(SCRIPT)).toBe(true);
  });

  test("with no profile it says one line, naming where setup will write one; it looks where setup looks", async () => {
    const home = tempDir();
    const envs: Record<string, string>[] = [
      { HOME: home },
      { HOME: home, XDG_CONFIG_HOME: join(home, "xdg") },
      { HOME: home, XDG_CONFIG_HOME: "relative" },
      { HOME: home, AMANATI_PROFILE: join(home, "mine.toml") },
      { HOME: home, AMANATI_PROFILE: "" },
    ];
    for (const env of envs) {
      const at = await setupLooksAt(env);
      const r = hook(env);
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(r.out).toBe(
        `The amanati skill is installed and not set up (no profile at ${at}): when the user first brings it a parcel or an order, set it up with them before anything else (its SKILL.md, § Setting up).\n`,
      );
    }
  });

  test("with a profile that has a forwarder it says nothing", () => {
    for (const table of ['[forwarders.boxette]\nname = "Boxette"\n', '  [forwarders.camex]\nname = "Camex"', "[forwarders.camex]"]) {
      const home = tempDir();
      profileAt(home, `[secrets]\nmanager = "proton-pass"\n\n${table}`);
      expect(hook({ HOME: home })).toEqual({ out: "", err: "", code: 0 });
    }
  });

  test("a profile with no forwarder cannot file: it says one line, naming the command that adds one", () => {
    const home = tempDir();
    profileAt(home, '[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\n# [forwarders.boxette] is not written yet\n');
    expect(hook({ HOME: home })).toEqual({
      out: `The amanati skill is set up only in part (no forwarder in ${join(home, ".config", "amanati", "profile.toml")}): when the user first brings it a parcel or an order, add one with them before anything else (\`setup.ts add forwarder\`, its SKILL.md, § Setting up).\n`,
      err: "",
      code: 0,
    });
  });

  test("without bun it says so first, whatever the profile: no script of the skill runs without it", () => {
    const home = tempDir();
    const noBun = `The amanati skill's scripts run on bun, which is not installed: install it before anything else (\`${install("bun")}\`).\n`;
    const none = hook({ HOME: home, PATH: NO_PROGRAMS });
    expect(none.out.split("\n").length).toBe(3);
    expect(none.out.startsWith(noBun)).toBe(true);
    expect(none.out).toContain("not set up (no profile at ");

    profileAt(home, '[secrets]\nmanager = "proton-pass"\n\n[forwarders.boxette]\n');
    expect(hook({ HOME: home, PATH: NO_PROGRAMS })).toEqual({ out: noBun, err: "", code: 0 });
  });
});
