// addon-files.ts — the add-ons installed beside this skill: each sibling skill folder that holds a
// parcel-addon.ts, whose default export is its Addon (addon.ts says what one is). With none, the
// skill is whole: a filing ends at the ledger.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SKILL_DIR } from "../core/dirs.ts";

const SKILLS = join(SKILL_DIR, "..");
export const ADDON_FILE = "parcel-addon.ts";

// In folder-name order, so two add-ons speak in the same order on every run.
export async function addonsIn(skills: string): Promise<unknown[]> {
  const files = readdirSync(skills)
    .sort()
    .map((name) => join(skills, name, ADDON_FILE))
    .filter((file) => existsSync(file));
  return Promise.all(files.map(async (file) => (await import(file)).default));
}

let installed: Promise<unknown[]> | null = null;

// Read once a run: profile.ts asks for the keys an add-on owns, addon.ts for the rest.
export const installedAddons = (): Promise<unknown[]> => (installed ??= addonsIn(SKILLS));
