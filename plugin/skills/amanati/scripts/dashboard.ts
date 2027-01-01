#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// dashboard.ts — the parcel dashboard, made current (reference/dashboard.md). It only
// reads: the forwarders' parcel lists and customs line, the ledger, the last whole mail search
// (state.ts), and what an add-on reads for its part (addon.ts). It writes two files, for their owner alone:
// dashboard.json, one {rows, meta} per dataset of dashboard-data.ts, and dashboard.html, the page
// that draws them as one local file (dashboard-page.ts), an add-on's panel in it (dashboard-write.ts,
// which status and every ledger write share). A harness with a page of the user's to hand the data to
// (the profile's [dashboard] url) does that next, or makes the page while none is made or declined;
// with neither, the local page is the dashboard. Neither file is written when free text in the data
// carries a full track code, a room code, a mailbox's login or an email address.
//
//   dashboard.ts refresh [--out <dir>]
//   dashboard.ts page [--out <dir>]
//   dashboard.ts handed <moment>   the data written at <moment> is on the user's page: nothing is left to hand over
//   dashboard.ts unreached <moment>   this account cannot open the user's page: the data waits for a session of another
//   dashboard.ts later <moment>   this session cannot bring the data: it waits for the next one
//   --out: where the files go; the cache's `dashboard` folder when left out
//   an add-on's own options of refresh follow, as its usage names them
//
// `page` reads no forwarder: it writes dashboard-page.html, the page's source with the panels of
// the add-ons the profile sets up, which a deploy writes to the user's own page.

import { join, resolve } from "node:path";
import { addons } from "./addon/addon.ts";
import { ensureCacheDir } from "./core/cache.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { DATASETS, STALE_HOURS } from "./dashboard/dashboard-data.ts";
import { withPanels } from "./dashboard/dashboard-page.ts";
import { handOverLine, readsOf, shipped, writeDashboard } from "./dashboard/dashboard-write.ts";
import { DASHBOARD_FOLDER, handed, keep, thisAccount, thisSession } from "./dashboard/hand-over.ts";
import { writeOwnerOnly } from "./core/files.ts";
import { loadProfile } from "./core/profile.ts";
import { sourcesFor } from "./forwarders/parcel-sources.ts";

const SOURCE_FILE = "dashboard-page.html";

async function main(): Promise<void> {
  const installed = await addons();
  const usage: Record<string, Shape> = {
    refresh: { args: [], flags: [], options: Object.assign({ "--out": "dir" }, ...installed.map((a) => a.dashboard.options)) },
    page: { args: [], flags: [], options: { "--out": "dir" } },
    handed: { args: ["moment"], flags: [] },
    unreached: { args: ["moment"], flags: [] },
    later: { args: ["moment"], flags: [] },
  };
  const { cmd, pos, opts } = parseArgs(usage, process.argv.slice(2), import.meta.path);
  if (cmd === "handed" || cmd === "unreached" || cmd === "later") {
    const at = pos[0]!;
    const done = cmd === "handed" ? handed(at) : keep(at, cmd === "unreached" ? thisAccount() : thisSession());
    if (done === "newer") {
      console.log("a later dashboard has been written since and is not on the page yet: the page is still behind");
    } else if (done === "kept") {
      console.log(
        cmd === "unreached"
          ? "kept: this account is not asked again for this data; the next session on another Claude account is, where the user has one"
          : "kept: this session is not asked again for this data; the user's next one is",
      );
    }

    return;
  }

  const out = opts.get("--out") ?? join(ensureCacheDir(), DASHBOARD_FOLDER);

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
    die("no forwarder is set up, so there is no parcel to show: `setup.ts add forwarder`");
  }

  const written = await writeDashboard(profile, forwarders, readsOf(profile, forwarders), { installed, opts, out });
  const { page, file, at, datasets } = written;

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
  if (profile.dashboardUrl) {
    console.log(`data: ${file}`);
    console.log(`dashboard: ${profile.dashboardUrl}`);
    console.log(
      `next: upload the data file to the dashboard (asset), then update datasets ${DATASETS.join(", ")}: source.url = the upload's /_blob/ url, updated = {at: "${at}", by: "Claude"}, staleAfterHours = ${STALE_HOURS}, fixed = true; then \`dashboard.ts handed ${at}\``,
    );
  } else if (written.handOver) {
    console.log(handOverLine(written));
  }
}

if (import.meta.main) {
  await runMain("dashboard", main);
}
