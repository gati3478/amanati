#!/usr/bin/env bun
// setup.ts — the profile, made by asking: the password manager, an access token of the scripts'
// own (Proton Pass), each forwarder's login, each mailbox by its address, then Amazon and each
// add-on's part. Run in a terminal, by the user. Each step asks, proves its answer with the check
// doctor runs, and only then writes its table; a profile that exists is added to, never
// rewritten. A password is read only from a terminal, with no echo. Every question is written for
// someone who has never seen the skill, in as few words as say it: what is asked, a line on what
// it is for only where the question does not say, and what each answer does.
//
//   setup.ts [--vault <name>]     the vault the token reads (default "Amanati"); its
//                                 agent and keyring item take the name in lower case with hyphens
// The named commands ask nothing: each answer comes under a flag named after its question, so a
// harness can put the questions to the user itself (setup-io.ts); one lacking answers stops and
// states every question it can already know. A password is never among them.
//   setup.ts show                              the profile, a line a part
//   setup.ts add secrets|forwarder <id>|mailbox <address>|amazon|<add-on> --<answer> <value> …
//                                              one part, proven as the interview proves it
//   setup.ts set <key> <value>                 one answer in place: declare.shipping, dashboard.url,
//                                              a forwarder's login or ruling (proven by a sign-in)
//   setup.ts remove forwarder|mailbox <name>   its table taken out

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DEFAULT_HOST } from "./amazon-pages.ts";
import { isIsoDay } from "./calendar.ts";
import { addons, type Addon } from "./addon.ts";
import { forwarder, mailbox, mailConfig, render, tokenVerdict, type Verdict } from "./checks.ts";
import { parseArgs, runMain, type Shape } from "./cli.ts";
import {
  CredentialError,
  keyring,
  type Keyring,
  type Manager,
  MANAGERS,
  type Own,
  PASS_CLI,
  tokenEnv,
  vaultNames,
  VAULT_LIST,
} from "./credentials.ts";
import type { Line300 } from "./customs.ts";
import { cacheDir, configDir, dataDir } from "./dirs.ts";
import { ParcelError } from "./errors.ts";
import { writeOwnerOnly } from "./files.ts";
import { now } from "./filing.ts";
import { FORWARDER_TABLES } from "./forwarders.ts";
import { appendDismissal, readDismissals, readLedger } from "./ledger-store.ts";
import { himalaya } from "./mail-driver.ts";
import type { ParcelView } from "./parcel.ts";
import { sourcesFor } from "./parcel-sources.ts";
import { run } from "./proc.ts";
import { parseProfile, type Profile } from "./profile.ts";
import { append, keyLine, removeTable, setKey, setSecret, table, type Value } from "./profile-text.ts";
import type { ForwarderTable, Question } from "./toml-check.ts";
import { install } from "./machine.ts";
import { ensureMailboxes, ensureSignedIn } from "./secrets.ts";
import { flagIo, flagsOf, type Io, pickText, terminal, Unanswered } from "./setup-io.ts";
import {
  addressParts,
  autoconfigUrl,
  BRIDGE,
  foldersFrom,
  imapFromAutoconfig,
  isProton,
  type Listed,
  mailboxName,
  type Server,
  serverFrom,
} from "./setup-mail.ts";
import { ledgerGaps, NOT_IN_LEDGER } from "./status-items.ts";
import { agentListed, loginTitles, makeToken, ownVaults, storeLogin } from "./vault-setup.ts";

type Env = Record<string, string | undefined>;
type Registry = Readonly<Record<string, ForwarderTable>>;
type Draft = { path: string; text: string; profile: Profile | null; env: Env; vault: string; registry: Registry; addons: Addon[] };

