// The README as a stranger meets it (the v5 plan's § The journey): above the first fold a picture,
// one sentence and three steps, under 150 words; the rest in folds. Each command it shows is one
// that runs: a script that is there, a verb its usage names, the plugin and marketplace by the
// names the manifests give. The paths and links it gives are held by tests/skill-prose.test.ts.
//
//   bun test tests/readme.test.ts

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, runScript, SKILL_ROOT, tempDir } from "./harness.ts";

const README = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
const FOLD = "<details>";
const ABOVE_FOLD_WORDS = 150;
// What the journey puts in a fold, each a summary's opening words.
const FOLDS = [
  "What you need",
  "Password managers",
  "Mail",
  "Harnesses",
  "Forwarders",
  "What breaks first",
  "Security",
  "Update, your data, uninstall",
  "Working on it",
];
const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";

// The words a reader sees: tags, link targets and markdown's marks taken out; a command's words
// count, as a reader reads them.
const words = (markdown: string): string[] =>
  markdown
    .replace(/<[^>]*>/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/```\w*/g, " ")
    .split(/\s+/)
    .filter((w) => /[\p{L}\p{N}]/u.test(w));

// A PNG's width and height, from its header.
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  expect(bytes.subarray(0, 8).toString("latin1")).toBe(PNG_SIGNATURE);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe("above the first fold", () => {
  const top = README.slice(0, README.indexOf(FOLD));

  test("there is a fold, and the words before it are fewer than the budget", () => {
    expect(README.indexOf(FOLD)).toBeGreaterThan(0);
    expect(words(top).length).toBeLessThan(ABOVE_FOLD_WORDS);
  });

  test("a picture of the dashboard, light with a dark source, both the same size", () => {
    const light = /<img [^>]*src="([^"]+)"/.exec(top)?.[1];
    const dark = /<source media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"/.exec(top)?.[1];
    expect([light, dark].every((p) => p !== undefined && existsSync(join(REPO_ROOT, p)))).toBe(true);
    expect(pngSize(join(REPO_ROOT, light!))).toEqual(pngSize(join(REPO_ROOT, dark!)));
    expect(/<img [^>]*alt="[^"]{20,}"/.test(top)).toBe(true);
  });

  test("three steps: install, say it, hand it an order", () => {
    const steps = [...top.matchAll(/^(\d)\. \*\*([^*]+)\*\*/gm)].map((m) => [m[1], m[2]]);
    expect(steps.map((s) => s[0])).toEqual(["1", "2", "3"]);
    expect(steps[1]?.[1]).toContain("set up parcel forwarding");
  });
});

describe("the folds", () => {
  test("each the journey names is there, in its order", () => {
    const summaries = [...README.matchAll(/<summary>(?:<b>)?([^<]+)/g)].map((m) => m[1]!.trim());
    expect(FOLDS.map((f) => summaries.findIndex((s) => s.startsWith(f)))).toEqual(FOLDS.map((_, i) => i));
  });

  test("every fold is closed", () => {
    expect(README.split("<details>").length).toBe(README.split("</details>").length);
  });
});

describe("its commands", () => {
  test("each script's command names a script that is there, and a verb its usage names", async () => {
    // A line that starts with the script's path, which may hold a placeholder, `<your clone>`, spaces and all.
    const commands = [...README.matchAll(/^(?:<[^>]*>|[^\s<])*\/scripts\/([\w-]+\.ts)(?: ([a-z][\w-]*))?/gm)];
    expect(commands.length).toBeGreaterThan(1);
    for (const [, script, verb] of commands) {
      expect({ script, there: existsSync(join(SKILL_ROOT, "scripts", script!)) }).toEqual({ script, there: true });
      if (verb) {
        const home = tempDir();
        const { out, err } = await runScript(script!, [], { HOME: home, XDG_CONFIG_HOME: join(home, "config") });
        expect({ script, verb, named: new RegExp(`usage: .*\\b${verb}\\b`).test(out + err) }).toEqual({
          script,
          verb,
          named: true,
        });
      }
    }
  });

  test("the install lines name the plugin and the marketplace as the manifests do", () => {
    const plugin = JSON.parse(readFileSync(join(REPO_ROOT, "plugin/.claude-plugin/plugin.json"), "utf8")).name;
    const market = JSON.parse(readFileSync(join(REPO_ROOT, ".claude-plugin/marketplace.json"), "utf8")).name;
    expect(README).toContain(`claude plugin install ${plugin}@${market}`);
    expect(README).toContain(`claude plugin marketplace add ${market}/${plugin}`);
  });
});
