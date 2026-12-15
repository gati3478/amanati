#!/usr/bin/env bun
// setup.ts — the profile, made a part at a time by named commands. Each answer comes under a flag
// named after its question, so a harness puts the questions to the user itself (setup-io.ts). A
// command lacking answers stops and states every question it can already know; one with them
// proves each with the check doctor runs, then writes its part once, whole. A profile that exists
// is added to, never rewritten. A password is never an answer: each login is stored in the
// password manager's own app and named here.
//
//   setup.ts show                              the profile, a line a part
//   setup.ts install                           every program the profile's parts run, missing:
//                                              one command on one yes where no sudo is needed
//   setup.ts add forwarder <id> --<answer> <value> …
//                                              a forwarder. The first begins the profile, read
//                                              through the password manager found installed
//   setup.ts add secrets|mailbox <address>|amazon|<add-on> --<answer> <value> …
//                                              Amazon, with no browser named, gets one of its own:
//                                              the first found, or --browser <path>'s
//   setup.ts set <key> <value>                 one answer in place: declare.shipping, dashboard.url,
//                                              a forwarder's login or ruling (proven by a sign-in),
//                                              mailboxes.<name>.archive
//   setup.ts remove forwarder|mailbox <name>   its table taken out
//   --vault <name>: the vault a token is made on (default "Amanati"); its agent and keyring item
//                                              take the name in lower case with hyphens. On a
//                                              profile that has a token the vault is the one the
//                                              token reads, and --vault only picks among several

import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isIsoDay } from "./calendar.ts";
import { addons, type Addon } from "./addon.ts";
import { forwarder, installed, MAIL_PROGRAMS, mailbox, mailConfig, programsOf, render, tokenVerdict, type Verdict } from "./checks.ts";
import { orList, runMain } from "./cli.ts";
import { SITES as AMAZON_SITES, DEFAULT_HOST as AMAZON_HOST, ordersUrl } from "./amazon-pages.ts";
import { NoBrowserError, openTab } from "./browser.ts";
import { type BrowserSettings, ensureBrowser } from "./browser-launch.ts";
import { CredentialError, keyring, type Keyring, type Manager, MANAGERS, type Purpose, type SecretsProvider } from "./credentials.ts";
import type { Line300 } from "./customs.ts";
import { cacheDir, dataDir } from "./dirs.ts";
import { ParcelError } from "./errors.ts";
import { writeOwnerOnly } from "./files.ts";
import { now } from "./filing.ts";
import { FORWARDER_TABLES } from "./forwarders.ts";
import { appendDismissal, readDismissals, readLedger } from "./ledger-store.ts";
import { himalaya } from "./mail-driver.ts";
import { PROVIDERS } from "./managers.ts";
import type { ParcelView } from "./parcel.ts";
import { sourcesFor } from "./parcel-sources.ts";
import { run } from "./proc.ts";
import { parseProfile, profilePath, type Profile } from "./profile.ts";
import { addToTable, append, keyLine, removeTable, setKey, setSecret, table, type Value } from "./profile-text.ts";
import type { AccountAnswer, Choice, ForwarderTable, Question } from "./toml-check.ts";
import { appAt, BREWED_BROWSER, BROWSER_NAMES, browserAt, browserName, type FoundBrowser, install, installPlan } from "./machine.ts";
import { ensureMailboxes, ensureSignedIn, findLogins, mailboxLogins } from "./secrets.ts";
import { flagIo, flagsOf, type Io, oneText, pickText, Unanswered } from "./setup-io.ts";
import {
  addressParts,
  appPasswordOf,
  autoconfigUrl,
  BRIDGE,
  foldersFrom,
  imapFromAutoconfig,
  isProton,
  type Listed,
  mailboxName,
  oauthOnly,
  type Server,
  serverFrom,
} from "./setup-mail.ts";
import { DECLARE_QUESTIONS } from "./rulings.ts";
import { ledgerGaps, NOT_IN_LEDGER } from "./status-items.ts";

type Env = Record<string, string | undefined>;
type Registry = Readonly<Record<string, ForwarderTable>>;
// `vault`: --vault's, null when it was not given. `tokenVault`: what the profile's token said, once a run.
type Draft = {
  path: string;
  text: string;
  profile: Profile | null;
  env: Env;
  vault: string | null;
  tokenVault?: Promise<string>;
  registry: Registry;
  addons: Addon[];
};

const DEFAULT_VAULT = "Amanati";
const BRIDGE_CERT = "bridge-cert.pem";
const LIST_NUMBER_WIDTH = 3;
const YES = /^y(es)?$/i;
const YES_OR_NO = /^(y(es)?|no?)$/i;
const EARLIER_REASON = "filed before setup";
const AUTOCONFIG_TIMEOUT_MS = 10_000;
// Replaces the autoconfig's address, for the sealed tests; whoever sets the environment is trusted.
const AUTOCONFIG_ENV = "AMANATI_AUTOCONFIG_URL";
// Replaces the Applications folder a manager's app or a browser is looked for in, as AUTOCONFIG_ENV does its address.
const APPLICATIONS_ENV = "AMANATI_APPLICATIONS";
// Names the debugging port a new profile's browser is written with, as AUTOCONFIG_ENV does its address.
const CDP_URL_ENV = "AMANATI_CDP_URL";
const APPLICATIONS = "/Applications";
// The flags of the yes that installs what is missing, and of the password manager's question.
const INSTALL = "install";
const MANAGER = "manager";

const slug = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
const parse = (d: Draft, text: string): Profile =>
  parseProfile(text, dirname(d.path), dataDir(d.env), d.registry, cacheDir(d.env), d.addons);
// A check's verdict, said; true when it is ok.
function said(io: Io, v: Verdict): boolean {
  io.say(render([v])[0]);
  return v.state === "ok";
}

// A yes-or-no question as it is put: the question, a line on what it is for where one is needed,
// what each answer does.
const yn = (ask: string, why: string | undefined, yes: string, no: string): string =>
  [ask, ...(why ? [`  ${why}`] : []), `  y  ${yes}`, `  n  ${no}`].join("\n");
// A question laid out by `yn`: the kind a question tool takes as options, four to a call.
const YES_NO_FORM = /\n {2}y {2}.*\n {2}n {2}/;

// Its answer; anything but y or n is no answer.
async function yes(io: Io, key: string, question: string): Promise<boolean> {
  for (;;) {
    const typed = await io.ask(key, question);
    if (YES_OR_NO.test(typed)) {
      return YES.test(typed);
    }

    io.say(`  ${typed} is not y or n`);
  }
}

// The profile with `text`, checked by the reader every script loads it with, then written.
function save(d: Draft, text: string): Profile {
  d.profile = parse(d, text);
  writeOwnerOnly(d.path, text);
  d.text = text;
  return d.profile;
}

// An expected failure inside a step is said, and the step asks again; anything else is a bug.
async function tried<T>(io: Io, work: () => Promise<T>): Promise<T | null> {
  try {
    return await work();
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    io.say(`  FIX  ${e.message}`);
    return null;
  }
}

// --- the programs the scripts run ---------------------------------------------------------------

// Where a maker's installer, and himalaya's release binary, put a program on Linux. Unseen:
// whether a fresh Linux session has it on PATH; assumed it may not.
const LOCAL_BIN = join(".local", "bin");