const USAGE: Record<string, Shape> = { setup: { args: [], flags: [], options: { "--vault": "name" } } };
const DEFAULT_VAULT = "Amanati";
const PROFILE_FILE = "profile.toml";
const BRIDGE_CERT = "bridge-cert.pem";
const NEW = "new";
const LIST_NUMBER_WIDTH = 3;
const YES = /^y(es)?$/i;
const YES_OR_NO = /^(y(es)?|no?)$/i;
const EARLIER_REASON = "filed before setup";
const AUTOCONFIG_TIMEOUT_MS = 10_000;
// Replaces the autoconfig's address, for the sealed tests; whoever sets the environment is trusted.
const AUTOCONFIG_ENV = "AMANATI_AUTOCONFIG_URL";
const MANAGER_NAME: Record<Manager, string> = { "proton-pass": "Proton Pass", "1password": "1Password" };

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

// Its answer, `enter` being Enter's; anything but y or n is asked again.
async function yes(io: Io, key: string, question: string, enter: "y" | "n"): Promise<boolean> {
  for (;;) {
    const typed = await io.ask(key, question, enter);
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

// --- the password manager and its token ---------------------------------------------------------

// The token a keyring already holds, if it signs in and reads the vault.
async function keptToken(io: Io, d: Draft, keyring: Keyring): Promise<boolean> {
  if ((await run(keyring.read)).code !== 0) {
    return false;
  }

  const secrets = parse(d, table("[secrets]", { manager: "proton-pass", token_command: keyring.read })).secrets;
  if ((await tried(io, async () => (await ensureSignedIn(secrets), true))) === null) {
    return false;
  }

  const listed = await run(VAULT_LIST, { env: tokenEnv(secrets.token!) });
  if (!vaultNames(listed.out).includes(d.vault)) {
    throw new CredentialError(`the token the keyring holds does not read the vault "${d.vault}": name the vault it reads with --vault`);
  }

  return true;
}

// The day a token ends: Proton's own word when the user's session answers, else the user's.
async function expiryOf(io: Io, agent: string): Promise<string | null> {
  const listed = await agentListed(agent).catch((e) => (e instanceof ParcelError ? null : Promise.reject(e)));
  return listed?.expires ?? dayAsked(io);
}

async function dayAsked(io: Io): Promise<string | null> {
  for (;;) {
    const day = await io.ask("expires", "The day that token ends, as YYYY-MM-DD? Enter to leave it unrecorded.");
    if (!day || isIsoDay(day)) {
      return day || null;
    }

    io.say(`  ${day} is not a day as YYYY-MM-DD`);
  }
}

const MANAGER_ASK = `Which password manager holds your logins: ${MANAGERS.join(" or ")}?`;

// A token of the scripts' own, asked for per manager, with what Enter answers.
const tokenAsk = (manager: Manager, vault: string): [string, "y" | "n"] =>
  manager === "proton-pass"
    ? [
        yn(
          `Give the scripts a read-only token for the vault "${vault}" alone?`,
          undefined,
          "it works while Proton Pass is locked",
          "they use your own session, while it is unlocked",
        ),
        "y",
      ]
    : [
        yn(
          "Read 1Password through a service account's token?",
          undefined,
          "its token is read from this machine's keyring",
          "they use your own op session",
        ),
        "n",
      ];

function keyringFor(service: string, manager: Manager): Keyring {
  const kept = keyring(service, manager);
  if (!kept) {
    throw new ParcelError(`a token needs a keyring to be kept in, and this machine has none: ${install("secret-tool")}`);
  }

  return kept;
}

async function secretsStep(io: Io, d: Draft): Promise<void> {
  const agent = slug(d.vault);
  if (!d.profile) {
    const installed = MANAGERS.filter((m) => Bun.which(m === "proton-pass" ? PASS_CLI : "op"));
    let manager = "";
    while (!MANAGERS.includes(manager as Manager)) {
      manager = await io.ask("manager", MANAGER_ASK, installed[0] ?? MANAGERS[0]);
    }

    if (!(await yes(io, "token", ...tokenAsk(manager as Manager, d.vault)))) {
      save(d, table("[secrets]", { manager }));
      return;
    }

    const kept = keyringFor(agent, manager as Manager);
    // A service account's token is made in 1Password and is the user's to put in the keyring, at
    // that command's own prompt: setup takes no token, in a terminal or under a harness.
    if (manager === "1password") {
      if ((await run(kept.read)).code !== 0) {
        throw new ParcelError(
          `${kept.name} holds no token: in a terminal run \`${kept.type.join(" ")}\`, paste the service account's token at its prompt, then run this again`,
        );
      }

      await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
      io.say(`  ok   the service account's token in ${kept.name} signs in`);
      save(d, table("[secrets]", { manager, token_command: kept.read, token_expires: await dayAsked(io) }));
      return;
    }

    let expires: string | null;
    if (await keptToken(io, d, kept)) {
      io.say(`  ok   the token in ${kept.name} signs in and reads "${d.vault}": kept`);
      expires = await expiryOf(io, agent);
    } else {
      await ownVaults(); // a locked session stops here, saying how to unlock it
      const renew = (await agentListed(agent)).listed;
      const renewAsk = yn(
        `The agent "${agent}" exists and ${kept.name} holds no token of its. Renew it?`,
        undefined,
        "a token of its kept anywhere else stops working",
        "nothing is made",
      );
      if (renew && !(await yes(io, "renew", renewAsk, "n"))) {
        throw new ParcelError(
          `nothing made: delete the agent (\`pass-cli agent delete ${agent}\`) or name another vault with --vault, then run setup again`,
        );
      }

      expires = await makeToken(agent, d.vault, kept, renew);
      await ensureSignedIn(parse(d, table("[secrets]", { manager, token_command: kept.read })).secrets);
      io.say(`  ok   vault "${d.vault}", agent "${agent}" and its token in ${kept.name}: the token signs in`);
    }

    save(d, table("[secrets]", { manager, token_command: kept.read, token_expires: expires }));
    return;
  }

  // A profile that has a token: its day recorded once, and a token near its end renewed on a yes.
  const token = d.profile.secrets.token;
  if (!token) {
    return;
  }

  const proton = d.profile.secrets.manager === "proton-pass";
  if (!d.profile.tokenExpires) {
    const expires = await (proton ? expiryOf(io, agent) : dayAsked(io));
    if (expires) {
      save(d, setSecret(d.text, "token_expires", expires));
    }
  }

  // Renewed here only where the manager's own CLI renews: a service account's token is made in 1Password.
  const days = tokenVerdict(d.profile.secrets, d.profile.tokenExpires, Date.now());
  if (
    proton &&
    days?.state === "fix" &&
    (await yes(io, "renew", yn(`The token: ${days.fact}. Renew it now?`, undefined, "a new one is made", "it stays as it is"), "y"))
  ) {
    save(d, setSecret(d.text, "token_expires", await makeToken(agent, d.vault, keyringFor(agent, "proton-pass"), true)));
    io.say("  ok   the token is renewed");
  }
}

// --- a login in the manager ---------------------------------------------------------------------

// An item reference from what was typed: with a token, a bare title is an item of the token's vault.
const reference = (d: Draft, typed: string): string =>
  d.profile?.secrets.manager === "proton-pass" && d.profile.secrets.token && !typed.includes("/") ? `${d.vault}/${typed}` : typed;

// The question for the item `what` signs in with: `holds` what the item is, `why` a line on it.
// A token's vault is listed, so the user picks a login instead of recalling its title.
async function loginAsk(io: Io, d: Draft, what: string, holds: string, why?: string): Promise<{ text: string; titles: string[] | null }> {
  const { manager, token } = d.profile!.secrets;
  let titles: string[] | null = null;
  if (manager === "proton-pass" && token) {
    await ensureSignedIn(d.profile!.secrets);
    titles = await loginTitles(d.vault, tokenEnv(token));
  }

  const typing = manager === "proton-pass" && io.passwords ? `; "${NEW}" to type one in` : "";
  const how = !titles
    ? `  As ${manager === "1password" ? "op://<vault>/<item>" : "<vault>/<item title>"}${typing}; Enter to skip.`
    : titles.length
      ? `  Number or title${typing}; Enter to skip.`
      : `  That vault holds no login yet: store it there in Proton Pass, then give its title${typing}; Enter to skip.`;
  const lines = [
    `${what}: which item in ${titles ? `"${d.vault}"` : MANAGER_NAME[manager]} holds ${holds}?`,
    ...(why ? [`  ${why}`] : []),
    ...(titles ?? []).map((t, i) => `  ${String(i + 1).padStart(LIST_NUMBER_WIDTH)}  ${t}`),
    how,
  ];
  return { text: lines.join("\n"), titles };
}

// The reference of the login `what` signs in with: one that exists, by its number or title, or one
// stored now from an email and a password typed here. Empty: skipped. A stored one says whose it
// is (`own`), as the read path asks of every item; a mailbox's email is its address, never asked.
async function loginFor(
  io: Io,
  d: Draft,
  about: [what: string, holds: string, why?: string],
  title: string,
  own: Own,
  email?: string,
): Promise<string> {
  const { manager, token } = d.profile!.secrets;
  const storing = manager === "proton-pass";
  for (;;) {
    const { text, titles } = await loginAsk(io, d, ...about);
    const typed = await io.ask("login", text);
    if (typed === NEW && storing && !io.passwords) {
      throw new ParcelError(
        `a password is typed only in a terminal: store the login in ${MANAGER_NAME[manager]}'s own app, then name it with --login`,
      );
    }

    if (typed !== NEW || !storing) {
      const item = titles?.[Number(typed) - 1] ?? typed;
      if (!item || !titles || item.includes("/") || titles.includes(item)) {
        return item && reference(d, item);
      }

      io.say(`  no login titled "${item}" in "${d.vault}"`);
      continue;
    }

    const stored = await tried(io, async () => {
      const vault = token ? d.vault : await io.ask("vault", "The vault to store it in", d.vault);
      await ownVaults(); // a locked session is said before a password is asked for
      await storeLogin(vault, title, email ?? (await io.ask("email", "Its email or user name")), await io.secret("Its password"), own);
      return `${vault}/${title}`;
    });
    if (stored) {
      return stored;
    }
  }
}

// --- the user's rulings -------------------------------------------------------------------------

// [declare]: what is declared is the user's to rule, so it is asked, yes being what the law counts.
const DECLARE_QUESTIONS: Question[] = [
  {
    key: "shipping",
    ask: "Declare the shop's shipping charge as part of a parcel's value?",
    why: "The law counts it (Customs Code Art. 44 §6); 18% VAT starts at 300 GEL.",
    yes: "items and shipping",
    no: "items only",
  },
  {
    key: "gift_cards",
    ask: "Declare what a gift card or store credit paid?",
    why: "Customs counts it as price paid.",
    yes: "the full price",
    no: "only what your card was charged",
  },
];

// A question's flag: its key as a command line spells it.
const flagOf = (key: string): string => key.replaceAll("_", "-");
// A question as it is put, under its flag; a pick's choices are the forwarder's own, from `line`.
const put = (q: Question, line: Line300 | null): [string, string] => [
  flagOf(q.key),
  "choices" in q ? pickText(q.ask, q.choices(line!)) : yn(q.ask, q.why, q.yes, q.no),
];
const fixed = (questions: readonly Question[]): Question[] => questions.filter((q) => !("choices" in q));

// Each question's answer: yes or no, Enter for yes; or the picks off the forwarder's list.
async function answers(io: Io, questions: readonly Question[], line: Line300 | null = null): Promise<Record<string, Value>> {
  const out: Record<string, Value> = {};
  for (const q of questions) {
    out[q.key] = "choices" in q ? await io.pick(flagOf(q.key), q.ask, q.choices(line!)) : await yes(io, ...put(q, line), "y");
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
    `${t.name} already carries ${n === 1 ? "a parcel" : `${n} parcels`}, filed before this setup. Leave ${n === 1 ? "it" : "them"} out of "what needs you"?`,
    undefined,
    "noted as filed before; still on the dashboard",
    "status lists each until you add or dismiss it",
  ),
];

// The forwarders of the registry the profile lacks that the user says they use.
async function chosen(io: Io, d: Draft): Promise<Registry> {
  const absent = Object.entries(d.registry).filter(([id]) => !d.profile!.forwarders.some((f) => f.id === id));
  if (!absent.length) {
    return {};
  }

  const picked = await io.pick(
    "forwarders",
    "Which forwarders do you use?",
    absent.map(([, t], i) => ({ id: i, label: `${t.name} (${t.site})`, note: t.ships })),
  );
  return Object.fromEntries(absent.filter((_, i) => picked.includes(i)));
}

// Each forwarder of `registry` the profile lacks: its login, a sign-in as proof, then what is
// declared (with the first forwarder) and its own questions. Signed in before those, so a wrong
// login is said at once and a list to pick from is the forwarder's own; written once, whole.
async function forwardersStep(io: Io, d: Draft, registry: Registry): Promise<void> {
  // Before a question is answered: no for each, nothing picked, for the sign-in alone.
  const unruled = (questions: readonly Question[]): Record<string, Value> =>
    Object.fromEntries(questions.map((q) => [q.key, "choices" in q ? [] : false]));
  for (const [id, t] of Object.entries(registry)) {
    const about: [string, string] = [`${t.name} (${t.site})`, "your login"];
    while (!d.profile!.forwarders.some((f) => f.id === id)) {
      const declare = d.profile!.declare ? [] : DECLARE_QUESTIONS;
      io.needs([
        ["login", (await loginAsk(io, d, ...about)).text],
        ...(t.roomCode === "asked" ? [roomAsk(t)] : []),
        ...[...declare, ...fixed(t.questions)].map((q) => put(q, null)),
      ]);
      const login = await loginFor(io, d, about, t.name, { site: t.site });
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

        const line = t.questions.length > fixed(t.questions).length ? await source.line() : null;
        const ledger = d.profile!.ledgerPath;
        const earlier = ledgerGaps(views, readLedger(ledger), readDismissals(ledger))
          .filter((i) => i.text === NOT_IN_LEDGER)
          .map((i) => i.of!.parcel);
        io.needs([
          ...t.questions.filter((q) => "choices" in q).map((q) => put(q, line)),
          ...(earlier.length ? [earlierAsk(t, earlier.length)] : []),
        ]);
        const counted = declare.length ? await answers(io, declare) : null;
        const own = await answers(io, t.questions, line);
        const quiet = earlier.length > 0 && (await yes(io, ...earlierAsk(t, earlier.length), "y"));
        save(d, text(t.roomCode === "read" ? await source.secrets() : [typed].filter(Boolean), own, counted));
        for (const parcel of quiet ? earlier : []) {
          appendDismissal(ledger, { at: now(), event: "not-filed", forwarder: id, parcel, reason: EARLIER_REASON });
        }
      });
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
      throw new ParcelError(`Proton's Bridge did not answer on ${at}: start it, then give the address again`);
    }

    writeOwnerOnly(path, pem.out);
  }

  return BRIDGE_CERT;
}

