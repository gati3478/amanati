// proc.ts — running a command and taking its output: the password manager, the command that
// prints its token. Nothing it runs inherits a terminal.

import type { Ran } from "../managers/credentials.ts";
import { ParcelError } from "./errors.ts";

// `stdin` is written and closed; `env` adds to the script's own environment; `timeoutMs` ends a
// program still running then, which reads as one that failed. A password manager is given none: it
// may be waiting for the user's fingerprint.
// A program that is not installed is one line, never a stack.
export async function run(
  argv: string[],
  options: { stdin?: string; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Ran> {
  const PATH = options.env?.PATH ?? process.env.PATH;
  if (!Bun.which(argv[0]!, PATH === undefined ? {} : { PATH })) {
    throw new ParcelError(`${argv[0]} is not installed`);
  }

  const proc = Bun.spawn(argv, {
    stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env ? { env: { ...process.env, ...options.env } } : {}),
    ...(options.timeoutMs === undefined ? {} : { timeout: options.timeoutMs }),
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);

  return { code, out, err };
}
