// A script started as SKILL.md has it, as a path whose first line starts bun with BUN_FLAGS, reads
// no bunfig.toml or .env from the folder it starts in, and a relative path given to it resolves in
// that folder. Started by bun's defaults in a folder holding either, it refuses before its work.

import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { BUN_FLAGS, SHEBANG } from "../plugin/skills/amanati/scripts/core/launch.ts";
import { FIXTURES, PLUGIN_ROOT, REPO_ROOT, SCRIPTS, tempDir } from "./harness.ts";

const SKILLS = join(PLUGIN_ROOT, "skills");
// Floors that hold in the public release too, which carries no add-on.
const ENTRY_FLOOR = 11;

// Every file directly in a skill's scripts folder that runs as a command.
function entryScripts(): string[] {
  return readdirSync(SKILLS).flatMap((skill) => {
    const dir = join(SKILLS, skill, "scripts");
    return existsSync(dir)
      ? readdirSync(dir)
          .filter((f) => f.endsWith(".ts"))
          .map((f) => join(dir, f))
          .filter((f) => readFileSync(f, "utf8").includes("if (import.meta.main)"))
      : [];
  });
}

// A folder a project might be: a bunfig.toml whose preload leaves a mark, and a .env pointing the
// scripts at another profile.
function projectFolder(files: { bunfig?: boolean; env?: string[] } = { bunfig: true, env: [".env"] }): string {
  const dir = tempDir();
  if (files.bunfig) {
    writeFileSync(join(dir, "mark.ts"), `require("node:fs").writeFileSync(${JSON.stringify(join(dir, "PRELOADED"))}, "");\n`);
    writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./mark.ts"]\n');
  }
  for (const name of files.env ?? []) {
    writeFileSync(join(dir, name), `AMANATI_PROFILE=${join(dir, "from-dotenv.toml")}\nNODE_TLS_REJECT_UNAUTHORIZED=0\n`);
  }
  return dir;
}

// The environment of a run: bun on PATH for the first line's `env`, HOME a folder of its own.
function envFor(home: string): Record<string, string> {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
}

function run(argv: string[], cwd: string, env: Record<string, string>) {
  const ran = Bun.spawnSync(argv, { cwd, env, stdout: "pipe", stderr: "pipe" });
  return { out: ran.stdout.toString(), err: ran.stderr.toString(), code: ran.exitCode };
}

describe("a script's first line", () => {
  test("every entry script starts bun with BUN_FLAGS, and git keeps it executable", () => {
    const scripts = entryScripts();
    expect(scripts.length).toBeGreaterThanOrEqual(ENTRY_FLOOR);
    const modes = new Map(
      Bun.spawnSync(["git", "ls-files", "-s", "--", ...scripts], { cwd: REPO_ROOT })
        .stdout.toString()
        .trim()
        .split("\n")
        .map((l) => [join(REPO_ROOT, l.split("\t")[1]!), l.split(" ")[0]]),
    );
    for (const s of scripts) {
      expect(readFileSync(s, "utf8").split("\n")[0], s).toBe(SHEBANG);
      expect(modes.get(s), s).toBe("100755");
      expect(statSync(s).mode & 0o111, s).toBe(0o111);
    }
  });
});

describe("run as a path, from a project's folder", () => {
  test("the folder's bunfig.toml and .env reach nothing: no preload, the profile where setup looks", () => {
    const dir = projectFolder();
    const home = tempDir();
    const r = run([join(SCRIPTS, "setup.ts"), "show"], dir, envFor(home));
    expect(existsSync(join(dir, "PRELOADED"))).toBe(false);
    expect(r.err.trim()).toStartWith(`setup: no profile at ${join(home, ".config", "amanati", "profile.toml")}:`);
  });

  test("a relative path given to it resolves in that folder", () => {
    const dir = projectFolder();
    const home = tempDir();
    writeFileSync(join(home, "profile.toml"), readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8"));
    const r = run([join(SCRIPTS, "dashboard.ts"), "page", "--out", "rel"], dir, {
      ...envFor(home),
      AMANATI_PROFILE: join(home, "profile.toml"),
    });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, "rel", "dashboard-page.html"))).toBe(true);
  });
});