async function serverFor(io: Io, d: Draft, address: string, domain: string): Promise<(Server & { cert?: string }) | null> {
  if (isProton(domain)) {
    return { ...BRIDGE, user: address, cert: await bridgeCert(d) };
  }

  const url = d.env[AUTOCONFIG_ENV] ? `${d.env[AUTOCONFIG_ENV]}/${domain}` : autoconfigUrl(domain);
  const xml = await fetch(url, { signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS) }).then(
    (r) => (r.ok ? r.text() : ""),
    () => "",
  );
  return (
    imapFromAutoconfig(xml, address) ??
    serverFrom(
      await io.ask("imap", `No published settings for ${domain}. Its IMAP server, as host:port (add " starttls" after a plain port)?`),
      address,
    )
  );
}

const MAIL_PASSWORD = "An app password for Gmail or iCloud; the Bridge's for Proton.";
const NO_HIMALAYA = `himalaya is not installed: ${install("himalaya")}, then run setup again`;

// One mailbox, from its address: its server, its login, its folders, an envelope from each as
// proof, then its table. False when it was left out.
async function addMailbox(io: Io, d: Draft, address: string, domain: string): Promise<boolean> {
  const server = await serverFor(io, d, address, domain);
  if (!server) {
    throw new ParcelError("that is not host:port");
  }

  const have = d.profile!.mailboxes.map((m) => m.name);
  const name = mailboxName(domain, have);
  const password = await loginFor(
    io,
    d,
    [address, "its password", MAIL_PASSWORD],
    `${address} (app password)`,
    { user: server.user },
    address,
  );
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
  const listing = JSON.parse(
    new TextDecoder().decode(
      await himalaya(mailConfig(parse(d, append(d.text, box(["INBOX"], null)))), ["-a", name, "--json", "imap", "list", "--all"]),
    ),
  ) as { mailboxes: Listed[] };
  const folders = foldersFrom(listing.mailboxes);
  const candidate = parse(d, append(d.text, box(folders.search, null)));
  if (!said(io, await mailbox(mailConfig(candidate), candidate.mailboxes.at(-1)!, candidate.secrets))) {
    return false;
  }

  const tidy =
    folders.archive &&
    yn(`Once an order arrives, move its mail from the inbox to "${folders.archive}"?`, undefined, "moved", "left where it is");
  const archive = tidy && (await yes(io, "archive", tidy, "n")) ? folders.archive : null;
  save(d, append(d.text, box(folders.search, archive)));
  return true;
}

