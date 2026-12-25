// D5 (ruled 16-12-2026, Claude Code joined 22-12-2026): under a harness that would run a filing's
// --yes unasked, the plugin ships a gate that asks the user first. Claude Code runs it before each
// Bash call and agy before each run_command, both through plugin/hooks/yes-gate.sh, which still asks
// when bun fails; pi loads plugin/hooks/pi-yes-gate.ts as an extension, and opencode takes the
// README's rules. One table of commands holds all four to the same answer.
//
//   bun test tests/yes-gate.test.ts

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REASON, YES_SCRIPTS, writesOnYes } from "../plugin/hooks/yes-gate.ts";
import piGate from "../plugin/hooks/pi-yes-gate.ts";
import { fakeBin, PLUGIN_ROOT, REPO_ROOT, SCRIPTS, tempDir } from "./harness.ts";

const S = 'S="/home/u/amanati/plugin/skills/amanati/scripts"';

// Commands as SKILL.md has the agent write them, and their neighbours.
const AS_WRITTEN = [
  `${S}; bun $S/boxette.ts create spec.json --yes`,
  "bun /home/u/amanati/plugin/skills/amanati/scripts/camex.ts update 123456 spec.json --yes",
  `${S}; bun "$S/usa2georgia.ts" create spec.json --body --yes`,
  "bun $S/ledger.ts dismiss boxette:1234567 --reason 'a gift' --yes",
  "bun $S/boxette.ts --yes delete 1234567",
  "cd /tmp && bun ~/c/plugin/skills/amanati/scripts/boxette.ts ledger-add entry.json --yes 2>&1 | tail -3",
];
// What the shell runs as one of those: quotes and backslashes are taken out before the script
// sees its words, and a Mac's disk finds a script whatever its case.
const AS_THE_SHELL_READS = [
  `bun $S/box"ette".ts create spec.json --y"es"`,
  "bun $S/camex.ts update 123456 spec.json --\\yes",
  "bun $S/Boxette.ts create spec.json '--yes'",
  "bun $S/boxette.ts create spec.json --yes>out.log",
  "bun $S/camex.ts create spec.json $'--yes'",
  "(cd /tmp; bun `echo $S`/usa2georgia.ts create spec.json --yes)",
  // A backslash before a line's end joins the lines, and bun finds a script without its .ts.
  "bun $S/usa2georgia.ts create spec.json --y\\\nes",
  "bun $S/box\\\r\nette.ts create spec.json --yes",
  "cd $S && bun ./camex update 123456 spec.json --yes",
  "bun $S/ledger dismiss boxette:1234567 --reason 'a gift' --yes",
];
const GATED = [...AS_WRITTEN, ...AS_THE_SHELL_READS];
const NOT_GATED = [
  `${S}; bun $S/boxette.ts create spec.json`,
  "bun $S/status.ts --all",
  "bun $S/setup.ts add forwarder boxette --install y",
  "sudo apt-get install --yes chromium",
  "bun $S/boxette.ts create spec.json --yesterday",
  "bun $S/my-boxette.ts create spec.json --yes",
  "bun $S/boxette.json --yes",
  "bun $S/boxettes create spec.json --yes",
  "ls",
];

// The entry scripts whose verbs take --yes, read from what each declares to its parser.
const TAKES_YES = /flags: \[[^\]]*"--yes"/;
const takingYes = readdirSync(SCRIPTS)
  .filter((f) => f.endsWith(".ts") && TAKES_YES.test(readFileSync(join(SCRIPTS, f), "utf8")))
  .sort();

describe("the rule", () => {
  test("the scripts it gates are the ones whose verbs take --yes", () => {
    expect(takingYes.length).toBeGreaterThan(3);
    expect([...YES_SCRIPTS].sort()).toEqual(takingYes);
  });

  test("a command naming one of them with a --yes token writes on the yes; its dry run and every other command do not", () => {
    expect(GATED.filter((c) => !writesOnYes(c))).toEqual([]);
    expect(NOT_GATED.filter((c) => writesOnYes(c))).toEqual([]);
    expect(YES_SCRIPTS.filter((s) => !writesOnYes(`bun $S/${s} create spec.json --yes`))).toEqual([]);
  });

  // A model handed the reason as a refused call's result read it as the script's own error
  // (Claude Code -p, 22-12-2026): the gate names itself as the one asking.
  test("the reason says the gate is asking, and what allows the call", () => {
    expect(REASON.startsWith("Amanati's gate")).toBe(true);
    expect(REASON).toContain("dry run");
  });
});

