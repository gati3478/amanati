// SKILL.md is loaded whole into every session that uses the skill, so it holds what every job
// needs and no more: the rules, the path, and where the rest is. The rest is in reference/, read
// when a job reaches it.

import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { PLUGIN_ROOT, REPO_ROOT, runScript, SKILL_ROOT, tempDir } from "./harness.ts";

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
  const missing = [...SKILL.matchAll(NAMED)].map((m) => m[1]!).filter((file) => !existsSync(join(SKILL_ROOT, file)));
  expect(missing).toEqual([]);
});

test("every reference file is named by SKILL.md: none is reached only by luck", () => {
  const unnamed = REFERENCE.filter((f) => !SKILL.includes(`\`reference/${f}\``));
  expect(unnamed).toEqual([]);
});

test("a reference file names only files that are there", () => {
  const missing = REFERENCE.flatMap((f) =>
    [...readFileSync(join(SKILL_ROOT, "reference", f), "utf8").matchAll(NAMED)]
      .map((m) => m[1]!)
      .filter((file) => !existsSync(join(SKILL_ROOT, file)))
      .map((file) => `${f}: ${file}`),
  );
  expect(missing).toEqual([]);
});

// A path anywhere in a code span, so a command's file is read too: `bun tests/live/linux.sh live`.
// tests/ and plugin/ are at the repository's top, as is skills/, the plugin's place before 4.15.1,
// and, for a doc read in the repository, docs/ and tools/; every other folder is the skill's. A doc the skill
// ships names no docs/: an installed copy holds none.
const PATH_IN_SPAN =
  /(?<![\w./~$-])((?:reference|forwarders|stores|harness|docs|scripts|dashboard|tests|tools|plugin|skills)\/[\w./-]+\.\w+)/g;
const isThere = (file: string, top: RegExp): boolean => existsSync(join(top.test(file) ? REPO_ROOT : SKILL_ROOT, file));
const pathsIn = (text: string): string[] =>
  [...text.matchAll(/`([^`\n]+)`/g)].flatMap((span) => [...span[1]!.matchAll(PATH_IN_SPAN)].map((m) => m[1]!));

// A moved script leaves no doc pointing at its old place.
test("every doc of the skill names only files that are there, in a command too", () => {
  const docs = readdirSync(SKILL_ROOT, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md"));
  expect(docs.length).toBeGreaterThan(15);
  const named = docs.flatMap((f) => pathsIn(readFileSync(join(SKILL_ROOT, f), "utf8")).map((file) => ({ f, file })));
  expect(named.length).toBeGreaterThan(80);
  expect(named.filter(({ file }) => !isThere(file, /^(?:tests|plugin|skills)\//)).map(({ f, file }) => `${f}: ${file}`)).toEqual([]);
});

// A verb the skill's prose gives a script in a command, `camex.ts categories`, is one the script's
// usage names: a verb renamed or refused fails here, not in a user's session.
test("every verb a doc of the skill gives a script is one its usage names", async () => {
  const docs = readdirSync(SKILL_ROOT, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".md"));
  const scripts = new Set(readdirSync(join(SKILL_ROOT, "scripts")).filter((f) => f.endsWith(".ts")));
  const given = docs.flatMap((f) =>
    [...readFileSync(join(SKILL_ROOT, f), "utf8").matchAll(/`[^`\n]*`/g)].flatMap(([span]) =>
      [...span.matchAll(/(?<![\w-])([\w-]+\.ts) ([a-z][\w-]*)/g)]
        .filter(([, script]) => scripts.has(script!))
        .map(([, script, verb]) => ({ f, script: script!, verb: verb! })),
    ),
  );
  expect(given.length).toBeGreaterThan(30);

  const usage = new Map<string, string>();
  for (const script of new Set(given.map((g) => g.script))) {
    const home = tempDir();
    const { out, err } = await runScript(script, [], { HOME: home, XDG_CONFIG_HOME: join(home, "config") });
    usage.set(script, out + err);
  }
  const unnamed = given.filter(({ script, verb }) => !new RegExp(`usage: .*\\b${verb}\\b`).test(usage.get(script)!));
  expect(unnamed.map(({ f, script, verb }) => `${f}: ${script} ${verb}`)).toEqual([]);
});