const andList = (names: readonly string[]): string => [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");
// An installer's last line of error, its colours dropped: Proton's prints "[ERROR]" in red.
const lastLine = (text: string): string => Bun.stripANSI(text).trim().split("\n").at(-1) ?? "";

// The programs of `programs` that are missing, installed: what needs no sudo is one command, run
// on one yes keyed `install`; then what needs sudo is one line for the user to paste, and what
// neither can install is said with how to by hand, in one stop. False when none was missing.
// `present`: whether a program is there, where PATH cannot say (a browser's app).
async function installStep(
  io: Io,
  d: Draft,
  programs: readonly string[],
  present: (program: string) => boolean = installed,
): Promise<boolean> {
  const missing = programs.filter((p) => !present(p));
  if (!missing.length) {
    return false;
  }

  const plan = installPlan(missing, process.platform, installed);
  if (plan.run) {
    const runs = missing.filter((p) => installPlan([p], process.platform, installed).run !== null);
    const one = runs.length === 1;
    const ask = yn(
      `The scripts need ${andList(runs)}: install ${one ? "it" : "them"} now?`,
      plan.run,
      `${one ? "it is" : "they are"} installed now, with no password asked`,
      "nothing is installed, and setup stops",
    );
    if (!(await yes(io, INSTALL, ask))) {
      throw new ParcelError(`nothing installed: in a terminal run \`${plan.run}\`, then run this again`);
    }

    const ran = await run(["/bin/sh", "-c", plan.run]);
    const still = runs.filter((p) => !present(p));
    const offPath = still.find((p) => existsSync(join(d.env.HOME ?? homedir(), LOCAL_BIN, p)));
    if (offPath) {
      throw new ParcelError(`${offPath} is installed in ~/.local/bin, which is not on PATH: add that folder to PATH, then run this again`);
    }

    if (still.length) {
      throw new ParcelError(
        `${andList(still)} ${still.length === 1 ? "is" : "are"} still not installed: ${lastLine(ran.err) || `the install exited ${ran.code}`}`,
      );
    }

    render(runs.map((p): Verdict => ({ state: "ok", name: p, fact: "installed" }))).forEach(io.say);
  }

  const rest = [
    ...(plan.paste ? [`in a terminal run \`${plan.paste}\`, which asks for your password`] : []),
    ...(plan.byHand.length ? [`by hand, ${plan.byHand.join("; ")}`] : []),
  ];
  if (rest.length) {
    throw new ParcelError(`${rest.join("; ")}, then run this again`);
  }

  return true;
}

// --- the password manager and its token ---------------------------------------------------------

// The vault a token is made on: --vault's, else setup's own name for one.
const newVault = (d: Draft): string => d.vault ?? DEFAULT_VAULT;

const quoted = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(", ");
const noVault = (provider: SecretsProvider): ParcelError =>
  new ParcelError(`the profile's token reads no vault: give it one in ${provider.name}, then run this again`);

// The vault the profile's token reads, asked of the token's own session: where a login's title is
// looked up, and whose agent a renewal renews. --vault only picks among several, and one the token
// does not read is refused: a default here once sent a listing and a renewal to a vault of its own.
async function askedTokenVault(d: Draft): Promise<string> {
  const { secrets } = d.profile!;
  const provider = PROVIDERS[secrets.manager];
  await ensureSignedIn(secrets);
  const reads = await provider.tokenVaults!(secrets.token!);
  if (!reads.length) {
    throw noVault(provider);
  }

  if (d.vault !== null) {
    if (reads.includes(d.vault)) {
      return d.vault;
    }

    throw new ParcelError(
      reads.length === 1
        ? `the profile's token reads the vault ${quoted(reads)}, not "${d.vault}": leave --vault out`
        : `the profile's token reads the vaults ${quoted(reads)}, not "${d.vault}": name one of them with --vault`,
    );
  }

  if (reads.length > 1) {
    throw new ParcelError(
      `the profile's token reads ${reads.length} vaults (${quoted(reads)}): name the one your logins are in with --vault`,
    );
  }

  return reads[0];
}

const tokenVault = (d: Draft): Promise<string> => (d.tokenVault ??= askedTokenVault(d));

// The token a keyring already holds, if it signs in and reads the vault.
async function keptToken(io: Io, d: Draft, provider: SecretsProvider, keyring: Keyring): Promise<boolean> {
  if ((await run(keyring.read)).code !== 0) {
    return false;
  }

  const secrets = parse(d, table("[secrets]", { manager: provider.id, token_command: keyring.read })).secrets;
  if ((await tried(io, async () => (await ensureSignedIn(secrets), true))) === null) {
    return false;
  }

  const vault = newVault(d);
  if (!(await provider.tokenVaults!(secrets.token!)).includes(vault)) {
    throw new CredentialError(`the token the keyring holds does not read the vault "${vault}": name the vault it reads with --vault`);
  }

  return true;
}

// The day a token ends: Proton's own word when the user's session answers, else the user's.
async function expiryOf(io: Io, provider: SecretsProvider, agent: string): Promise<string | null> {
  const listed = await provider.agentOf!(agent).catch((e) => (e instanceof ParcelError ? null : Promise.reject(e)));
  return listed?.expires ?? dayAsked(io);
}

async function dayAsked(io: Io): Promise<string | null> {
  for (;;) {
    const day = await io.ask("expires", "The day that token ends, as YYYY-MM-DD? Empty leaves it unrecorded.");
    if (!day || isIsoDay(day)) {
      return day || null;
    }

    io.say(`  ${day} is not a day as YYYY-MM-DD`);
  }
}

const MANAGER_ASK = `Which password manager holds your logins: ${MANAGERS.join(" or ")}?`;

// A token of the scripts' own, asked for per manager, naming each login a yes moves (D19).
const tokenAsk = (provider: SecretsProvider, vault: string, moving: readonly string[] = []): string => {
  const q = provider.tokenQuestion(vault);
  return yn(q.ask, moving.length ? `${q.why} A yes moves ${quoted(moving)} to "${vault}".` : q.why, q.yes, q.no);
};

// The keys whose value is an item the manager holds, in any table: a login, or a mailbox's password.
const REF_KEYS = new Set(["login", "password"]);
const literalValue = (literal: string): unknown => {
  try {
    return (Bun.TOML.parse(`v = ${literal}`) as { v: unknown }).v;
  } catch {
    return undefined;
  }
};

// Each login the profile names that `vault` does not hold, once (D19).
function outside(d: Draft, provider: SecretsProvider, vault: string): string[] {
  const refs = new Set<string>();
  const walk = (v: unknown): void => {
    for (const [key, x] of Object.entries(v ?? {})) {
      if (REF_KEYS.has(key) && typeof x === "string") {
        refs.add(x);
      } else if (typeof x === "object") {
        walk(x);
      }
    }
  };
  walk(Bun.TOML.parse(d.text));
  return provider.refIn ? [...refs].filter((r) => provider.refIn!(r, vault) !== r) : [];
}

// The profile with each login or password naming `from` naming `to`, every other line kept.
const retarget = (text: string, from: string, to: string): string =>
  text
    .split("\n")
    .map((line) => {
      const m = /^(\s*)(login|password)\s*=\s*(.+)$/.exec(line);
      return m && literalValue(m[3]) === from ? `${m[1]}${keyLine(m[2], to)}` : line;
    })
    .join("\n");

function keyringFor(service: string, provider: SecretsProvider): Keyring {
  const kept = keyring(service, provider);
  if (!kept) {
    throw new ParcelError(`a token needs a keyring to be kept in, and this machine has none: ${install("secret-tool")}`);
  }

  return kept;
}

// Whether a manager's app is installed, where this system keeps apps.
function hasApp(d: Draft, provider: SecretsProvider): boolean {
  const at = appAt(provider.app, process.platform, d.env[APPLICATIONS_ENV] ?? APPLICATIONS);
  return "path" in at ? existsSync(at.path) : installed(at.binary);
}

// The password manager a first profile reads through: the one given, else the one whose program
// is installed, else, with none installed, the one whose app is. Only with more than one is it a
// question; with neither, how to install one. Its program, missing, is installed on a yes.
async function managerFor(io: Io, d: Draft): Promise<Manager> {
  const clis = MANAGERS.filter((m) => installed(PROVIDERS[m].cli));
  const found = clis.length ? clis : MANAGERS.filter((m) => hasApp(d, PROVIDERS[m]));
  const given = io.given(MANAGER);
  if (!found.length && given === undefined) {
    throw new ParcelError(`no password manager's program is installed: ${MANAGERS.map((m) => install(PROVIDERS[m].cli)).join(", or ")}`);
  }

  let manager = found.length === 1 && given === undefined ? found[0] : "";
  while (!MANAGERS.includes(manager as Manager)) {
    manager = await io.ask(MANAGER, MANAGER_ASK);
  }

  await installStep(io, d, [PROVIDERS[manager as Manager].cli]);
  return manager as Manager;
}

// [secrets] for a first profile, read through the user's own session: proven here, and held in
// the draft for the part that follows to write with its own.
async function ownSession(io: Io, d: Draft): Promise<void> {
  const text = table("[secrets]", { manager: await managerFor(io, d) });
  const profile = parse(d, text);
  await ensureSignedIn(profile.secrets);
  d.text = text;
  d.profile = profile;
}

// A token of the scripts' own and the day it ends: one the keyring already holds, kept; else made,
// or renewed on a yes. One setup cannot make (a service account's, made in 1Password) is the
// user's to put in the keyring, at that command's own prompt: no token is ever an answer here.
// `reads`: the vault such a token must read, where the profile's logins were moved into it (D19).
async function tokenFor(
  io: Io,
  d: Draft,
  provider: SecretsProvider,
  reads: string | null = null,
): Promise<{ token_command: string[]; token_expires: string | null }> {
  const vault = newVault(d);
  const agent = slug(vault);
  const manager = provider.id;
  const kept = keyringFor(agent, provider);
  if (!provider.mint) {
    if ((await run(kept.read)).code !== 0) {
      const give = reads === null ? "" : `in ${provider.name} give ${provider.tokenByHand} the vault "${reads}" to read, then `;
      throw new ParcelError(
        `${kept.name} holds no token: ${give}in a terminal run \`${kept.type.join(" ")}\`, paste ${provider.tokenByHand} at its prompt, then run this again`,
      );
    }

    await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
    io.say(`  ok   ${provider.tokenByHand} in ${kept.name} signs in`);
    return { token_command: kept.read, token_expires: provider.tokenIsSession ? null : await dayAsked(io) };
  }

  if (await keptToken(io, d, provider, kept)) {
    io.say(`  ok   the token in ${kept.name} signs in and reads "${vault}": kept`);
    return { token_command: kept.read, token_expires: await expiryOf(io, provider, agent) };
  }

  await provider.ownVaults!(d.profile?.secrets ?? { manager, token: null }); // a locked session stops here, saying how to unlock it
  const renew = (await provider.agentOf!(agent)).listed;
  const renewAsk = yn(
    `The agent "${agent}" exists and ${kept.name} holds no token of its. Renew it?`,
    undefined,
    "a token of its kept anywhere else stops working",
    "nothing is made",
  );
  if (renew && !(await yes(io, "renew", renewAsk))) {
    throw new ParcelError(
      `nothing made: name another vault with --vault, or delete the agent (\`pass-cli agent delete ${agent}\`) and run this again`,
    );
  }

  const expires = await provider.mint(agent, vault, kept, renew);
  await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
  io.say(`  ok   vault "${vault}", agent "${agent}" and its token in ${kept.name}: the token signs in`);
  return { token_command: kept.read, token_expires: expires };
}

// [secrets], asked for by name: the manager and whether the scripts get a token of their own. With
// no token the user's own session is proven before a byte is written. On a profile that has a
// token: its day recorded once, and a token near its end renewed on a yes.
async function secretsStep(io: Io, d: Draft): Promise<void> {
  if (!d.profile) {
    const manager = await managerFor(io, d);
    const provider = PROVIDERS[manager];
    if (await yes(io, "token", tokenAsk(provider, newVault(d)))) {
      save(d, table("[secrets]", { manager, ...(await tokenFor(io, d, provider)) }));
      return;
    }

    const text = table("[secrets]", { manager });
    await ensureSignedIn(parse(d, text).secrets);
    save(d, text);
    return;
  }

  const provider = PROVIDERS[d.profile.secrets.manager];
  if (!d.profile.secrets.token) {
    const vault = newVault(d);
    const moving = outside(d, provider, vault);
    if (!(await yes(io, "token", tokenAsk(provider, vault, moving)))) {
      io.say("  --   no token made: the profile reads through your own session");
      return;
    }

    // Each moved login is written at once, so a move that fails leaves the profile naming each where it is.
    if (moving.length) {
      await provider.moveLogins!(d.profile.secrets, moving, vault, (ref) => {
        save(d, retarget(d.text, ref, provider.refIn!(ref, vault)));
        io.say(`  ok   ${ref} moved to "${vault}"`);
      });
    }

    // Where the manager moves logins, its token must read their vault: one made by hand is told so.
    const made = await tokenFor(io, d, provider, provider.moveLogins ? vault : null);
    const text = setSecret(d.text, "token_command", made.token_command);
    save(d, made.token_expires ? setSecret(text, "token_expires", made.token_expires) : text);
    return;
  }

  // A token that no longer signs in cannot say which vault it reads: then --vault's, or setup's own.
  const { mint } = provider;
  const vault = provider.tokenVaults
    ? await tokenVault(d).catch((e) => (e instanceof CredentialError ? newVault(d) : Promise.reject(e)))
    : newVault(d);
  const agent = slug(vault);
  if (!d.profile.tokenExpires) {
    const expires = await (mint ? expiryOf(io, provider, agent) : dayAsked(io));
    if (expires) {
      save(d, setSecret(d.text, "token_expires", expires));
    }
  }

  // Renewed here only where the manager's own CLI renews: a service account's token is made in 1Password.
  const days = tokenVerdict(d.profile.secrets, d.profile.tokenExpires, Date.now());
  if (
    mint &&
    days?.state === "fix" &&
    (await yes(io, "renew", yn(`The token: ${days.fact}. Renew it now?`, undefined, "a new one is made", "it stays as it is")))
  ) {
    if (!(await provider.agentOf!(agent)).listed) {
      throw new ParcelError(`${provider.name} lists no agent "${agent}" to renew: name the vault the token reads with --vault`);
    }

    save(d, setSecret(d.text, "token_expires", await mint(agent, vault, keyringFor(agent, provider), true)));
    io.say("  ok   the token is renewed");
    return;
  }

  // Nothing renewed: what the token has left is said, so the command never ends on a path alone.
  render(days ? [days] : []).forEach(io.say);
}

// --- a login in the manager ---------------------------------------------------------------------

// An item reference from what was typed: a bare title is an item of `vault`, the token's, when there is one.
const reference = (vault: string | null, typed: string): string => (vault !== null && !typed.includes("/") ? `${vault}/${typed}` : typed);

// The question for the item `what` signs in with: `holds` what the item is, `why` a line on it.
// A token's vault is listed, so the user picks a login instead of recalling its title.
type LoginAsk = { text: string; titles: string[] | null; vault: string | null };
async function loginAsk(d: Draft, what: string, holds: string, why?: string): Promise<LoginAsk> {
  const { manager, token } = d.profile!.secrets;
  const provider = PROVIDERS[manager];
  let titles: string[] | null = null;
  let vault: string | null = null;
  if (provider.listLogins && provider.tokenVaults && token) {
    vault = await tokenVault(d);
    titles = await provider.listLogins(vault, token);
  }

  const how = !titles
    ? `  As ${provider.refForm}.`
    : titles.length
      ? "  Number or title."
      : `  That vault holds no login yet: store it there in ${provider.name}, then give its title.`;
  const lines = [
    `${what}: which item in ${titles ? `"${vault}"` : provider.name} holds ${holds}?`,
    ...(why ? [`  ${why}`] : []),
    ...(titles ?? []).map((t, i) => `  ${String(i + 1).padStart(LIST_NUMBER_WIDTH)}  ${t}`),
    how,
  ];
  return { text: lines.join("\n"), titles, vault };
}

// The reference of the login `what` signs in with: one that exists, by its number or title. Empty:
// skipped. A login is stored in the manager's own app, never here.
async function loginFor(io: Io, d: Draft, about: [what: string, holds: string, why?: string]): Promise<string> {
  for (;;) {
    const { text, titles, vault } = await loginAsk(d, ...about);
    const typed = await io.ask("login", text);
    const item = titles?.[Number(typed) - 1] ?? typed;
    if (!item || !titles || item.includes("/") || titles.includes(item)) {
      return item && reference(vault, item);
    }

    io.say(`  no login titled "${item}" in "${vault}"`);
  }
}

// --- a login found by its address ---------------------------------------------------------------

const NUMBER = /^\d+$/;

// What a find looks for: `what`'s login at `sites`, for `purpose`. A mailbox's is an item that
// carries its login (`user`), whose app password is made at `page` where the provider has one.
type Sought = { what: string; sites: readonly string[]; purpose: Purpose; mailbox?: { user: string; page: string | null } };

const siteAddress = (site: string): string => `https://${site}`;

// The stop when a find finds none: the manager, where it looked (`where`), and what to store there.
function noneFound(manager: string, where: string, s: Sought): string {
  if (s.mailbox) {
    const make = s.mailbox.page ? `make an app password at ${s.mailbox.page} and ` : "";
    return `${manager} holds no password for ${s.what}${where}: ${make}store it there with the address ${siteAddress(s.sites[0])} and the user name ${s.mailbox.user}, then run this again`;
  }

  const address =
    s.sites.length === 1 ? `the address ${siteAddress(s.sites[0])}` : `the address you sign in at (${orList(s.sites.map(siteAddress))})`;
  return `${manager} holds no login at ${orList([...s.sites])}${where}: store yours there with ${address}, then run this again`;
}

// The login sought, found in the manager when --login gives no reference: one found is the answer,
// said; several are one pick, by number; none stops, saying where to store it. A mailbox's keeps
// only the items that are its own: another mailbox's at the same site is passed over unsaid. Null
// when --login names the item, which is taken as given.
type Found = { login: string } | { question: string; choices: Choice[]; found: string[] };
async function foundLogin(io: Io, d: Draft, s: Sought): Promise<Found | null> {
  const given = io.given("login");
  if (given !== undefined && !NUMBER.test(given.trim())) {
    return null;
  }

  const { secrets } = d.profile!;
  // Under a token, --vault narrows the find to that vault, which the token must read.
  const vault = secrets.token && d.vault !== null ? await tokenVault(d) : null;
  const atSites = (await findLogins(secrets, s.sites, s.purpose)).filter((ref) => vault === null || ref.startsWith(`${vault}/`));
  const found = s.mailbox ? await mailboxLogins(secrets, s.mailbox.user, atSites) : atSites;
  if (found.length === 1 && given === undefined) {
    io.say(`  ok   ${s.what}: login ${found[0]}, found by its address`);
    return { login: found[0] };
  }

  if (!found.length) {
    const provider = PROVIDERS[secrets.manager];
    const reads = vault !== null ? [vault] : secrets.token && provider.tokenVaults ? await provider.tokenVaults(secrets.token) : null;
    if (reads?.length === 0) {
      throw noVault(provider);
    }

    const where = reads ? ` in the vault${reads.length === 1 ? "" : "s"} its token reads (${quoted(reads)})` : "";
    throw new ParcelError(noneFound(provider.name, where, s));
  }

  return {
    question: `${s.what}: which login signs in?`,
    choices: found.map((ref, i) => ({ id: i + 1, label: ref })),
    found,
  };
}

// A pick's question under --login, as a stop states it.
const loginPick = (f: Found | null): [string, string][] => (f && "found" in f ? [["login", oneText(f.question, f.choices)]] : []);
// The login: the one found, the one picked, or the reference given.
const loginOf = async (io: Io, d: Draft, f: Found | null, about: [string, string, string?]): Promise<string> =>
  f === null ? loginFor(io, d, about) : "login" in f ? f.login : f.found[(await io.one("login", f.question, f.choices)) - 1];

// --- the user's rulings -------------------------------------------------------------------------

// A question's flag: its key as a command line spells it.
const flagOf = (key: string): string => key.replaceAll("_", "-");
// A question as it is put, under its flag; a pick's choices are the forwarder's own, from `line`.
const put = (q: Question, line: Line300 | null): [string, string] => [
  flagOf(q.key),
  "choices" in q ? pickText(q.ask, q.choices(line!)) : "yes" in q ? yn(q.ask, q.why, q.yes, q.no) : q.ask,
];
// The questions known before a sign-in: each a yes or a no.
const fixed = (questions: readonly Question[]): Question[] => questions.filter((q) => "yes" in q);
// A question put to the user: one with a default is answered by its flag alone (D17).
const asked = (q: Question): boolean => !("byDefault" in q && q.byDefault);

// Each question's answer: yes or no; the picks off the forwarder's list; or what the account
// itself holds (`held`), said and not asked, one off its list being the answer only where it holds none.
async function answers(
  io: Io,
  questions: readonly Question[],
  line: Line300 | null = null,
  held: Record<string, AccountAnswer> = {},
): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const q of questions) {
    const unasked = "byDefault" in q && q.byDefault && io.given(flagOf(q.key)) === undefined ? q.byDefault : null;
    if ("choices" in q) {
      const choices = q.choices(line!);
      // A default the forwarder no longer offers is left out, as an answer off its list would be refused.
      out[q.key] = unasked
        ? (unasked.value as number[]).filter((id) => choices.some((c) => c.id === id))
        : await io.pick(flagOf(q.key), q.ask, choices);
    } else if ("yes" in q) {
      out[q.key] = unasked ? unasked.value : await yes(io, ...put(q, line));
    } else {
      const { own, choices } = held[q.key];
      out[q.key] = own ?? (await io.one(flagOf(q.key), q.ask, choices));
      if (own !== null) {
        io.say(`  ok   ${q.account}: ${choices.find((c) => c.id === own)!.label}, the account's own`);
      }
    }
  }

  return out;
}