async function mailboxesStep(io: Io, d: Draft): Promise<void> {
  if (!Bun.which("himalaya")) {
    io.say(`  --   mailboxes: left out (${NO_HIMALAYA})`);
    return;
  }

  for (;;) {
    const have = d.profile!.mailboxes.map((m) => m.name);
    const address = await io.ask(
      "address",
      `${have.length ? "Another mailbox" : "A mailbox"} that gets your order mail: its address? Enter when done${have.length ? ` (set up: ${have.join(", ")})` : ""}.`,
    );
    const parts = addressParts(address);
    if (!address) {
      return;
    }

    if (!parts) {
      io.say(`  ${address} is not an email address`);
      continue;
    }

    await tried(io, () => addMailbox(io, d, address, parts.domain));
  }
}

// --- Amazon, each add-on's part -----------------------------------------------------------------

const AMAZON_WHY = "Optional: lets an order be read from Amazon's own page.";

async function amazonStep(io: Io, d: Draft): Promise<void> {
  while (!d.profile!.amazon) {
    const login = await loginFor(io, d, ["Amazon", "your Amazon login", AMAZON_WHY], "Amazon", { site: DEFAULT_HOST });
    if (!login) {
      break;
    }

    await tried(io, async () => save(d, append(d.text, table("[amazon]", { login }))));
  }
}

