// camex-plan.ts — every decision of a Camex filing, on facts the command has already fetched: the
// address gate, what an update may still change, the track code against the account's list, the
// form's fields, the warnings against the customs line, the change list and the ledger entry.
// Pure; a filing it refuses throws Refusal. What is declared is forwarders/camex-rulings.md.

import {
  camexView,
  CAMEX_ID,
  type DECL_FIELDS,
  OTHER_TYPE,
  type CamexParcel,
  type DeclForm,
  type StoredDeclaration,
} from "./camex-rules.ts";
import { gel, nearLimitWarning, neighbourWarnings, rateOf, reachesLimit, type Line300 } from "../../core/customs.ts";
import { NotFiled, Refusal } from "../../core/errors.ts";
import { forwarderOf, shipToRefusal, type ForwarderProfile } from "../forwarder.ts";
import { declare, type Declaration, type DeclarePolicy } from "../../core/invoice.ts";
import type { LedgerDraft } from "../../ledger/ledger-format.ts";
import { formatMinor } from "../../core/money.ts";
import type { Spec } from "../../core/order.ts";
import { flightGroups, isWaiting, neighboursOf } from "../../core/parcel.ts";
import { shopBrand } from "../../core/shop.ts";
import { normalizeStored, sameTrack } from "../../core/track.ts";

export type CamexFacts = {
  cmd: "create" | "update";
  id: number | null; // update: the parcel
  spec: Spec;
  own: ForwarderProfile; // Camex as the profile names it, with this account's room code
  others: ForwarderProfile[]; // the profile's other forwarders, for the gate's "ships to X instead"
  parcels: CamexParcel[];
  form: DeclForm;
  stored: StoredDeclaration | null; // update: the declaration as Camex holds it
  line: Line300;
  policy: DeclarePolicy; // the profile's [declare]
};

export type DeclFields = Partial<Record<(typeof DECL_FIELDS)[number], string>>;

export type CamexPlan = {
  declaration: Declaration;
  fields: DeclFields; // the form as the site's script would send it
  trackCode: string;
  uploads: boolean; // the spec's invoice goes up after the declaration
  warnings: string[];
  changes: string[] | null; // update only: what differs from the stored declaration
  ledger: LedgerDraft;
};

function refuse(msg: string): never {
  throw new Refusal(msg);
}

// The form's track field takes 5 characters or more.
const MIN_TRACK = 5;
// What an update shows as changed, in the form's order; the track code is locked once stored.
const SHOWN: (keyof StoredDeclaration & string)[] = ["shop", "type", "price", "currency", "quantity", "comment"];
const FIELD_OF: Record<string, (typeof DECL_FIELDS)[number]> = {
  shop: "shop",
  type: "product_type",
  price: "price",
  currency: "currency",
  quantity: "quantity",
  comment: "comment",
};

const same = (field: string, stored: string, sent: string): boolean =>
  field === "price" ? Number(stored) === Number(sent) : stored === sent;