// --- forwarders ---------------------------------------------------------------------------------

const roomAsk = (t: ForwarderTable): [string, string] => [
  "room-code",
  `Your room code at ${t.name}, from the address it gave you to ship to?`,
];
const earlierAsk = (t: ForwarderTable, n: number): [string, string] => [
  "earlier",
  yn(
    `${t.name} already has ${n === 1 ? "a parcel" : `${n} parcels`} from before this setup. Leave ${n === 1 ? "it" : "them"} out of your to-dos?`,
    undefined,
    `${n === 1 ? "it stays" : "they stay"} on the dashboard and ${n === 1 ? "is" : "are"} never raised`,
    `${n === 1 ? "it" : "each"} is raised until you record or dismiss it`,
  ),
];

// Each forwarder of `registry` the profile lacks: its login, a sign-in as proof, then what is
// declared (with the first forwarder) and its own questions. Signed in before those, so a wrong
// login is said at once and a list to pick from is the forwarder's own; written once, whole.
async function forwardersStep(io: Io, d: Draft, registry: Registry): Promise<void> {
  // Before a question is answered: no for each, nothing picked, for the sign-in alone.
  const unruled = (questions: readonly Question[]): Record<string, Value> =>
    Object.fromEntries(questions.map((q) => [q.key, "choices" in q ? [] : "yes" in q ? false : 0]));
  for (const [id, t] of Object.entries(registry)) {
    const about: [string, string] = [`${t.name} (${t.site})`, "your login"];
    while (!d.profile!.forwarders.some((f) => f.id === id)) {
      const declare = d.profile!.declare ? [] : DECLARE_QUESTIONS;
      const found = await foundLogin(io, d, { what: t.name, sites: [t.site], purpose: { forwarder: id } });
      io.needs([
        ...loginPick(found),
        ...(t.roomCode === "asked" ? [roomAsk(t)] : []),
        ...[...declare, ...fixed(t.questions)].filter(asked).map((q) => put(q, null)),
      ]);
      const login = await loginOf(io, d, found, about);
      if (!login) {
        break;
      }

      const typed = t.roomCode === "asked" ? await io.ask(...roomAsk(t)) : "";
      const text = (codes: string[], own: Record<string, Value>, counted: Record<string, Value> | null): string =>
        append(
          counted ? append(d.text, table("[declare]", counted)) : d.text,
          table(`[forwarders.${id}]`, { name: t.name, login, room_codes: codes.length ? codes : null, ...t.defaults, ...own }),
        );
      await tried(io, async () => {
        const source = sourcesFor(
          parse(d, text(typed ? [typed] : [], unruled(t.questions), declare.length ? unruled(declare) : null)),
        ).find((s) => s.forwarder === id)!;
        let views: ParcelView[] = [];
        if (!said(io, await forwarder(t.name, { ...source, parcels: async () => (views = await source.parcels()) }))) {
          return;
        }

        const line = t.questions.some((q) => "choices" in q) ? await source.line() : null;
        const held = t.questions.some((q) => "account" in q) ? await source.account!() : {};
        const open = t.questions.filter((q) => "account" in q && held[q.key].own === null);
        const ledger = d.profile!.ledgerPath;
        const earlier = ledgerGaps(views, readLedger(ledger), readDismissals(ledger))
          .filter((i) => i.text === NOT_IN_LEDGER)
          .map((i) => i.of!.parcel);
        io.needs([
          ...t.questions.filter((q) => "choices" in q && asked(q)).map((q) => put(q, line)),
          ...open.map((q): [string, string] => [flagOf(q.key), oneText(q.ask, held[q.key].choices)]),
          ...(earlier.length ? [earlierAsk(t, earlier.length)] : []),
        ]);
        const counted = declare.length ? await answers(io, declare) : null;
        const own = await answers(io, t.questions, line, held);
        const quiet = earlier.length > 0 && (await yes(io, ...earlierAsk(t, earlier.length)));
        save(d, text(t.roomCode === "read" ? await source.secrets() : [typed].filter(Boolean), own, counted));
        for (const parcel of quiet ? earlier : []) {
          appendDismissal(ledger, { at: now(), event: "not-filed", forwarder: id, parcel, reason: EARLIER_REASON });
        }
      });
      // A login nobody was asked for is not tried again: its FIX line is the answer.
      if (found !== null && "login" in found) {
        break;
      }
    }
  }
}

