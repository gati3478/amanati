// dashboard-data.ts — the parcel dashboard's seven datasets (docs/DECISIONS.md § The dashboard):
// parcels on their way, their ledger lines, parcel money per month (an add-on's), what needs the user,
// the customs line, the rates in use, and the flights in the air; and the check that keeps
// identity out of them. Pure.
// The page only draws: what a row means (where it stands against the line, its rank in the list)
// is decided here.

import {
  gelText,
  NEAR_LIMIT_MARGIN,
  rateOf,
  reachesLimit,
  REVENUE_FEE_GEL,
  sumGel,
  sumReachesLimit,
  VAT_RATE,
  type Amount,
  type Line300,
} from "../core/customs.ts";
import { ledgerId, type Dismissal, type LedgerEntry } from "../ledger/ledger-format.ts";
import { flightGroups, isWaiting, neighboursOf, STAGES, UNSAID_ASK, type Landing, type ParcelView } from "../core/parcel.ts";
import { DAY_MS, shortDay, sinceDay, tbilisiDay } from "../core/calendar.ts";
import { inAir, laneKey, lanes, type Lane } from "./flights.ts";
import { isOrderAt, stillUnfiled, type UnfiledOrder } from "../mail/mail-orders.ts";
import { shownOrders, type StoredMail } from "../mail/mail-waiting.ts";
import { CENTS, CURRENCY_SYMBOL } from "../core/money.ts";
import { plain, prose } from "../core/plain.ts";
import { shopBrand, shopHost, siteOf } from "../core/shop.ts";
import { trackSuffix } from "../core/track.ts";
import {
  FRESH_MS,
  HELD_AT_CUSTOMS,
  ITEM_KINDS,
  ledgerGaps,
  mailDay,
  NOT_DECLARED,
  oneFixEach,
  orderShop,
  parcelItems,
  parcelLabel,
  parcelShop,
  rank,
  STAGE_AGE_DAYS,
  unfiledItem,
  type Handoff,
  type Item,
} from "../core/status-items.ts";

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
export type Dataset = { rows: Row[]; meta: { label: string; value: string }[] };

export const DATASETS = ["parcels", "lines", "months", "todo", "limits", "rates", "flights"] as const;
type Datasets = Record<(typeof DATASETS)[number], Dataset>;

// The page's list is status's (an add-on's stored items aside: it adds its own rows, read fresh;
// and a parcel near the line, which is a row under Customs, since nobody can act on it), then
// an add-on's rows, then a source too old to speak for. An add-on's row is one of the kinds the
// page has a verb for: a record to fix or to import, a question to answer, a note to check,
// changes to write.
const ADDON_KINDS = ["fix-record", "import", "answer", "check", "sync"] as const;
const NOT_LISTED = ["addon", "near-line", "token"] as const;
type Listed = Exclude<(typeof ITEM_KINDS)[number], (typeof NOT_LISTED)[number]>;
export const TODO_KINDS = [
  ...ITEM_KINDS.filter((k): k is Listed => !(NOT_LISTED as readonly string[]).includes(k)),
  ...ADDON_KINDS,
  "customs-unread",
  "renumbered",
  "stale",
] as const;
export type TodoKind = (typeof TODO_KINDS)[number];

// Whose move a row is (ruled 26-11-2026): the user's own errand; work done for the user, which
// waits for the user's yes; or a shop's, which nobody here can hurry. The page's verdict counts
// the first, says the second in its next sentence, and lists the third as orders not shipped.
export const TIERS = ["you", "yes", "wait"] as const;
export type Tier = (typeof TIERS)[number];
export const TIER: Readonly<Record<TodoKind, Tier>> = {
  customs: "you",
  "customs-unread": "you",
  "pay-freight": "you",
  "pick-up": "you",
  stuck: "you",
  answer: "you",
  check: "you",
  declare: "yes",
  "ledger-gap": "yes",
  renumbered: "yes",
  "unfiled-mail": "yes",
  "fix-record": "yes",
  import: "yes",
  sync: "yes",
  stale: "yes",
  unshipped: "wait",
};

