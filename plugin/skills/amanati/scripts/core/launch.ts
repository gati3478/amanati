// launch.ts — how a script is started. bun reads two things from the folder it starts in, which is
// the session's and may be a project's: bunfig.toml, whose preload runs inside the script, and the
// .env files, which set the script's environment (a dev .env's NODE_TLS_REJECT_UNAUTHORIZED=0 turns
// off certificate checks for every sign-in; AMANATI_PROFILE points it at another profile). Each
// script is run as a path, its first line starting bun with BUN_FLAGS, so it reads neither, and a
// path the user gives still resolves where they gave it. Seen 23-12-2026 on bun 1.4.5: only
// `--config=<file>`, written with its `=`, replaces the folder's bunfig.toml (`-c <file>`,
// `-c=<file>` and `--config <file>` still read it), and a folder above the start is never read.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "./errors.ts";

export const BUN_FLAGS = ["--no-env-file", "--config=/dev/null"];

export const SHEBANG = `#!/usr/bin/env -S bun ${BUN_FLAGS.join(" ")}`;

const BUNFIG = "bunfig.toml";

// Every .env bun loads, under one NODE_ENV or another (seen that day): never .env.example or .envrc.
const DOT_ENVS = [
  ".env",
  ".env.local",
  ".env.development",
  ".env.development.local",
  ".env.production",
  ".env.production.local",
  ".env.test",
  ".env.test.local",
];

// The files of `dir` bun read into a run started with `execArgv`.
export function readFromFolder(dir: string, execArgv: string[]): string[] {
  const config = execArgv.some((a) => a.startsWith("--config=")) ? [] : [BUNFIG];
  const env = execArgv.includes("--no-env-file") ? [] : DOT_ENVS;
  return [...config, ...env].filter((name) => existsSync(join(dir, name)));
}

// A script started as `bun <script>` where such files sit stops before its work. bun has read them
// by then, and a preload has run: this keeps the run from going on with them, nothing more.
export function refuseFolderConfig(): void {
  const read = readFromFolder(process.cwd(), process.execArgv);
  if (read.length) {
    const names = [read.slice(0, -1).join(", "), read.at(-1)].filter(Boolean).join(" and ");
    throw new ParcelError(
      `bun read ${names} from ${process.cwd()} into this run: start it as its path (${process.argv.slice(1).join(" ")}), whose first line has bun read neither`,
    );
  }
}
