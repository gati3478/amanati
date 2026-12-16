// SKILL.md is loaded whole into every session that uses the skill, so it holds what every job
// needs and no more: the rules, the path, and where the rest is. The rest is in reference/, read
// when a job reaches it.

import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, SKILL_ROOT } from "./harness.ts";

const SKILL = readFileSync(join(SKILL_ROOT, "SKILL.md"), "utf8");
const WORDS_MAX = 1500;
// A file of the skill's, as its prose names one, in any folder under these: `reference/setup.md`,
// `forwarders/camex/README.md`.
const NAMED = /`((?:reference|forwarders|stores|harness|docs|scripts|dashboard)\/[\w./-]+\.\w+)`/g;

// Every reference file, its folders walked.
const REFERENCE = readdirSync(join(SKILL_ROOT, "reference"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md"));

test(`SKILL.md is under ${WORDS_MAX} words, its front matter included`, () => {
  expect(SKILL.trim().split(/\s+/).length).toBeLessThanOrEqual(WORDS_MAX);
});

test("every file SKILL.md names is there", () => {
  const missing = [...SKILL.matchAll(NAMED)].map((m) => m[1]).filter((file) => !existsSync(join(SKILL_ROOT, file)));
  expect(missing).toEqual([]);
});

test("every reference file is named by SKILL.md: none is reached only by luck", () => {
  const unnamed = REFERENCE.filter((f) => !SKILL.includes(`\`reference/${f}\``));
  expect(unnamed).toEqual([]);
});

test("a reference file names only files that are there", () => {
  const missing = REFERENCE.flatMap((f) =>
    [...readFileSync(join(SKILL_ROOT, "reference", f), "utf8").matchAll(NAMED)]
      .map((m) => m[1])
      .filter((file) => !existsSync(join(SKILL_ROOT, file)))
      .map((file) => `${f}: ${file}`),
  );
  expect(missing).toEqual([]);
});

// Every doc the skill ships but DESIGN.md, whose dated records name files as they were: a moved
// script leaves no doc pointing at its old place.
test("every doc of the skill names only files that are there", () => {
  const docs = readdirSync(SKILL_ROOT, { recursive: true, encoding: "utf8" }).filter(
    (f) => f.endsWith(".md") && !f.startsWith("tests/") && f !== join("docs", "DESIGN.md"),
  );
  expect(docs.length).toBeGreaterThan(15);
  const missing = docs.flatMap((f) =>
    [...readFileSync(join(SKILL_ROOT, f), "utf8").matchAll(NAMED)]
      .map((m) => m[1])
      .filter((file) => !existsSync(join(SKILL_ROOT, file)))
      .map((file) => `${f}: ${file}`),
  );
  expect(missing).toEqual([]);
});

test("the guide to adding a forwarder names only files that are there", () => {
  const guide = readFileSync(join(SKILL_ROOT, "docs", "ADDING-A-FORWARDER.md"), "utf8");
  const named = [...guide.matchAll(/`((?:reference|forwarders|stores|harness|docs|scripts|tests)\/[\w./<>-]+\.\w+)`/g)].map((m) => m[1]);
  expect(named.length).toBeGreaterThan(20);
  // `<id>` is the new forwarder's: the newest one's file stands for it.
  // The tests sit at the repository's top, beside the plugin; every other file is the skill's.
  const at = (file: string): string => join(file.startsWith("tests/") ? REPO_ROOT : SKILL_ROOT, file);
  expect(named.map((file) => file.replaceAll("<id>", "usa2georgia")).filter((file) => !existsSync(at(file)))).toEqual([]);
});
