// sheet-sync.ts — what the spending sheet should learn from the ledger and the forwarder: Incoming
// records, Planner key backfills, and questions for the user. Pure; the rules are
// docs/DESIGN.md § The spending sheet and reference/sheet-contract.md, the sheet's contract spending-planner's CLAUDE.md
// § Order Import (an update fills blanks only and never moves a state back).

import { ledgerId, type LedgerEntry, type LedgerLine } from "../../amanati/scripts/ledger.ts";
import type { ParcelView } from "../../amanati/scripts/parcel.ts";
import { CURRENCY_SYMBOL, formatMinor } from "../../amanati/scripts/money.ts";
import { DAY_MS, monthSerial, tbilisiMonth } from "../../amanati/scripts/calendar.ts";
import { hasWordRun, parseKey, shopBrand } from "../../amanati/scripts/order.ts";
import { SUFFIX_DIGITS, trackSuffix } from "../../amanati/scripts/track.ts";
import { SHIPPED_TYPES, TYPE_BOOK, TYPE_IMPORT, type Block, type IncomingFields, type IncomingRecord, type Planner, type PlannerRow } from "./sheet-model.ts";
import { prose } from "../../amanati/scripts/plain.ts";

export type SyncInput = {
  planner: Planner;
  incoming: IncomingRecord[];
  ledger: Map<string, LedgerEntry>;
  parcels: ParcelView[];
  placeholders: string[];
  bookCategories: Map<string, ReadonlySet<number>>; // by forwarder: the categories typed 📖
  shortLists: ReadonlySet<string>; // forwarders whose list drops old parcels: one missing from it was handed over, not lost
  lanes: ReadonlyMap<string, Lane | null>; // by forwarder: the sheet's lane for its parcels, null where the profile names none
};

// A forwarder's lane as the sheet's Lanes list spells it ("USA2Georgia 🇺🇸"), or one per origin as
// its list names them ({ gb: "CAMEX 🇬🇧" }). The sheet reads a blank lane by currency, $ as Boxette.
export type Lane = string | Readonly<Record<string, string>>;

const NO_BOOKS: ReadonlySet<number> = new Set();

// An Incoming record to stage: an update of `row`, or an insert (row null).
export type SyncRecord = { forwarder: string; parcel: number; row: PlannerRow | null; fields: Partial<IncomingFields> };

// A backfill is two writes, together or not at all: the key into Planner!P<row>, then `record`.
// `sums`: the row is priced at the whole order, and the key stands for that many of its lines.
export type Backfill = { forwarder: string; parcel: number; row: PlannerRow; title: string; key: string; record: Partial<IncomingFields>; sums?: number };

// What sheet sync says beside its changes. "act": something must be done before the sheet is right
// (every question; a pending, errored, doubled or stray key; a parcel gone from its forwarder; a malformed
// ledger key). "info": true, but nothing to do (an unknown weight, a rounded price, a line filed
// before categories, a proposed tag label, a deleted row not re-added).
export type Note = { level: "act" | "info"; forwarder?: string; parcel?: number; key?: string; text: string };

export type SyncPlan = { records: SyncRecord[]; backfills: Backfill[]; questions: Note[]; warnings: Note[] };

const STATES = ["", "💰", "📦", "✅"];
const PAID = "💰";
const FEES_PAID = "📦";
const DELIVERED = "✅";

const NEAR_MISS = 0.1; // a typed price within 10 % of the paid one is a question, not an insert
const NAME_WORD = /[\p{L}\p{N}]{3,}/gu;
const NOT_WORD = /[^\p{L}\p{N}]/gu;
const MIN_BRAND = 3;
const STOP_WORDS = new Set(["the", "and", "for", "with", "from"]);
const WINDOW_DAYS = 14;
const AMAZON = /^amazon\./; // charged when it ships (reference/sheet-contract.md, `status`), so once its parcel has a track code
const TAG_SUFFIX = new RegExp(`\\s+\\d{${SUFFIX_DIGITS}}$`);

// A ledger line with its key's parts, the sheet's symbol for its currency, and its Planner type
// (null when filed before categories were recorded).
type Line = LedgerLine & { order: string; host: string; number: number; currency: string; type: string | null };
type Placed = { line: Line; kind: "row" | "backfill" | "insert"; row?: PlannerRow; block?: Block; sums?: number };
// One parcel between the phases of a plan: its lines placed, its inserts given a month.
type Planned = { e: LedgerEntry; parcel: ParcelView; track: string | null; placed: Placed[]; split: boolean };

const rank = (state: string): number => STATES.indexOf(state);
const serial = monthSerial;
const unitPrice = (l: LedgerLine): number => Math.floor((2 * l.paid + l.qty) / (2 * l.qty)); // half up

