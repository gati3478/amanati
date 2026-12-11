// status.ts — what needs the user, most urgent first: parcels held, undeclared, unpaid, ready or stuck;
// parcels near the 300 GEL line; a Proton Pass token near its end; live parcels the ledger lacks;
// and what mail and an add-on last showed, each source with its age. The skill runs it first on
// every job. It writes nothing.
//
//   status.ts            the forwarders' lists and the ledger, live; mail and an add-on's part as last stored
//   status.ts --all      those live too (a mail search of the last 30 days, an add-on's own command)
//   status.ts --json     {items, sources}

import { basename, join } from "node:path";
import { addons, type Addon } from "./addon.ts";
import { DAY_MS, tbilisiTime } from "./calendar.ts";
import { die, parseArgs, runMain, type Shape } from "./cli.ts";
import { readDismissals, readLedger } from "./ledger-store.ts";
import { mergeLines, sourcesFor } from "./parcel-sources.ts";
import { stillUnfiled } from "./mail-orders.ts";
import { loadProfile, type Profile } from "./profile.ts";
import { tokenDaysLeft, tokenVerdict } from "./checks.ts";
import { readState } from "./state.ts";
import {
  DASHBOARD,
  itemLine,
  ledgerGaps,
  MAIL,
  MAIL_WINDOW_DAYS,
  nearLineItems,
  OLD,
  parcelItems,
  rank,
  STAGE_AGE_DAYS,
  storedItems,
  type Source,
} from "./status-items.ts";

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
      console.error(`status: ${basename(argv[0])} ${argv[1]} failed; its items are as last stored`);
    }
  }
}

async function main(): Promise<void> {
  const { flags } = parseArgs(USAGE, ["status", ...process.argv.slice(2)], import.meta.path);
  const profile = await loadProfile(process.env);
  const on = (await addons()).filter((a) => a.status.has(profile));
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
  const views = (await Promise.all(sources.map((s) => s.parcels()))).flat();
  const line = sources.length ? mergeLines(await Promise.all(sources.map((s) => s.line()))) : null;
  const { state, stale } = readState(process.env, Object.fromEntries(on.map((a) => [a.status.source, a.status.shape])));
  const ledger = readLedger(profile.ledgerPath);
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

  if (flags.has("--json")) {
    console.log(JSON.stringify({ items, sources: notes }, null, 1));
    return;
  }

  const allFresh = !stale && stored.sources.every((s) => s.includes(" as of ") && !s.includes(OLD));
  console.log(`What needs you — ${tbilisiTime(new Date(now))}`);
  if (!items.length) {
    console.log(allFresh ? "Nothing needs you." : "Nothing found in what was read; see the sources below.");
  }

  items.forEach((i) => console.log(`  ${itemLine(i)}`));
  console.log(`(${notes.join("; ")})`);
}

if (import.meta.main) {
  await runMain("status", main);
}
