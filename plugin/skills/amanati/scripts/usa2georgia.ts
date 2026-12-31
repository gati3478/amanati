#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// usa2georgia.ts — a USA2Georgia account (forwarders/usa2georgia.md): its parcels, a declaration
// filed or corrected through its API, the ledger entry for a parcel declared there by hand, and a
// parcel's comment.
//
//   usa2georgia.ts list [--all]                      parcels on their way; --all adds the latest received
//   usa2georgia.ts categories                        its product codes, for a spec's categoryId, with what was filed under each
//   usa2georgia.ts create <spec.json> [--yes]        a preview; --yes adds the parcel, declares it, uploads its invoice, writes its comment
//   usa2georgia.ts update <id> <spec.json> [--yes]   the same for a parcel still expected, or one not declared yet
//   usa2georgia.ts ledger-add <entry.json> [--yes]   record which order lines a parcel holds
//   usa2georgia.ts comment [--yes]                   each parcel on its way with the comment its ledger lines give; --yes writes it where none is, or an earlier entry's
//
// The spec is the invoice transcribed as printed, as for any forwarder;
// forwarders/usa2georgia-rulings.md says what is declared from it.

import { extname } from "node:path";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { gelText, rateOf, type Line300 } from "./core/customs.ts";
import { AmbiguousWrite, ParcelError } from "./core/errors.ts";
import {
  backfill,
  type FilingPort,
  historyForChecks,
  ledgerForChecks,
  printLines,
  readEntry,
  checkHeldLines,
  runFiling,
} from "./forwarders/filing.ts";
import { parseLedgerInput, type LedgerInput } from "./ledger/ledger-entry.ts";
import { ledgerId, type LedgerEntry } from "./ledger/ledger-format.ts";
import { formatMinor, formatMoney, type Currency } from "./core/money.ts";
import { u2gOpener, u2gSource } from "./forwarders/parcel-sources.ts";
import { declarePolicy, loadProfile, type Profile } from "./core/profile.ts";
import type { Usa2Georgia } from "./forwarders/usa2georgia/usa2georgia-client.ts";
import {
  changesAgainst,
  commentAction,
  commentsOf,
  parcelComment,
  planU2gFiling,
  writes,
  type U2gFacts,
  type U2gPlan,
} from "./forwarders/usa2georgia/usa2georgia-plan.ts";
import {
  codeOf,
  holdsTrack,
  U2G_ID,
  U2G_NAME,
  type Flight,
  type Read,
  type Stored,
  type U2gParcel,
} from "./forwarders/usa2georgia/usa2georgia-rules.ts";

const SCRIPT = "usa2georgia";

const USAGE: Record<string, Shape> = {
  list: { args: [], flags: ["--all"] },
  categories: { args: [], flags: [] },
  create: { args: ["spec.json"], flags: ["--yes"] },
  update: { args: ["id", "spec.json"], flags: ["--yes"] },
  "ledger-add": { args: ["entry.json"], flags: ["--yes"] },
  comment: { args: [], flags: ["--yes"] },
};

// A command's name before 4.5.0, refused with what replaced it.
const OLD_NAMES = { codes: "categories" };

function list(shown: U2gParcel[], flights: ReadonlyMap<string, Flight>, all: boolean): void {
  console.log(`${shown.length} parcel${shown.length === 1 ? "" : "s"}${all ? "" : " on their way"}`);
  for (const p of shown) {
    const value = p.declared !== null && p.currency ? formatMoney(p.declared, p.currency) : "-";
    const f = p.flight ? flights.get(p.flight) : undefined;
    const days = f ? [f.left, ...(f.eta ? [`due ${f.eta}`] : [])].join(", ") : null;
    const flight = p.flight ? p.flight + (days ? ` (${days})` : "") : "-";
    console.log([p.id, p.stage, p.track ?? "-", p.shop ?? "-", value, p.origin, flight, ...(p.priced ? [] : ["NOT DECLARED"])].join("  "));
  }
}

