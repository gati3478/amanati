// onepassword.ts — the 1Password half of credentials.ts and secrets.ts against a real `op`, which
// the suite only fakes. Not a test the check runs: it is run by hand, signed in, in an account
// that holds nothing real.
//
//   op account add && eval "$(op signin)" && bun tests/live/onepassword.ts [vault]
//
// tests/live/Dockerfile is a machine to run it on, with `op` and no 1Password app.
//
// It makes one made-up login with a one-time code and a website, reads it through the scripts' own
// code, shows the guard on it (its site, another site, its login as a mailbox's, another's), reads
// a login made in the 1Password app if one is there (title parcel-check-web, website
// parcel-check.example: the app, not the CLI, names the fields a user's item has), deletes its
// own login, signs out and reads again.
// It prints what it saw. Every value it handles is made up, so it prints those too.

import { credentialSource as sourceOf, type Field, type Secrets, type Use } from "../../scripts/credentials.ts";
import { run } from "../../scripts/proc.ts";
import { checkItem, ensureSignedIn, readSecret } from "../../scripts/secrets.ts";

const OP = "op";
const SECRETS: Secrets = { manager: "1password", token: null };
const MADE = "amanati-check";
const BY_APP = "parcel-check-web";
const LOGIN = "check@example.com";
const SITE = "parcel-check.example";
const ITS_SITE: Use = { sites: [SITE] };
const credentialSource = (secrets: Secrets, ref: string, use: Use = ITS_SITE) => sourceOf(secrets, ref, use);
const PASSWORD = "check-password-000";
const SEED = "JBSWY3DPEHPK3PXP"; // a well-known example secret: it protects nothing
const FIELDS: readonly Field[] = ["login", "password", "totp"];

const firstLine = (text: string): string => text.trim().split("\n")[0] ?? "";
const said = async (what: () => Promise<unknown>): Promise<string> => {
  try {
    return `ok: ${String(await what())}`;
  } catch (e) {
    return `${(e as Error).constructor.name}: ${(e as Error).message}`;
  }
};

// What `op` itself prints with no session, and what the scripts make of it.
async function withoutSession(vault: string): Promise<void> {
  const raw = await run([OP, "read", `op://${vault}/${MADE}/password`]);
  console.log(`  op read, as printed: exit ${raw.code}, ${firstLine(raw.err)}`);
  console.log(`  readSecret: ${await said(() => readSecret(credentialSource(SECRETS, `op://${vault}/${MADE}`), "password", "amazon"))}`);
  const probe = await run([OP, "vault", "list", "--format", "json"]);
  console.log(`  op vault list, as printed: exit ${probe.code}, ${firstLine(probe.err)}`);
  console.log(`  ensureSignedIn: ${await said(() => ensureSignedIn(SECRETS))}`);
}

async function readAll(title: string, vault: string): Promise<void> {
  const source = credentialSource(SECRETS, `op://${vault}/${title}`);
  for (const field of FIELDS) {
    console.log(`  ${title} ${field}: ${await said(() => readSecret(source, field, "amazon"))}`);
  }
}

console.log(`op ${firstLine((await run([OP, "--version"])).out)}`);
const listed = await run([OP, "vault", "list", "--format", "json"]);
if (listed.code !== 0) {
  console.log("\nno session to start from");
  await withoutSession(process.argv[2] ?? "Private");
  process.exit(1);
}

const vault = process.argv[2] ?? (JSON.parse(listed.out) as { name: string }[])[0]?.name;
if (!vault) {
  console.log("the account has no vault");
  process.exit(1);
}

console.log(`vault: ${vault}\n\nsigned in`);
console.log(`  ensureSignedIn: ${await said(() => ensureSignedIn(SECRETS))}`);
const made = await run([
  OP,
  "item",
  "create",
  "--category",
  "login",
  "--title",
  MADE,
  "--vault",
  vault,
  "--url",
  `https://www.${SITE}/sign-in`,
  `username=${LOGIN}`,
  `password=${PASSWORD}`,
  `one-time password[otp]=otpauth://totp/check?secret=${SEED}`,
]);
console.log(
  `  item create (username ${LOGIN}, password ${PASSWORD}, website www.${SITE}, a one-time code): exit ${made.code}${made.code ? `, ${firstLine(made.err)}` : ""}`,
);
await readAll(MADE, vault);

console.log("\nwhose login it is: ok, refused, ok, refused");
for (const use of [
  ITS_SITE,
  { sites: ["another.example"] },
  { mailbox: LOGIN.toUpperCase() },
  { mailbox: "another@example.com" },
] satisfies Use[]) {
  console.log(
    `  ${JSON.stringify(use)}: ${await said(async () => (await checkItem(credentialSource(SECRETS, `op://${vault}/${MADE}`, use), "login", "amazon"), "its own"))}`,
  );
}

console.log("\na login made in the 1Password app, if there is one");
await readAll(BY_APP, vault);

console.log("\nwhat is not there");
console.log(`  an item: ${await said(() => readSecret(credentialSource(SECRETS, `op://${vault}/no-such-item`), "password", "amazon"))}`);
console.log(`  a vault: ${await said(() => readSecret(credentialSource(SECRETS, `op://no-such-vault/${MADE}`), "password", "amazon"))}`);

const gone = await run([OP, "item", "delete", MADE, "--vault", vault]);
console.log(`\nitem delete: exit ${gone.code}${gone.code ? `, ${firstLine(gone.err)}` : ""}`);

const out = await run([OP, "signout"]);
console.log(`\nsigned out (op signout: exit ${out.code})`);
await withoutSession(vault);
