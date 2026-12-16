// A harness finds a skill by its SKILL.md front matter, and a strict one skips a skill whose front
// matter is not YAML: pi does, with a warning. Claude Code reads it leniently, so only this test
// says when a description stops parsing: an unquoted one holding ": " is no YAML scalar.

import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PLUGIN_ROOT } from "./harness.ts";

const SKILLS = join(PLUGIN_ROOT, "skills");
const FRONT_MATTER = /^---\n([\s\S]*?)\n---\n/;
// The Agent Skills format's limit on a description.
const DESCRIPTION_MAX = 1024;

const skills = readdirSync(SKILLS).filter((folder) => existsSync(join(SKILLS, folder, "SKILL.md")));

test("there is a skill to read", () => {
  expect(skills).toContain("amanati");
});

test.each(skills)("%s: its front matter is YAML, names its folder and describes it in one string", (folder) => {
  const front = FRONT_MATTER.exec(readFileSync(join(SKILLS, folder, "SKILL.md"), "utf8"))?.[1];
  expect(front).toBeDefined();

  const { name, description } = Bun.YAML.parse(front!) as { name: unknown; description: unknown };
  expect(name).toBe(folder);
  expect(typeof description).toBe("string");
  expect((description as string).length).toBeGreaterThan(0);
  expect((description as string).length).toBeLessThanOrEqual(DESCRIPTION_MAX);
});