async function ledgerAdd(parcels: U2gParcel[], profile: Profile, input: LedgerInput, yes: boolean): Promise<void> {
  const p =
    parcels.find((x) => x.id === input.parcel) ??
    die(`no parcel ${input.parcel} in this account's lists (of the received, only the latest are read)`);
  if (!p.priced) {
    die(`parcel ${p.id} is not declared at ${U2G_NAME}: declare it there first`);
  }

  if (p.declared === null || p.currency === null) {
    die(`parcel ${p.id} is declared in a currency this skill holds no rate for (its warehouse is ${p.origin})`);
  }

  await backfill(
    profile,
    { forwarder: U2G_ID, name: U2G_NAME, id: p.id, track: p.track, declared: p.declared, currency: p.currency },
    input,
    yes,
  );
}

function warn(msg: string): void {
  console.error(`${SCRIPT}: warning: ${msg}`);
}

// Every product code with its name and, under it, the titles the ledger has filed there under
// that code: the precedent for a new item's code.
function codes(all: ReadonlyMap<string, string>, profile: Profile): void {
  const filed = new Map<string, Set<string>>();
  for (const entry of ledgerForChecks(profile).values()) {
    for (const l of entry.forwarder === U2G_ID ? entry.lines : []) {
      const code = codeOf(l.categoryId);
      if (code !== null) {
        filed.set(code, (filed.get(code) ?? new Set()).add(l.title));
      }
    }
  }

  for (const [code, name] of [...all].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${code}  ${name}`);
    filed.get(code)?.forEach((title) => console.log(`      filed: ${title}`));
  }
}

const items = (plan: U2gPlan, all: ReadonlyMap<string, string>): string[] =>
  plan.body.items.map((i) => `  ${i.code} ${all.get(i.code)}: ${i.unitCount} × ${formatMinor(i.unitPrice)}`);

// The approval view: the lines from the invoice to the declaration, the parcel against the customs
// line, the declaration as it will be sent, and on an update what differs from the stored one.
function preview(plan: U2gPlan, all: ReadonlyMap<string, string>, line: Line300, invoice: string | null, onFile: number): void {
  const { declaration: d, body, ledger } = plan;
  printLines(d.lines);
  console.log(
    `declared ${formatMinor(d.declaredCents)} ${ledger.currency} = ${gelText(d.declaredCents, ledger.currency, line)} GEL at NBG ${rateOf(line, ledger.currency)} (limit ${line.limitGel} GEL)`,
  );
  plan.warnings.forEach(warn);
  console.log(`track code ${plan.trackCode}, warehouse ${body.country}, shop ${body.shipperName} (${body.shipper})`);
  items(plan, all).forEach((x) => console.log(x));
  const held = onFile ? ` (${onFile} already on file stay${onFile === 1 ? "s" : ""})` : "";
  console.log(
    invoice === null
      ? `invoice: none uploaded${held}`
      : `invoice: ${invoice}, uploaded once the declaration is stored, for the site's AI to read${held}`,
  );
  console.log(`comment: ${JSON.stringify(plan.comment)}, written last unless the parcel has its own`);
  if (plan.changes) {
    console.log(
      plan.changes.length
        ? `--- changes against the declaration as ${U2G_NAME} has it:`
        : `--- no change against the declaration as ${U2G_NAME} has it`,
    );
    plan.changes.forEach((x) => console.log(`  ${x}`));
  }
}

