#!/usr/bin/env bun
// boxette.ts — the command line for a Boxette (boxette.ge) account. Mapped from the web app in
// October 2026; its add/edit form rules were read from the bundle on 15/16-11-2026. The API is
// boxette-client.ts; the arithmetic and checks live in the pure, tested modules (order, invoice,
// customs, track, boxette-rules, boxette-plan); this file is the I/O around them.
//
//   boxette.ts login                          fresh login, cache the token
//   boxette.ts me                             room number, user id
//   boxette.ts list [--status expected|warehouse|transit|arrived|all] [--json]
//   boxette.ts show <shipmentId>              the edit form's view; once shipped, the read-only view
//   boxette.ts arrived [--all] [--json]       parcels in Tbilisi and what is left to do for each
//   boxette.ts check-track <trackCode>        does a parcel with this code already exist
//   boxette.ts limits                         customs limit, NBG rate, service prices
//   boxette.ts categories [--refresh]         the shipped list, or the refreshed one in the cache
//   boxette.ts phrases [--json]               past Georgian descriptions by category
//   boxette.ts create <spec.json> [--yes]       a preview; --yes files it
//   boxette.ts update <shipmentId> <spec.json> [--yes]
//   boxette.ts delete <shipmentId> [--yes]    previews; deletes with --yes, only while expected
//   boxette.ts ledger                         the ledger's parcels and their order keys, checked against Boxette
//   boxette.ts ledger-add <entry.json> [--yes] record a parcel filed before the ledger
//   boxette.ts dismiss <id | forwarder:id | "shop #order" | sender-host> --reason <why> [--yes]   stop status raising it
//
// The spec is the invoice transcribed as printed; invoice.ts turns it into declared lines and
// forwarders/boxette.md has the rules that fill it.

import { dirname, extname, join } from "node:path";
import { die, parseArgs, runMain, type Parsed, type Shape } from "./cli.ts";
import { Boxette } from "./boxette-client.ts";
import { BOXETTE_CURRENCY, BOXETTE_ID, boxetteView, DELIVERED, parcelCents, pastPhrases, type CheckedDeclaration, diffBodies, OPEN_STATUS, stage, STATUS, type Category, type InvoiceFile, type Limits, type ListedParcel } from "./boxette-rules.ts";
import { gel, rateOf } from "./customs.ts";
import { parseSpec } from "./order.ts";
import { addedParcel, planFiling, refuseFiledLines, refuseUnledgeredTwin, type FilingPlan } from "./boxette-plan.ts";
import { AmbiguousWrite, NotFiled, ParcelError } from "./errors.ts";
import { ledgerId, type LedgerEntry } from "./ledger.ts";
import { ledgerAddRefusal, ledgerMismatches, parseLedgerInput } from "./ledger-entry.ts";
import { itemLine, ledgerGaps } from "./status-items.ts";
import { appendEntry, readDismissals, readLedger } from "./ledger-store.ts";
import { formatMinor } from "./money.ts";
import { normalizeStored, trackSuffix } from "./track.ts";
import { cacheDir } from "./dirs.ts";
import { writePrivate } from "./cache.ts";
import { expectedView, filedAddons, ledgerForChecks, NEW_PARCEL, now, previewAddons, printLines, readSpec, record as recordEntry, recordNotFiled, unnumberedAddons } from "./filing.ts";
import { dismiss } from "./dismiss.ts";
import { declarePolicy, loadProfile, type Profile } from "./profile.ts";

// Shipped with the skill, read-only; a refresh goes to the cache, which wins when present.
const CATEGORIES_FILE = "boxette-categories.json";
const BOXETTE_NAME = "Boxette";
const SCRIPT = "boxette";
const record = (profile: Profile, e: Parameters<typeof recordEntry>[1]): void => recordEntry(profile, e, SCRIPT, "list --status expected");
// `list`'s default: every parcel not yet delivered.
const IN_FLIGHT = "flight";
const SHIPPED_CATEGORIES = join(dirname(import.meta.dir), CATEGORIES_FILE);

