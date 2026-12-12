// status-items.ts — what needs the user, as items `status` prints most urgent first: from the
// forwarders' parcel views, the ledger and its dismissals, and what the commands last found. Pure.

import { DAY_MS, daysSince, isIsoDay, ISO_DAY_LENGTH, shortDay, tbilisiTime } from "./calendar.ts";
import { nearLimitWarning, neighbourWarnings, type Line300 } from "./customs.ts";
import { ledgerId, type Dismissal, type LedgerEntry } from "./ledger-format.ts";
import { isMailRelay, shopBrand, shopHost, siteOf } from "./order.ts";
import { flightGroups, neighboursOf, type ParcelView } from "./parcel.ts";
import { normalizeStored, sameTrack, trackSuffix } from "./track.ts";
import { plain, prose } from "./plain.ts";

// An order whose mail names it, not in the ledger and not dismissed.
// `from`, `fromName` and `subject` as `mail.ts find` read them, so a later status reads the mail
// the same way.
export type UnfiledOrder = { order: string; from: string; fromName: string; subject: string; date: string; account: string };

export type Stored = { at: string; [more: string]: unknown };

// What the commands last found, as state.ts keeps it: the two parts here, and one per add-on
// source under its name, whose shape is its add-on's to know (addon.ts).
export type State = {
  mail?: { at: string; unfiled: UnfiledOrder[] };
  dashboard?: { at: string };
  [addon: string]: Stored | undefined;
};

// Most urgent first: what costs money or blocks a pick-up, then what the user must decide or file,
// and last an order its shop has not shipped yet, which waits on the shop.
export const ITEM_KINDS = [
  "customs",
  "declare",
  "pay-freight",
  "pick-up",
  "near-line",
  "stuck",
  "token",
  "ledger-gap",
  "unfiled-mail",
  "addon",
  "unshipped",
] as const;
// An add-on's items carry its source's name as their kind, and rank where "addon" stands.
export type ItemKind = (typeof ITEM_KINDS)[number] | (string & {});
const rankOf = (kind: string): number =>
  ITEM_KINDS.indexOf((ITEM_KINDS as readonly string[]).includes(kind) ? (kind as (typeof ITEM_KINDS)[number]) : "addon");

// `name`: the parcel or order an item is about; `text`: what is true of it; `hint`: what Claude
// runs about it, which only status prints. `of`: the parcel, when it is about one.
export type Item = {
  kind: ItemKind;
  name: string | null;
  text: string;
  hint: string | null;
  since: string | null;
  of?: { forwarder: string; parcel: number };
};

// An item as status prints it: "name: text — hint", a part it lacks left out.
export const itemLine = (i: Item): string => `${i.name ? `${i.name}: ` : ""}${i.text}${i.hint ? ` — ${i.hint}` : ""}`;

type Namer = (v: ParcelView) => string;

// What status says of a live parcel with no ledger entry and no earlier id.
export const NOT_IN_LEDGER = "no order on record";
// And of one its forwarder registered on arrival, with no declaration.
export const NOT_DECLARED = "NOT DECLARED";

const dismissedParcel = (d: Dismissal): string | null => ("parcel" in d ? ledgerId(d.forwarder, d.parcel) : null);

// Live parcels the ledger does not hold, unless dismissed: raised until filed or dismissed. One that
// arrived as a ledgered advance id, by its track code, is offered as that pair.
export function ledgerGaps(views: ParcelView[], ledger: Map<string, LedgerEntry>, dismissed: Dismissal[], name: Namer = numbered): Item[] {
  const quiet = new Set(dismissed.map(dismissedParcel).filter(Boolean));
  return views
    .filter((v) => v.stage !== "delivered" && !ledger.has(ledgerId(v.forwarder, v.id)) && !quiet.has(ledgerId(v.forwarder, v.id)))
    .map((v) => {
      const advance = advanceOf(v, ledger);
      return {
        kind: "ledger-gap",
        name: name(v),
        text: advance ? `arrived as ${ledgerId(v.forwarder, advance)}, declared before it reached the forwarder` : NOT_IN_LEDGER,
        hint: advance
          ? `\`${v.arrivalCommand} ${advance} ${v.id}\` moves its lines here (a preview until --yes)`
          : `\`${v.forwarder}.ts ledger-add\` its lines, or \`ledger.ts dismiss ${ledgerId(v.forwarder, v.id)} --reason …\``,
        since: v.since,
        of: { forwarder: v.forwarder, parcel: v.id },
      };
    });
}

// The ledgered id of the same forwarder, still holding lines, whose track code is this parcel's: at a
// forwarder that renumbers a parcel declared in advance (`arrivalCommand`), its id before it arrived.
function advanceOf(v: ParcelView, ledger: Map<string, LedgerEntry>): number | null {
  const track = normalizeStored(v.track);
  const e = v.arrivalCommand
    ? [...ledger.values()].find(
        (x) => x.forwarder === v.forwarder && x.parcel !== v.id && x.lines.length > 0 && sameTrack(x.trackCode, track),
      )
    : undefined;
  return e?.parcel ?? null;
}

