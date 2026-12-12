#!/usr/bin/env bun
// dashboard.ts — the parcel dashboard, made current (reference/dashboard.md). It only
// reads: the forwarders' parcel lists and customs line, the ledger, the last whole mail search
// (state.ts), and what an add-on reads for its part (addon.ts). It writes two files, for their owner alone:
// dashboard.json, one {rows, meta} per dataset of dashboard-data.ts, and dashboard.html, the page
// that draws them as one local file (dashboard-page.ts), an add-on's panel in it. A harness with a page of the user's to
// hand the data to (the profile's [dashboard] url) does that next; with none, the local page is the
// dashboard, and a line says so while such a page is neither made nor declined. Neither file is written when free text in the data carries a full track code, a room
// code, a mailbox's login or an email address.
//
//   dashboard.ts refresh [--out <dir>]
//   dashboard.ts page [--out <dir>]
//   --out: where the files go; the cache's `dashboard` folder when left out
//   an add-on's own options of refresh follow, as its usage names them
//
// `page` reads no forwarder: it writes dashboard-page.html, the page's source with the panels of
// the add-ons the profile sets up, which a deploy writes to the user's own page.

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { addons } from "./addon.ts";
import { ensureCacheDir } from "./cache.ts";
import { die, parseArgs, runMain, type Shape } from "./cli.ts";
import { buildDashboard, DATASETS, leaksIn, mergeExtras, STALE_HOURS, type Extras, type Secret } from "./dashboard-data.ts";
import { localPage, readLook, withPanels } from "./dashboard-page.ts";
import { writeOwnerOnly } from "./files.ts";
import { readDismissals, readLedger } from "./ledger-store.ts";
import { readState, saveState } from "./state.ts";
import { loadProfile } from "./profile.ts";
import { mergeLines, sourcesFor } from "./parcel-sources.ts";

// One file for every dataset: one upload, and each dataset's loader picks its own part.
const DATA_FILE = "dashboard.json";
const PAGE_FILE = "dashboard.html";
const SOURCE_FILE = "dashboard-page.html";
const FOLDER = "dashboard"; // in the cache: both files are rebuilt by the next refresh
// Said until the profile names the user's own page or records the user's no (reference/dashboard.md).
const OFFER = "own page: none, and none declined";
// The page's source, its look and the local page's `dash`, shipped beside the scripts.
const SHIPPED = join(import.meta.dir, "..", "dashboard");
const shipped = (name: string): string => readFileSync(join(SHIPPED, name), "utf8");

async function main(): Promise<void> {
  const installed = await addons();
  const usage: Record<string, Shape> = {
    refresh: { args: [], flags: [], options: Object.assign({ "--out": "dir" }, ...installed.map((a) => a.dashboard.options)) },
    page: { args: [], flags: [], options: { "--out": "dir" } },
  };
  const { cmd, opts } = parseArgs(usage, process.argv.slice(2), import.meta.path);
  const out = opts.get("--out") ?? join(ensureCacheDir(), FOLDER);

  const profile = await loadProfile(process.env);
  if (cmd === "page") {
    const source = resolve(out, SOURCE_FILE);
    const panels = installed.filter((a) => a.setup.done(profile)).map((a) => a.dashboard.panel());
    writeOwnerOnly(source, withPanels(shipped("index.html"), panels));
    console.log(source);
    return;
  }

  const forwarders = sourcesFor(profile);
  if (!forwarders.length) {
    die("no forwarder is set up, so there is no parcel to show: `setup.ts add forwarder <id>`");
  }

  const input = { parcels: (await Promise.all(forwarders.map((f) => f.parcels()))).flat(), ledger: readLedger(profile.ledgerPath) };
  const line = mergeLines(await Promise.all(forwarders.map((f) => f.line())));
  const at = new Date().toISOString();
  // Without an add-on the months and its rows stay empty; the parcels need none.
  const added = await Promise.all(installed.map((a) => a.dashboard.extras(profile, opts, { ...input, sources: forwarders, at })));
  const extras = mergeExtras(added.filter((e): e is Extras => e !== null));
  // An add-on with a part in the data has its panel in the page.
  const panels = installed.filter((_, n) => added[n] !== null).map((a) => a.dashboard.panel());

  // Without a mailbox there is no mail to search, so none is owed.
  const mail = profile.mailboxes.length ? (readState().state.mail ?? null) : { at, unfiled: [] };
  const datasets = buildDashboard({
    parcels: input.parcels,
    forwarders: profile.forwarders,
    line,
    ledger: input.ledger,
    dismissed: readDismissals(profile.ledgerPath),
    mail,
    extras,
    at,
  });

  const of = (kind: Secret["kind"], values: (string | null)[]): Secret[] =>
    values.filter((v): v is string => v !== null).map((value) => ({ kind, value }));
  const leaks = leaksIn(datasets, [
    ...of("track code", [...input.parcels.map((p) => p.track), ...[...input.ledger.values()].map((e) => e.trackCode)]),
    ...of("room code", [
      ...(await Promise.all(forwarders.map((f) => f.secrets()))).flat(),
      ...profile.forwarders.flatMap((f) => f.roomCodes),
    ]),
    ...of(
      "mailbox login",
      profile.mailboxes.map((m) => m.user.split("@")[0]),
    ),
  ]);
  if (leaks.length) {
    die(`not written: ${leaks.join("; ")}. Fix the text at its source, then refresh again`);
  }

  const file = resolve(out, DATA_FILE);
  const page = resolve(out, PAGE_FILE);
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

  const flying = datasets.parcels.rows.length;
  const tier = (name: string): number => datasets.todo.rows.filter((r) => r.tier === name).length;
  const [you, yes] = [tier("you"), tier("yes")];
  console.log(page);
  console.log(
    [
      `${flying} parcel${flying === 1 ? " on its way" : "s on their way"}`,
      you ? `${you} thing${you === 1 ? " needs" : "s need"} you` : "nothing needs you",
      ...(yes ? [`${yes} wait${yes === 1 ? "s" : ""} for your yes`] : []),
    ].join(" · "),
  );
  if (profile.dashboardOffer) {
    console.log(OFFER);
  }

  if (profile.dashboardUrl) {
    console.log(`data: ${file}`);
    console.log(`dashboard: ${profile.dashboardUrl}`);
    console.log(
      `next: upload the data file to the dashboard (asset), then update datasets ${DATASETS.join(", ")}: source.url = the upload's /_blob/ url, updated = {at: "${at}", by: "Claude"}, staleAfterHours = ${STALE_HOURS}, fixed = true`,
    );
  }
}

if (import.meta.main) {
  await runMain("dashboard", main);
}