function warn(msg: string): void {
  console.error(`boxette: warning: ${msg}`);
}

async function categories(): Promise<Category[]> {
  const refreshed = join(cacheDir(), CATEGORIES_FILE);
  const path = (await Bun.file(refreshed).exists()) ? refreshed : SHIPPED_CATEGORIES;
  const text = await Bun.file(path).text().catch(() => die(`no categories at ${path}: run \`boxette.ts categories --refresh\``));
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

const elide = (p: any) => (p?.invoiceFile?.fileContentInBase64
  ? { ...p, invoiceFile: { ...p.invoiceFile, fileContentInBase64: `<${p.invoiceFile.fileContentInBase64.length} base64 chars>` } }
  : p);

// The approval view: every line from the invoice to the declaration, then the parcel's position
// against the 300 GEL line and the services that follow from it.
function printBreakdown(d: CheckedDeclaration, services: number[], l: Limits, body: Record<string, unknown>): void {
  printLines(d.lines);
  console.log(`declared ${formatMinor(d.declaredCents)} USD = ${gel(d.declaredCents, BOXETTE_CURRENCY, l).toFixed(2)} GEL at NBG ${rateOf(l, BOXETTE_CURRENCY)} (line ${l.limitGel})`);
  console.log(`services ${services.join(", ")}; additional insurance ${body.isInsuranceAddPayment ? "yes" : "no"}`);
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
    const next = s.commonStatusCode === DELIVERED ? "delivered" : open.length ? `open: ${open.join(", ")}` : `done, ready for pick-up (office ${s.outstockDepartment ?? "?"})`;

    console.log(`${s.shipmentId}  ${stage(s.commonStatusCode)} since ${since}  flight ${s.boardNumber ?? "?"}  ${s.onlineShop ?? "-"}  ${(s.description ?? "").trim().replace(/\s*\n\s*/g, "; ")}`);
    console.log(`  declared $${s.declaredUsd ?? "?"} · ${s.weight ?? "?"} kg · freight $${s.priceUsd ?? "?"} (${s.priceNational ?? "?"} GEL) ${s.isPaid ? "paid" : "UNPAID"} · customs: ${s.isDetainedAtCustoms ? "held" : "not held"}`);
    console.log(`  -> ${next}`);
  }
}

// Every command's exact shape (cli.ts): a mistyped flag stops the run, never guessed at.
const USAGE: Record<string, Shape> = {
  login: { args: [], flags: [] },
  me: { args: [], flags: [] },
  list: { args: [], flags: ["--json"], options: { "--status": "flight|expected|warehouse|transit|arrived|all" } },
  show: { args: ["shipmentId"], flags: [] },
  arrived: { args: [], flags: ["--all", "--json"] },
  "check-track": { args: ["trackCode"], flags: [] },
  limits: { args: [], flags: ["--json"] },
  categories: { args: [], flags: ["--refresh"] },
  phrases: { args: [], flags: ["--json"] },
  create: { args: ["spec.json"], flags: ["--yes"] },
  update: { args: ["shipmentId", "spec.json"], flags: ["--yes"] },
  delete: { args: ["shipmentId"], flags: ["--yes"] },
  "ledger-add": { args: ["entry.json"], flags: ["--yes"] },
  dismiss: { args: ["target"], flags: ["--yes"], options: { "--reason": "why it is never filed here" }, required: ["--reason"] },
  ledger: { args: [], flags: [] },
};

function parse(argv: string[]): Parsed {
  const parsed = parseArgs(USAGE, argv, import.meta.path);
  if (["show", "update", "delete"].includes(parsed.cmd) && !/^\d+$/.test(parsed.pos[0])) {
    die(`${parsed.cmd}: shipmentId must be a number, got ${parsed.pos[0]}`);
  }

  return parsed;
}

