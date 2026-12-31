// filing.ts — what every forwarder's filing command does the same way: read a spec, show its lines
// from the invoice to the declaration, record a filed parcel in the ledger (or print the entry
// when the ledger will not take it), and record an order the address gate refused. A command
// helper; `script` is the command's name as its messages are prefixed. An add-on's part of a dry
// run and of a filing (addon.ts) is asked for here, so one yes covers it. `runFiling` is that flow
// whole, for a forwarder that gives its own five parts of it as a `FilingPort`.

import { dirname, resolve } from "node:path";
import { addons, type Filing } from "../addon/addon.ts";
import { die } from "../core/cli.ts";
import { NotFiled } from "../core/errors.ts";
import { declare, type DeclarePolicy, type Line } from "../core/invoice.ts";
import { rewriteDashboard } from "../dashboard/dashboard-write.ts";
import { appendDismissal, appendEntry, readDismissals, readEndedFilings, readHistory, readLedger } from "../ledger/ledger-store.ts";
import { arrivalEntries, ledgerAddRefusal, type Keeps, type LedgerInput, otherSiteWarnings } from "../ledger/ledger-entry.ts";
import { BEFORE_SETUP, ledgerId, type LedgerDraft, type LedgerEntry } from "../ledger/ledger-format.ts";
import { CENTS, formatMinor, type Currency } from "../core/money.ts";
import { isObject, parseKey, parseSpec, type Spec } from "../core/order.ts";
import type { ParcelView } from "../core/parcel.ts";
import type { Profile } from "../core/profile.ts";
import { forwarderOf } from "./forwarder.ts";
import { sourcesFor } from "./parcel-sources.ts";
import { defaultsSaid, type Ruled } from "./rulings.ts";
import { normalizeStored } from "../core/track.ts";

// The number a dry run gives a parcel its forwarder has not numbered yet; real ones start at 1.
export const NEW_PARCEL = 0;

// After a dry run's own lines: what each add-on will do once it is filed. `listed`: a create's
// parcel as its forwarder will list it; null for an update, already listed.
export async function previewAddons(
  profile: Profile,
  spec: string,
  filing: Filing,
  entry: LedgerEntry,
  listed: ParcelView | null,
): Promise<void> {
  for (const a of await addons()) {
    await a.filing.preview(profile, spec, filing, entry, listed);
  }
}

// After a filing: each add-on's part, as the dry run showed it. `listed`: the filed parcel as its
// forwarder lists it, when its list does not show it yet.
export async function filedAddons(
  profile: Profile,
  spec: string,
  filing: Filing,
  entry: LedgerEntry,
  listed: ParcelView | null,
): Promise<void> {
  for (const a of await addons()) {
    await a.filing.filed(profile, spec, filing, entry, listed);
  }
}

// A filing whose parcel the forwarder did not number.
export async function unnumberedAddons(profile: Profile, spec: string): Promise<void> {
  for (const a of await addons()) {
    a.filing.unnumbered(profile, spec);
  }
}

// The time a ledger line carries, read here and nowhere else. A filing's entry and a dismissal are
// stamped to the second; a backfill and an arrival keep their milliseconds. Both are as first
// written: one form for all would change what the ledger holds.
const nowMs = (): string => new Date().toISOString();
export const now = (): string => nowMs().replace(/\.\d{3}Z$/, "Z");

// A relative `invoice` is the spec's neighbour, read against the spec's folder, not the shell's.
export async function readSpec(path: string): Promise<Record<string, unknown>> {
  const text = await Bun.file(path)
    .text()
    .catch((e: Error) => die(`cannot read the spec at ${path}: ${e.message}`));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    die(`spec ${path} is not JSON: ${(e as Error).message}`);
  }

  if (!isObject(parsed)) {
    die(`spec ${path} is not a JSON object`);
  }

  const invoice = parsed.invoice;
  return typeof invoice === "string" && invoice ? { ...parsed, invoice: resolve(dirname(path), invoice) } : parsed;
}

