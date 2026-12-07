#!/usr/bin/env bun
// sheet.ts — what the spending sheet should learn from the ledger and Boxette, for the user's yes. It
// only reads: Planner and Incoming through the debugging Chromium (sheet-browser.ts), or from two
// saved connector reads; Claude writes the result through the Sheets connector afterwards
// (SKILL.md, Sheet sync).
//
//   sheet.ts plan [--planner <planner.json> --incoming <incoming.json>] [--save <plan.json>]
//   sheet.ts import [--plan <plan.json> [--except <ids>]]
//                      Spending Plan → Import Orders, run through the browser; only on the user's yes.
//                      With --plan, Planner is read back and every approved change looked for.
//
// A saved read is the connector's answer for Planner!B1:P<n> or Incoming!A1:O<n>, as is. --save
// writes the printed plan as JSON, each change under its printed id with the Incoming cells it
// appends (A–L; A–O for a row-keyed record, once Incoming has its `row` column), so what the user
// approves by id is what gets written: never plan a second time for the write.

import { ensureBrowser } from "../../amanati/scripts/browser-launch.ts";
import { die, parseArgs, runMain, type Shape } from "../../amanati/scripts/cli.ts";
import { writeOwnerOnly } from "../../amanati/scripts/files.ts";
import { saveState } from "../../amanati/scripts/state.ts";
import { loadProfile, type Profile } from "../../amanati/scripts/profile.ts";
import { readSheet, runImport } from "./sheet-browser.ts";
import { landed, type SavedPlan } from "./sheet-check.ts";
import { loadSync, READ_OPTIONS, savedPlan, sheetReads, sheetTarget } from "./sheet-io.ts";
import { incomingKeysRows, parsePlanner } from "./sheet-model.ts";
import { formatPlan } from "./sheet-print.ts";
import { planSync } from "./sheet-sync.ts";

const USAGE: Record<string, Shape> = {
  plan: { args: [], flags: [], options: { ...READ_OPTIONS, "--save": "plan.json" } },
  import: { args: [], flags: [], options: { "--plan": "plan.json", "--except": "ids" } },
};

// Import Orders, then each record that was open before it, with the result the import wrote; with
// a saved plan, every change the user approved in it looked for on Planner as read after.
async function importOrders(profile: Profile, opts: Map<string, string>): Promise<void> {
  const target = sheetTarget(profile);
  if (opts.has("--except") && !opts.has("--plan")) {
    die("--except names ids of a saved plan: pass it with --plan");
  }

  const approved = opts.has("--plan") ? await approvedPlan(opts.get("--plan")!, opts.get("--except")) : null;
  await ensureBrowser(profile.browser.cdpUrl, profile.browser.chromium);
  const run = await runImport(target);
  if (!run) {
    console.log("Import Orders: not run, Incoming holds no unapplied record");
  } else {
    const { added, updated, skipped, pending, failed } = run.counts;
    console.log(`Import Orders: ${added} added, ${updated} updated, ${skipped} skipped, ${pending} pending, ${failed} failed`);
    run.records.forEach((r) => console.log(`Incoming row ${r.row}  ${r.key}  ${r.result || "(no result)"}`));
  }

  if (!approved) {
    return;
  }

  // Planner is read back only to check a plan.
  const misses = landed(approved.plan, parsePlanner((await readSheet(target)).planner), approved.except);
  if (!misses.length) {
    console.log(`landed: every approved change (${kinds(approved.plan, approved.except) || "none to check"})`);
    return;
  }

  misses.forEach((m) => console.log(`not landed: ${m.id} ${m.text}`));
  die(`${misses.length === 1 ? "1 approved change" : `${misses.length} approved changes`} did not land: read ${misses.length === 1 ? "its row" : "their rows"} before anything else`);
}

// The saved plan the user approved, less the ids left out; an id it does not hold is a typo, refused.
async function approvedPlan(path: string, except: string | undefined): Promise<{ plan: SavedPlan; except: Set<string> }> {
  const plan = await Bun.file(path).json().catch((e: Error) => die(`cannot read the plan ${path}: ${e.message}`)) as SavedPlan;
  if (!Array.isArray(plan?.records) || !Array.isArray(plan?.backfills)) {
    die(`${path} is not a plan saved by \`sheet.ts plan --save\``);
  }

  const ids = new Set([...plan.backfills, ...plan.records].map((x) => x.id));
  const left = new Set((except ?? "").split(",").map((x) => x.trim()).filter(Boolean));
  const unknown = [...left].filter((id) => !ids.has(id));
  if (unknown.length) {
    die(`--except names ${unknown.join(", ")}, which the plan does not hold`);
  }

  return { plan, except: left };
}

// "2 K, 1 U": what was checked, by kind.
function kinds(plan: SavedPlan, except: ReadonlySet<string>): string {
  const ids = [...plan.backfills, ...plan.records].map((x) => x.id).filter((id) => !except.has(id));
  return ["K", "U", "I"].map((k) => [k, ids.filter((id) => id.startsWith(k)).length] as const).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");
}

async function main(): Promise<void> {
  const { cmd, opts } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);
  const profile = await loadProfile(process.env);
  if (cmd === "import") {
    await importOrders(profile, opts);
    return;
  }
  const { reads, sources } = await sheetReads(profile, opts);
  const { input } = await loadSync(profile, reads, sources, "sheet sync");

  const plan = planSync(input);
  saveState("sheet", { at: new Date().toISOString(), questions: plan.questions, notes: plan.warnings.filter((w) => w.level === "act") });
  process.stdout.write(formatPlan(plan, { plannerRows: reads.planner.values.length, incomingRows: reads.incoming.values.length, at: new Date() }));
  const save = opts.get("--save");
  if (save) {
    writeOwnerOnly(save, `${JSON.stringify(savedPlan(plan, incomingKeysRows(reads.incoming)), null, 1)}\n`);
  }
}

if (import.meta.main) {
  await runMain("sheet", main);
}
