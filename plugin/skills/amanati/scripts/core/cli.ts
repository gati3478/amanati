// cli.ts — every script's command line: one exact shape per command, so a mistyped flag stops the
// run instead of being guessed at, and errors that throw rather than exit, so a test can import a script without it ending the test run.

import { basename } from "node:path";
import { ParcelError } from "./errors.ts";
import { refuseFolderConfig } from "./launch.ts";

// `options`: each option with the name of its value, as usage prints it; `required`: the options a
// command cannot run without.
export type Shape = { args: string[]; flags: string[]; options?: Record<string, string>; required?: string[] };

export type Parsed = { cmd: string; pos: string[]; flags: Set<string>; opts: Map<string, string> };

export class CliError extends ParcelError {}

// An expected failure a command stops on: one line, exit 1.
export function die(message: string): never {
  throw new ParcelError(message);
}

// Names as a sentence lists them: "a, b or c".
export const orList = (names: string[]): string => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" or ");

const option = (s: Shape, o: string): string => `${o} <${s.options?.[o]}>`;

// What must be given first, bare; what may be left out, in brackets.
function describe(cmd: string, s: Shape): string {
  const required = s.required ?? [];
  const optional = Object.keys(s.options ?? {}).filter((o) => !required.includes(o));
  return [
    cmd,
    ...s.args.map((a) => `<${a}>`),
    ...required.map((o) => option(s, o)),
    ...optional.map((o) => `[${option(s, o)}]`),
    ...s.flags.map((f) => `[${f}]`),
  ].join(" ");
}

// `old`: a command's names before 5.0.0, each with what replaced it: a command of this script, or
// "<script> <command>" of another. An old name is refused with its replacement, and usage does not
// list it.
export function parseArgs(usage: Record<string, Shape>, argv: string[], script: string, old: Record<string, string> = {}): Parsed {
  const [cmd = "", ...rest] = argv;
  if (Object.hasOwn(old, cmd)) {
    throw new CliError(`${cmd} is now ${old[cmd]!.includes(" ") ? old[cmd] : `${basename(script)} ${old[cmd]}`}`);
  }

  const shape = usage[cmd];
  if (!shape) {
    throw new CliError(
      `usage: ${basename(script)} ${Object.entries(usage)
        .map(([c, s]) => describe(c, s))
        .join(" | ")}`,
    );
  }

  const pos: string[] = [];
  const flags = new Set<string>();
  const opts = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (shape.options && a in shape.options) {
      if (rest[i + 1] === undefined) {
        throw new CliError(`${a} needs a value`);
      }

      opts.set(a, rest[++i]!);
    } else if (shape.flags.includes(a)) {
      flags.add(a);
    } else if (a.startsWith("-")) {
      throw new CliError(
        `${cmd}: unknown option ${a} (known: ${[...shape.flags, ...Object.keys(shape.options ?? {})].join(", ") || "none"})`,
      );
    } else {
      pos.push(a);
    }
  }

  if (pos.length !== shape.args.length) {
    throw new CliError(`${cmd} takes ${shape.args.map((a) => `<${a}>`).join(" ") || "no arguments"}, got ${JSON.stringify(pos)}`);
  }

  const missing = (shape.required ?? []).find((o) => !opts.has(o));
  if (missing) {
    throw new CliError(`${cmd} needs ${option(shape, missing)}`);
  }

  return { cmd, pos, flags, opts };
}

// Runs a script's main, unless bun read a bunfig.toml or .env from the folder it started in: a
// ParcelError prints "<prefix>: <message>" and exits with its code; anything else is a bug and keeps
// its stack.
export async function runMain(prefix: string, main: () => Promise<void>): Promise<void> {
  try {
    refuseFolderConfig();
    await main();
  } catch (e) {
    if (e instanceof ParcelError) {
      console.error(`${prefix}: ${e.message}`);
      process.exit(e.exitCode);
    }

    throw e;
  }
}