// The approval view's table: every line from the invoice to the declaration. Postage has a
// column only where the profile declares it and the order has some.
export function printLines(lines: Line[]): void {
  const row = (cells: string[]): string =>
    cells.map((c, i) => (i === 0 ? c.padStart(2) : i === 1 ? c.padEnd(28) : c.padStart(9))).join(" ");
  const postage = lines.some((x) => x.shipping > 0);
  console.log(row(["#", "description", "printed", "−disc", "+tax", ...(postage ? ["+ship"] : []), "−credit", "declared"]));
  for (const x of lines) {
    const cells = [
      String(x.index + 1),
      (x.description ?? "").slice(0, 28),
      formatMinor(x.printed),
      formatMinor(x.discount),
      formatMinor(x.tax),
      ...(postage ? [formatMinor(x.shipping)] : []),
      formatMinor(x.credit),
      x.otherParcel ? "(other)" : formatMinor(x.declared),
    ];
    console.log(row(cells));
  }
}

// A create's parcel as its forwarder will list it once filed: expected, declared, nothing billed.
export function expectedView(e: LedgerDraft, id: number): ParcelView {
  return {
    forwarder: e.forwarder,
    id,
    track: e.trackCode,
    shop: parseKey(e.lines[0]?.key ?? "")?.host ?? null,
    stage: "expected",
    declared: e.declared,
    currency: e.currency,
    freightPaid: null,
    heldAtCustoms: false,
    notDeclared: false,
    splitFlights: false,
    readyForPickup: false,
    since: null,
  };
}

// An order's own figures, before any filing: no postage, and gift credit counted in, so no credit
// refuses an order that declares nothing yet. A line's paid price is the same under any policy.
const ORDER_ONLY: DeclarePolicy = { shipping: false, giftCards: true };

// An order as a create of its spec would record it, for an add-on that plans ahead of the filing:
// numbered NEW_PARCEL, its forwarder the one whose warehouse the ship-to address is, each line at
// its paid price, as the filing will record it, and its parcel as that forwarder will list it. Its
// declared figures are the order's own; the filing's come from the profile's policy. Refused once
// the order has shipped: its filing records it then.
export async function orderedEntry(profile: Profile, specPath: string): Promise<{ entry: LedgerEntry; listed: ParcelView }> {
  const spec = parseSpec(await readSpec(specPath));
  if (spec.trackCode) {
    die("the order has shipped (its spec has a trackCode): file it with its forwarder's command");
  }

  if (!spec.shipTo) {
    die("the spec needs shipTo, the address the order ships to as it prints it: its room code says whose warehouse");
  }

  const forwarder = await addressee(profile, spec.shipTo);
  const d = declare(spec, spec.orders[0]!.currency, ORDER_ONLY);
  const draft: LedgerDraft = {
    forwarder,
    trackCode: null,
    currency: spec.orders[0]!.currency,
    declared: d.declaredCents,
    lines: d.lines.map((l) => ({
      key: l.key,
      title: l.title,
      qty: l.qty,
      paid: l.paid,
      declared: l.declared,
      ...(l.categoryId === null ? {} : { categoryId: l.categoryId }),
    })),
  };
  return { entry: { ...draft, at: now(), parcel: NEW_PARCEL, event: "create" }, listed: expectedView(draft, NEW_PARCEL) };
}

// Whose warehouse an address is, by the room code it holds: the profile's codes first, then each
// account's own, read live (Boxette's is never kept in the profile), until one holds it. A forwarder
// without a script is refused: no filing would ever record the order.
async function addressee(profile: Profile, shipTo: string[]): Promise<string> {
  const listed = profile.forwarders.find((f) => forwarderOf(shipTo, [f]));
  if (listed) {
    return profile.scripted.some((s) => s.id === listed.id)
      ? listed.id
      : die(`ships to ${listed.name}'s warehouse, a forwarder without a script: no filing here records it`);
  }

  for (const source of sourcesFor(profile)) {
    if (forwarderOf(shipTo, [{ id: source.forwarder, name: source.forwarder, roomCodes: await source.secrets() }])) {
      return source.forwarder;
    }
  }

  return die(`ships to an address with no forwarder's room code: ${shipTo.join(", ")}`);
}

