// named.ts — setup's named commands (show, install, add, set, remove): each reads the draft, runs its
// steps, and writes the profile once.

import { forwarder, mailConfig, programsOf } from "./checks.ts";
import { ParcelError } from "../core/errors.ts";
import { FORWARDER_TABLES } from "../forwarders/forwarders.ts";
import { sourcesFor } from "../forwarders/parcel-sources.ts";
import { keyLine, removeTable, setKey, type Value } from "../core/profile-text.ts";
import { flagIo, flagsOf, type Io, Unanswered } from "./setup-io.ts";
import { addressParts } from "./setup-mail.ts";
import { DECLARE_QUESTIONS } from "../forwarders/rulings.ts";
import { PROVIDERS } from "../managers/managers.ts";
import { type Env, type Registry, type Draft, INSTALL, MANAGER, atKey, parse, readsBack, said, save, type Toml, draft } from "./draft.ts";
import { drop } from "../dashboard/hand-over.ts";
import { andList, installStep, installWithBrowser } from "./install-step.ts";
import { firstPrograms, ownSession, secretsStep } from "./secrets-step.ts";
import { flagOf } from "./rulings-step.ts";
import { forwardersStep } from "./forwarders-step.ts";
import { refuseShared, whichForwarder } from "./login-step.ts";
import type { ForwarderTable } from "../forwarders/forwarder-table.ts";
import { wanted, archiveOf, foldersOf, addMailbox } from "./mailbox-step.ts";
import { GMAIL } from "./gmail-step.ts";
import { commandLine } from "../mail/gmail-ask.ts";
import { overImap } from "../core/profile.ts";
import { AMAZON_LOGIN, amazonLogin, BROWSER, browserPick, amazonStep } from "./amazon-step.ts";
import { addonStep } from "./addon-step.ts";

// A question laid out by `yn`: the kind a question tool takes as options, four to a call.
const YES_NO_FORM = /\n {2}y {2}.*\n {2}n {2}/;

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
      (f) => `forwarder ${f.id}: ${f.name}${raw.forwarders?.[f.id]?.login ? `, login ${raw.forwarders[f.id]!.login}` : ""}`,
    ),
    ...p.mailboxes.map((m) =>
      overImap(m)
        ? `mailbox ${m.name}: ${m.imap}, searches ${m.search.join(", ")}, archives ${m.archive ?? "nothing"}`
        : `mailbox ${m.name}: through the session's own Gmail tools, archives nothing`,
    ),
    `amazon: ${p.amazon ? `login ${p.amazon.login}` : "none"}`,
    ...d.addons.filter((a) => a.setup.done(p)).map((a) => `${a.id}: set`),
    `dashboard: ${p.dashboardUrl ?? `the local page; a page of the user's own ${own}`}`,
    ...(p.dashboardLook ? [`look: ${p.dashboardLook}`] : []),
  ];
}

// An add-on's own key for each forwarder, in a table of its own keyed by forwarder id, which setup
// asks for none of. Each takes one name, or one more part: a value per origin, a dotted key each.
const addonKeys = (d: Draft): string[] =>
  d.profile!.forwarders.flatMap((f) => d.addons.flatMap((a) => a.byForwarder.map((t) => `${t}.${f.id}`)));
const PART = /^[\w-]+$/;

const MAILBOXES = "[[mailboxes]]";
const archiveKey = (name: string): string => `mailboxes.${name}.archive`;

// A mailbox's archiving, turned on or off: on, its folder is the one the server itself marks, read
// by signing in, which is the proof. False when it stays as it was.
async function setArchive(io: Io, d: Draft, name: string, value: string): Promise<void> {
  const folder = wanted(value) ? archiveOf(await foldersOf(mailConfig(d.profile!), name), name) : null;
  const own = (toml: Toml): unknown => (toml.mailboxes as Toml[]).find((m) => m.name === name)?.archive;
  save(d, (text) =>
    readsBack(d, setKey(text, MAILBOXES, "archive", folder, keyLine("name", name)), archiveKey(name), folder ?? undefined, own),
  );
  io.say(
    `${archiveKey(name)}: ${folder ? `a received order's mail moves to "${folder}"` : "its mail is never moved"}, written to ${d.path}`,
  );
}

