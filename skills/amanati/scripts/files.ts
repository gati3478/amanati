// files.ts — writing a file only its owner may read: the user's data (a plan, the dashboard
// export, caches) never readable by others, whether the file is new or not.

import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { ParcelError } from "./errors.ts";

export const OWNER_DIR = 0o700;
export const OWNER_FILE = 0o600;
const TEMP_NAME_BYTES = 8;

// The data goes to a sibling created with the owner-only mode, then replaces the file whole by a
// rename: no one else can read it at any point, a reader sees the old file or the new one, never
// half, and a symlink at the path is replaced, never written through. Folders this call creates are owner-only; one that existed is the user's choice and
// keeps its mode (it may be /tmp, or the vault).
export function writeOwnerOnly(path: string, data: string | Uint8Array): void {
  try {
    const created = mkdirSync(dirname(path), { recursive: true, mode: OWNER_DIR });
    if (created) {
      chmodSync(created, OWNER_DIR);
    }

    // A name no one can guess, created only if nothing (a planted symlink included) is there.
    const next = `${path}.${randomBytes(TEMP_NAME_BYTES).toString("hex")}.tmp`;
    writeFileSync(next, data, { mode: OWNER_FILE, flag: "wx" });
    try {
      chmodSync(next, OWNER_FILE);
      renameSync(next, path);
    } catch (e) {
      rmSync(next, { force: true });
      throw e;
    }
  } catch (e) {
    throw new ParcelError(`cannot write ${path}: ${(e as Error).message}`);
  }
}