async function file(bx: Boxette, profile: Profile, cmd: "create" | "update", pos: string[], dryRun: boolean): Promise<void> {
  const id = cmd === "update" ? Number(pos[0]) : null;
  const specPath = pos[pos.length - 1];
  const spec = parseSpec(await readSpec(specPath));
  const parcels = await bx.parcels();
  const status = id === null ? OPEN_STATUS : (parcels.find((p) => p.shipmentId === id)?.commonStatusCode ?? "");
  // Before the edit form: Boxette answers a foreign id's form with an error, not "no parcel".
  if (!status) {
    die(`no parcel ${id} in this account`);
  }

  const limits = await bx.limits();
  let plan: FilingPlan;
  try {
    plan = planFiling({
      cmd,
      id,
      spec,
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
    });
  } catch (e) {
    if (e instanceof NotFiled && cmd === "create") {
      recordNotFiled(profile, spec, e, SCRIPT);
    }

    throw e;
  }

  refuseFiledLines(ledgerForChecks(profile), plan.declaration.lines.filter((l) => !l.otherParcel).map((l) => l.key), parcels, cmd === "update" ? id! : null, (n) => `use \`update ${n}\``);
  if (cmd === "create" && plan.ledger.trackCode === null) {
    refuseUnledgeredTwin(ledgerForChecks(profile), readDismissals(profile.ledgerPath), plan.ledger, parcels);
  }

  if (dryRun) {
    printBreakdown(plan.declaration, plan.services, limits, plan.body);
    plan.warnings.forEach(warn);
    console.log(JSON.stringify(elide(plan.body), null, 1));
    if (plan.changes) {
      console.log("--- changes against the parcel as Boxette has it:");
      plan.changes.forEach((x) => console.log(`  ${x}`));
      if (plan.invoiceNote) {
        console.log(`  ${plan.invoiceNote}`);
      }
    }
    const parcel = id ?? NEW_PARCEL;
    await previewAddons(profile, specPath, cmd, { ...plan.ledger, at: now(), parcel, event: cmd }, id === null ? expectedView(plan.ledger, parcel) : null);

    console.log("nothing sent: on the user's yes, run it again with --yes");
    return;
  }

  plan.warnings.forEach(warn);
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

      answer = `Boxette answered ${e.answer}, but parcel ${id} now holds this update`;
    }

    console.log(typeof answer === "string" ? answer : JSON.stringify(answer ?? { ok: true }));
    const entry: LedgerEntry = { ...plan.ledger, at: now(), parcel: id!, event: "update" };
    record(profile, entry);
    await filedAddons(profile, specPath, "update", entry, null);
    return;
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
      die(`${e.answer}: the parcel may have been written: run \`list --status expected\` before filing again`);
    }

    console.log(`Boxette answered ${e.answer}, but the parcel was created: ${found}`);
    const entry: LedgerEntry = { ...plan.ledger, at: now(), parcel: found, event: "create" };
    record(profile, entry);
    await filedAddons(profile, specPath, "create", entry, null);
    return;
  }

  const newId = created.id ?? (await newParcel(bx, parcels, plan.ledger.trackCode));
  record(profile, { ...plan.ledger, at: now(), parcel: newId, event: "create" });
  // The parcel as Boxette now lists it: the confirmation, with no list to run after.
  const listed = newId === null ? undefined : (await bx.parcels().catch(() => [])).find((p) => p.shipmentId === newId);
  console.log(listed ? `filed: ${listRow(listed)}` : `filed${newId === null ? "" : `: ${newId}`}; Boxette's list does not show it yet`);
  if (newId === null) {
    await unnumberedAddons(profile, specPath);
    return;
  }

  // A parcel Boxette's list does not show yet is planned as it will be listed.
  await filedAddons(profile, specPath, "create", { ...plan.ledger, at: now(), parcel: newId, event: "create" }, listed ? null : expectedView(plan.ledger, newId));
}

