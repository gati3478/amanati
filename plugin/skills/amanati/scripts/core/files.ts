// files.ts — writing a file only its owner may read: the user's data (a plan, the dashboard
// export, caches) never readable by others, whether the file is new or not.

import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { randomBytes } from "node:crypto";
import { ParcelError } from "./errors.ts";

export const OWNER_DIR = 0o700;
export const OWNER_FILE = 0o600;
const TEMP_NAME_BYTES = 8;
const LOCK_PAUSE_MS = 20;
const LOCK_TRIES = 250; // five seconds: what is done under a lock takes milliseconds

function ownerFolder(path: string): void {
  const created = mkdirSync(path, { recursive: true, mode: OWNER_DIR });
  if (created) {
    chmodSync(created, OWNER_DIR);
  }
}

// The data goes to a sibling created with the owner-only mode, then replaces the file whole by a
// rename: no one else can read it at any point, a reader sees the old file or the new one, never
// half, and a symlink at the path is replaced, never written through. Folders this call creates are owner-only; one that existed is the user's choice and
// keeps its mode (it may be /tmp, or the vault).
export function writeOwnerOnly(path: string, data: string | Uint8Array): void {
  try {
    ownerFolder(dirname(path));
    // A name no one can guess, created only if nothing (a planted symlink included) is there.
    const next = `${path}.${randomBytes(TEMP_NAME_BYTES).toString("hex")}.tmp`;
    try {
      writeFileSync(next, data, { mode: OWNER_FILE, flag: "wx" });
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

// Runs `work`, a read of the file at `path` and the write that follows from it, while no other run
// does: `<path>.lock` exists meanwhile, and a run that finds it waits. One left by a run cut off is
// named, not taken over: two runs that both took it over would write at once.
export function underLock<T>(path: string, work: () => T): T {
  const lock = `${path}.lock`;
  for (let tries = 1; ; tries++) {
    try {
      ownerFolder(dirname(path));
      writeFileSync(lock, "", { mode: OWNER_FILE, flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") {
        throw new ParcelError(`cannot write ${lock}: ${(e as Error).message}`);
      }

      if (tries === LOCK_TRIES) {
        throw new ParcelError(`${basename(path)} is being written by another run; if none is running, delete ${lock}`);
      }

      Bun.sleepSync(LOCK_PAUSE_MS);
    }
  }

  try {
    return work();
  } finally {
    rmSync(lock, { force: true });
  }
}