// The mark a row is drawn with, and its parcel's row with it (ruled 12-12-2026): blocked, which
// nobody here can clear; the user's move; work that waits for the user's yes; a shop's move.
export const MARKS = ["blocked", "move", "yes", "wait"] as const;
export type Mark = (typeof MARKS)[number];
const BLOCKED: readonly TodoKind[] = ["customs", "stuck"];
const MARK_OF_TIER: Readonly<Record<Tier, Mark>> = { you: "move", yes: "yes", wait: "wait" };
const markOf = (kind: TodoKind): Mark => (BLOCKED.includes(kind) ? "blocked" : MARK_OF_TIER[TIER[kind]]);

// The export's shape, counted up when a page must change to read it. A page holds the number it
// was written for, and says it is older than its data when the export's is higher.
export const SCHEMA = 6;
// A parcel's `arrival` when it has landed: a lane's states are of parcels still in the air.
const LANDED = "landed";

// Where a parcel is, as the page groups them: in Tbilisi, in the air, or abroad with its forwarder
// (received there or still expected). A stage unknown here is its own group, on top: it is news.
const PLACES = ["other", "tbilisi", "transit", "abroad"] as const;
const PLACE: Readonly<Record<string, (typeof PLACES)[number]>> = {
  arrived: "tbilisi",
  transit: "transit",
  warehouse: "abroad",
  expected: "abroad",
};

// The same in finer steps, one for each place the page's route has: a parcel its forwarder has not
// received yet is not at the warehouse, though both are abroad.
export const STATIONS = ["shipped", "warehouse", "air", "tbilisi", "other"] as const;
const STATION: Readonly<Record<string, (typeof STATIONS)[number]>> = {
  expected: "shipped",
  warehouse: "warehouse",
  transit: "air",
  arrived: "tbilisi",
};

// Past this age the page says how old its picture is instead of what needs the user: twice the
// day status allows a source.
export const STALE_HOURS = 48;

export type DashboardInput = {
  parcels: ParcelView[];
  forwarders: { id: string; name: string }[]; // the profile's, in its order: a parcel's forwarder is shown by name
  line: Line300;
  ledger: Map<string, LedgerEntry>;
  dismissed: Dismissal[];
  recorded?: ReadonlyMap<string, string>; // the day each parcel was first in the ledger, by its id there; none when left out
  mail: StoredMail | null; // the orders waited on, and when mail was last searched whole
  handoffs?: Handoff[]; // the hand-offs status found and keeps (state.ts); none when left out
  ended?: LedgerEntry[]; // the last filing of each parcel deleted since (ledger-store.ts); none when left out
  secrets?: Secret[]; // what no order's name may carry onto the page; none when left out
  landings?: Landing[]; // the landings sources gave apart from their parcels (ParcelSource.landings); none when left out
  extras: Extras;
  at: string;
};

// `ref`: the parcel an add-on's row is about, by its ledger id.
// `detail`: what the page says of it once its verb and label are said; `text` where it is left out.
export type TodoRow = { kind: TodoKind; tier: Tier; label: string | null; text: string; detail?: string; ref?: string | null };
// What several items are called by: the dearest, and how many others there are.
export type Called = { name: string; others: number };
// An order with no parcel, in parts: its shop, its number, the day of its last mail, and what it is
// called. A part that is not known, or holds a secret, is null.
type OrderFacts = { shop: string | null; order: string | null; last: string | null; name: string | null; others: number };
const NO_ORDER: OrderFacts = { shop: null, order: null, last: null, name: null, others: 0 };
// A row as exported. `text` is the whole of it, which a page older than SCHEMA 2 prints; `detail`
// is what is left once the kind's verb and the label are said; `ref` is the parcel it is about.
type ListedRow = Omit<TodoRow, "detail"> & OrderFacts & { detail: string | null; mark: Mark; ref: string | null };

