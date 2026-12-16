// bitwarden.ts — the Bitwarden half of the password-manager seam against a real `bw`, which the
// suite only fakes. Not a test the check runs: `tests/live/linux.sh bitwarden` starts it in the
// Linux machine of tests/live/Dockerfile, beside a throwaway Bitwarden-compatible server
// (Vaultwarden) that holds one made-up account and is removed when the run ends. It proves what
// the `bw` program does; bitwarden.com's own servers are not met.
//
// It signs out, in and locks, keeps the session in the machine's real keyring as a profile's
// token_command reads it, makes made-up logins (one with a one-time code; a second whose title
// holds the first's; two that share a title; a note titled as a login), reads them through the
// scripts' own code, and shows the guard on them. Then setup itself, as a user of Bitwarden meets
// it, the forwarder a stand-in: first contact through the session in the environment, the session
// in the keyring written into [secrets], and doctor before and after `bw lock`.
// It prints what it saw: every value is made up.

import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { type Field, keyring, type Secrets, type Use } from "../../plugin/skills/amanati/scripts/managers/credentials.ts";
import { PROVIDERS } from "../../plugin/skills/amanati/scripts/managers/managers.ts";
import { run } from "../../plugin/skills/amanati/scripts/core/proc.ts";
import {
  checkItem,
  ensureSignedIn,
  readSecret,
  credentialSource as sourceOf,
} from "../../plugin/skills/amanati/scripts/managers/secrets.ts";
import { runScript } from "../harness.ts";
import { named, registry, stopWorlds, type World, world } from "../setup-world.ts";
import { register } from "./bitwarden-account.ts";

const BW = "bw";
const SERVER = process.env.BITWARDEN_SERVER ?? "";
const EMAIL = "made-up@amanati.example";
const MASTER = "made-up master password 1";
const MASTER_ENV = "AMANATI_CHECK_MASTER";
const SERVICE = "amanati-check";

const MADE = "amanati-check";
const LONGER = "amanati-check two";
const TWICE = "amanati-check twin";
const UNREAD = "amanati-check unread"; // never made: a read of it is not answered from the run's cache
const ELSEWHERE = "amanati-check elsewhere"; // made by a second copy of bw, as the app on another device would
const BOXETTE = "amanati-check boxette";
const BOXETTE_SITE = "boxette.ge";
const SETUP_SERVICE = "amanati"; // the keyring service setup reads a token under
const BW_DATA_ENV = "BITWARDENCLI_APPDATA_DIR";
const BW_DATA = join(homedir(), ".config", "Bitwarden CLI");
const MACHINE_ENV = ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "NODE_EXTRA_CA_CERTS"];
const LOGIN = "check@example.com";
const SITE = "parcel-check.example";
const PASSWORD = "check-password-000";
const SEED = "JBSWY3DPEHPK3PXP"; // a well-known example secret: it protects nothing
const LOGIN_ITEM = 1;
const NOTE_ITEM = 2;
const FIELDS: readonly Field[] = ["login", "password", "totp"];
const ITS_SITE: Use = { sites: [SITE] };
const SERVER_WAIT_MS = 30_000;
const SERVER_POLL_MS = 500;

const OWN: Secrets = { manager: "bitwarden", token: null };
const NEVER_ASKS = { BW_NOINTERACTION: "true" };

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";
const head = (title: string): void => console.log(`\n${title}`);
const said = async (what: () => Promise<unknown>): Promise<string> => {
  try {
    return `ok: ${String(await what())}`;
  } catch (e) {
    return `${(e as Error).constructor.name}: ${(e as Error).message}`;
  }
};
const source = (secrets: Secrets, title: string, use: Use = ITS_SITE) => sourceOf(secrets, title, use);

// `bw` as it prints, and what the scripts make of the same state.
async function asItStands(secrets: Secrets, env: Record<string, string> = {}): Promise<void> {
  const raw = await run([BW, "list", "items", "--search", MADE], { env: { ...NEVER_ASKS, ...env } });
  console.log(
    `  bw list items, as printed: exit ${raw.code}, stdout ${raw.out.trim().length} characters, stderr: ${firstLine(raw.err) || "empty"}`,
  );
  console.log(`  readSecret: ${await said(() => readSecret(source(secrets, UNREAD), "password", "amazon"))}`);
  console.log(`  ensureSignedIn: ${await said(() => ensureSignedIn(secrets))}`);
}

async function readAll(secrets: Secrets, title: string): Promise<void> {
  for (const field of FIELDS) {
    console.log(`  ${title} ${field}: ${await said(() => readSecret(source(secrets, title), field, "amazon"))}`);
  }
}

// One made-up item, written by `bw` itself under `session`.
async function make(
  session: string,
  name: string,
  type: number,
  code: boolean,
  site = `www.${SITE}`,
  client: Record<string, string> = {},
): Promise<void> {
  const login = { username: LOGIN, password: PASSWORD, totp: code ? SEED : null, uris: [{ match: null, uri: `https://${site}/sign-in` }] };
  const item = {
    type,
    name,
    notes: null,
    favorite: false,
    fields: [],
    reprompt: 0,
    ...(type === LOGIN_ITEM ? { login } : { secureNote: { type: 0 } }),
  };
  const made = await run([BW, "create", "item", Buffer.from(JSON.stringify(item)).toString("base64")], {
    env: { ...NEVER_ASKS, ...client, BW_SESSION: session },
  });
  console.log(
    `  bw create item "${name}" (${type === LOGIN_ITEM ? "a login" : "a note"}): exit ${made.code}${made.code ? `, ${firstLine(made.err)}` : ""}`,
  );
}

