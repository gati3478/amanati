// The plugin's session-start hook: one line for the model while the skill has no profile, and
// nothing once it has one. It is a shell script, so a machine without bun still gets the line; it
// must look for the profile where setup.ts writes it.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runScript, tempDir } from "./harness.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");
const HOOKS = join(ROOT, "hooks", "hooks.json");
const SCRIPT = join(ROOT, "hooks", "session-start.sh");

const hook = (env: Record<string, string>) => {
  const ran = Bun.spawnSync(["/bin/sh", SCRIPT], { env: { PATH: "/nonexistent", ...env } });
  return { out: ran.stdout.toString(), err: ran.stderr.toString(), code: ran.exitCode };
};

// Where setup.ts looks, said by setup.ts itself.
async function setupLooksAt(env: Record<string, string>): Promise<string> {
  const r = await runScript("setup.ts", ["show"], { PATH: "/nonexistent", ...env });
  return /^setup: no profile at (.*): begin with/.exec(r.err.trim())![1];
}

describe("the session-start hook", () => {
  test("Claude Code loads it: hooks.json wraps its events in `hooks`, and the command is the script, under the plugin's root", () => {
    const { hooks } = JSON.parse(readFileSync(HOOKS, "utf8"));
    expect(hooks).toEqual({ SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"' }] }] });
    expect(existsSync(SCRIPT)).toBe(true);
  });

  test("with no profile it says one line, naming where setup will write one; it looks where setup looks", async () => {
    const home = tempDir();
    const envs: Record<string, string>[] = [{ HOME: home }, { HOME: home, XDG_CONFIG_HOME: join(home, "xdg") }, { HOME: home, XDG_CONFIG_HOME: "relative" }, { HOME: home, AMANATI_PROFILE: join(home, "mine.toml") }, { HOME: home, AMANATI_PROFILE: "" }];
    for (const env of envs) {
      const at = await setupLooksAt(env);
      const r = hook(env);
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(r.out).toBe(`The amanati skill is installed and not set up (no profile at ${at}): when the user first brings it a parcel or an order, set it up with them before anything else (its SKILL.md, § Setting up).\n`);
    }
  });

  test("with a profile it says nothing", () => {
    const home = tempDir();
    const profile = join(home, ".config", "amanati", "profile.toml");
    mkdirSync(dirname(profile), { recursive: true });
    writeFileSync(profile, '[secrets]\nmanager = "proton-pass"\n');
    expect(hook({ HOME: home })).toEqual({ out: "", err: "", code: 0 });
  });
});
