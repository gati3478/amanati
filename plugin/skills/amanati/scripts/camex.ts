#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// camex.ts — a Camex account (forwarders/camex.md): its parcels, a declaration filed or corrected
// through its web form, and the ledger entry for a parcel declared there by hand.
//
//   camex.ts list [--all]                      parcels on their way; --all adds the history
//   camex.ts categories                        the form's package types, for a spec's categoryId
//   camex.ts create <spec.json> [--yes]        a preview; --yes declares it and uploads its invoice
//   camex.ts update <id> <spec.json> [--yes]   the same for a parcel not flown yet, or one not declared yet
//   camex.ts ledger-add <entry.json> [--yes]   record which order lines a parcel holds
//   camex.ts ledger-move <advance> <id> [--yes] a parcel declared in advance, listed under a new id on arrival: its lines move there
//
// The spec is the invoice transcribed as printed, as for any forwarder; forwarders/camex-rulings.md
// says what is declared from it.

import { basename } from "node:path";
import type { Camex } from "./forwarders/camex/camex-client.ts";
import { planCamexFiling, type CamexFacts, type CamexPlan } from "./forwarders/camex/camex-plan.ts";
import {
  CAMEX_ID,
  CAMEX_NAME,
  camexView,
  type CamexParcel,
  type DeclForm,
  type StoredDeclaration,
} from "./forwarders/camex/camex-rules.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { gelText, rateOf, type Line300 } from "./core/customs.ts";
import { AmbiguousWrite, ParcelError } from "./core/errors.ts";
import {
  arrive,
  backfill,
  type FilingPort,
  ledgerForChecks,
  now,
  printLines,
  readEntry,
  record,
  checkHeldLines,
  runFiling,
} from "./forwarders/filing.ts";
import { parseLedgerInput, type LedgerInput } from "./ledger/ledger-entry.ts";
import { ledgerId } from "./ledger/ledger-format.ts";
import { formatMinor, formatMoney } from "./core/money.ts";
import { camexOpener, camexSource } from "./forwarders/parcel-sources.ts";
import { declarePolicy, loadProfile, type Profile } from "./core/profile.ts";
import { normalizeStored, sameTrack } from "./core/track.ts";

const SCRIPT = "camex";

const USAGE: Record<string, Shape> = {
  list: { args: [], flags: ["--all"] },
  categories: { args: [], flags: [] },
  create: { args: ["spec.json"], flags: ["--yes"] },
  update: { args: ["id", "spec.json"], flags: ["--yes"] },
  "ledger-add": { args: ["entry.json"], flags: ["--yes"] },
  "ledger-move": { args: ["advance", "id"], flags: ["--yes"] },
};

// Commands' names before 4.5.0, refused with what replaced them.
const OLD_NAMES = { types: "categories", arrived: "ledger-move" };

const FLAGS: [string, (p: CamexParcel) => boolean][] = [
  ["NOT DECLARED", (p) => p.state === "needs-to-declared"],
  ["freight unpaid", (p) => camexView(p).freightPaid === false],
];

function list(parcels: CamexParcel[], all: boolean): void {
  const shown = parcels.filter((p) => all || p.stage !== "delivered");
  console.log(`${shown.length} parcel${shown.length === 1 ? "" : "s"}${all ? "" : " on their way"}`);
  for (const p of shown) {
    const value = p.declared !== null && p.currency ? formatMoney(p.declared, p.currency) : "-";
    const flags = FLAGS.filter(([, on]) => on(p)).map(([name]) => name);
    console.log(
      [p.id, p.stage, p.track ?? "-", p.shop ?? "-", value, (p.flight || "-") + (p.day ? ` (${p.day})` : ""), ...flags].join("  "),
    );
  }
}

function warn(msg: string): void {
  console.error(`${SCRIPT}: warning: ${msg}`);
}

const row = (p: CamexParcel): string =>
  [p.id, p.stage, p.track ?? "-", p.shop ?? "-", p.declared !== null && p.currency ? formatMoney(p.declared, p.currency) : "-"].join("  ");

