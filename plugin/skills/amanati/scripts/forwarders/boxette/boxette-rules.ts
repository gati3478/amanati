// boxette-rules.ts — Boxette's form rules: its services, statuses and limits, the request body
// and the update diff. Pure.

import { gelText, RATE_SCALE, rateOf, reachesLimit, type Line300, type Neighbour } from "../../core/customs.ts";
import type { Declaration, Line } from "../../core/invoice.ts";
import { GEORGIAN, isObject } from "../../core/order.ts";
import { CENTS, formatMinor } from "../../core/money.ts";
import { ParcelError, SpecError } from "../../core/errors.ts";
import type { ParcelView } from "../../core/parcel.ts";
import type { AccountAnswer } from "../forwarder-table.ts";
import { normalizeStored } from "../../core/track.ts";

export const SERVICE = {
  decreaseBox: 2,
  repackPoly: 39,
  insurance: 113,
  contentPhoto: 201,
  registration: 203,
  customs: 208,
  splitFlights: 209,
} as const;

// The only status in which the web app lets a parcel's track code and services change, or the
// parcel be deleted.
export const OPEN_STATUS = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
export const DELIVERED = "COMMON_STATUS_DELIVERED";

// "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK" -> "RECEIVED_AT_THE_INSTOCK".
export const stage = (status: string): string => status.replace(/^COMMON_STATUS_(STATUS_)?/, "");

export const STATUS = {
  expected: [OPEN_STATUS],
  warehouse: [
    "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
    "COMMON_STATUS_PROCESSED_AT_THE_INSTOCK",
    "COMMON_STATUS_PREPARED_SHIPPING_FROM_FCOUNTRY",
  ],
  transit: ["COMMON_STATUS_SHIPPED_FROM_FCOUNTRY", "COMMON_STATUS_RECEIVED_OUTSTOCK"],
  arrived: ["COMMON_STATUS_READY_FOR_PICKUP", "COMMON_STATUS_DELIVERY_REQUEST", "COMMON_STATUS_TRANSFERRED_TO_NATIONAL_CARRIER", DELIVERED],
} satisfies Record<string, readonly string[]>;

// The profile's [forwarders.boxette], and the ledger's forwarder for Boxette's parcels.
export const BOXETTE_ID = "boxette";

// Boxette declares in dollars, so its limits carry one rate: rates.USD.
export const BOXETTE_CURRENCY = "USD" as const;

export type Limits = Line300 & {
  insuranceAboveUsd: number;
  services: Record<string, { serviceId: number; labelEn: string; servicePriceUsd: number }>;
};

export type Parcel = {
  shipmentId: number;
  commonStatusCode: string;
  onlineShop: string | null;
  declaredUsd: number | string | null;
  isDeclared: boolean;
  services: number[] | null;
};

// Boxette's settings, from the profile's [forwarders.boxette].
export type BoxetteSettings = {
  name: string;
  roomCodes: string[]; // optional cross-check: the account's live room code must be among them
  login: string;
  api: string;
  fromCountryId: number;
  deliveryTypeId: number;
  pickupOfficeId: number;
  alwaysOnServices: number[];
  insuranceTopUp: boolean; // above Boxette's threshold, the additional insurance is paid
  customsService: boolean; // 208 is required at and above the line; false: the user clears customs
};

// A day as Boxette's list writes one: `date` opens with YYYY-MM-DD.
type Stamp = { date: string };

// A parcel as Boxette's list serves it, each row through parseParcels.
export type ListedParcel = Parcel & {
  trCode: string | null;
  description: string | null;
  shipmentTypeId: number | null;
  isPaid: boolean | null; // null until the parcel is weighed and billed (every expected parcel, 17-11-2026)
  isDetainedAtCustoms: boolean;
  commonStatusDate: Stamp | null;
  receiveTcountryExpectedDate: Stamp | null; // the day Boxette expects it in Tbilisi: its flight's day + 11 (seen 29-11-2026)
  readyForPickupDate?: Stamp | null; // a row has the key once its parcel is in Tbilisi
  dateCreated?: Stamp | null;
  // Only printed, by `arrived`: whatever Boxette writes there is shown as written.
  priceUsd?: string | number | null;
  priceNational?: string | number | null;
  weight?: string | number | null;
  boardNumber?: string | number | null;
  outstockDepartment?: number | string | null;
};

export type Category = { id: number; name: string };

