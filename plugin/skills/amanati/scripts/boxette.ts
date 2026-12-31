#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// boxette.ts — the command line for a Boxette (boxette.ge) account. Mapped from the web app in
// October 2026; its add/edit form rules were read from the bundle on 15/16-11-2026. The API is
// boxette-client.ts; the arithmetic and checks live in the pure, tested modules (order, invoice,
// customs, track, boxette-rules, boxette-plan); this file is the I/O around them.
//
//   boxette.ts login                          fresh login, cache the token
//   boxette.ts me                             room number, user id
//   boxette.ts list [--status flight|expected|warehouse|transit|arrived|all] [--all] [--json]   flight, the default: not delivered
//   boxette.ts show <shipmentId>              the edit form's view; once shipped, the read-only view
//   boxette.ts arrived [--all] [--json]       parcels in Tbilisi and what is left to do for each
//   boxette.ts check-track <trackCode>        does a parcel with this code already exist
//   boxette.ts limits                         customs limit, NBG rate, service prices
//   boxette.ts categories [--refresh]         the shipped list, or the refreshed one in the cache
//   boxette.ts phrases [--json]               past Georgian descriptions by category
//   boxette.ts create <spec.json> [--yes]       a preview; --yes files it
//   boxette.ts update <shipmentId> <spec.json> [--replaces <shipmentId>] [--yes]
//                                             --replaces: the parcel its order is on record as; an expected
//                                             one is deleted once filed, one past expected keeps its declaration
//   boxette.ts delete <shipmentId> [--yes]    previews; deletes with --yes, only while expected
//   boxette.ts ledger-add <entry.json> [--yes] record a parcel filed before the ledger
//
// dismiss and ledger, which were here before 4.5.0, are refused with ledger.ts dismiss and
// ledger.ts check, which need no Boxette table.
//
// The spec is the invoice transcribed as printed; invoice.ts turns it into declared lines and
// forwarders/boxette.md has the rules that fill it.

import { dirname, extname, join } from "node:path";
import { die, parseArgs, runMain, type Parsed, type Shape } from "./core/cli.ts";
import type { Boxette } from "./forwarders/boxette/boxette-client.ts";
import { BOXETTE_TABLE, boxetteRulings } from "./forwarders/boxette/boxette-profile.ts";
import {
  BOXETTE_CURRENCY,
  BOXETTE_ID,
  boxetteView,
  DELIVERED,
  keptCents,
  parcelCents,
  pastPhrases,
  type CheckedDeclaration,
  diffBodies,
  OPEN_STATUS,
  sameInvoice,
  stage,
  STATUS,
  type Category,
  type InvoiceFile,
  type Limits,
  type ListedParcel,
} from "./forwarders/boxette/boxette-rules.ts";
import { gelText, rateOf } from "./core/customs.ts";
import {
  addedParcel,
  planFiling,
  checkFiledLines,
  codeAlone,
  refuseLostLines,
  refuseUnledgeredTwin,
  untiedWarning,
  type FilingFacts,
  type FilingPlan,
} from "./forwarders/boxette/boxette-plan.ts";
import { AmbiguousWrite, ParcelError } from "./core/errors.ts";
import { keptHandoffs, type Handoff } from "./core/status-items.ts";
import { readState } from "./core/state.ts";
import { filedBefore, parseLedgerInput } from "./ledger/ledger-entry.ts";
import { ledgerId, type LedgerEntry } from "./ledger/ledger-format.ts";
import { boxetteOpener } from "./forwarders/parcel-sources.ts";
import { appendEntry, readDismissals, readLedger } from "./ledger/ledger-store.ts";
import { formatMinor } from "./core/money.ts";
import { normalizeStored, trackSuffix } from "./core/track.ts";
import { cacheDir } from "./core/dirs.ts";
import { writePrivate } from "./core/cache.ts";
import {
  backfill,
  endedForChecks,
  type FilingPort,
  ledgerForChecks,
  now,
  printLines,
  readSpec,
  record as recordEntry,
  runFiling,
} from "./forwarders/filing.ts";
import { declarePolicy, loadProfile, type Profile } from "./core/profile.ts";

