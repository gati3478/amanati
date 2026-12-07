// sheet-dashboard.ts — the sheet's part of the parcel dashboard (the skill's dashboard-data.ts,
// `Extras`): a shop's name as the sheet's tags give it, the month and state a ledger line is
// budgeted in, parcel money in the months ahead, and the to-do rows the sheet raises. Pure.

import { monthSerial, tbilisiMonth } from "../../amanati/scripts/calendar.ts";
import { TIER, type Extras, type TodoKind, type TodoRow } from "../../amanati/scripts/dashboard-data.ts";
import { ledgerId } from "../../amanati/scripts/ledger.ts";
import { CENTS } from "../../amanati/scripts/money.ts";
import { SHIPPED_TYPES, type IncomingRecord, type Planner } from "./sheet-model.ts";
import { shopLabels, type SyncPlan } from "./sheet-sync.ts";

const amount = (cents: number | null | undefined): number | null => (cents == null ? null : cents / CENTS);
const round2 = (x: number): number => Math.round(x * CENTS) / CENTS;
const pad = (n: number): string => String(n).padStart(2, "0");

// `at`: the moment of the export, whose month in Tbilisi is the first listed.
export function sheetExtras(planner: Planner, incoming: IncomingRecord[], sync: SyncPlan, at: string): Extras {
  const where = new Map<string, { month: string; state: string }>();
  for (const b of planner.blocks) {
    for (const r of b.rows.filter((x) => x.key)) {
      where.set(r.key, { month: `${b.year}-${pad(b.month)}`, state: r.state });
    }
  }

  // The month of the export in Tbilisi, and the ones after it, that hold parcel money.
  const sum = (values: (number | null)[]): number => round2(values.reduce<number>((s, v) => s + (v ?? 0), 0) / CENTS);
  const from = monthSerial(tbilisiMonth(at));
  const months = planner.blocks.filter((b) => monthSerial(b) >= from).map((b) => {
    const shipped = b.rows.filter((r) => SHIPPED_TYPES.includes(r.type));
    const imports = sum(shipped.map((r) => (r.gel === null ? null : r.gel * r.qty)));
    const vat = sum(shipped.map((r) => r.vat));
    const freight = sum(shipped.map((r) => r.freight));
    return { month: `${b.year}-${pad(b.month)}`, imports, vat, freight, total: round2(imports + vat + freight), owed: amount(b.summary.owed) };
  }).filter((m) => m.total > 0);

  return {
    shops: shopLabels(planner, incoming), where, months,
    todo: (labelOf) => todo(incoming, sync, labelOf),
    inputs: { lines: ["Planner"], months: ["Planner"], todo: ["Incoming", "sheet sync"] },
  };
}

// The sheet's open records, sheet sync's questions and the notes it says must be acted on, and the
// plan itself when it has changes to write. A sheet note is shown as sheet sync words it, less its
// backticks.
function todo(incoming: IncomingRecord[], sync: SyncPlan, labelOf: Map<string, string>): TodoRow[] {
  const rows: TodoRow[] = [];
  const row = (kind: TodoKind, label: string | null, text: string): void => {
    rows.push({ kind, tier: TIER[kind], label, text });
  };

  const listed = new Set<string>();
  for (const r of incoming.filter((x) => !x.applied)) {
    if (listed.has(r.key)) {
      continue;
    }

    listed.add(r.key);
    const stuck = r.errored || r.held;
    row(stuck ? "fix-record" : "import", r.key, stuck ? `Incoming row ${r.row}: ${r.result}` : `Incoming row ${r.row} waits for Import Orders`);
  }

  // Sheet sync's words say "parcel 1000000" and quote commands; the page names a parcel by its
  // label and reads as words.
  type Said = { forwarder?: string; parcel?: number; key?: string; text: string };
  const said = (kind: TodoKind, n: Said): void => {
    const label = n.forwarder && n.parcel !== undefined ? labelOf.get(ledgerId(n.forwarder, n.parcel)) ?? null : null;
    const read = n.text.replaceAll("`", "");
    row(kind, label ?? n.key ?? null, label ? read.replace(new RegExp(`\\bparcel ${n.parcel}\\b`, "g"), () => label) : read);
  };
  sync.questions.forEach((q) => said("answer", q));
  sync.warnings.filter((w) => w.level === "act" && !(w.key && listed.has(w.key))).forEach((w) => said("check", w));

  const changes = sync.records.length + sync.backfills.length;
  if (changes) {
    row("sync", null, `${changes} change${changes === 1 ? "" : "s"} to write`);
  }

  return rows;
}