// What an add-on adds to the page (addon.ts); NO_EXTRAS is the page without one.
export type Extras = {
  shops: Map<string, string>; // a shop's host → the name to show for it, in place of the host
  where: Map<string, { month: string; state: string }>; // a ledger line's key → where it is budgeted
  names?: Map<string, Called>; // an order, "shop.com #1000" → what it is called; none from an add-on written before 5.17.0
  months: { month: string; imports: number; vat: number; freight: number; total: number; owed: number | null }[]; // parcel money by month, from the export's month on
  // Its rows, after the forwarders' own. `labelOf`: a parcel's name, its dearest item or its number
  // at the forwarder, by its ledger id, one no longer listed too; `titleOf`: an item's name, by its ledger line's key.
  todo(labelOf: Map<string, string>, titleOf: Map<string, string>): TodoRow[];
  inputs: { lines: string[]; months: string[]; todo: string[] }; // what each dataset read through it, said under the dataset
};
export const NO_EXTRAS: Extras = {
  shops: new Map(),
  where: new Map(),
  names: new Map(),
  months: [],
  todo: () => [],
  inputs: { lines: [], months: [], todo: [] },
};

// Several add-ons' parts as one: the first to name a shop, a line or an order stands.
export const mergeExtras = (all: Extras[]): Extras => ({
  shops: new Map(all.flatMap((e) => [...e.shops]).reverse()),
  where: new Map(all.flatMap((e) => [...e.where]).reverse()),
  names: new Map(all.flatMap((e) => [...(e.names ?? [])]).reverse()),
  months: all.flatMap((e) => e.months),
  todo: (labelOf, titleOf) => all.flatMap((e) => e.todo(labelOf, titleOf)),
  inputs: {
    lines: all.flatMap((e) => e.inputs.lines),
    months: all.flatMap((e) => e.inputs.months),
    todo: all.flatMap((e) => e.inputs.todo),
  },
});

const PERCENT = 100;
const amount = (cents: number | null | undefined): number | null => (cents == null ? null : cents / CENTS);
// A declared value in GEL, as every dry run prints it: under the limit it never reads as the limit.
const gelValue = (a: Amount, line: Line300): number => Number(gelText(a.declared, a.currency, line));
// What a group comes to: its parts as printed, added up, so a reader who adds them gets the same.
// Each is cut to the tetri, so a sum that reaches the limit may add up to just under it.
const groupValue = (group: Amount[], line: Line300): number => {
  const sum = group.reduce((s, a) => s + Math.round(gelValue(a, line) * CENTS), 0) / CENTS;
  return sumReachesLimit(group, line) ? Math.max(sum, line.limitGel) : sum;
};
// VAT and the fee on a value in GEL, in whole GEL: an estimate until the arrival day's rate.
const vatOn = (inGel: number): number => Math.round(inGel * VAT_RATE + REVENUE_FEE_GEL);
const refOf = (p: { forwarder: string; id: number }): string => ledgerId(p.forwarder, p.id);

// What a ledger entry's items are called by.
function calledBy(entry: LedgerEntry | undefined): { name: string | null; others: number } {
  const lines = entry?.lines ?? [];
  const dearest = lines.reduce<(typeof lines)[number] | null>((a, b) => (a && a.paid >= b.paid ? a : b), null);
  return { name: dearest?.title ?? null, others: Math.max(lines.length - 1, 0) };
}
const LAST_DAY = "9999-12-31"; // a parcel whose forwarder gives no day sorts after those with one

// Nearest the user first; a stage unknown here goes last.
const nearness = (stage: string): number => {
  const at = (STAGES as readonly string[]).indexOf(stage);
  return at < 0 ? STAGES.length : STAGES.length - at;
};

// Where a declared parcel stands against the customs line: it pays VAT; it is close enough under
// the line for the arrival day's rate to decide; it reaches or nears the line only together with
// same-store parcels it may share a flight with; or it is under. Once a parcel has landed that
// rate has decided, so nothing is "near": it pays or is under, at the export day's rate.
type LineState = "pays" | "near" | "group" | "under";

