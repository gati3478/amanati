// usa2georgia-plan.ts — every decision of a USA2Georgia filing, on facts the command has already
// fetched: the address gate, the warehouse, each line as its declared items, the shop as the site
// lists it, what an update may still change, the track code against the account's lists, the
// warnings against the customs line, the change list, the ledger entry and the parcel's comment. Pure; a filing it
// refuses throws Refusal. What is declared is forwarders/usa2georgia-rulings.md.

import { gel, nearLimitWarning, neighbourWarnings, rateOf, reachesLimit, type Line300 } from "../../core/customs.ts";
import { NotFiled, Refusal } from "../../core/errors.ts";
import { forwarderOf, shipToRefusal, type ForwarderProfile } from "../forwarder.ts";
import { declare, type Declaration, type DeclarePolicy } from "../../core/invoice.ts";
import type { LedgerDraft, LedgerEntry, LedgerLine } from "../../ledger/ledger-format.ts";
import { formatMinor } from "../../core/money.ts";
import { parseKey, type Spec } from "../../core/order.ts";
import { neighboursOf } from "../../core/parcel.ts";
import { normalizeStored } from "../../core/track.ts";
import {
  codeOf,
  currencyOf,
  holdsTrack,
  originOf,
  U2G_ID,
  u2gView,
  type Item,
  type Shop,
  type Stored,
  type U2gParcel,
} from "./usa2georgia-rules.ts";

export type U2gFacts = {
  cmd: "create" | "update";
  id: number | null; // update: the parcel
  spec: Spec;
  own: ForwarderProfile; // USA2Georgia as the profile names it, with this account's room code
  others: ForwarderProfile[]; // the profile's other forwarders, for the gate's "ships to X instead"
  parcels: U2gParcel[];
  codes: ReadonlyMap<string, string>; // the product codes, read on this run
  shops: Shop[]; // the site's shops whose name starts with the spec's shop
  stored: Stored | null; // update: the declaration as the site holds it
  line: Line300;
  policy: DeclarePolicy; // the profile's [declare]
};

// A declaration as the site takes it; the items' prices in minor units.
export type Declared = { shipper: number; shipperName: string; country: string; items: Item[] };

export type U2gPlan = {
  declaration: Declaration;
  body: Declared;
  trackCode: string;
  uploads: boolean; // the spec's invoice goes up after the declaration
  comment: string; // the parcel's comment, written last
  warnings: string[];
  changes: string[] | null; // update only: what differs from the stored declaration
  ledger: LedgerDraft;
};

function refuse(msg: string): never {
  throw new Refusal(msg);
}

const shown = (items: Item[]): string =>
  items.length ? items.map((i) => `${i.code} ${i.unitCount} × ${formatMinor(i.unitPrice)}`).join(", ") : "none";
// The same items in any order are the same declaration: the site may list them in its own.
const sorted = (items: Item[]): string =>
  shown([...items].sort((a, b) => a.code.localeCompare(b.code) || a.unitPrice - b.unitPrice || a.unitCount - b.unitCount));

// What differs between the declaration the site holds and the one to send; empty when it holds it.
export function changesAgainst(stored: Stored, body: Declared): string[] {
  const out: string[] = [];
  if ((stored.shop ?? "").toLowerCase() !== body.shipperName.toLowerCase()) {
    out.push(`shop: ${JSON.stringify(stored.shop)} → ${JSON.stringify(body.shipperName)}`);
  }

  if (sorted(stored.items) !== sorted(body.items)) {
    out.push(`items: ${shown(stored.items)} → ${shown(body.items)}`);
  }

  return out;
}

// A parcel's comment (forwarders/usa2georgia-rulings.md): each order's items, then the order, as in
// "Wonderwood, Hinoki, Tears ×2 · scents.example #2925"; several orders joined by "; ", in the
// order first met. A count shows only above one.
export function parcelComment(lines: readonly Pick<LedgerLine, "key" | "title" | "qty">[]): string {
  const orders = new Map<string, string[]>();
  for (const l of lines) {
    const order = parseKey(l.key)?.order ?? l.key;
    const title = l.title.replace(/\s+/g, " ").trim();
    const titles = orders.get(order) ?? [];
    orders.set(order, title ? [...titles, l.qty > 1 ? `${title} ×${l.qty}` : title] : titles);
  }

  return [...orders].map(([order, titles]) => (titles.length ? `${titles.join(", ")} · ${order}` : order)).join("; ");
}

// Every comment the parcel's ledger entries give it, a corrected filing's earlier ones included.
export const commentsOf = (entries: readonly LedgerEntry[]): ReadonlySet<string> => new Set(entries.map((e) => parcelComment(e.lines)));

export type CommentAction = "write" | "replace (ours)" | "already set" | "kept (yours)";

// The user's own text is never replaced: ours is written where the parcel has none, or has one of
// `written`, word for word what a ledger entry of it gives.
export const commentAction = (current: string | null, ours: string, written: ReadonlySet<string>): CommentAction => {
  if (!current) {
    return "write";
  }

  return current === ours ? "already set" : written.has(current) ? "replace (ours)" : "kept (yours)";
};
export const writes = (action: string): boolean => action === "write" || action === "replace (ours)";

// Whether the site still takes this parcel's declaration: a refund or a price change is corrected only
// while the parcel is expected; one added without a declaration is declared at any stage.
const declarable = (p: U2gParcel): boolean => p.stage === "expected" || !p.priced;

