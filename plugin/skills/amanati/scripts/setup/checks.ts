// checks.ts — what doctor asks of the machine and of each account, a check at a time, each
// answering with a verdict: ok, a fix with what to do, or a note. setup proves each step with the
// same checks. Nothing here writes to an account; the cache is written as any read writes it
// (himalaya's config, a token's session, Boxette's token).

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { ordersUrl, SITES } from "../amazon/amazon-pages.ts";
import { PAGE_PROBE, signInStep, type Page } from "../amazon/amazon-signin.ts";
import { openPage } from "../amazon/amazon-tab.ts";
import { openTab, withTab } from "../browser/browser.ts";
import { browserState } from "../browser/browser-launch.ts";
import { writePrivate } from "../core/cache.ts";
import { DAY_MS, fullDay, ISO_DAY_LENGTH } from "../core/calendar.ts";
import { MANAGERS, type Secrets } from "../managers/credentials.ts";
import { SKILL_DIR } from "../core/dirs.ts";
import { ParcelError } from "../core/errors.ts";
import { CONFIG_FILE, MailboxSession } from "../mail/mail-driver.ts";
import type { ParcelSource } from "../core/parcel.ts";
import { run } from "../core/proc.ts";
import { type GmailMailbox, type ImapMailbox, overImap, type Profile } from "../core/profile.ts";
import { himalayaConfig } from "../mail/himalaya-config.ts";
import {
  ANOTHER_BROWSER,
  APPLICATIONS,
  APPLICATIONS_ENV,
  browserName,
  headlessAt,
  install,
  installFirst,
  printBrowser,
  quitIt,
  upgrade,
} from "./machine.ts";
import { PROVIDERS } from "../managers/managers.ts";
import { ensureMailboxes, ensureSignedIn } from "../managers/secrets.ts";

// `fact` is what was found; `fix`, what to do about it when the fact does not already say.
export type Verdict = { state: "ok" | "fix" | "note"; name: string; fact: string; fix?: string };

const MARK: Record<Verdict["state"], string> = { ok: "ok  ", fix: "FIX ", note: "--  " };

export const render = (verdicts: Verdict[]): string[] =>
  verdicts.map((v) => `  ${MARK[v.state]} ${v.name}: ${v.fact}${v.fix ? ` → ${v.fix}` : ""}`);

// Why a check that reads through the debugging browser was not made.
export const NO_BROWSER = "no browser answers";

export const notChecked = (name: string, why: string): Verdict => ({ state: "note", name, fact: `not checked (${why})` });