// The month of a filing in Tbilisi, where the user budgets it.
const filedMonth = (e: LedgerEntry): { year: number; month: number } => tbilisiMonth(e.at);

function asLine(l: LedgerLine, e: LedgerEntry, books: ReadonlySet<number>): Line | null {
  const k = parseKey(l.key);
  const type = l.categoryId === undefined ? null : books.has(l.categoryId) ? TYPE_BOOK : TYPE_IMPORT;
  return k ? { ...l, order: k.order, host: k.host, number: k.line, currency: CURRENCY_SYMBOL[e.currency], type } : null;
}

type Spot = { row: PlannerRow; block: Block };
type Candidate = Spot & { fit: Fit; score: number };

// The sheet and the ledger, indexed once per plan.
type SheetIndex = {
  blocks: Block[];
  keyed: Map<string, Spot>;
  rowsOfKey: Map<string, number[]>;
  stray: Map<string, number>;
  open: Map<string, IncomingRecord>; // the first unapplied record per key
  applied: Set<string>;
  goneOrders: Set<string>; // orders with an applied key whose row is gone and no key left on Planner
  incoming: IncomingRecord[];
  shopTags: Map<string, string>; // the label the user's tags give each shop, without a track suffix
  parcelsOfOrder: Map<string, Set<string>>; // by order, the ledger ids of the parcels holding its lines
  keyless: Spot[]; // rows a filed line may be: shipped types, no key, not a placeholder (a line also needs its currency)
  books: Map<string, ReadonlySet<number>>; // each forwarder's book categories
  shortLists: ReadonlySet<string>;
  lanes: ReadonlyMap<string, Lane | null>;
  entries: LedgerEntry[];
  doubled: Map<string, Holder[]>; // by order: the listed parcels sharing one of its line keys, a double filing
};

// The plan being written: its changes, and the notes beside them.
class Out {
  readonly plan: SyncPlan = { records: [], backfills: [], questions: [], warnings: [] };

  // The forwarder of the entry being planned: every note, record and key carries it.
  forwarder = "";

  // Orders whose double filing is already noted, and forwarders whose missing lane is: each said once.
  readonly noted = new Set<string>();

  ask(parcel: number, key: string | undefined, text: string): void {
    this.plan.questions.push({ ...note("act", parcel, key, text), forwarder: this.forwarder });
  }

  act(parcel: number, key: string | undefined, text: string, forwarder = this.forwarder): void {
    this.plan.warnings.push({ ...note("act", parcel, key, text), forwarder });
  }

  info(parcel: number, key: string | undefined, text: string): void {
    this.plan.warnings.push({ ...note("info", parcel, key, text), forwarder: this.forwarder });
  }

  warn(n: Note): void {
    this.plan.warnings.push({ ...n, forwarder: this.forwarder });
  }
}

// Every note passes here: titles and cell text in it are outside text, so it is made prose.
const NOTE_MAX = 400;
const note = (level: Note["level"], parcel: number, key: string | undefined, text: string): Note => ({ level, parcel, ...(key ? { key } : {}), text: prose(text, NOTE_MAX) });

// Which line is awarded each keyless row. Placing parcels one after another lets ledger order
// decide; so the plan is found in rounds instead. In each round every line not yet awarded a row
// proposes the row it would take among the rows no one has won; a row goes to its one best proposer
// (the higher name score; a name over a price alone). Two orders' lines best at the same score win
// nothing and are asked about (ruled 17-11-2026); lines of one order take it in ledger order, as
// either key gives the same money. Rounds of names come first, so a price alone never takes a row a
// name would claim later. Awards only grow, so the rounds end; the last placement keys awards only.
type Stage = "name" | "price" | "final";
type Award = { spot: Spot; sums?: number };
type Proposal = { line: string; spot: Spot; score: number; sums?: number };

class Awards {
  stage: Stage = "name";
  private readonly won = new Map<number, string>();
  private readonly byLine = new Map<string, Award>();
  private proposals: Proposal[] = [];

  free(row: number, line: string): boolean {
    const winner = this.won.get(row);
    return winner === undefined || winner === line;
  }

  of(line: string): Award | undefined {
    return this.byLine.get(line);
  }

  propose(p: Proposal): void {
    if (this.stage !== "final" && (p.score > 0 || this.stage === "price")) {
      this.proposals.push(p);
    }
  }