// Outside text in an item: an add-on's note, a forwarder's shop name.
const NOTE_MAX = 300;
const SHOP_MAX = 60;

// How far back status --all searches mail; only a search this long is stored for status.
export const MAIL_WINDOW_DAYS = 30;

// How long a parcel may sit in a stage before status asks about it (design call, 17-11-2026).
export const STAGE_AGE_DAYS: Readonly<Record<string, number>> = { expected: 21, warehouse: 7 };

// A stored result older than this is said to be stale beside its items.
export const FRESH_MS = DAY_MS;
// What a stored source's note says once it is older than that: how old before it, the command that refreshes it after.
export const OLD = " old — ";

// A parcel the ledger lacks has no order to name it by: its number, and the shop as the forwarder has it.
const numbered = (v: ParcelView): string => `parcel ${v.id}${v.shop ? ` (${plain(v.shop, SHOP_MAX)})` : ""}`;

// "a.com …2075": the shop and the track code's last four digits. `named` gives a shop's host a
// better name where one is known (the dashboard's: an add-on's label); never a guessed one.
export const parcelLabel = (v: ParcelView, named: (host: string) => string | undefined = () => undefined): string => {
  const host = shopHost(v.shop);
  const suffix = v.track ? trackSuffix(v.track) : null;
  const shop = named(host) ?? (host || `parcel ${v.id}`);
  return suffix ? `${shop} …${suffix}` : shop;
};
const label: Namer = (v) => parcelLabel(v);

const WAITING_ON: Readonly<Record<string, string>> = { expected: "has the shop shipped it?", warehouse: "ask the forwarder" };
const WHERE: Readonly<Record<string, string>> = { expected: "expected", warehouse: "at the forwarder's warehouse" };

// `name_` names a parcel: status's label, or the dashboard's own.
export function parcelItems(views: ParcelView[], now: number, ages: Readonly<Record<string, number>>, name_: Namer = label): Item[] {
  const items: Item[] = [];
  for (const v of views.filter((x) => x.stage !== "delivered")) {
    const name = name_(v);
    const of = { forwarder: v.forwarder, parcel: v.id };
    const push = (kind: ItemKind, text: string, hint: string | null = null): void => {
      items.push({ kind, name, text, hint, since: v.since, of });
    };
    if (v.heldAtCustoms) {
      push("customs", "held at customs");
    }

    if (v.notDeclared) {
      push("declare", NOT_DECLARED, v.declareHint ?? null);
    } else if (v.declared === null) {
      // Declared, in a way this skill cannot read (a currency it holds no rate for): no customs check runs on it.
      push("declare", "its declared value cannot be read: check it against the 300 GEL limit by hand");
    }

    if (v.stage === "arrived" && v.freightPaid !== true) {
      push("pay-freight", "in Tbilisi with freight unpaid");
    } else if (v.readyForPickup) {
      push("pick-up", `ready for pick-up${v.since ? ` since ${shortDay(v.since)}` : ""}`);
    }

    const limit = ages[v.stage];
    if (limit !== undefined && v.since && daysSince(v.since, now) > limit) {
      push("stuck", `${WHERE[v.stage]} for ${daysSince(v.since, now)} days (since ${shortDay(v.since)}): ${WAITING_ON[v.stage]}`);
    }
  }

  return items;
}

export const rank = (items: Item[]): Item[] => [...items].sort((a, b) => rankOf(a.kind) - rankOf(b.kind));

// What a subject says once the parcel has left the shop. Read on an order's newest mail, it tells
// an order to file from one still waiting on its shop (unfiledItem). English and German, and a
// list, as the search's stems are (mail-search.ts); "Shipping soon", "Delivery estimate update"
// (both seen 26-11-2026) and "versandbereit" (08-12-2026) say it has not.
export const SHIPPED_TERMS = [
  "shipped",
  "dispatched",
  "despatched",
  "delivered",
  "out for delivery",
  "shipment",
  "tracking",
  "shipping confirmation",
  "on its way",
  "on the way",
  "on their way",
  "in the mail",
  "versandt",
  "versendet",
  "zugestellt",
  "unterwegs",
];
export const saysShipped = (subject: string): boolean => SHIPPED_TERMS.some((term) => subject.toLowerCase().includes(term));

// A relay mails for many shops, so its order is named by the shop's display name, and dismissed
// under the shop's own site.
const SHOWN_SUBJECT_MAX = 80;

// An order is named once: by the shop's own site, or through a relay (which mails for many shops)
// by the sender's display name. The subject is outside text and may name the user: it goes in the
// hint, which stays in status. An order whose newest mail says it shipped is one to file; any
// other waits on its shop (seen 26-11-2026: nine orders raised, none shipped).
const VIA = / via .*$/i;

