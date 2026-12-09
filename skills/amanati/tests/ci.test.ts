// CI runs what the check last passed on here: each action pinned by its commit, and the Bun
// version .bun-version names, which is the one running this test.

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SKILL_ROOT } from "./harness.ts";

const ROOT = join(SKILL_ROOT, "..", "..");
const WORKFLOW = readFileSync(join(ROOT, ".github", "workflows", "check.yml"), "utf8");

test("every action is pinned by a commit, its tag beside it", () => {
  const uses = [...WORKFLOW.matchAll(/uses:\s*(\S+)(.*)/g)];
  expect(uses.length).toBeGreaterThan(0);
  expect(uses.filter(([, ref, rest]) => !/@[0-9a-f]{40}$/.test(ref) || !/#\s*v\d+\.\d+\.\d+/.test(rest)).map(([line]) => line)).toEqual([]);
});

test("CI takes Bun's version from .bun-version, and it is this one", () => {
  expect(WORKFLOW).toContain("bun-version-file: .bun-version");
  expect(readFileSync(join(ROOT, ".bun-version"), "utf8").trim()).toBe(Bun.version);
});