const show = (command: string, r: { code: number; out: string; err: string }): void =>
  console.log(`$ ${command}\n${`${r.out}${r.err}`.trimEnd()}\n[exit ${r.code}]`);

// The suite's machine for setup, the forwarder its stand-in, with this machine's own bw, keyring
// and bw sign-in: setup's HOME is a temp folder, so bw is pointed at the data it signed in with.
function machine(): World {
  const w = world({ "pass-cli": null, security: null, himalaya: null, openssl: null });
  w.env.PATH = `${w.dir}:${process.env.PATH ?? ""}`;
  w.env[BW_DATA_ENV] = BW_DATA;
  for (const name of MACHINE_ENV) {
    const value = process.env[name];
    if (value) {
      w.env[name] = value;
    }
  }

  return w;
}

// Setup as a Bitwarden user meets it, both ways in. With nothing exported: the first step meets a
// locked bw, the session goes into the keyring, and every step after reads through it. Then, on
// another machine's profile, with BW_SESSION exported and no token asked for.
async function setupOn(session: string, ring: { store: string[]; stdin: (token: string) => string }): Promise<World> {
  const forwarder = ["add", "forwarder", "boxette", "--login", BOXETTE, "--shipping", "n", "--gift-cards", "n"];
  const rest = ["--insurance-top-up", "y", "--customs-service", "y", "--always-on-services", "113 209"];
  const secrets = ["add", "secrets", "--manager", "bitwarden", "--token", "y"];

  const w = machine();
  console.log("no session exported, none in the keyring");
  show(
    `setup.ts ${forwarder.join(" ")} --manager bitwarden …`,
    await named(w, [...forwarder, "--manager", "bitwarden", ...rest], registry(w, "read")),
  );
  show(`setup.ts ${secrets.join(" ")}`, await named(w, secrets, registry(w, "read")));
  const stored = await run(ring.store, { stdin: ring.stdin(session) });
  console.log(`the session stored in the keyring as setup's line says: exit ${stored.code}`);
  show(`setup.ts ${secrets.join(" ")}`, await named(w, secrets, registry(w, "read")));
  show(`setup.ts ${forwarder.join(" ")} …`, await named(w, [...forwarder, ...rest], registry(w, "read")));
  show("doctor.ts", await runScript("doctor.ts", [], w.env));

  const own = machine();
  own.env.BW_SESSION = session;
  console.log("\nBW_SESSION exported, no token asked for");
  show(
    `setup.ts ${forwarder.join(" ")} --manager bitwarden …`,
    await named(own, [...forwarder, "--manager", "bitwarden", ...rest], registry(own, "read")),
  );
  show("doctor.ts", await runScript("doctor.ts", [], own.env));
  return w;
}

async function serverUp(): Promise<void> {
  for (let waited = 0; waited < SERVER_WAIT_MS; waited += SERVER_POLL_MS) {
    const up = await fetch(`${SERVER}/alive`).then(
      (r) => r.ok,
      () => false,
    );
    if (up) {
      return;
    }

    await Bun.sleep(SERVER_POLL_MS);
  }

  throw new Error(`${SERVER} did not answer in ${SERVER_WAIT_MS / 1_000} s`);
}

if (!SERVER) {
  console.error("bitwarden: run this through `tests/live/linux.sh bitwarden`, which starts the throwaway server it talks to");
  process.exit(1);
}

await serverUp();
console.log(`bw ${firstLine((await run([BW, "--version"])).out)}, against a throwaway server`);
await run([BW, "config", "server", SERVER]);

head("signed out");
await asItStands(OWN);

await register(SERVER, EMAIL, MASTER);
const signedIn = await run([BW, "login", EMAIL, "--passwordenv", MASTER_ENV, "--raw"], { env: { ...NEVER_ASKS, [MASTER_ENV]: MASTER } });
const session = signedIn.out.trim();
console.log(`\na made-up account registered; bw login: exit ${signedIn.code}, a session of ${session.length} characters`);

head("signed in, no session given (locked)");
await asItStands(OWN);

