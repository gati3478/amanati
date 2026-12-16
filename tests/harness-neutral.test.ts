// The skill runs under any harness: what a model is told to do names no tool, variable or command
// that only one harness has. Those live in harness/<name>.md, one short file a harness, and
// SKILL.md says to read the one that fits.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_ROOT } from "./harness.ts";

// The prose a harness loads: SKILL.md and what it points to.
const FOLDERS = ["forwarders", "stores", "reference"];
const PROSE = [
  "SKILL.md",
  ...FOLDERS.flatMap((d) =>
    readdirSync(join(SKILL_ROOT, d), { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md"))
      .map((f) => join(d, f)),
  ),
];
const HARNESS = "harness";
const HARNESS_MAX_LINES = 40;

// One harness's own: Claude Code's variable, its tools by name, its plugin command, its words for
// a scratch folder and a shell escape; any harness's name; a skill only the first user has.
const ONLY_ONE_HARNESS: [string, RegExp][] = [
  ["a Claude Code variable", /CLAUDE_[A-Z_]+/],
  ["a tool by name", /AskUserQuestion|ArtifactData|Artifact tool|Bash tool|Skill tool|\bconnector\b/i],
  ["a harness by name", /Claude Code|\bCodex\b|\bagy\b|Antigravity/],
  // Seen by agy, 17-12-2026: stores/amazon.md told "Claude" to add each line's category.
  ["a model by name", /\bClaude\b(?! Code)/],
  ["a harness's command", /claude plugin/],
  ["Claude Code's word for a scratch folder", /scratchpad/i],
  ["Claude Code's shell escape", /`!` prefix|not `!`/],
  ["the first user's own skill", /`georgian` skill/],
];

const named = (text: string): string[] => ONLY_ONE_HARNESS.filter(([, shape]) => shape.test(text)).map(([what]) => what);

describe("any harness", () => {
  test("the control: each shape is found where it is written", () => {
    for (const line of [
      'S="${CLAUDE_SKILL_DIR}/scripts"',
      "ask with AskUserQuestion",
      "through the Sheets connector",
      "The Bash tool stops",
      "in Claude Code",
      "Claude adds each line's category",
      "claude plugin update x",
      "<scratchpad>/plan.json",
      "the `!` prefix",
      "the `georgian` skill",
    ]) {
      expect(named(line)).toHaveLength(1);
    }

    expect(named("the harness's own Sheets tool, a scratch folder, a skill for writing Georgian, a claude.ai page")).toEqual([]);
  });

  test.each(PROSE)("%s names nothing only one harness has", (file) => {
    const lines = readFileSync(join(SKILL_ROOT, file), "utf8").split("\n");
    expect(lines.flatMap((l, i) => named(l).map((what) => `${file}:${i + 1}: ${what}`))).toEqual([]);
  });

  test("SKILL.md says where a harness's own steps are, and every such file is short", () => {
    expect(readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8")).toContain("`harness/`");
    const files = readdirSync(join(SKILL_ROOT, HARNESS), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md"));
    expect(files).toContain("claude-code.md");
    for (const file of files) {
      expect(
        readFileSync(join(SKILL_ROOT, HARNESS, file), "utf8")
          .trimEnd()
          .split("\n").length,
      ).toBeLessThanOrEqual(HARNESS_MAX_LINES);
    }
  });
});
