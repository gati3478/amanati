// Preloaded by bunfig.toml (so only when `bun test` runs from the repo root); its afterAll runs
// once, after the last test file.
import { afterAll } from "bun:test";
import { join } from "node:path";
import { DEAD_NBG, DEAD_TRACKERS, NO_APPLICATIONS, removeTempDirs, sealedHome } from "./harness.ts";

// No test reaches the user's own profile, ledger or caches, whatever it forgets to pass: in this
// process HOME and the XDG folders are a temp folder (scripts run as children get their own env),
// NBG's address and the carriers' trackers' are dead ones, and the Applications folder is none.
const sealed = sealedHome();
process.env.HOME = sealed;
process.env.XDG_CONFIG_HOME = join(sealed, ".config");
process.env.XDG_DATA_HOME = join(sealed, ".local", "share");
process.env.XDG_CACHE_HOME = join(sealed, ".cache");
delete process.env.AMANATI_PROFILE;
process.env.AMANATI_NBG_URL = DEAD_NBG;
process.env.AMANATI_TRACKERS_URL = DEAD_TRACKERS;
process.env.AMANATI_APPLICATIONS = NO_APPLICATIONS;

// Removing the whole run's temp folders took 8 s on a CI runner on 17-12-2026, past the hook's
// default 5 s: the cleanup's length is the disk's, and no test's to fail.
const CLEANUP_TIMEOUT_MS = 120_000;

afterAll(removeTempDirs, { timeout: CLEANUP_TIMEOUT_MS });
