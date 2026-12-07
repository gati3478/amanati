// sheet-io.ts — what sheet.ts, the dashboard's part and a filing's dry run load before they plan: the two
// sheet reads parsed, every configured forwarder's parcels, the ledger and the profile's
// placeholders; and the plan saved for the write. Reads only.

import type { ParcelSource } from "../../amanati/scripts/parcel.ts";
import { sourcesFor } from "../../amanati/scripts/parcel-sources.ts";
import { die } from "../../amanati/scripts/cli.ts";
import { readLedger } from "../../amanati/scripts/ledger-store.ts";
import type { Profile } from "../../amanati/scripts/profile.ts";
import { ensureBrowser } from "../../amanati/scripts/browser-launch.ts";
import { readSheet, type SheetTarget } from "./sheet-browser.ts";
import { parseIncoming, parsePlanner, SheetError, type ConnectorRead, type IncomingRecord, type Planner, type SheetReads } from "./sheet-model.ts";
import { ledgerId, type LedgerEntry } from "../../amanati/scripts/ledger.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import type { SavedPlan } from "./sheet-check.ts";
import { incomingKeysRows, rowKeyedCells, toCells } from "./sheet-model.ts";
import { numberPlan, type PlanMeta } from "./sheet-print.ts";
import { sheetOf } from "./sheet-profile.ts";
import { planSync, type Backfill, type SyncInput, type SyncPlan } from "./sheet-sync.ts";

type Loaded = { input: SyncInput; sources: ParcelSource[]; planner: Planner; incoming: IncomingRecord[] };

async function readJson(path: string): Promise<unknown> {
  const text = await Bun.file(path).text().catch((e: Error) => die(`cannot read ${path}: ${e.message}`));
  try {
    return JSON.parse(text);
  } catch (e) {
    die(`${path} is not JSON: ${(e as Error).message}`);
  }
}

export const READ_OPTIONS = { "--planner": "planner.json", "--incoming": "incoming.json" };

// The two reads: from saved connector files when both options name one, else through the browser.
export async function sheetReads(profile: Profile, opts: Map<string, string>): Promise<{ reads: SheetReads; sources: { planner: string; incoming: string } }> {
  const planner = opts.get("--planner");
  const incoming = opts.get("--incoming");
  if (planner && incoming) {
    return { reads: { planner: await readJson(planner), incoming: await readJson(incoming) } as SheetReads, sources: { planner, incoming } };
  }

  if (planner || incoming) {
    die("--planner and --incoming go together: both saved reads, or neither to read the sheet through the browser");
  }

  const target = sheetTarget(profile, ", or pass --planner and --incoming files");
  await ensureBrowser(profile.browser.cdpUrl, profile.browser.chromium);
  const reads = await readSheet(target);
  return { reads, sources: { planner: "Planner (read through the browser)", incoming: "Incoming (read through the browser)" } };
}

// Where the scripts read and import: the profile's [sheet], required.
export function sheetTarget(profile: Profile, alternative = ""): SheetTarget {
  const { sheetId, gids } = sheetOf(profile);
  if (!sheetId || !gids) {
    die(`the profile has no [sheet] with spreadsheet_id, planner_gid and incoming_gid: add them${alternative}`);
  }

  return { cdpUrl: profile.browser.cdpUrl, sheetId, gids };
}

// A read that does not parse dies naming where it came from: its file, or the tab.
function parsed<T>(source: string, parse: (r: ConnectorRead) => T, read: ConnectorRead): T {
  try {
    return parse(read);
  } catch (e) {
    if (e instanceof SheetError) {
      die(`${source}: ${e.message}`);
    }

    throw e;
  }
}