// Shipped with the skill, read-only; a refresh goes to the cache, which wins when present.
const CATEGORIES_FILE = "boxette-categories.json";
const BOXETTE_NAME = "Boxette";
const SCRIPT = "boxette";
// The command that shows a new parcel's id.
const LIST_EXPECTED = "list --status expected";
const record = (profile: Profile, e: Parameters<typeof recordEntry>[1]): void => recordEntry(profile, e, SCRIPT, LIST_EXPECTED);
// `list`'s default: every parcel not yet delivered.
const IN_FLIGHT = "flight";
const SHIPPED_CATEGORIES = join(dirname(import.meta.dir), CATEGORIES_FILE);

function warn(msg: string): void {
  console.error(`boxette: warning: ${msg}`);
}

async function categories(): Promise<Category[]> {
  const refreshed = join(cacheDir(), CATEGORIES_FILE);
  const path = (await Bun.file(refreshed).exists()) ? refreshed : SHIPPED_CATEGORIES;
  const text = await Bun.file(path)
    .text()
    .catch(() => die(`no categories at ${path}: run \`boxette.ts categories --refresh\``));
  try {
    return JSON.parse(text) as Category[];
  } catch {
    die(`${path} is not JSON: run \`categories --refresh\``);
  }
}

async function readInvoice(path: string | null): Promise<InvoiceFile> {
  if (path === null) {
    return null;
  }

  const file = Bun.file(path);
  if (!(await file.exists()) || file.size === 0) {
    die(`no invoice at ${path} (or it is empty)`);
  }

  return { ext: extname(path).slice(1).toLowerCase(), base64: Buffer.from(await file.arrayBuffer()).toString("base64") };
}

const elide = (p: Record<string, unknown>) => {
  const file = p?.invoiceFile as { fileContentInBase64?: string } | null | undefined;
  return file?.fileContentInBase64
    ? { ...p, invoiceFile: { ...file, fileContentInBase64: `<${file.fileContentInBase64.length} base64 chars>` } }
    : p;
};

// The approval view, what a yes approves (docs/VOICE.md): the parcel in a line (an update's by
// its id), every line from the invoice to the declaration, the total against the 300 GEL limit,
// and the services that follow from it under Boxette's own names. The request itself is `--body`'s.
function printBreakdown(id: number | null, d: CheckedDeclaration, services: number[], l: Limits, body: Record<string, unknown>): void {
  const invoice = body.invoiceFile as { fileExtension?: string } | null | undefined;
  console.log(
    `${id === null ? "" : `parcel ${id}: `}${body.onlineShop}, ${body.trackCode ? `track ${body.trackCode}` : "no track code yet"}, ${invoice ? `invoice attached (${invoice.fileExtension})` : "no invoice attached"}`,
  );
  printLines(d.lines);
  console.log(
    `declared ${formatMinor(d.declaredCents)} USD = ${gelText(d.declaredCents, BOXETTE_CURRENCY, l)} GEL at NBG ${rateOf(l, BOXETTE_CURRENCY)} (limit ${l.limitGel} GEL)`,
  );
  const named = services.map((s) => l.services[s]?.labelEn ?? String(s));
  console.log(`services: ${named.join(", ") || "none"}; extra insurance: ${body.isInsuranceAddPayment ? "yes" : "no"}`);
}

async function phrases(all: ListedParcel[], asJson: boolean): Promise<void> {
  const names = new Map((await categories()).map((c) => [c.id, c.name]));
  const out = pastPhrases(all, names);

  if (asJson) {
    console.log(JSON.stringify(out, null, 1));
    return;
  }

  for (const c of out) {
    console.log(`${c.categoryId}\t${c.category}`);
    for (const p of c.phrases) {
      console.log(`\t${p.n}\t${p.phrase}`);
    }
  }
}