head("a wrong session in the environment");
await asItStands(OWN, { BW_SESSION: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" });

// The session where a profile's token_command reads it: the machine's own keyring.
const ring = keyring(SERVICE, PROVIDERS.bitwarden);
if (!ring) {
  console.error("bitwarden: this machine has no keyring tool");
  process.exit(1);
}

const stored = await run(ring.store, { stdin: ring.stdin(session) });
const TOKEN: Secrets = { manager: "bitwarden", token: { command: ring.read, sessionDir: mkdtempSync(join(tmpdir(), "amanati-bw-")) } };
head(`the session kept in ${ring.name} (store: exit ${stored.code}), read as a profile's token_command reads it`);
console.log(`  ensureSignedIn: ${await said(() => ensureSignedIn(TOKEN))}`);

head("made-up items");
await make(session, MADE, LOGIN_ITEM, true);
await make(session, LONGER, LOGIN_ITEM, false);
await make(session, TWICE, LOGIN_ITEM, false);
await make(session, TWICE, LOGIN_ITEM, false);
await make(session, MADE, NOTE_ITEM, false);

head(
  `a login whose title another holds, and a note shares (username ${LOGIN}, password ${PASSWORD}, website www.${SITE}, a one-time code)`,
);
await readAll(TOKEN, MADE);
head("the login with the longer title, which has no one-time code");
await readAll(TOKEN, LONGER);

head("whose login it is: ok, refused, ok, refused");
for (const use of [
  ITS_SITE,
  { sites: ["another.example"] },
  { mailbox: LOGIN.toUpperCase() },
  { mailbox: "another@example.com" },
] satisfies Use[]) {
  console.log(
    `  ${JSON.stringify(use)}: ${await said(async () => {
      await checkItem(source(TOKEN, MADE, use), "login", "amazon");
      return "its own";
    })}`,
  );
}

// bw answers from what it last fetched: a login stored since, in the app or on another device, is
// not there until `bw sync`, which the scripts run once a run when a title is not found. This
// comes before any other title is missed: this run's one sync is still unspent.
head("a login stored from another device since bw last fetched");
const other = { [BW_DATA_ENV]: mkdtempSync(join(tmpdir(), "amanati-bw-other-")) };
await run([BW, "config", "server", SERVER], { env: other });
const second = await run([BW, "login", EMAIL, "--passwordenv", MASTER_ENV, "--raw"], {
  env: { ...NEVER_ASKS, ...other, [MASTER_ENV]: MASTER },
});
console.log(`  a second copy of bw signs in to the same account: exit ${second.code}`);
await make(second.out.trim(), ELSEWHERE, LOGIN_ITEM, false, `www.${SITE}`, other);
const before = await run([BW, "list", "items", "--search", ELSEWHERE], { env: { ...NEVER_ASKS, BW_SESSION: session } });
console.log(`  bw list items, as printed, before any sync: exit ${before.code}, ${before.out.trim() === "[]" ? "an empty list" : "items"}`);
console.log(
  `  readSecret, which runs \`bw sync\` once when a title is not there: ${await said(() => readSecret(source(TOKEN, ELSEWHERE), "login", "amazon"))}`,
);
console.log(
  `  a title that is nowhere, after it: ${await said(() => readSecret(source(TOKEN, "amanati-check-nowhere"), "login", "amazon"))}`,
);

head("what is not there, and what is there twice");
console.log(`  no such title: ${await said(() => readSecret(source(TOKEN, "amanati-check-none"), "password", "amazon"))}`);
console.log(`  two logins of one title: ${await said(() => readSecret(source(TOKEN, TWICE), "password", "amazon"))}`);

head("the user's own session: BW_SESSION already in the environment, no token in the profile");
process.env.BW_SESSION = session;
console.log(`  ensureSignedIn: ${await said(() => ensureSignedIn(OWN))}`);
console.log(`  ${MADE} login: ${await said(() => readSecret(source(OWN, MADE), "login", "amazon"))}`);
delete process.env.BW_SESSION;

head("setup, on the real bw and the real keyring");
await make(session, BOXETTE, LOGIN_ITEM, false, BOXETTE_SITE);
const setupRing = keyring(SETUP_SERVICE, PROVIDERS.bitwarden);
const w = setupRing ? await setupOn(session, setupRing) : null;

// Whether the user unlocking again, for themselves, ends the session the scripts were given.
head("a second `bw unlock`, as the user makes for a terminal of their own");
const again = await run([BW, "unlock", "--passwordenv", MASTER_ENV, "--raw"], { env: { ...NEVER_ASKS, [MASTER_ENV]: MASTER } });
console.log(
  `  bw unlock: exit ${again.code}, a session of ${again.out.trim().length} characters, ${again.out.trim() === session ? "the same one" : "another"}`,
);
const first = await run([BW, "list", "items", "--search", MADE], { env: { ...NEVER_ASKS, BW_SESSION: session } });
console.log(`  the first session, after it: exit ${first.code}, stderr: ${firstLine(first.err) || "empty"}`);
const newer = await run([BW, "list", "items", "--search", MADE], { env: { ...NEVER_ASKS, BW_SESSION: again.out.trim() } });
console.log(`  the second session: exit ${newer.code}, stderr: ${firstLine(newer.err) || "empty"}`);

const locked = await run([BW, "lock"], { env: NEVER_ASKS });
head(`bw lock (exit ${locked.code}): the session the keyring holds has ended`);
await asItStands(TOKEN);

if (w) {
  show("doctor.ts, after bw lock", await runScript("doctor.ts", [], w.env));
}

const out = await run([BW, "logout"], { env: NEVER_ASKS });
head(`bw logout (exit ${out.code})`);
await asItStands(TOKEN);
stopWorlds();
