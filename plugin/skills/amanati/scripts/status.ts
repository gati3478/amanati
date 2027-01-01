#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// status.ts — what needs the user, most urgent first: parcels held, undeclared, unpaid, ready or stuck;
// parcels near the 300 GEL line; a Proton Pass token near its end; live parcels the ledger lacks;
// and what mail and an add-on last showed, each source with its age. The skill runs it first on
// every job. It writes the dashboard from what it reads (dashboard-write.ts), and nothing else.
// While a live parcel with no order on record waits at a forwarder that lists a parcel another
// carrier took over as a new one, it asks the carriers' own trackers (carrier-track.ts) about the
// parcels expected there, and keeps their answers.
//
//   status.ts            the forwarders' lists and the ledger, live; mail and an add-on's part as last stored
//   status.ts --all      those live too (a mail search of the last 30 days, an add-on's own command)
//   status.ts --json     {items, sources}, and handOver: the moment of a dashboard to hand over

import { basename, join } from "node:path";
import { addons, type Addon } from "./addon/addon.ts";
import { ensureCacheDir } from "./core/cache.ts";
import { tbilisiTime } from "./core/calendar.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { BUN_FLAGS } from "./core/launch.ts";
import { handOverLine, readsOf, writeDashboard, type Written } from "./dashboard/dashboard-write.ts";
import { DASHBOARD_FOLDER } from "./dashboard/hand-over.ts";
import { readDismissals, readEndedFilings, readLedger, readRecordedDays } from "./ledger/ledger-store.ts";
import { carrierOf } from "./core/carriers.ts";
import { sourcesFor } from "./forwarders/parcel-sources.ts";
import { sweepJobs } from "./mail/gmail-ask.ts";
import { stillUnfiled } from "./mail/mail-orders.ts";
import { monthBack } from "./mail/mail-search.ts";
import { loadProfile, type Profile, throughGmail } from "./core/profile.ts";
import { headlessBrowser, tokenDaysLeft, tokenVerdict } from "./setup/checks.ts";
import { readState, saveState, type State } from "./core/state.ts";
import { lookUpHandoffs } from "./browser/carrier-track.ts";
import { readWaiting } from "./mail/waiting-store.ts";
import type { LedgerEntry, Dismissal } from "./ledger/ledger-format.ts";
import type { ParcelView } from "./core/parcel.ts";
import {
  DASHBOARD,
  handoffCandidates,
  type Handoff,
  itemLine,
  ledgerGaps,
  lookedHandoffs,
  MAIL,
  nearLineItems,
  OLD,
  oneFixEach,
  parcelItems,
  rank,
  STAGE_AGE_DAYS,
  storedHandoffs,
  storedItems,
  type Source,
} from "./core/status-items.ts";

const USAGE: Record<string, Shape> = { status: { args: [], flags: ["--all", "--json"] } };

// The sources this profile has: mail with a mailbox, an add-on's where the profile configures it,
// and the dashboard, whose local page every profile has.
const sourcesOf = (p: Profile, on: Addon[]): Source[] => [
  ...(p.mailboxes.length > 0 ? [MAIL] : []),
  ...on.map(({ status: s }): Source => ({ name: s.source, never: s.never, refresh: s.refresh, texts: s.texts })),
  DASHBOARD,
];

// How long a search the session made stands for the one --all would start.
const SEARCHED_LATELY_MS = 60 * 60_000;

// A mailbox only the session can read has its search made there, in several runs: a line names it.
function sayMailSearch(profile: Profile): void {
  const { at } = readWaiting(profile.ledgerPath);
  if (at === null || Date.now() - Date.parse(at) > SEARCHED_LATELY_MS) {
    const names = profile.mailboxes.filter(throughGmail).map((m) => m.name);
    console.error(
      `status: mail is not searched here, since mailbox ${names.join(", ")} is read through the session's own Gmail tools: run \`mail.ts find --since ${monthBack(new Date())}\` until it asks for no more calls, then \`status.ts\`, which shows what it found`,
    );
  }
}

// The mail search and an add-on's command store their results as they run; status then reads
// them. Their stderr passes through as it is written, so a wait for a sign-in is said while it waits.
async function refresh(mail: boolean, on: Addon[]): Promise<void> {
  const runs = [
    ...(mail ? [[join(import.meta.dir, "mail.ts"), "find", "--since", monthBack(new Date())]] : []),
    ...on.map((a) => a.status.command),
  ];
  for (const argv of runs) {
    const child = Bun.spawn([process.execPath, ...BUN_FLAGS, ...argv], { stdout: "ignore", stderr: "inherit" });
    if ((await child.exited) !== 0) {
      console.error(`status: ${basename(argv[0]!)} ${argv[1]} failed; its items are as last stored`);
    }
  }
}