  // Awards this round's rows; true when any row was won.
  settle(): boolean {
    const rows = new Map<number, Proposal[]>();
    for (const p of this.proposals) {
      rows.set(p.spot.row.row, [...(rows.get(p.spot.row.row) ?? []), p]);
    }

    this.proposals = [];
    let any = false;
    for (const [row, ps] of rows) {
      const top = Math.max(...ps.map((p) => p.score));
      const best = ps.filter((p) => p.score === top);
      if (new Set(best.map((p) => orderOf(p.line))).size === 1) {
        this.won.set(row, best[0].line);
        this.byLine.set(best[0].line, { spot: best[0].spot, ...(best[0].sums ? { sums: best[0].sums } : {}) });
        any = true;
      }
    }

    return any;
  }
}

export function planSync(input: SyncInput): SyncPlan {
  const ix = indexSheet(input);
  const awards = new Awards();
  for (const stage of ["name", "price"] as const) {
    awards.stage = stage;
    do {
      placeAll(input, ix, awards);
    } while (awards.settle());
  }

  awards.stage = "final";
  return stage(placeAll(input, ix, awards), ix);
}

type Placement = { planned: Planned[]; out: Out };

function placeAll(input: SyncInput, ix: SheetIndex, awards: Awards): Placement {
  const out = new Out();
  const planned = ix.entries.map((e) => placeParcel(e, input.parcels, ix, awards, out)).filter((p): p is Planned => p !== null);
  return { planned, out };
}

// Every parcel is placed before any tag is chosen, so a tag sees the shop's other parcels this plan
// keys or inserts into the month.
function stage({ planned, out }: Placement, ix: SheetIndex): SyncPlan {
  for (const p of planned) {
    out.forwarder = p.e.forwarder;
    const tags = p.split ? new Map<Block, string>() : chooseTags(p, planned, ix, out);
    const lane = laneOf(p, ix.lanes, out);
    for (const x of p.placed) {
      toChange(p.e.parcel, x, desiredState(p.parcel, x.line, p.track), x.block ? tags.get(x.block) ?? "" : "", lane, out);
    }
  }

  return out.plan;
}

// The sheet's lane for a planned parcel, "" when none is known: a forwarder the profile names none
// for (said once), a parcel that names no origin yet, or an origin the forwarder's lanes lack.
function laneOf(p: Planned, lanes: ReadonlyMap<string, Lane | null>, out: Out): string {
  const lane = lanes.get(p.e.forwarder);
  if (lane === null && !out.noted.has(`lane ${p.e.forwarder}`)) {
    out.noted.add(`lane ${p.e.forwarder}`);
    out.act(p.e.parcel, undefined, `[forwarders.${p.e.forwarder}] names no lane: run setup.ts set forwarders.${p.e.forwarder}.lane "<name>", the name as the sheet's Lanes list spells it, then plan again; until then its rows go out with none, which the sheet reads by currency ($ as Boxette)`);
  }

  if (!lane || typeof lane === "string") {
    return lane ?? "";
  }

  const origin = p.parcel.origin ?? "";
  if (!origin) {
    out.info(p.e.parcel, undefined, `parcel ${p.e.parcel} names no origin yet, so its rows go out with no lane and the sheet reads one by their currency; a plan after it arrives sets it`);
    return "";
  }

  if (!Object.hasOwn(lane, origin)) {
    out.act(p.e.parcel, undefined, `parcel ${p.e.parcel} flies from "${origin}", which [forwarders.${p.e.forwarder}] lane names no lane for: run setup.ts set forwarders.${p.e.forwarder}.lane.${origin} "<name>", then plan again; its rows go out with none`);
    return "";
  }

  return lane[origin];
}

function indexSheet(input: SyncInput): SheetIndex {
  const { blocks, stray } = input.planner;
  const placeholders = new Set(input.placeholders.map((p) => p.trim().toLowerCase()));

  const keyed = new Map<string, Spot>();
  const rowsOfKey = new Map<string, number[]>();
  for (const block of blocks) {
    for (const row of block.rows.filter((r) => r.key)) {
      keyed.set(row.key, { row, block });
      rowsOfKey.set(row.key, [...(rowsOfKey.get(row.key) ?? []), row.row]);
    }
  }

  const open = new Map<string, IncomingRecord>();
  const applied = new Set<string>();
  for (const r of input.incoming) {
    if (r.applied) {
      applied.add(r.key);
    } else if (!open.has(r.key)) {
      open.set(r.key, r);
    }
  }

  // A whole-order row deleted by the user (its month cleared at a cutoff) took the order with it.
  const onPlanner = new Set([...keyed.keys()].map(orderOf));
  const goneOrders = new Set([...applied].filter((k) => !keyed.has(k)).map(orderOf).filter((o) => !onPlanner.has(o)));

  const shopTags = shopLabels(input.planner, input.incoming);

  const entries = [...input.ledger.values()];
  const parcelsOfOrder = new Map<string, Set<string>>();
  for (const e of entries) {
    for (const l of e.lines.map((x) => asLine(x, e, NO_BOOKS)).filter((x): x is Line => x !== null)) {
      parcelsOfOrder.set(l.order, (parcelsOfOrder.get(l.order) ?? new Set()).add(ledgerId(e.forwarder, e.parcel)));
    }
  }

  const keyless = blocks.flatMap((block) => block.rows
    .filter((r) => !r.key && r.price !== null && SHIPPED_TYPES.includes(r.type) && !placeholders.has(r.name.toLowerCase()))
    .map((row) => ({ row, block })));

  return {
    blocks, keyed, rowsOfKey, stray: new Map(stray.map((s) => [s.key, s.row])), open, applied, goneOrders, incoming: input.incoming,
    shopTags, parcelsOfOrder, keyless, entries, books: input.bookCategories, shortLists: input.shortLists, lanes: input.lanes, doubled: doubleFilings(entries, input.parcels),
  };
}