// The invoice goes up after the declaration, which by then is filed: the site's AI reading is
// printed beside what was declared, and a difference or a failed upload is a warning, never a
// reason to fail the run (forwarders/usa2georgia-rulings.md).
async function upload(ug: Usa2Georgia, id: number, path: string, declared: number, currency: Currency, again: string): Promise<void> {
  let reading: Read[] | null;
  try {
    reading = await ug.uploadInvoice(id, await Bun.file(path).bytes(), extname(path).slice(1).toLowerCase());
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    // Sending it again would add a second file if this one went up: the parcel's own count says.
    const onFile = await ug.files(id).catch(() => null);
    warn(
      `the declaration is filed, but its invoice may not have gone up (${e.message}): the parcel has ${onFile ?? "an unknown number of"} file${onFile === 1 ? "" : "s"} on record; if this one is not among them, ${again}`,
    );
    return;
  }

  console.log("invoice on file");
  if (!reading?.length) {
    console.log("the site's AI gave no reading of it");
    return;
  }

  console.log("the site's AI read it as:");
  reading.forEach((r) => console.log(`  ${r.category}: ${r.unitCount} × ${r.unitPrice === null ? "?" : formatMinor(r.unitPrice)}`));
  const total = reading.reduce((s, r) => s + (r.unitPrice ?? 0) * r.unitCount, 0);
  if (reading.some((r) => r.unitPrice === null) || total !== declared) {
    warn(
      `the site's AI reads the invoice at ${formatMoney(total, currency)}, the declaration is ${formatMoney(declared, currency)}: look at both; \`update\` corrects the declaration`,
    );
  }
}

// The parcel's card shows a declaration only by its codes' names: the comment says what is inside
// (forwarders/usa2georgia-rulings.md). Informative only: the user's own text is kept, and a failure
// is a warning naming the command that writes it, never a failed filing. `written`: what the parcel's
// ledger entries gave it.
async function writeComment(ug: Usa2Georgia, id: number, ours: string, written: ReadonlySet<string>): Promise<void> {
  try {
    const current = await ug.comment(id);
    const action = commentAction(current, ours, written);
    if (writes(action)) {
      await ug.setComment(id, ours);
      console.log(`comment on file: ${JSON.stringify(ours)}${current === null ? "" : `, in place of ${JSON.stringify(current)}`}`);
    } else {
      console.log(
        action === "already set" ? "comment already on file" : `comment kept: the parcel has its own, ${JSON.stringify(current)}`,
      );
    }
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    warn(`the declaration is filed, but its comment may not be on file (${e.message}): \`comment --yes\` writes it`);
  }
}

// Every parcel on its way with the comment its latest ledger entry gives it, and what --yes does
// there: write it where the parcel has none or an earlier entry's, keep the user's own. A parcel's own
// answer is read before its write, since the user may have typed one after the lists were read, and after it.
async function comments(ug: Usa2Georgia, parcels: U2gParcel[], history: ReadonlyMap<string, LedgerEntry[]>, yes: boolean): Promise<void> {
  const onTheirWay = parcels.filter((p) => p.stage !== "delivered");
  const todo: { id: number; ours: string; written: ReadonlySet<string> }[] = [];
  console.log(`${onTheirWay.length} parcel${onTheirWay.length === 1 ? "" : "s"} on their way`);
  for (const p of onTheirWay) {
    const entries = history.get(ledgerId(U2G_ID, p.id)) ?? [];
    const current = p.comment;
    const ours = entries.length ? parcelComment(entries.at(-1)!.lines) : null;
    const written = commentsOf(entries);
    const action = ours === null ? "not in ledger" : commentAction(current, ours, written);
    console.log(
      [
        p.id,
        p.track ? `…${p.track.slice(-4)}` : "-",
        current === null ? "-" : JSON.stringify(current),
        ours === null ? "-" : JSON.stringify(ours),
        action,
      ].join("  "),
    );
    if (ours !== null && writes(action)) {
      todo.push({ id: p.id, ours, written });
    }
  }

  if (!todo.length || !yes) {
    console.log(todo.length ? "nothing sent: on the user's yes, run it again with --yes" : "nothing to write");
    return;
  }

  let missing = 0;
  for (const { id, ours, written } of todo) {
    try {
      const current = await ug.comment(id);
      const action = commentAction(current, ours, written);
      if (action === "kept (yours)") {
        warn(`parcel ${id}: its comment is ${JSON.stringify(current)} since the lists were read: nothing written over it`);
        continue;
      } else if (writes(action)) {
        await ug.setComment(id, ours);
      }
    } catch (e) {
      if (!(e instanceof ParcelError)) {
        throw e;
      }

      warn(`parcel ${id}: ${e.message}`);
    }

    // Read back after any answer: an unclear one may have stored it.
    const holds = await ug.comment(id).catch((e) => (e instanceof ParcelError ? undefined : Promise.reject(e)));
    missing += holds === ours ? 0 : 1;
    console.log(
      `${id}: ${holds === ours ? "holds it" : holds === undefined ? "could not be read back" : holds === null ? "holds no comment" : `holds ${JSON.stringify(holds)}`}`,
    );
  }

  if (missing) {
    die(`${missing} of ${todo.length} comment${todo.length === 1 ? "" : "s"} not confirmed on file: \`comment\` shows where each stands`);
  }
}

