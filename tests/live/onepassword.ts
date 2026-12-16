// onepassword.ts — the 1Password half of credentials.ts and secrets.ts against a real `op`, which
// the suite only fakes. Not a test the check runs: it is run by hand, in an account that holds
// nothing real, on the machine `tests/live/linux.sh onepassword` opens (`op`, no 1Password app).
//
//   tests/live/linux.sh onepassword [--limit | --move]   signed in at op's own prompts, by a person
//   <a JSON line> | tests/live/linux.sh onepassword [--limit | --move]
//       signed in from standard input: {"address", "email", "secretKey", "password"}; op takes
//       the key from OP_SECRET_KEY and the password on its standard input when it has no terminal
//
// One run, in this order. The account's own session, signed in by hand, makes a vault of its own
// and a made-up login in it (a one-time code, a website), reads it through the scripts' own code
// and shows the guard on it (its site, another site, its login as a mailbox's, another's); prints
// the item's JSON by shape; reads a login made in 1Password's own app if there is one (title
// parcel-check-web, website parcel-check.example, in the account's first vault: the app, not the
// CLI, names the fields a user's item has); reads with --account; reads what is not there.
// Then two service accounts, read-only on that vault, one for two hours and one for a minute, each
// token put in the keyring where a profile's token_command reads it. A run under a token is a
// process of its own, since manager-1password.ts keeps one token a process: the same reads, a
// made-up token, the expired one, and with --limit, reads until 1Password answers 429. Last, it
// deletes its login and its vault, signs out and reads again, with the ended session and with none.
// Each read with --account is a process of its own too, since a run reads an item once; and so
// is everything after the sign-in, which needs the session in the environment a process starts
// with (Bun hands a program it starts that one, not process.env as changed since).
//
// With --move it runs D19 alone instead (moveCheck, below).
//
// It prints what it saw, and with --report <file> writes it there too. The made-up login's values
// are printed; of the app's login only lengths; never a token, a session, or the account's email,
// Secret Key or password.

import { appendFileSync } from "node:fs";
import { type Field, keyring, type Secrets, type Use } from "../../plugin/skills/amanati/scripts/managers/credentials.ts";
import { ONE_PASSWORD } from "../../plugin/skills/amanati/scripts/managers/manager-1password.ts";
import { run } from "../../plugin/skills/amanati/scripts/core/proc.ts";
import {
  checkItem,
  ensureSignedIn,
  readSecret,
  credentialSource as sourceOf,
} from "../../plugin/skills/amanati/scripts/managers/secrets.ts";

const OP = "op";
const MANAGER = { id: "1password", name: "1Password" } as const;
const OWN: Secrets = { manager: MANAGER.id, token: null };
const SHORTHAND = "check";
const VAULT = "Amanati Check";
const MADE = "amanati-check";
const BY_APP = "parcel-check-web";
const LOGIN = "check@example.com";
const SITE = "parcel-check.example";
const ITS_SITE: Use = { sites: [SITE] };
const PASSWORD = "check-password-000";
const SEED = "JBSWY3DPEHPK3PXP"; // a well-known example secret: it protects nothing
const FIELDS: readonly Field[] = ["login", "password", "totp"];
const READ_ONLY = "read_items";
const LONG_LIFE = "2h";
const SHORT_LIFE_S = 60;
const EXPIRY_MARGIN_S = 15;
// An item read costs a service account three requests; an individual account allows 1,000 an
// hour a token, and 1,000 a day (1Password's rate-limits page, 13-12-2026).
const LIMIT_READS = 420;
const LIMIT_AT_ONCE = 8;
const MADE_UP_TOKEN = "ops_made-up-token";
const NO_SESSION_DIR = "/nonexistent"; // 1Password keeps no session folder: the field is Proton Pass's

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const REPORT = option("--report");

// What is never printed, though op might echo it: the account's own values, once they are known,
// handed on to each run of this script it starts.
const HIDDEN_ENV = "AMANATI_CHECK_HIDDEN";
const hidden: string[] = JSON.parse(process.env[HIDDEN_ENV] ?? "[]");
const scrub = (line: string): string => hidden.reduce((said, value) => said.split(value).join("<hidden>"), line);
const say = (line = ""): void => {
  const clean = scrub(line);
  console.log(clean);
  if (REPORT) {
    appendFileSync(REPORT, `${clean}\n`);
  }
};

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";
const said = async (what: () => Promise<unknown>): Promise<string> => {
  try {
    return `ok: ${String(await what())}`;
  } catch (e) {
    return `${(e as Error).constructor.name}: ${(e as Error).message}`;
  }
};
const exited = (ran: { code: number; err: string }): string => `exit ${ran.code}${ran.code ? `, ${firstLine(ran.err)}` : ""}`;