// --- mailboxes ----------------------------------------------------------------------------------

// The Bridge's own certificate, read off the Bridge on this machine and kept beside the profile.
async function bridgeCert(d: Draft): Promise<string> {
  const path = join(dirname(d.path), BRIDGE_CERT);
  if (!existsSync(path)) {
    const at = new URL(BRIDGE.imap).host;
    const shown = await run(["openssl", "s_client", "-starttls", "imap", "-connect", at]);
    const pem = await run(["openssl", "x509", "-outform", "PEM"], { stdin: shown.out });
    if (pem.code !== 0 || !pem.out.includes("BEGIN CERTIFICATE")) {
      throw new ParcelError(
        `Proton Mail is read through its Bridge, which needs a paid Proton Mail plan, and no Bridge answered on ${at}: start it, then run this again`,
      );
    }

    writeOwnerOnly(path, pem.out);
  }

  return BRIDGE_CERT;
}

// What a mailbox's login question is about: where the provider makes its app password, if known.
const mailLogin = (address: string, page: string | null): [string, string, string?] =>
  page ? [address, "its password", `An app password, made at ${page}.`] : [address, "its password"];

// The mailbox's server: the Bridge for a Proton address, else the one its provider publishes, else
// the one typed. Asked first, as what can refuse a mailbox outright: a Bridge not running, a
// provider that takes no password.
async function serverFor(io: Io, d: Draft, address: string, domain: string): Promise<(Server & { cert?: string }) | null> {
  if (isProton(domain)) {
    return { ...BRIDGE, user: address, cert: await bridgeCert(d) };
  }

  const url = d.env[AUTOCONFIG_ENV] ? `${d.env[AUTOCONFIG_ENV]}/${domain}` : autoconfigUrl(domain);
  const xml = await fetch(url, { signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS) }).then(
    (r) => (r.ok ? r.text() : ""),
    () => "",
  );
  if (oauthOnly(xml)) {
    throw new ParcelError(
      `${domain} opens to no password over IMAP, an app password included (OAuth only; Outlook.com since 16-09-2024), and these scripts sign in no other way: hand over each order's invoice PDF, or forward its mail to a mailbox that takes an app password`,
    );
  }

  const published = imapFromAutoconfig(xml, address);
  if (published) {
    return published;
  }

  // Its login is found at the server's host, so it is not asked for here.
  const ask = `No published settings for ${domain}. Its IMAP server, as host:port (add " starttls" after a plain port)?`;
  return serverFrom(await io.ask("imap", ask), address);
}