// The edit form as Boxette serves it: the create body's fields plus a few of its own.
export type EditForm = Record<string, unknown>;

function fail(msg: string): never {
  throw new SpecError(msg);
}

const LIMITS_CHANGED = "the API changed; check the client's limits() against the web app";

// The API's figures drive every customs decision: a renamed or missing field must stop the run,
// not turn into NaN, which compares false and silently switches the checks off.
export function parseLimits(d: Record<string, unknown>, s: BoxetteSettings): Limits {
  const num = (k: string): number => {
    const v = d[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
      fail(`limits: ${k} is ${JSON.stringify(v)} — ${LIMITS_CHANGED}`);
    }

    return v;
  };

  const rateNbg = num("currentRateNationalBank");
  if (Math.abs(rateNbg * RATE_SCALE - Math.round(rateNbg * RATE_SCALE)) > 1e-6) {
    fail(`limits: NBG rate ${rateNbg} has more than 4 decimals`);
  }

  if (!isObject(d.shipmentServices)) {
    fail(`limits: shipmentServices is ${JSON.stringify(d.shipmentServices)} — ${LIMITS_CHANGED}`);
  }

  const services = d.shipmentServices as Limits["services"];
  const missing = [...s.alwaysOnServices, ...(s.customsService ? [SERVICE.customs] : [])].filter((id) => !services[id]);
  if (missing.length) {
    fail(`limits: service(s) ${missing.join(", ")} no longer offered`);
  }

  return {
    limitGel: num("customPriceLimitNational"),
    rates: { [BOXETTE_CURRENCY]: rateNbg },
    insuranceAboveUsd: num("shipmentDeclaredCostForMinInsuranceInUsd"),
    services,
  };
}

// How much of a value a refusal quotes.
const QUOTED = 80;
const LIST_CHANGED = "the API changed; check the client's parcels() against the web app";

const orNull =
  (ok: (v: unknown) => boolean) =>
  (v: unknown): boolean =>
    v === null || ok(v);
const isText = (v: unknown): boolean => typeof v === "string";
const isFlag = (v: unknown): boolean => typeof v === "boolean";
const isAmount = (v: unknown): boolean =>
  (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)));
const isStamp = (v: unknown): boolean => isObject(v) && typeof v.date === "string";

// What a row must carry, and what a key that comes only with some rows must be when it is there.
type Field = readonly [key: string, ok: (v: unknown) => boolean, what: string];
const NEEDED: readonly Field[] = [
  ["shipmentId", Number.isInteger, "a whole number"],
  ["commonStatusCode", (v) => typeof v === "string" && v !== "", "a status code"],
  ["isDeclared", isFlag, "true or false"],
  ["declaredUsd", orNull(isAmount), "an amount or null"],
  ["onlineShop", orNull(isText), "text or null"],
  ["trCode", orNull(isText), "text or null"],
  ["description", orNull(isText), "text or null"],
  ["services", orNull((v) => Array.isArray(v) && v.every(Number.isInteger)), "a list of service ids or null"],
  ["shipmentTypeId", orNull(Number.isInteger), "a whole number or null"],
  ["isPaid", orNull(isFlag), "true, false or null"],
  ["isDetainedAtCustoms", isFlag, "true or false"],
  ["commonStatusDate", orNull(isStamp), "a day or null"],
  ["receiveTcountryExpectedDate", orNull(isStamp), "a day or null"],
];
const WHEN_THERE: readonly Field[] = [
  ["readyForPickupDate", orNull(isStamp), "a day or null"],
  ["dateCreated", orNull(isStamp), "a day or null"],
];

// Boxette's name for a pick-up office among an account's delivery addresses; a courier's is "delivery".
const OFFICE = "department";
const OFFICE_FIELD = "departIdPreDelivery";