// What `read` holds is used as read: the dashboard's parcels and ledger, which it has loaded
// already; else every configured forwarder's list and the ledger are read here.
export async function loadSync(profile: Profile, reads: SheetReads, sources: { planner: string; incoming: string }, why: string, read?: { parcels: ParcelView[]; ledger: Map<string, LedgerEntry>; sources: ParcelSource[] }): Promise<Loaded> {
  const forwarders = read?.sources ?? sourcesFor(profile);
  if (!forwarders.length) {
    die(`the profile has no forwarder with a script (forwarders.ts lists them): ${why} reads the parcels' state`);
  }

  const planner = parsed(sources.planner, parsePlanner, reads.planner);
  const incoming = parsed(sources.incoming, parseIncoming, reads.incoming);
  const parcels = read?.parcels ?? (await Promise.all(forwarders.map((f) => f.parcels()))).flat();
  const sheet = sheetOf(profile);

  const input: SyncInput = {
    planner, incoming, ledger: read?.ledger ?? readLedger(profile.ledgerPath), parcels, placeholders: sheet.placeholders,
    bookCategories: new Map(forwarders.map((f) => [f.forwarder, f.bookCategories])),
    shortLists: new Set(forwarders.filter((f) => !f.keepsDelivered).map((f) => f.forwarder)),
    lanes: new Map(forwarders.map((f) => [f.forwarder, sheet.lanes.get(f.forwarder) ?? null])),
  };
  return { input, sources: forwarders, planner, incoming };
}

// The sheet plan as it will be once a filing is recorded: its ledger entry in place (an update's
// replaces the parcel's), and for a create, the parcel as its forwarder will list it.
export async function planWith(profile: Profile, entry: LedgerEntry, listed: ParcelView | null): Promise<{ plan: SyncPlan; keysRows: boolean; meta: PlanMeta }> {
  const { reads, sources } = await sheetReads(profile, new Map());
  const { input } = await loadSync(profile, reads, sources, "a filing's sheet records");
  input.ledger.set(ledgerId(entry.forwarder, entry.parcel), entry);
  if (listed) {
    input.parcels = [...input.parcels.filter((p) => p.forwarder !== listed.forwarder || p.id !== listed.id), listed];
  }

  const meta = { plannerRows: reads.planner.values.length, incomingRows: reads.incoming.values.length, at: new Date() };
  return { plan: planSync(input), keysRows: incomingKeysRows(reads.incoming), meta };
}

// The plan as printed, for the write: each change under its id, with the row and name it was planned
// against. Where Incoming keys rows itself (keysRows), a backfill is one record naming its row and
// the row's name, which the import checks under its lock; otherwise it is the key written into P
// after reading the row back, then its record.
export function savedPlan(plan: SyncPlan, keysRows: boolean): SavedPlan {
  const numbered = numberPlan(plan);
  const keyed = numbered.flatMap((p) => p.backfills.map(({ id, b }) => ({ id, b })));
  return {
    questions: plan.questions.map((q, i) => ({ id: `Q${i + 1}`, text: q.text })),
    backfills: keysRows ? [] : keyed.map(({ id, b }) => ({ id, forwarder: b.forwarder, parcel: b.parcel, row: b.row.row, name: b.row.name, title: b.title, key: b.key, ...sums(b), record: toCells(b.record) })),
    records: [
      ...(keysRows ? keyed.map(({ id, b }) => ({ id, forwarder: b.forwarder, parcel: b.parcel, row: b.row.row, name: b.row.name, ...sums(b), cells: rowKeyedCells({ ...b.record, name: b.row.name }, b.row.row) })) : []),
      ...numbered.flatMap((p) => [...p.updates, ...p.inserts].map(({ id, r }) => ({ id, forwarder: r.forwarder, parcel: r.parcel, row: r.row?.row ?? null, name: r.row?.name ?? null, cells: toCells(r.fields) }))),
    ],
    warnings: plan.warnings,
  };
}

// A key onto a row at the whole order says how many of its lines the row stands for.
const sums = (b: Backfill): { sums?: number } => (b.sums ? { sums: b.sums } : {});