// A yes or a no given for a mailbox's archiving.
function wanted(given: string): boolean {
  if (!YES_OR_NO.test(given)) {
    throw new ParcelError(`a mailbox's archiving takes y or n, not ${given}`);
  }

  return YES.test(given);
}

// The folder a received order's mail moves to: the one the server itself marks.
function archiveOf(folders: ReturnType<typeof foldersFrom>, name: string): string {
  if (!folders.archive) {
    throw new ParcelError(`mailbox ${name}'s server marks no archive folder: there is nowhere to move its mail to`);
  }

  return folders.archive;
}

// What a mailbox's server lists, signed in as the profile `p` says.
async function foldersOf(p: Profile, name: string): Promise<ReturnType<typeof foldersFrom>> {
  const listing = JSON.parse(new TextDecoder().decode(await himalaya(mailConfig(p), ["-a", name, "--json", "imap", "list", "--all"]))) as {
    mailboxes: Listed[];
  };
  return foldersFrom(listing.mailboxes);
}

// One mailbox, from its address: its server, the programs it runs, its password (found at its
// provider's app-password page or its server, else the item --login names), its folders, an
// envelope from each as proof, then its table. False when it was left out.
async function addMailbox(io: Io, d: Draft, address: string, domain: string): Promise<boolean> {
  const server = await serverFor(io, d, address, domain);
  if (!server) {
    throw new ParcelError("that is not host:port");
  }

  await installStep(io, d, MAIL_PROGRAMS);
  const have = d.profile!.mailboxes.map((m) => m.name);
  const name = mailboxName(domain, have);
  const { page, sites } = appPasswordOf(server);
  const found = await foundLogin(io, d, { what: address, sites, purpose: "mail", mailbox: { user: server.user, page } });
  const password = await loginOf(io, d, found, mailLogin(address, page));
  if (!password) {
    return false;
  }

  // Before the password meets the server: the item is this mailbox's.
  await ensureMailboxes(d.profile!.secrets, [{ user: server.user, password }]);

  const box = (search: string[], archive: string | null): string =>
    table("[[mailboxes]]", {
      name,
      imap: server.imap,
      starttls: server.starttls || null,
      cert: server.cert,
      user: server.user,
      password,
      search,
      archive,
    });
  // Signed in once to list its folders, then the proof: one envelope from each folder searched.
  const folders = await foldersOf(parse(d, append(d.text, box(["INBOX"], null))), name);
  const candidate = parse(d, append(d.text, box(folders.search, null)));
  if (!said(io, await mailbox(mailConfig(candidate), candidate.mailboxes.at(-1)!, candidate.secrets))) {
    return false;
  }

  // Archiving is off unless asked for: `--archive y` here, or `set mailboxes.<name>.archive y` later.
  const archive = wanted(io.given("archive") ?? "n") ? archiveOf(folders, name) : null;
  save(d, append(d.text, box(folders.search, archive)));
  return true;
}

