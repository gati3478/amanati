// The add-on's prose runs under any harness, as the skill's does (the skill's
// tests/harness-neutral.test.ts): it names no tool, variable or command that only one harness has.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const ADDON_ROOT = dirname(import.meta.dir);
const FOLDERS = ["reference"];
const PROSE = FOLDERS.flatMap((d) => readdirSync(join(ADDON_ROOT, d)).filter((f) => f.endsWith(".md")).map((f) => join(d, f)));

// One harness's own: Claude Code's variable, its tools by name, its plugin command, its words for
// a scratch folder and a shell escape; any harness's name; a skill only the first user has.
const ONLY_ONE_HARNESS: [string, RegExp][] = [
  ["a Claude Code variable", /CLAUDE_[A-Z_]+/],
  ["a tool by name", /AskUserQuestion|ArtifactData|Artifact tool|Bash tool|Skill tool|\bconnector\b/i],
  ["a harness by name", /Claude Code|\bCodex\b|\bagy\b|Antigravity/],
  ["a harness's command", /claude plugin/],
  ["Claude Code's word for a scratch folder", /scratchpad/i],
  ["Claude Code's shell escape", /`!` prefix|not `!`/],
  ["the first user's own skill", /`georgian` skill/],
];

const named = (text: string): string[] => ONLY_ONE_HARNESS.filter(([, shape]) => shape.test(text)).map(([what]) => what);

describe("any harness", () => {
  test.each(PROSE)("%s names nothing only one harness has", (file) => {
    const lines = readFileSync(join(ADDON_ROOT, file), "utf8").split("\n");
    expect(lines.flatMap((l, i) => named(l).map((what) => `${file}:${i + 1}: ${what}`))).toEqual([]);
  });
});