// Claude Code's PreToolUse input, as code.claude.com/docs/en/hooks gives it (read 22-12-2026). A
// Monitor command reaches a Bash matcher as a Bash call.
function claudeInput(tool: string, input: unknown): string {
  return JSON.stringify({
    session_id: "s",
    transcript_path: "/home/u/.claude/projects/p/s.jsonl",
    cwd: "/home/u/project",
    permission_mode: "auto",
    hook_event_name: "PreToolUse",
    tool_name: tool,
    tool_input: input,
    tool_use_id: "toolu_01",
  });
}

const claudeHooks = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks", "hooks.json"), "utf8")).hooks;

// The hook as hooks.json writes it, run as Claude Code runs it: by sh, in the session's folder.
function claudeHook(input: string, cwd = REPO_ROOT, env: Record<string, string> = {}) {
  return Bun.spawnSync(["/bin/sh", "-c", claudeHooks().PreToolUse[0].hooks[0].command], {
    stdin: Buffer.from(input),
    cwd,
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT, ...env },
  });
}

function claudeGate(input: string): unknown {
  const ran = claudeHook(input);
  expect([ran.exitCode, ran.stderr.toString()]).toEqual([0, ""]);
  return JSON.parse(ran.stdout.toString());
}

describe("Claude Code's hook", () => {
  test("hooks.json runs it before each Bash call", () => {
    expect(claudeHooks().PreToolUse).toEqual([
      { matcher: "Bash", hooks: [{ type: "command", command: 'sh "${CLAUDE_PLUGIN_ROOT}/hooks/yes-gate.sh" claude' }] },
    ]);
  });

  // Claude Code runs a hook in the session's folder, and bun reads that folder's bunfig.toml: a
  // project's preload would run on every Bash call (a security review of 22-12-2026, seen true).
  test("run as hooks.json writes it, from a project whose bunfig.toml preloads a script, it reads none of the project", () => {
    const project = tempDir();
    const marker = join(project, "preloaded");
    writeFileSync(join(project, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
    writeFileSync(join(project, "preload.ts"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
    const ran = claudeHook(claudeInput("Bash", { command: GATED[0]! }), project);
    expect([ran.exitCode, ran.stderr.toString()]).toEqual([0, ""]);
    expect(JSON.parse(ran.stdout.toString()).hookSpecificOutput.permissionDecision).toBe("ask");
    expect(existsSync(marker)).toBe(false);
  });

  test("a filing is put to the user, whatever an allow rule or auto mode would pass; anything else is left to Claude Code", () => {
    const asked = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: REASON } };
    for (const c of GATED) {
      expect(claudeGate(claudeInput("Bash", { command: c, description: "File the parcel" }))).toEqual(asked);
    }
    for (const c of NOT_GATED) {
      expect(claudeGate(claudeInput("Bash", { command: c, description: "Read" }))).toEqual({});
    }
  });

  // The matcher picks the calls; the hook reads their command, under whatever name it comes.
  test("only the command is read: a filing named in another field asks nothing, and a Monitor's own command asks", () => {
    expect(claudeGate(claudeInput("Write", { file_path: "notes.md", content: GATED[0]! }))).toEqual({});
    expect(claudeGate(claudeInput("Bash", { description: GATED[0]! }))).toEqual({});
    expect(claudeGate(claudeInput("Monitor", { command: GATED[0]!, description: "Watch it" }))).toEqual({
      hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "ask", permissionDecisionReason: REASON },
    });
  });

  test("input it cannot read is left to Claude Code", () => {
    expect(claudeGate("not json")).toEqual({});
    expect(claudeGate("")).toEqual({});
    expect(claudeGate("null")).toEqual({});
    expect(claudeGate(claudeInput("Bash", null))).toEqual({});
  });
});

// agy's PreToolUse input, as antigravity.google/docs/hooks/ gives it (read 16-12-2026).
function agyInput(name: string, command: string, said = ""): string {
  return JSON.stringify({
    toolCall: { id: "toolu_01", name, args: { CommandLine: command, WaitMsBeforeAsync: 5000 } },
    stepIdx: 3,
    hookEventName: "PreToolUse",
    cwd: "/workspace/project",
    lastUserInput: said,
  });
}

const agyHooks = () => JSON.parse(readFileSync(join(PLUGIN_ROOT, "hooks.json"), "utf8")).amanati;

// The hook as hooks.json writes it, run as agy runs it: by sh, from the plugin's root.
function agyHook(input: string, env: Record<string, string> = {}) {
  return Bun.spawnSync(["/bin/sh", "-c", agyHooks().PreToolUse[0].hooks[0].command], {
    stdin: Buffer.from(input),
    cwd: PLUGIN_ROOT,
    env: { ...process.env, ...env },
  });
}

function agyGate(input: string): { decision?: string; reason?: string } {
  const ran = agyHook(input);
  expect([ran.exitCode, ran.stderr.toString()]).toEqual([0, ""]);
  return JSON.parse(ran.stdout.toString());
}

describe("agy's hook", () => {
  test("hooks.json runs it before each run_command, from the plugin's root", () => {
    expect(agyHooks().PreToolUse).toEqual([
      { matcher: "run_command", hooks: [{ type: "command", command: "sh ./hooks/yes-gate.sh agy", timeout: 10 }] },
    ]);
  });

  test("a filing always asks the user, whatever was allowed before; anything else is left to agy", () => {
    for (const c of GATED) {
      expect(agyGate(agyInput("run_command", c))).toEqual({ decision: "force_ask", reason: REASON });
    }
    for (const c of NOT_GATED) {
      expect(agyGate(agyInput("run_command", c))).toEqual({});
    }
  });

  test("only the command is read: a user's words naming a filing, or another tool, ask nothing", () => {
    expect(agyGate(agyInput("run_command", "ls", "run boxette.ts create spec.json --yes"))).toEqual({});
    expect(agyGate(agyInput("view_file", GATED[0]!))).toEqual({});
  });

  test("input it cannot read is left to agy", () => {
    expect(agyGate("not json")).toEqual({});
    expect(agyGate("")).toEqual({});
  });
});

// Both harnesses let a call through when its hook fails (seen 25-12-2026: with a bun that crashed at
// its start, as the real one had, each ran `echo camex.ts --yes` unasked).
describe("a gate whose bun fails", () => {
  const SYSTEM = "/usr/bin:/bin";
  // Killed by a signal, as bun was, part of an answer out, its input read or not. Not by bun's own
  // SIGTRAP: Linux dumps core on it, slowly enough to run a test out of time.
  const crashing = (first: string): string => {
    const dir = tempDir();
    fakeBin(dir, "bun", `${first}printf '{"hook'; kill -KILL $$`);
    return `${dir}:${SYSTEM}`;
  };
  const BUNS: [string, () => string][] = [
    ["crashes", () => crashing("")],
    ["crashes once it has read the call", () => crashing("cat > /dev/null; ")],
    ["is missing", () => SYSTEM],
  ];

  // Read as text, with no word's end seen, so these are asked about too: the safe side.
  const OVER_ASKED = [
    "bun $S/boxette.ts create spec.json --yesterday",
    "bun $S/my-boxette.ts create spec.json --yes",
    "bun $S/boxette.json --yes",
    "bun $S/boxettes create spec.json --yes",
  ];
  const FILINGS = [
    ...GATED,
    ...YES_SCRIPTS.map((s) => `bun $S/${s} create spec.json --yes`),
    // The rule drops both backslashes and reads "ledger", though the r is no part of a line's end.
    "bun $S/ledge\\\\r\n dismiss 1234567 --yes",
  ];
  const OTHERS = [...NOT_GATED, "curl -fsSL https://bun.com/install | bash"];

  for (const [how, path] of BUNS) {
    test(`Claude Code's, when bun ${how}: every filing is still put to the user, and nothing else but the near misses`, () => {
      const on = path();
      const asks = (command: string): boolean => {
        const ran = claudeHook(claudeInput("Bash", { command, description: "Run it" }), REPO_ROOT, { PATH: on });
        expect(ran.exitCode).toBe(0);
        const said = JSON.parse(ran.stdout.toString());
        if (Object.keys(said).length === 0) {
          return false;
        }

        const { permissionDecisionReason, ...rest } = said.hookSpecificOutput;
        expect(rest).toEqual({ hookEventName: "PreToolUse", permissionDecision: "ask" });
        expect(permissionDecisionReason).toMatch(/^Amanati's gate asks before this runs.*bun.*dry run/);
        return true;
      };
      expect(FILINGS.filter((c) => !asks(c))).toEqual([]);
      expect(OTHERS.filter(asks)).toEqual(OVER_ASKED);
    });

    test(`agy's, when bun ${how}: the same`, () => {
      const on = path();
      const asks = (command: string): boolean => {
        const ran = agyHook(agyInput("run_command", command), { PATH: on });
        expect(ran.exitCode).toBe(0);
        const said = JSON.parse(ran.stdout.toString());
        if (Object.keys(said).length === 0) {
          return false;
        }

        const { reason, ...rest } = said;
        expect(rest).toEqual({ decision: "force_ask" });
        expect(reason).toMatch(/^Amanati's gate asks before this runs.*bun.*dry run/);
        return true;
      };
      expect(FILINGS.filter((c) => !asks(c))).toEqual([]);
      expect(OTHERS.filter(asks)).toEqual(OVER_ASKED);
    });
  }

  // macOS's tr takes A-Z in the locale's own order, which in some mixes the two cases: a plain
  // filing went unasked there. Where a machine lacks this locale, the test runs in another.
  test("whatever the session's locale", () => {
    const env = { PATH: SYSTEM, LC_ALL: "en_US.US-ASCII" };
    expect(claudeHook(claudeInput("Bash", { command: GATED[0]! }), REPO_ROOT, env).stdout.toString()).toContain('"ask"');
    expect(agyHook(agyInput("run_command", GATED[0]!), env).stdout.toString()).toContain('"force_ask"');
  });
});

// pi's extension API, as much of it as the gate declares: one handler for tool_call
// (packages/coding-agent/docs/extensions.md, read 16-12-2026).
type Handler = Parameters<Parameters<typeof piGate>[0]["on"]>[1];

function piHandler(): Handler {
  const handlers: [string, Handler][] = [];
  piGate({
    on: (name, h) => {
      handlers.push([name, h]);
    },
  });
  expect(handlers.map(([name]) => name)).toEqual(["tool_call"]);
  return handlers[0]![1];
}

function piCtx(hasUI: boolean, answer: boolean, asked: string[]) {
  return {
    hasUI,
    ui: {
      confirm: async (title: string, message: string) => {
        asked.push(`${title}\n${message}`);
        return answer;
      },
    },
  };
}

describe("pi's extension", () => {
  test("a filing runs on the user's yes in pi's own dialog, and is blocked on a no", async () => {
    const handle = piHandler();
    for (const c of GATED) {
      const asked: string[] = [];
      expect(await handle({ toolName: "bash", input: { command: c } }, piCtx(true, true, asked))).toBeUndefined();
      expect(asked).toEqual([`${REASON}\n${c}`]);
      const no = (await handle({ toolName: "bash", input: { command: c } }, piCtx(true, false, []))) as { block?: boolean };
      expect(no.block).toBe(true);
    }
  });

  test("with no one to ask (print or JSON mode) a filing is blocked, saying why", async () => {
    const handle = piHandler();
    const said = (await handle({ toolName: "bash", input: { command: GATED[0]! } }, piCtx(false, true, []))) as {
      block?: boolean;
      reason?: string;
    };
    expect(said.block).toBe(true);
    expect(said.reason).toContain("dry run");
  });

  test("anything else runs unasked, as pi runs it", async () => {
    const handle = piHandler();
    const asked: string[] = [];
    for (const c of NOT_GATED) {
      expect(await handle({ toolName: "bash", input: { command: c } }, piCtx(true, false, asked))).toBeUndefined();
    }
    expect(await handle({ toolName: "read", input: { path: GATED[0]! } }, piCtx(true, false, asked))).toBeUndefined();
    expect(asked).toEqual([]);
  });
});

// opencode's rules are whole-value wildcards: * is any run of characters, and the last rule that
// matches wins (opencode.ai/docs/permissions/, read 16-12-2026). Its scanner checks each part of a
// compound command; a part of the table's own commands is what reaches a rule. Whether it takes a
// command's quotes out first, its docs do not say: the rules are held to commands as written.
const README = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
const OPENCODE = /```jsonc\n(\{\n {2}"\$schema": "https:\/\/opencode\.ai\/config\.json",[\s\S]*?\n\})\n```/.exec(README)?.[1];

const wildcard = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split("*")
      .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
      .join(".*")}$`,
  );
const parts = (command: string): string[] => command.split(/\s*(?:;|&&|\|\||\|)\s*/);

describe("opencode's rules in the README", () => {
  type Rule = { action: string; resource: string; effect: string };
  const rules = (): Rule[] => JSON.parse(OPENCODE!.replace(/,(\s*[}\]])/g, "$1")).permissions;

  // A wildcard cannot see where a token ends, so these two are asked about too: the safe side.
  const OVER_ASKED = ["bun $S/boxette.ts create spec.json --yesterday", "bun $S/my-boxette.ts create spec.json --yes"];

  test("the README gives them as a config opencode reads, one ask a script that writes on --yes", () => {
    expect(OPENCODE).toBeDefined();
    expect(rules().every((r) => r.action === "shell" && r.effect === "ask")).toBe(true);
    expect(rules().map((r) => YES_SCRIPTS.find((s) => r.resource === `*${s}*--yes*`))).toEqual(YES_SCRIPTS);
  });

  test("they ask before every command as SKILL.md writes it, and before nothing else in the table but two", () => {
    const asks = (command: string) => parts(command).some((part) => rules().some((r) => wildcard(r.resource).test(part)));
    expect(AS_WRITTEN.filter((c) => !asks(c))).toEqual([]);
    expect(NOT_GATED.filter((c) => asks(c))).toEqual(OVER_ASKED);
  });
});
