// ledger-check.ts — the ledger against each forwarder's live list: a verdict per forwarder, then each
// entry the list contradicts and each live parcel the ledger lacks (unless dismissed). A command
// helper; ledger.ts check and boxette.ts ledger carry it.

import { ledgerMismatches } from "./ledger-entry.ts";
import { readDismissals, readLedger } from "./ledger-store.ts";
import { formatMoney } from "../core/money.ts";
import type { ParcelSource } from "../core/parcel.ts";
import type { Profile } from "../core/profile.ts";
import { itemLine, ledgerGaps } from "../core/status-items.ts";

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// `name`: the forwarder as the verdict says it.
export async function checkLedger(profile: Profile, sources: { name: string; source: ParcelSource }[]): Promise<void> {
  const ledger = readLedger(profile.ledgerPath);
  const dismissals = readDismissals(profile.ledgerPath);

  for (const { name, source } of sources) {
    const views = await source.parcels();
    const live = new Map(views.map((v) => [v.id, v]));
    const entries = [...ledger.values()].filter((e) => e.forwarder === source.forwarder);

    // A list that drops old parcels says nothing of an entry it no longer shows: counted, not a mismatch.
    const older = source.keepsDelivered ? [] : entries.filter((e) => !live.has(e.parcel));
    const checked = entries.filter((e) => !older.includes(e));
    const off = checked
      .map((e) => ({ e, mismatches: ledgerMismatches(e, live.get(e.parcel), name, source.keeps) }))
      .filter((x) => x.mismatches.length);
    const gaps = ledgerGaps(views, ledger, dismissals);

    console.log(
      [
        `${count(checked.length - off.length, "entry matches", "entries match")} ${name}`,
        ...(off.length ? [`${count(off.length, "entry does not", "entries do not")}`] : []),
        ...(gaps.length ? [`${count(gaps.length, "live parcel has", "live parcels have")} no order on record`] : []),
        ...(older.length ? [`${count(older.length, "older entry", "older entries")} ${name} no longer lists`] : []),
      ].join("; "),
    );

    for (const { e, mismatches } of off) {
      console.log([e.parcel, e.trackCode ?? "-", formatMoney(e.declared, e.currency), e.lines.map((l) => l.key).join(", ")].join("  "));
      mismatches.forEach((m) => console.log(`  MISMATCH: ${m}`));
    }

    gaps.forEach((g) => console.log(itemLine(g)));
  }
}