// USA2Georgia's own five parts of a filing; filing.ts runs the flow around them.
function filing(ug: Usa2Georgia, profile: Profile): FilingPort<U2gFacts, U2gPlan> {
  // The parcel an update names, as the lists read for the facts show it.
  const listed = ({ id, parcels }: U2gFacts): U2gParcel | null => (id === null ? null : (parcels.find((p) => p.id === id) ?? null));
  return {
    script: SCRIPT,
    list: "list",
    async facts(cmd, id, spec) {
      if (spec.invoice !== null && !((await Bun.file(spec.invoice).exists()) && Bun.file(spec.invoice).size > 0)) {
        die(`no invoice at ${spec.invoice} (or it is empty)`);
      }

      const parcels = await ug.parcels();
      const parcel = id === null ? null : (parcels.find((p) => p.id === id) ?? die(`no parcel ${id} in this account's lists`));
      // A parcel never declared holds nothing: there is no declaration of it to read.
      const NONE: Stored = { shop: null, items: [] };

      const all = await ug.codes();
      const line = await u2gSource(ug).line();
      const own = profile.forwarders.find((f) => f.id === U2G_ID)!;
      return {
        cmd,
        id,
        spec,
        own,
        others: profile.forwarders.filter((f) => f.id !== U2G_ID),
        parcels,
        codes: all,
        shops: await ug.shops(spec.shop),
        stored: parcel ? (parcel.priced ? await ug.stored(parcel.id) : NONE) : null,
        line,
        policy: declarePolicy(profile),
      };
    },
    plan: planU2gFiling,
    guard(plan, { id }) {
      return checkHeldLines(
        ledgerForChecks(profile),
        plan.ledger.lines.map((l) => l.key),
        id === null ? null : ledgerId(U2G_ID, id),
      );
    },
    async preview(plan, facts) {
      const parcel = listed(facts);
      preview(plan, facts.codes, facts.line, facts.spec.invoice, parcel?.priced ? await ug.files(parcel.id) : 0);
    },
    async send(plan, { id, spec }, specPath) {
      // Read before anything is sent: a ledger that cannot be read must not stop a filing midway.
      const written = commentsOf(id === null ? [] : (historyForChecks(profile).get(ledgerId(U2G_ID, id)) ?? []));
      // A read that fails after a write must not hide what the write may have done.
      const orNothing = <T>(read: Promise<T>): Promise<T | undefined> =>
        read.catch((e) => (e instanceof ParcelError ? undefined : Promise.reject(e)));
      let filedId = id;
      if (filedId === null) {
        let sent = "the track code was sent";
        try {
          await ug.addTrack(plan.trackCode, plan.body.country);
        } catch (e) {
          if (!(e instanceof AmbiguousWrite)) {
            throw e;
          }

          sent = e.answer;
        }

        // The new parcel's id is found by its track code: the account itself says whether it was added.
        const added = (await orNothing(ug.parcels()))?.find((p) => holdsTrack(p, plan.trackCode));
        filedId =
          added?.id ??
          die(
            `${sent}, but the parcel was not found in the lists, and nothing is declared: run \`list\`; if it shows the parcel, \`update <id> ${specPath} --yes\` declares it, else run this again`,
          );
      }

      const parcelId = filedId;
      const again = `\`update ${parcelId} ${specPath} --yes\``;
      try {
        await ug.declare(parcelId, plan.body);
      } catch (e) {
        if (!(e instanceof ParcelError)) {
          throw e;
        }

        // The site may hold it: its stored declaration decides. Sending it again is safe either way.
        const unclear = e instanceof AmbiguousWrite ? e.answer : null;
        const held = unclear === null ? undefined : await orNothing(ug.stored(parcelId));
        if (!held || changesAgainst(held, plan.body).length) {
          const left = id === null ? `parcel ${parcelId} is added but not declared` : `parcel ${parcelId} is as it was`;
          die(
            unclear === null
              ? `${e.message}: ${left}: once what it names is fixed, run ${again}`
              : `${unclear}: parcel ${parcelId}${id === null ? " is added, and" : ":"} its declaration may not be stored: run ${again}, which declares it again`,
          );
        }

        console.log(`${unclear}, but ${U2G_NAME} holds the declaration`);
      }

      return {
        id: parcelId,
        async filed() {
          if (spec.invoice !== null) {
            await upload(
              ug,
              parcelId,
              spec.invoice,
              plan.declaration.declaredCents,
              plan.ledger.currency,
              `run ${again}, or upload it at its site`,
            );
          }

          await writeComment(ug, parcelId, plan.comment, written);
          // No answer to a write has been seen, and whether the upload's reading touches the declaration
          // is not known: what the site now holds is read back once.
          const holds = await orNothing(ug.stored(parcelId));
          const drift = holds ? changesAgainst(holds, plan.body) : ["it could not be read back"];
          if (drift.length) {
            warn(
              `the declaration ${U2G_NAME} now holds is not the one sent (${drift.join("; ")}): look at it at its site; ${again} sends it again`,
            );
          }

          console.log(
            `filed: ${[parcelId, plan.trackCode, plan.body.shipperName, formatMoney(plan.declaration.declaredCents, plan.ledger.currency)].join("  ")}`,
          );
          // The list shows it: a create stops above unless the lists have the new parcel, and an
          // update's was found there for the facts.
          return true;
        },
      };
    },
  };
}