// The pick-up office a new parcel goes to, as Boxette's own create form names it, and the offices
// to pick from (both read 11-12-2026). An account set to courier delivery names none, and one
// Boxette no longer lists is no answer. Read whole or the run stops: an office is never assumed.
export function parseOffices(form: unknown, list: unknown): AccountAnswer {
  const named = isObject(form) ? form[OFFICE_FIELD] : undefined;
  if (named !== null && !Number.isInteger(named)) {
    throw new ParcelError(`Boxette's create form has no ${OFFICE_FIELD}: ${JSON.stringify(form).slice(0, QUOTED)}`);
  }

  if (!Array.isArray(list)) {
    throw new ParcelError(`Boxette's office list is not a list: ${JSON.stringify(list).slice(0, QUOTED)}`);
  }

  const choices = list.flatMap((row: unknown) =>
    isObject(row) && row.addressBaseType === OFFICE && Number.isInteger(row.addressId) && typeof row.addressLabel === "string"
      ? [{ id: row.addressId as number, label: row.addressLabel, ...(typeof row.streetName === "string" ? { note: row.streetName } : {}) }]
      : [],
  );
  if (!choices.length) {
    throw new ParcelError(`Boxette's office list holds no office: ${JSON.stringify(list).slice(0, QUOTED)}`);
  }

  return { own: choices.some((c) => c.id === named) ? (named as number) : null, choices };
}

// The parcel list as Boxette served it on 11-12-2026 (324 rows read: every key on every row, bar
// readyForPickupDate). The list decides what is filed already, what customs sums and what status
// raises, so a row is read whole or the run stops: a key read here that is missing, renamed or of
// another type must not turn into undefined, which reads as "no track code" or "not billed" and
// switches a check off. Let through, because the code reads each and no such row has been seen:
// null on a shop, a track code, a description, the services and the category, and no total on a
// parcel Boxette registered itself (NOT DECLARED). A row goes on as served, its other keys with it.
export function parseParcels(list: unknown): ListedParcel[] {
  if (!Array.isArray(list)) {
    throw new ParcelError(`Boxette's parcel list is not a list: ${JSON.stringify(list).slice(0, QUOTED)}`);
  }

  const stop = (what: string): never => {
    throw new ParcelError(`Boxette's parcel list: ${what} — ${LIST_CHANGED}`);
  };

  return list.map((row: unknown, i): ListedParcel => {
    if (!isObject(row)) {
      return stop(`row ${i + 1} is ${JSON.stringify(row).slice(0, QUOTED)}`);
    }

    const at = Number.isInteger(row.shipmentId) ? `parcel ${row.shipmentId}` : `row ${i + 1}`;
    const check = ([key, ok, what]: Field): void => {
      if (!ok(row[key])) {
        stop(`${at}'s ${key} is ${JSON.stringify(row[key]).slice(0, QUOTED)}, not ${what}`);
      }
    };

    for (const field of NEEDED) {
      if (!(field[0] in row)) {
        stop(`${at} has no ${field[0]}`);
      }

      check(field);
    }

    WHEN_THERE.filter(([key]) => key in row).forEach(check);
    if (row.isDeclared && row.declaredUsd === null) {
      stop(`${at} is declared, but its declaredUsd is null`);
    }

    return row as ListedParcel;
  });
}

// Boxette's own check of a track code, {exists}, as it answered on 11-12-2026 for a code it holds
// and for one it does not. An answer that does not say is never read as "no": the check guards
// against a second parcel taking a code.
export function parseTrackExists(answer: unknown): boolean {
  const exists = isObject(answer) ? answer.exists : undefined;
  if (typeof exists !== "boolean") {
    throw new ParcelError(
      `Boxette's track code check answered ${JSON.stringify(answer).slice(0, QUOTED)}, not {exists: true | false} — the API changed; check the client's trackExists() against the web app`,
    );
  }

  return exists;
}

// 208 never below the line (the web app rejects it there), and required at and above it when the
// profile's `customs_service` says so; the profile's always-on services cannot be dropped; a spec
// may add any other service Boxette lists.
export function resolveServices(requested: unknown, declaredCents: number, l: Limits, s: BoxetteSettings): number[] {
  const atLimit = reachesLimit(declaredCents, BOXETTE_CURRENCY, l);
  const needsCustoms = atLimit && s.customsService;
  if (requested === undefined) {
    return needsCustoms ? [...s.alwaysOnServices, SERVICE.customs] : [...s.alwaysOnServices];
  }

  if (!Array.isArray(requested) || !requested.every((id) => Number.isInteger(id))) {
    fail(`services must be a list of service ids, got ${JSON.stringify(requested)}`);
  }

  const services = requested as number[];
  const unknown = services.filter((id) => !l.services[id]);
  if (unknown.length) {
    fail(`unknown service id(s) ${unknown.join(", ")} (boxette.ts limits lists them)`);
  }

  if (new Set(services).size !== services.length) {
    fail(`duplicate service id in ${JSON.stringify(services)}`);
  }

  const dropped = s.alwaysOnServices.filter((id) => !services.includes(id));
  if (dropped.length) {
    fail(`services drops ${dropped.join(", ")}, which are on every parcel by your profile's ruling`);
  }

  const amount = `${formatMinor(declaredCents)} USD (${gelText(declaredCents, BOXETTE_CURRENCY, l)} GEL at ${rateOf(l, BOXETTE_CURRENCY)})`;
  if (services.includes(SERVICE.customs) && !atLimit) {
    fail(`208 (customs declaration) is on but ${amount} is under ${l.limitGel} GEL — the web app rejects that`);
  }

  if (!services.includes(SERVICE.customs) && needsCustoms) {
    fail(`${amount} reaches ${l.limitGel} GEL: 208 must be on`);
  }

  return services;
}

