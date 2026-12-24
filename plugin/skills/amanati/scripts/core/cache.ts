// cache.ts — the private cache folder and its files: what can be rebuilt (a login token, himalaya's
// config, a Proton Pass token's session, refreshed categories), only its owner may read.

import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, profilePath } from "./dirs.ts";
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

// Whose a kept sign-in is: the profile's login item and the address it was made at, and the profile
// itself, since two may name an item alike in two people's password managers.
type SignedInAs = { login: string; api: string };

// Keeps what a sign-in gave (a token, cookies) under `field`, for the next run.
export function keepSignIn(name: string, as: SignedInAs, field: string, value: string): void {
  writePrivate(
    name,
    JSON.stringify({ [field]: value, profile: profilePath(), login: as.login, api: as.api, at: new Date().toISOString() }),
  );
}

// The sign-in kept under `field`; null when there is none to read, or it is another account's: a
// login changed by hand, or a second profile, shares this folder.
export function keptSignIn(name: string, as: SignedInAs, field: string): string | null {
  try {
    const kept = JSON.parse(readFileSync(join(cacheDir(), name), "utf8"));
    const mine = kept.profile === profilePath() && kept.login === as.login && kept.api === as.api;
    const value = mine ? kept[field] : null;
    return typeof value === "string" && value ? value : null;
  } catch {
    return null;
  }
}
