import { expect, spyOn, test } from "bun:test";
import * as crypto from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { writeOwnerOnly } from "../plugin/skills/amanati/scripts/core/files.ts";
import { SCRIPTS, tempDir } from "./harness.ts";

const mode = (path: string): number => statSync(path).mode & 0o777;

test("a new file is 0600 in a new 0700 folder", () => {
  const path = join(tempDir(), "new", "x.json");
  writeOwnerOnly(path, "{}");
  expect(mode(path)).toBe(0o600);
  expect(mode(join(path, ".."))).toBe(0o700);
});

test("a file that already existed, wider, ends owner-only", () => {
  const path = join(tempDir(), "x.json");
  writeFileSync(path, "old", { mode: 0o644 });
  writeOwnerOnly(path, "new");
  expect(readFileSync(path, "utf8")).toBe("new");
  expect(mode(path)).toBe(0o600);
});

test("a folder the call did not create keeps its mode: only the file is made owner-only", () => {
  const dir = join(tempDir(), "shared");
  mkdirSync(dir, { mode: 0o755 });
  chmodSync(dir, 0o755);
  writeOwnerOnly(join(dir, "plan.json"), "{}");
  expect(mode(dir)).toBe(0o755);
  expect(mode(join(dir, "plan.json"))).toBe(0o600);
});

test("a path that cannot be written is one ParcelError naming it", () => {
  const blocker = join(tempDir(), "file");
  writeFileSync(blocker, "x");
  expect(() => writeOwnerOnly(join(blocker, "under", "plan.json"), "{}")).toThrow(ParcelError);
  expect(() => writeOwnerOnly(join(blocker, "under", "plan.json"), "{}")).toThrow(blocker);
});

test("a rewrite replaces the file whole (a new inode), leaving nothing beside it: a reader never sees half", () => {
  const dir = tempDir();
  const path = join(dir, "state.json");
  writeOwnerOnly(path, "old");
  const before = statSync(path).ino;
  writeOwnerOnly(path, "new");
  expect(statSync(path).ino).not.toBe(before);
  expect(readFileSync(path, "utf8")).toBe("new");
  expect(readdirSync(dir)).toEqual(["state.json"]);
});

test("a symlink planted where a temp file might go is never written through", () => {
  const dir = tempDir();
  const victim = join(dir, "victim");
  writeFileSync(victim, "untouched");
  const path = join(dir, "plan.json");
  symlinkSync(victim, `${path}.${process.pid}.tmp`);
  writeOwnerOnly(path, "secret plan");
  expect(readFileSync(victim, "utf8")).toBe("untouched");
  expect(readFileSync(path, "utf8")).toBe("secret plan");
});

// The name comes from the random bytes, and the file is created only where nothing is: with the
// bytes made predictable, a link planted at that very name is refused.
test("a symlink planted at the temp file's own name is refused, not written through", () => {
  const dir = tempDir();
  const victim = join(dir, "victim");
  writeFileSync(victim, "untouched");
  const path = join(dir, "plan.json");
  const predictable = spyOn(crypto, "randomBytes").mockImplementation(((n: number) => Buffer.alloc(n)) as never);
  try {
    symlinkSync(victim, `${path}.${"00".repeat(8)}.tmp`);
    expect(() => writeOwnerOnly(path, "secret plan")).toThrow(ParcelError);
    expect(predictable).toHaveBeenCalled();
  } finally {
    predictable.mockRestore();
  }

  expect(readFileSync(victim, "utf8")).toBe("untouched");
});

test("a symlink at the path itself is replaced by the file, its target untouched", () => {
  const dir = tempDir();
  const target = join(dir, "elsewhere");
  writeFileSync(target, "untouched");
  const path = join(dir, "plan.json");
  symlinkSync(target, path);
  writeOwnerOnly(path, "secret plan");
  expect(lstatSync(path).isSymbolicLink()).toBe(false);
  expect(readFileSync(target, "utf8")).toBe("untouched");
});

// A file the shell lets grow to one block, as a disk that fills up part way.
test("a write that ends part way leaves the file as it was, and nothing beside it", async () => {
  const dir = tempDir();
  const path = join(dir, "x.json");
  writeFileSync(path, "old");
  const write = `import { writeOwnerOnly } from ${JSON.stringify(join(SCRIPTS, "core/files.ts"))}; writeOwnerOnly(${JSON.stringify(path)}, "x".repeat(100_000));`;
  const ran = Bun.spawn(["/bin/sh", "-c", 'ulimit -f 1; exec "$0" -e "$1"', process.execPath, write], { stdout: "ignore", stderr: "pipe" });
  expect(await new Response(ran.stderr).text()).toContain(`cannot write ${path}: `);
  expect(readdirSync(dir)).toEqual(["x.json"]);
  expect(readFileSync(path, "utf8")).toBe("old");
});
