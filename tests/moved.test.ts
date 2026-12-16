// tests/differential/moved.ts proves a move: every top-level statement of the folders at a git ref
// is found here as often as there, its comments with it, bar a leading `export`; an import is the
// same names from the same file; the graph holds no cycle. Each case plants a tree in a throwaway
// repository, commits it, changes the working tree and reads the verdict.

import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempDir } from "./harness.ts";

const TOOL = join(import.meta.dir, "differential", "moved.ts");

type Tree = Record<string, string>;

function write(dir: string, tree: Tree): void {
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const git = (dir: string, ...args: string[]): void => {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { cwd: dir });
  if (run.exitCode !== 0) {
    throw new Error(run.stderr.toString());
  }
};

// The tree at the ref, then the working tree: `gone` files removed, `now` files written. `under`:
// the folders read, none for the tool's default.
async function moved(before: Tree, gone: string[], now: Tree, under: string[] = ["scripts"]): Promise<{ code: number; out: string }> {
  const dir = tempDir();
  git(dir, "init", "-q");
  write(dir, before);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "before");
  for (const path of gone) {
    rmSync(join(dir, path), { recursive: true });
  }

  write(dir, now);
  const run = Bun.spawnSync([process.execPath, TOOL, "HEAD", ...under.flatMap((u) => ["--under", u])], { cwd: dir });
  return { code: run.exitCode, out: run.stdout.toString() + run.stderr.toString() };
}

const ERRORS = "// errors.ts — the one error type.\n\nexport class Oops extends Error {}\n";

const MONEY = [
  "// money.ts — cents.",
  "",
  'import { Oops } from "./errors.ts";',
  "",
  "const CENTS = 100; // a dollar's",
  "",
  "// Whole cents, or a refusal.",
  "export function cents(x: number): number {",
  "  if (!Number.isInteger(x * CENTS)) {",
  '    throw new Oops("more than two decimals");',
  "  }",
  "",
  "  return x * CENTS;",
  "}",
  "",
].join("\n");

const BEFORE: Tree = { "scripts/errors.ts": ERRORS, "scripts/money.ts": MONEY };