export function unfiledItem(u: UnfiledOrder): Item {
  const [host, id] = u.order.split(" #");
  const subject = plain(u.subject, SHOWN_SUBJECT_MAX);
  const shipped = saysShipped(u.subject);
  const when = shipped ? "" : " when it ships";
  const item = (name: string, how: string): Item => ({
    kind: shipped ? "unfiled-mail" : "unshipped",
    name,
    text: shipped ? "shipped, not filed" : "not shipped yet",
    hint: `"${subject}": ${how}`,
    since: u.date.slice(0, ISO_DAY_LENGTH),
  });
  if (!isMailRelay(host)) {
    const order = `${siteOf(host)} #${id}`;
    return item(order, `file it${when}, or \`ledger.ts dismiss "${order}" --reason …\``);
  }

  // A sender whose display name is its address names no shop.
  const shop = (u.fromName.includes("@") ? "" : plain(u.fromName.replace(VIA, ""), SHOP_MAX)) || "the shop";
  return item(
    `${shop} #${id} (via ${host})`,
    `file it under the shop's own site${shipped ? ", which its invoice names" : when}, or \`ledger.ts dismiss "<that site> #${id}" --reason …\``,
  );
}

// The stored orders worth showing: unfiled still (`open`, by the ledger as it is now), mailed in
// the window before their search (a search reaching further back stores older orders too), and
// each named once, however many senders of one shop mailed about it.
export function unfiledItems(mail: State["mail"], open: (u: UnfiledOrder) => boolean = () => true): Item[] {
  if (!mail) {
    return [];
  }

  const from = new Date(Date.parse(mail.at) - MAIL_WINDOW_DAYS * DAY_MS).toISOString().slice(0, ISO_DAY_LENGTH);
  const items = mail.unfiled
    .filter(open)
    .map(unfiledItem)
    .filter((i) => !isIsoDay(i.since!) || i.since! >= from);
  return items.filter((x, n) => items.findIndex((y) => y.name === x.name) === n);
}

// What the commands store for status, each a source of an age and, bar the dashboard, of items:
// `never` is said when nothing is stored, `refresh` beside an age past a day. An add-on's source
// (addon.ts) reads its own stored part into `texts`, each an item.
export type Source = { name: string; never: string; refresh: string; texts?: (stored: unknown) => string[] };
export const MAIL: Source = { name: "mail", never: "mail never searched", refresh: "`mail.ts find --since <a month ago>`" };
export const DASHBOARD: Source = { name: "dashboard", never: "dashboard never refreshed", refresh: "`dashboard.ts refresh`" };
export const SOURCES: readonly Source[] = [MAIL, DASHBOARD];

// The items the commands last stored, and one line per source saying how old it is, of the
// sources the profile has (`parts`): one it lacks is neither stale nor said.
export function storedItems(
  state: State,
  now: number,
  open?: (u: UnfiledOrder) => boolean,
  parts: readonly Source[] = SOURCES,
): { items: Item[]; sources: string[] } {
  const items: Item[] = [
    ...(parts.includes(MAIL) ? unfiledItems(state.mail, open) : []),
    ...parts.flatMap((part) =>
      (part.texts && state[part.name] ? part.texts(state[part.name]) : []).map(
        (text): Item => ({ kind: part.name, name: null, text: prose(text, NOTE_MAX), hint: null, since: null }),
      ),
    ),
  ];

  const sources = parts.map((part) => {
    const at = state[part.name]?.at;
    if (!at) {
      return part.never;
    }

    const age = now - Date.parse(at);
    const days = Math.floor(age / DAY_MS);
    return `${part.name} as of ${tbilisiTime(new Date(at))}${age > FRESH_MS ? `, ${days} day${days === 1 ? "" : "s"}${OLD}${part.refresh} refreshes it` : ""}`;
  });

  return { items, sources };
}

// Waiting parcels whose value sits just under the line (the arrival day's rate decides), and
// same-shop parcels that reach it together if they share a flight: the dry run's own warnings.
export function nearLineItems(views: ParcelView[], line: Line300, name: Namer = label): Item[] {
  const waiting = views.filter((v) => (v.stage === "expected" || v.stage === "warehouse") && v.declared !== null);
  // Every group of one shop's parcels that one flight may carry, once each, unless all are kept on
  // separate flights: said from its lowest parcel (a group of one says nothing).
  const groups = new Map<string, ParcelView[]>();
  for (const v of waiting) {
    for (const g of flightGroups(
      v,
      waiting.filter((x) => shopBrand(x.shop) === shopBrand(v.shop)),
    )) {
      groups.set(g.map((x) => x.id).join(","), g);
    }
  }

  const shared = [...groups.values()].filter((g) => g.some((x) => !x.splitFlights));
  return waiting.flatMap((v) => {
    const near = nearLimitWarning(v.declared!, v.currency, line);
    const together = shared
      .filter((g) => Math.min(...g.map((x) => x.id)) === v.id)
      .flatMap((g) => neighbourWarnings(v.shop ?? "", v.declared!, v.currency, v.splitFlights, line, neighboursOf(g), v.id));
    return [...(near ? [near] : []), ...together].map(
      (w): Item => ({
        kind: "near-line",
        name: name(v),
        text: w,
        hint: null,
        since: v.since,
        of: { forwarder: v.forwarder, parcel: v.id },
      }),
    );
  });
}