// A check that stops on an expected failure is a fix in the failure's own words; anything else is
// a bug and keeps its stack.
export async function attempt(name: string, check: () => Promise<string>): Promise<Verdict> {
  try {
    return { state: "ok", name, fact: await check() };
  } catch (e) {
    if (e instanceof ParcelError) {
      return { state: "fix", name, fact: e.message };
    }

    throw e;
  }
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

// --- programs ------------------------------------------------------------------------------------

const HIMALAYA = "himalaya";
const PDFTOTEXT = "pdftotext";
// pdftotext answers -v, on standard error; the others --version.
const VERSION_FLAG: Record<string, string> = { [PDFTOTEXT]: "-v" };
// The mail search writes himalaya 3's query language, which himalaya 2 does not read.
const MIN_MAJOR: Record<string, number> = { [HIMALAYA]: 3 };

// The first dotted number a program's version line prints, or "".
export const versionIn = (printed: string): string => /\d+(\.\d+)+/.exec(printed)?.[0] ?? "";

export const installed = (program: string): boolean => Bun.which(program) !== null;

// A program's fact when it is missing: doctor then names `setup.ts install`, which installs it.
export const NOT_INSTALLED = "not installed";

// What a mailbox runs: the mail search over IMAP, and the reader of an invoice PDF.
export const MAIL_PROGRAMS: readonly string[] = [HIMALAYA, PDFTOTEXT];
// The session's own Gmail tools do the search of a mailbox read through them.
export const GMAIL_PROGRAMS: readonly string[] = [PDFTOTEXT];

// Every program the profile's parts run, bun aside: its manager's, and a mailbox's once there is one.
export const programsOf = (profile: Profile): string[] => [
  PROVIDERS[profile.secrets.manager].cli,
  ...(profile.mailboxes.some(overImap) ? MAIL_PROGRAMS : profile.mailboxes.length ? GMAIL_PROGRAMS : []),
];

async function program(name: string): Promise<Verdict> {
  if (!installed(name)) {
    return { state: "fix", name, fact: NOT_INSTALLED, fix: install(name) };
  }

  const said = await run([name, VERSION_FLAG[name] ?? "--version"]);
  const version = versionIn(said.out + said.err);
  const min = MIN_MAJOR[name];
  if (min !== undefined && version && Number(version.split(".")[0]) < min) {
    return { state: "fix", name, fact: `${version}, older than ${min}`, fix: upgrade(name) };
  }

  return { state: "ok", name, fact: version || "installed" };
}

// The first of `names`, all installed, older than what the scripts are written for, as its verdict.
export async function outdated(names: readonly string[]): Promise<Verdict | undefined> {
  const found = await Promise.all(names.filter((name) => name in MIN_MAJOR).map(program));
  return found.find((v) => v.state === "fix");
}

// Every program the profile's parts run; with no profile, what its first part needs: a password
// manager's. A mailbox's programs are asked for once there is a mailbox.
export async function programs(profile: Profile | null): Promise<Verdict[]> {
  const clis = MANAGERS.map((m) => PROVIDERS[m].cli);
  const names = profile ? programsOf(profile) : clis.filter(installed);
  const found = await Promise.all(names.map(program));
  const none: Verdict[] = names.length
    ? []
    : [
        {
          state: "fix",
          name: "password manager",
          fact: `neither ${clis.join(" nor ")} is installed`,
          fix: clis.map((cli) => installFirst(cli, process.platform, installed)).join(", or "),
        },
      ];

  return [{ state: "ok", name: "bun", fact: Bun.version }, ...none, ...found];
}

// --- the browser ---------------------------------------------------------------------------------

const BROWSER = "Chromium";

type Env = Record<string, string | undefined>;

// The browser a headless job runs here, where headlessAt finds it in this environment; null for none.
export const headlessBrowser = (profile: Profile, env: Env = process.env, platform: string = process.platform): string | null =>
  headlessAt(profile.browser.chromium, platform, existsSync, env[APPLICATIONS_ENV] ?? APPLICATIONS, env.PATH ?? "");

// Asked only of a profile with a part that uses it: Amazon, and an add-on that says so,
// are read through its debugging port (`needsPort`), and a mailbox's mail is printed as an invoice by its binary
// alone. doctor never starts the browser: stopped is a note while its binary is there, since the
// scripts start it. A browser on a profile of its own (D14) is named as the user knows it; Chrome,
// which refuses the port on its default profile only, takes it there. The one state that adds: the
// port answered from another profile, which the scripts refuse.
export async function browser(
  profile: Profile,
  stateOf: typeof browserState = browserState,
  needsPort = profile.amazon !== null,
  platform: string = process.platform,
  env: Env = process.env,
): Promise<Verdict | null> {
  const { cdpUrl, chromium, userDataDir } = profile.browser;
  const own = userDataDir !== undefined;
  const name = own ? browserName(chromium) : BROWSER;
  const onOwn = own ? " on its own profile" : "";
  const elsewhere = own ? ANOTHER_BROWSER : install("chromium");
  const port = new URL(cdpUrl).port;
  if (!needsPort) {
    if (profile.mailboxes.length === 0) {
      return null;
    }

    const binary = headlessBrowser(profile, env, platform);
    const wanted = printBrowser(platform);
    return binary
      ? { state: "ok", name: binary === chromium ? name : browserName(binary), fact: "its binary is there, to print mail as invoices" }
      : { state: "fix", name: wanted, fact: NOT_INSTALLED, fix: install(wanted, platform) };
  }

  const state = await stateOf(profile.browser);
  if (state === "answers") {
    return { state: "ok", name, fact: own ? `answers on port ${port},${onOwn}` : `answers on port ${port}` };
  }

  if (state === "another") {
    return {
      state: "fix",
      name,
      fact: `port ${port} answers from a browser on another profile, not its own`,
      fix: `${quitIt(platform)}; the scripts start ${name}${onOwn}, with port ${port}`,
    };
  }

  if (state === "no-port") {
    return {
      state: "fix",
      name,
      fact: `${own ? `its window${onOwn} is ` : ""}running without its debugging port`,
      fix: `${quitIt(platform)}; the scripts start it with --remote-debugging-port=${port}`,
    };
  }

  return existsSync(chromium)
    ? { state: "note", name, fact: `not running (the scripts start it${onOwn}, with port ${port})` }
    : {
        state: "fix",
        name,
        fact: `nothing answers on port ${port} and there is no binary at ${chromium}`,
        fix: elsewhere,
      };
}

// --- the password manager ------------------------------------------------------------------------

const TOKEN_WARN_DAYS = 30; // under this many days left, renewing is a fix

// What a profile read through the user's own session is offered when that session does not answer
// (locked, or signed out): only a token of the scripts' own never does either. Not where that token
// is itself an unlocked session, whose fix already says how the scripts are given one.
const TOKEN_OFFER = "once it answers, `setup.ts add secrets --token y` gives the scripts a token that never locks";

export async function manager(profile: Profile): Promise<Verdict> {
  const { secrets } = profile;
  const provider = PROVIDERS[secrets.manager];
  const verdict = await attempt(provider.name, async () => {
    await ensureSignedIn(secrets);
    return secrets.token ? "the token signs in" : provider.ownAnswers;
  });
  // The line's name is its subject, said once: "Proton Pass: locked: …", "Proton Pass: took no sign-in …".
  const subject = [`${provider.name} is `, `${provider.name} `].find((s) => verdict.fact.startsWith(s)) ?? "";
  const fact = verdict.fact.slice(subject.length);
  return verdict.state === "fix" && !secrets.token && !provider.tokenIsSession && installed(provider.cli)
    ? { ...verdict, fact, fix: TOKEN_OFFER }
    : { ...verdict, fact };
}

// A token's days, from the day setup recorded: nothing but the user's own session can ask its manager.
// Whole days from today to a token's last day: below 0 once it has passed.
export const tokenDaysLeft = (expires: string, now: number): number =>
  Math.round((Date.parse(expires) - Date.parse(new Date(now).toISOString().slice(0, ISO_DAY_LENGTH))) / DAY_MS);

export function tokenVerdict(secrets: Secrets, expires: string | null, now: number): Verdict | null {
  if (!secrets.token) {
    return null;
  }

  const provider = PROVIDERS[secrets.manager];
  const name = `${provider.name} token`;
  const renew = provider.renewHelp;

  if (!expires) {
    if (provider.tokenIsSession) {
      return null;
    }

    return { state: "note", name, fact: "its expiry is not recorded (`setup.ts add secrets` records it)" };
  }

  const days = tokenDaysLeft(expires, now);
  if (days < 0) {
    return { state: "fix", name, fact: `expired on ${fullDay(expires)}`, fix: renew };
  }

  const fact = `${count(days, "day", "days")} left (expires ${fullDay(expires)})`;
  return days < TOKEN_WARN_DAYS ? { state: "fix", name, fact, fix: renew } : { state: "ok", name, fact };
}

// --- forwarders and mailboxes --------------------------------------------------------------------

// A sign-in with the profile's login, never one kept from an earlier run, then the list read
// `status` makes: it proves the login item, and that the site still reads whole.
export const forwarder = (name: string, source: ParcelSource): Promise<Verdict> =>
  attempt(name, async () => {
    await source.relogin?.();
    return `signed in, ${count((await source.parcels()).length, "parcel", "parcels")} read`;
  });

// himalaya's config for the profile's mailboxes, in the cache.
export const mailConfig = (profile: Profile): string => writePrivate(CONFIG_FILE, himalayaConfig(profile));

// The mailbox's item held against its login, then one listing of one envelope from each folder
// the mail search reads, in one session.
export function mailbox(config: string, m: ImapMailbox, secrets: Secrets): Promise<Verdict> {
  return attempt(m.name, async () => {
    await ensureMailboxes(secrets, [m]);
    await using session = new MailboxSession(config, m.name);
    for (const folder of m.search) {
      try {
        await session.check(folder);
      } catch (e) {
        throw e instanceof ParcelError ? new ParcelError(`folder ${JSON.stringify(folder)}: ${e.message}`) : e;
      }
    }

    return `${count(m.search.length, "folder answers", "folders answer")}`;
  });
}

// A mailbox no script can try: only the session's own tools reach it.
export const gmailMailbox = (m: GmailMailbox): Verdict => ({
  state: "note",
  name: m.name,
  fact: "read through the session's own Gmail tools, which only the session can call (`mail.ts find` asks it to)",
});

// --- Amazon, in the debugging browser ------------------------------------------------------------

// Each mapped Amazon site's order list, in one tab of the script's own, opened as an order read
// opens it (past /nojavascript). Signed out is a note: an order read signs in by itself, with the
// profile's login.
export async function amazon(profile: Profile): Promise<Verdict[]> {
  if (!profile.amazon) {
    return [];
  }

  const tab = await openTab(profile.browser.cdpUrl);
  return withTab(tab, async () => {
    const verdicts: Verdict[] = [];
    for (const host of Object.keys(SITES)) {
      verdicts.push(
        await attempt(host, async () => {
          await openPage(tab, ordersUrl(host), host);
          return signInStep(await tab.evaluate<Page>(PAGE_PROBE), host).kind;
        }),
      );
    }

    return verdicts.map((v) =>
      v.state !== "ok"
        ? v
        : v.fact === "none"
          ? { ...v, fact: "signed in" }
          : {
              state: "note" as const,
              name: v.name,
              fact: `signed out (the next order read signs in by itself${v.fact === "handOver" ? ", and may need you" : ""})`,
            },
    );
  });
}

// --- the plugin, as Claude Code installed it -----------------------------------------------------

const PLUGIN = "plugin";
type Install = { scope?: string; version?: string; projectPath?: string };
// What a marketplace holds of this plugin now; `folder` when Claude Code loads it from there in place.
type Source = { version: string; folder?: string };

// Each install of this plugin against its marketplace's own files. Claude Code loads a plugin of a
// marketplace added from a local folder in place, whatever version it recorded at the install
// (code.claude.com/docs/en/plugins/loading.md, read 24-12-2026). Of any other it runs a copy keyed
// by version, so an install behind its source runs older code.
export function pluginVerdicts(name: string, installs: Record<string, Install[]>, sources: Record<string, Source>): Verdict[] {
  return Object.entries(installs)
    .filter(([key]) => key.startsWith(`${name}@`))
    .flatMap(([key, entries]) => {
      const market = key.slice(name.length + 1);
      const source = sources[market];
      return entries.map((i): Verdict => {
        const project = i.projectPath ? ` in ${basename(i.projectPath)}` : "";
        if (source?.folder) {
          return { state: "ok", name: PLUGIN, fact: `Claude Code loads ${source.version}${project}, in place from ${source.folder}` };
        }

        const runs = `Claude Code runs ${i.version}${project}`;
        if (!source) {
          return { state: "note", name: PLUGIN, fact: `${runs}; its source (marketplace ${market}) could not be read` };
        }

        return source.version === i.version
          ? { state: "ok", name: PLUGIN, fact: `${runs}, as its source` }
          : {
              state: "fix",
              name: PLUGIN,
              fact: `${runs}, its source is ${source.version}`,
              fix: `claude plugin update ${key} --scope ${i.scope}${i.projectPath ? ", from that project" : ""}; a session already open runs the older copy until restarted`,
            };
      });
    });
}

const PLUGIN_MANIFEST = join(".claude-plugin", "plugin.json");
const MARKETPLACE_MANIFEST = join(".claude-plugin", "marketplace.json");
const LOCAL_FOLDER = "directory";

const json = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"));

// Claude Code's own record of its plugins (CLAUDE_CONFIG_DIR, or ~/.claude). Without one this is
// another harness, or no install: no line.
export function plugin(env: Record<string, string | undefined>, root: string = join(SKILL_DIR, "..", "..")): Verdict[] {
  const plugins = join(env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude"), "plugins");
  if (!existsSync(join(plugins, "installed_plugins.json"))) {
    return [];
  }

  try {
    const name = (json(join(root, PLUGIN_MANIFEST)) as { name: string }).name;
    const installs = (json(join(plugins, "installed_plugins.json")) as { plugins: Record<string, Install[]> }).plugins;
    const markets = json(join(plugins, "known_marketplaces.json")) as Record<
      string,
      { source?: { source?: string }; installLocation?: string }
    >;
    const sources: Record<string, Source> = {};
    for (const [market, { source, installLocation }] of Object.entries(markets)) {
      try {
        const listed = (
          json(join(installLocation ?? "", MARKETPLACE_MANIFEST)) as { plugins: { name: string; source: string }[] }
        ).plugins.find((p) => p.name === name);
        const { version } = json(join(installLocation ?? "", listed?.source ?? "", PLUGIN_MANIFEST)) as { version: string };
        sources[market] = source?.source === LOCAL_FOLDER && installLocation ? { version, folder: installLocation } : { version };
      } catch {
        // a marketplace that does not hold this plugin, or holds it elsewhere than a folder
      }
    }

    return pluginVerdicts(name, installs, sources);
  } catch (e) {
    return [{ state: "note", name: PLUGIN, fact: `Claude Code's plugin record could not be read: ${(e as Error).message.split("\n")[0]}` }];
  }
}
