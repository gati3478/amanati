// tools/release.ts on throwaway repositories: a private one, its public clone, and the bare remote
// the clone would push to, which must stay empty.
//
//   bun test tests/release.test.ts

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ADDON_ID } from "./addon-words.ts";
import { REPO_ROOT, tempDir } from "./harness.ts";

const RELEASE = join(REPO_ROOT, "tools", "release.ts");
const NO_REPLY = "maintainer@users.noreply.github.com";
const LINE = "A change a user meets.";

type Fixture = { version?: string; changelog?: string; attributes?: string; check?: string; files?: Record<string, string> };

function git(cwd: string, ...args: string[]): string {
  const p = Bun.spawnSync(["git", "-c", "init.defaultBranch=main", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${p.stderr.toString()}`);
  }
  return p.stdout.toString().trim();
}

function commitAll(dir: string, files: Record<string, string>, email: string): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "add", "--all");
  git(dir, "-c", "user.name=maintainer", "-c", `user.email=${email}`, "commit", "-q", "-m", "a commit");
}

// A private repository at `version` with an add-on and the plan kept out of releases, its clone
// released at 1.0.0, and the clone's remote.
function repos(f: Fixture = {}): { repo: string; mirror: string; remote: string } {
  const [repo, mirror, remote] = [tempDir(), tempDir(), tempDir()];
  git(remote, "init", "-q", "--bare");
  git(repo, "init", "-q");
  commitAll(
    repo,
    {
      ".gitattributes": f.attributes ?? "docs/v5 export-ignore\n.gitattributes export-ignore\nplugin/skills/extra export-ignore\n",
      ".gitignore": "node_modules/\n",
      "docs/v5/PLAN.md": "the plan\n",
      "plugin/.claude-plugin/plugin.json": JSON.stringify({ name: "amanati", version: f.version ?? "1.1.0" }),
      "plugin/skills/amanati/SKILL.md": "a skill\n",
      "plugin/skills/extra/parcel-addon.ts": "export {};\n",
      "CHANGELOG.md": f.changelog ?? `# Changelog\n\n- **1.1.0**, 16-12-2026: ${LINE}\n- **1.0.0**, 15-12-2026: The first.\n`,
      "package.json": JSON.stringify({ name: "fixture", private: true, scripts: { check: f.check ?? "true" } }),
      ...f.files,
    },
    "private@example.com",
  );
  git(mirror, "init", "-q");
  git(mirror, "config", "user.email", NO_REPLY);
  git(mirror, "config", "user.name", "maintainer");
  git(mirror, "remote", "add", "origin", remote);
  commitAll(
    mirror,
    { "plugin/.claude-plugin/plugin.json": JSON.stringify({ name: "amanati", version: "1.0.0" }), "README.md": "old\n" },
    NO_REPLY,
  );
  return { repo, mirror, remote };
}

async function release(r: { repo: string; mirror: string }, ...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(["bun", RELEASE, "--repo", r.repo, "--mirror", r.mirror, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err };
}

describe("a release", () => {
  test("the dry run stages the release in the clone, without what none carries, and commits nothing", async () => {
    const r = repos();
    const before = git(r.mirror, "rev-parse", "HEAD");
    const { code, out } = await release(r);

    expect(code).toBe(0);
    expect(git(r.mirror, "rev-parse", "HEAD")).toBe(before);
    expect(git(r.mirror, "diff", "--cached", "--name-status").split("\n").sort()).toEqual([
      "A\t.gitignore",
      "A\tCHANGELOG.md",
      "A\tpackage.json",
      "A\tplugin/skills/amanati/SKILL.md",
      "D\tREADME.md",
      "M\tplugin/.claude-plugin/plugin.json",
    ]);
    expect(out).toContain(`message: 1.1.0: ${LINE}`);
    expect(out).toContain(`bun tools/release.ts --yes ${git(r.repo, "rev-parse", "--short", "HEAD")}`);
  });

  test("a yes to that commit makes one commit and its tag, and pushes nothing", async () => {
    const r = repos();
    const { code, out } = await release(r, "--yes", git(r.repo, "rev-parse", "--short", "HEAD"));

    expect(code).toBe(0);
    expect(git(r.mirror, "log", "-1", "--format=%s%n%ae")).toBe(`1.1.0: ${LINE}\n${NO_REPLY}`);
    expect(git(r.mirror, "tag", "--points-at", "HEAD")).toBe("v1.1.0");
    expect(git(r.mirror, "status", "--porcelain")).toBe("");
    expect(git(r.remote, "for-each-ref")).toBe("");
    expect(out).toContain(`git -C ${git(r.mirror, "rev-parse", "--show-toplevel")} push origin main v1.1.0`);
  });
});

describe("a release refused", () => {
  const cases: [string, Fixture, RegExp, ((r: { repo: string; mirror: string }) => void)?][] = [
    ["with this repository changed", {}, /uncommitted changes/, (r) => writeFileSync(join(r.repo, "stray.md"), "x")],
    ["at a version not above the clone's", { version: "1.0.0" }, /says 1\.0\.0, not above 1\.0\.0/],
    [
      "at a version below the clone's",
      { version: "0.9.0", changelog: "- **0.9.0**, 16-12-2026: An old one.\n" },
      /says 0\.9\.0, not above 1\.0\.0/,
    ],
    [
      "whose CHANGELOG line is for another version",
      { changelog: `- **1.0.1**, 16-12-2026: ${LINE}\n` },
      /first line is for 1\.0\.1, not 1\.1\.0/,
    ],
    ["whose message names an add-on", { changelog: "- **1.1.0**, 16-12-2026: A change to the add-on.\n" }, /names an add-on/],
    ["when a released line names the add-on's product", { files: { "docs/notes.md": `the ${ADDON_ID}\n` } }, /docs\/notes\.md:1/],
    [
      "when .gitattributes no longer keeps the plan out",
      { attributes: ".gitattributes export-ignore\nplugin/skills/extra export-ignore\n" },
      /carry what none does: docs\/v5/,
    ],
    [
      "when another skill would ship",
      { attributes: "docs/v5 export-ignore\n.gitattributes export-ignore\n" },
      /plugin\/skills\/extra, plugin\/skills\/extra\/parcel-addon\.ts/,
    ],
    ["when the check fails in the clone", { check: "exit 1" }, /bun run check failed in the clone/],
    ["when the yes names another commit", {}, /--yes names HEAD~1/],
    [
      "when the clone would commit as another address",
      {},
      /no-reply address/,
      (r) => git(r.mirror, "config", "user.email", "me@example.com"),
    ],
  ];

  for (const [name, fixture, refusal, change] of cases) {
    test(name, async () => {
      const r = repos(fixture);
      change?.(r);
      const before = git(r.mirror, "rev-parse", "HEAD");
      const { code, err } = await release(r, ...(name.includes("yes names") ? ["--yes", "HEAD~1"] : []));

      expect({ code, err }).toEqual({ code: 1, err: expect.stringMatching(refusal) });
      expect(git(r.mirror, "rev-parse", "HEAD")).toBe(before);
    });
  }

  test("when the clone is this repository itself", async () => {
    const r = repos();
    const { code, err } = await release({ repo: r.repo, mirror: r.repo });

    expect({ code, err }).toEqual({ code: 1, err: expect.stringMatching(/is not the public clone/) });
  });
});