function lineState(p: ParcelView, group: Amount[] | null, line: Line300): LineState | null {
  if (p.declared === null) {
    return null;
  }

  const close = (amounts: Amount[]): boolean =>
    sumReachesLimit(amounts, line) || sumGel(amounts, line) >= line.limitGel * (1 - NEAR_LIMIT_MARGIN);
  if (reachesLimit(p.declared, p.currency, line)) {
    return "pays";
  }

  if (p.stage === "arrived" || p.landed) {
    return "under";
  }

  return close([{ declared: p.declared, currency: p.currency }]) ? "near" : group !== null && close(group) ? "group" : "under";
}

const forwarderName = (i: DashboardInput, id: string): string => i.forwarders.find((f) => f.id === id)?.name ?? id;

export function buildDashboard(i: DashboardInput): Datasets {
  const meta = (inputs: string): Dataset["meta"] => [
    { label: "Exported", value: i.at },
    { label: "Inputs", value: inputs },
  ];
  const placeOf = (p: ParcelView): (typeof PLACES)[number] => PLACE[p.stage] ?? "other";
  const listed = (p: ParcelView): number => {
    const at = i.forwarders.findIndex((f) => f.id === p.forwarder);
    return at < 0 ? i.forwarders.length : at;
  };
  const today = tbilisiDay(i.at);
  const flying = lanes(i.parcels, today, i.landings);
  const flightOf = (p: ParcelView): number => (inAir(p) ? flying.findIndex((l) => l.key === laneKey(p)) : flying.length);
  // As the page groups them: by place; in the air as the flights go, the next to land first; elsewhere
  // one forwarder's run after another, the longest in its stage first.
  const live = i.parcels
    .filter((p) => p.stage !== "delivered")
    .sort(
      (a, b) =>
        PLACES.indexOf(placeOf(a)) - PLACES.indexOf(placeOf(b)) ||
        flightOf(a) - flightOf(b) ||
        listed(a) - listed(b) ||
        nearness(a.stage) - nearness(b.stage) ||
        (a.since ?? LAST_DAY).localeCompare(b.since ?? LAST_DAY) ||
        a.id - b.id,
    );
  const entryOf = (p: ParcelView): LedgerEntry | undefined => i.ledger.get(refOf(p));
  const laneOf = new Map(flying.map((l) => [l.key, l]));
  // "MoMA …2075": the shop as an add-on names it, else its host.
  const shopName = (host: string): string | undefined => i.extras.shops.get(host);
  const label = (p: ParcelView): string => parcelLabel(p, shopName);
  const labelOf = new Map(live.map((p) => [refOf(p), label(p)]));
  const waiting = todo(i, live, labelOf);
  // Rows are most urgent first, so a parcel's first row is the one its mark is.
  const markOfParcel = (ref: string): Mark | null => waiting.find((r) => r.ref === ref)?.mark ?? null;

  // The parcels in one lane, where a day tells its flight from others.
  const aboardWith = (p: ParcelView): ParcelView[] =>
    inAir(p) && (p.since || p.eta) ? live.filter((x) => inAir(x) && laneKey(x) === laneKey(p)) : [];
  const vatReaching = (inGel: number): number => vatOn(Math.max(inGel, i.line.limitGel));
  const parcels = live.map((p) => {
    // Same-store parcels customs could sum with this one: declared, not all kept on separate flights,
    // and on a flight it may take (flightGroups), or, once it flies, in its lane. Of several flights,
    // the fullest.
    const self = neighboursOf([p])[0]!;
    const othersOn = (g: ParcelView[]) =>
      p.declared === null
        ? []
        : neighboursOf(g).filter((n) => n.id !== p.id && n.declared !== null && shopBrand(n.shop) === shopBrand(shopHost(p.shop)));
    const gelOf = (ns: (typeof self)[]): number =>
      sumGel(
        ns.map((n) => ({ declared: n.declared!, currency: n.currency })),
        i.line,
      );
    const others = (isWaiting(p) ? flightGroups(p, live.filter(isWaiting)) : [aboardWith(p)])
      .map(othersOn)
      .reduce((a, b) => (gelOf(b) > gelOf(a) ? b : a));
    const grouped = others.length > 0 && [self, ...others].some((n) => !n.splitFlights);
    // The group's amounts, each in its own currency: customs sums them in GEL.
    const group = grouped ? [self, ...others].map((n) => ({ declared: n.declared!, currency: n.currency })) : null;
    const state = lineState(p, group, i.line);
    const declaredGel = p.declared === null ? null : gelValue({ declared: p.declared, currency: p.currency }, i.line);
    const groupGel = group === null ? null : groupValue(group, i.line);
    const lane = inAir(p) ? laneOf.get(laneKey(p)) : undefined;
    const touchedDown = p.stage === "transit" && p.landed ? p.landed : null;

    return {
      ref: refOf(p),
      forwarder: forwarderName(i, p.forwarder),
      parcel: p.id,
      label: labelOf.get(refOf(p))!,
      stage: p.stage,
      place: placeOf(p),
      // One that has landed is in Tbilisi, though its forwarder still has it on its way.
      station: touchedDown ? "tbilisi" : (STATION[p.stage] ?? "other"),
      ...calledBy(entryOf(p)),
      shop: parcelShop(p, shopName),
      since: p.stage === "arrived" && p.since && p.since > today ? null : p.since,
      currency: CURRENCY_SYMBOL[p.currency],
      declaredGel,
      lineState: state,
      vatGel: state === "pays" ? vatOn(declaredGel!) : null,
      // What it would pay if it reached the line, alone or with its group: the line's VAT at the
      // least. The fee is counted once, since what customs takes for a group has not been seen.
      vatIf: state === "near" ? vatReaching(declaredGel!) : state === "group" ? vatReaching(groupGel!) : null,
      groupGel,
      // The same for its group's sum, where that is at or near the line: a parcel near it by itself
      // has a `vatIf` of its own, which is not the sum's.
      groupVat: groupGel !== null && state !== "under" ? vatReaching(groupGel) : null,
      // Every parcel summed with it and itself, by ledger id: two parcels may each be summed with
      // others the other is not, so a group is its members and no number.
      group: grouped
        ? [p.id, ...others.map((n) => n.id)]
            .toSorted((a, b) => a - b)
            .map((id) => ledgerId(p.forwarder, id))
            .join(" ")
        : null,
      groupWith: grouped ? others.map((n) => labelOf.get(ledgerId(p.forwarder, n.id))).join(", ") : null,
      freightPaid: p.freightPaid === true,
      heldAtCustoms: p.heldAtCustoms,
      notDeclared: p.notDeclared,
      inLedger: entryOf(p) !== undefined,
      lane: inAir(p) ? laneKey(p) : null, // the timeline's lane it is in: the lane unfolds onto its parcels
      hue: listed(p), // its forwarder's place in the profile, as its lane's
      // When it lands, as its lane says: the window's two ends, and how the day stands against today.
      // One that has landed and is not handed over yet is in no lane: both ends are the day it landed.
      landsFrom: lane?.earliest ?? touchedDown,
      landsBy: lane?.expected ?? touchedDown,
      lastDayOnly: lane ? lastDayOnly(lane, today) : false,
      ahead: p.since !== null && p.since > today, // its `since` is still to come
      arrival: lane?.state ?? (touchedDown ? LANDED : null),
      arrivalDays: lane?.days ?? null,
      mark: markOfParcel(refOf(p)),
    };
  });

  const { where } = i.extras;
  const lines = live.flatMap((p) =>
    (entryOf(p)?.lines ?? []).map((l, n) => ({
      id: `${refOf(p)}/${n + 1}`,
      ref: refOf(p),
      title: l.title,
      qty: l.qty,
      paid: amount(l.paid),
      currency: CURRENCY_SYMBOL[entryOf(p)!.currency], // the order's own: the parcel's is another where its forwarder's could not be read
      month: where.get(l.key)?.month ?? null,
      state: where.get(l.key)?.state ?? null,
    })),
  );

  const currencies = [...new Set(live.map((p) => p.currency))];

  return {
    parcels: { rows: parcels, meta: meta("the forwarders' parcel lists and customs limit, the ledger") },
    lines: { rows: lines, meta: meta(["the ledger", ...i.extras.inputs.lines].join(", ")) },
    months: { rows: i.extras.months, meta: meta(i.extras.inputs.months.join(", ") || "no add-on") },
    todo: {
      rows: waiting,
      meta: meta(["the forwarders' parcel lists, the ledger, the last mail search", ...i.extras.inputs.todo].join(", ")),
    },
    // What the page states beside its numbers, so none of it is typed into the page.
    limits: {
      rows: [
        {
          line: i.line.limitGel,
          vatPercent: Math.round(VAT_RATE * PERCENT),
          feeGel: REVENUE_FEE_GEL,
          nearPercent: Math.round(NEAR_LIMIT_MARGIN * PERCENT),
          exportedAt: i.at,
          staleHours: STALE_HOURS,
          budget: i.extras.inputs.months.length > 0,
          schema: SCHEMA,
        },
      ],
      meta: meta("the forwarders' customs limit"),
    },
    rates: {
      rows: currencies.map((c) => ({ currency: CURRENCY_SYMBOL[c], rate: rateOf(i.line, c) })),
      meta: meta("the forwarders' rates (NBG's)"),
    },
    flights: {
      rows: flightRows(i, flying, listed),
      meta: meta(
        "the forwarders' parcel lists, delivered parcels included, and the landed flights a forwarder lists apart from its parcels",
      ),
    },
  };
}

