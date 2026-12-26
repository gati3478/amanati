// dashboard-data.ts — the parcel dashboard's seven datasets (docs/DECISIONS.md § The dashboard):
// parcels on their way, their ledger lines, parcel money per month (an add-on's), what needs the user,
// the customs line, the rates in use, and the flights in the air; and the check that keeps
// identity out of them. Pure.
// The page only draws: what a row means (where it stands against the line, its rank in the list)
// is decided here.

import {
  gel,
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
import { flightGroups, neighboursOf, STAGES, UNSAID_ASK, type Landing, type ParcelView } from "../core/parcel.ts";
import { DAY_MS, sinceDay, tbilisiDay } from "../core/calendar.ts";
import { inAir, laneKey, lanes, type Lane } from "./flights.ts";
import { stillUnfiled } from "../mail/mail-orders.ts";
import type { StoredMail } from "../mail/mail-waiting.ts";
import { CENTS, CURRENCY_SYMBOL } from "../core/money.ts";
import { plain } from "../core/plain.ts";
import { shopBrand, shopHost } from "../core/shop.ts";
import { trackSuffix } from "../core/track.ts";
import {
  FRESH_MS,
  HELD_AT_CUSTOMS,
  ITEM_KINDS,
  ledgerGaps,
  mailDay,
  NOT_DECLARED,
  oneFixEach,
  parcelItems,
  parcelLabel,
  rank,
  STAGE_AGE_DAYS,
  unfiledItems,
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
  "pay-freight": "you",
  "pick-up": "you",
  stuck: "you",
  answer: "you",
  check: "you",
  declare: "yes",
  "ledger-gap": "yes",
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
export const SCHEMA = 3;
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
  secrets?: Secret[]; // what no order's name may carry onto the page; none when left out
  landings?: Landing[]; // the landings sources gave apart from their parcels (ParcelSource.landings); none when left out
  extras: Extras;
  at: string;
};

export type TodoRow = { kind: TodoKind; tier: Tier; label: string | null; text: string };
// A row as exported. `text` is the whole of it, which a page older than SCHEMA 2 prints; `detail`
// is what is left once the kind's verb and the label are said; `ref` is the parcel it is about.
type ListedRow = TodoRow & { detail: string | null; mark: Mark; ref: string | null };

// What an add-on adds to the page (addon.ts); NO_EXTRAS is the page without one.
export type Extras = {
  shops: Map<string, string>; // a shop's host → the name to show for it, in place of the host
  where: Map<string, { month: string; state: string }>; // a ledger line's key → where it is budgeted
  months: { month: string; imports: number; vat: number; freight: number; total: number; owed: number | null }[]; // parcel money by month, from the export's month on
  todo(labelOf: Map<string, string>): TodoRow[]; // its rows, after the forwarders' own; `labelOf`: a parcel's label by its ledger id
  inputs: { lines: string[]; months: string[]; todo: string[] }; // what each dataset read through it, said under the dataset
};
export const NO_EXTRAS: Extras = {
  shops: new Map(),
  where: new Map(),
  months: [],
  todo: () => [],
  inputs: { lines: [], months: [], todo: [] },
};

// Several add-ons' parts as one: the first to name a shop or a line stands.
export const mergeExtras = (all: Extras[]): Extras => ({
  shops: new Map(all.flatMap((e) => [...e.shops]).reverse()),
  where: new Map(all.flatMap((e) => [...e.where]).reverse()),
  months: all.flatMap((e) => e.months),
  todo: (labelOf) => all.flatMap((e) => e.todo(labelOf)),
  inputs: {
    lines: all.flatMap((e) => e.inputs.lines),
    months: all.flatMap((e) => e.inputs.months),
    todo: all.flatMap((e) => e.inputs.todo),
  },
});

const PERCENT = 100;
const amount = (cents: number | null | undefined): number | null => (cents == null ? null : cents / CENTS);
const round2 = (x: number): number => Math.round(x * CENTS) / CENTS;
const refOf = (p: { forwarder: string; id: number }): string => ledgerId(p.forwarder, p.id);
const LAST_DAY = "9999-12-31"; // a parcel whose forwarder gives no day sorts after those with one

// Nearest the user first; a stage unknown here goes last.
const nearness = (stage: string): number => {
  const at = (STAGES as readonly string[]).indexOf(stage);
  return at < 0 ? STAGES.length : STAGES.length - at;
};

// Where a declared parcel stands against the customs line: it pays VAT; it is close enough under
// the line for the arrival day's rate to decide; it reaches or nears the line only together with
// same-store parcels it may share a flight with; or it is under. Once a parcel has arrived that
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

  if (p.stage === "arrived") {
    return "under";
  }

  return close([{ declared: p.declared, currency: p.currency }]) ? "near" : group !== null && close(group) ? "group" : "under";
}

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
  // As the page groups them: by place, one forwarder's run after another, the longest in its stage first.
  const live = i.parcels
    .filter((p) => p.stage !== "delivered")
    .sort(
      (a, b) =>
        PLACES.indexOf(placeOf(a)) - PLACES.indexOf(placeOf(b)) ||
        listed(a) - listed(b) ||
        nearness(a.stage) - nearness(b.stage) ||
        (a.since ?? LAST_DAY).localeCompare(b.since ?? LAST_DAY) ||
        a.id - b.id,
    );
  const entryOf = (p: ParcelView): LedgerEntry | undefined => i.ledger.get(refOf(p));
  const today = tbilisiDay(i.at);
  const flying = lanes(i.parcels, today, i.landings);
  const laneOf = new Map(flying.map((l) => [l.key, l]));
  // "MoMA …2075": the shop as an add-on names it, else its host.
  const label = (p: ParcelView): string => parcelLabel(p, (host) => i.extras.shops.get(host));
  const labelOf = new Map(live.map((p) => [refOf(p), label(p)]));
  const waiting = todo(i, live, labelOf);
  // Rows are most urgent first, so a parcel's first row is the one its mark is.
  const markOfParcel = (ref: string): Mark | null => waiting.find((r) => r.ref === ref)?.mark ?? null;

  const parcels = live.map((p) => {
    // Same-store parcels customs could sum with this one: on a flight it may take (flightGroups),
    // waiting, declared, and not all kept on separate flights. Of several flights, the fullest.
    const self = neighboursOf([p])[0]!;
    const othersOn = (g: ParcelView[]) =>
      self.waiting && p.declared !== null
        ? neighboursOf(g).filter(
            (n) => n.id !== p.id && n.waiting && n.declared !== null && shopBrand(n.shop) === shopBrand(shopHost(p.shop)),
          )
        : [];
    const gelOf = (ns: (typeof self)[]): number =>
      sumGel(
        ns.map((n) => ({ declared: n.declared!, currency: n.currency })),
        i.line,
      );
    const others = flightGroups(p, live)
      .map(othersOn)
      .reduce((a, b) => (gelOf(b) > gelOf(a) ? b : a));
    const grouped = others.length > 0 && [self, ...others].some((n) => !n.splitFlights);
    // The group's amounts, each in its own currency: customs sums them in GEL.
    const group = grouped ? [self, ...others].map((n) => ({ declared: n.declared!, currency: n.currency })) : null;
    const state = lineState(p, group, i.line);
    // A value under the line never prints as the line: it is cut to the cent, not rounded up to it.
    const inGel = p.declared === null ? null : gel(p.declared, p.currency, i.line);
    const declaredGel = inGel === null ? null : state === "pays" ? round2(inGel) : Math.floor(inGel * CENTS) / CENTS;
    const lane = inAir(p) ? laneOf.get(laneKey(p)) : undefined;
    const touchedDown = p.stage === "transit" && p.landed ? p.landed : null;

    return {
      ref: refOf(p),
      forwarder: i.forwarders.find((f) => f.id === p.forwarder)?.name ?? p.forwarder,
      parcel: p.id,
      label: labelOf.get(refOf(p))!,
      stage: p.stage,
      place: placeOf(p),
      since: p.stage === "arrived" && p.since && p.since > today ? null : p.since,
      currency: CURRENCY_SYMBOL[p.currency],
      declaredGel,
      lineState: state,
      // In whole GEL: an estimate until the arrival day's rate.
      vatGel: state === "pays" ? Math.round(declaredGel! * VAT_RATE + REVENUE_FEE_GEL) : null,
      groupGel: group === null ? null : round2(sumGel(group, i.line)),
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

// The timeline's lanes, a row per flight. The forwarder is shown by name and coloured by its place
// in the profile (`hue`); `today` is the export's day in Tbilisi, so the page computes no day.
function flightRows(i: DashboardInput, flying: Lane[], listed: (p: ParcelView) => number): Row[] {
  const today = tbilisiDay(i.at);
  const named = (id: string): string => i.forwarders.find((f) => f.id === id)?.name ?? id;
  const hue = (id: string): number => listed({ forwarder: id } as ParcelView);
  return flying.map(({ key, origin, ...l }) => ({
    lane: key,
    ...l,
    forwarder: named(l.forwarder),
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
  const row = (kind: TodoKind, label: string | null, text: string, detail: string | null = text, ref: string | null = null): void => {
    rows.push({ kind, tier: TIER[kind], label, text, detail, mark: markOf(kind), ref });
  };

  const now = Date.parse(i.at);
  const name = (v: ParcelView): string => labelOf.get(refOf(v))!;
  // An order's number and its sender's name are a stranger's words: one that holds a secret is shown
  // without it, where a refused export would let one mail stop the page (leaksIn).
  const nameless = (name: string): string =>
    [name, name.replace(/ #.*$/, ""), "an order"].find((n) => !secretsIn(n, i.secrets ?? []).length)!;
  const unfiled = unfiledItems(i.mail ?? undefined, stillUnfiled(i.ledger, i.dismissed)).map((item) => ({
    ...item,
    name: nameless(item.name!),
  }));
  // What customs asks is its forwarder's words: one that holds a secret, as it would be shown, is left out for the same reason.
  const sayable = (ask: string): string => (secretsIn(plain(ask, Infinity), i.secrets ?? []).length ? UNSAID_ASK : ask);
  const unsaid = (v: ParcelView): ParcelView =>
    v.customsAsks ? { ...v, customsAsks: { ...v.customsAsks, what: v.customsAsks.what.map(sayable) } } : v;
  // What a status item leaves to say once its verb is said: nothing, a day, or all of it.
  const detail = (item: Item): string | null => {
    const kind = item.kind as TodoKind;
    if (kind === "customs" && item.text.startsWith(HELD_AT_CUSTOMS)) {
      return item.text.slice(`${HELD_AT_CUSTOMS}: `.length) || null;
    }

    if (kind === "pay-freight" || (kind === "declare" && item.text === NOT_DECLARED)) {
      return null;
    }

    if (kind === "pick-up") {
      return item.since ? sinceDay(item.since, now) : null;
    }

    if (kind === "unfiled-mail" || kind === "unshipped") {
      return item.since ? mailDay(item.since) : null;
    }

    return item.text;
  };
  for (const item of rank([
    ...oneFixEach([
      ...parcelItems(live.map(unsaid), i.recorded ?? new Map(), now, STAGE_AGE_DAYS, name),
      ...ledgerGaps(live, i.ledger, i.dismissed, name, i.handoffs ?? []),
    ]),
    ...unfiled,
  ])) {
    row(
      item.kind as TodoKind,
      item.name,
      item.text,
      detail(item),
      item.of ? refOf({ forwarder: item.of.forwarder, id: item.of.parcel }) : null,
    );
  }

  rows.push(...i.extras.todo(labelOf).map((r) => ({ ...r, detail: r.text, mark: markOf(r.kind), ref: null })));

  const age = i.mail?.at ? now - Date.parse(i.mail.at) : null;
  if (age === null) {
    row("stale", null, "Order mail has never been searched");
  } else if (age > FRESH_MS) {
    const days = Math.floor(age / DAY_MS);
    row("stale", null, `Order mail was last searched ${days} day${days === 1 ? "" : "s"} ago`);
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