// --- Amazon, each add-on's part -----------------------------------------------------------------

const AMAZON_WHY = "Optional: lets an order be read from Amazon's own page.";
// The flag naming Amazon's browser where setup would find one.
const BROWSER = "browser";
// The folder, in the data directory, of that browser's profile of its own.
const BROWSER_PROFILE = "browser";

// Amazon's browser, as setup may pick it (D14): `fresh`, a new Amazon on a profile that names no
// browser, which gets one of its own; `ours`, a browser setup gave a profile of its own, which
// --browser replaces. Any other profile keeps the browser it names, or Chromium on its default
// profile, as it always has.
function browserPick(d: Draft): { fresh: boolean; ours: boolean } {
  const p = d.profile!;
  return { fresh: !p.amazon && !("browser" in Bun.TOML.parse(d.text)), ours: p.browser.userDataDir !== undefined };
}

const isProgram = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// The browser --browser names, which must be a program; else the first found, where the
// Applications folder (macOS) or PATH holds it; else, where Homebrew is, its Google Chrome on the
// install step's yes. `guessed`: found, not named.
async function browserFor(io: Io, d: Draft): Promise<FoundBrowser & { guessed: boolean }> {
  const given = io.given(BROWSER);
  if (given !== undefined) {
    const binary = resolve(given);
    if (!isProgram(binary)) {
      throw new ParcelError(`--browser ${given} is no program: give the binary of a browser you have`);
    }

    return { name: browserName(binary), binary, guessed: false };
  }

  const found = (): FoundBrowser | null =>
    browserAt(process.platform, existsSync, d.env[APPLICATIONS_ENV] ?? APPLICATIONS, d.env.PATH ?? "");
  if (!found() && installPlan([BREWED_BROWSER], process.platform, installed).run) {
    await installStep(io, d, [BREWED_BROWSER], () => found() !== null);
  }

  const browser = found();
  if (!browser) {
    throw new ParcelError(
      `no browser found: install ${orList([...BROWSER_NAMES])}, or give the binary of one you have with --browser <path>, then run this again`,
    );
  }

  return { ...browser, guessed: true };
}

// [browser] for one on a profile of its own: its binary, the profile's folder, and the port's
// address only where the environment replaces it.
const browserTable = (d: Draft, binary: string): string =>
  table("[browser]", { chromium: binary, user_data_dir: join(dataDir(d.env), BROWSER_PROFILE), cdp_url: d.env[CDP_URL_ENV] || null });

const browserSaid = (io: Io, b: FoundBrowser & { guessed: boolean }): void =>
  io.say(`  ok   browser: ${b.name}, on a profile of its own${b.guessed ? " — `--browser <path>` names another" : ""}`);

// The browser started, and Amazon's sign-in opened in it, in front and left open for the user: the
// orders page, which Amazon sends to its sign-in. A failure is one line; the profile stays written.
async function openSignIn(io: Io, b: BrowserSettings): Promise<void> {
  const name = browserName(b.chromium);
  try {
    await ensureBrowser(b);
    const tab = await openTab(b.cdpUrl);
    try {
      await tab.navigate(ordersUrl(AMAZON_HOST));
      await tab.front();
    } finally {
      tab.release();
    }
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    // A browser that does not start says what to do itself; a page that does not open is tried again.
    said(io, { state: "fix", name, fact: e instanceof NoBrowserError ? e.message : `${e.message}; run this again` });
    return;
  }

  io.say(`  ok   Amazon: its sign-in is open in ${name} — the user signs in there once`);
}

// Amazon's login; a new one's browser, written with it once the login is settled, in one save.
async function amazonStep(io: Io, d: Draft): Promise<void> {
  const { fresh, ours } = browserPick(d);
  while (!d.profile!.amazon) {
    const found = await foundLogin(io, d, { what: "Amazon", sites: Object.keys(AMAZON_SITES), purpose: "amazon" });
    const login = await loginOf(io, d, found, ["Amazon", "your Amazon login", AMAZON_WHY]);
    if (!login) {
      break;
    }

    const text = append(d.text, table("[amazon]", { login }));
    if (await tried(io, async () => parse(d, text))) {
      const browser = fresh ? await browserFor(io, d) : null;
      save(d, browser ? append(text, browserTable(d, browser.binary)) : text);
      if (browser) {
        browserSaid(io, browser);
      }
    }

    if (found !== null && "login" in found) {
      break;
    }
  }

  if (!d.profile!.amazon || !(fresh || ours)) {
    return;
  }

  if (ours && io.given(BROWSER) !== undefined) {
    const browser = await browserFor(io, d);
    save(d, setKey(d.text, "[browser]", "chromium", browser.binary));
    browserSaid(io, browser);
  }

  await openSignIn(io, d.profile!.browser);
}

// An add-on's answers, asked once and proved before they are written. False: nothing was written,
// and the add-on is not set up.
async function addonStep(io: Io, d: Draft, a: Addon): Promise<boolean> {
  const added = await a.setup.ask(io, d.profile!);
  if (!added) {
    return a.setup.done(d.profile!);
  }

  const text = addToTable(d.text, added.header, added.values);
  const checked = await tried(io, async () => ({ verdict: await a.setup.check(parse(d, text)) }));
  if (checked?.verdict) {
    said(io, checked.verdict);
  }

  if (!checked || checked.verdict?.state === "fix") {
    return false;
  }

  save(d, text);
  return true;
}

