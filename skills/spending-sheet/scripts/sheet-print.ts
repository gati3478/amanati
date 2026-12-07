// sheet-print.ts — a sheet plan as the user reads it before saying yes: questions first, then each
// parcel's changes with the Planner row and its current name beside every key, then the notes.
// Each change has an id (Q1, K1, U1, I1), so an answer can be "yes except I2". Pure.

import { tbilisiTime } from "../../amanati/scripts/calendar.ts";
import { formatMinor } from "../../amanati/scripts/money.ts";
import { parseKey } from "../../amanati/scripts/order.ts";
import type { IncomingFields, PlannerRow } from "./sheet-model.ts";
import type { Backfill, Note, SyncPlan, SyncRecord } from "./sheet-sync.ts";
import { ledgerId } from "../../amanati/scripts/ledger.ts";

// newParcel: the number a filing's dry run gives the parcel Boxette has not numbered yet.
export type PlanMeta = { plannerRows: number; incomingRows: number; at: Date; newParcel?: number };

const PLANNED = "planned"; // a blank state, as the sheet's column M reads it
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const GAP = "  ";

const when = tbilisiTime;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// "#M1 /2": the key without its shop, which the parcel's heading names.
const shortKey = (key: string): string => {
  const k = parseKey(key);
  return k ? `#${k.orderId} /${k.line}` : key;
};

const quoted = (s: string): string => `"${s}"`;

// "planned → 💰, +tag MoMA": what a record moves forward, against the row it lands on.
function change(row: PlannerRow, f: Partial<IncomingFields>): string {
  const parts: string[] = [];
  if (f.status) {
    parts.push(`${row.state || PLANNED} → ${f.status}`);
  }

  if (f.tag) {
    parts.push(`+tag ${f.tag}`);
  }

  if (f.lane) {
    parts.push(`lane ${row.lane.trim() || "none"} → ${f.lane}`);
  }

  return parts.join(", ");
}

function backfillLine(id: string, b: Backfill): string {
  const price = b.row.price === null ? "" : `${b.row.currency}${formatMinor(b.row.price)} ×${b.row.qty}`;
  const then = change(b.row, b.record);
  const line = b.sums ? `${shortKey(b.key)}, the whole order (${b.sums} lines)` : `${shortKey(b.key)} ${quoted(b.title)}`;
  return [id, `row ${b.row.row}`, quoted(b.row.name), "⇐", line, price, then && `then ${then}`].filter(Boolean).join(GAP);
}

function updateLine(id: string, r: Update): string {
  return [id, `row ${r.row.row}`, quoted(r.row.name), shortKey(r.fields.key ?? ""), change(r.row, r.fields)].join(GAP);
}

function insertLine(id: string, f: Partial<IncomingFields>): string {
  const month = `→ ${MONTHS[Number(f.month) - 1]} ${f.year}`;
  const state = [f.status, f.tag && `tag ${f.tag}`, f.lane && `lane ${f.lane}`].filter(Boolean).join(", ");
  return [id, "new", quoted(f.name ?? ""), shortKey(f.key ?? ""), `${f.currency ?? ""}${f.price} ×${f.qty || 1}`, month, state, f.type].filter(Boolean).join(GAP);
}

// Info notes that differ only in their key fold into one counted line.
function noteLines(notes: Note[]): string[] {
  const acts = notes.filter((n) => n.level === "act").map((n) => `${GAP}! ${n.text}`);
  const folded = new Map<string, number>();
  for (const n of notes.filter((x) => x.level === "info")) {
    const text = n.key && n.text.startsWith(`${n.key}: `) ? n.text.slice(n.key.length + 2) : n.text;
    folded.set(text, (folded.get(text) ?? 0) + 1);
  }

  const infos = [...folded].map(([text, n]) => `${GAP}· ${n > 1 ? `${n}× ` : ""}${text}`);
  return [...acts, ...infos];
}

