// filing-sheet.ts — a filing's part of the spending sheet, so one yes covers the order (ruled
// 17-11-2026). The dry run prints the records the filing will produce and keeps them beside the
// spec; after filing, the sheet is planned again with the real parcel, and the records are saved for
// the append only if they are still exactly those. Every forwarder's filing command reaches it
// through the add-on's `filing` (parcel-addon.ts).

import { existsSync, readFileSync, rmSync } from "node:fs";
import type { Filing } from "../../amanati/scripts/addon.ts";
import { ParcelError } from "../../amanati/scripts/errors.ts";
import { NEW_PARCEL } from "../../amanati/scripts/filing.ts";
import { writeOwnerOnly } from "../../amanati/scripts/files.ts";
import type { LedgerEntry } from "../../amanati/scripts/ledger.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import type { Profile } from "../../amanati/scripts/profile.ts";
import { changed, changesOf, parcelPart } from "./sheet-check.ts";
import { planWith, savedPlan } from "./sheet-io.ts";
import { formatPlan } from "./sheet-print.ts";

const beside = (spec: string, suffix: string): string => spec.replace(/(\.json)?$/, suffix);
const previewFile = (spec: string): string => beside(spec, ".sheet-preview.json");
const savedFile = (spec: string): string => beside(spec, ".sheet.json");

type Preview = { filing: Filing; parcel: number; changes: string[] };

// `listed`: a create's parcel as its forwarder will list it; null for an update, already listed.
export async function previewSheet(profile: Profile, spec: string, filing: Filing, entry: LedgerEntry, listed: ParcelView | null): Promise<void> {
  rmSync(previewFile(spec), { force: true });
  const planned = await filingPart(profile, entry, listed);
  if (typeof planned === "string") {
    console.log(`sheet: not read (${planned}); the sheet part comes after filing, with \`sheet.ts plan\``);
    return;
  }

  console.log("--- the sheet, once filed:");
  process.stdout.write(formatPlan(planned.part, { ...planned.meta, newParcel: NEW_PARCEL }));
  if (planned.part.questions.length) {
    console.log("the sheet part waits for these answers: after filing, `sheet.ts plan`, with its own yes");
    return;
  }

  const changes = changesOf(planned.part);
  writeOwnerOnly(previewFile(spec), `${JSON.stringify({ filing, parcel: entry.parcel, changes } satisfies Preview)}\n`);
  if (changes.length) {
    console.log("the yes covers these records too: after filing they are saved for the append only if still the same");
  }
}

// `listed`: the filed parcel as its forwarder lists it, when its list does not show it yet.
export async function confirmSheet(profile: Profile, spec: string, filing: Filing, entry: LedgerEntry, listed: ParcelView | null): Promise<void> {
  const preview = takePreview(spec);
  rmSync(savedFile(spec), { force: true });
  if (!preview) {
    console.log("sheet: no approved records from the dry run: `sheet.ts plan`, with its own yes");
    return;
  }

  if (preview.filing !== filing || (filing === "update" && preview.parcel !== entry.parcel)) {
    console.log(`sheet: the dry run's records were for ${preview.filing === "create" ? "a create" : `an update of ${preview.parcel}`}, not this ${filing}: \`sheet.ts plan\`, with its own yes`);
    return;
  }

  const planned = await filingPart(profile, entry, listed);
  if (typeof planned === "string") {
    console.log(`sheet: not read (${planned}): \`sheet.ts plan\`, with its own yes`);
    return;
  }

  const diff = changed(preview.changes, changesOf(planned.part));
  if (diff.length) {
    diff.forEach((d) => console.log(`  ${d}`));
    console.log("sheet: not as approved, so nothing is saved to write: show the user `sheet.ts plan`, which needs its own yes");
    return;
  }

  if (!preview.changes.length) {
    console.log("sheet: nothing to write for this filing");
    return;
  }

  const saved = savedFile(spec);
  writeOwnerOnly(saved, `${JSON.stringify(savedPlan(planned.part, planned.keysRows), null, 1)}\n`);
  console.log(`sheet: as approved; append the records in ${saved} to Incoming, then \`sheet.ts import --plan ${saved}\``);
}

// A filing whose parcel the forwarder did not number: its records wait for the ledger entry.
export function sheetWithoutParcel(spec: string): void {
  takePreview(spec);
  console.log("sheet: the new parcel has no number yet: `ledger-add` it, then `sheet.ts plan`, with its own yes");
}

// The dry run's preview, read once: a yes covers the one filing that follows it.
function takePreview(spec: string): Preview | null {
  if (!existsSync(previewFile(spec))) {
    return null;
  }

  const preview = JSON.parse(readFileSync(previewFile(spec), "utf8")) as Preview;
  rmSync(previewFile(spec));
  return preview;
}

// The filing's part of the plan, or why the sheet could not be read.
async function filingPart(profile: Profile, entry: LedgerEntry, listed: ParcelView | null) {
  try {
    const { plan, keysRows, meta } = await planWith(profile, entry, listed);
    return { part: parcelPart(plan, entry.forwarder, entry.parcel), keysRows, meta };
  } catch (e) {
    if (e instanceof ParcelError) {
      return e.message;
    }

    throw e;
  }
}