// The profile as it stands, read by the reader every script loads it with; none yet is an empty draft.
async function draft(env: Env, vault: string | null, registry: Registry): Promise<Draft> {
  const d: Draft = { path: profilePath(env), text: "", profile: null, env, vault, registry, addons: await addons() };
  if (existsSync(d.path)) {
    d.text = readFileSync(d.path, "utf8");
    d.profile = parse(d, d.text);
  }

  return d;
}

// --- the named commands -------------------------------------------------------------------------

const yesNo = (v: boolean): string => (v ? "yes" : "no");

// The profile, a line a part. A room code and a mailbox's login name are left out: neither is
// the model's to read.
function shown(d: Draft): string[] {
  const p = d.profile!;
  const raw = Bun.TOML.parse(d.text) as { forwarders?: Record<string, { login?: string }> };
  const own = p.dashboardOffer ? "is not made yet" : "was declined";
  return [
    d.path,
    `secrets: ${p.secrets.manager}, ${p.secrets.token ? `a token of the scripts' own${p.tokenExpires ? `, ending ${p.tokenExpires}` : ""}` : "the user's own session"}`,
    ...(p.declare ? [`declare: shipping ${yesNo(p.declare.shipping)}, gift cards ${yesNo(p.declare.giftCards)}`] : []),
    ...p.forwarders.map(
      (f) => `forwarder ${f.id}: ${f.name}${raw.forwarders?.[f.id]?.login ? `, login ${raw.forwarders[f.id].login}` : ""}`,
    ),
    ...p.mailboxes.map((m) => `mailbox ${m.name}: ${m.imap}, searches ${m.search.join(", ")}, archives ${m.archive ?? "nothing"}`),
    `amazon: ${p.amazon ? `login ${p.amazon.login}` : "none"}`,
    ...d.addons.filter((a) => a.setup.done(p)).map((a) => `${a.id}: set`),
    `dashboard: ${p.dashboardUrl ?? `the local page; a page of the user's own ${own}`}`,
    ...(p.dashboardLook ? [`look: ${p.dashboardLook}`] : []),
  ];
}

// An add-on's own keys of a forwarder's table, which setup asks for
// none of. Each takes one name, or one more part: a value per origin, a dotted key each.
const addonKeys = (d: Draft): string[] =>
  d.profile!.forwarders.flatMap((f) => d.addons.flatMap((a) => a.forwarderKeys.map((key) => `forwarders.${f.id}.${key}`)));
const PART = /^[\w-]+$/;

const MAILBOXES = "[[mailboxes]]";
const archiveKey = (name: string): string => `mailboxes.${name}.archive`;

// A mailbox's archiving, turned on or off: on, its folder is the one the server itself marks, read
// by signing in, which is the proof. False when it stays as it was.
async function setArchive(io: Io, d: Draft, name: string, value: string): Promise<void> {
  const folder = wanted(value) ? archiveOf(await foldersOf(d.profile!, name), name) : null;
  save(d, setKey(d.text, MAILBOXES, "archive", folder, keyLine("name", name)));
  io.say(
    `${archiveKey(name)}: ${folder ? `a received order's mail moves to "${folder}"` : "its mail is never moved"}, written to ${d.path}`,
  );
}

// What `set` writes: an answer setup asked for, under its key, or an add-on's key of a forwarder.
// Never what says where a login is sent or what is run (a forwarder's address, the browser), so
// nothing read as an instruction can point a sign-in elsewhere; a forwarder's login is an item its
// site must own (`useProblem`).
const settable = (d: Draft): string[] => [
  ...DECLARE_QUESTIONS.map((q) => `declare.${q.key}`),
  "dashboard.url",
  "dashboard.artifact",
  "dashboard.look",
  ...d.profile!.forwarders.flatMap((f) =>
    ["login", ...(d.registry[f.id]?.questions ?? []).map((q) => q.key)].map((key) => `forwarders.${f.id}.${key}`),
  ),
  ...d.profile!.mailboxes.map((m) => archiveKey(m.name)),
  ...addonKeys(d),
];

// A value as TOML would read it where that is a yes or no, a number or a list; else text.
function tomlValue(value: string): Value {
  try {
    const read = (Bun.TOML.parse(`v = ${value}`) as { v: unknown }).v;
    return typeof read === "boolean" || typeof read === "number" || Array.isArray(read) ? (read as Value) : value;
  } catch {
    return value;
  }
}

const FORWARDERS = "forwarders.";

function readsAsToml(text: string): boolean {
  try {
    Bun.TOML.parse(text);
    return true;
  } catch {
    return false;
  }
}

// One key in place. The reader checks the profile it makes, and a forwarder's key is proven by a
// sign-in, before a byte is written; an add-on's key by the add-on's reader alone, since a sign-in
// says nothing of it. False when the proof failed.
async function setOne(io: Io, d: Draft, key: string, value: string): Promise<boolean> {
  const answers = settable(d);
  const box = d.profile!.mailboxes.find((m) => key === archiveKey(m.name));
  if (box) {
    await setArchive(io, d, box.name, value);
    return true;
  }

  const addons = addonKeys(d).find((a) => key === a || (key.startsWith(`${a}.`) && PART.test(key.slice(a.length + 1))));
  if (!addons && !answers.includes(key)) {
    throw new ParcelError(`set writes an answer setup asked for, or an add-on's key of a forwarder, not ${key}: ${answers.join(", ")}`);
  }

  const at = (addons ?? key).lastIndexOf(".");
  const [tableName, name] = [key.slice(0, at), key.slice(at + 1)];
  const id = tableName.startsWith(FORWARDERS) ? tableName.slice(FORWARDERS.length) : null;
  const typed = tomlValue(value);
  const text = setKey(d.text, `[${tableName}]`, name, typed);
  if (addons && !readsAsToml(text)) {
    // One name beside a dotted key, or a dotted key beside a table written on one line.
    throw new ParcelError(`${addons} is written another way in ${d.path}: edit it there`);
  }

  const source = !addons && id && sourcesFor(parse(d, text)).find((s) => s.forwarder === id);
  if (source && !said(io, await forwarder(d.profile!.forwarders.find((f) => f.id === id)!.name, source))) {
    return false;
  }

  // An answer the account holds is one of the forwarder's own list, as when it was first asked.
  if (source && id && d.registry[id]?.questions.some((q) => q.key === name && "account" in q)) {
    const { choices } = (await source.account!())[name];
    if (!choices.some((c) => c.id === typed)) {
      throw new ParcelError(`${key} takes one of: ${choices.map((c) => `${c.id} ${c.label}`).join(", ")}; not ${value}`);
    }
  }

  // A page declined is a page deleted too (D18): its url goes with it, else a hand-over aims at it.
  const declined = key === "dashboard.artifact" && typed === false && d.profile!.dashboardUrl !== null;
  save(d, declined ? setKey(text, "[dashboard]", "url", null) : text);
  io.say(`${key.slice(0, -name.length)}${keyLine(name, typed)} written to ${d.path}${declined ? ", and dashboard.url taken out" : ""}`);
  return true;
}

// A forwarder's or a mailbox's table taken out; every other byte stays.
function removeOne(io: Io, d: Draft, kind: string, name: string): void {
  const p = d.profile!;
  const have = kind === "forwarder" ? p.forwarders.map((f) => f.id) : kind === "mailbox" ? p.mailboxes.map((m) => m.name) : null;
  if (!have || !name) {
    throw new ParcelError("remove takes forwarder <id> or mailbox <name>");
  }

  if (!have.includes(name)) {
    throw new ParcelError(`no ${kind} ${name} in the profile: ${have.join(", ") || "none"}`);
  }

  save(d, kind === "forwarder" ? removeTable(d.text, `[forwarders.${name}]`) : removeTable(d.text, MAILBOXES, keyLine("name", name)));
  io.say(`${kind} ${name} removed from ${d.path}`);
}