export type Update = SyncRecord & { row: PlannerRow };
export type NumberedParcel = {
  forwarder: string;
  parcel: number;
  backfills: { id: string; b: Backfill }[];
  updates: { id: string; r: Update }[];
  inserts: { id: string; r: SyncRecord }[];
};

// The one numbering of a plan's changes, shared by the printout and the saved plan, so "yes except
// I2" names the same record in both: parcels with a key to write first, then K, U, I within each.
export function numberPlan(plan: SyncPlan): NumberedParcel[] {
  const ids = { K: 0, U: 0, I: 0 };
  const next = (kind: keyof typeof ids): string => `${kind}${++ids[kind]}`;
  const ref = (x: { forwarder: string; parcel: number }): string => ledgerId(x.forwarder, x.parcel);
  const refs = [...new Map([...plan.backfills, ...plan.records].map((x) => [ref(x), x])).values()];

  return refs.map(({ forwarder, parcel }) => {
    const mine = (x: { forwarder: string; parcel: number }): boolean => x.forwarder === forwarder && x.parcel === parcel;
    const records = plan.records.filter(mine);
    return {
      forwarder,
      parcel,
      backfills: plan.backfills.filter(mine).map((b) => ({ id: next("K"), b })),
      updates: records.filter((r): r is Update => r.row !== null).map((r) => ({ id: next("U"), r })),
      inserts: records.filter((r) => r.row === null).map((r) => ({ id: next("I"), r })),
    };
  });
}

export function formatPlan(plan: SyncPlan, meta: PlanMeta): string {
  const out = [`Sheet plan · Planner rows 1–${meta.plannerRows} · Incoming rows 1–${meta.incomingRows} · ${when(meta.at)}`];
  const updates = plan.records.filter((r) => r.row !== null);
  const inserts = plan.records.filter((r) => r.row === null);

  if (!plan.questions.length && !plan.backfills.length && !plan.records.length) {
    out.push("nothing for the sheet to learn");
  } else {
    const counts = [
      plan.questions.length && count(plan.questions.length, "question", "questions"),
      plan.backfills.length && count(plan.backfills.length, "key to write", "keys to write"),
      updates.length && count(updates.length, "update", "updates"),
      inserts.length && count(inserts.length, "insert", "inserts"),
    ].filter(Boolean);
    out.push(`${counts.join(" · ")} — nothing is written until you say yes`);
  }

  if (plan.questions.length) {
    out.push("", "QUESTIONS — the lines they name wait for your answer", ...plan.questions.map((q, i) => `${GAP}Q${i + 1}  ${q.text}`));
  }

  const numbered = numberPlan(plan);
  // A forwarder is named only when the plan holds parcels of more than one.
  const several = new Set(numbered.map((p) => p.forwarder)).size > 1;
  for (const p of numbered) {
    const records: SyncRecord[] = [...p.updates.map((c) => c.r), ...p.inserts.map((c) => c.r)];
    const keys = [...p.backfills.map((c) => c.b.key), ...records.map((r) => r.fields.key ?? "")];
    const tag = [...p.backfills.map((c) => c.b.record.tag || c.b.row.tag), ...records.map((r) => r.fields.tag || r.row?.tag)].find(Boolean);

    const name = p.parcel === meta.newParcel ? "the new parcel" : `parcel ${p.parcel}`;
    out.push("", [`${several ? `${p.forwarder} ` : ""}${name}`, parseKey(keys[0])?.host ?? "", tag && `tag ${tag}`].filter(Boolean).join(GAP));
    p.backfills.forEach((c) => out.push(backfillLine(`${GAP}${c.id}`, c.b)));
    p.updates.forEach((c) => out.push(updateLine(`${GAP}${c.id}`, c.r)));
    p.inserts.forEach((c) => out.push(insertLine(`${GAP}${c.id}`, c.r.fields)));
  }

  const notes = noteLines(plan.warnings);
  if (notes.length) {
    out.push("", "NOTES", ...notes);
  }

  return `${out.join("\n")}\n`;
}
