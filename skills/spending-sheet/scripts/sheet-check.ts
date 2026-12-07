// sheet-check.ts — checks on sheet plans. Whether Import Orders left on Planner each change the user
// approved in a saved plan (sheet.ts plan --save), and whether a filing's part of the plan is still
// the one the user approved on its dry run. Pure.

import { INCOMING_COLUMNS, toCells, type IncomingFields, type Planner, type PlannerRow } from "./sheet-model.ts";
import type { Note, SyncPlan } from "./sheet-sync.ts";

// The saved plan: each change under its printed id, with the row and name it was planned against.
// A K is a record naming its row once Incoming keys rows itself, else a backfill keyed into P by hand.
export type SavedRecord = { id: string; forwarder: string; parcel: number; row: number | null; name: string | null; sums?: number; cells: string[] };
export type SavedBackfill = { id: string; forwarder: string; parcel: number; row: number; name: string; title: string; key: string; sums?: number; record: string[] };
export type SavedPlan = { questions: { id: string; text: string }[]; backfills: SavedBackfill[]; records: SavedRecord[]; warnings: Note[] };

export type Miss = { id: string; row: number | null; text: string };

// The record's cells the import writes onto its row, by the Planner field they land in.
const LANDS = [["status", "state"], ["lane", "lane"], ["tag", "tag"]] as const;

type Wanted = { id: string; row: number | null; name: string | null; cells: string[] };

export function landed(saved: SavedPlan, planner: Planner, except: ReadonlySet<string>): Miss[] {
  const rows = planner.blocks.flatMap((b) => b.rows);
  const byKey = new Map(rows.filter((r) => r.key).map((r) => [r.key, r]));
  const wanted: Wanted[] = [
    ...saved.backfills.map((b) => ({ id: b.id, row: b.row, name: b.name, cells: b.record })),
    ...saved.records,
  ];

  return wanted.filter((w) => !except.has(w.id)).flatMap((w) => {
    const miss = missOf(w, byKey);
    return miss ? [{ id: w.id, ...miss }] : [];
  });
}

// Each change is looked for by its key: Import Orders inserts rows, which moves a keyed row down.
function missOf(w: Wanted, byKey: Map<string, PlannerRow>): Omit<Miss, "id"> | null {
  const f = fieldsOf(w.cells);
  const keyed = w.id.startsWith("K");
  const at = byKey.get(f.key);
  if (!at) {
    return keyed
      ? { row: w.row, text: `no row holds "${f.key}"; it was planned for row ${w.row} "${w.name}"` }
      : { row: null, text: `no row holds "${f.key}"` };
  }

  const name = keyed ? w.name : f.name;
  if (name && at.name !== name) {
    return { row: at.row, text: `row ${at.row} is "${at.name}", not "${name}"` };
  }

  for (const [cell, field] of LANDS) {
    if (f[cell] && at[field] !== f[cell]) {
      return { row: at.row, text: `row ${at.row}: ${field} is ${shown(at[field])}, not "${f[cell]}"` };
    }
  }

  return null;
}

const fieldsOf = (cells: string[]): IncomingFields => Object.fromEntries(INCOMING_COLUMNS.map((c, i) => [c, cells[i] ?? ""])) as IncomingFields;
const shown = (value: string): string => (value ? `"${value}"` : "blank");

// One parcel's part of a plan: its changes and the notes that name it.
export function parcelPart(plan: SyncPlan, forwarder: string, parcel: number): SyncPlan {
  const mine = (x: { forwarder?: string; parcel?: number }): boolean => x.forwarder === forwarder && x.parcel === parcel;
  return { backfills: plan.backfills.filter(mine), records: plan.records.filter(mine), questions: plan.questions.filter(mine), warnings: plan.warnings.filter(mine) };
}

// A plan's changes and questions, one comparable line each: kind, row and its name, each Incoming
// cell by column. The parcel's number is left out, so a dry run's part compares with the filed one's.
export function changesOf(plan: SyncPlan): string[] {
  const cells = (f: Partial<IncomingFields>): string => toCells(f).map((c, i) => c && `${INCOMING_COLUMNS[i]} ${c}`).filter(Boolean).join(" · ");
  return [
    ...plan.backfills.map((b) => `K row ${b.row.row} "${b.row.name}"${b.sums ? `, the whole order (${b.sums} lines)` : ""}: ${cells(b.record)}`),
    ...plan.records.map((r) => (r.row ? `U row ${r.row.row} "${r.row.name}": ${cells(r.fields)}` : `I: ${cells(r.fields)}`)),
    ...plan.questions.map((q) => `Q: ${q.text}`),
  ];
}

// What differs between two parts, the approved first: empty when they are the same changes.
export function changed(approved: string[], now: string[]): string[] {
  const was = approved.filter((c) => !now.includes(c));
  const is = now.filter((c) => !approved.includes(c));
  return [...was.map((c) => `was: ${c}`), ...is.map((c) => `now: ${c}`)];
}