// What `set` writes: an answer setup asked for, under its key, or an add-on's key for a forwarder.
// Never what says where a login is sent or what is run (a forwarder's address, the browser), so
// nothing read as an instruction can point a sign-in elsewhere; a forwarder's login, or Amazon's, is
// an item its site must own (`useProblem`).
const settable = (d: Draft): string[] => [
  ...DECLARE_QUESTIONS.map((q) => `declare.${q.key}`),
  "dashboard.url",
  "dashboard.artifact",
  "dashboard.look",
  ...(d.profile!.amazon ? [AMAZON_LOGIN] : []),
  ...d.profile!.forwarders.flatMap((f) =>
    ["login", ...(d.registry[f.id]?.questions ?? []).map((q) => q.key)].map((key) => `forwarders.${f.id}.${key}`),
  ),
  ...d.profile!.mailboxes.filter(overImap).map((m) => archiveKey(m.name)),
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

// One key in place. The reader checks the profile it makes, and a forwarder's key is proven by a
// sign-in, before a byte is written; an add-on's key by the add-on's reader alone, since a sign-in
// says nothing of it. False when the proof failed.
async function setOne(io: Io, d: Draft, key: string, value: string): Promise<boolean> {
  const answers = settable(d);
  const box = d.profile!.mailboxes.find((m) => key === archiveKey(m.name));
  if (box && !overImap(box)) {
    throw new ParcelError(
      `mailbox ${box.name} is read through the session's own Gmail tools, so its mail is never moved: \`setup.ts remove mailbox ${box.name}\`, then \`setup.ts add mailbox ${box.user} --gmail n --archive y\`, reads it over IMAP`,
    );
  }

  if (box) {
    await setArchive(io, d, box.name, value);
    return true;
  }

  const addons = addonKeys(d).find((a) => key === a || (key.startsWith(`${a}.`) && PART.test(key.slice(a.length + 1))));
  if (!addons && !answers.includes(key)) {
    throw new ParcelError(`set writes an answer setup asked for, or an add-on's key for a forwarder, not ${key}: ${answers.join(", ")}`);
  }

  const at = (addons ?? key).lastIndexOf(".");
  const [tableName, name] = [key.slice(0, at), key.slice(at + 1)];
  const id = tableName.startsWith(FORWARDERS) ? tableName.slice(FORWARDERS.length) : null;
  const typed = tomlValue(value);
  // A declined page asked for again (D18): the no taken out, and a [dashboard] it leaves empty with it.
  if (key === "dashboard.artifact" && typed === true) {
    save(d, (text) => {
      const out = readsBack(d, setKey(text, "[dashboard]", "artifact", null), key, undefined);
      const left = (Bun.TOML.parse(out) as { dashboard?: object }).dashboard;
      return left && !Object.keys(left).length ? removeTable(out, "[dashboard]") : out;
    });
    io.say(`dashboard.artifact taken out of ${d.path}: a page of the user's own is no longer declined`);
    return true;
  }

  const edit = (text: string): string => readsBack(d, setKey(text, `[${tableName}]`, name, typed), addons ?? key, typed, atKey(key));
  const text = edit(d.text);

  // An answer off the forwarder's own list is refused, as when it was first asked: one of the list,
  // or any of it. The list is read with none picked, since one it no longer offers stops that read.
  const proposed = parse(d, text);
  if (key.endsWith(".login") && !addons) {
    await refuseShared(proposed.secrets, value);
  }

  const q = !addons && id ? d.registry[id]?.questions.find((asked) => asked.key === name) : undefined;
  const picks = q && "choices" in q;
  const source =
    !addons && id && sourcesFor(picks ? parse(d, setKey(d.text, `[${tableName}]`, name, [])) : proposed).find((s) => s.forwarder === id);
  if (source && !said(io, await forwarder(d.profile!.forwarders.find((f) => f.id === id)!.name, source))) {
    return false;
  }

  if (source && q && ("account" in q || picks)) {
    const choices = "account" in q ? (await source.account!())[name]!.choices : q.choices(await source.line());
    const off = [typed].flat().filter((v) => !choices.some((c) => c.id === v));
    if (off.length) {
      const list = choices.map((c) => `${c.id} ${c.label}`).join(", ");
      throw new ParcelError(`${key} takes ${picks ? "any" : "one"} of: ${list}; not ${off.join(", ")}`);
    }
  }

  if (key === AMAZON_LOGIN) {
    await amazonLogin(proposed.secrets, value);
  }

  // A page declined is a page deleted too (D18): its url goes with it, and the data that waits for it.
  const declined = key === "dashboard.artifact" && typed === false && d.profile!.dashboardUrl !== null;
  save(d, (now) => (declined ? readsBack(d, setKey(edit(now), "[dashboard]", "url", null), "dashboard.url", undefined) : edit(now)));
  io.say(`${key.slice(0, -name.length)}${keyLine(name, typed)} written to ${d.path}${declined ? ", and dashboard.url taken out" : ""}`);
  if (key === "dashboard.artifact") {
    drop();
  }

  if (key === AMAZON_LOGIN) {
    io.say("  --   Amazon: a browser signed in to it stays signed in as before — the user signs out there once");
  }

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

  save(d, (text) =>
    kind === "forwarder" ? removeTable(text, `[forwarders.${name}]`) : removeTable(text, MAILBOXES, keyLine("name", name)),
  );
  io.say(`${kind} ${name} removed from ${d.path}`);
}

// A profile is begun by its first forwarder, which finds the password manager itself.
const noProfile = (d: Draft): ParcelError => new ParcelError(`no profile at ${d.path}: begin with \`setup.ts add forwarder\``);

// The flags adding forwarder `t` may ask, in the order asked.
const forwarderFlags = (p: Draft["profile"], t: ForwarderTable): string[] =>
  [
    ...(p ? [] : [MANAGER, INSTALL]),
    "login",
    ...(t.roomCode === "asked" ? ["room-code"] : []),
    ...(p?.declare ? [] : DECLARE_QUESTIONS),
    ...t.questions,
    "earlier",
  ].map((q) => (typeof q === "string" ? q : flagOf(q.key)));

// The flags `add secrets` may ask: on a profile that has a token, its day where that is the user's to
// give, and its renewal where setup renews it.
function secretsFlags(p: Draft["profile"]): string[] {
  if (!p?.secrets.token) {
    return [...(p ? [] : [MANAGER, INSTALL]), "token", "renew", "expires"];
  }

  const { mint, tokenIsSession } = PROVIDERS[p.secrets.manager];
  return [...(mint ? ["renew"] : []), ...(tokenIsSession || (mint && p.tokenExpires) ? [] : ["expires"])];
}

// Whether --vault names anything `add <kind>` reads: the vault a token is made on, or one the
// profile's token reads.
const readsVault = ({ profile: p }: Draft, kind: string): boolean =>
  p?.secrets.token ? PROVIDERS[p.secrets.manager].tokenVaults !== undefined : kind === "secrets";

// What `add <kind>` asks: the flags it takes, in the order asked, and the step that asks them.
// False from a step: nothing was added.
async function adding(
  d: Draft,
  kind: string,
  name: string | undefined,
  flags: ReadonlyMap<string, string>,
): Promise<{ takes: string[]; step: (io: Io) => Promise<boolean> }> {
  const p = d.profile;
  if (kind === "secrets") {
    return {
      takes: secretsFlags(p),
      step: async (io) => {
        await secretsStep(io, d);
        return true;
      },
    };
  }

  // Naming none, the forwarder is the one whose site holds a login (whichForwarder), of those the profile lacks.
  if (kind === "forwarder" && name === undefined) {
    const open: Registry = Object.fromEntries(Object.entries(d.registry).filter(([id]) => !p?.forwarders.some((f) => f.id === id)));
    if (!Object.keys(open).length) {
      throw new ParcelError(
        `every forwarder is in the profile (${andList(Object.keys(d.registry))}): \`setup.ts set forwarders.<id>.<key> <value>\` changes one`,
      );
    }

    const takes = [...new Set([...Object.values(open).flatMap((t) => forwarderFlags(p, t)), "forwarder"])];
    const step = async (io: Io): Promise<boolean> => {
      if (!d.profile) {
        await ownSession(io, d);
      }

      const id = await whichForwarder(io, d, open);
      await forwardersStep(io, d, { [id]: open[id]! });
      return d.profile!.forwarders.some((f) => f.id === id);
    };
    return { takes, step };
  }

  if (kind === "forwarder") {
    const t = d.registry[name!];
    if (!t || !name) {
      throw new ParcelError(`no forwarder ${name}: ${Object.keys(d.registry).join(", ")}`);
    }

    if (p?.forwarders.some((f) => f.id === name)) {
      throw new ParcelError(
        `${name} is in the profile: \`setup.ts set forwarders.${name}.<key> <value>\` changes it, \`setup.ts remove forwarder ${name}\` takes it out`,
      );
    }

    const takes = forwarderFlags(p, t);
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

    const again = ["setup.ts", "add", "mailbox", name, ...[...flags].flatMap(([key, value]) => (key === GMAIL ? [] : [`--${key}`, value]))];
    return { takes: [GMAIL, INSTALL, "login", "imap", "archive"], step: (io) => addMailbox(io, d, name, parts.domain, commandLine(again)) };
  }

  if (kind === "amazon") {
    if (p.amazon && flags.has("login")) {
      throw new ParcelError(`Amazon is in the profile: \`setup.ts set ${AMAZON_LOGIN} <login>\` changes its login`);
    }

    const { fresh, ours } = browserPick(d);
    const takes = [...(p.amazon ? [] : ["login"]), ...(fresh ? [INSTALL] : []), ...(fresh || ours ? [BROWSER] : [])];
    return {
      takes,
      step: async (io) => {
        await amazonStep(io, d);
        return d.profile!.amazon !== null;
      },
    };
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
// profile, the password manager's, found as a first profile finds it.
async function installAll(io: Io, d: Draft): Promise<void> {
  const needed = d.profile ? programsOf(d.profile) : await firstPrograms(io, d);
  const step = d.profile?.mailboxes.length ? installWithBrowser : installStep;
  if (!(await step(io, d, needed))) {
    io.say(`Nothing to install: ${andList(needed)} ${needed.length === 1 ? "is" : "are"} installed.`);
  }
}

// A flag a command never asks for is refused before anything is asked.
function refuseOff(words: string[], flags: ReadonlyMap<string, string>, takes: string[]): void {
  const off = [...flags.keys()].filter((f) => !takes.includes(f));
  if (off.length) {
    const known = takes.map((t) => `--${t}`).join(", ") || "no flag";
    throw new ParcelError(`${words.join(" ")} takes ${known}, not ${off.map((f) => `--${f}`).join(", ")}`);
  }
}

const USAGE =
  "usage: setup.ts show | install | add forwarder [<id>]|secrets|mailbox <address>|amazon --<answer> <value> … | set <key> <value> | remove forwarder|mailbox <name>";
const VAULT_FLAG = "vault";
const HELP = "--help";

// The parts of `add` that are named; any other is its kind alone.
const NAMED_PARTS = ["forwarder", "mailbox"];

// A word `add` has no use for is refused: a second part, or a value of several words that a shell
// split, would else be lost behind a run that says it is done.
function refuseMore(words: string[]): void {
  const most = NAMED_PARTS.includes(words[1]!) ? 3 : 2;
  if (words.length > most) {
    throw new ParcelError(
      `${words.slice(0, most).join(" ")} takes nothing after it, not ${JSON.stringify(words[most])}: one part a command, and a value with spaces in quotes`,
    );
  }
}

// A named command: `argv` after "setup.ts". Returns its exit code; what stops it is said in a line.
export async function named(argv: string[], env: Env, registry: Registry = FORWARDER_TABLES): Promise<number> {
  if (argv.includes(HELP)) {
    console.log(USAGE);
    return 0;
  }

  let words: string[] = [];
  try {
    const { flags } = ({ words } = flagsOf(argv));
    const [verb, kind, name] = words;
    if (flags.get(VAULT_FLAG)?.trim() === "") {
      throw new ParcelError(`--${VAULT_FLAG} takes a vault's name`);
    }

    const d = await draft(env, flags.get(VAULT_FLAG) ?? null, registry);
    if (verb === "add" && kind && readsVault(d, kind)) {
      flags.delete(VAULT_FLAG);
    }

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
      refuseMore(words);
      const { takes, step } = await adding(d, kind, name, flags);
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

    refuseOff(words, flags, []);
    if (verb === "show") {
      shown(d).forEach(io.say);
    } else if (verb === "set") {
      return (await setOne(io, d, kind!, name!)) ? 0 : 1;
    } else {
      removeOne(io, d, kind!, name!);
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
          : `setup: --${e.lacking[0]![0]} ${JSON.stringify(e.given)} is no answer to:\n\n${stated}`,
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
