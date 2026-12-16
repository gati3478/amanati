// The plugin a user installs is the one folder the marketplace names. Claude Code copies that folder
// into its cache, and runs a package install there when it holds package.json beside a lockfile
// (code.claude.com/docs/en/plugins/loading.md, read 16-12-2026; a probe that day installed
// devDependencies too): so it holds neither, and no test file a release carries.

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { releaseFiles } from "./released.ts";

// What Claude Code installs from, beside a package.json, and what it skips but a user could not tell from it.
const INSTALL_FILES = ["package.json", "bun.lock", "bun.lockb", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml"];

const root = (await Bun.$`git rev-parse --show-toplevel`.cwd(import.meta.dir).text()).trim();
const market = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8")) as {
  plugins: { name: string; source: string }[];
};
const folder = join(root, market.plugins.find((p) => p.name === "amanati")?.source ?? "");

test("the marketplace's plugin is a folder holding its manifest and the skill", () => {
  expect(existsSync(join(folder, ".claude-plugin", "plugin.json"))).toBe(true);
  expect(existsSync(join(folder, "skills", "amanati", "SKILL.md"))).toBe(true);
});

test("the plugin's folder holds no package file, so Claude Code installs nothing into a user's copy", () => {
  expect(INSTALL_FILES.filter((f) => existsSync(join(folder, f)))).toEqual([]);
});

test("no test file a release carries sits in the plugin's folder", async () => {
  const carried = await releaseFiles(root);
  expect(carried.length).toBeGreaterThan(50);
  const inside = relative(root, folder);
  const tests = carried.filter((f) => (inside === "" || f.startsWith(`${inside}/`)) && /(^|\/)tests\/|\.test\.ts$/.test(f));
  expect(tests).toEqual([]);
});

// The maintainer's docs (decisions, the checks, the guide to a fourth forwarder) are read in the
// repository, never by an agent running an installed copy.
test("no maintainer doc a release carries sits in the plugin's folder", async () => {
  const carried = await releaseFiles(root);
  const inside = relative(root, folder);
  expect(carried.filter((f) => (inside === "" || f.startsWith(`${inside}/`)) && /(^|\/)docs\//.test(f))).toEqual([]);
  expect(carried.filter((f) => f.startsWith("docs/")).length).toBeGreaterThan(3);
});
