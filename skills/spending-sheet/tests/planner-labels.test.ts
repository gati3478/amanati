// The sheet's Georgian labels and the import's result prefixes are copied from planner.gs, never
// authored: each one sheet-model.ts reads must appear there verbatim. Runs where the
// spending-planner repo is checked out beside this one.

import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

const PLANNER_GS = join(userInfo().homedir, "Development", "spending-planner", "scripts", "planner.gs");
const SHEET_MODEL = join(import.meta.dir, "..", "scripts", "sheet-model.ts");
const GEORGIAN = /"([^"\n]*[ა-ჿ][^"\n]*)"/g;
const PREFIXES = ["error: ", "pending: ", "refused: "];

test.skipIf(!existsSync(PLANNER_GS))("every Georgian label and result prefix sheet-model reads is planner.gs's own", () => {
  const model = readFileSync(SHEET_MODEL, "utf8");
  const planner = readFileSync(PLANNER_GS, "utf8");
  const labels = [...model.matchAll(GEORGIAN)].map((m) => m[1]);
  expect(labels.length).toBeGreaterThan(15);

  const missing = [...labels, ...PREFIXES].filter((l) => !planner.includes(`'${l}'`) && !planner.includes(`"${l}"`));
  expect(missing).toEqual([]);
});