// An order the address gate refused, recorded once so status stops raising its mail. A local record
// only: nothing is sent.
export function recordNotFiled(profile: Profile, spec: Spec, refused: NotFiled, script: string): void {
  const orders = new Set(spec.orders.map((o) => `${o.shop} #${o.orderId}`));
  // An address naming no forwarder may be a transcription slip: the order stays raised.
  if (refused.forwarder === null) {
    orders.forEach((order) => console.error(`${script}: if it truly ships elsewhere: \`ledger.ts dismiss "${order}" --reason …\``));
    return;
  }

  const known = new Set(readDismissals(profile.ledgerPath).flatMap((d) => ("order" in d ? [d.order] : [])));
  for (const order of orders) {
    if (!known.has(order)) {
      appendDismissal(profile.ledgerPath, { at: now(), event: "not-filed", order, reason: refused.reason });
      console.error(`${script}: recorded ${order} as not filed (${refused.reason}) in ${profile.ledgerPath}`);
    }
  }
}

function readOrStop<T>(read: (path: string) => T, profile: Profile): T {
  try {
    return read(profile.ledgerPath);
  } catch (e) {
    die(`the ledger could not be read, so lines filed before cannot be checked: ${(e as Error).message}`);
  }
}

// The ledger, or the run stops: the checks against filing twice read it.
export const ledgerForChecks = (profile: Profile): ReturnType<typeof readLedger> => readOrStop(readLedger, profile);
// The same, with every entry a parcel was given.
export const historyForChecks = (profile: Profile): ReturnType<typeof readHistory> => readOrStop(readHistory, profile);
// The last filing of each parcel deleted since, the same way.
export const endedForChecks = (profile: Profile): ReturnType<typeof readEndedFilings> => readOrStop(readEndedFilings, profile);

const LEDGER_ADD_STEPS = "save the next line as entry.json, check it with `ledger-add entry.json`, then add --yes";

// The filing has happened by now, so a ledger that cannot take the entry must not fail the run:
// the entry is printed for `ledger-add`. `listCmd` is the command that shows a new parcel's id.
export function record(
  profile: Profile,
  e: Omit<LedgerEntry, "parcel"> & { parcel: number | null },
  script: string,
  listCmd: string,
): void {
  const warn = (msg: string): void => console.error(`${script}: warning: ${msg}`);
  if (e.parcel === null) {
    warn(
      `the new parcel's id is unknown, so the ledger has no entry for it: ${LEDGER_ADD_STEPS}; first replace "parcel": null with the id \`${listCmd}\` shows`,
    );
    printLedgerAddInput(e);
    return;
  }

  try {
    appendEntry(profile.ledgerPath, e as LedgerEntry);
  } catch (err) {
    warn(`could not append to the ledger ${profile.ledgerPath} (${(err as Error).message}): ${LEDGER_ADD_STEPS}`);
    printLedgerAddInput(e);
  }
}

// The entry in ledger-add's own input form, decimals as printed: JSON alone on its line, so the
// line saved as a file is the input.
function printLedgerAddInput(e: { parcel: number | null; lines: LedgerEntry["lines"] }): void {
  const dec = (minor: number | null): number | null => (minor === null ? null : minor / CENTS);
  const lines = e.lines.map((l) => ({
    key: l.key,
    title: l.title,
    qty: l.qty,
    paid: dec(l.paid),
    declared: dec(l.declared),
    categoryId: l.categoryId,
  }));
  console.error(JSON.stringify({ parcel: e.parcel, lines }));
}

// A JSON object from a file the user names (a ledger-add entry).
export async function readEntry(path: string): Promise<Record<string, unknown>> {
  const text = await Bun.file(path)
    .text()
    .catch((e: Error) => die(`cannot read ${path}: ${e.message}`));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    die(`${path} is not JSON: ${(e as Error).message}`);
  }

  return isObject(parsed) ? parsed : die(`${path} is not a JSON object`);
}

// A line the ledger holds on any other parcel is filed already, whatever its forwarder's list
// still shows (a list can drop old parcels). `own` is the parcel being written, as the ledger names it.
// What it does not refuse, it warns of.
export function checkHeldLines(ledger: ReturnType<typeof readLedger>, keys: string[], own: string | null): string[] {
  for (const [id, entry] of ledger) {
    const taken = entry.lines.find((l) => keys.includes(l.key));
    if (taken && id !== own) {
      die(`${taken.key} is already in the ledger on ${id}: one order line is in one parcel`);
    }
  }

  return otherSiteWarnings(ledger, keys, own);
}