// The repository's own docs, but DECISIONS.md, whose dated records name files as they were, and the
// v5 plan's, which never ships.
const REPO_DOCS = [
  "README.md",
  "SECURITY.md",
  ...readdirSync(join(REPO_ROOT, "docs"), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md") && f !== "DECISIONS.md" && !f.startsWith("v5/"))
    .map((f) => join("docs", f)),
];

test("every doc of the repository names only files that are there, in a command too", () => {
  expect(REPO_DOCS.length).toBeGreaterThan(4);
  const named = REPO_DOCS.flatMap((f) => pathsIn(readFileSync(join(REPO_ROOT, f), "utf8")).map((file) => ({ f, file })));
  expect(named.length).toBeGreaterThan(40);
  expect(named.filter(({ file }) => !isThere(file, /^(?:tests|plugin|skills|docs|tools)\//)).map(({ f, file }) => `${f}: ${file}`)).toEqual(
    [],
  );
});

test("every link a doc of the repository gives is there", () => {
  const links = REPO_DOCS.flatMap((f) =>
    [...readFileSync(join(REPO_ROOT, f), "utf8").matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)]
      .map((m) => m[1]!)
      .filter((to) => !/^[a-z]+:/.test(to))
      .map((to) => ({ f, to })),
  );
  expect(links.length).toBeGreaterThan(5);
  expect(links.filter(({ f, to }) => !existsSync(join(REPO_ROOT, dirname(f), to))).map(({ f, to }) => `${f}: ${to}`)).toEqual([]);
});

// A script's own run line, as its header gives it (`//   bun tests/differential/io.ts <ref>`), is
// run from the repository's top, as `docs/MAINTAINING.md` says.
test("a run line in a test's or tool's header names a file that is there", () => {
  const folders = [
    join(REPO_ROOT, "tests"),
    ...readdirSync(join(PLUGIN_ROOT, "skills")).map((s) => join(PLUGIN_ROOT, "skills", s, "tests")),
  ];
  const files = folders
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => readdirSync(folder, { recursive: true, encoding: "utf8" }).map((f) => join(folder, f)))
    .filter((f) => f.endsWith(".ts"));
  const runs = files.flatMap((f) =>
    readFileSync(f, "utf8")
      .split("\n")
      .flatMap((line) => {
        const run = /^\s*\/\/.*?\bbun (?:test )?(\S+\.\w+)/.exec(line);
        return run ? [{ f: relative(REPO_ROOT, f), file: run[1]! }] : [];
      }),
  );
  expect(runs.length).toBeGreaterThanOrEqual(11);
  expect(runs.filter(({ file }) => !existsSync(join(REPO_ROOT, file))).map(({ f, file }) => `${f}: ${file}`)).toEqual([]);
});

test("the guide to adding a forwarder names only files that are there", () => {
  const guide = readFileSync(join(REPO_ROOT, "docs", "ADDING-A-FORWARDER.md"), "utf8");
  const named = [...guide.matchAll(/`((?:reference|forwarders|stores|harness|docs|scripts|tests)\/[\w./<>-]+\.\w+)`/g)].map((m) => m[1]!);
  expect(named.length).toBeGreaterThan(20);
  // `<id>` is the new forwarder's: the newest one's file stands for it.
  // The tests and the docs sit at the repository's top, beside the plugin; every other file is the skill's.
  const at = (file: string): string => join(/^(?:tests|docs)\//.test(file) ? REPO_ROOT : SKILL_ROOT, file);
  expect(named.map((file) => file.replaceAll("<id>", "usa2georgia")).filter((file) => !existsSync(at(file)))).toEqual([]);
});

// A forwarder's files are read whole when a job reaches it, so they hold what a job needs: what its
// site serves and what no run has shown are the maintainer's, in the repository's docs/forwarders/.
const FORWARDER_WORDS_MAX = 2500;

test(`each forwarder file the agent reads is ${FORWARDER_WORDS_MAX} words at most`, () => {
  const files = readdirSync(join(SKILL_ROOT, "forwarders")).filter((f) => f.endsWith(".md"));
  expect(files.length).toBeGreaterThanOrEqual(6);
  const words = files.map((f) => ({
    f,
    words: readFileSync(join(SKILL_ROOT, "forwarders", f), "utf8")
      .trim()
      .split(/\s+/).length,
  }));
  expect(words.filter((w) => w.words > FORWARDER_WORDS_MAX)).toEqual([]);
});

// The two pages a newcomer to the code reads first, each held to its length.
const PAGE_WORDS_MAX: [string, number][] = [
  ["docs/ARCHITECTURE.md", 1200],
  ["SECURITY.md", 400],
];

test.each(PAGE_WORDS_MAX)("%s is there, %d words at most", (file, max) => {
  expect(existsSync(join(REPO_ROOT, file))).toBe(true);
  expect(readFileSync(join(REPO_ROOT, file), "utf8").trim().split(/\s+/).length).toBeLessThanOrEqual(max);
});
