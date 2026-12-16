// release.ts — prepares a release in the public repository's clone, and never pushes.
//
//   bun tools/release.ts                  the dry run: the release staged in the clone, checked, shown
//   bun tools/release.ts --yes <commit>   the same of that commit, then one commit and its tag
//       [--mirror <dir>]                  the clone (default ~/Development/amanati-public)
//       [--repo <dir>]                    this repository (default: the one the script is in)
//
// It holds, before the clone is touched: this repository clean; plugin.json's version above the
// clone's; CHANGELOG.md's first line that version, its words naming no add-on (they are the public
// message); the clone's commits made as GitHub's no-reply address. Then the clone is emptied bar
// .git and node_modules, `git archive HEAD` unpacked into it, and refused: anything no release
// carries, and a line naming the first add-on's product outside the leaks test's allow-list. It is
// staged whole and checked there. docs/MAINTAINING.md § Releasing is the procedure around it.

import { readdirSync, realpathSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { OF_THE_ADDON, sheetLines } from "../tests/released.ts";

const MANIFEST = "plugin/.claude-plugin/plugin.json";
const CHANGELOG = "CHANGELOG.md";
const KEPT_IN_CLONE = new Set([".git", "node_modules"]);
const THE_SKILL = "amanati";
// What no release carries, whatever .gitattributes says, beside every skill but the core's.
const NEVER_RELEASED = ["docs/v5", ".gitattributes"];
const ADDON_HOOK = "parcel-addon.ts";
// A CHANGELOG line: "- **4.15.3**, 16-12-2026: what changed for a user."
const ENTRY = /^- \*\*(\d+\.\d+\.\d+)\*\*, \d{2}-\d{2}-\d{4}: (\S.*)$/m;
const NO_REPLY = /@users\.noreply\.github\.com$/;
const GITHUB_ORIGIN = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
const PASSED = /^ (\d+) pass$/m;

function fail(why: string): never {
  console.error(`release: ${why}`);
  process.exit(1);
}

function opt(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i < 0 ? undefined : (process.argv[i + 1] ?? fail(`${name} takes a value`));
}

function run(cmd: string[], cwd: string, stdin?: Uint8Array): { code: number; out: string; bytes: Uint8Array } {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", ...(stdin ? { stdin } : {}) });
  return { code: p.exitCode, out: (p.stdout.toString() + p.stderr.toString()).trim(), bytes: p.stdout };
}

function git(cwd: string, ...args: string[]): string {
  const r = run(["git", ...args], cwd);
  return r.code === 0 ? r.out : fail(`git ${args.join(" ")} in ${cwd}: ${r.out}`);
}

const versionAt = (cwd: string): string => JSON.parse(git(cwd, "show", `HEAD:${MANIFEST}`)).version;
const parts = (v: string): number[] => v.split(".").map(Number);
const above = (a: string, b: string): boolean => {
  const [x, y] = [parts(a), parts(b)];
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i]! > y[i]!;
};

const repo = realpathSync(opt("--repo") ?? join(import.meta.dir, ".."));
const mirror = realpathSync(opt("--mirror") ?? join(homedir(), "Development", "amanati-public"));
const yes = opt("--yes");

// This repository, and the commit a yes names.
if (git(repo, "status", "--porcelain") !== "") {
  fail("this repository has uncommitted changes: a release is of a commit");
}
const head = git(repo, "rev-parse", "--short", "HEAD");
if (yes !== undefined && run(["git", "rev-parse", `${yes}^{commit}`], repo).out !== git(repo, "rev-parse", "HEAD")) {
  fail(`--yes names ${yes}, and HEAD is ${head}: run the dry run again and read it`);
}

// The clone: another repository, released to before, committing as GitHub's no-reply address.
if (mirror === repo || git(mirror, "rev-parse", "--show-toplevel") !== mirror) {
  fail(`${mirror} is not the public clone: its own repository's top, not this one`);
}
if (run(["git", "cat-file", "-e", `HEAD:${MANIFEST}`], mirror).code !== 0) {
  fail(`${mirror} is not the public clone: its last commit holds no ${MANIFEST}`);
}
if (!NO_REPLY.test(run(["git", "config", "user.email"], mirror).out)) {
  fail("the clone's git user.email is not GitHub's no-reply address: set it there before a commit names you");
}