// The approval view: the lines from the invoice to the declaration, the parcel against the customs
// line, the form as it will be sent, and on an update what differs from the stored declaration.
function preview(plan: CamexPlan, form: DeclForm, line: Line300, invoice: string | null): void {
  const { declaration: d, fields, ledger } = plan;
  printLines(d.lines);
  console.log(
    `declared ${formatMinor(d.declaredCents)} ${ledger.currency} = ${gelText(d.declaredCents, ledger.currency, line)} GEL at NBG ${rateOf(line, ledger.currency)} (limit ${line.limitGel} GEL)`,
  );
  plan.warnings.forEach(warn);
  console.log(
    JSON.stringify({ ...fields, product_type: `${fields.product_type} (${form.types.get(Number(fields.product_type))})` }, null, 1),
  );
  console.log(invoice === null ? "invoice: the one on file stays" : `invoice: ${invoice}, uploaded once the declaration is stored`);
  if (plan.changes) {
    console.log(
      plan.changes.length
        ? "--- changes against the declaration as Camex has it:"
        : "--- no change against the declaration as Camex has it",
    );
    plan.changes.forEach((x) => console.log(`  ${x}`));
  }
}

const orWhy = <T>(asked: Promise<T>): Promise<T | ParcelError> => asked.catch((e) => (e instanceof ParcelError ? e : Promise.reject(e)));

// The invoice goes up after the declaration, which by then is filed: a failed upload is said and
// repaired by running `update`, never a reason to fail the run. The file Camex then holds is what
// tells, whatever the upload answered: an update's parcel may still hold its old one, and an upload
// whose answer was lost may have been kept.
async function upload(cx: Camex, id: number, track: string, path: string, again: string): Promise<void> {
  const invoice = Bun.file(path);
  const sent = await orWhy(cx.uploadInvoice(id, track, invoice, basename(path)));
  const held = await orWhy(cx.invoiceFile(id));
  if (held instanceof Uint8Array && Buffer.from(held).equals(await invoice.bytes())) {
    console.log(`invoice on file: ${basename(path)}`);
    return;
  }

  if (sent instanceof ParcelError) {
    const not = held instanceof ParcelError ? "may not have gone up" : "did not go up";
    warn(`the declaration is filed, but its invoice ${not} (${sent.message}): ${again}`);
  } else if (held instanceof ParcelError) {
    warn(`the invoice was sent, but the file Camex holds for ${id} could not be read (${held.message}): ${again}`);
  } else {
    warn(`the invoice was sent, but Camex ${held ? "holds another file" : "does not show one on file"} for ${id}: ${again}`);
  }
}

// Camex's own five parts of a filing; filing.ts runs the flow around them.
function filing(cx: Camex, profile: Profile): FilingPort<CamexFacts, CamexPlan> {
  return {
    script: SCRIPT,
    list: "list",
    async facts(cmd, id, spec) {
      if (spec.invoice !== null && !((await Bun.file(spec.invoice).exists()) && Bun.file(spec.invoice).size > 0)) {
        die(`no invoice at ${spec.invoice} (or it is empty)`);
      }

      const parcels = await cx.parcels();
      if (id !== null && !parcels.some((p) => p.id === id)) {
        die(`no parcel ${id} in this account's tabs`);
      }

      const form = await cx.form();
      const line = await camexSource(cx).line();
      const own = profile.forwarders.find((f) => f.id === CAMEX_ID)!;

      return {
        cmd,
        id,
        spec,
        own,
        others: profile.forwarders.filter((f) => f.id !== CAMEX_ID),
        parcels,
        form,
        stored: id === null ? null : await cx.stored(id),
        line,
        policy: declarePolicy(profile),
      };
    },
    plan: planCamexFiling,
    guard(plan, { id }) {
      return checkHeldLines(
        ledgerForChecks(profile),
        plan.ledger.lines.map((l) => l.key),
        id === null ? null : ledgerId(CAMEX_ID, id),
      );
    },
    preview(plan, { form, line, spec }) {
      preview(plan, form, line, spec.invoice);
    },
    async send(plan, facts, specPath) {
      const { cmd, id, spec } = facts;
      // A read that fails after the write must not hide what the write may have done.
      const orNothing = <T>(read: Promise<T>): Promise<T | undefined> =>
        read.catch((e) => (e instanceof ParcelError ? undefined : Promise.reject(e)));
      let unclear: string | null = null;
      try {
        await cx.declare(plan.fields as Record<string, string>);
      } catch (e) {
        if (!(e instanceof AmbiguousWrite)) {
          throw e;
        }

        unclear = e.answer;
      }

      // The parcel as Camex now lists it: a create's id is found by its track code.
      const listed = await orNothing(
        cx.parcels().then((all) => all.find((p) => (id === null ? sameTrack(plan.trackCode, normalizeStored(p.track)) : p.id === id))),
      );
      const filedId = id ?? listed?.id ?? null;
      if (unclear !== null) {
        // Camex may have stored it: the account itself decides, so a second run cannot file it twice.
        const held = id === null ? listed : await orNothing(cx.stored(id));
        if (!held || (id !== null && planCamexFiling({ ...facts, stored: held as StoredDeclaration }).changes!.length)) {
          // An update is safe to send again; a create Camex may hold must not lose its entry.
          if (id === null) {
            record(profile, { ...plan.ledger, at: now(), parcel: null, event: cmd }, SCRIPT, "list");
          }

          die(`${unclear}: the declaration may have been stored: run \`list\` before filing again`);
        }

        console.log(`${unclear}, but Camex holds the declaration`);
      }

      return {
        id: filedId,
        async filed() {
          if (filedId === null) {
            warn(
              `declared, but the list does not show the parcel yet, so its invoice is not uploaded: once \`list\` shows it, \`update <id> ${specPath} --yes\``,
            );
            return false;
          }

          if (spec.invoice !== null) {
            await upload(
              cx,
              filedId,
              plan.trackCode,
              spec.invoice,
              `run \`update ${filedId} ${specPath} --yes\`, or upload it in Camex's web form`,
            );
          }

          console.log(listed ? `filed: ${row(listed)}` : `filed: ${filedId}`);
          return Boolean(listed);
        },
      };
    },
  };
}

