// dashboard-write.ts — the dashboard's two files, from reads a command already makes: dashboard.ts
// refresh and status.ts each pass theirs, so neither reads a forwarder twice. dashboard.json holds one
// {rows, meta} per dataset of dashboard-data.ts; dashboard.html is the page that draws them as one
// local file (dashboard-page.ts), an add-on's panel in it. Both are for their owner alone, and
// neither is written when free text in the data carries a full track code, a room code, a
// mailbox's login or an email address.

import { readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { addons, type Addon } from "../addon/addon.ts";
import { ensureCacheDir } from "../core/cache.ts";
import { die } from "../core/cli.ts";
import { SKILL_DIR } from "../core/dirs.ts";
import type { Line300 } from "../core/customs.ts";
import { buildDashboard, leaksIn, mergeExtras, type Extras, type Secret } from "./dashboard-data.ts";
import { localPage, readLook, withPanels } from "./dashboard-page.ts";
import { writeOwnerOnly } from "../core/files.ts";
import type { LedgerEntry } from "../ledger/ledger-format.ts";
import { readDismissals, readEndedFilings, readLedger, readRecordedDays } from "../ledger/ledger-store.ts";
import type { Landing, ParcelSource, ParcelView } from "../core/parcel.ts";
import { inAir } from "./flights.ts";
import { mergeLines, sourcesFor } from "../forwarders/parcel-sources.ts";
import type { Profile } from "../core/profile.ts";
import { readState, saveState } from "../core/state.ts";
import { keptHandoffs } from "../core/status-items.ts";
import { readWaiting } from "../mail/waiting-store.ts";

export const DASHBOARD_FOLDER = "dashboard"; // in the cache: both files are rebuilt by the next write
const DATA_FILE = "dashboard.json"; // one file for every dataset: one upload, and each dataset's loader picks its own part
const PAGE_FILE = "dashboard.html";
// The page's source, its look and the local page's `dash`, shipped beside the scripts.
const SHIPPED = join(SKILL_DIR, "dashboard");
export const shipped = (name: string): string => readFileSync(join(SHIPPED, name), "utf8");

export type DashboardReads = { parcels: ParcelView[]; line: Line300; ledger: Map<string, LedgerEntry>; landings?: Landing[] };
export type Written = { page: string; file: string; at: string; datasets: ReturnType<typeof buildDashboard>; handOver: boolean };

// While a page of the user's waits for the data (the profile's [dashboard] url), or is still to be
// made for them (no url, and none declined), the cache's dashboard folder holds this file: the
// export's moment, its data file, and `update` or `make`. hooks/stop.sh reads it; `dashboard.ts
// handed <moment>` takes it away.
const HAND_OVER_FILE = "hand-over";
const handOverPath = (): string => join(ensureCacheDir(), DASHBOARD_FOLDER, HAND_OVER_FILE);

// The line a command prints after a write that leaves a hand-over: the moment in it is what the
// Stop hook knows the session by.
export const handOverLine = (w: Written): string | null => (w.handOver ? `dashboard written ${w.at}, to hand over` : null);

// Every forwarder's list, then their limits on the sign-in the lists made, the landings of those
// that tell them apart while one of their parcels flies to an expected day, and the ledger as it is.
export const readsOf = (profile: Profile, sources: ParcelSource[]): Promise<DashboardReads> =>
  Promise.all(sources.map((f) => f.parcels())).then(async (parcels) => ({
    parcels: parcels.flat(),
    line: mergeLines(await Promise.all(sources.map((f) => f.line()))),
    landings: (
      await Promise.all(sources.map((f, n) => (f.landings && parcels[n]!.some((v) => inAir(v) && v.eta) ? f.landings() : [])))
    ).flat(),
    ledger: readLedger(profile.ledgerPath),
  }));

// `reads` may still be on their way: an add-on's part starts at once, on the same promise. The room
// codes wait for them, on the sign-in the lists made. `at`, the export's moment, is when the reads are in.
export async function writeDashboard(
  profile: Profile,
  sources: ParcelSource[],
  reads: Promise<DashboardReads>,
  on: { installed: Addon[]; opts: Map<string, string>; out: string },
): Promise<Written> {
  const read = reads.then((r) => ({ parcels: r.parcels, ledger: r.ledger, sources, at: new Date().toISOString() }));
  const [input, line, landings, added, rooms] = await Promise.all([
    read,
    reads.then((r) => r.line),
    reads.then((r) => r.landings ?? []),
    Promise.all(on.installed.map((a) => a.dashboard.extras(profile, on.opts, read))),
    reads.then(() => Promise.all(sources.map((f) => f.secrets()))),
  ]);
  const at = input.at;
  // Without an add-on the months and its rows stay empty; the parcels need none.
  const extras = mergeExtras(added.filter((e): e is Extras => e !== null));
  // An add-on with a part in the data has its panel in the page.
  const panels = on.installed.filter((_, n) => added[n] !== null).map((a) => a.dashboard.panel());

  const of = (kind: Secret["kind"], values: (string | null)[]): Secret[] =>
    values.filter((v): v is string => v !== null).map((value) => ({ kind, value }));
  const secrets = [
    ...of("track code", [
      ...input.parcels.flatMap((p) => [p.track, p.alias ?? null]),
      ...[...input.ledger.values()].map((e) => e.trackCode),
    ]),
    ...of("room code", [...rooms.flat(), ...profile.forwarders.flatMap((f) => f.roomCodes)]),
    ...of(
      "mailbox login",
      profile.mailboxes.map((m) => m.user.split("@")[0]!),
    ),
  ];

  // Without a mailbox there is no mail to search, so none is owed.
  const { state } = readState();
  const mail = profile.mailboxes.length ? readWaiting(profile.ledgerPath) : { at, unfiled: [] };
  const datasets = buildDashboard({
    parcels: input.parcels,
    forwarders: profile.forwarders,
    line,
    ledger: input.ledger,
    dismissed: readDismissals(profile.ledgerPath),
    recorded: readRecordedDays(profile.ledgerPath),
    mail,
    handoffs: keptHandoffs(state.handoffs),
    ended: readEndedFilings(profile.ledgerPath),
    secrets,
    landings,
    extras,
    at,
  });

  const leaks = leaksIn(datasets, secrets);
  if (leaks.length) {
    die(`not written: ${leaks.join("; ")}. Fix the text at its source, then refresh again`);
  }

  const file = resolve(on.out, DATA_FILE);
  const page = resolve(on.out, PAGE_FILE);
  writeOwnerOnly(file, JSON.stringify(datasets));
  writeOwnerOnly(
    page,
    localPage(
      withPanels(shipped("index.html"), panels),
      readLook(profile.dashboardLook ? readFileSync(profile.dashboardLook, "utf8") : shipped("look.json")),
      shipped("local.js"),
      datasets,
    ),
  );
  saveState("dashboard", { at });

  const handOver = profile.dashboardUrl !== null || profile.dashboardOffer;
  if (handOver) {
    writeOwnerOnly(handOverPath(), `${at}\n${file}\n${profile.dashboardUrl ? "update" : "make"}\n`);
  } else {
    rmSync(handOverPath(), { force: true });
  }

  return { page, file, at, datasets, handOver };
}

// The hand-over of the data written at `at` is done: its file goes, unless a later write left its own.
export function handed(at: string): "handed" | "newer" | "none" {
  const path = handOverPath();
  let left: string;
  try {
    left = readFileSync(path, "utf8").split("\n")[0]!;
  } catch {
    return "none";
  }

  if (left !== at) {
    return "newer";
  }

  rmSync(path, { force: true });
  return "handed";
}

// After a ledger write that took the user's yes: the dashboard is written anew, from lists read
// again, where one was written before. A write that fails is one line on stderr, under the running
// command's name: the ledger write it follows has succeeded, and its exit says so.
export async function rewriteDashboard(profile: Profile): Promise<void> {
  const sources = sourcesFor(profile);
  if (!readState().state.dashboard || !sources.length) {
    return;
  }

  try {
    const out = join(ensureCacheDir(), DASHBOARD_FOLDER);
    const w = await writeDashboard(profile, sources, readsOf(profile, sources), { installed: await addons(), opts: new Map(), out });
    const line = handOverLine(w);
    if (line) {
      console.log(line);
    }
  } catch (e) {
    const why = (e instanceof Error ? e.message : String(e)).replace(/^not written: /, "");
    console.error(`${basename(process.argv[1] ?? "amanati", ".ts")}: dashboard not written: ${why}`);
  }
}
