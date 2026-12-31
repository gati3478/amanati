// boxette-plan.ts — every decision of a Boxette filing, on facts the CLI has already fetched: the address
// gate, what an update may still change, duplicate track codes, the services, the invoice to send,
// the body, the change list and the ledger entry. Pure; a filing it refuses throws Refusal.

import {
  BOXETTE_CURRENCY as CURRENCY,
  BOXETTE_ID,
  boxetteRules,
  buildBody,
  checkDeclaration,
  type BoxetteSettings,
  type CheckedDeclaration,
  diffBodies,
  invoiceIn,
  neighbours,
  OPEN_STATUS,
  keptCents,
  parcelCents,
  resolveServices,
  sameInvoice,
  SERVICE,
  stage,
  type EditForm,
  type InvoiceFile,
  type Limits,
  type ListedParcel,
} from "./boxette-rules.ts";
import { gel, nearLimitWarning, neighbourWarnings, rateOf, reachesLimit } from "../../core/customs.ts";
import { NotFiled, ParcelError, Refusal } from "../../core/errors.ts";
import { forwarderOf, shipToRefusal, type ForwarderProfile } from "../forwarder.ts";
import { declare, type DeclarePolicy } from "../../core/invoice.ts";
import { isHandedOn, type Handoff } from "../../core/carriers.ts";
import { otherSiteWarnings } from "../../ledger/ledger-entry.ts";
import { BEFORE_SETUP, ledgerId, type Dismissal, type LedgerDraft, type LedgerEntry } from "../../ledger/ledger-format.ts";
import { formatMinor } from "../../core/money.ts";
import { atAnotherSite, parseKey, type Spec } from "../../core/order.ts";
import { shopBrand } from "../../core/shop.ts";
import { normalizeStored, sameTrack, trackSuffix } from "../../core/track.ts";

export type FilingFacts = {
  cmd: "create" | "update";
  id: number | null; // update: the parcel
  spec: Spec;
  roomCode: string; // the account's, live from `me`
  others: ForwarderProfile[]; // the profile's other forwarders, for the gate's "ships to X instead"
  limits: Limits;
  parcels: ListedParcel[];
  status: string; // update: the parcel's commonStatusCode, "" when not in the account; create: OPEN_STATUS
  form: EditForm | null; // update: the edit form, null once shipped; create: null
  trackTaken: boolean; // Boxette's own check of the spec's track code; false when it has none
  invoiceFile: InvoiceFile; // the spec's invoice read from disk; null when the spec keeps the stored one
  settings: BoxetteSettings;
  policy: DeclarePolicy; // the profile's [declare]
  categoryIds: Set<number>;
};

export type FilingPlan = {
  declaration: CheckedDeclaration;
  services: number[];
  body: Record<string, unknown>;
  warnings: string[];
  changes: string[] | null; // update only: what differs from the edit form
  invoiceNote: string | null; // update with the stored invoice: whether it is sent back
  shows: boolean; // update: the edit form reads otherwise until Boxette applies it
  ledger: LedgerDraft;
};

function refuse(msg: string): never {
  throw new Refusal(msg);
}