// Parcels in Tbilisi and what is left before pick-up. isDutyCharged is not read: it is false on
// every one of the 308 parcels of the account it was read from (16-11-2026), customs or not; isDetainedAtCustoms is the signal.
function printArrived(rows: ListedParcel[]): void {
  if (!rows.length) {
    console.log("nothing waiting in Tbilisi");
    return;
  }

  for (const s of rows) {
    const open = [
      !s.isPaid && `freight unpaid ($${s.priceUsd ?? "?"} / ${s.priceNational ?? "?"} GEL)`,
      s.isDetainedAtCustoms && "held at customs",
      !s.isDeclared && "NOT DECLARED",
    ].filter(Boolean);
    const since = (s.readyForPickupDate ?? s.commonStatusDate)?.date?.slice(0, 10) ?? "?";
    const next =
      s.commonStatusCode === DELIVERED
        ? "delivered"
        : open.length
          ? `open: ${open.join(", ")}`
          : `done, ready for pick-up (office ${s.outstockDepartment ?? "?"})`;

    console.log(
      `${s.shipmentId}  ${stage(s.commonStatusCode)} since ${since}  flight ${s.boardNumber ?? "?"}  ${s.onlineShop ?? "-"}  ${(s.description ?? "").trim().replace(/\s*\n\s*/g, "; ")}`,
    );
    console.log(
      `  declared $${s.declaredUsd ?? "?"} · ${s.weight ?? "?"} kg · freight $${s.priceUsd ?? "?"} (${s.priceNational ?? "?"} GEL) ${s.isPaid ? "paid" : "UNPAID"} · customs: ${s.isDetainedAtCustoms ? "held" : "not held"}`,
    );
    console.log(`  -> ${next}`);
  }
}

// Every command's exact shape (cli.ts): a mistyped flag stops the run, never guessed at.
const USAGE: Record<string, Shape> = {
  login: { args: [], flags: [] },
  me: { args: [], flags: [] },
  list: { args: [], flags: ["--all", "--json"], options: { "--status": "flight|expected|warehouse|transit|arrived|all" } },
  show: { args: ["shipmentId"], flags: [] },
  arrived: { args: [], flags: ["--all", "--json"] },
  "check-track": { args: ["trackCode"], flags: [] },
  limits: { args: [], flags: ["--json"] },
  categories: { args: [], flags: ["--refresh"] },
  phrases: { args: [], flags: ["--json"] },
  create: { args: ["spec.json"], flags: ["--yes", "--body"] },
  update: { args: ["shipmentId", "spec.json"], flags: ["--yes", "--body"], options: { "--replaces": "shipmentId" } },
  delete: { args: ["shipmentId"], flags: ["--yes"] },
  "ledger-add": { args: ["entry.json"], flags: ["--yes"] },
};

// Commands that were here before 4.5.0, with what replaced them.
const OLD_NAMES = { dismiss: "ledger.ts dismiss", ledger: "ledger.ts check" };

function parse(argv: string[]): Parsed {
  const parsed = parseArgs(USAGE, argv, import.meta.path, OLD_NAMES);
  if (["show", "update", "delete"].includes(parsed.cmd) && !/^\d+$/.test(parsed.pos[0]!)) {
    die(`${parsed.cmd}: shipmentId must be a number, got ${parsed.pos[0]}`);
  }

  const replaces = parsed.opts.get("--replaces");
  if (replaces !== undefined && !/^\d+$/.test(replaces)) {
    die(`${parsed.cmd}: --replaces must be a number, got ${replaces}`);
  }

  if (replaces !== undefined && Number(replaces) === Number(parsed.pos[0])) {
    die(`${parsed.cmd}: --replaces ${replaces} is the parcel being updated: give the parcel that has its order`);
  }

  return parsed;
}

// The parcel an update takes its order from (`--replaces`), with its ledger entry, whose lines move
// onto the update's. An expected one is deleted; one past expected is another box and `stays`.
type Replaced = { parcel: ListedParcel; entry: LedgerEntry; stays: boolean };
// `proven`: the parcel the ledger has the updated one's order on, by the track code it was filed
// under before (`filedBefore`); null without that proof.
type BoxetteFacts = FilingFacts & { replaced: Replaced | null; proven: number | null; handoffs: Handoff[] };

const provenHolder = (profile: Profile, parcels: ListedParcel[], p: ListedParcel, handoffs: Handoff[]): number | null =>
  filedBefore(boxetteView(p), parcels.map(boxetteView), ledgerForChecks(profile), endedForChecks(profile), handoffs)?.holder?.parcel ??
  null;

const handoffsKept = (): Handoff[] => keptHandoffs(readState().state.handoffs);

// The way out for an order on a box that takes no update and is not proven to be the wrong one.
const sayWhatItHolds = (n: number): string => `\`ledger-add\` what parcel ${n} holds, with no lines when nobody knows`;