describe("moved.ts", () => {
  test("a file moved to a folder, its import rewritten and rewrapped, is no difference", async () => {
    const now = MONEY.replace('import { Oops } from "./errors.ts";', 'import {\n  Oops,\n} from "../errors.ts";');
    const r = await moved(BEFORE, ["scripts/money.ts"], { "scripts/core/money.ts": now });
    expect(r.out).toContain("0 changed");
    expect(r.out).toContain("imports: 0 new, 0 gone");
    expect(r.code).toBe(0);
  });

  test("a statement's own comment moves with it: an edited one is a difference", async () => {
    const r = await moved(BEFORE, [], { "scripts/money.ts": MONEY.replace("// Whole cents, or a refusal.", "// Whole cents.") });
    expect(r.out).toContain("1 changed");
    expect(r.code).toBe(1);
  });

  test("one character changed in a moved statement is a difference, named by its file and first line", async () => {
    const now = MONEY.replace("more than two decimals", "more than 2 decimals").replace('"./errors.ts"', '"../errors.ts"');
    const r = await moved(BEFORE, ["scripts/money.ts"], { "scripts/core/money.ts": now });
    expect(r.out).toContain("1 changed");
    expect(r.out).toContain("money.ts: export function cents(x: number): number {");
    expect(r.code).toBe(1);
  });

  test("a statement found twice is a difference", async () => {
    const twice = `${MONEY}\nexport const CENTS = 100; // a dollar's\n`;
    const r = await moved(BEFORE, [], { "scripts/money.ts": twice });
    expect(r.out).toContain("1 changed");
    expect(r.code).toBe(1);
  });

  test("an export added in a split is counted, and the split is no difference", async () => {
    const left = ['import { cents } from "./cents.ts";', "", "export const one = cents(1);", ""].join("\n");
    const before: Tree = { ...BEFORE, "scripts/money.ts": `${MONEY}\nexport const one = cents(1);\n` };
    const cents = MONEY.replace("const CENTS = 100;", "export const CENTS = 100;").replace("// money.ts — cents.", "// cents.ts — cents.");
    const r = await moved(before, [], { "scripts/money.ts": left, "scripts/cents.ts": cents });
    expect(r.out).toContain("0 changed");
    expect(r.out).toContain("exports: 1 added, 0 dropped\n  + cents.ts: export const CENTS = 100;");
    expect(r.out).toContain("comments: 1 new");
    expect(r.code).toBe(0);
  });

  test("a comment on a statement's last line moves with it, not with the statement under it", async () => {
    const before: Tree = { "scripts/a.ts": "const A = 1; // why A\nconst B = 2;\n" };
    const r = await moved(before, [], { "scripts/a.ts": "const B = 2;\n", "scripts/b.ts": "const A = 1; // why A\n" });
    expect(r.out).toContain("0 changed");
    expect(r.code).toBe(0);
  });

  test("a changed import is listed, and alone is no difference in the statements", async () => {
    const now = MONEY.replace(
      'import { Oops } from "./errors.ts";',
      'import { Oops } from "./errors.ts";\nimport { readFileSync } from "node:fs";',
    );
    const r = await moved(BEFORE, [], { "scripts/money.ts": now });
    expect(r.out).toContain("0 changed");
    expect(r.out).toContain('+ money.ts: import { readFileSync } from "node:fs"');
    expect(r.code).toBe(0);
  });

  test("a statement added beside a move is a difference", async () => {
    const r = await moved(BEFORE, [], { "scripts/money.ts": `${MONEY}\nexport const half = 50;\n` });
    expect(r.out).toContain("1 changed (0 gone, 1 new)");
    expect(r.out).toContain("+ money.ts: export const half = 50;");
    expect(r.code).toBe(1);
  });

  test("a changed import is listed under its own file, though another file holds the same text", async () => {
    const before: Tree = {
      "scripts/a.ts": 'import { x } from "./c.ts";\nexport const a = x;\n',
      "scripts/b.ts": 'import { x } from "./c.ts";\nexport const b = x;\n',
      "scripts/c.ts": "export const x = 1;\n",
    };
    const r = await moved(before, [], {
      "scripts/b.ts": 'import { x } from "./d.ts";\nexport const b = x;\n',
      "scripts/d.ts": "export const x = 1;\n",
      "scripts/c.ts": "export const x = 1;\n",
    });
    expect(r.out).toContain('- b.ts: import { x } from "c.ts"');
    expect(r.out).not.toContain("- a.ts: import");
  });

  test("a cycle in the moved graph is a difference, though every statement is found", async () => {
    const errors = ERRORS.replace("\nexport class", '\nimport { cents } from "./money.ts";\n\nexport class');
    const r = await moved(BEFORE, [], { "scripts/errors.ts": errors });
    expect(r.out).toContain("0 changed");
    expect(r.out).toContain("cycle: errors → money → errors");
    expect(r.code).toBe(1);
  });

  test("a folder moved under another, each read where its side holds it, is no difference", async () => {
    const r = await moved(BEFORE, ["scripts"], { "lib/errors.ts": ERRORS, "lib/money.ts": MONEY }, ["scripts", "lib"]);
    expect(r.out).toContain("statements: 3 at HEAD, 3 here: 0 changed");
    expect(r.code).toBe(0);
  });

  test("by default every skill's scripts are read, under skills/ or under plugin/skills/", async () => {
    const at = (top: string): Tree => ({ [`${top}/x/scripts/errors.ts`]: ERRORS, [`${top}/x/scripts/money.ts`]: MONEY });
    const r = await moved(at("skills"), ["skills"], at("plugin/skills"), []);
    expect(r.out).toContain("statements: 3 at HEAD, 3 here: 0 changed");
    expect(r.code).toBe(0);
  });

  test("a side that reads no statement is refused, as a folder misnamed would read nothing", async () => {
    const r = await moved(BEFORE, [], {}, ["script"]);
    expect(r.out).toContain("read no statement at HEAD");
    expect(r.code).toBe(1);
  });
});