export function planFiling(f: FilingFacts): FilingPlan {
  const { cmd, id, spec, settings: s } = f;
  // The address gate: a parcel is filed only for an order shipped to this account's room code,
  // read from the account itself. Required on create; on update only when given. It comes before
  // the declaration is worked out: an order shipped elsewhere is not this forwarder's, whatever
  // its money or its lines.
  if (cmd === "create" && !spec.shipTo) {
    refuse("create needs shipTo: the order's ship-to address as printed, one string per line");
  }

  // A check of the account, not the address: it runs on every filing.
  if (s.roomCodes.length && !s.roomCodes.includes(f.roomCode)) {
    refuse(
      `the account's room code ${f.roomCode} is not in [forwarders.boxette] room_codes (${s.roomCodes.join(", ")}): is the profile for this account?`,
    );
  }

  if (spec.shipTo) {
    const refusal = shipToRefusal(spec.shipTo, { id: BOXETTE_ID, name: s.name, roomCodes: [f.roomCode] }, f.others);
    if (refusal) {
      const other = forwarderOf(spec.shipTo, f.others);
      throw new NotFiled(
        `not filed: the order ${refusal}`,
        other ? `ships to ${other}` : "ships to an address with no forwarder's room code",
        other ?? null,
      );
    }
  }

  const d = checkDeclaration(declare(spec, CURRENCY, f.policy), boxetteRules(f.categoryIds));
  if (cmd === "create" && spec.invoice === null) {
    refuse("create needs an invoice file (null keeps the stored one, on update only)");
  }

  let services = resolveServices(spec.services, d.declaredCents, f.limits, s);
  // The command stops an id that is not the account's before it asks for the edit form; this
  // keeps the plan whole for any other caller.
  if (cmd === "update" && !f.status) {
    refuse(`no parcel ${id} in this account`);
  }

  const current = cmd === "update" ? f.form : null;
  if (cmd === "update" && current === null) {
    refuse(`parcel ${id} can no longer be edited (Boxette serves the edit form only for parcels not yet shipped)`);
  }

  const storedTrack = normalizeStored(current?.trackCode);
  let trackCode = d.trackCode;

  // On update a track code left out (or null) keeps the stored one, clearing it is never wanted,
  // and the other USPS form of the stored code is no change.
  if (current && (trackCode === null || sameTrack(trackCode, storedTrack))) {
    trackCode = storedTrack;
  }

  // Past the warehouse door the web app locks the track code and services and re-sends the
  // stored ones; a body that changes them is one the web app would never send. A parcel already
  // declared stays as declared there (the refund ruling, forwarders/boxette-rulings.md); only a NOT DECLARED one
  // Boxette registered itself is declared through this path.
  if (current && f.status !== OPEN_STATUS) {
    if (current.isDeclared) {
      refuse(`parcel ${id} is ${stage(f.status)} and already declared: Boxette takes no change to a declaration once it has the parcel`);
    }

    // Re-sent in Boxette's own order: its lock compares the list in order, so a sorted copy of
    // [203, 39, 113, 209] is refused as a change of services (seen 10-12-2026).
    const stored = ((current.shipmentServiceIds as number[] | null) ?? []).map(Number);
    const byId = (ids: number[]): string => JSON.stringify([...ids].sort((a, b) => a - b));
    if (byId(services) !== byId(stored)) {
      refuse(
        `parcel ${id} is ${stage(f.status)}: its services are locked at ${stored.join(", ") || "none"}, but this declaration needs ${services.join(", ")} — ask Boxette`,
      );
    }

    if (!sameTrack(trackCode, storedTrack) && trackCode !== storedTrack) {
      refuse(`parcel ${id} is ${stage(f.status)}: its track code is locked at ${current.trackCode}`);
    }

    services = stored;
    trackCode = storedTrack;
  }

  // Boxette's own check matches exactly; a USPS code may be stored with or without its 420+ZIP
  // routing prefix, so the account's list is searched for either form too.
  if (trackCode && !(current && sameTrack(trackCode, storedTrack))) {
    const twin = f.parcels.find((p) => p.shipmentId !== id && sameTrack(trackCode, normalizeStored(p.trCode)));
    if (f.trackTaken || twin) {
      refuse(
        `track code ${trackCode} is already on ${twin ? `parcel ${twin.shipmentId} (${twin.trCode})` : "a parcel"}; update that one instead`,
      );
    }
  }

  const declaration = { ...d, trackCode };
  const warnings = [
    ...d.warnings,
    ...neighbourWarnings(
      d.shop,
      d.declaredCents,
      CURRENCY,
      services.includes(SERVICE.splitFlights),
      f.limits,
      neighbours(f.parcels),
      id ?? undefined,
    ),
  ];
  const near = nearLimitWarning(d.declaredCents, CURRENCY, f.limits);
  if (near) {
    warnings.push(near);
  }

  // Without the profile's customs service nothing else says that this parcel will be taxed.
  if (!s.customsService && reachesLimit(d.declaredCents, CURRENCY, f.limits)) {
    warnings.push(
      `${gel(d.declaredCents, CURRENCY, f.limits).toFixed(2)} GEL at NBG ${rateOf(f.limits, CURRENCY)} reaches the ${f.limits.limitGel} GEL limit: customs will charge this parcel, and your profile files it without Boxette's customs service (${SERVICE.customs}): clear it with the Revenue Service yourself`,
    );
  }

  // Keeping the stored invoice means sending it back: Boxette refuses an update of a parcel with
  // 208 that carries no invoiceFile (HTTP 400, 17-11-2026).
  const keepStored = spec.invoice === null && current !== null;
  const invoice = keepStored ? invoiceIn(current) : f.invoiceFile;
  if (!invoice && services.includes(SERVICE.customs)) {
    refuse(`parcel ${id} has no invoice stored and 208 needs one: give the spec an invoice file`);
  }

  const body: Record<string, unknown> = {
    ...(id !== null ? { shipmentId: id } : {}),
    ...buildBody(declaration, services, f.limits, invoice, s),
    ...(current ? { departIdPreDelivery: current.departIdPreDelivery, addressIdPreDelivery: current.addressIdPreDelivery } : {}),
  };

  const here = d.lines.filter((l) => !l.otherParcel);
  const changes = current ? diffBodies(current, body) : null;

  return {
    declaration,
    services,
    body,
    warnings,
    changes,
    invoiceNote: keepStored ? (invoice ? "invoiceFile: the stored one, sent back unchanged" : "invoiceFile: none stored, none sent") : null,
    shows: current !== null && (Boolean(changes?.length) || !sameInvoice(current, body)),
    ledger: {
      forwarder: BOXETTE_ID,
      trackCode,
      currency: CURRENCY,
      declared: d.declaredCents,
      lines: here.map((l) => ({ key: l.key, title: l.title, qty: l.qty, paid: l.paid, declared: l.declared, categoryId: l.categoryId })),
    },
  };
}

