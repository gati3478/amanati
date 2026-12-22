#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// ledger.ts — the ledger's commands that need no one forwarder: the ledger checked against every
// forwarder the profile configures, and a dismissal, which a profile with any forwarders, or none,
// can append. The checks live in ledger-check.ts and dismiss.ts; this file is the command line.
//
//   ledger.ts check     a verdict per forwarder, then entries its list contradicts and live parcels the ledger lacks
//   ledger.ts dismiss <forwarder:id | id | "shop #order" | sender-host> --reason <why> [--yes]   stop status raising it; a bare id only with one forwarder

import { parseArgs, runMain, type Shape } from "./core/cli.ts";
import { dismiss } from "./ledger/dismiss.ts";
import { checkLedger } from "./ledger/ledger-check.ts";
import { sourcesFor } from "./forwarders/parcel-sources.ts";
import { loadProfile } from "./core/profile.ts";

const USAGE: Record<string, Shape> = {
  check: { args: [], flags: [] },
  dismiss: { args: ["target"], flags: ["--yes"], options: { "--reason": "why it is never filed here" }, required: ["--reason"] },
};

const NO_FORWARDER = "the profile has no forwarder with a list to read: nothing to check the ledger against";

async function main(): Promise<void> {
  const { cmd, pos, flags, opts } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);
  const profile = await loadProfile(process.env);

  switch (cmd) {
    case "check": {
      const sources = sourcesFor(profile);
      if (!sources.length) {
        console.log(NO_FORWARDER);
        break;
      }

      const names = new Map(profile.forwarders.map((f) => [f.id, f.name]));
      await checkLedger(
        profile,
        sources.map((source) => ({ name: names.get(source.forwarder) ?? source.forwarder, source })),
      );
      break;
    }

    case "dismiss": {
      await dismiss(profile, pos[0]!, opts.get("--reason")!, flags.has("--yes"));
      break;
    }
  }
}

if (import.meta.main) {
  await runMain("ledger", main);
}