// One `delete` takes, holding order lines to move; or one past expected, on that proof alone: the
// order was put on the wrong box.
function replacedParcel(profile: Profile, parcels: ListedParcel[], id: number, arrived: ListedParcel, proven: number | null): Replaced {
  const parcel = inAccount(parcels, id);
  const stays = parcel.commonStatusCode !== OPEN_STATUS;
  const entry = ledgerForChecks(profile).get(ledgerId(BOXETTE_ID, id));
  if (!entry?.lines.length) {
    die(`parcel ${id} has no order on record, so no line moves: update without --replaces${stays ? "" : `, then \`delete ${id}\``}`);
  }

  if (stays && proven !== id) {
    die(
      `parcel ${id} is past expected, so it stays, and nothing proves that its order is in parcel ${arrived.shipmentId}: ${sayWhatItHolds(id)}, then update without --replaces`,
    );
  }

  return { parcel, entry, stays };
}

// What to do about an order line already on parcel `n`: update that one while it takes an update,
// else move the order off it, or say what else it holds.
function onParcel(parcels: ListedParcel[], n: number, proven: number | null): string {
  const p = parcels.find((x) => x.shipmentId === n);
  const isOpen = p?.commonStatusCode === OPEN_STATUS;
  if (isOpen && proven === n) {
    return `it is still expected, and this parcel has the track code that order was last filed under: run this update with \`--replaces ${n}\``;
  }

  if (!p?.isDeclared || isOpen) {
    return `use \`update ${n}\``;
  }

  return `it is past expected and declared, so it takes no update; if that order is not in it, ${
    proven === n ? `run this update with \`--replaces ${n}\`` : `${sayWhatItHolds(n)}, then run this again`
  }`;
}

// Said of a box an order is taken off, past expected.
const staysLine = (p: ListedParcel): string =>
  `takes the order off ${parcelRow(p)}: it stays as it is declared, with no order on record until someone says what it holds`;

// Boxette's own five parts of a filing; filing.ts runs the flow around them.
// `showBody`: the dry run also prints the request as it would be sent. `replaces`: the parcel an
// update takes its order from.
function filing(bx: Boxette, profile: Profile, showBody: boolean, replaces: number | null): FilingPort<BoxetteFacts, FilingPlan> {
  return {
    script: SCRIPT,
    list: LIST_EXPECTED,
    rulings: { questions: BOXETTE_TABLE.questions, values: boxetteRulings(bx.settings) },
    async facts(cmd, id, spec) {
      const parcels = await bx.parcels();
      const own = parcels.find((p) => p.shipmentId === id);
      const status = id === null ? OPEN_STATUS : (own?.commonStatusCode ?? "");
      // Before the edit form: Boxette answers a foreign id's form with an error, not "no parcel".
      if (!status) {
        die(`no parcel ${id} in this account`);
      }

      const handoffs = own ? handoffsKept() : [];
      const proven = own ? provenHolder(profile, parcels, own, handoffs) : null;
      const replaced = replaces === null ? null : replacedParcel(profile, parcels, replaces, own!, proven);
      const limits = await bx.limits();

      return {
        cmd,
        id,
        spec,
        replaced,
        proven,
        handoffs,
        roomCode: await bx.roomCode(),
        others: profile.forwarders.filter((f) => f.id !== BOXETTE_ID),
        limits,
        parcels,
        status,
        form: id === null ? null : await bx.editForm(id),
        trackTaken: spec.trackCode ? await bx.trackExists(spec.trackCode) : false,
        invoiceFile: await readInvoice(spec.invoice),
        settings: bx.settings,
        policy: declarePolicy(profile),
        categoryIds: new Set((await categories()).map((c) => c.id)),
      };
    },
    // An expected parcel an update replaces goes on the same yes: it is no same-store neighbour.
    plan(f) {
      if (!f.replaced) {
        return planFiling(f);
      }

      const { parcel, stays } = f.replaced;
      const arrived = f.parcels.find((p) => p.shipmentId === f.id)!;
      const plan = planFiling(stays ? f : { ...f, parcels: f.parcels.filter((p) => p !== parcel) });
      const doubt = stays ? codeAlone(arrived, parcel) : untiedWarning(arrived, parcel, f.handoffs, f.proven === parcel.shipmentId);
      return doubt ? { ...plan, warnings: [...plan.warnings, doubt] } : plan;
    },
    // Boxette's own rule of a line filed before: its live list decides, not the ledger alone.
    guard(plan, { cmd, id, parcels, replaced, proven }) {
      const keys = plan.declaration.lines.filter((l) => !l.otherParcel).map((l) => l.key);
      const ledger = ledgerForChecks(profile);
      // The replaced parcel's lines are this update's to carry, every one of them.
      if (replaced) {
        refuseLostLines(replaced.entry, keys, replaced.stays ? "update without --replaces" : null);
        ledger.delete(ledgerId(BOXETTE_ID, replaced.parcel.shipmentId));
      }

      const warnings = checkFiledLines(ledger, keys, parcels, cmd === "update" ? id! : null, (n) => onParcel(parcels, n, proven));
      if (cmd === "create" && plan.ledger.trackCode === null) {
        refuseUnledgeredTwin(ledgerForChecks(profile), readDismissals(profile.ledgerPath), plan.ledger, parcels);
      }

      return warnings;
    },
    preview(plan, { cmd, id, limits, replaced }) {
      printBreakdown(cmd === "update" ? id! : null, plan.declaration, plan.services, limits, plan.body);
      plan.warnings.forEach(warn);
      if (showBody) {
        console.log(JSON.stringify(elide(plan.body), null, 1));
      }

      if (plan.changes) {
        console.log("--- changes against the parcel as Boxette has it:");
        plan.changes.forEach((x) => console.log(`  ${x}`));
        if (plan.invoiceNote) {
          console.log(`  ${plan.invoiceNote}`);
        }
      }

      if (replaced) {
        console.log(
          replaced.stays
            ? staysLine(replaced.parcel)
            : `replaces ${parcelRow(replaced.parcel)}: deleted once this update is filed, its order lines moved to parcel ${id}`,
        );
      }
    },
    async send(plan, { cmd, id, parcels, replaced }) {
      // An update's parcel is on the list, where it was found.
      const listed = async (): Promise<boolean> => true;
      if (cmd === "update") {
        let answer: unknown;
        try {
          answer = await bx.update(plan.body);
        } catch (e) {
          if (!(e instanceof AmbiguousWrite)) {
            throw e;
          }

          // Boxette may have applied it: the parcel's edit form decides.
          const now = await bx.editForm(id!);
          if (!now || diffBodies(now, plan.body).length) {
            die(`${e.answer}: the parcel may have been updated: \`show ${id}\` before filing again`);
          }

          if (!sameInvoice(now, plan.body)) {
            die(
              `${e.answer}: parcel ${id} does not hold the invoice file sent, though the rest reads as sent: run the same update again, or ask Boxette when it has the parcel and lists it as declared`,
            );
          }

          if (!plan.shows) {
            die(
              `${e.answer}: parcel ${id} read as sent before this update too, so nothing shows whether Boxette took it: run the same update again`,
            );
          }

          answer = `Boxette answered ${e.answer}, but parcel ${id} now holds this update`;
        }

        console.log(typeof answer === "string" ? answer : JSON.stringify(answer ?? { ok: true }));
        // Before the runner records this update: a line is never on two parcels.
        if (replaced?.stays) {
          endRecord(profile, replaced.parcel);
        }

        // An expected parcel goes once the runner has recorded this update, which carries its lines.
        const filed = async (): Promise<boolean> => {
          if (replaced && !replaced.stays) {
            await deleteReplaced(bx, profile, replaced, id!);
          }

          return listed();
        };
        return { id: id!, filed };
      }

      let created: { id: number | null; raw: unknown };
      try {
        created = await bx.create(plan.body);
      } catch (e) {
        if (!(e instanceof AmbiguousWrite)) {
          throw e;
        }

        // Boxette may have stored it: the list decides, so a re-run cannot file it twice.
        const found = await newParcel(bx, parcels, plan.ledger.trackCode, false);
        if (found === null) {
          die(`${e.answer}: the parcel may have been written: run \`${LIST_EXPECTED}\` before filing again`);
        }

        console.log(`Boxette answered ${e.answer}, but the parcel was created: ${found}`);
        return { id: found, filed: listed };
      }

      // null when the answer carried no id and the list gained no one parcel that is this filing's.
      const newId = created.id ?? (await newParcel(bx, parcels, plan.ledger.trackCode));

      return {
        id: newId,
        // The parcel as Boxette now lists it: the confirmation, with no list to run after.
        async filed() {
          const row = newId === null ? undefined : (await bx.parcels().catch(() => [])).find((p) => p.shipmentId === newId);
          console.log(row ? `filed: ${listRow(row)}` : `filed${newId === null ? "" : `: ${newId}`}; Boxette's list does not show it yet`);
          return Boolean(row);
        },
      };
    },
  };
}