// A line on another parcel Boxette lists, delivered ones included, is filed already; one deleted
// since is not. A line the ledger holds on another forwarder's parcel is filed there, whatever
// that forwarder's list still shows. `own` is the parcel being written; `advice` what to do
// instead, given the other. What it does not refuse, it warns of.
export function checkFiledLines(
  ledger: Map<string, LedgerEntry>,
  keys: string[],
  parcels: ListedParcel[],
  own: number | null,
  advice: (filed: number) => string,
): string[] {
  const listed = new Set(parcels.map((p) => p.shipmentId));
  for (const [id, entry] of ledger) {
    const taken = entry.lines.find((l) => keys.includes(l.key));
    if (taken && entry.forwarder !== BOXETTE_ID) {
      throw new ParcelError(`${taken.key} is already in the ledger on ${id}: one order line is in one parcel`);
    }

    if (taken && listed.has(entry.parcel) && entry.parcel !== own) {
      throw new ParcelError(`${taken.key} is already filed as parcel ${entry.parcel}: ${advice(entry.parcel)}`);
    }
  }

  const filed = new Map([...ledger].filter(([, e]) => e.forwarder !== BOXETTE_ID || listed.has(e.parcel)));
  return otherSiteWarnings(filed, keys, own === null ? null : ledgerId(BOXETTE_ID, own));
}

// What moves an order off a parcel carries every line the ledger holds on it: that parcel's record
// ends, so a line left out would be on neither. One that stays may hold that line itself, an order
// sent in two boxes: `stays` is what to run once the ledger says so.
export function refuseLostLines(replaced: LedgerEntry, keys: string[], stays: string | null): void {
  const lost = replaced.lines.find((l) => !keys.includes(l.key));
  const was = lost && parseKey(lost.key);
  const here = keys.map(parseKey).find((k) => was && k && atAnotherSite(was, k));
  if (lost && here) {
    throw new ParcelError(
      `${lost.key} is on parcel ${replaced.parcel}, whose order moves, and here that order is ${here.order}: name its shop ${was!.host} here too`,
    );
  }

  if (lost) {
    const said = `${lost.key} is on parcel ${replaced.parcel}, whose order moves, and not given here`;
    throw new ParcelError(
      stays === null
        ? `${said}: a move keeps every line, so add it`
        : `${said}: add it if it is in this parcel; if parcel ${replaced.parcel} holds it, \`ledger-add\` what parcel ${replaced.parcel} holds, then ${stays}`,
    );
  }
}

