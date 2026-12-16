import { describe, expect, test } from "bun:test";
import { CliError, parseArgs, type Shape } from "../plugin/skills/amanati/scripts/core/cli.ts";
import { runScript, tempDir } from "./harness.ts";

const USAGE: Record<string, Shape> = {
  list: { args: [], flags: ["--json"], options: { "--status": "stage" } },
  create: { args: ["spec.json"], flags: ["--dry-run"] },
  find: { args: [], flags: ["--all"], options: { "--since": "YYYY-MM-DD", "--account": "name" }, required: ["--since"] },
};

const parse = (argv: string[]) => parseArgs(USAGE, argv, "x.ts");

describe("parseArgs", () => {
  test("an unknown command lists every command", () => {
    expect(() => parse(["lst"])).toThrow(/usage: x\.ts list .*\| create <spec\.json>/);
  });

  test("no command at all lists every command, as an unknown one does", () => {
    expect(() => parse([])).toThrow(/^usage: x\.ts list .*\| create <spec\.json>/);
    expect(() => parseArgs(USAGE, [], "x.ts", { ls: "list" })).toThrow(/^usage: x\.ts list /);
  });

  test("usage names each option's value, and brackets only what may be left out", () => {
    const usage = (() => {
      try {
        parse(["nope"]);
      } catch (e) {
        return (e as Error).message;
      }
    })();
    expect(usage).toBe(
      "usage: x.ts list [--status <stage>] [--json] | create <spec.json> [--dry-run] | find --since <YYYY-MM-DD> [--account <name>] [--all]",
    );
  });

  test("a required option left out is refused by name, with its value", () => {
    expect(() => parse(["find", "--all"])).toThrow(/^find needs --since <YYYY-MM-DD>$/);
    expect(parse(["find", "--since", "2026-11-01"]).opts.get("--since")).toBe("2026-11-01");
  });

  test("a mistyped flag stops the run", () => {
    expect(() => parse(["create", "s.json", "--dryrun"])).toThrow(/unknown option --dryrun/);
  });

  test("an option without a value is refused", () => {
    expect(() => parse(["list", "--status"])).toThrow(/--status needs a value/);
  });

  test("a wrong count of positional arguments is refused", () => {
    expect(() => parse(["create"])).toThrow(/create takes <spec\.json>/);
    expect(() => parse(["list", "extra"])).toThrow(/list takes no arguments/);
  });

  test("options and flags are collected", () => {
    const r = parse(["list", "--status", "expected", "--json"]);
    expect(r.cmd).toBe("list");
    expect(r.opts.get("--status")).toBe("expected");
    expect(r.flags.has("--json")).toBe(true);
    expect(parse(["create", "s.json"]).pos).toEqual(["s.json"]);
  });

  test("every refusal is a CliError that exits 1", () => {
    const refusal = (() => {
      try {
        parse(["nope"]);
      } catch (e) {
        return e;
      }
    })();

    expect(refusal).toBeInstanceOf(CliError);
    expect((refusal as CliError).exitCode).toBe(1);
  });
});

// A command renamed: its old name is still taken, as the same command, and is not advertised.
describe("parseArgs, a command under its old name", () => {
  const OLD = { lst: "list", make: "create", seek: "find" };
  const parse = (argv: string[]) => parseArgs(USAGE, argv, "x.ts", OLD);

  test("the old name is read by the new one's shape and answered as the new command, with what was typed beside it", () => {
    expect(parse(["lst", "--status", "all", "--json"])).toEqual({
      cmd: "list",
      typed: "lst",
      pos: [],
      flags: new Set(["--json"]),
      opts: new Map([["--status", "all"]]),
    });
    expect(parse(["list"])).toMatchObject({ cmd: "list", typed: "list" });
  });

  test("its refusals name it as it was typed", () => {
    expect(() => parse(["make"])).toThrow("make takes <spec.json>, got []");
    expect(() => parse(["lst", "--nope"])).toThrow("lst: unknown option --nope (known: --json, --status)");
    expect(() => parse(["seek"])).toThrow("seek needs --since <YYYY-MM-DD>");
  });

  test("usage lists the new names alone", () => {
    expect(() => parse(["nope"])).toThrow(
      "usage: x.ts list [--status <stage>] [--json] | create <spec.json> [--dry-run] | find --since <YYYY-MM-DD> [--account <name>] [--all]",
    );
  });
});

describe("runMain", () => {
  const run = (thrown: string) =>
    runScript(
      "-e",
      [
        `import { runMain } from "./scripts/core/cli.ts"; import { ParcelError } from "./scripts/core/errors.ts";
     await runMain("x", async () => { throw ${thrown}; });`,
      ],
      { PATH: "", HOME: tempDir() },
    );

  test("any ParcelError prints one line and exits with its code", async () => {
    const r = await run(`new ParcelError("boom", 2)`);
    expect(r.code).toBe(2);
    expect(r.err).toBe("x: boom\n");
  });

  test("an unexpected error keeps its stack and exits 1", async () => {
    const r = await run(`new Error("bug")`);
    expect(r.code).toBe(1);
    expect(r.err).toContain("at ");
  });
});