const ref = (vault: string, title: string): string => `op://${vault}/${title}`;
const source = (secrets: Secrets, vault: string, title: string, use: Use = ITS_SITE) => sourceOf(secrets, ref(vault, title), use);
const itemGet = (title: string, vault: string): string[] => [OP, "item", "get", title, "--vault", vault, "--format", "json", "--reveal"];

async function readAll(secrets: Secrets, vault: string, title: string, values: boolean): Promise<void> {
  for (const field of FIELDS) {
    const got = await said(async () => {
      const value = await readSecret(source(secrets, vault, title), field, "amazon");
      return values ? value : `${value.length} characters`;
    });
    say(`  ${title} ${field}: ${got}`);
  }
}

// The item's JSON as keys, field descriptions and verdicts: no value, no one-time code.
function shape(stdout: string): void {
  let item: Record<string, unknown>;
  try {
    item = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    say("  not JSON");
    return;
  }

  say(`  keys: ${Object.keys(item).join(", ")}`);
  for (const url of Array.isArray(item.urls) ? (item.urls as Record<string, unknown>[]) : []) {
    say(`  url: ${Object.keys(url).join(", ")}; href an http(s) address: ${/^https?:\/\//.test(String(url.href ?? ""))}`);
  }

  for (const field of Array.isArray(item.fields) ? (item.fields as Record<string, unknown>[]) : []) {
    const { value, totp, reference: _ref, ...rest } = field;
    const described = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
    const code = "totp" in field ? `; totp ${typeof totp === "string" && /^\d{6,8}$/.test(totp) ? "a current code" : typeof totp}` : "";
    say(`  field: ${described.join(" ")}; value ${typeof value === "string" ? `${value.length} characters` : typeof value}${code}`);
  }
}

// What `op` prints with no session, and what the scripts make of it.
async function withoutSession(vault: string): Promise<void> {
  say(`  op item get, as printed: ${exited(await run(itemGet(MADE, vault)))}`);
  say(`  readSecret: ${await said(() => readSecret(source(OWN, vault, MADE), "password", "amazon"))}`);
  say(`  op vault list, as printed: ${exited(await run([OP, "vault", "list", "--format", "json"]))}`);
  say(`  ensureSignedIn: ${await said(() => ensureSignedIn(OWN))}`);
}

type Account = { address: string; email: string; secretKey: string; password: string };

// The account's own session, by hand: from standard input where there is no terminal, else at
// op's own prompts. The variable op prints, as `eval $(op signin)` would set it; or null.
async function signIn(): Promise<[string, string] | null> {
  const add = [OP, "account", "add", "--shorthand", SHORTHAND, "--signin"];
  let ran: { code: number; out: string; err: string };
  if (process.stdin.isTTY) {
    const asked = Bun.spawn(add, { stdin: "inherit", stdout: "pipe", stderr: "inherit" });
    ran = { out: await new Response(asked.stdout).text(), code: await asked.exited, err: "" };
  } else {
    const account = JSON.parse(await Bun.stdin.text()) as Account;
    hidden.push(account.email, account.secretKey, account.password);
    ran = await run([...add, "--address", account.address, "--email", account.email], {
      stdin: `${account.password}\n`,
      env: { OP_SECRET_KEY: account.secretKey },
    });
  }

  // op names the variable itself (`export OP_SESSION_<id>="…"`): seen 13-12-2026, the shorthand's is not read.
  const exported = /^export (OP_SESSION\w*)="?([^"\s]+)"?/m.exec(ran.out);
  say(`op account add --signin: ${exited(ran)}${exported ? `, sets OP_SESSION_<id>` : ", no session printed"}`);
  if (ran.code !== 0 || !exported) {
    return null;
  }

  hidden.push(exported[2]!);
  return [exported[1]!, exported[2]!];
}

// A service account read-only on the vault, its token straight into the keyring.
async function serviceAccount(name: string, life: string): Promise<boolean> {
  const made = await run([OP, "service-account", "create", name, "--expires-in", life, "--vault", `${VAULT}:${READ_ONLY}`, "--raw"]);
  say(`  service-account create ${name} (${life}): ${exited(made)}`);
  if (made.code !== 0) {
    return false;
  }

  const kept = keyring(name, MANAGER);
  if (!kept) {
    say("  no keyring on this machine");
    return false;
  }

  const stored = await run(kept.store, { stdin: kept.stdin(made.out.trim()) });
  say(`  kept in ${kept.name}: ${exited(stored)}`);
  return stored.code === 0;
}