// A parcel as `list` prints it.
const listRow = (s: ListedParcel): string => [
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

// A parcel filed before the ledger: the user's keys and line figures from the sheet, Boxette's track
// code and declared total. Also takes the entry a filing printed when it could not record one,
// whose lines carry their declared value. Appended only with --yes.
async function ledgerAdd(bx: Boxette, profile: Profile, path: string, yes: boolean): Promise<void> {
  const input = parseLedgerInput(await readSpec(path), path);
  const parcels = await bx.parcels();
  const p = parcels.find((x) => x.shipmentId === input.parcel);
  if (!p) {
    die(`no parcel ${input.parcel} in this account`);
  }

  refuseFiledLines(ledgerForChecks(profile), input.lines.map((l) => l.key), parcels, p.shipmentId, (n) => `parcels ${n} and ${p.shipmentId} may be one package filed twice (\`show\` both)`);

  // A NOT DECLARED parcel has no declared total to record; the update that declares it records
  // the entry itself.
  const boxetteCents = parcelCents(p);
  if (boxetteCents === null) {
    die(`parcel ${input.parcel} is not declared on Boxette: declare it with \`update ${input.parcel} spec.json\`, which records the ledger entry`);
  }

  const prior = readLedger(profile.ledgerPath).get(ledgerId(BOXETTE_ID, p.shipmentId));
  const refusal = ledgerAddRefusal(input, prior, boxetteCents, BOXETTE_NAME, BOXETTE_CURRENCY);
  if (refusal) {
    die(refusal);
  }

  const entry: LedgerEntry = {
    at: now(),
    forwarder: BOXETTE_ID,
    parcel: p.shipmentId,
    event: "backfill",
    trackCode: normalizeStored(p.trCode),
    currency: BOXETTE_CURRENCY,
    declared: boxetteCents,
    lines: input.lines,
  };

  console.log(JSON.stringify(entry, null, 1));
  if (prior) {
    console.log(`replaces the ${prior.event} of ${prior.at}`);
  }

  if (!yes) {
    console.log("not appended: run again with --yes once the entry is right");
    return;
  }

  appendEntry(profile.ledgerPath, entry);
  console.log(`appended to ${profile.ledgerPath}`);
}

// The ledger against Boxette's live list: a verdict first, then each entry that no longer matches
// (a parcel gone, a track code or declared total that differs) and each live parcel the ledger
// lacks (unless dismissed).
async function ledgerList(bx: Boxette, profile: Profile): Promise<void> {
  const views = (await bx.parcels()).map(boxetteView);
  const live = new Map(views.map((v) => [v.id, v]));
  const ledger = readLedger(profile.ledgerPath);
  const entries = [...ledger.values()].filter((e) => e.forwarder === BOXETTE_ID);
  const off = entries.map((e) => ({ e, mismatches: ledgerMismatches(e, live.get(e.parcel), BOXETTE_NAME) })).filter((x) => x.mismatches.length);
  const gaps = ledgerGaps(views, ledger, readDismissals(profile.ledgerPath));

  const matching = entries.length - off.length;
  const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  console.log([
    `${count(matching, "entry matches", "entries match")} Boxette`,
    ...(off.length ? [`${count(off.length, "entry does not", "entries do not")}`] : []),
    ...(gaps.length ? [`${count(gaps.length, "live parcel is", "live parcels are")} not in the ledger`] : []),
  ].join("; "));

  for (const { e, mismatches } of off) {
    console.log([e.parcel, e.trackCode ?? "-", `$${formatMinor(e.declared)}`, e.lines.map((l) => l.key).join(", ")].join("  "));
    mismatches.forEach((m) => console.log(`  MISMATCH: ${m}`));
  }

  gaps.forEach((g) => console.log(itemLine(g)));
}

// Deletes an expected parcel: a preview until --yes, and only a parcel the list read here shows as expected.
async function remove(bx: Boxette, profile: Profile, shipmentId: string, yes: boolean): Promise<void> {
  const p = (await bx.parcels()).find((x) => String(x.shipmentId) === shipmentId);
  if (!p) {
    die(`no parcel ${shipmentId} in this account`);
  }

  if (p.commonStatusCode !== OPEN_STATUS) {
    die(`parcel ${shipmentId} is ${stage(p.commonStatusCode)}; the web app deletes only expected parcels`);
  }

  const suffix = p.trCode ? trackSuffix(p.trCode) : null;
  const cents = parcelCents(p);
  const declared = cents === null ? "not declared" : `$${formatMinor(cents)}`;
  console.log(`parcel ${p.shipmentId} · ${p.onlineShop} · ${suffix ? `…${suffix}` : "no track code"} · ${declared}`);
  if (!yes) {
    console.log("not deleted: run again with --yes");
    return;
  }

  try {
    await bx.delete(Number(shipmentId));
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

  record(profile, {
    at: now(), forwarder: BOXETTE_ID, parcel: p.shipmentId, event: "delete", trackCode: normalizeStored(p.trCode), currency: BOXETTE_CURRENCY,
    declared: parcelCents(p) ?? 0, lines: [],
  });
}

async function main(): Promise<void> {
  const { cmd, pos, flags, opts } = parse(process.argv.slice(2));
  const profile = await loadProfile(process.env);
  if (!profile.boxette) {
    die("the profile has no [forwarders.boxette]: add Boxette's table (forwarders/boxette.md § Account)");
  }

  const bx = new Boxette(profile.boxette, profile.secrets);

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
      const status = opts.get("--status") ?? IN_FLIGHT;
      if (status !== "all" && status !== IN_FLIGHT && !Object.hasOwn(STATUS, status)) {
        die(`--status ${status} is not a stage: use one of ${[IN_FLIGHT, ...Object.keys(STATUS), "all"].join(", ")}`);
      }

      const all = await bx.parcels();
      const rows = status === "all" ? all : status === IN_FLIGHT ? all.filter((s) => s.commonStatusCode !== DELIVERED) : all.filter((s) => STATUS[status].includes(s.commonStatusCode));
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
      const rows = (await bx.parcels()).filter((s) => STATUS.arrived.includes(s.commonStatusCode) && (flags.has("--all") || s.commonStatusCode !== DELIVERED));
      if (flags.has("--json")) {
        console.log(JSON.stringify(rows, null, 1));
        break;
      }

      printArrived(rows);
      break;
    }

    case "check-track": {
      console.log((await bx.trackExists(pos[0])) ? "exists" : "new");
      break;
    }

    case "limits": {
      const l = await bx.limits();
      if (flags.has("--json")) {
        console.log(JSON.stringify(l, null, 1));
        break;
      }

      console.log(`customs line: ${l.limitGel} GEL at NBG ${rateOf(l, BOXETTE_CURRENCY)} GEL per $; insurance above $${l.insuranceAboveUsd}`);
      for (const sv of Object.values(l.services)) {
        console.log(`  ${sv.serviceId}  $${sv.servicePriceUsd}  ${sv.labelEn}`);
      }
      break;
    }

    case "categories": {
      if (flags.has("--refresh")) {
        writePrivate(CATEGORIES_FILE, JSON.stringify(await bx.categories(), null, 1) + "\n");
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
      await file(bx, profile, cmd, pos, !flags.has("--yes"));
      break;
    }

    case "delete": {
      await remove(bx, profile, pos[0], flags.has("--yes"));
      break;
    }

    case "dismiss": {
      dismiss(profile, pos[0], opts.get("--reason")!, flags.has("--yes"));
      break;
    }

    case "ledger-add": {
      await ledgerAdd(bx, profile, pos[0], flags.has("--yes"));
      break;
    }

    case "ledger": {
      await ledgerList(bx, profile);
      break;
    }
  }
}

if (import.meta.main) {
  await runMain("boxette", main);
}