// Strictly above the threshold the web app asks whether to pay the additional insurance (its
// GUARANTEE dialog, chunk 228); the profile's `insurance_top_up` answers.
export function insuranceAdd(services: number[], declaredCents: number, l: Limits, s: BoxetteSettings): boolean {
  return s.insuranceTopUp && services.includes(SERVICE.insurance) && declaredCents > l.insuranceAboveUsd * CENTS;
}

// The invoice file a filing uploads; null keeps the one Boxette has.
export type InvoiceFile = { ext: string; base64: string } | null;

// The web app's create/update body. A null invoice leaves invoiceFile out; to keep the stored one
// on update, boxette.ts passes it back in, since Boxette refuses a parcel with 208 without it.
export function buildBody(d: Declaration, services: number[], l: Limits, invoice: InvoiceFile, s: BoxetteSettings) {
  return {
    fromCountryId: s.fromCountryId,
    deliveryFromFcountryTypeId: s.deliveryTypeId,
    trackCode: d.trackCode,
    onlineShop: d.shop,
    shipmentServiceIds: services,
    departIdPreDelivery: s.pickupOfficeId,
    addressIdPreDelivery: null,
    shipmentProducts: d.lines
      .filter((x) => !x.otherParcel)
      .map((x, i) => ({
        productOrderNum: i + 1,
        productCategoryId: x.categoryId,
        productAmount: x.qty,
        productPriceUsd: x.declared / CENTS,
        productDescription: x.description,
      })),
    servicePhotoOfContentsComment: "",
    serviceFunctionalityCheckComment: "",
    serviceDivideInformation: null,
    isInsuranceAddPayment: insuranceAdd(services, d.declaredCents, l, s),
    ...(invoice ? { invoiceFile: { fileExtension: invoice.ext, fileContentInBase64: invoice.base64 } } : {}),
  };
}

// Fields the edit form returns that the web app's own PUT never sends (bundle chunk 2431).
const EDIT_FORM_ONLY = ["isDeclared", "isHasInvoicePhoto", "preNationalDeliveryPayTypeId", "phoneCount"];

// Keys whose values are numbers that Boxette may echo as strings ("350.00"). Anything else — a
// 30-digit USPS track code above all — compares as written: as a Number it would lose digits.
const NUMERIC_KEY = /(Usd|Id|Ids|Amount|Num)$/;