// A profile is begun by its first forwarder, which finds the password manager itself.
const noProfile = (d: Draft): ParcelError =>
  new ParcelError(`no profile at ${d.path}: begin with \`setup.ts add forwarder <id>\` (<id>: ${orList(Object.keys(d.registry))})`);

// What `add <kind>` asks: the flags it takes, in the order asked, and the step that asks them.
// False from a step: nothing was added.
async function adding(d: Draft, kind: string, name: string | undefined): Promise<{ takes: string[]; step: (io: Io) => Promise<boolean> }> {
  const p = d.profile;
  if (kind === "secrets") {
    return { takes: [MANAGER, INSTALL, "token", "renew", "expires"], step: async (io) => (await secretsStep(io, d), true) };
  }

  if (kind === "forwarder") {
    const t = name === undefined ? undefined : d.registry[name];
    if (!t || !name) {
      throw new ParcelError(`no forwarder ${name ?? "named"}: ${Object.keys(d.registry).join(", ")}`);
    }

    if (p?.forwarders.some((f) => f.id === name)) {
      throw new ParcelError(
        `${name} is in the profile: \`setup.ts set forwarders.${name}.<key> <value>\` changes it, \`setup.ts remove forwarder ${name}\` takes it out`,
      );
    }

    const takes = [
      ...(p ? [] : [MANAGER, INSTALL]),
      "login",
      ...(t.roomCode === "asked" ? ["room-code"] : []),
      ...(p?.declare ? [] : DECLARE_QUESTIONS),
      ...t.questions,
      "earlier",
    ].map((q) => (typeof q === "string" ? q : flagOf(q.key)));
    // The first forwarder begins the profile: [secrets] is held until this step writes the whole.
    const step = async (io: Io): Promise<boolean> => {
      if (!d.profile) {
        await ownSession(io, d);
      }

      await forwardersStep(io, d, { [name]: t });
      return d.profile!.forwarders.some((f) => f.id === name);
    };
    return { takes, step };
  }

  if (!p) {
    throw noProfile(d);
  }

  if (kind === "mailbox") {
    const parts = addressParts(name ?? "");
    if (!name || !parts) {
      throw new ParcelError(`${name ?? "that"} is not an email address`);
    }

    return { takes: [INSTALL, "login", "imap", "archive"], step: (io) => addMailbox(io, d, name, parts.domain) };
  }

  if (kind === "amazon") {
    const { fresh, ours } = browserPick(d);
    const takes = ["login", ...(fresh ? [INSTALL] : []), ...(fresh || ours ? [BROWSER] : [])];
    return { takes, step: async (io) => (await amazonStep(io, d), d.profile!.amazon !== null) };
  }

  const addon = d.addons.find((a) => a.id === kind);
  if (!addon) {
    throw new ParcelError(
      `add takes ${["secrets", "forwarder <id>", "mailbox <address>", "amazon", ...d.addons.map((a) => a.id)].join(", ")}`,
    );
  }

  return { takes: addon.setup.flags, step: (io) => addonStep(io, d, addon) };
}

// `setup.ts install`: every program the profile's parts run, as doctor checks them; with no
// profile, the password manager's, found by its app as a first profile finds it.
async function installAll(io: Io, d: Draft): Promise<void> {
  const clis = MANAGERS.map((m) => PROVIDERS[m].cli);
  if (!d.profile && !clis.some(installed)) {
    await managerFor(io, d);
    return;
  }

  const needed = d.profile ? programsOf(d.profile) : clis.filter(installed);
  if (!(await installStep(io, d, needed))) {
    io.say(`Nothing to install: ${andList(needed)} ${needed.length === 1 ? "is" : "are"} installed.`);
  }
}

// A flag a command never asks for is refused before anything is asked.
function refuseOff(words: string[], flags: ReadonlyMap<string, string>, takes: string[]): void {
  const off = [...flags.keys()].filter((f) => !takes.includes(f));
  if (off.length) {
    throw new ParcelError(`${words.join(" ")} takes ${takes.map((t) => `--${t}`).join(", ")}, not ${off.map((f) => `--${f}`).join(", ")}`);
  }
}

const USAGE =
  "usage: setup.ts show | install | add forwarder <id>|secrets|mailbox <address>|amazon --<answer> <value> … | set <key> <value> | remove forwarder|mailbox <name>";
const VAULT_FLAG = "vault";

// A named command: `argv` after "setup.ts". Returns its exit code; what stops it is said in a line.
export async function named(argv: string[], env: Env, registry: Registry = FORWARDER_TABLES): Promise<number> {
  let words: string[] = [];
  try {
    const { flags } = ({ words } = flagsOf(argv));
    const [verb, kind, name] = words;
    const d = await draft(env, flags.get(VAULT_FLAG) ?? null, registry);
    flags.delete(VAULT_FLAG);
    const io = flagIo(flags);
    const takesThree = verb === "set" || verb === "remove";
    const alone = (verb === "show" || verb === INSTALL) && words.length === 1;
    if (!(verb === "add" && kind) && !alone && !(takesThree && words.length === 3)) {
      throw new ParcelError(USAGE);
    }

    if (verb === INSTALL) {
      refuseOff(words, flags, d.profile ? [INSTALL] : [MANAGER, INSTALL]);
      await installAll(io, d);
      return 0;
    }

    if (verb === "add" && kind) {
      const { takes, step } = await adding(d, kind, name);
      refuseOff(words, flags, takes);

      // Each step writes once, whole, so one that stops leaves the profile as it was.
      const before = d.text;
      if (!(await step(io))) {
        console.error(`setup: ${words.join(" ")} added nothing`);
        return 1;
      }

      io.say(d.text === before ? "Nothing to change." : `The profile is ${d.path}.`);
      return 0;
    }

    if (!d.profile) {
      throw noProfile(d);
    }

    if (verb === "show") {
      shown(d).forEach(io.say);
    } else if (verb === "set") {
      return (await setOne(io, d, kind, name)) ? 0 : 1;
    } else {
      removeOne(io, d, kind, name);
    }

    return 0;
  } catch (e) {
    if (e instanceof Unanswered) {
      const stated = e.lacking
        .map(
          ([key, question]) =>
            `--${key}\n${question
              .split("\n")
              .map((l) => `  ${l}`)
              .join("\n")}`,
        )
        .join("\n\n");
      const n = e.lacking.length;
      // A harness asks the typed ones as text and the rest as options, so the stop says how many of each.
      const asked = e.lacking.filter(([, question]) => YES_NO_FORM.test(question)).length;
      const split = [n - asked && `${n - asked} typed`, asked && `${asked} yes or no`].filter(Boolean).join(", ");
      console.error(
        e.given === null
          ? `setup: ${words.join(" ")} needs ${n === 1 ? "an answer. Put the question" : `${n} answers: ${split}. Put each`} to the user, then run it again with every flag.\n\n${stated}`
          : `setup: --${e.lacking[0][0]} ${JSON.stringify(e.given)} is no answer to:\n\n${stated}`,
      );
      return 1;
    }

    if (e instanceof ParcelError) {
      console.error(`setup: ${e.message}`);
      return 1;
    }

    throw e;
  }
}

if (import.meta.main) {
  await runMain("setup", async () => {
    process.exitCode = await named(process.argv.slice(2), process.env);
  });
}
