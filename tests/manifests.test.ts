// Each harness that installs the plugin reads its own manifest: Claude Code the plugin's
// .claude-plugin/plugin.json, agy its .antigravity-plugin/plugin.json and hooks.json, pi the `pi`
// key of the repository's package.json. They parse, they name one plugin at one version, and
// every path they give is there. CI runs this with the rest of the check.
//
//   bun test tests/manifests.test.ts

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_ROOT, REPO_ROOT, SKILL_ROOT } from "./harness.ts";

const read = (path: string) => JSON.parse(readFileSync(path, "utf8"));

const claude = read(join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"));
const agy = read(join(PLUGIN_ROOT, ".antigravity-plugin", "plugin.json"));
const agyHooks = read(join(PLUGIN_ROOT, "hooks.json"));
const pkg = read(join(REPO_ROOT, "package.json"));

// The fields agy's schema allows; it refuses any other (antigravity.google/docs/build-plugins/, read 16-12-2026).
const AGY_FIELDS = [
  "$schema",
  "name",
  "displayName",
  "description",
  "version",
  "disabled",
  "logo",
  "suggestedPrompts",
  "skills",
  "author",
  "homepage",
  "repository",
  "license",
  "keywords",
  "extensions",
];

describe("the manifests agree", () => {
  test("one name and one version in all three", () => {
    expect(claude.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect([agy.name, pkg.name]).toEqual([claude.name, claude.name]);
    expect([agy.version, pkg.version]).toEqual([claude.version, claude.version]);
  });

  test("agy's says what Claude Code's says, in fields agy's schema has", () => {
    expect(agy.description).toBe(claude.description);
    expect(agy.license).toBe(claude.license);
    expect(Object.keys(agy).filter((k) => !AGY_FIELDS.includes(k))).toEqual([]);
  });
});

describe("every path is there", () => {
  test("pi's key names the skill's folder and the gate's extension", () => {
    expect(pkg.pi.skills.map((p: string) => join(REPO_ROOT, p))).toEqual([SKILL_ROOT]);
    expect(pkg.pi.extensions.length).toBe(1);
    expect(pkg.pi.extensions.every((p: string) => existsSync(join(REPO_ROOT, p)))).toBe(true);
  });

  test("each command agy's hooks.json runs is a file under the plugin's root, where agy runs it", () => {
    const commands: string[] = Object.values(agyHooks).flatMap((group) =>
      Object.values(group as Record<string, { command?: string; hooks?: { command: string }[] }[]>).flatMap((handlers) =>
        handlers.flatMap((h) => (h.hooks ?? [h]).map((x) => x.command!)),
      ),
    );
    expect(commands.length).toBe(2);
    const files = commands.map((c) => /^sh (\.\/\S+)(?: agy)?$/.exec(c)?.[1]);
    expect(files.every((f) => f !== undefined && existsSync(join(PLUGIN_ROOT, f)))).toBe(true);
  });
});
