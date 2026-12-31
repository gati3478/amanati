#!/usr/bin/env bun
// fake-forwarder.ts — a forwarder that is nothing but its filing port, for
// tests/filing-runner.test.ts: every call the runner makes of it is printed as "port: <call>", and
// FAKE_FAULT makes one of them go wrong. It reaches no site, and stands in for the add-ons too:
// each of their three moments is printed as "addon: <moment>" with what the runner handed it.
//
//   fake-forwarder.ts create <spec.json> [--yes]
//   fake-forwarder.ts update <id> <spec.json> [--yes]
//
// FAKE_INSURED (true or false) gives the port a ruling of its own, `insured`, true by default.

import { existsSync, readFileSync } from "node:fs";
import { die, runMain } from "../plugin/skills/amanati/scripts/core/cli.ts";
import { NotFiled, ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { type AddonMoments, type FilingPort, runFiling } from "../plugin/skills/amanati/scripts/forwarders/filing.ts";
import type { LedgerDraft } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { Spec } from "../plugin/skills/amanati/scripts/core/order.ts";
import { loadProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";

const SCRIPT = "parcelo";
const NEW_ID = 7;
const fault = process.env.FAKE_FAULT ?? "none";
const say = (call: string): void => console.log(`port: ${call}`);

// A parcel handed over as it will be listed (the forwarder's list does not show it yet), or not at all.
const handed = (listed: { stage: string; id: number } | null): string => (listed ? `as ${listed.stage} ${listed.id}` : "as listed");
const moments: AddonMoments = {
  preview: async (_profile, _spec, filing, entry, listed) => console.log(`addon: preview ${filing} ${entry.parcel}, ${handed(listed)}`),
  filed: async (_profile, _spec, filing, entry, listed) => console.log(`addon: filed ${filing} ${entry.parcel}, ${handed(listed)}`),
  unnumbered: async () => console.log("addon: unnumbered"),
};

type Facts = { cmd: "create" | "update"; id: number | null; spec: Spec };
type Plan = { warnings: string[]; ledger: LedgerDraft };

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd !== "create" && cmd !== "update") {
    die("create or update");
  }

  const profile = await loadProfile(process.env);
  const linesHeld = (): number => (existsSync(profile.ledgerPath) ? readFileSync(profile.ledgerPath, "utf8").trim().split("\n").length : 0);
  const insured = process.env.FAKE_INSURED;
  const port: FilingPort<Facts, Plan> = {
    script: SCRIPT,
    list: "list",
    ...(insured === undefined
      ? {}
      : {
          rulings: {
            questions: [
              {
                key: "insured",
                ask: "Insure every parcel?",
                yes: "it is insured",
                no: "it is not",
                byDefault: { value: true, said: "every parcel is insured" },
              },
            ],
            values: { insured: insured === "true" },
          },
        }),
    async facts(cmd, id, spec) {
      say(`facts ${cmd} ${id}`);
      return { cmd, id, spec };
    },
    plan(f) {
      say("plan");
      if (fault === "not-filed") {
        throw new NotFiled("ships to Elsewhere's warehouse, not Parcelo's", "ships to Elsewhere", "Elsewhere");
      }

      return {
        warnings: ["a warning of the plan's"],
        ledger: {
          forwarder: SCRIPT,
          trackCode: f.spec.trackCode,
          currency: "USD",
          declared: 2500,
          lines: [{ key: "shop.example #O-1 /1", title: "item 1", qty: 1, paid: 2500, declared: 2500, categoryId: 1 }],
        },
      };
    },
    guard() {
      say("guard");
      if (fault === "held") {
        die("shop.example #O-1 /1 is already filed");
      }

      return ["a warning of the guard's"];
    },
    preview(plan) {
      say("preview");
      plan.warnings.forEach((w) => console.error(`${SCRIPT}: warning: ${w}`));
    },
    async send(_plan, f) {
      say("send");
      if (fault === "send-fails") {
        throw new ParcelError("the site refused the declaration");
      }

      return {
        id: fault === "no-id" ? null : (f.id ?? NEW_ID),
        async filed() {
          say(`filed, with ${linesHeld()} in the ledger`);
          return fault !== "unlisted";
        },
      };
    },
  };
  await runFiling(
    profile,
    port,
    cmd,
    rest.filter((a) => a !== "--yes"),
    rest.includes("--yes"),
    moments,
  );
}

await runMain(SCRIPT, main);