// A parcel declared at a forwarder by hand: the order lines it holds, with the forwarder's own
// track code and declared total. Appended only with `yes`. `note` is said under the entry.
// `keeps` is the forwarder's rule of a total it keeps less of than it was sent. `held` is its own
// rule of a line filed already, for one whose live list decides that (Boxette), and answers with its
// warnings; the ledger alone decides where none is given. `p.closed`: the parcel takes no update any more, so what the ledger has
// on it is put right here. `ends` closes the record of the parcel these lines come off, and is
// appended first: a line is never on two parcels.
export async function backfill(
  profile: Profile,
  p: {
    forwarder: string;
    name: string;
    id: number;
    track: string | null;
    declared: number;
    currency: Currency;
    keeps?: Keeps;
    closed?: boolean;
  },
  input: LedgerInput,
  yes: boolean,
  note: string | null = null,
  held: ((keys: string[]) => string[]) | null = null,
  ends: LedgerEntry | null = null,
): Promise<void> {
  const keys = input.lines.map((l) => l.key);
  const ledger = readLedger(profile.ledgerPath);
  const own = ledgerId(p.forwarder, p.id);
  const warnings = held ? held(keys) : checkHeldLines(ledger, keys, own);

  const prior = ledger.get(own);
  const refusal = ledgerAddRefusal(input, prior, p.declared, p.name, p.currency, p.keeps, p.closed);
  if (refusal) {
    die(refusal);
  }

  const entry: LedgerEntry = {
    at: nowMs(),
    forwarder: p.forwarder,
    parcel: p.id,
    // No line is no order on record, as a deleted parcel's last entry says it.
    event: input.lines.length ? "backfill" : "delete",
    trackCode: normalizeStored(p.track),
    currency: p.currency,
    declared: p.declared,
    lines: input.lines,
  };
  console.log(JSON.stringify(entry, null, 1));
  if (note) {
    console.log(note);
  }

  warnings.forEach((w) => console.log(`warning: ${w}`));
  if (prior) {
    const kept = new Set([...keys, ...[...ledger].filter(([id]) => id !== own).flatMap(([, e]) => e.lines.map((l) => l.key))]);
    const left = prior.lines.map((l) => l.key).filter((key) => !kept.has(key));
    console.log(
      `replaces the ${prior.event} of ${prior.at}${left.length ? `, leaving on no parcel ${left.join(", ")}: file that when its own parcel comes, since nothing else asks for it` : ""}`,
    );
  }

  if (!yes) {
    console.log("not appended: run again with --yes once the entry is right");
    return;
  }

  [...(ends ? [ends] : []), entry].forEach((e) => appendEntry(profile.ledgerPath, e));
  console.log(`appended to ${profile.ledgerPath}`);
  await rewriteDashboard(profile);
}

// A parcel its forwarder listed under a new id on arrival (`v`): the lines of its advance id moved
// onto it, the advance closed. Appended only with `yes`.
export async function arrive(profile: Profile, v: ParcelView, advance: number, name: string, yes: boolean): Promise<void> {
  const entries = arrivalEntries(readLedger(profile.ledgerPath), v, advance, nowMs(), name);
  entries.forEach((e) => console.log(JSON.stringify(e, null, 1)));
  if (!yes) {
    console.log("not appended: run again with --yes once the entries are right");
    return;
  }

  // The lines go on first: a failed second append leaves them on both ids, which every filing refuses
  // until one is closed, never on neither.
  entries.forEach((e) => appendEntry(profile.ledgerPath, e));
  console.log(`appended to ${profile.ledgerPath}`);
  await rewriteDashboard(profile);
}

// What a filing's plan tells the runner, whatever else the forwarder's own plan holds.
export type FilingPlan = { warnings: string[]; ledger: LedgerDraft };

// What a send leaves. `id`: the parcel's, null when the forwarder gave none and its list shows
// none. `filed` runs once the ledger has the entry: the forwarder's own steps after its
// declaration (an invoice's upload, a comment) and its "filed" line; it answers whether the
// forwarder's list shows the parcel, and when not, an add-on is given it as it will be listed.
export type Sent = { id: number | null; filed(): Promise<boolean> };