const orderOf = (key: string): string => parseKey(key)?.order ?? key;

type Holder = { forwarder: string; parcel: number };

// Orders with a line key on two listed parcels, of one forwarder or two: one box filed twice.
function doubleFilings(entries: LedgerEntry[], parcels: ParcelView[]): Map<string, Holder[]> {
  const holders = new Map<string, Holder[]>();
  for (const e of entries.filter((x) => parcels.some((p) => p.forwarder === x.forwarder && p.id === x.parcel))) {
    for (const l of e.lines) {
      holders.set(l.key, [...(holders.get(l.key) ?? []), { forwarder: e.forwarder, parcel: e.parcel }]);
    }
  }

  const doubled = new Map<string, Holder[]>();
  for (const [key, held] of holders) {
    if (held.length > 1) {
      const order = orderOf(key);
      const all = [...(doubled.get(order) ?? []), ...held];
      doubled.set(order, all.filter((h, i) => all.findIndex((x) => x.forwarder === h.forwarder && x.parcel === h.parcel) === i)
        .sort((a, b) => a.forwarder.localeCompare(b.forwarder) || a.parcel - b.parcel));
    }
  }

  return doubled;
}

// "1, 2 and 3"; each with its forwarder when they differ.
function holderList(held: Holder[]): string {
  const one = new Set(held.map((h) => h.forwarder)).size === 1;
  const names = held.map((h) => (one ? String(h.parcel) : `${h.forwarder} ${h.parcel}`));
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
}

// One parcel: place its lines and settle the month of its inserts; null when its forwarder no
// longer lists it.
function placeParcel(e: LedgerEntry, parcels: ParcelView[], ix: SheetIndex, awards: Awards, out: Out): Planned | null {
  out.forwarder = e.forwarder;
  const parcel = parcels.find((p) => p.forwarder === e.forwarder && p.id === e.parcel);
  if (!parcel) {
    if (ix.shortLists.has(e.forwarder)) {
      return null;
    }

    out.act(e.parcel, undefined, `parcel ${e.parcel} is in the ledger but not in ${e.forwarder}'s list: nothing proposed for it`);
    return null;
  }

  const track = e.trackCode ?? parcel.track;
  let placed = placeEntry(e, parcel, track, ix, awards, out);

  const rowBlocks = [...new Set(placed.filter((p) => p.row).map((p) => p.block!))];
  const split = rowBlocks.length > 1;
  if (split) {
    const rows = placed.filter((p) => p.row).map((p) => p.row!.row).sort((a, b) => a - b);
    out.ask(e.parcel, undefined, `parcel ${e.parcel}'s rows sit in two months (rows ${rows.join(", ")}): move them into one with Spending Plan → Move Item to Month…, then plan again; nothing is inserted for it until then`);
    placed = placed.filter((p) => p.kind !== "insert");
  }

  for (const p of placed.filter((x) => x.kind === "insert" && !x.block)) {
    p.block = insertMonth(e, rowBlocks, ix);
    if (!p.block) {
      out.ask(e.parcel, p.line.key, `${p.line.key} (${p.line.title}): which month is it budgeted in? No month block fits its filing date`);
    }
  }

  return { e, parcel, track, placed, split };
}

