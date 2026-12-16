// mail-driver.ts — himalaya, the IMAP client the mail search runs: one run of it, on a config
// profile.ts writes.

import { LOCKED_MARK } from "../managers/credentials.ts";
import { ParcelError } from "../core/errors.ts";
import { install } from "../setup/machine.ts";

// himalaya's config in the cache folder, written from the profile before each run.
export const CONFIG_FILE = "himalaya.toml";

function fail(msg: string): never {
  throw new ParcelError(msg);
}

// The password manager locked: every later call fails the same way until the user unlocks it.
export class PassLocked extends ParcelError {
  constructor() {
    super("the password manager session is locked — unlock it and run again");
  }
}

// One himalaya call; its raw output (a saved message is bytes). A locked password manager, which
// himalaya meets running a mailbox's password command (secret.ts), is named as such.
export async function himalaya(config: string, args: string[]): Promise<Uint8Array> {
  if (!Bun.which("himalaya")) {
    fail(`himalaya is not installed (${install("himalaya")})`);
  }

  const run = Bun.spawn(["himalaya", "-c", config, ...args], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(run.stdout).bytes(), new Response(run.stderr).text(), run.exited]);

  if (code !== 0) {
    const text = err + new TextDecoder().decode(out);

    if (text.includes(LOCKED_MARK)) {
      throw new PassLocked();
    }

    fail(`himalaya ${args.slice(0, 4).join(" ")} failed: ${text.trim().split("\n")[0]}`);
  }

  return out;
}