export function planCamexFiling(f: CamexFacts): CamexPlan {
  const { cmd, id, spec, form } = f;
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

  // Declared in the invoice's own money: every order of the box must share it.
  const currency = spec.orders[0]!.currency;
  if (!form.currencies.includes(currency)) {
    refuse(`${f.own.name}'s form takes ${form.currencies.join(", ")}, not ${currency}`);
  }

  const d = declare(spec, currency, f.policy);
  const here = d.lines.filter((l) => !l.otherParcel);
  for (const l of here) {
    if (!l.description) {
      refuse(`${l.at}: needs a description, the words the parcel's comment is made of`);
    }

    if (l.categoryId === null || !form.types.has(l.categoryId)) {
      refuse(
        `${l.at}: categoryId must be one of ${f.own.name}'s package types (\`camex.ts categories\`), got ${JSON.stringify(l.categoryId)}`,
      );
    }

    if (l.printed === 0) {
      refuse(`${l.at}: nothing was paid for it: a free item is left out of the spec`);
    }
  }

  const parcel = cmd === "update" ? (f.parcels.find((p) => p.id === id) ?? refuse(`no parcel ${id} in this account's tabs`)) : null;
  // A declaration is corrected only until the parcel flies (camex-rulings.md); one Camex registered
  // itself is declared at any stage.
  if (parcel && parcel.stage !== "expected" && parcel.stage !== "warehouse" && parcel.state !== "needs-to-declared") {
    refuse(`parcel ${id} is ${parcel.stage} and already declared: ${f.own.name} takes no change to a declaration once the parcel flies`);
  }

  const stored = parcel ? (f.stored ?? refuse(`parcel ${id}'s declaration was not read`)) : null;
  const storedTrack = normalizeStored(stored?.track);
  if (storedTrack && d.trackCode && !sameTrack(d.trackCode, storedTrack)) {
    refuse(`parcel ${id}'s track code is locked at ${stored!.track}`);
  }

  const trackCode = storedTrack ?? d.trackCode ?? refuse(`${f.own.name} takes no declaration without a track code`);
  if (trackCode.length < MIN_TRACK) {
    refuse(`${f.own.name}'s form takes a track code of ${MIN_TRACK} characters or more, got ${trackCode}`);
  }

  const twin = f.parcels.find((p) => p.id !== id && sameTrack(trackCode, normalizeStored(p.track)));
  if (twin) {
    refuse(`track code ${trackCode} is already on parcel ${twin.id}: \`update ${twin.id}\` instead`);
  }

  if (spec.invoice === null && !stored?.invoice) {
    refuse(
      cmd === "create"
        ? "create needs an invoice file (null keeps the stored one, on update only)"
        : `parcel ${id} has no invoice on file: give the spec an invoice file`,
    );
  }

  // One package type for the parcel: its lines' own when they share one, else "Other", which the
  // form takes only with a comment (there always is one).
  const types = [...new Set(here.map((l) => l.categoryId as number))];
  const type =
    types.length === 1
      ? types[0]
      : form.types.has(OTHER_TYPE)
        ? OTHER_TYPE
        : refuse(`the lines are of ${types.length} package types and ${f.own.name}'s form has no "Other" (${OTHER_TYPE})`);
  const fields: DeclFields = {
    // The site's form disables a stored track code, so its script never sends one back.
    ...(storedTrack ? {} : { tracking: trackCode }),
    shop: d.shop,
    product_type: String(type),
    price: formatMinor(d.declaredCents),
    currency,
    quantity: String(here.reduce((s, l) => s + l.qty, 0)),
    comment: [...new Set(here.map((l) => l.description as string))].join(", "),
    id: id === null ? "" : String(id),
  };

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

  // Same-store parcels share a flight only out of one warehouse. A new parcel's is not known until it
  // arrives, so it is counted with each warehouse's parcels in turn: the warning itself says "if they
  // share a flight". One that names no warehouse yet is in every count, so a warning may come twice.
  const waiting = f.parcels.map(camexView).filter((v) => isWaiting(v) && shopBrand(v.shop) === shopBrand(d.shop));
  const flights = flightGroups(parcel ? camexView(parcel) : { forwarder: CAMEX_ID }, waiting);
  const together = flights.flatMap((g) =>
    neighbourWarnings(d.shop, d.declaredCents, currency, false, f.line, neighboursOf(g), id ?? undefined),
  );
  warnings.push(...new Set(together));

  return {
    declaration: { ...d, trackCode },
    fields,
    trackCode,
    uploads: spec.invoice !== null,
    warnings,
    changes: stored
      ? SHOWN.filter((k) => !same(k, String(stored[k]), fields[FIELD_OF[k]!]!)).map(
          (k) => `${FIELD_OF[k]}: ${JSON.stringify(stored[k])} → ${JSON.stringify(fields[FIELD_OF[k]!])}`,
        )
      : null,
    ledger: {
      forwarder: CAMEX_ID,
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