// Each line of the entry: its keyed row, a backfill, or an insert. A line a /1 row sums, or one
// pending, errored, doubled, deleted, stray or in question, is left out.
function placeEntry(e: LedgerEntry, parcel: ParcelView, track: string | null, ix: SheetIndex, awards: Awards, out: Out): Placed[] {
  const lines: Line[] = [];
  for (const l of e.lines) {
    const order = orderOf(l.key);
    const twice = ix.doubled.get(order);
    if (twice) {
      if (!out.noted.has(order)) {
        out.noted.add(order);
        const where = new Set(twice.map((h) => h.forwarder)).size === 1 ? `at ${twice[0].forwarder}` : "";
        out.act(twice[0].parcel, undefined, `${order} is filed on parcels ${holderList(twice)}, which share its lines: delete the duplicate${where ? ` ${where}` : ""} (a dry run, then a yes); nothing is planned for the order until then`, twice[0].forwarder);
      }

      continue;
    }

    const line = asLine(l, e, ix.books.get(e.forwarder) ?? NO_BOOKS);
    if (line) {
      lines.push(line);
    } else {
      out.act(e.parcel, undefined, `parcel ${e.parcel}: ledger key "${l.key}" is not "shop #orderId /line"; skipped`);
    }
  }

  // A backfill's `at` is the day it was written, not the order's, so an earlier month is possible.
  const from = serial(filedMonth(e));
  const fitOf = (line: Line, { row, block }: Spot): Fit => {
    if (!awards.free(row.row, line.key) || row.currency !== line.currency || rank(row.state) > rank(reachedState(parcel, line, track))) {
      return "no";
    }

    if (serial(block) < from) {
      return e.event === "backfill" ? "early" : "no";
    }

    return rank(row.state) > rank(PAID) ? "ahead" : "open";
  };
  return [...new Set(lines.map((l) => l.order))].flatMap((order) => placeOrder(e.parcel, lines.filter((l) => l.order === order), fitOf, ix, awards, out));
}

// How a keyless row may be a line's, in the line's currency, unclaimed, no further along than its
// parcel: "open", a planned or paid row from the filing's month on; "ahead", one already past 💰
// (its parcel's own, or another order's settled row); "early", one before the month of a
// backfilled entry. Only an open row is ever keyed by price alone; an early row is no candidate
// unless its name shares a word with the line.
type Fit = "no" | "open" | "ahead" | "early";
type FitOf = (line: Line, spot: Spot) => Fit;

const asked = (fit: Fit, score: number): boolean => fit === "open" || fit === "ahead" || (fit === "early" && score > 0);
const keyable = (fit: Fit, score: number): boolean => fit === "open" || score > 0;

