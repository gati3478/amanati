// dirs.ts — where the user's files live: the XDG base directories, so nothing of the user's sits
// in the code directory, which a plugin update replaces. Read at call time from the environment
// given; in-process, os.homedir() ignores a HOME changed at run time.

import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

type Env = Record<string, string | undefined>;

const APP = "amanati";
const PROFILE_FILE = "profile.toml";
export const PROFILE_ENV = "AMANATI_PROFILE";

// The skill's own folder: every path a script takes from where the code sits starts here, so a
// script that moves to another folder finds the same files.
export const SKILL_DIR = join(import.meta.dir, "..", "..");

// The XDG spec: a variable that is unset, empty or relative is ignored.
function base(env: Env, variable: string, fallback: string[]): string {
  const set = env[variable];
  return join(set && isAbsolute(set) ? set : join(env.HOME || homedir(), ...fallback), APP);
}

// The profile and the files it names (a mailbox's cert).
export const configDir = (env: Env = process.env): string => base(env, "XDG_CONFIG_HOME", [".config"]);

// Where the profile is: the file AMANATI_PROFILE names, else profile.toml in the config folder.
export const profilePath = (env: Env = process.env): string => resolve(env[PROFILE_ENV]?.trim() || join(configDir(env), PROFILE_FILE));

// Records: the ledger.
export const dataDir = (env: Env = process.env): string => base(env, "XDG_DATA_HOME", [".local", "share"]);

// What can be rebuilt: the login token, himalaya's config, a Proton Pass token's session, refreshed categories.
export const cacheDir = (env: Env = process.env): string => base(env, "XDG_CACHE_HOME", [".cache"]);