// A parcel as `list` prints it.
const listRow = (s: ListedParcel): string =>
  [
    s.shipmentId,
    s.dateCreated?.date?.slice(0, 10),
    boxetteView(s).stage,
    s.trCode ?? "-",
    s.onlineShop ?? "-",
    `$${s.declaredUsd ?? "?"}`,
    s.isDeclared ? "declared" : "NOT DECLARED",
    (s.description ?? "").replace(/\n/g, " / "),
  ].join("  ");

// Boxette's create may answer without the new parcel's id: then it is the one expected parcel the
// list gained with this filing's track code (or none, when it has none) — not one Boxette
// registered on its own meanwhile. Zero or several, or a list that cannot be read, leave it
// unknown: the parcel exists either way, so this never fails the run.
async function newParcel(bx: Boxette, before: ListedParcel[], trackCode: string | null, filed = true): Promise<number | null> {
  let after: ListedParcel[];
  try {
    after = await bx.parcels();
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    warn(`${filed ? "filed, but the" : "the"} parcel list could not be read to find the new id: ${e.message}`);
    return null;
  }

  return addedParcel(before, after, trackCode);
}

// A parcel filed before the ledger: the user's keys and line figures as the user gives them, Boxette's track
// code and declared total. Also takes the entry a filing printed when it could not record one,
// whose lines carry their declared value. Appended only with --yes.
async function ledgerAdd(bx: Boxette, profile: Profile, path: string, yes: boolean): Promise<void> {
  const input = parseLedgerInput(await readSpec(path), path, true);
  const parcels = await bx.parcels();
  const p = parcels.find((x) => x.shipmentId === input.parcel);
  if (!p) {
    die(`no parcel ${input.parcel} in this account`);
  }

  // A NOT DECLARED parcel has no declared total to record; the update that declares it records
  // the entry itself.
  const boxetteCents = parcelCents(p);
  if (boxetteCents === null) {
    die(
      `parcel ${input.parcel} is not declared on Boxette: declare it with \`update ${input.parcel} spec.json\`, which records the ledger entry`,
    );
  }

  // An update sent but never recorded (a run cut short, or one made in the web app): the order comes
  // off the wrong box here as that update would have taken it, on the same proof.
  const box = wrongBox(
    profile,
    parcels,
    p,
    input.lines.map((l) => l.key),
  );
  await backfill(
    profile,
    {
      forwarder: BOXETTE_ID,
      name: BOXETTE_NAME,
      id: p.shipmentId,
      track: p.trCode,
      declared: boxetteCents,
      currency: BOXETTE_CURRENCY,
      keeps: keptCents,
      closed: p.commonStatusCode !== OPEN_STATUS,
    },
    input,
    yes,
    box && `${staysLine(box)}\n${codeAlone(p, box)}`,
    // Boxette's own rule of a line filed before: its live list decides, not the ledger alone.
    (keys) => {
      const ledger = ledgerForChecks(profile);
      if (box) {
        ledger.delete(ledgerId(BOXETTE_ID, box.shipmentId));
      }

      return checkFiledLines(ledger, keys, parcels, p.shipmentId, (n) => alsoOn(p, inAccount(parcels, n)));
    },
    box && endOf(box),
  );
}