// Whether only the last of the days a flight may land on can still be said: the first has passed,
// or its forwarder has no record.
const lastDayOnly = ({ state, earliest, expected }: Pick<Lane, "state" | "earliest" | "expected">, today: string): boolean =>
  state === "due" || (earliest !== null && (earliest < today || earliest === expected));

// The timeline's lanes, a row per flight. The forwarder is shown by name and coloured by its place
// in the profile (`hue`); `today` is the export's day in Tbilisi, so the page computes no day.
function flightRows(i: DashboardInput, flying: Lane[], listed: (p: ParcelView) => number): Row[] {
  const today = tbilisiDay(i.at);
  const hue = (id: string): number => listed({ forwarder: id } as ParcelView);
  return flying.map(({ key, origin, ...l }) => ({
    lane: key,
    ...l,
    lastDayOnly: lastDayOnly(l, today),
    forwarder: forwarderName(i, l.forwarder),
    hue: hue(l.forwarder),
    // The origin a record rests on, as a word: "DELAWARE" as the forwarder lists it reads "Delaware".
    recordFrom: l.basis !== null && origin ? placeName(origin) : null,
    today,
  }));
}

// A place's name written all in capitals, as a word; any other is as given.
const placeName = (name: string): string =>
  name === name.toUpperCase() && name !== name.toLowerCase()
    ? name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, gap: string, letter: string) => gap + letter.toUpperCase())
    : name;