// A parcel declared at Camex by hand: the order lines it holds, with Camex's track code and
// declared total. Appended only with --yes.
async function ledgerAdd(parcels: CamexParcel[], profile: Profile, input: LedgerInput, yes: boolean): Promise<void> {
  const p =
    parcels.find((x) => x.id === input.parcel) ??
    die(`no parcel ${input.parcel} in this account's tabs (the history shows only its latest)`);
  // A row waiting for its declaration may still print an amount (the shop's, or a draft's).
  if (p.state === "needs-to-declared" || p.declared === null || p.currency === null) {
    die(`parcel ${p.id} is not declared at ${CAMEX_NAME}: declare it there first`);
  }

  await backfill(
    profile,
    { forwarder: CAMEX_ID, name: CAMEX_NAME, id: p.id, track: p.track, declared: p.declared, currency: p.currency },
    input,
    yes,
    p.stage === "delivered" ? `the history prints no currency: ${p.currency} is its flight's origin's. Check it against the invoice` : null,
  );
}

async function main(): Promise<void> {
  const { cmd, pos, flags } = parseArgs(USAGE, process.argv.slice(2), import.meta.path, OLD_NAMES);
  if (cmd === "update" && !/^\d+$/.test(pos[0]!)) {
    die(`update: id must be a number, got ${pos[0]}`);
  }

  if (cmd === "ledger-move" && !pos.every((x) => /^\d+$/.test(x))) {
    die(`${cmd}: ids are numbers, got ${pos.join(" and ")}`);
  }

  const profile = await loadProfile(process.env);
  const cx = camexOpener.client(profile) ?? die("Camex is not set up: `setup.ts add forwarder camex`");
  if (cmd === "create" || cmd === "update") {
    await runFiling(profile, filing(cx, profile), cmd, pos, flags.has("--yes"));
    return;
  }

  if (cmd === "categories") {
    (await cx.form()).types.forEach((name, id) => console.log(`${id}  ${name}`));
    return;
  }

  // Read before the sign-in: a mistyped path or a malformed entry costs no sign-in.
  const input = cmd === "ledger-add" ? parseLedgerInput(await readEntry(pos[0]!), pos[0]!) : null;
  const parcels = await cx.parcels();
  if (cmd === "ledger-move") {
    const p =
      parcels.find((x) => x.id === Number(pos[1])) ?? die(`no parcel ${pos[1]} in this account's tabs (the history shows only its latest)`);
    await arrive(profile, camexView(p), Number(pos[0]), CAMEX_NAME, flags.has("--yes"));
  } else if (input) {
    await ledgerAdd(parcels, profile, input, flags.has("--yes"));
  } else {
    list(parcels, flags.has("--all"));
  }
}

if (import.meta.main) {
  await runMain("camex", main);
}