// The version, and the line that says it.
const version = versionAt(repo);
const released = versionAt(mirror);
if (!above(version, released)) {
  fail(`${MANIFEST} says ${version}, not above ${released}, the clone's: bump it`);
}
if (run(["git", "rev-parse", "-q", "--verify", `refs/tags/v${version}`], mirror).code === 0) {
  fail(`the clone already has the tag v${version}`);
}
const entry = ENTRY.exec(git(repo, "show", `HEAD:${CHANGELOG}`));
if (!entry || entry[1] !== version) {
  fail(
    `${CHANGELOG}'s first line is for ${entry?.[1] ?? "no version"}, not ${version}: write "- **${version}**, <DD-MM-YYYY>: <what changed>" first`,
  );
}
const said = entry[2]!;
if (OF_THE_ADDON.test(said)) {
  fail(`${CHANGELOG}'s line for ${version} names an add-on or what one keeps: the public message names neither`);
}

// The release, unpacked into the emptied clone.
for (const e of readdirSync(mirror).filter((e) => !KEPT_IN_CLONE.has(e))) {
  rmSync(join(mirror, e), { recursive: true, force: true });
}
const archive = run(["git", "archive", "--format=tar", "HEAD"], repo);
const unpacked = run(["tar", "-x", "-C", mirror], mirror, archive.bytes);
if (archive.code !== 0 || unpacked.code !== 0) {
  fail(`git archive HEAD did not unpack into the clone: ${archive.code !== 0 ? "" : unpacked.out}`);
}
const files = run(["tar", "-t"], mirror, archive.bytes)
  .out.split("\n")
  .filter((f) => f !== "" && !f.endsWith("/"));

const skills = files.filter((f) => f.startsWith("plugin/skills/")).map((f) => f.split("/")[2]!);
const carried = [
  ...NEVER_RELEASED.filter((p) => files.some((f) => f === p || f.startsWith(`${p}/`))),
  ...[...new Set(skills)].filter((s) => s !== THE_SKILL).map((s) => `plugin/skills/${s}`),
  ...files.filter((f) => f.endsWith(`/${ADDON_HOOK}`) || f === ADDON_HOOK),
];
if (carried.length > 0) {
  fail(`the release would carry what none does: ${carried.join(", ")}; .gitattributes keeps each out with export-ignore`);
}
const naming = await sheetLines(mirror);
if (naming.length > 0) {
  fail(
    `a released line names the first add-on's product: ${naming.join(", ")}; reword it, or allow the file in tests/released.ts with why`,
  );
}

// Staged whole, then checked as CI will check it.
git(mirror, "add", "--all", "--", ".");
const staged = git(mirror, "ls-files").split("\n").filter(Boolean).sort();
if (JSON.stringify(staged) !== JSON.stringify([...files].sort())) {
  fail("what the clone stages is not what git archive unpacked: a file there is ignored, or one stayed behind");
}
for (const cmd of [
  ["bun", "install", "--frozen-lockfile"],
  ["bun", "run", "check"],
]) {
  const r = run(cmd, mirror);
  if (r.code !== 0) {
    fail(`${cmd.join(" ")} failed in the clone:\n${r.out.split("\n").slice(-15).join("\n")}`);
  }
  if (cmd.includes("check")) {
    console.log(`the check passed in the clone${PASSED.test(r.out) ? `: ${PASSED.exec(r.out)![1]} pass` : ""}`);
  }
}
if (
  git(mirror, "status", "--porcelain", "--untracked-files=all")
    .split("\n")
    .some((l) => l !== "" && !/^[AMDR] /.test(l))
) {
  fail("the check left the clone changed beside what is staged: read git status there");
}

console.log(`release ${version} of ${head}, above the clone's ${released}`);
console.log(git(mirror, "diff", "--cached", "--stat").split("\n").slice(-1)[0]);
console.log(git(mirror, "diff", "--cached", "--name-status"));
console.log(`\nmessage: ${version}: ${said}`);

if (yes === undefined) {
  console.log(`\nNothing is committed. On the maintainer's yes to this:\n  bun tools/release.ts --yes ${head}`);
  process.exit(0);
}

git(mirror, "commit", "-q", "-m", `${version}: ${said}`);
git(mirror, "tag", "-a", `v${version}`, "-m", version);
const branch = git(mirror, "branch", "--show-current");
const github = GITHUB_ORIGIN.exec(run(["git", "remote", "get-url", "origin"], mirror).out)?.[1];
console.log(
  `\ncommitted ${git(mirror, "rev-parse", "--short", "HEAD")} and tagged v${version} in the clone. Nothing is pushed; on the maintainer's yes:`,
);
console.log(`  git -C ${mirror} push origin ${branch} v${version}`);
if (github) {
  console.log(`then read its CI, which needs no sign-in:\n  curl -s "https://api.github.com/repos/${github}/actions/runs?per_page=1"`);
}
