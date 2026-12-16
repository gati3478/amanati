// cache.ts — the private cache folder and its files: what can be rebuilt (a login token, himalaya's
// config, a Proton Pass token's session, refreshed categories), only its owner may read.

import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { cacheDir } from "./dirs.ts";
import { OWNER_DIR, writeOwnerOnly } from "./files.ts";

// The cache folder, made (or tightened) so no one else can list it, whichever script needs it first.
export function ensureCacheDir(): string {
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true, mode: OWNER_DIR });
  chmodSync(dir, OWNER_DIR);
  return dir;
}

// A cache file only its owner can read, in the private cache folder.
export function writePrivate(name: string, data: string): string {
  const path = join(ensureCacheDir(), name);
  writeOwnerOnly(path, data);
  return path;
}
