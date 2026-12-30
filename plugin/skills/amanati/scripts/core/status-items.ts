// status-items.ts — what needs the user, as items `status` prints most urgent first: from the
// forwarders' parcel views, the ledger and its dismissals, and what the commands last found. Pure.

import { DAY_MS, daysSince, shortDay, sinceDay, tbilisiDay, tbilisiTime } from "./calendar.ts";
import { nearLimitWarning, neighbourWarnings, type Line300 } from "./customs.ts";
import { filedBefore } from "../ledger/ledger-entry.ts";
import { ledgerId, type Dismissal, type LedgerEntry } from "../ledger/ledger-format.ts";
import { isMailRelay, shopBrand, shopHost, siteOf } from "./shop.ts";
import { flightGroups, isWaiting, neighboursOf, type ParcelView, UNSAID_ASK } from "./parcel.ts";
import { normalizeStored, sameTrack, trackSuffix } from "./track.ts";
import { carrierOf, type Handoff } from "./carriers.ts";
import { plain, prose } from "./plain.ts";
import type { UnfiledOrder } from "../mail/mail-orders.ts";
import { shownOrders, type StoredMail } from "../mail/mail-waiting.ts";
import { saysShipped } from "../mail/mail-words.ts";

export type { Handoff } from "./carriers.ts";

export type Stored = { at: string; [more: string]: unknown };

// A carrier's tracker as status last asked it of a code: the code it handed the parcel on under, and
// who took it, "" for none.
export type Looked = { code: string; carrier: string; next: string; nextCarrier: string; at: string };