// A forwarder's own five parts of a filing; the runner owns the rest. `facts` only fetches, and
// stops for a parcel or an invoice that is not there; `plan` is pure; `guard` refuses a line filed
// before, by the forwarder's own rule of what that is, and answers with what it only warns of, which
// joins the plan's warnings; `preview` prints the approval view, those warnings in their place; `send` writes, and holds the
// forwarder's own repair of an unclear answer: there is no shared send protocol. `script` prefixes
// its messages, `list` is its command that shows a new parcel's id, and `rulings` its own rulings,
// which a dry run says while they stand at their defaults.
export type FilingPort<F, P extends FilingPlan> = {
  script: string;
  list: string;
  rulings?: Ruled;
  facts(cmd: Filing, id: number | null, spec: Spec, specPath: string): Promise<F>;
  plan(facts: F): P;
  guard(plan: P, facts: F): string[];
  preview(plan: P, facts: F): void | Promise<void>;
  send(plan: P, facts: F, specPath: string): Promise<Sent>;
};

// The add-ons' three moments of a filing, as the runner asks for them; a test gives its own.
export type AddonMoments = { preview: typeof previewAddons; filed: typeof filedAddons; unnumbered: typeof unnumberedAddons };
const ADDON_MOMENTS: AddonMoments = { preview: previewAddons, filed: filedAddons, unnumbered: unnumberedAddons };

// A create or an update through `port`: a dry run unless `yes`. `pos`: the command's positional
// arguments, an update's parcel id first, the spec's path last.
export async function runFiling<F, P extends FilingPlan>(
  profile: Profile,
  port: FilingPort<F, P>,
  cmd: Filing,
  pos: string[],
  yes: boolean,
  addon: AddonMoments = ADDON_MOMENTS,
): Promise<void> {
  const id = cmd === "update" ? Number(pos[0]) : null;
  const specPath = pos[pos.length - 1]!;
  // Read before any sign-in: a mistyped path or a spec that does not add up costs no session.
  const spec = parseSpec(await readSpec(specPath));
  const facts = await port.facts(cmd, id, spec, specPath);
  let plan: P;
  try {
    plan = port.plan(facts);
  } catch (e) {
    if (e instanceof NotFiled && cmd === "create") {
      recordNotFiled(profile, spec, e, port.script);
    }

    throw e;
  }

  plan = { ...plan, warnings: [...plan.warnings, ...port.guard(plan, facts)] };
  const entry = (parcel: number): LedgerEntry => ({ ...plan.ledger, at: now(), parcel, event: cmd });
  if (!yes) {
    const { forwarder } = plan.ledger;
    const onRecord = [...readLedger(profile.ledgerPath).values()].some((e) => e.forwarder === forwarder);
    if (!onRecord) {
      const left = readDismissals(profile.ledgerPath).filter(
        (x) => "parcel" in x && x.forwarder === forwarder && x.reason === BEFORE_SETUP,
      ).length;
      const { name } = profile.forwarders.find((f) => f.id === forwarder)!;
      defaultsSaid(profile.declare, forwarder, port.rulings, { left, name, script: port.script }).forEach((l) => console.log(l));
    }
    await port.preview(plan, facts);
    await addon.preview(profile, specPath, cmd, entry(id ?? NEW_PARCEL), id === null ? expectedView(plan.ledger, NEW_PARCEL) : null);

    console.log("nothing sent: on the user's yes, run it again with --yes");
    return;
  }

  plan.warnings.forEach((w) => console.error(`${port.script}: warning: ${w}`));
  const sent = await port.send(plan, facts, specPath);
  record(profile, { ...plan.ledger, at: now(), parcel: sent.id, event: cmd }, port.script, port.list);
  const listed = await sent.filed();
  if (sent.id === null) {
    await addon.unnumbered(profile, specPath);
  } else {
    await addon.filed(profile, specPath, cmd, entry(sent.id), listed ? null : expectedView(plan.ledger, sent.id));
  }

  await rewriteDashboard(profile);
}