function placeOrder(parcel: number, group: Line[], fitOf: FitOf, ix: SheetIndex, awards: Awards, out: Out): Placed[] {
  const live = group.filter((l) => {
    const blocked = blocker(l, parcel, ix);
    if (blocked) {
      out.warn(blocked);
    }

    return !blocked;
  });

  // How the user planned the order is read from its keyed rows, usable or not: a /1 row whose record
  // is pending still sums the order.
  const withRow = group.filter((l) => ix.keyed.has(l.key));
  const total = group.reduce((s, l) => s + l.paid, 0);
  const order = group[0].order;

  // A lone keyed /1 row says how the user planned the order: priced at the whole order it sums it
  // (ScentShelf's "Samples (SS)"); priced as its own line, the siblings are matched;
  // anything else is asked, since inserting the siblings could count the money twice.
  const first = withRow.length === 1 && withRow[0].number === 1 && group.length > 1 ? withRow[0] : null;
  let sum = false;
  let hold = false;
  if (first) {
    const row = ix.keyed.get(first.key)!.row;
    const own = unitPrice(first);
    const whole = row.price !== null && row.price * row.qty === total && ix.parcelsOfOrder.get(order)?.size === 1;
    const asOwn = row.price !== null && Math.abs(row.price - own) <= own * NEAR_MISS;
    sum = whole;
    hold = !whole && !asOwn;
    if (hold) {
      out.ask(parcel, first.key, `${first.key} (row ${row.row}, ${row.currency}${row.price === null ? "?" : formatMinor(row.price)}): neither its own line (${first.currency}${formatMinor(own)}) nor the whole order (${first.currency}${formatMinor(total)}${ix.parcelsOfOrder.get(order)!.size > 1 ? ", shipped in two parcels" : ""}) — does it stand for the whole order? Its other lines wait until then`);
    }
  }

  // A line's candidate rows, best-named first, then nearest in price.
  const candidates = (l: Line): Candidate[] => {
    const unit = unitPrice(l);
    return ix.keyless
      .map((spot) => ({ ...spot, fit: fitOf(l, spot), score: nameScore(spot.row.name, l.title, l.host) }))
      .filter((c) => c.fit !== "no" && asked(c.fit, c.score) && (l.type === null || c.row.type === l.type) && (
        Math.abs(c.row.price! - unit) <= unit * NEAR_MISS || (group.length > 1 && c.row.price! * c.row.qty === total)))
      .sort((a, b) => b.score - a.score || Math.abs(a.row.price! - unit) - Math.abs(b.row.price! - unit));
  };
  const exactOf = (l: Line, near: Candidate[]): Candidate[] => near.filter(({ row }) => row.price === unitPrice(l) && row.qty === l.qty);

  // No row keyed yet: one row priced at the whole order and named like it is the order's (Gift
  // Fresh's "November Drop"); /1 is keyed onto it and the sum rule holds the other lines from then
  // on. Not when a line has an exact row named like it, nor without /1 here, which the sum rule needs.
  const head = group.find((l) => l.number === 1);
  const won = head && awards.of(head.key);
  if (head && won?.sums) {
    return [{ line: head, kind: "backfill", row: won.spot.row, block: won.spot.block, sums: won.sums }];
  }

  if (!withRow.length && !group.some((l) => awards.of(l.key)) && head && group.length > 1 && live.length === group.length && ix.parcelsOfOrder.get(order)?.size === 1
    && !live.some((l) => exactOf(l, candidates(l)).some((c) => c.score > 0))) {
    const types = new Set(group.map((l) => l.type));
    const type = types.size === 1 ? [...types][0] : null;
    const whole = ix.keyless.filter((spot) => fitOf(head, spot) !== "no" && spot.row.price! * spot.row.qty === total && (type === null || spot.row.type === type)
      && Math.max(...group.map((l) => nameScore(spot.row.name, l.title, l.host))) > 0);
    if (whole.length === 1 && awards.stage !== "final") {
      const score = Math.max(...group.map((l) => nameScore(whole[0].row.name, l.title, l.host)));
      awards.propose({ line: head.key, spot: whole[0], score, sums: group.length });
      return [];
    }

    if (whole.length) {
      const which = whole.map(({ row }) => `row ${row.row} "${row.name}"`).join("; ");
      const ask = whole.length > 1 ? "are each priced at the whole order" : "is priced at the whole order, and another order's line fits it as well";
      out.ask(parcel, head.key, `${order}: ${which} ${ask} (${head.currency}${formatMinor(total)}) — which one stands for it? Its lines wait until one carries ${head.key}`);
      return [];
    }
  }

  const placed: Placed[] = [];
  const sibling = withRow.length ? ix.keyed.get(withRow[0].key)!.block : undefined;
  for (const l of live) {
    const at = ix.keyed.get(l.key);
    if (at) {
      placed.push({ line: l, kind: "row", row: at.row, block: at.block });
      continue;
    }

    if (sum || hold) {
      continue;
    }

    const award = awards.of(l.key);
    if (award) {
      placed.push({ line: l, kind: "backfill", row: award.spot.row, block: award.spot.block });
      continue;
    }

    const unit = unitPrice(l);
    const near = candidates(l);

    // The row: the only candidate when it matches exactly and may be keyed by price, or else the
    // exact match whose name shares the most words with the line, alone at that score.
    const exact = exactOf(l, near);
    const named = exact.filter((c) => c.score > 0);
    const top = named.length && (named.length === 1 || named[0].score > named[1].score) ? named[0] : null;
    const pick = near.length === 1 && exact.length === 1 && keyable(exact[0].fit, exact[0].score) ? exact[0] : top;
    if (pick && awards.stage !== "final") {
      awards.propose({ line: l.key, spot: pick, score: pick.score });
    } else if (near.length) {
      const which = near.map(({ row }) => `row ${row.row} "${row.name}" ${row.currency}${formatMinor(row.price!)} ×${row.qty}`).join("; ");
      out.ask(parcel, l.key, `${l.key} (${l.title}, ${l.currency}${formatMinor(unit)} ×${l.qty}): no row carries its key, but ${which} may be it — key that row, or insert it?`);
    } else {
      placed.push({ line: l, kind: "insert", block: sibling });
    }
  }

  return placed;
}

// How well a row's typed name fits a line: the title's words it shares (three letters or more,
// beside a few fillers), plus one when it carries the shop's name ("Bear Threads Drop" for
// bearthreads.com).
function nameScore(rowName: string, title: string, host: string): number {
  const own = new Set(rowName.toLowerCase().match(NAME_WORD) ?? []);
  const shared = new Set((title.toLowerCase().match(NAME_WORD) ?? []).filter((w) => !STOP_WORDS.has(w) && own.has(w))).size;
  const brand = shopBrand(host).toLowerCase().replace(NOT_WORD, "");
  return shared + (brand.length >= MIN_BRAND && hasWordRun(rowName, brand) ? 1 : 0);
}

