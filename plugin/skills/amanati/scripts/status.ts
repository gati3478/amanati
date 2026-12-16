// status.ts — what needs the user, most urgent first: parcels held, undeclared, unpaid, ready or stuck;
// parcels near the 300 GEL line; a Proton Pass token near its end; live parcels the ledger lacks;
// and what mail and an add-on last showed, each source with its age. The skill runs it first on
// every job. It writes the dashboard from what it reads (dashboard-write.ts), and nothing else.
//
//   status.ts            the forwarders' lists and the ledger, live; mail and an add-on's part as last stored
//   status.ts --all      those live too (a mail search of the last 30 days, an add-on's own command)
//   status.ts --json     {items, sources}, and handOver: the moment of a dashboard to hand over

import { basename, join } from "node:path";
import { addons, type Addon } from "./addon/addon.ts";
import { ensureCacheDir } from "./core/cache.ts";
import { DAY_MS, tbilisiTime } from "./core/calendar.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { DASHBOARD_FOLDER, handOverLine, readsOf, writeDashboard, type Written } from "./dashboard/dashboard-write.ts";
import { readDismissals, readLedger } from "./ledger/ledger-store.ts";
import { sourcesFor } from "./forwarders/parcel-sources.ts";
import { stillUnfiled } from "./mail/mail-orders.ts";
import { MAIL_WINDOW_DAYS } from "./mail/mail-search.ts";
import { loadProfile, type Profile } from "./core/profile.ts";
import { tokenDaysLeft, tokenVerdict } from "./setup/checks.ts";
import { readState } from "./core/state.ts";
import {
  DASHBOARD,
  itemLine,
  ledgerGaps,
  MAIL,
  nearLineItems,
  OLD,
  parcelItems,
  rank,
  STAGE_AGE_DAYS,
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

// The mail search and an add-on's command store their results as they run; status then reads
// them. Their stderr passes through as it is written, so a wait for a sign-in is said while it waits.
async function refresh(mail: boolean, on: Addon[]): Promise<void> {
  const since = new Date(Date.now() - MAIL_WINDOW_DAYS * DAY_MS).toISOString().slice(0, 10);
  const runs = [...(mail ? [[join(import.meta.dir, "mail.ts"), "find", "--since", since]] : []), ...on.map((a) => a.status.command)];
  for (const argv of runs) {
    const child = Bun.spawn([process.execPath, ...argv], { stdout: "ignore", stderr: "inherit" });
    if ((await child.exited) !== 0) {
      console.error(`status: ${basename(argv[0]!)} ${argv[1]} failed; its items are as last stored`);
    }
  }
}

async function main(): Promise<void> {
  const { flags } = parseArgs(USAGE, ["status", ...process.argv.slice(2)], import.meta.path);
  const profile = await loadProfile(process.env);
  const installed = await addons();
  const on = installed.filter((a) => a.status.has(profile));
  const parts = sourcesOf(profile, on);
  if (flags.has("--all")) {
    await refresh(parts.includes(MAIL), on);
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
  const stored = storedItems(state, now, stillUnfiled(ledger, dismissed), parts);

  const items = rank([
    ...parcelItems(views, now, STAGE_AGE_DAYS),
    ...(line ? nearLineItems(views, line) : []),
    ...ledgerGaps(views, ledger, dismissed),
    ...(token?.state === "fix"
      ? [{ kind: "token" as const, name: token.name, text: token.fact, hint: token.fix ?? null, since: null }]
      : []),
    ...stored.items,
  ]);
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
