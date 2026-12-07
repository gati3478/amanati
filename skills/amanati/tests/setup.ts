// Preloaded by bunfig.toml (so only when `bun test` runs from the repo root); its afterAll runs
// once, after the last test file.
import { afterAll } from "bun:test";
import { join } from "node:path";
import { removeTempDirs, tempDir } from "./harness.ts";

// No test reaches the user's own profile, ledger or caches, whatever it forgets to pass: in this
// process HOME and the XDG folders are a temp folder (scripts run as children get their own env).
const sealed = tempDir();
process.env.HOME = sealed;
process.env.XDG_CONFIG_HOME = join(sealed, ".config");
process.env.XDG_DATA_HOME = join(sealed, ".local", "share");
process.env.XDG_CACHE_HOME = join(sealed, ".cache");
delete process.env.AMANATI_PROFILE;

afterAll(removeTempDirs);