// Why a line on parcel `other` cannot be added to `p` by hand, and what puts it there where the
// order was on the wrong one of the two.
function alsoOn(p: ListedParcel, other: ListedParcel): string {
  const n = other.shipmentId;
  const twice = `parcels ${n} and ${p.shipmentId} may be one package filed twice (\`show\` both)`;
  if (p.commonStatusCode === OPEN_STATUS) {
    return twice;
  }

  return other.commonStatusCode === OPEN_STATUS
    ? `it is still expected: if that order came as parcel ${p.shipmentId}, \`delete ${n}\`, then run this again`
    : `${twice}; if that order is not in parcel ${n}, ${sayWhatItHolds(n)}, then run this again`;
}

// The box past expected that lines added by hand to `p` come off, as `--replaces` would take them; null
// when none of them is on one, or nothing proves they are in `p`.
function wrongBox(profile: Profile, parcels: ListedParcel[], p: ListedParcel, keys: string[]): ListedParcel | null {
  const id = provenHolder(profile, parcels, p, handoffsKept());
  const box = parcels.find((x) => x.shipmentId === id && x.commonStatusCode !== OPEN_STATUS);
  const entry = box && ledgerForChecks(profile).get(ledgerId(BOXETTE_ID, box.shipmentId));
  if (!box || !entry?.lines.some((l) => keys.includes(l.key))) {
    return null;
  }

  refuseLostLines(entry, keys, "run this again");
  return box;
}