// One row per thing that waits, by whose move it is (TIER) and within a tier most urgent first:
// what status raises (the parcels' items, live parcels the ledger lacks, order mail with no
// parcel, shipped or not), an add-on's open records, its questions and the notes it says must be
// acted on, its plan when that has changes to write, and a mail search too old to speak for.
// A row is a label (the parcel or order) and what is true of it. A status hint (a command) and a
// mail subject never reach the page; an add-on's note is shown as the add-on words it, less its backticks.
function todo(i: DashboardInput, live: ParcelView[], labelOf: Map<string, string>): ListedRow[] {
  const rows: ListedRow[] = [];
  const row = (
    kind: TodoKind,
    label: string | null,
    text: string,
    detail: string | null = text,
    ref: string | null = null,
    order: OrderFacts = NO_ORDER,
  ): void => {
    rows.push({ kind, tier: TIER[kind], label, text, detail, mark: markOf(kind), ref, ...order });
  };

  const now = Date.parse(i.at);
  const name = (v: ParcelView): string => labelOf.get(refOf(v))!;
  // An order's number and its sender's name are a stranger's words: one that holds a secret is shown
  // without it, where a refused export would let one mail stop the page (leaksIn).
  const isClean = (text: string): boolean => !secretsIn(text, i.secrets ?? []).length;
  const nameless = (name: string): string => [name, name.replace(/ #.*$/, ""), "an order"].find(isClean)!;
  const clean = (text: string | null): string | null => (text !== null && isClean(text) ? text : null);
  const factsOf = (u: UnfiledOrder, last: string | null): OrderFacts => {
    const site = orderShop(u);
    const shop = [...i.extras.shops].find(([host]) => siteOf(host) === site)?.[1] ?? site;
    const added = [...(i.extras.names ?? [])].find(([order]) => isOrderAt(u, ...(order.split(" #") as [string, string])))?.[1];
    const sayAs = (text: string | null | undefined): string | null => clean(prose(text ?? "", Infinity) || null);
    const theirs = sayAs(added?.name);
    return {
      shop: clean(shop),
      order: clean(u.order.split(" #")[1]!),
      last,
      name: theirs ?? sayAs(u.name),
      others: theirs === null ? 0 : added!.others,
    };
  };
  const facts = new Map<Item, OrderFacts>();
  const unfiled = shownOrders((i.mail?.unfiled ?? []).filter(stillUnfiled(i.ledger, i.dismissed))).map((u) => {
    const said = unfiledItem(u);
    const item = { ...said, name: nameless(said.name!) };
    facts.set(item, factsOf(u, item.since));
    return item;
  });
  // What customs asks is its forwarder's words: one that holds a secret, as it would be shown, is left out for the same reason.
  const sayable = (ask: string): string => (isClean(plain(ask, Infinity)) ? ask : UNSAID_ASK);
  const unsaid = (v: ParcelView): ParcelView =>
    v.customsAsks ? { ...v, customsAsks: { ...v.customsAsks, what: v.customsAsks.what.map(sayable) } } : v;
  // Three things status files under a kind whose verb would not be true of them here: a customs page
  // that could not be read holds no parcel, a value that could not be read is of one declared, and
  // a parcel its forwarder gave a new number has its order on record, under the old one.
  const kindOf = (item: Item): TodoKind =>
    item.kind === "customs" && !item.text.startsWith(HELD_AT_CUSTOMS)
      ? "customs-unread"
      : item.kind === "declare" && item.text !== NOT_DECLARED
        ? "check"
        : item.kind === "ledger-gap" && item.was
          ? "renumbered"
          : (item.kind as TodoKind);
  const isUnread = (item: Item): number => Number(kindOf(item) !== item.kind && kindOf(item) !== "renumbered");
  // What a status item leaves to say once its verb is said: nothing, a day, or all of it.
  const detail = (item: Item): string | null => {
    const kind = kindOf(item);
    if (kind === "customs") {
      return item.text.slice(`${HELD_AT_CUSTOMS}: `.length) || null;
    }

    if (kind === "pay-freight" || kind === "declare") {
      return null;
    }

    if (kind === "pick-up") {
      return item.since ? sinceDay(item.since, now) : null;
    }

    if (kind === "unfiled-mail" || kind === "unshipped") {
      return item.since ? mailDay(item.since) : null;
    }

    // The page is read on later days too, so it says the day and leaves out how many have passed.
    if (kind === "stuck") {
      return item.text.replace(/for \d+ days? \((since [^)]+)\)/, "$1");
    }

    if (kind === "renumbered") {
      return `filed as ${forwarderName(i, item.was!.forwarder)} parcel ${item.was!.parcel}`;
    }

    return item.text;
  };
  for (const item of rank([
    ...oneFixEach([
      ...parcelItems(live.map(unsaid), i.recorded ?? new Map(), now, STAGE_AGE_DAYS, name),
      ...ledgerGaps(i.parcels, i.ledger, i.dismissed, name, i.handoffs ?? [], i.ended ?? []),
    ]),
    ...unfiled,
  ]).toSorted((a, b) => isUnread(a) - isUnread(b))) {
    row(
      kindOf(item),
      item.name,
      item.text,
      detail(item),
      item.of ? refOf({ forwarder: item.of.forwarder, id: item.of.parcel }) : null,
      facts.get(item),
    );
  }

  // One its forwarder lists no longer is still called by what the ledger holds of it.
  const called = (forwarder: string, id: number): [string, string] => {
    const ref = ledgerId(forwarder, id);
    return [ref, calledBy(i.ledger.get(ref)).name ?? `${forwarderName(i, forwarder)} parcel ${id}`];
  };
  const refs = new Set(live.map(refOf));
  const calledOf = new Map([
    ...[...i.ledger.values()].map((e) => called(e.forwarder, e.parcel)),
    ...live.map((p) => called(p.forwarder, p.id)),
  ]);
  const titleOf = new Map([...i.ledger.values()].flatMap((e) => e.lines.map((l) => [l.key, l.title] as const)));
  rows.push(
    ...i.extras
      .todo(calledOf, titleOf)
      .map((r) => ({ ...r, detail: r.detail ?? r.text, mark: markOf(r.kind), ref: r.ref && refs.has(r.ref) ? r.ref : null, ...NO_ORDER })),
  );

  const age = i.mail?.at ? now - Date.parse(i.mail.at) : null;
  if (age === null) {
    row("stale", null, "Order mail has never been searched", "never searched yet");
  } else if (age > FRESH_MS) {
    const days = Math.floor(age / DAY_MS);
    row(
      "stale",
      null,
      `Order mail was last searched ${days} day${days === 1 ? "" : "s"} ago`,
      `last searched ${shortDay(tbilisiDay(i.mail!.at!))}`,
    );
  }

  return rows.sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier));
}

