#!/usr/bin/env bun
// doctor.ts — whether everything the skill leans on is there and answers: each program, the
// browser, the password manager and its token's days, each forwarder's sign-in, each mailbox,
// Amazon in the browser, each add-on's own lines, the installed plugin's version. A line each, in the order
// things depend on, with what to do beside a failure. It files, moves and sends nothing, and
// starts no browser; exit 1 when anything is to fix.
//
//   doctor.ts

import { addons } from "./addon/addon.ts";
import { tbilisiTime } from "./core/calendar.ts";
import {
  amazon,
  browser,
  forwarder,
  installed,
  mailbox,
  mailConfig,
  manager,
  NO_BROWSER,
  NOT_INSTALLED,
  notChecked,
  plugin,
  programs,
  render,
  tokenVerdict,
  type Verdict,
} from "./setup/checks.ts";
import { orList, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { FORWARDER_TABLES } from "./forwarders/forwarders.ts";
import { sourcesFor } from "./forwarders/parcel-sources.ts";
import { loadProfile, ProfileError, type Profile } from "./core/profile.ts";

const USAGE: Record<string, Shape> = { doctor: { args: [], flags: [] } };
const ADD_FORWARDER = `\`setup.ts add forwarder <id>\` (<id>: ${orList(Object.keys(FORWARDER_TABLES))})`;
const NO_PROFILE = /^no profile at /;

const NO_MANAGER = "the password manager did not answer";
// Said once, before the count, when a program is not installed.
const INSTALLS = "`setup.ts install` installs what is not installed, on one yes.";
// A profile no forwarder can be filed through is not set up, whatever else it holds.
const NO_FORWARDER: Verdict = {
  state: "fix",
  name: "forwarders",
  fact: "none is set up to file through",
  fix: ADD_FORWARDER,
};
// A part the profile leaves out is the user's choice: said once, with what adds it.
const NO_MAILBOX: Verdict = {
  state: "note",
  name: "mailboxes",
  fact: "none set up: an invoice PDF handed over needs none (`setup.ts add mailbox <address>` adds one)",
};
const NO_AMAZON: Verdict = {
  state: "note",
  name: "Amazon",
  fact: "not set up: its orders come from mail or a PDF (`setup.ts add amazon` adds it)",
};

// The profile, or why there is none as a verdict.
async function profileOr(): Promise<Profile | Verdict> {
  try {
    return await loadProfile(process.env);
  } catch (e) {
    if (!(e instanceof ProfileError)) {
      throw e;
    }

    const fact = e.message.replace(/^profile: /, "");
    return { state: "fix", name: "profile", fact, ...(NO_PROFILE.test(fact) ? { fix: ADD_FORWARDER } : {}) };
  }
}

async function main(): Promise<void> {
  parseArgs(USAGE, ["doctor", ...process.argv.slice(2)], import.meta.path);
  const all: Verdict[] = [];
  // Each group is said as soon as it is known: the checks behind it can take seconds.
  const say = (verdicts: (Verdict | null)[]): void => {
    const known = verdicts.filter((v): v is Verdict => v !== null);
    all.push(...known);
    render(known).forEach((l) => console.log(l));
  };

  console.log(`doctor — ${tbilisiTime(new Date())}`);
  const found = await profileOr();
  if (!("secrets" in found)) {
    say([found, ...(await programs(null)), ...plugin(process.env)]);
  } else {
    const profile = found;
    say(await programs(profile));
    const on = await addons();
    const web = await browser(profile, undefined, profile.amazon !== null || on.some((a) => a.usesBrowser(profile)));
    const vault = await manager(profile);
    say([web, vault, tokenVerdict(profile.secrets, profile.tokenExpires, Date.now())]);

    // What follows waits on other machines: asked together, said in order.
    const signedIn = vault.state === "ok";
    const names = new Map(profile.forwarders.map((f) => [f.id, f.name]));
    const sources = sourcesFor(profile).map((s) => ({ name: names.get(s.forwarder) ?? s.forwarder, source: s }));
    const forwarders = Promise.all(sources.map(({ name, source }) => (signedIn ? forwarder(name, source) : notChecked(name, NO_MANAGER))));

    const mailWhy = !signedIn ? NO_MANAGER : installed("himalaya") ? null : "himalaya is not installed";
    const config = mailWhy || !profile.mailboxes.length ? "" : mailConfig(profile);
    const mailboxes = Promise.all(
      profile.mailboxes.map((m) => (mailWhy ? notChecked(m.name, mailWhy) : mailbox(config, m, profile.secrets))),
    );

    const answers = web?.state === "ok";
    const added = Promise.all(on.map((a) => a.checks(profile, answers)));
    const shops = !profile.amazon ? [NO_AMAZON] : answers ? amazon(profile) : [notChecked("Amazon", NO_BROWSER)];

    say(sources.length ? await forwarders : [NO_FORWARDER]);
    say(profile.mailboxes.length ? await mailboxes : [NO_MAILBOX]);
    say((await added).flat());
    say(await shops);
    say(plugin(process.env));
  }

  if (all.some((v) => v.fact === NOT_INSTALLED)) {
    console.log(INSTALLS);
  }

  const fixes = all.filter((v) => v.state === "fix").length;
  console.log(fixes ? `${fixes} to fix.` : "All good.");
  process.exitCode = fixes ? 1 : 0;
}

if (import.meta.main) {
  await runMain("doctor", main);
}
