// The plugin's session-start hook: one line for the model while the skill cannot file yet (no
// profile, or one with no forwarder), one when bun is missing, and nothing otherwise. It is a
// shell script, so a machine without bun still gets its lines; it must look for the profile where
// setup.ts writes it.

import { describe, expect, test } from "bun:test";
import { install } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fakeBin, PLUGIN_ROOT, runScript, tempDir } from "./harness.ts";

const ROOT = PLUGIN_ROOT;
const HOOKS = join(ROOT, "hooks", "hooks.json");
const SCRIPT = join(ROOT, "hooks", "session-start.sh");
const STOP = join(ROOT, "hooks", "stop.sh");

const NO_PROGRAMS = "/nonexistent";
const GMAIL = {
  matcher: "mcp__.*__(search_threads|get_thread|get_message|download_gmail_attachment)",
  hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/gmail.sh"' }],
};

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
  return /^setup: no profile at (.*): begin with/.exec(r.err.trim())![1]!;
}

describe("the session-start hook", () => {
  test("Claude Code loads it: hooks.json wraps its events in `hooks`, and the command is the script, under the plugin's root", () => {
    const { hooks } = JSON.parse(readFileSync(HOOKS, "utf8"));
    expect(hooks).toEqual({
      SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/session-start.sh"' }] }],
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/yes-gate.sh" claude' }] }],
      PostToolUse: [GMAIL],
      PostToolUseFailure: [GMAIL],
      Stop: [{ hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/stop.sh"' }] }],
    });
    expect(existsSync(SCRIPT)).toBe(true);
    expect(existsSync(STOP)).toBe(true);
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

  // Claude Code's shell keeps the PATH its session started with (seen 22-12-2026: each command runs
  // `zsh -c source <snapshot>`, and bun's installer writes its PATH line to ~/.zshrc alone), so bun
  // installed now runs only in a new session.
  test("without bun it says so first, whatever the profile, and that a new session runs it once installed", () => {
    const home = tempDir();
    const noBun = `The amanati skill's scripts run on bun, which is not installed: install it before anything else (\`${install("bun")}\`), then the user starts a new session, since a session keeps the PATH it started with.\n`;
    const none = hook({ HOME: home, PATH: NO_PROGRAMS });
    expect(none.out.split("\n").length).toBe(3);
    expect(none.out.startsWith(noBun)).toBe(true);
    expect(none.out).toContain("not set up (no profile at ");

    profileAt(home, '[secrets]\nmanager = "proton-pass"\n\n[forwarders.boxette]\n');
    expect(hook({ HOME: home, PATH: NO_PROGRAMS })).toEqual({ out: noBun, err: "", code: 0 });
  });

  test("bun where its installer puts it, off PATH, is named as such: a new session alone would not find it", () => {
    const home = tempDir();
    profileAt(home, '[secrets]\nmanager = "proton-pass"\n\n[forwarders.boxette]\n');
    const offPath = (dir: string): string =>
      `The amanati skill's scripts run on bun, which is installed in ${dir} but not on PATH: the user adds that folder to PATH and starts a new session before anything else.\n`;

    const installed = join(home, ".bun", "bin");
    mkdirSync(installed, { recursive: true });
    fakeBin(installed, "bun", "exit 0");
    expect(hook({ HOME: home, PATH: NO_PROGRAMS })).toEqual({ out: offPath(installed), err: "", code: 0 });

    // BUN_INSTALL moves it, as the installer reads it.
    const moved = join(tempDir(), "bun");
    mkdirSync(join(moved, "bin"), { recursive: true });
    fakeBin(join(moved, "bin"), "bun", "exit 0");
    expect(hook({ HOME: home, PATH: NO_PROGRAMS, BUN_INSTALL: moved })).toEqual({ out: offPath(join(moved, "bin")), err: "", code: 0 });

    // One that is no program is not bun.
    const empty = tempDir();
    profileAt(empty, '[secrets]\nmanager = "proton-pass"\n\n[forwarders.boxette]\n');
    mkdirSync(join(empty, ".bun", "bin", "bun"), { recursive: true });
    expect(hook({ HOME: empty, PATH: NO_PROGRAMS }).out).toContain("which is not installed");
  });
});

// agy's session start says the same lines, as the one JSON object agy reads from a hook: it runs a
// plugin's hook through sh from the plugin's root (antigravity.google/docs/build-plugins/ and
// /docs/hooks/, read 16-12-2026).
describe("agy's session-start hook", () => {
  const AGY_HOOKS = join(ROOT, "hooks.json");
  const agyStart = (env: Record<string, string>) => {
    const ran = Bun.spawnSync(["/bin/sh", "./hooks/agy-session-start.sh"], { cwd: ROOT, env: { PATH: onlyBun(), ...env } });
    return { out: ran.stdout.toString(), err: ran.stderr.toString(), code: ran.exitCode };
  };
  const said = (out: string): string[] =>
    JSON.parse(out).injectSteps.map((s: { systemMessage: { systemMessage: string } }) => s.systemMessage.systemMessage);

  test("agy runs it at a session's start, from the plugin's root", () => {
    expect(JSON.parse(readFileSync(AGY_HOOKS, "utf8")).amanati.SessionStart).toEqual([
      { type: "command", command: "sh ./hooks/agy-session-start.sh", timeout: 10 },
    ]);
  });

  test("what Claude Code's hook says, as one system message; nothing said is an empty object", () => {
    const home = tempDir();
    const r = agyStart({ HOME: home });
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(said(r.out)).toEqual([hook({ HOME: home }).out.trimEnd()]);

    profileAt(home, '[secrets]\nmanager = "proton-pass"\n\n[forwarders.boxette]\n');
    expect(agyStart({ HOME: home })).toEqual({ out: "{}\n", err: "", code: 0 });
  });

  test("lines naming a path with quotes and backslashes, or bun missing, stay one JSON string", () => {
    const home = tempDir();
    const odd = join(home, 'a "quoted"\\folder', "profile.toml");
    expect(said(agyStart({ HOME: home, AMANATI_PROFILE: odd }).out)).toEqual([hook({ HOME: home, AMANATI_PROFILE: odd }).out.trimEnd()]);

    const none = agyStart({ HOME: home, PATH: NO_PROGRAMS });
    expect(said(none.out)[0]!.split("\n").length).toBe(2);
    expect(said(none.out)[0]).toContain("which is not installed");
  });
});

// The Stop hook: a dashboard a script of this session wrote, and that waits for the user's own page,
// is handed over before the turn ends. It holds the turn once, and only in the session whose
// transcript printed the moment the script left in the cache's `dashboard/hand-over`.
describe("the stop hook", () => {
  const HOOK_PATH = "/usr/bin:/bin"; // sh's own words, and grep
  const stop = (env: Record<string, string>, input: Record<string, unknown>) => {
    const ran = Bun.spawnSync(["/bin/sh", STOP], { env: { PATH: HOOK_PATH, ...env }, stdin: Buffer.from(JSON.stringify(input)) });
    return { out: ran.stdout.toString(), err: ran.stderr.toString(), code: ran.exitCode };
  };
  const AT = "2026-12-14T18:18:40.123Z";
  const PAGE = "https://example.test/d";
  const UPDATE = `update ${PAGE}`;
  // `tried`: the accounts and sessions `dashboard.ts unreached` and `later` have added.
  const leave = (cache: string, kind: string, tried: string[] = []): string => {
    const folder = join(cache, "amanati", "dashboard");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "hand-over"), [AT, join(folder, "dashboard.json"), kind, ...tried, ""].join("\n"));
    return join(folder, "dashboard.json");
  };
  const transcript = (dir: string, text: string): string => {
    writeFileSync(join(dir, "t.jsonl"), `${JSON.stringify({ type: "user", text })}\n`);
    return join(dir, "t.jsonl");
  };
  const ending = (path: string, active = false) => ({ hook_event_name: "Stop", stop_hook_active: active, transcript_path: path });

  test("a session that printed the moment is held once, told the job and the command that ends it, never a tool", () => {
    const home = tempDir();
    const data = leave(join(home, ".cache"), UPDATE);
    const r = stop({ HOME: home }, ending(transcript(home, `dashboard written ${AT}, to hand over`)));
    expect([r.err, r.code]).toEqual(["", 0]);
    const { decision, reason } = JSON.parse(r.out);
    expect(decision).toBe("block");
    expect(reason).toContain(data);
    expect(reason).toContain(`${join(ROOT, "skills", "amanati", "scripts", "dashboard.ts")} handed ${AT}`);
    expect(reason).toContain(PAGE);
    for (const verb of ["unreached", "later"]) {
      expect(reason).toContain(`${join(ROOT, "skills", "amanati", "scripts", "dashboard.ts")} ${verb} ${AT}`);
    }

    expect(reason).toContain(join(ROOT, "skills", "amanati", "harness", "claude-code.md"));
    expect(reason).not.toMatch(/ArtifactData|upload_asset|db_write|Artifact tool/);

    expect(stop({ HOME: home }, ending(transcript(home, `dashboard written ${AT}, to hand over`), true))).toEqual({
      out: "",
      err: "",
      code: 0,
    });
  });

  // A harness with no tool for the page would be held at every job that writes one (seen in the
  // code 22-12-2026): it records the no once, as a page deleted is recorded (D18), and says how to undo it.
  test("a page still to be made is the job named instead; a session with no tool for it declines it once", () => {
    const home = tempDir();
    leave(join(home, ".cache"), "make");
    const { reason } = JSON.parse(stop({ HOME: home }, ending(transcript(home, AT))).out);
    expect(reason).toContain("no page of the user's own yet");
    const setup = join(ROOT, "skills", "amanati", "scripts", "setup.ts");
    expect(reason).toContain(
      `With no tool for the page in this session, run \`${setup} set dashboard.artifact false\` and then that command, and say in one line that no page is made and \`setup.ts set dashboard.artifact true\` asks for one again.`,
    );
  });

  test("another session's moment, no moment left, or no transcript: the turn ends as it would", () => {
    const home = tempDir();
    expect(stop({ HOME: home }, ending(transcript(home, AT)))).toEqual({ out: "", err: "", code: 0 });
    leave(join(home, ".cache"), UPDATE);
    expect(stop({ HOME: home }, ending(transcript(home, "dashboard written 2026-12-14T09:00:00.000Z, to hand over")))).toEqual({
      out: "",
      err: "",
      code: 0,
    });
    expect(stop({ HOME: home }, ending(join(home, "none.jsonl")))).toEqual({ out: "", err: "", code: 0 });
    expect(stop({ HOME: home }, { hook_event_name: "Stop", stop_hook_active: false })).toEqual({ out: "", err: "", code: 0 });
    writeFileSync(join(home, ".cache", "amanati", "dashboard", "hand-over"), "");
    expect(stop({ HOME: home }, ending(transcript(home, "what is the weather")))).toEqual({ out: "", err: "", code: 0 });
  });

  // 01-01-2027: an account that cannot see the page (`not found`), or a session that could not bring
  // the data, leaves it behind, and the user's next session brings it.
  describe("a hand-over a session could not make", () => {
    const WORK = "/home/me/.claude-work";
    const ONE = "session-one";
    const ATTENDED = { CLAUDE_CODE_SESSION_ATTENDED: "1" };
    const QUIET = { out: "", err: "", code: 0 };
    const other = (home: string): Record<string, unknown> => ending(transcript(home, "what is the weather"));
    const printed = (home: string): Record<string, unknown> => ending(transcript(home, `dashboard written ${AT}, to hand over`));

    test("holds a session that never ran the skill, and tells it all it needs", () => {
      const home = tempDir();
      const data = leave(join(home, ".cache"), UPDATE, [WORK]);
      const r = stop({ HOME: home, ...ATTENDED }, other(home));
      expect([r.err, r.code]).toEqual(["", 0]);
      const { decision, reason } = JSON.parse(r.out);
      expect(decision).toBe("block");
      const command = `${join(ROOT, "skills", "amanati", "scripts", "dashboard.ts")}`;
      for (const said of [
        data,
        PAGE,
        AT,
        join(ROOT, "skills", "amanati", "harness", "claude-code.md"),
        `${command} handed ${AT}`,
        `not found, run \`${command} unreached ${AT}\``,
        `${command} later ${AT}`,
      ]) {
        expect(reason).toContain(said);
      }

      expect(reason).not.toMatch(/ArtifactData|upload_asset|db_write|Artifact tool/);
      expect(stop({ HOME: home, ...ATTENDED }, { ...other(home), stop_hook_active: true })).toEqual(QUIET);
    });

    // The reason of a hold is in the transcript, so a session held once holds the moment from then on.
    test("says it the same way to a session whose transcript holds the moment, and only to one that is attended", () => {
      const home = tempDir();
      leave(join(home, ".cache"), UPDATE, [WORK]);
      expect(JSON.parse(stop({ HOME: home, ...ATTENDED }, printed(home)).out).reason).not.toContain("this session wrote");
      expect(stop({ HOME: home, CLAUDE_CODE_SESSION_ATTENDED: "0" }, printed(home))).toEqual(QUIET);
    });

    test("never holds an account that could not, though its transcript holds the moment", () => {
      const home = tempDir();
      leave(join(home, ".cache"), UPDATE, [WORK]);
      expect(stop({ HOME: home, CLAUDE_CONFIG_DIR: WORK, ...ATTENDED }, printed(home))).toEqual(QUIET);
      // The account whose folder is the default one, second in the list.
      leave(join(home, ".cache"), UPDATE, [WORK, `${home}/.claude`]);
      expect(stop({ HOME: home, ...ATTENDED }, printed(home))).toEqual(QUIET);
      expect(stop({ HOME: home, CLAUDE_CONFIG_DIR: "", ...ATTENDED }, printed(home))).toEqual(QUIET);
      expect(stop({ HOME: home, CLAUDE_CONFIG_DIR: "/home/me/.claude-third", ...ATTENDED }, other(home)).out).toContain("block");
    });

    test("never holds a session that could not, and holds the next one of its account", () => {
      const home = tempDir();
      leave(join(home, ".cache"), UPDATE, [ONE]);
      expect(stop({ HOME: home, CLAUDE_CODE_SESSION_ID: ONE, ...ATTENDED }, printed(home))).toEqual(QUIET);
      expect(stop({ HOME: home, CLAUDE_CODE_SESSION_ID: "session-two", ...ATTENDED }, other(home)).out).toContain("block");
    });

    // It may be about anything, so one that runs none of the commands (stopped by the user, or not
    // allowed to) is not held again at each turn.
    test("holds a session once for the same data, whatever it then does, and the next one after it", () => {
      const home = tempDir();
      const record = join(home, ".cache", "amanati", "dashboard", "hand-over");
      leave(join(home, ".cache"), UPDATE, [WORK]);
      const left = readFileSync(record, "utf8");
      const one = { HOME: home, CLAUDE_CODE_SESSION_ID: ONE, ...ATTENDED };
      expect(stop(one, other(home)).out).toContain("block");
      expect(readFileSync(record, "utf8")).toBe(`${left}${ONE}\n`);
      expect(stop(one, printed(home))).toEqual(QUIET);
      expect(stop({ ...one, CLAUDE_CODE_SESSION_ID: "session-two" }, other(home)).out).toContain("block");
    });

    test("where it cannot note whom it asked, it asks nobody, in silence", () => {
      const home = tempDir();
      const record = join(home, ".cache", "amanati", "dashboard", "hand-over");
      leave(join(home, ".cache"), UPDATE, [WORK]);
      chmodSync(record, 0o444);
      expect(stop({ HOME: home, CLAUDE_CODE_SESSION_ID: ONE, ...ATTENDED }, other(home))).toEqual(QUIET);
    });

    test("never holds a run nobody attends, such as `claude -p`, nor one that does not say", () => {
      const home = tempDir();
      leave(join(home, ".cache"), UPDATE, [WORK]);
      expect(stop({ HOME: home, CLAUDE_CODE_SESSION_ATTENDED: "0" }, other(home))).toEqual(QUIET);
      expect(stop({ HOME: home }, other(home))).toEqual(QUIET);
    });

    test("while no session has failed, or there is no page yet to bring up to date, another session is left alone", () => {
      const home = tempDir();
      leave(join(home, ".cache"), UPDATE);
      expect(stop({ HOME: home, ...ATTENDED }, other(home))).toEqual(QUIET);
      leave(join(home, ".cache"), "make", [WORK]);
      expect(stop({ HOME: home, ...ATTENDED }, other(home))).toEqual(QUIET);
    });
  });

  test("it looks where the scripts write: XDG_CACHE_HOME when absolute, else ~/.cache", () => {
    for (const [env, cache] of [
      [(h: string) => ({ HOME: h, XDG_CACHE_HOME: join(h, "xdg") }), (h: string) => join(h, "xdg")],
      [(h: string) => ({ HOME: h, XDG_CACHE_HOME: "relative" }), (h: string) => join(h, ".cache")],
    ] as const) {
      const home = tempDir();
      leave(cache(home), UPDATE);
      expect(stop(env(home), ending(transcript(home, AT))).out).toContain('"decision":"block"');
    }
  });
});