// What must not leave the machine: a parcel's full track code, a forwarder's room code, a mailbox's
// login (its address is caught by shape; this is the name before the @).
export type Secret = { kind: "track code" | "room code" | "mailbox login"; value: string };

// Shorter than this, a secret cannot be told from ordinary text (a four-digit code is its own label tail).
const SECRET_MIN = 6;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/i;
const NOT_ALNUM = /[^\p{L}\p{N}]/gu;

// The secrets a text carries, and anything shaped like an email address, each said and none printed
// whole. A secret is compared by its letters and digits alone, so case, spaces and hyphens do not hide it.
function secretsIn(text: string, secrets: Secret[]): string[] {
  const bare = (t: string): string => t.toLowerCase().replace(NOT_ALNUM, "");
  const said = (s: Secret): string =>
    s.kind === "track code" ? `a full track code (…${trackSuffix(bare(s.value)) ?? "?"})` : `a ${s.kind}`;
  const found = secrets.filter((s) => bare(s.value).length >= SECRET_MIN && bare(text).includes(bare(s.value))).map(said);
  return [...new Set([...found, ...(EMAIL.test(text) ? ["an email address"] : [])])];
}

// Every string cell that carries one: "todo row 3 text: a full track code (…2075)". Every column is
// read, so one added later is covered unasked.
export function leaksIn(datasets: Record<string, Dataset>, secrets: Secret[]): string[] {
  return Object.entries(datasets).flatMap(([id, set]) =>
    set.rows.flatMap((row, n) =>
      Object.entries(row).flatMap(([field, v]) => {
        return typeof v === "string" ? secretsIn(v, secrets).map((what) => `${id} row ${n + 1} ${field}: ${what}`) : [];
      }),
    ),
  );
}