async function addonStep(io: Io, d: Draft, a: Addon): Promise<void> {
  while (!a.setup.done(d.profile!)) {
    const added = await a.setup.ask(io);
    if (!added) {
      break;
    }

    const text = append(d.text, table(added.header, added.values));
    const proved = await tried(io, () => a.setup.check(parse(d, text)));
    if (proved) {
      said(io, proved);
    }

    save(d, text);
  }
}

const profilePath = (env: Env): string => resolve(env.AMANATI_PROFILE?.trim() || join(configDir(env), PROFILE_FILE));

// The profile as it stands, read by the reader every script loads it with; none yet is an empty draft.
async function draft(env: Env, vault: string, registry: Registry): Promise<Draft> {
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

// An add-on's own keys of a forwarder's table (the spending sheet's `lane`), which setup asks for
// none of. Each takes one name, or one more part: a value per origin, a dotted key each.
const addonKeys = (d: Draft): string[] =>
  d.profile!.forwarders.flatMap((f) => d.addons.flatMap((a) => a.forwarderKeys.map((key) => `forwarders.${f.id}.${key}`)));
const PART = /^[\w-]+$/;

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

  save(d, text);
  io.say(`${key.slice(0, -name.length)}${keyLine(name, typed)} written to ${d.path}`);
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

  save(d, kind === "forwarder" ? removeTable(d.text, `[forwarders.${name}]`) : removeTable(d.text, "[[mailboxes]]", keyLine("name", name)));
  io.say(`${kind} ${name} removed from ${d.path}`);
}