// What the commands last found, as state.ts keeps it: the parts here, and one per add-on source
// under its name, whose shape is its add-on's to know (addon.ts). `mail` is kept beside the ledger
// (waiting-store.ts), and in this file only as 5.13 and before wrote it.
export type State = {
  mail?: StoredMail | undefined;
  dashboard?: { at: string };
  handoffs?: { at: string; looked: Looked[] };
  [addon: string]: Stored | StoredMail | undefined;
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
// runs about it, which only status prints. `of`: the parcel, when it is about one. `was`: the
// parcel its order is on record as, when that one is another; `stays` when that is another box too,
// and not this one under its number before.
export type Item = {
  kind: ItemKind;
  name: string | null;
  text: string;
  hint: string | null;
  since: string | null;
  of?: { forwarder: string; parcel: number };
  was?: { forwarder: string; parcel: number; stays?: true };
};

// An item as status prints it: "name: text — hint", a part it lacks left out.
export const itemLine = (i: Item): string => `${i.name ? `${i.name}: ` : ""}${i.text}${i.hint ? ` — ${i.hint}` : ""}`;

type Namer = (v: ParcelView) => string;

// What status says of a live parcel with no ledger entry and no earlier id.
export const NOT_IN_LEDGER = "no order on record";
// And of one its forwarder registered on arrival, with no declaration.
export const NOT_DECLARED = "NOT DECLARED";

const dismissedParcel = (d: Dismissal): string | null => ("parcel" in d ? ledgerId(d.forwarder, d.parcel) : null);

// Live parcels the ledger does not hold, unless dismissed.
function gapsOf(views: ParcelView[], ledger: Map<string, LedgerEntry>, dismissed: Dismissal[]): ParcelView[] {
  const quiet = new Set(dismissed.map(dismissedParcel).filter(Boolean));
  return views.filter(
    (v) => v.stage !== "delivered" && !ledger.has(ledgerId(v.forwarder, v.id)) && !quiet.has(ledgerId(v.forwarder, v.id)),
  );
}

// Live parcels the ledger does not hold, unless dismissed: raised until filed or dismissed. One that
// arrived as a ledgered advance id, by its track code, is offered as that pair; failing that, one
// under the code a carrier handed a ledgered parcel on under (`handoffs`), as that pair; failing
// that, one under a code its order was filed with before (`ended`), as that order. `views` are every
// parcel listed, delivered ones too.
export function ledgerGaps(
  views: ParcelView[],
  ledger: Map<string, LedgerEntry>,
  dismissed: Dismissal[],
  name: Namer = numbered,
  handoffs: Handoff[] = [],
  ended: readonly LedgerEntry[] = [],
): Item[] {
  return gapsOf(views, ledger, dismissed).map((v): Item => {
    const of = { forwarder: v.forwarder, parcel: v.id };
    const advance = advanceOf(v, ledger);
    const tied = advance === null ? (handedOnOf(v, views, ledger, handoffs) ?? filedBeforeOf(v, views, ledger, ended, handoffs)) : null;
    if (tied) {
      return { kind: "ledger-gap", name: name(v), ...tied, since: v.since, of };
    }

    return {
      kind: "ledger-gap",
      name: name(v),
      text: advance ? `arrived as ${ledgerId(v.forwarder, advance)}, declared before it reached the forwarder` : NOT_IN_LEDGER,
      hint: advance ? `\`${v.arrivalCommand} ${advance} ${v.id}\` moves its lines here (a preview until --yes)` : byHand(v),
      since: v.since,
      of,
      ...(advance ? { was: { forwarder: v.forwarder, parcel: advance } } : {}),
    };
  });
}

const byHand = (v: ParcelView): string =>
  `\`${v.forwarder}.ts ledger-add\` its lines, or \`ledger.ts dismiss ${ledgerId(v.forwarder, v.id)} --reason …\``;

// A parcel whose ledger-gap item files it onto its ledgered pair (an advance id, or a hand-off), or
// moves its order off another box, is declared by that fix: its NOT DECLARED item points there
// instead of naming a fix of its own. And a pair has arrived: that it is still listed where it was
// is not asked about. Another box (`stays`) is a parcel of its own, and still is.
const DEFERS = 'its "arrived as" line says how it is declared';
export function oneFixEach(items: Item[]): Item[] {
  const key = (of: NonNullable<Item["of"]>): string => ledgerId(of.forwarder, of.parcel);
  const arrived = items.filter((i) => i.was);
  const paired = new Set(arrived.map((i) => key(i.of!)));
  const before = new Set(arrived.filter((i) => !i.was!.stays).map((i) => key(i.was!)));
  return items
    .filter((i) => !(i.kind === "stuck" && i.of && before.has(key(i.of))))
    .map((i) => (i.kind === "declare" && i.text === NOT_DECLARED && i.of && paired.has(key(i.of)) ? { ...i, hint: DEFERS } : i));
}

// A line key's order: "shop.example #5150 /2" is order "shop.example #5150" of shop "shop.example".
const LINE_SUFFIX = / \/\d+$/;
const ORDER_ID = / #.*$/;

const isExpected = (views: readonly ParcelView[], e: LedgerEntry): boolean =>
  views.some((x) => x.forwarder === e.forwarder && x.id === e.parcel && x.stage === "expected");

// At a forwarder that lists a parcel another carrier took over as a new one (`handoffCommand`): the
// ledgered parcel of the same forwarder, still expected and holding lines, whose carrier handed it on
// under this parcel's track code, said with the fix that files its declaration onto this one.
function handedOnOf(
  v: ParcelView,
  views: readonly ParcelView[],
  ledger: Map<string, LedgerEntry>,
  handoffs: Handoff[],
): Pick<Item, "text" | "hint" | "was"> | null {
  const track = normalizeStored(v.track);
  const matches = v.handoffCommand ? handoffs.filter((h) => sameTrack(h.next, track)) : [];
  for (const h of matches) {
    const e = [...ledger.values()].find(
      (x) =>
        x.forwarder === v.forwarder &&
        x.parcel !== v.id &&
        x.lines.length > 0 &&
        sameTrack(normalizeStored(x.trackCode), h.code) &&
        isExpected(views, x),
    );
    if (!e) {
      continue;
    }

    return {
      text: `arrived as ${ledgerId(e.forwarder, e.parcel)} (${ordersOf(e).join(", ")}), which ${h.carrier} handed to ${spoken(h.nextCarrier ?? "", SHOP_MAX) || "another carrier"} under this code`,
      hint: movingHint(v, e),
      was: { forwarder: e.forwarder, parcel: e.parcel },
    };
  }

  return null;
}

const ordersOf = (e: LedgerEntry): string[] => [...new Set(e.lines.map((l) => l.key.replace(LINE_SUFFIX, "")))];

// The one update that declares `v` with the order `e` holds, and moves it there.
function replacingHint(v: ParcelView, e: LedgerEntry): string {
  const shop = ordersOf(e)[0]!.replace(ORDER_ID, "");
  const command = v.handoffCommand!.replace("{id}", String(v.id)).replace("{advance}", String(e.parcel));
  return `build its spec from ${shop}'s order mail (\`mail.ts find --from ${shop}\`), then \`${command}\` (a preview until --yes)`;
}

const addLines = (v: ParcelView): string => `\`${v.forwarder}.ts ledger-add\` this parcel's lines`;

// What puts the order `e` holds, on a parcel still expected, on `v`: one declared already takes no
// update, so the expected parcel is deleted and the lines are added by hand.
const movingHint = (v: ParcelView, e: LedgerEntry): string =>
  v.notDeclared ? replacingHint(v, e) : `\`${v.forwarder}.ts delete ${e.parcel}\`, then ${addLines(v)}`;

// A parcel under a code its order was filed with before, by a parcel deleted since: said as that
// order, and where the ledger has it now. Only at a forwarder whose update takes an order off another
// parcel (`handoffCommand`). One declared already takes no update: its lines are added by hand, which
// takes them off a box past expected the same way.
function filedBeforeOf(
  v: ParcelView,
  views: readonly ParcelView[],
  ledger: Map<string, LedgerEntry>,
  ended: readonly LedgerEntry[],
  handoffs: readonly Handoff[],
): Pick<Item, "text" | "hint" | "was"> | null {
  const before = v.handoffCommand ? filedBefore(v, views, ledger, ended, handoffs) : null;
  if (!before) {
    return null;
  }

  const { filing, holder } = before;
  const arrived = `arrived as ${ordersOf(filing).join(", ")}, by the track code that order was filed under before`;
  if (!holder) {
    return {
      text: `${arrived}, as ${ledgerId(filing.forwarder, filing.parcel)}, whose record ended since`,
      hint: v.notDeclared ? null : addLines(v),
    };
  }

  const on = ledgerId(holder.forwarder, holder.parcel);
  const was = { forwarder: holder.forwarder, parcel: holder.parcel };
  if (isExpected(views, holder)) {
    return {
      text: `${arrived}; it is on record as ${on}, still expected`,
      hint: movingHint(v, holder),
      was,
    };
  }

  return {
    text: `${arrived}; it is on record as ${on}, a box that came under another code`,
    hint: v.notDeclared ? replacingHint(v, holder) : `${addLines(v)}, which takes them off ${on}`,
    was: { ...was, stays: true },
  };
}

// The codes worth asking carriers' trackers about: only while a parcel with no order on record, and
// no advance id of its own track code, waits at a forwarder that lists hand-offs (`handoffCommand`).
// Then that forwarder's ledgered parcels still listed as expected, holding lines, under a code a
// carrier in the table reads (carriers.ts): once each, as the tracker reads it.
export function handoffCandidates(views: ParcelView[], ledger: Map<string, LedgerEntry>, dismissed: Dismissal[]): string[] {
  const at = new Set(
    gapsOf(views, ledger, dismissed)
      .filter((v) => v.handoffCommand && advanceOf(v, ledger) === null)
      .map((v) => v.forwarder),
  );
  const expected = new Set(views.filter((v) => v.stage === "expected").map((v) => ledgerId(v.forwarder, v.id)));
  const codes = [...ledger.values()]
    .filter((e) => at.has(e.forwarder) && e.lines.length > 0 && expected.has(ledgerId(e.forwarder, e.parcel)) && carrierOf(e.trackCode))
    .map((e) => normalizeStored(e.trackCode)!);
  return [...new Set(codes)];
}

// The hand-offs status keeps (state.ts's `handoffs`), and of `codes` those still to ask: a code
// found handed on is never asked again; one found not handed on, again once that answer is older
// than FRESH_MS.
export function storedHandoffs(stored: State["handoffs"], codes: string[], now: number): { known: Handoff[]; ask: string[] } {
  const looked = new Map((stored?.looked ?? []).map((l) => [l.code, l]));
  const known = keptHandoffs(stored);
  const settled = (l: Looked | undefined): boolean => !!l && (!!l.next || now - Date.parse(l.at) <= FRESH_MS);
  return { known, ask: codes.filter((c) => !settled(looked.get(c))) };
}

// The hand-offs found and kept: the codes a carrier handed on, with the code it handed them on under.
export function keptHandoffs(stored: State["handoffs"]): Handoff[] {
  return (stored?.looked ?? [])
    .filter((l) => l.next)
    .map((l): Handoff => ({ code: l.code, carrier: l.carrier, next: l.next, nextCarrier: l.nextCarrier || null }));
}

// What status keeps after asking: each code answered replaces what was kept of it; a code whose
// tracker could not be read keeps what it had.
export function lookedHandoffs(
  stored: State["handoffs"],
  found: Handoff[],
  notHandedOn: { code: string; carrier: string }[],
  now: number,
): NonNullable<State["handoffs"]> {
  const at = new Date(now).toISOString();
  const answered: Looked[] = [
    ...found.map((h) => ({ code: h.code, carrier: h.carrier, next: h.next, nextCarrier: h.nextCarrier ?? "", at })),
    ...notHandedOn.map((n) => ({ code: n.code, carrier: n.carrier, next: "", nextCarrier: "", at })),
  ];
  const codes = new Set(answered.map((l) => l.code));
  return { at, looked: [...(stored?.looked ?? []).filter((l) => !codes.has(l.code)), ...answered] };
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

// Outside text in an item: an add-on's note, a forwarder's shop name, what customs asks.
const NOTE_MAX = 300;
const SHOP_MAX = 60;
const ASKS_MAX = 120;

// Outside text in an item's name or text: each dash is a comma, since one would start the line's part
// for the agent alone (itemLine).
const spoken = (text: string, max: number): string =>
  plain(
    plain(text, Infinity)
      .split(/\s*\u2014\s*/)
      .filter(Boolean)
      .join(", "),
    max,
  );

// Of a parcel customs holds, alone or followed by what it asks.
export const HELD_AT_CUSTOMS = "held at customs";
const heldText = (asks: ParcelView["customsAsks"]): string =>
  asks ? `${HELD_AT_CUSTOMS}: ${spoken(asks.what.join(" \u2014 "), ASKS_MAX) || UNSAID_ASK} (answer it at ${asks.where})` : HELD_AT_CUSTOMS;

// How long a parcel may sit in a stage before status asks about it (design call, 17-11-2026).
export const STAGE_AGE_DAYS: Readonly<Record<string, number>> = { expected: 21, warehouse: 7 };
// The same from the day it was recorded, for a stage its forwarder does not date (none dates an
// expected parcel, read 25-12-2026): one at the warehouse has been through both.
const RECORDED_AGE_DAYS: Readonly<Record<string, number>> = { expected: 21, warehouse: 21 + 7 };

// A stored result older than this is said to be stale beside its items.
export const FRESH_MS = DAY_MS;
// What a stored source's note says once it is older than that: how old before it, the command that refreshes it after.
export const OLD = " old — ";

// A parcel the ledger lacks has no order to name it by: its number, and the shop as the forwarder has it.
const numbered = (v: ParcelView): string => {
  const shop = spoken(v.shop ?? "", SHOP_MAX);
  return `parcel ${v.id}${shop ? ` (${shop})` : ""}`;
};

// "a.com …2075": the shop and the track code's last four digits. `named` gives a shop's host a
// better name where one is known (the dashboard's: an add-on's label); never a guessed one.
type ShopNames = (host: string) => string | undefined;

export const parcelShop = (v: ParcelView, named: ShopNames = () => undefined): string | null => {
  const host = shopHost(v.shop);
  return named(host) ?? (spoken(host, SHOP_MAX) || null);
};

export const parcelLabel = (v: ParcelView, named?: ShopNames): string => {
  const suffix = v.track ? trackSuffix(v.track) : null;
  const shop = parcelShop(v, named) ?? `parcel ${v.id}`;
  return suffix ? `${shop} …${suffix}` : shop;
};
const label: Namer = (v) => parcelLabel(v);

const WAITING_ON: Readonly<Record<string, string>> = { expected: "ask the shop where it is", warehouse: "ask the forwarder" };
const WHERE: Readonly<Record<string, string>> = { expected: "expected", warehouse: "at the forwarder's warehouse" };

// `recorded`: the day each parcel was first in the ledger, by its id there. `name_` names a parcel:
// status's label, or the dashboard's own.
export function parcelItems(
  views: ParcelView[],
  recorded: ReadonlyMap<string, string>,
  now: number,
  ages: Readonly<Record<string, number>>,
  name_: Namer = label,
): Item[] {
  const items: Item[] = [];
  for (const v of views.filter((x) => x.stage !== "delivered")) {
    const name = name_(v);
    const of = { forwarder: v.forwarder, parcel: v.id };
    const push = (kind: ItemKind, text: string, hint: string | null = null): void => {
      items.push({ kind, name, text, hint, since: v.since, of });
    };
    if (v.heldAtCustoms) {
      push("customs", heldText(v.customsAsks));
    } else if (v.customsUnread) {
      push("customs", `what customs asks could not be read: look at ${v.customsUnread.where}`, prose(v.customsUnread.why, NOTE_MAX));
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
      push("pick-up", `ready for pick-up${v.since ? ` ${sinceDay(v.since, now)}` : ""}`);
    }

    const limit = ages[v.stage];
    if (limit !== undefined && v.since && daysSince(v.since, now) > limit) {
      push("stuck", `${WHERE[v.stage]} for ${daysSince(v.since, now)} days (since ${shortDay(v.since)}): ${WAITING_ON[v.stage]}`);
    }

    const since = v.since ? undefined : recorded.get(ledgerId(v.forwarder, v.id));
    const recordedLimit = RECORDED_AGE_DAYS[v.stage];
    if (recordedLimit !== undefined && since && daysSince(since, now) > recordedLimit) {
      push(
        "stuck",
        `on record for ${daysSince(since, now)} days (since ${shortDay(since)}) and still ${WHERE[v.stage]}: ${WAITING_ON[v.stage]}`,
      );
    }
  }

  return items;
}

export const rank = (items: Item[]): Item[] => [...items].sort((a, b) => rankOf(a.kind) - rankOf(b.kind));

// A relay mails for many shops, so its order is named by the shop's display name, and dismissed
// under the shop's own site.
const SHOWN_SUBJECT_MAX = 80;
export const mailDay = (day: string): string => `mail of ${shortDay(day)}`;

// An order is named once: by the shop's own site, or through a relay (which mails for many shops)
// by the sender's display name. The subject is outside text and may name the user: it goes in the
// hint, which stays in status. An order whose newest mail says it shipped is one to file; any
// other waits on its shop (seen 26-11-2026: nine orders raised, none shipped). The text says the
// day of that mail, in Tbilisi; one added by hand has none until a mail names it, nor has a mail
// whose header gives no day from 1970 to 9999.
const VIA = / via .*$/i;
const LAST_DAY = Date.parse("9999-12-31");

// The shop an order is from: its own site, or through a relay the sender's display name; null where
// that name is an address, which names no shop.
export function orderShop(u: UnfiledOrder): string | null {
  const host = u.order.split(" #")[0]!;
  return isMailRelay(host) ? (u.fromName.includes("@") ? "" : spoken(u.fromName.replace(VIA, ""), SHOP_MAX)) || null : siteOf(host);
}

export function unfiledItem(u: UnfiledOrder): Item {
  const [host, id] = u.order.split(" #");
  const shop = orderShop(u);
  const subject = plain(u.subject, SHOWN_SUBJECT_MAX);
  const shipped = saysShipped(u.subject);
  const when = shipped ? "" : " when it ships";
  const mailed = Date.parse(u.date);
  const since = mailed >= 0 && mailed < LAST_DAY ? tbilisiDay(u.date) : null;
  const item = (name: string, how: string): Item => ({
    kind: shipped ? "unfiled-mail" : "unshipped",
    name,
    text: `${shipped ? "shipped, not filed" : "not shipped yet"}${since ? ` (${mailDay(since)})` : ""}`,
    hint: `"${subject}": ${how}`,
    since,
  });
  if (!isMailRelay(host!)) {
    const order = `${shop} #${id}`;
    return item(order, `file it${when}, or \`ledger.ts dismiss "${order}" --reason …\``);
  }

  return item(
    `${shop ?? "the shop"} #${id} (via ${host})`,
    `file it under the shop's own site${shipped ? ", which its invoice names" : when}, or \`ledger.ts dismiss "<that site> #${id}" --reason …\``,
  );
}

// The orders waiting, unfiled still (`open`, by the ledger as it is now), each named once.
export const unfiledItems = (mail: State["mail"], open: (u: UnfiledOrder) => boolean = () => true): Item[] =>
  shownOrders((mail?.unfiled ?? []).filter(open)).map(unfiledItem);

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
  const waiting = views.filter((v) => isWaiting(v) && v.declared !== null);
  // Every group of one shop's parcels that one flight may carry, once each, unless all are kept on
  // separate flights: said from its lowest parcel (a group of one says nothing).
  const groups = new Map<string, ParcelView[]>();
  for (const v of waiting) {
    for (const g of flightGroups(
      v,
      waiting.filter((x) => shopBrand(x.shop) === shopBrand(v.shop)),
    )) {
      groups.set(g.map((x) => ledgerId(x.forwarder, x.id)).join(","), g);
    }
  }

  const shared = [...groups.values()].filter((g) => g.some((x) => !x.splitFlights));
  return waiting.flatMap((v) => {
    const near = nearLimitWarning(v.declared!, v.currency, line);
    const together = shared
      .filter((g) => g.includes(v) && Math.min(...g.map((x) => x.id)) === v.id)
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