describe("started by bun's defaults", () => {
  const SETUP = join(SCRIPTS, "setup.ts");

  test("in a folder holding a bunfig.toml or a .env bun reads, it refuses before its work and says how to start it", () => {
    for (const files of [
      { bunfig: true },
      { env: [".env"] },
      { env: [".env.local"] },
      { env: [".env.production"] },
      { bunfig: true, env: [".env"] },
    ]) {
      const dir = projectFolder(files);
      const r = run([process.execPath, SETUP, "show"], dir, envFor(tempDir()));
      expect(r.code, JSON.stringify(files)).toBe(1);
      expect(r.out).toBe("");
      expect(r.err.trim(), JSON.stringify(files)).toMatch(
        /^setup: bun read .+ from .+ into this run: start it as its path \(.*setup\.ts show\)/,
      );
      if (files.bunfig) {
        expect(r.err).toContain("bunfig.toml");
      }
      for (const name of files.env ?? []) {
        expect(r.err).toContain(name);
      }
    }
  });

  test("each flag answers for its own file: --no-env-file leaves the bunfig.toml refused, --config= the .env", () => {
    const both = projectFolder();
    const noEnv = run([process.execPath, "--no-env-file", SETUP, "show"], both, envFor(tempDir()));
    expect(noEnv.err).toContain("bunfig.toml");
    expect(noEnv.err).not.toContain(".env");
    const noConfig = run([process.execPath, "--config=/dev/null", SETUP, "show"], both, envFor(tempDir()));
    expect(noConfig.err).toContain(".env");
    expect(noConfig.err).not.toContain("bunfig.toml");
  });

  // bun reads the folder's bunfig.toml under `-c=<file>`, and a flag is read whole: a value holding
  // `config=` (a preload so named) is no `--config=`. `--config=` any file of the user's replaces it.
  test("-c=<file> is not --config=: the bunfig.toml is refused under it, and a config of the user's own replaces it", () => {
    const dir = projectFolder({ bunfig: true });
    const own = join(tempDir(), "own.toml");
    writeFileSync(own, "");
    expect(run([process.execPath, "-c=/dev/null", SETUP, "show"], dir, envFor(tempDir())).err).toContain("bunfig.toml");
    const named = join(tempDir(), "config=.ts");
    writeFileSync(named, "");
    expect(run([process.execPath, `--preload=${named}`, SETUP, "show"], dir, envFor(tempDir())).err).toContain("bunfig.toml");
    expect(run([process.execPath, `--config=${own}`, SETUP, "show"], dir, envFor(tempDir())).err.trim()).toStartWith(
      "setup: no profile at ",
    );
  });

  // Which .env files bun reads is bun's to say: each name is asked of bun itself, under each NODE_ENV,
  // and a folder holding it alone is refused exactly when bun read it.
  test("a .env is refused exactly when bun reads it, under one NODE_ENV or another", () => {
    const names = [
      ".env",
      ".env.local",
      ".env.development",
      ".env.development.local",
      ".env.production",
      ".env.production.local",
      ".env.test",
      ".env.test.local",
      ".env.example",
      ".env.staging",
      ".env.staging.local",
      ".envrc",
      "env",
    ];
    const SEEN = "AMANATI_PROBE_SEEN";
    for (const name of names) {
      const dir = tempDir();
      writeFileSync(join(dir, name), `${SEEN}=1\n`);
      const read = [undefined, "production", "test"].some(
        (nodeEnv) =>
          run([process.execPath, "-e", `process.stdout.write(process.env.${SEEN} ?? "")`], dir, {
            ...envFor(tempDir()),
            ...(nodeEnv ? { NODE_ENV: nodeEnv } : {}),
          }).out === "1",
      );
      const refused = run([process.execPath, "--config=/dev/null", SETUP, "show"], dir, envFor(tempDir())).err.includes("into this run");
      expect({ name, refused }).toEqual({ name, refused: read });
    }
    // 52 starts of bun: five seconds, the runner's own limit, on a busy machine.
  }, 30_000);

  test("a folder holding only files bun never reads (.env.example, .envrc), or a start with BUN_FLAGS, runs as usual", () => {
    const quiet = projectFolder({ env: [".env.example", ".envrc", ".env.staging"] });
    const home = tempDir();
    expect(run([process.execPath, SETUP, "show"], quiet, envFor(home)).err.trim()).toStartWith("setup: no profile at ");
    const both = projectFolder();
    expect(run([process.execPath, ...BUN_FLAGS, SETUP, "show"], both, envFor(home)).err.trim()).toStartWith(
      `setup: no profile at ${join(home, ".config", "amanati", "profile.toml")}:`,
    );
  });
});

// What tells an agent or a user how to start a script: the skills' docs, the hooks, the README and
// the walked-through session. The repo's records (CHANGELOG, DECISIONS) keep the old form as written.
const DOC_FLOOR = 25;

function startingDocs(): string[] {
  const under = (dir: string, ext: string[]): string[] =>
    readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((f) => ext.some((e) => f.endsWith(e)) && !f.split("/").includes("node_modules"))
      .map((f) => join(dir, f));
  return [...under(PLUGIN_ROOT, [".md", ".sh"]), join(REPO_ROOT, "README.md"), join(REPO_ROOT, "docs", "WALKTHROUGH.md")];
}

describe("the docs", () => {
  // A path may hold a placeholder, `<your clone>`, spaces and all.
  test("none starts an entry script by bun's defaults, by its path or through a variable holding it", () => {
    const names = entryScripts()
      .map((f) => basename(f, ".ts"))
      .join("|");
    const byDefaults = new RegExp(
      `\\bbun (?!${BUN_FLAGS.join(" ")} )(?:<[^>]*>|[^\\s<])*\\b(?:${names})\\.ts\\b|\\bbun "?\\$[A-Za-z_]\\w*"? `,
    );
    const docs = startingDocs();
    expect(docs.length).toBeGreaterThanOrEqual(DOC_FLOOR);
    const found = docs.flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .flatMap((line, i) => (byDefaults.test(line) ? [`${relative(REPO_ROOT, f)}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});