// What `add <kind>` asks: the flags it takes, in the order asked, and the step that asks them.
// False from a step: nothing was added.
async function adding(d: Draft, kind: string, name: string | undefined): Promise<{ takes: string[]; step: (io: Io) => Promise<boolean> }> {
  const p = d.profile;
  if (kind === "secrets") {
    return { takes: ["manager", "token", "renew", "expires"], step: async (io) => (await secretsStep(io, d), true) };
  }

  if (!p) {
    throw new ParcelError(`no profile at ${d.path}: begin with \`setup.ts add secrets\``);
  }

  if (kind === "forwarder") {
    const t = name === undefined ? undefined : d.registry[name];
    if (!t || !name) {
      throw new ParcelError(`no forwarder ${name ?? "named"}: ${Object.keys(d.registry).join(", ")}`);
    }

    if (p.forwarders.some((f) => f.id === name)) {
      throw new ParcelError(
        `${name} is in the profile: \`setup.ts set forwarders.${name}.<key> <value>\` changes it, \`setup.ts remove forwarder ${name}\` takes it out`,
      );
    }

    const takes = [
      "login",
      ...(t.roomCode === "asked" ? ["room-code"] : []),
      ...(p.declare ? [] : DECLARE_QUESTIONS),
      ...t.questions,
      "earlier",
    ].map((q) => (typeof q === "string" ? q : flagOf(q.key)));
    return { takes, step: async (io) => (await forwardersStep(io, d, { [name]: t }), d.profile!.forwarders.some((f) => f.id === name)) };
  }

  if (kind === "mailbox") {
    const parts = addressParts(name ?? "");
    if (!name || !parts) {
      throw new ParcelError(`${name ?? "that"} is not an email address`);
    }

    if (!Bun.which("himalaya")) {
      throw new ParcelError(NO_HIMALAYA);
    }

    return { takes: ["login", "imap", "archive"], step: (io) => addMailbox(io, d, name, parts.domain) };
  }

  if (kind === "amazon") {
    return { takes: ["login"], step: async (io) => (await amazonStep(io, d), d.profile!.amazon !== null) };
  }

  const addon = d.addons.find((a) => a.id === kind);
  if (!addon) {
    throw new ParcelError(
      `add takes ${["secrets", "forwarder <id>", "mailbox <address>", "amazon", ...d.addons.map((a) => a.id)].join(", ")}`,
    );
  }

  return { takes: addon.setup.flags, step: async (io) => (await addonStep(io, d, addon), addon.setup.done(d.profile!)) };
}