// update replaces the whole parcel, so the diff covers every key on either side: a field the edit
// form has and the body lacks is a drop. Numbers compare by value ("350.00" = 350) and service ids
// as a set; products compare only the fields the body sends. Boxette stores two values its own way:
// serviceDivideInformation null comes back as [], and isInsuranceAddPayment as null whatever was
// sent, which says nothing of the parcel. The invoice file is `sameInvoice`'s.
export function diffBodies(current: Record<string, unknown>, next: Record<string, unknown>): string[] {
  const norm = (k: string, v: unknown): unknown => {
    if (k === "serviceDivideInformation" && Array.isArray(v) && !v.length) {
      return null;
    }

    if (NUMERIC_KEY.test(k) && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      return Number(v);
    }

    if (k === "shipmentServiceIds" && Array.isArray(v)) {
      return [...v].map(Number).sort((a, b) => a - b);
    }

    if (Array.isArray(v)) {
      return v.map((x) => norm("", x));
    }

    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, norm(kk, vv)]));
    }

    return v;
  };

  const products = (cur: unknown, nxt: unknown): [unknown, unknown] => {
    if (!Array.isArray(cur) || !Array.isArray(nxt)) {
      return [cur, nxt];
    }

    const keys = [...new Set(nxt.flatMap((p) => Object.keys(p ?? {})))];
    const pick = (p: Record<string, unknown>) => Object.fromEntries(keys.map((k) => [k, p?.[k]]));
    return [cur.map(pick), nxt.map(pick)];
  };

  const out: string[] = [];
  for (const k of [...new Set([...Object.keys(current), ...Object.keys(next)])]) {
    if (k === "invoiceFile" || EDIT_FORM_ONLY.includes(k) || (k === "isInsuranceAddPayment" && current[k] === null)) {
      continue;
    }

    if (!(k in next)) {
      out.push(`${k}: ${JSON.stringify(current[k])} -> (not sent; the replacement drops it)`);
      continue;
    }

    if (!(k in current)) {
      out.push(`${k}: (not in the edit form) -> ${JSON.stringify(next[k])}`);
      continue;
    }

    const [a, b] = k === "shipmentProducts" ? products(current[k], next[k]) : [current[k], next[k]];
    if (JSON.stringify(norm(k, a)) !== JSON.stringify(norm(k, b))) {
      out.push(`${k}: ${JSON.stringify(current[k])} -> ${JSON.stringify(next[k])}`);
    }
  }

  return out;
}

// The invoice file in an edit form or a body; null when it holds none.
export function invoiceIn(form: Record<string, unknown>): InvoiceFile {
  const f = form.invoiceFile as { fileExtension?: unknown; fileContentInBase64?: unknown } | null | undefined;
  return typeof f?.fileExtension === "string" && typeof f.fileContentInBase64 === "string" && f.fileContentInBase64
    ? { ext: f.fileExtension, base64: f.fileContentInBase64 }
    : null;
}

export const sameInvoice = (current: Record<string, unknown>, next: Record<string, unknown>): boolean =>
  invoiceIn(current)?.base64 === invoiceIn(next)?.base64;

// What Boxette keeps of a total it is sent, in cents: the floor of the dollars times 100, in
// floating point, so some totals lose their last cent ($36.91 is listed as $36.90; 4,586 of the
// totals under $1,000 do, none by more). Seen on three parcels on 10-12-2026, each matching this.
// Ask it of a total as sent, never of one read back: a kept total may lose a cent again ($0.58
// is kept as $0.57, and $0.57 as $0.56).
export const keptCents = (sent: number): number => Math.floor((sent / CENTS) * CENTS);

// A parcel's declared value in cents; null while Boxette has not declared it, whatever amount it keeps.
export const parcelCents = (p: Parcel): number | null => {
  const n = Number(p.declaredUsd);
  return !p.isDeclared || p.declaredUsd == null || !Number.isFinite(n) ? null : Math.round(n * CENTS);
};

// The account's parcels as customs sees them: waiting while expected or at the US warehouse,
// split over flights with 209.
export function neighbours(parcels: Parcel[]): Neighbour[] {
  const waiting = [...STATUS.expected, ...STATUS.warehouse];
  return parcels.map((p) => ({
    id: p.shipmentId,
    shop: p.onlineShop ?? "",
    declared: parcelCents(p),
    currency: BOXETTE_CURRENCY,
    waiting: waiting.includes(p.commonStatusCode),
    splitFlights: p.services?.includes(SERVICE.splitFlights) ?? false,
  }));
}

const READY_FOR_PICKUP = "COMMON_STATUS_READY_FOR_PICKUP";
const ISO_DAY_LENGTH = "YYYY-MM-DD".length;

const AT_TBILISI_OFFICE = "COMMON_STATUS_RECEIVED_OUTSTOCK";
const landedOn = (p: ListedParcel): string | null =>
  p.readyForPickupDate?.date ?? (p.commonStatusCode === AT_TBILISI_OFFICE ? (p.commonStatusDate?.date ?? null) : null);