async function main(): Promise<void> {
  const { cmd, pos, flags } = parseArgs(USAGE, process.argv.slice(2), import.meta.path, OLD_NAMES);
  if (cmd === "update" && !/^\d+$/.test(pos[0]!)) {
    die(`update: id must be a number, got ${pos[0]}`);
  }

  const profile = await loadProfile(process.env);
  const ug = u2gOpener.client(profile) ?? die("USA2Georgia is not set up: `setup.ts add forwarder usa2georgia`");
  if (cmd === "create" || cmd === "update") {
    await runFiling(profile, filing(ug, profile), cmd, pos, flags.has("--yes"));
    return;
  }

  if (cmd === "categories") {
    codes(await ug.codes(), profile);
    return;
  }

  if (cmd === "comment") {
    const history = historyForChecks(profile);
    await comments(ug, await ug.parcels(), history, flags.has("--yes"));
    return;
  }

  // Read before the sign-in: a mistyped path or a malformed entry costs no sign-in.
  const input = cmd === "ledger-add" ? parseLedgerInput(await readEntry(pos[0]!), pos[0]!) : null;
  const parcels = await ug.parcels();
  if (input) {
    await ledgerAdd(parcels, profile, input, flags.has("--yes"));
  } else {
    const all = flags.has("--all");
    const shown = parcels.filter((p) => all || p.stage !== "delivered");
    list(shown, shown.some((p) => p.flight) ? await ug.flights() : new Map(), all);
  }
}

if (import.meta.main) {
  await runMain("usa2georgia", main);
}