// Why a line's key cannot be staged now, or null when it can.
function blocker(l: Line, parcel: number, ix: SheetIndex): Note | null {
  const record = ix.open.get(l.key);
  if (record?.errored) {
    return note("act", parcel, l.key, `${l.key}: Incoming row ${record.row} errored (${record.result}); fix or clear that record, then plan again`);
  }

  if (record?.held) {
    return note("act", parcel, l.key, `${l.key}: Incoming row ${record.row} was held by the last import (${record.result}); fix what it names, then run Import Orders`);
  }

  if (record) {
    return note("act", parcel, l.key, `${l.key}: a record is pending in Incoming row ${record.row}; run Import Orders first`);
  }

  const rows = ix.rowsOfKey.get(l.key) ?? [];
  if (rows.length > 1) {
    return note("act", parcel, l.key, `${l.key}: its key is on Planner rows ${rows.join(" and ")}, which the import refuses; clear all but one`);
  }

  if (ix.stray.has(l.key)) {
    return note("act", parcel, l.key, `${l.key}: its key is on Planner row ${ix.stray.get(l.key)}, outside every month block; move it into a month`);
  }

  if (!ix.keyed.has(l.key) && ix.applied.has(l.key)) {
    return note("info", parcel, l.key, `${l.key}: applied before and no longer on Planner, so deleted by the user; not added again`);
  }

  if (!ix.keyed.has(l.key) && ix.goneOrders.has(l.order)) {
    return note("info", parcel, l.key, `${l.key}: its order's applied row is no longer on Planner, so the order was deleted by the user; not added again`);
  }

  return null;
}

// An insert follows its parcel's rows; else the month of the skill's filings from the same weeks;
// else the month it was filed in.
function insertMonth(e: LedgerEntry, rowBlocks: Block[], ix: SheetIndex): Block | undefined {
  return rowBlocks[0] ?? monthByFilings(e, ix) ?? monthFiled(e, ix.blocks);
}

// The block holding the most keyed rows of parcels filed through the skill within the window of
// this filing; backfills all carry the day they were made, so they are not counted.
function monthByFilings(e: LedgerEntry, ix: SheetIndex): Block | undefined {
  const at = Date.parse(e.at);
  const keys = new Set(ix.entries
    .filter((x) => x.event !== "backfill" && Math.abs(Date.parse(x.at) - at) <= WINDOW_DAYS * DAY_MS)
    .flatMap((x) => x.lines.map((l) => l.key)));

  let best: Block | undefined;
  let bestCount = 0;
  for (const block of ix.blocks) {
    const count = block.rows.filter((r) => keys.has(r.key)).length;
    if (count > bestCount || (count > 0 && count === bestCount && best && serial(block) > serial(best))) {
      best = block;
      bestCount = count;
    }
  }

  return best;
}

function monthFiled(e: LedgerEntry, blocks: Block[]): Block | undefined {
  const m = filedMonth(e);
  return blocks.find((b) => b.year === m.year && b.month === m.month);
}

// A parcel's rows in one block share a tag: one already on them; else the label the user gives the
// shop, with the track code's last digits when another parcel in the block is the shop's or holds
// that label; with no track code to tell them apart, a question. The sheet groups by tag alone.
function chooseTags({ e, placed, track }: Planned, planned: Planned[], ix: SheetIndex, out: Out): Map<Block, string> {
  const tags = new Map<Block, string>();
  const mine = new Set(e.lines.map((l) => l.key));

  for (const block of new Set(placed.filter((p) => p.block).map((p) => p.block!))) {
    const members = placed.filter((p) => p.block === block);
    if (members.length < 2) {
      continue;
    }

    const existing = members.map((p) => p.row?.tag ?? "").find(Boolean);
    if (existing) {
      tags.set(block, existing);
      continue;
    }

    const host = members[0].line.host;
    const label = ix.shopTags.get(host) ?? shopLabel(host);
    if (!ix.shopTags.has(host)) {
      out.info(e.parcel, undefined, `parcel ${e.parcel}: no row of ${host} carries a tag yet; proposed "${label}"`);
    }

    // Rows of other parcels in this block, with tags staged in Incoming counted as theirs (not an
    // errored record's: it never applies), and the lines this plan keys or inserts into it.
    const others = [
      ...block.rows.filter((r) => !mine.has(r.key)).map((r) => ({ key: r.key, tag: r.tag })),
      ...ix.incoming.filter((r) => !r.applied && !r.errored && r.tag && !mine.has(r.key) && blockOfRecord(r, ix) === block),
      ...planned.filter((p) => p.e !== e).flatMap((p) => p.placed.filter((x) => x.block === block).map((x) => ({ key: x.line.key, tag: x.row?.tag ?? "" }))),
    ];
    const taken = (t: string): boolean => others.some((r) => r.tag.toLowerCase() === t.toLowerCase());
    const another = others.some((r) => r.key && parseKey(r.key)?.host === host);
    const suffix = track ? trackSuffix(track) : null;
    const tag = another || taken(label) ? (suffix ? `${label} ${suffix}` : null) : label;

    if (tag === null || taken(tag)) {
      out.ask(e.parcel, undefined, `parcel ${e.parcel}: its rows need a tag of their own, and "${tag ?? label}" is another parcel's in this month${suffix ? "" : " (no track code to tell them apart)"}; name one`);
      continue;
    }

    tags.set(block, tag);
  }

  return tags;
}