// The hand-offs that may tie a parcel with no order on record to an expected one: those kept, and
// those its carrier's tracker shows for a code not yet settled. A tracker that cannot be read is a
// line, and its parcel stays one with no order on record.
async function handoffsFor(
  profile: Profile,
  views: ParcelView[],
  ledger: Map<string, LedgerEntry>,
  dismissed: Dismissal[],
  kept: State["handoffs"],
  now: number,
): Promise<Handoff[]> {
  const { known, ask } = storedHandoffs(kept, handoffCandidates(views, ledger, dismissed), now);
  if (!ask.length) {
    return known;
  }

  const carriers = [...new Set(ask.map((code) => carrierOf(code)!.name))];
  const trackers = `${carriers.map((name) => `${name}'s`).join(" and ")} tracker${carriers.length === 1 ? "" : "s"}`;
  console.error(`status: asking ${trackers} whether it handed ${ask.length} parcel${ask.length === 1 ? "" : "s"} to another carrier`);
  const looked = await lookUpHandoffs(headlessBrowser(profile) ?? profile.browser.chromium, ask);
  if (looked.found.length || looked.notHandedOn.length) {
    saveState("handoffs", lookedHandoffs(kept, looked.found, looked.notHandedOn, now));
  }

  for (const f of looked.failed) {
    console.error(`status: ${f.carrier}'s tracker could not be read (${f.why}); a parcel it handed on is not matched`);
  }

  return [...known, ...looked.found];
}

async function main(): Promise<void> {
  const { flags } = parseArgs(USAGE, ["status", ...process.argv.slice(2)], import.meta.path);
  sweepJobs();
  const profile = await loadProfile(process.env);
  const installed = await addons();
  const on = installed.filter((a) => a.status.has(profile));
  const parts = sourcesOf(profile, on);
  if (flags.has("--all")) {
    const bySession = profile.mailboxes.some(throughGmail);
    if (bySession) {
      sayMailSearch(profile);
    }

    await refresh(parts.includes(MAIL) && !bySession, on);
  }

  // A token's last day, as setup recorded it: under thirty days, doctor's fix is the user's errand
  // here too. Past it, every sign-in would fail first, so it is said before any is tried.
  const now = Date.now();
  const token = tokenVerdict(profile.secrets, profile.tokenExpires, now);
  if (token && profile.tokenExpires && tokenDaysLeft(profile.tokenExpires, now) < 0) {
    die(`${token.name}: ${token.fact} — ${token.fix}`);
  }

  const sources = sourcesFor(profile);
  const reads = sources.length ? readsOf(profile, sources) : null;
  // The dashboard is written from these same reads; a write that fails is one line, never status's end.
  const written: Promise<Written | Error | null> = reads
    ? writeDashboard(profile, sources, reads, { installed, opts: new Map(), out: join(ensureCacheDir(), DASHBOARD_FOLDER) }).catch(
        (e: unknown) => (e instanceof Error ? e : new Error(String(e))),
      )
    : Promise.resolve(null);
  const { parcels: views, line, ledger } = reads ? await reads : { parcels: [], line: null, ledger: readLedger(profile.ledgerPath) };
  const write = await written;
  if (write instanceof Error) {
    console.error(`status: dashboard not written: ${write.message.replace(/^not written: /, "")}`);
  }

  const { state, stale } = readState(process.env, Object.fromEntries(on.map((a) => [a.status.source, a.status.shape])));
  const dismissed = readDismissals(profile.ledgerPath);
  const mail = parts.includes(MAIL) ? readWaiting(profile.ledgerPath) : undefined;
  const stored = storedItems({ ...state, mail }, now, stillUnfiled(ledger, dismissed), parts);
  const handoffs = await handoffsFor(profile, views, ledger, dismissed, state.handoffs, now);

  const items = rank(
    oneFixEach([
      ...parcelItems(views, readRecordedDays(profile.ledgerPath), now, STAGE_AGE_DAYS),
      ...(line ? nearLineItems(views, line) : []),
      ...ledgerGaps(views, ledger, dismissed, undefined, handoffs, readEndedFilings(profile.ledgerPath)),
      ...(token?.state === "fix"
        ? [{ kind: "token" as const, name: token.name, text: token.fact, hint: token.fix ?? null, since: null }]
        : []),
      ...stored.items,
    ]),
  );
  const notes = stale ? [...stored.sources, stale] : stored.sources;

  const handOver = write instanceof Error || write === null || !write.handOver ? null : write;
  if (flags.has("--json")) {
    console.log(JSON.stringify({ items, sources: notes, ...(handOver ? { handOver: handOver.at } : {}) }, null, 1));
    return;
  }

  const allFresh = !stale && stored.sources.every((s) => s.includes(" as of ") && !s.includes(OLD));
  console.log(`What needs you — ${tbilisiTime(new Date(now))}`);
  if (!items.length) {
    console.log(allFresh ? "Nothing needs you." : "Nothing found in what was read; see the sources below.");
  }

  items.forEach((i) => console.log(`  ${itemLine(i)}`));
  console.log(`(${notes.join("; ")})`);
  if (handOver) {
    console.log(handOverLine(handOver));
  }
}

if (import.meta.main) {
  await runMain("status", main);
}