// This script again, with no session of the account's in its environment, or with `session`. Bun
// gives a program it starts the environment it started with: a change to process.env is not seen.
async function child(childArgs: string[], session?: [string, string]): Promise<void> {
  const kept = Object.entries(process.env).filter(([k]) => !k.startsWith("OP_SESSION") && k !== "OP_SECRET_KEY");
  const env = Object.fromEntries([...kept, [HIDDEN_ENV, JSON.stringify(hidden)], ...(session ? [session] : [])]);
  const ran = Bun.spawn(["bun", import.meta.path, ...childArgs, ...(REPORT ? ["--report", REPORT] : [])], {
    env,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  await ran.exited;
}

const ratelimit = async (name: string): Promise<void> => {
  const ran = await run([OP, "service-account", "ratelimit", name]);
  say(ran.code ? `  ratelimit: ${exited(ran)}` : ran.out.trimEnd().replace(/^/gm, "  "));
};

// --- under a token (a child) --------------------------------------------------------------------

async function underToken(name: string, own: string): Promise<void> {
  const command = name === MADE_UP_TOKEN ? ["printf", MADE_UP_TOKEN] : (keyring(name, MANAGER)?.read ?? []);
  const secrets: Secrets = { manager: MANAGER.id, token: { command, sessionDir: NO_SESSION_DIR } };
  say(`\nunder ${name === MADE_UP_TOKEN ? "a made-up token" : `${name}'s token`}`);
  say(`  ensureSignedIn: ${await said(() => ensureSignedIn(secrets))}`);
  await readAll(secrets, VAULT, MADE, true);
  say(
    `  the guard, another site: ${await said(async () => {
      await checkItem(source(secrets, VAULT, MADE, { sites: ["another.example"] }), "login", "amazon");
      return "its own";
    })}`,
  );
  say(`  an item not there: ${await said(() => readSecret(source(secrets, VAULT, "no-such-item"), "password", "amazon"))}`);
  say(`  a vault not given it (${own}): ${await said(() => readSecret(source(secrets, own, BY_APP), "password", "amazon"))}`);

  const token = name === MADE_UP_TOKEN ? MADE_UP_TOKEN : (await run(command)).out.trim();
  if (token && name !== MADE_UP_TOKEN) {
    hidden.push(token);
  }

  const raw = await run(itemGet(MADE, VAULT), { env: { OP_SERVICE_ACCOUNT_TOKEN: token } });
  say(`  op item get, as printed: ${exited(raw)}`);
  if (raw.code === 0) {
    shape(raw.out);
  }
}

// Reads until one is refused, then what the scripts say.
async function limit(name: string): Promise<void> {
  const command = keyring(name, MANAGER)?.read ?? [];
  const token = (await run(command)).out.trim();
  hidden.push(token);
  say(`\nunder ${name}'s token, to its limit`);
  let reads = 0;
  let refused: { code: number; err: string } | undefined;
  while (reads < LIMIT_READS && !refused) {
    const batch = await Promise.all(
      Array.from({ length: LIMIT_AT_ONCE }, () => run(itemGet(MADE, VAULT), { env: { OP_SERVICE_ACCOUNT_TOKEN: token } })),
    );
    reads += LIMIT_AT_ONCE;
    refused = batch.find((r) => r.code !== 0);
  }

  say(`  ${reads} item reads; the first refused: ${refused ? exited(refused) : "none"}`);
  const secrets: Secrets = { manager: MANAGER.id, token: { command, sessionDir: NO_SESSION_DIR } };
  say(`  ensureSignedIn: ${await said(() => ensureSignedIn(secrets))}`);
  say(`  readSecret: ${await said(() => readSecret(source(secrets, VAULT, MADE), "password", "amazon"))}`);
}

// --- the account's own session ------------------------------------------------------------------

async function start(): Promise<void> {
  say(`op ${firstLine((await run([OP, "--version"])).out)}`);
  const session = await signIn();
  if (!session) {
    say("\nno session to start from");
    await withoutSession("Personal");
    process.exit(1);
  }

  await child(["--signed-in", ...["--limit", "--move"].filter((a) => args.includes(a))], session);
}

async function main(): Promise<void> {
  const session = Object.entries(process.env).find(([k]) => k.startsWith("OP_SESSION")) as [string, string] | undefined;
  const listed = await run([OP, "vault", "list", "--format", "json"]);
  const names = listed.code ? [] : (JSON.parse(listed.out) as { name: string }[]).map((v) => v.name);
  const own = names.find((n) => n !== VAULT);
  say(`vaults: ${names.join(", ") || exited(listed)}`);
  if (!own) {
    process.exit(1);
  }

  say("\nthe account's own session");
  say(`  ensureSignedIn: ${await said(() => ensureSignedIn(OWN))}`);
  if (!names.includes(VAULT)) {
    say(`  vault create ${VAULT}: ${exited(await run([OP, "vault", "create", VAULT]))}`);
  }

  await run([OP, "item", "delete", MADE, "--vault", VAULT]); // a run stopped before its end left it
  const made = await run([
    OP,
    "item",
    "create",
    "--category",
    "login",
    "--title",
    MADE,
    "--vault",
    VAULT,
    "--url",
    `https://www.${SITE}/sign-in`,
    `username=${LOGIN}`,
    `password=${PASSWORD}`,
    `one-time password[otp]=otpauth://totp/check?secret=${SEED}`,
  ]);
  say(`  item create (username ${LOGIN}, password ${PASSWORD}, website www.${SITE}, a one-time code): ${exited(made)}`);
  await readAll(OWN, VAULT, MADE, true);
  say("  its JSON:");
  shape((await run(itemGet(MADE, VAULT))).out);

  say("\nwhose login it is: ok, refused, ok, refused");
  for (const use of [
    ITS_SITE,
    { sites: ["another.example"] },
    { mailbox: LOGIN.toUpperCase() },
    { mailbox: "another@example.com" },
  ] satisfies Use[]) {
    say(
      `  ${JSON.stringify(use)}: ${await said(async () => {
        await checkItem(source(OWN, VAULT, MADE, use), "login", "amazon");
        return "its own";
      })}`,
    );
  }

  say(`\na login made in 1Password's app (${own}/${BY_APP}), if there is one`);
  await readAll(OWN, own, BY_APP, false);
  const byApp = await run(itemGet(BY_APP, own));
  say(`  its JSON: ${exited(byApp)}`);
  if (byApp.code === 0) {
    shape(byApp.out);
  }

  // Each in a run of its own: a run reads an item once, whatever account a later read names.
  say("\nwith --account");
  const accounts = await run([OP, "account", "list", "--format", "json"]);
  const listedAccount = accounts.code ? undefined : (JSON.parse(accounts.out) as { url?: string; shorthand?: string }[])[0];
  for (const account of [listedAccount?.url, listedAccount?.shorthand, "no-such-account.1password.com"]) {
    if (account) {
      await child(["--with-account", account], session);
    }
  }

  say("\nwhat is not there");
  say(`  an item, as printed: ${exited(await run(itemGet("no-such-item", VAULT)))}`);
  say(`  an item: ${await said(() => readSecret(source(OWN, VAULT, "no-such-item"), "password", "amazon"))}`);
  say(`  a vault, as printed: ${exited(await run(itemGet(MADE, "no-such-vault")))}`);
  say(`  a vault: ${await said(() => readSecret(source(OWN, "no-such-vault", MADE), "password", "amazon"))}`);

  say("\nservice accounts");
  const stamp = new Date().toISOString().slice(11, 19).replaceAll(":", "");
  const short = `${MADE}-short-${stamp}`;
  const long = `${MADE}-${stamp}`;
  const shortMade = Date.now();
  const haveShort = await serviceAccount(short, `${SHORT_LIFE_S}s`);
  const haveLong = await serviceAccount(long, LONG_LIFE);
  if (haveLong) {
    await child(["--as-token", long, "--own", own]);
  }

  await child(["--as-token", MADE_UP_TOKEN, "--own", own]);
  if (haveShort) {
    const wait = shortMade + (SHORT_LIFE_S + EXPIRY_MARGIN_S) * 1000 - Date.now();
    if (wait > 0) {
      say(`\n(waiting ${Math.ceil(wait / 1000)} s for ${short} to expire)`);
      await Bun.sleep(wait);
    }

    await child(["--as-token", short, "--own", own]);
  }

  if (haveLong && args.includes("--limit")) {
    say(`\nratelimit ${long}, before`);
    await ratelimit(long);
    await child(["--to-limit", long]);
    say(`\nratelimit ${long}, after`);
    await ratelimit(long);
  }

  say("\ncleaning up");
  say(`  item delete: ${exited(await run([OP, "item", "delete", MADE, "--vault", VAULT]))}`);
  say(`  vault delete: ${exited(await run([OP, "vault", "delete", VAULT]))}`);

  say(`\nsigned out (op signout: ${exited(await run([OP, "signout"]))}), the ended session still in the environment`);
  await withoutSession(own);
  await child(["--no-session", own]);
}

// --- D19 alone (--move) ---------------------------------------------------------------------------

// The scripts' own moveLogins in the account's own session, on two vaults of its own that it makes
// and deletes: a made-up login moved into a vault that is absent, then a second of that title
// refused before anything moves. Prints the made-up values, as the rest of this script does.
const MOVED = "Amanati Check Moved";
const idOf = (out: string): string => (JSON.parse(out || "{}") as { id?: string }).id ?? "";

async function moveCheck(): Promise<void> {
  say("\nD19: a login moved into a vault of its own, by the scripts' own moveLogins");
  say(`  ensureSignedIn: ${await said(() => ensureSignedIn(OWN))}`);
  for (const v of [VAULT, MOVED]) {
    await run([OP, "item", "delete", MADE, "--vault", v]); // a run stopped before its end left them
    await run([OP, "vault", "delete", v]);
  }

  say(`  vault create ${VAULT}: ${exited(await run([OP, "vault", "create", VAULT]))}`);
  const create = () =>
    run([
      OP,
      "item",
      "create",
      "--category",
      "login",
      "--title",
      MADE,
      "--vault",
      VAULT,
      "--url",
      `https://www.${SITE}/sign-in`,
      `username=${LOGIN}`,
      `password=${PASSWORD}`,
    ]);
  say(`  item create ${MADE} in "${VAULT}": ${exited(await create())}`);
  const before = idOf((await run(itemGet(MADE, VAULT))).out);
  const ours = async () => (await ONE_PASSWORD.ownVaults!(OWN)).filter((v) => v.startsWith(VAULT));
  say(`  our vaults before: ${(await ours()).join(", ")}`);

  const told: string[] = [];
  const t = Date.now();
  const moving = await said(async () => {
    await ONE_PASSWORD.moveLogins!(OWN, [ref(VAULT, MADE)], MOVED, (r) => told.push(r));
    return "done";
  });
  say(`  moveLogins into "${MOVED}", absent: ${moving} in ${((Date.now() - t) / 1000).toFixed(1)} s; told of ${told.join(", ") || "none"}`);
  say(`  our vaults after: ${(await ours()).join(", ")}`);
  const after = await run(itemGet(MADE, MOVED));
  say(`  in "${MOVED}" by title: ${exited(after)}; its id changed: ${after.code === 0 && idOf(after.out) !== before}`);
  say(`  left in "${VAULT}": ${exited(await run(itemGet(MADE, VAULT)))}`);
  const moved = ONE_PASSWORD.refIn!(ref(VAULT, MADE), MOVED);
  say(`  its password, read by the scripts at ${moved}: ${await said(() => readSecret(source(OWN, MOVED, MADE), "password", "amazon"))}`);

  say(`  item create ${MADE} again in "${VAULT}": ${exited(await create())}`);
  const clash = await said(async () => {
    await ONE_PASSWORD.moveLogins!(OWN, [ref(VAULT, MADE)], MOVED, () => {});
    return "moved";
  });
  say(`  moveLogins of a title "${MOVED}" holds: ${clash}`);
  say(`  still in "${VAULT}": ${exited(await run(itemGet(MADE, VAULT)))}`);

  say("\ncleaning up");
  for (const v of [VAULT, MOVED]) {
    say(
      `  ${v}: item delete ${exited(await run([OP, "item", "delete", MADE, "--vault", v]))}, vault delete ${exited(await run([OP, "vault", "delete", v]))}`,
    );
  }

  say(`  our vaults left: ${(await ours()).join(", ") || "none"}`);
  say(`\nsigned out: ${exited(await run([OP, "signout"]))}`);
}

const asToken = option("--as-token");
const toLimit = option("--to-limit");
const noSession = option("--no-session");
const withAccount = option("--with-account");
if (asToken) {
  await underToken(asToken, option("--own") ?? "Personal");
} else if (toLimit) {
  await limit(toLimit);
} else if (withAccount) {
  const secrets: Secrets = { ...OWN, account: withAccount };
  say(`  ${withAccount}: ${await said(() => readSecret(source(secrets, VAULT, MADE), "password", "amazon"))}`);
} else if (noSession) {
  say("\nno session in the environment");
  await withoutSession(noSession);
} else if (args.includes("--signed-in")) {
  await (args.includes("--move") ? moveCheck() : main());
} else {
  await start();
}