// An update's block is its Planner row's; an insert's, the month it names.
function blockOfRecord(r: IncomingRecord, ix: SheetIndex): Block | undefined {
  return ix.keyed.get(r.key)?.block ?? ix.blocks.find((b) => b.year === r.year && b.month === r.month);
}

// How far a parcel's own rows may already be: ✅ once delivered, else the state sync would give it.
function reachedState(parcel: ParcelView, line: Line, track: string | null): string {
  return parcel.stage === "delivered" ? DELIVERED : desiredState(parcel, line, track);
}

// 📦 once the forwarder's fees are paid; else 💰 once charged, which Amazon is only when it ships.
function desiredState(parcel: ParcelView, line: Line, track: string | null): string {
  if (parcel.freightPaid) {
    return FEES_PAID;
  }

  return !AMAZON.test(line.host) || track ? PAID : "";
}

// A placed line as the change it asks for: an insert record, a backfill with its record, or an
// update naming only what moves forward. Every record of a parcel carries its lane where the row's
// differs: the sheet bills a parcel by its lead row's lane and shows #N/A where another row's differs.
function toChange(parcel: number, p: Placed, status: string, tag: string, lane: string, out: Out): void {
  const { line: l } = p;
  if (p.kind === "insert") {
    if (!p.block) {
      return;
    }

    if (l.categoryId === undefined) {
      out.info(parcel, l.key, `${l.key}: no category in the ledger (filed before 17-11-2026), so typed ${TYPE_IMPORT}; correct a book by hand`);
    }

    if (l.paid % l.qty !== 0) {
      out.info(parcel, l.key, `${l.key}: price ${formatMinor(l.paid)} ÷ ${l.qty} rounded half up to ${formatMinor(unitPrice(l))}`);
    }

    out.info(parcel, l.key, `${l.key}: weight unknown, left blank; its freight (K) counts once one is typed`);
    out.plan.records.push({ forwarder: out.forwarder, parcel, row: null, fields: filled({
      key: l.key, name: l.title, price: formatMinor(unitPrice(l)), currency: l.currency, type: l.type ?? TYPE_IMPORT, qty: String(l.qty),
      year: String(p.block.year), month: String(p.block.month), status, lane, tag,
    }) });
    return;
  }

  const row = p.row!;
  const newStatus = rank(status) > rank(row.state) ? status : "";
  const newTag = tag && !row.tag ? tag : "";
  const newLane = lane && lane !== row.lane.trim() ? lane : "";
  const fields = filled({ key: l.key, status: newStatus, lane: newLane, tag: newTag });

  if (p.kind === "backfill") {
    out.plan.backfills.push({ forwarder: out.forwarder, parcel, row, title: l.title, key: l.key, record: fields, ...(p.sums ? { sums: p.sums } : {}) });
  } else if (newStatus || newTag || newLane) {
    out.plan.records.push({ forwarder: out.forwarder, parcel, row, fields });
  }
}

// A record's fields without the blank ones: an update names only what changes.
function filled(f: Partial<IncomingFields>): Partial<IncomingFields> {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== "")) as Partial<IncomingFields>;
}

const unsuffix = (tag: string): string => tag.replace(TAG_SUFFIX, "");

// The label the user's tags give each shop's rows, staged ones included, without a track suffix:
// store.moma.org → "MoMA".
export function shopLabels(planner: Planner, incoming: IncomingRecord[]): Map<string, string> {
  const labels = new Map<string, string>();
  const learn = (key: string, tag: string): void => {
    const host = key ? parseKey(key)?.host : undefined;
    if (host && tag && !labels.has(host)) {
      labels.set(host, unsuffix(tag));
    }
  };

  planner.blocks.flatMap((b) => b.rows).forEach((r) => learn(r.key, r.tag));
  incoming.forEach((r) => learn(r.key, r.tag));
  return labels;
}

// The shop's own name from its host, title-cased: "store.moma.org" → "Moma".
function shopLabel(host: string): string {
  const parts = host.split(".");
  const name = parts.length > 1 ? parts[parts.length - 2] : parts[0];
  return name.charAt(0).toUpperCase() + name.slice(1);
}