export function planU2gFiling(f: U2gFacts): U2gPlan {
  const { cmd, id, spec } = f;
  // The address gate, before the declaration is worked out: an order shipped elsewhere is not this
  // forwarder's, whatever its money or its lines. Required on create; on update only when given.
  if (cmd === "create" && !spec.shipTo) {
    refuse("create needs shipTo: the order's ship-to address as printed, one string per line");
  }

  if (spec.shipTo) {
    const refusal = shipToRefusal(spec.shipTo, f.own, f.others);
    if (refusal) {
      const other = forwarderOf(spec.shipTo, f.others);
      throw new NotFiled(
        `not filed: the order ${refusal}`,
        other ? `ships to ${other}` : "ships to an address with no forwarder's room code",
        other ?? null,
      );
    }
  }

  if (spec.services !== undefined && !(Array.isArray(spec.services) && !spec.services.length)) {
    refuse(`${f.own.name} has no services to choose: leave \`services\` out of the spec`);
  }

  const parcel = cmd === "update" ? (f.parcels.find((p) => p.id === id) ?? refuse(`no parcel ${id} in this account's lists`)) : null;
  if (parcel && !declarable(parcel)) {
    refuse(`parcel ${id} is ${parcel.stage} and already declared: ${f.own.name} takes no change to a declaration once it has the parcel`);
  }

  // Declared in the invoice's own money, which says the warehouse: a parcel's is fixed.
  const currency = spec.orders[0]!.currency;
  const country =
    parcel?.origin ?? originOf(currency) ?? refuse(`${f.own.name} has no warehouse this skill knows for an order in ${currency}`);
  if (currencyOf(country) !== currency) {
    refuse(`parcel ${id} is at ${f.own.name}'s ${country} warehouse, which does not declare in ${currency}`);
  }

  const d = declare(spec, currency, f.policy);
  const here = d.lines.filter((l) => !l.otherParcel);
  const items = here.flatMap((l): Item[] => {
    const code = codeOf(l.categoryId);
    if (code === null || !f.codes.has(code)) {
      refuse(
        `${l.at}: categoryId must be one of ${f.own.name}'s product codes (\`usa2georgia.ts categories\`), got ${JSON.stringify(l.categoryId)}`,
      );
    }

    const unit = Math.floor(l.declared / l.qty);
    if (unit === 0) {
      refuse(
        `${l.at}: less than a cent a unit is declared for it after its discount and credit, and ${f.own.name} takes no item at 0: leave a free item out of the spec`,
      );
    }

    // The site's total is Σ unit price × count. A total that does not divide into the quantity to
    // the cent is two items of the code: the leftover cents go one each onto as many units.
    const more = l.declared % l.qty;
    return [
      ...(more ? [{ code: code as string, unitPrice: unit + 1, unitCount: more }] : []),
      { code: code as string, unitPrice: unit, unitCount: l.qty - more },
    ];
  });

  const shop =
    f.shops.find((s) => s.name.toLowerCase() === d.shop.toLowerCase()) ??
    refuse(
      `${f.own.name} lists no shop named ${d.shop}${f.shops.length ? ` (it has ${f.shops.map((s) => s.name).join(", ")})` : ""}: declare this parcel at its site, then \`ledger-add\``,
    );

  const parcelTrack = normalizeStored(parcel?.track) ?? normalizeStored(parcel?.alias);
  if (parcel && parcelTrack && d.trackCode && !holdsTrack(parcel, d.trackCode)) {
    refuse(`parcel ${id}'s track code is ${parcelTrack}: no call changes it`);
  }

  const trackCode =
    parcelTrack ?? d.trackCode ?? refuse(`${f.own.name} takes no ${cmd === "create" ? "new parcel" : "declaration"} without a track code`);
  const twin = f.parcels.find((p) => p.id !== id && holdsTrack(p, trackCode));
  if (twin) {
    const why = !declarable(twin)
      ? `, ${twin.stage} and declared`
      : twin.currency === currency
        ? `: \`update ${twin.id}\` instead`
        : `, at its ${twin.origin} warehouse`;
    refuse(`track code ${trackCode} is already on parcel ${twin.id}${why}`);
  }

  if (cmd === "create" && spec.invoice === null) {
    refuse("create needs an invoice file (null uploads none, on update only)");
  }

  const stored = parcel ? (f.stored ?? refuse(`parcel ${id}'s declaration was not read`)) : null;
  const body: Declared = { shipper: shop.id, shipperName: shop.name, country, items };

  const warnings: string[] = [];
  if (reachesLimit(d.declaredCents, currency, f.line)) {
    warnings.push(
      `${gel(d.declaredCents, currency, f.line).toFixed(2)} GEL at NBG ${rateOf(f.line, currency)} reaches the ${f.line.limitGel} GEL limit: customs will charge this parcel`,
    );
  }

  const near = nearLimitWarning(d.declaredCents, currency, f.line);
  if (near) {
    warnings.push(near);
  }

  // Same-store parcels share a flight only out of one warehouse.
  warnings.push(
    ...neighbourWarnings(
      d.shop,
      d.declaredCents,
      currency,
      false,
      f.line,
      neighboursOf(f.parcels.filter((p) => p.origin === country).map((p) => u2gView(p))),
      id ?? undefined,
    ),
  );

  return {
    declaration: { ...d, trackCode },
    body,
    trackCode,
    uploads: spec.invoice !== null,
    comment: parcelComment(here),
    warnings,
    changes: stored ? changesAgainst(stored, body) : null,
    ledger: {
      forwarder: U2G_ID,
      trackCode,
      currency,
      declared: d.declaredCents,
      lines: here.map((l) => ({
        key: l.key,
        title: l.title,
        qty: l.qty,
        paid: l.paid,
        declared: l.declared,
        categoryId: l.categoryId as number,
      })),
    },
  };
}