const VERBS = ["show", "add", "set", "remove"];
const VAULT_FLAG = "vault";

// A named command: `argv` after "setup.ts". Returns its exit code; what stops it is said in a line.
export async function named(argv: string[], env: Env, registry: Registry = FORWARDER_TABLES): Promise<number> {
  let words: string[] = [];
  try {
    const { flags } = ({ words } = flagsOf(argv));
    const [verb, kind, name] = words;
    const d = await draft(env, flags.get(VAULT_FLAG) ?? DEFAULT_VAULT, registry);
    flags.delete(VAULT_FLAG);
    const io = flagIo(flags);
    if (verb === "add" && kind) {
      const { takes, step } = await adding(d, kind, name);
      const off = [...flags.keys()].filter((f) => !takes.includes(f));
      if (off.length) {
        throw new ParcelError(
          `${words.join(" ")} takes ${takes.map((t) => `--${t}`).join(", ")}, not ${off.map((f) => `--${f}`).join(", ")}`,
        );
      }

      // Each step writes once, whole, so one that stops leaves the profile as it was.
      if (!(await step(io))) {
        console.error(`setup: ${words.join(" ")} added nothing`);
        return 1;
      }

      io.say(`The profile is ${d.path}.`);
      return 0;
    }

    if (!d.profile) {
      throw new ParcelError(`no profile at ${d.path}: begin with \`setup.ts add secrets\``);
    }

    if (verb === "show" && words.length === 1) {
      shown(d).forEach(io.say);
    } else if (verb === "set" && words.length === 3) {
      return (await setOne(io, d, kind, name)) ? 0 : 1;
    } else if (verb === "remove" && words.length === 3) {
      removeOne(io, d, kind, name);
    } else {
      throw new ParcelError(
        "usage: setup.ts show | add secrets|forwarder <id>|mailbox <address>|amazon --<answer> <value> … | set <key> <value> | remove forwarder|mailbox <name>",
      );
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
      console.error(
        e.given === null
          ? `setup: ${words.join(" ")} needs ${n === 1 ? "an answer" : `${n} answers`}. Put ${n === 1 ? "the question" : "each question"} to the user, then run it again with every flag.\n\n${stated}`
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

// --- the interview ------------------------------------------------------------------------------

const opening = (path: string): string[] => [
  "Amanati: setup",
  "",
  "Each answer is checked by signing in, then written to",
  `${path}. Nothing is filed or sent.`,
  "Have your forwarder's login and each mailbox's app password stored in your password manager.",
  "Enter takes the answer in [brackets].",
];
const DONE = ["", 'Set up. Next, say to your agent: "what needs me", or "my order from <a shop> shipped".'];
const NOT_DONE = ["", "A line above says FIX: do what it says, then run doctor.ts again."];

// `io` with `heading` said before the first thing a step says or asks: a step with nothing to
// ask shows nothing.
function under(io: Io, heading: string): Io {
  let headed = false;
  const head =
    <A extends unknown[], R>(f: (...a: A) => R) =>
    (...a: A): R => {
      if (!headed) {
        headed = true;
        io.say(heading);
      }

      return f(...a);
    };
  return { ...io, say: head(io.say), ask: head(io.ask), pick: head(io.pick), secret: head(io.secret) };
}

// `registry`: the forwarders asked about; a test's own answer at a stand-in's address.
export async function interview(io: Io, env: Env, vault: string = DEFAULT_VAULT, registry: Registry = FORWARDER_TABLES): Promise<string> {
  const d = await draft(env, vault, registry);
  const path = d.path;
  opening(path).forEach(io.say);
  if (d.profile) {
    io.say(`\n${path} exists: setup adds to it and rewrites nothing in it.`);
  }

  const steps: [string, (io: Io) => Promise<void>][] = [
    ["Password manager", (io) => secretsStep(io, d)],
    ["Forwarders", async (io) => forwardersStep(io, d, await chosen(io, d))],
    ["Mailboxes", (io) => mailboxesStep(io, d)],
    ["Amazon", (io) => amazonStep(io, d)],
    ...d.addons.map((a): [string, (io: Io) => Promise<void>] => [`Add-on: ${a.id}`, (io) => addonStep(io, d, a)]),
  ];
  for (const [i, [title, step]] of steps.entries()) {
    await step(under(io, `\n── ${i + 1} of ${steps.length} · ${title} ──`));
  }

  io.say(`\nThe profile is ${path}.`);
  return path;
}

// The whole run: the interview, then doctor on what it wrote, then what to do next. Returns
// doctor's exit code.
export async function setup(io: Io, argv: string[], env: Env, registry: Registry = FORWARDER_TABLES): Promise<number> {
  const { opts } = parseArgs(USAGE, ["setup", ...argv], import.meta.path);
  await interview(io, env, opts.get("--vault") ?? DEFAULT_VAULT, registry);
  const code = await Bun.spawn([process.execPath, join(import.meta.dir, "doctor.ts")], { env, stdout: "inherit", stderr: "inherit" })
    .exited;
  (code === 0 ? DONE : NOT_DONE).forEach(io.say);
  return code;
}

if (import.meta.main) {
  await runMain("setup", async () => {
    const argv = process.argv.slice(2);
    if (VERBS.includes(argv[0])) {
      process.exitCode = await named(argv, process.env);
      return;
    }

    // The terminal's stream stays open once read from, and would keep the command alive after
    // its last line, holding the terminal: the interview ends the process itself.
    process.exit(await setup(terminal(), argv, process.env));
  });
}