const inAccount = (parcels: ListedParcel[], shipmentId: number): ListedParcel =>
  parcels.find((p) => p.shipmentId === shipmentId) ?? die(`no parcel ${shipmentId} in this account`);

// A parcel a delete may take: on the list read here, and expected, as the web app deletes only those.
function deletable(parcels: ListedParcel[], shipmentId: number): ListedParcel {
  const p = inAccount(parcels, shipmentId);
  if (p.commonStatusCode !== OPEN_STATUS) {
    die(`parcel ${shipmentId} is ${stage(p.commonStatusCode)}; the web app deletes only expected parcels`);
  }

  return p;
}

// A parcel as a delete names it: parcel 4 · shop.example · …6784 · $42.50
function parcelRow(p: ListedParcel): string {
  const suffix = p.trCode ? trackSuffix(p.trCode) : null;
  const cents = parcelCents(p);
  const declared = cents === null ? "not declared" : `$${formatMinor(cents)}`;
  return `parcel ${p.shipmentId} · ${p.onlineShop} · ${suffix ? `…${suffix}` : "no track code"} · ${declared}`;
}

// Deletes an expected parcel: a preview until --yes, and only a parcel the list read here shows as expected.
async function remove(bx: Boxette, profile: Profile, shipmentId: string, yes: boolean): Promise<void> {
  const p = deletable(await bx.parcels(), Number(shipmentId));
  console.log(parcelRow(p));
  if (!yes) {
    console.log("not deleted: run again with --yes");
    return;
  }

  await deleteListed(bx, profile, p);
}

// Once an update that replaces `p` is filed: `p` deleted and recorded as `delete` does it. The
// filing stands whatever the delete answers.
async function deleteReplaced(bx: Boxette, profile: Profile, { parcel: p, entry }: Replaced, id: number): Promise<void> {
  if (!ledgerCarries(profile, id, entry)) {
    warn(
      `parcel ${p.shipmentId} was not deleted: the ledger lacks this update, which carries its order lines; \`boxette.ts delete ${p.shipmentId} --yes\`, then \`ledger-add\` the entry above`,
    );
    return;
  }

  console.log(parcelRow(p));
  try {
    await deleteListed(bx, profile, p);
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    warn(`filed, but parcel ${p.shipmentId} was not deleted (${e.message}): \`boxette.ts delete ${p.shipmentId} --yes\``);
  }
}

// Whether the ledger's latest entry for parcel `id` holds every line of `moved`. Read after the
// runner's record, which prints the entry instead when the ledger refuses it.
function ledgerCarries(profile: Profile, id: number, moved: LedgerEntry): boolean {
  try {
    const held = new Set(
      readLedger(profile.ledgerPath)
        .get(ledgerId(BOXETTE_ID, id))
        ?.lines.map((l) => l.key),
    );
    return moved.lines.every((l) => held.has(l.key));
  } catch {
    return false;
  }
}

// Deletes `p`, a parcel `deletable` took, and records the delete.
async function deleteListed(bx: Boxette, profile: Profile, p: ListedParcel): Promise<void> {
  try {
    await bx.delete(p.shipmentId);
    console.log("deleted");
  } catch (e) {
    if (!(e instanceof AmbiguousWrite)) {
      throw e;
    }

    // Boxette may have deleted it: the list decides.
    const still = (await bx.parcels()).some((x) => x.shipmentId === p.shipmentId);
    if (still) {
      die(`${e.answer}: parcel ${p.shipmentId} is still there, not deleted`);
    }

    console.log(`Boxette answered ${e.answer}, but parcel ${p.shipmentId} is gone: deleted`);
  }

  record(profile, endOf(p));
}

// The entry that ends a parcel's record: from here on the ledger has no order on it.
const endOf = (p: ListedParcel): LedgerEntry => ({
  at: now(),
  forwarder: BOXETTE_ID,
  parcel: p.shipmentId,
  event: "delete",
  trackCode: normalizeStored(p.trCode),
  currency: BOXETTE_CURRENCY,
  declared: parcelCents(p) ?? 0,
  lines: [],
});

