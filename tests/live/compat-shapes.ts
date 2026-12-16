// compat-shapes.ts — does the compat fixture cover this machine's own profile and ledger? Reads
// both where the scripts do and prints counts, and a shape the fixtures lack by its field names and
// types: never a value. Run by the maintainer, never by an agent, after a release that changed
// either file's format and before one that will:
//   bun skills/amanati/tests/live/compat-shapes.ts [another profile fixture ...]
// An add-on's profile keys are its own fixture's to cover: name that file to count them in.

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { configDir, dataDir } from "../../plugin/skills/amanati/scripts/core/dirs.ts";
import { FORWARDER_TABLES } from "../../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { ledgerShapes, profileShapes, uncovered } from "../compat-shapes.ts";

const FIXTURES = join(import.meta.dir, "..", "fixtures", "compat");
const SCRIPTED = new Set(Object.keys(FORWARDER_TABLES));
const read = (path: string): string => readFileSync(path, "utf8");

const profilePath = resolve(process.env.AMANATI_PROFILE?.trim() || join(configDir(process.env), "profile.toml"));
const profileText = read(profilePath);
const ledgerTable = (Bun.TOML.parse(profileText) as { ledger?: { path?: string } }).ledger;
if (ledgerTable?.path) {
  console.error("the profile names its own ledger path: point this script at it by hand");
  process.exit(2);
}

const ledgerPath = join(dataDir(process.env), "ledger.jsonl");
const profileFixtures = [join(FIXTURES, "profile.toml"), ...process.argv.slice(2)].map((p) => profileShapes(read(p), SCRIPTED));
const ledgerFixture = ledgerShapes(read(join(FIXTURES, "ledger.jsonl")), SCRIPTED);

function report(name: string, real: Map<string, number>, fixtures: Map<string, number>[], counted = ""): number {
  const missing = uncovered(real, fixtures);
  const only = uncovered(new Map(fixtures.flatMap((f) => [...f])), [real]);
  console.log(`${name}: ${counted}${real.size} shapes; the fixtures lack ${missing.length}, and hold ${only.length} it lacks`);
  missing.forEach((shape) => console.log(`  lacking, ${real.get(shape)} ×: ${shape}`));

  return missing.length;
}

const ledgerText = existsSync(ledgerPath) ? read(ledgerPath) : "";
const lines = ledgerText.split("\n").filter((l) => l.trim()).length;
const lacking =
  report("profile", profileShapes(profileText, SCRIPTED), profileFixtures) +
  report("ledger", ledgerShapes(ledgerText, SCRIPTED), [ledgerFixture], `${lines} lines, `);

process.exitCode = lacking ? 1 : 0;