// Said before an order is taken off a box that stays: that box may be the right one, under a code of
// its own, and the old code the wrong one, which the ledger cannot tell.
export const codeAlone = (arrived: ListedParcel, box: ListedParcel): string =>
  `only the track code says this order is in parcel ${arrived.shipmentId}: it was last filed under it. If parcel ${box.shipmentId} is known to hold it, stop here`;

// What ties a parcel to the expected one its update replaces: their track code, in either USPS form,
// or a hand-off a carrier's tracker told status of. With neither the two may be two boxes: said on
// the dry run, and left to the user, who may know better. `isProven`: the ledger ties the parcel to
// the order itself (`filedBefore`), and then only the expected parcel's own box is in question.
export function untiedWarning(arrived: ListedParcel, expected: ListedParcel, handoffs: Handoff[], isProven: boolean): string | null {
  const from = normalizeStored(expected.trCode);
  const to = normalizeStored(arrived.trCode);
  if (sameTrack(from, to) || isHandedOn(handoffs, from, to)) {
    return null;
  }

  const [parcel, other] = [`parcel ${arrived.shipmentId}`, `parcel ${expected.shipmentId}`];
  if (from === null) {
    return isProven
      ? null
      : `nothing ties ${parcel} to ${other}: ${other} was filed with no track code, so only its shop, dates and weight can say whether they are one box`;
  }

  const suffix = trackSuffix(from);
  const said = isProven
    ? `${parcel} has the track code this order was filed under before, and ${other} another`
    : `nothing ties ${parcel} to ${other}: they share no track code, and no carrier is known to have handed one on as the other`;
  return `${said}. The code ${other} waits under is ${suffix ? `…${suffix}` : from}: if a box is still on its way under it, it will arrive as a parcel of its own, undeclared`;
}

// A create Boxette applied but the ledger never got (an unclear answer, a failed append) leaves a
// live parcel outside the ledger. With no track code to tell them apart, one from the same shop
// declaring the same total may be this filing: refused until it is ledgered or the user dismisses it.
export function refuseUnledgeredTwin(
  ledger: Map<string, LedgerEntry>,
  dismissals: Dismissal[],
  entry: Pick<LedgerEntry, "lines" | "declared">,
  parcels: ListedParcel[],
): void {
  const ledgered = new Set([...ledger.values()].filter((e) => e.forwarder === BOXETTE_ID).map((e) => e.parcel));
  // Setup's own dismissal says only that a parcel came before it, not what it holds.
  const dismissed = new Set(
    dismissals.flatMap((d) => ("parcel" in d && d.forwarder === BOXETTE_ID && d.reason !== BEFORE_SETUP ? [d.parcel] : [])),
  );
  const brands = new Set(entry.lines.map((l) => shopBrand(parseKey(l.key)?.host)));
  // The total as this filing sends it, or as Boxette keeps it.
  const totals = new Set<number | null>([entry.declared, keptCents(entry.declared)]);
  const twin = parcels.find(
    (p) =>
      p.commonStatusCode === OPEN_STATUS &&
      !ledgered.has(p.shipmentId) &&
      !dismissed.has(p.shipmentId) &&
      brands.has(shopBrand(p.onlineShop)) &&
      totals.has(parcelCents(p)),
  );
  if (twin) {
    throw new ParcelError(
      `parcel ${twin.shipmentId} (${twin.onlineShop}, $${formatMinor(parcelCents(twin) ?? entry.declared)}) has no order on record and may be this filing: \`ledger-add\` it, or \`ledger.ts dismiss ${ledgerId(BOXETTE_ID, twin.shipmentId)} --reason …\`, then file again`,
    );
  }
}

// The one expected parcel the list gained with this filing's track code (or with none, when it
// has none): not one Boxette registered on its own meanwhile. null for zero or several.
export function addedParcel(before: ListedParcel[], after: ListedParcel[], trackCode: string | null): number | null {
  const known = new Set(before.map((p) => p.shipmentId));
  const ours = (p: ListedParcel): boolean => {
    const code = normalizeStored(p.trCode);
    return trackCode ? sameTrack(code, trackCode) : code === null;
  };
  const added = after.filter((p) => !known.has(p.shipmentId) && p.commonStatusCode === OPEN_STATUS && ours(p));
  return added.length === 1 ? added[0]!.shipmentId : null;
}