// Takes the order off a parcel that stays at Boxette. The update is sent by now, so a ledger that
// takes no line is only said, with the line `ledger-add` takes.
function endRecord(profile: Profile, p: ListedParcel): void {
  const end = endOf(p);
  try {
    appendEntry(profile.ledgerPath, end);
  } catch (e) {
    warn(
      `the ledger ${profile.ledgerPath} still has this order on parcel ${p.shipmentId} (${(e as Error).message}): \`ledger-add\` the next line first, then any entry below`,
    );
    console.error(JSON.stringify(end));
  }
}

async function main(): Promise<void> {
  const { cmd, pos, flags, opts } = parse(process.argv.slice(2));
  const profile = await loadProfile(process.env);
  const bx = boxetteOpener.client(profile) ?? die("Boxette is not set up: `setup.ts add forwarder boxette`");

  switch (cmd) {
    case "login": {
      await bx.login();
      console.log(`token cached in ${bx.cachedTokenFile}`);
      break;
    }

    case "me": {
      const me = await bx.me();
      console.log(`room ${me.roomNumberToShow}${typeof me.userId === "number" ? `, user ${me.userId}` : ""}`);
      break;
    }

    case "list": {
      // In flight unless asked: delivered parcels are history.
      const named = opts.get("--status");
      if (flags.has("--all") && named !== undefined && named !== "all") {
        die(`list: --all and --status ${named} name two lists: give one`);
      }

      const status = flags.has("--all") ? "all" : (named ?? IN_FLIGHT);
      if (status !== "all" && status !== IN_FLIGHT && !Object.hasOwn(STATUS, status)) {
        die(`--status ${status} is not a stage: use one of ${[IN_FLIGHT, ...Object.keys(STATUS), "all"].join(", ")}`);
      }

      const all = await bx.parcels();
      const rows =
        status === "all"
          ? all
          : status === IN_FLIGHT
            ? all.filter((s) => s.commonStatusCode !== DELIVERED)
            : all.filter((s) => STATUS[status as keyof typeof STATUS].includes(s.commonStatusCode));
      if (flags.has("--json")) {
        console.log(JSON.stringify(rows, null, 1));
        break;
      }

      for (const s of rows) {
        console.log(listRow(s));
      }
      break;
    }

    case "show": {
      console.log(JSON.stringify(elide((await bx.editForm(Number(pos[0]))) ?? (await bx.view(Number(pos[0])))), null, 1));
      break;
    }

    case "arrived": {
      const rows = (await bx.parcels()).filter(
        (s) => STATUS.arrived.includes(s.commonStatusCode) && (flags.has("--all") || s.commonStatusCode !== DELIVERED),
      );
      if (flags.has("--json")) {
        console.log(JSON.stringify(rows, null, 1));
        break;
      }

      printArrived(rows);
      break;
    }

    case "check-track": {
      console.log((await bx.trackExists(pos[0]!)) ? "exists" : "new");
      break;
    }

    case "limits": {
      const l = await bx.limits();
      if (flags.has("--json")) {
        console.log(JSON.stringify(l, null, 1));
        break;
      }

      console.log(
        `customs limit: ${l.limitGel} GEL at NBG ${rateOf(l, BOXETTE_CURRENCY)} GEL per $; insurance above $${l.insuranceAboveUsd}`,
      );
      for (const sv of Object.values(l.services)) {
        console.log(`  ${sv.serviceId}  $${sv.servicePriceUsd}  ${sv.labelEn}`);
      }
      break;
    }

    case "categories": {
      if (flags.has("--refresh")) {
        writePrivate(CATEGORIES_FILE, `${JSON.stringify(await bx.categories(), null, 1)}\n`);
      }

      for (const c of await categories()) {
        console.log(`${c.id}\t${c.name}`);
      }
      break;
    }

    case "phrases": {
      await phrases(await bx.parcels(), flags.has("--json"));
      break;
    }

    case "create":
    case "update": {
      const replaces = opts.has("--replaces") ? Number(opts.get("--replaces")) : null;
      await runFiling(profile, filing(bx, profile, flags.has("--body"), replaces), cmd, pos, flags.has("--yes"));
      break;
    }

    case "delete": {
      await remove(bx, profile, pos[0]!, flags.has("--yes"));
      break;
    }

    case "ledger-add": {
      await ledgerAdd(bx, profile, pos[0]!, flags.has("--yes"));
      break;
    }
  }
}

if (import.meta.main) {
  await runMain("boxette", main);
}