// A parcel from Boxette's list as the forwarder-neutral view.
export function boxetteView(p: ListedParcel): ParcelView {
  const known =
    p.commonStatusCode === DELIVERED ? "delivered" : Object.entries(STATUS).find(([, codes]) => codes.includes(p.commonStatusCode))?.[0];
  return {
    forwarder: BOXETTE_ID,
    id: p.shipmentId,
    track: normalizeStored(p.trCode),
    shop: p.onlineShop,
    stage: known ?? stage(p.commonStatusCode).toLowerCase(),
    declared: parcelCents(p),
    currency: BOXETTE_CURRENCY,
    freightPaid: p.isPaid ?? null,
    heldAtCustoms: p.isDetainedAtCustoms === true,
    notDeclared: p.isDeclared === false,
    declareHint: `declare it with \`update ${p.shipmentId}\``,
    handoffCommand: "boxette.ts update {id} spec.json --replaces {advance}",
    splitFlights: p.services?.includes(SERVICE.splitFlights) ?? false,
    readyForPickup: p.commonStatusCode === READY_FOR_PICKUP,
    since: p.commonStatusDate?.date.slice(0, ISO_DAY_LENGTH) ?? null,
    ...(p.receiveTcountryExpectedDate ? { eta: p.receiveTcountryExpectedDate.date.slice(0, ISO_DAY_LENGTH) } : {}),
    // At its Tbilisi office a parcel has landed, though its stage is still transit.
    ...(landedOn(p) ? { landed: landedOn(p)!.slice(0, ISO_DAY_LENGTH) } : {}),
  };
}

// Boxette's web-app rules for a declaration's lines, beyond the neutral allocation.
export type DeclarationRules = { categoryIds: ReadonlySet<number>; descriptionMax: number };

// A declaration Boxette accepts: every line has its category and description.
export type CheckedLine = Line & { categoryId: number; description: string };
export type CheckedDeclaration = Omit<Declaration, "lines"> & { lines: CheckedLine[]; warnings: string[] };

// The web app's limit on a product description.
const DESCRIPTION_MAX = 255;

export const boxetteRules = (categoryIds: ReadonlySet<number>): DeclarationRules => ({ categoryIds, descriptionMax: DESCRIPTION_MAX });

// Every line in Boxette's categories, described in Georgian within the web app's limit, and above
// $0 as printed and as declared. A description not in Georgian is a warning, not a refusal.
export function checkDeclaration(d: Declaration, r: DeclarationRules): CheckedDeclaration {
  const warnings: string[] = [];
  for (const l of d.lines) {
    if (l.categoryId === null || !r.categoryIds.has(l.categoryId)) {
      fail(`${l.at}: unknown categoryId ${l.categoryId ?? undefined} (boxette.ts categories)`);
    }

    if (!l.description) {
      fail(`${l.at}: description is empty`);
    }

    if (l.description.length > r.descriptionMax) {
      fail(`${l.at}: description is over ${r.descriptionMax} characters`);
    }

    if (!GEORGIAN.test(l.description)) {
      warnings.push(`${l.at}: description is not Georgian: "${l.description}" (phrases lists past ones)`);
    }

    if (l.printed <= 0) {
      fail(`${l.at}: price must be > 0 — Boxette refuses $0 lines; fold a free unit into the paid line's qty, leave a free gift out`);
    }
  }

  const zero = d.lines.find((l) => l.declared <= 0);
  if (zero) {
    fail(`${zero.at} comes to ${formatMinor(zero.declared)} after discount and credit — Boxette refuses lines ≤ $0`);
  }

  return { ...d, warnings } as CheckedDeclaration;
}

// The Georgian descriptions of past filings, by category, most used first: what `phrases` prints.
export function pastPhrases(
  all: ListedParcel[],
  names: Map<number, string>,
): { categoryId: number; category: string; phrases: { phrase: string; n: number }[] }[] {
  const byCategory = new Map<number, Map<string, number>>();

  for (const p of all) {
    // A row with no category has none to list its phrases under.
    if (p.shipmentTypeId === null) {
      continue;
    }

    for (const raw of (p.description ?? "").split(/,|\n/)) {
      const phrase = raw
        .split(/\s+[-/]\s+/)[0]!
        .replace(/^\d+\s*x?\s*/i, "")
        .trim();
      if (!GEORGIAN.test(phrase)) {
        continue;
      }

      const counts = byCategory.get(p.shipmentTypeId) ?? new Map<string, number>();
      counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
      byCategory.set(p.shipmentTypeId, counts);
    }
  }

  const out = [...byCategory].map(([id, counts]) => ({
    categoryId: id,
    category: names.get(id) ?? "?",
    phrases: [...counts].sort((a, b) => b[1] - a[1]).map(([phrase, n]) => ({ phrase, n })),
  }));

  return out;
}
