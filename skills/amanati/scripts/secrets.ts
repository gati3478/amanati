// secrets.ts — the one place a secret is read: runs the password manager's command, in the access
// token's session when the profile names one, and hands out nothing of an item that does not say
// it is that use's own. Whatever the command printed stays out of every message; credentials.ts
// decides what it means.

import { run } from "./proc.ts";
import {
  CredentialError,
  OP_TOKEN_ENV,
  OP_TOKEN_HELP,
  credentialSource,
  type Field,
  PASS_CLI,
  PASS_LOCKED,
  PASS_UNLOCK,
  type Purpose,
  type Ran,
  refuse,
  secretFrom,
  type Secrets,
  type Source,
  type Token,
  TOKEN_ENV,
  tokenEnv,
  useProblem,
  VAULT_LIST,
} from "./credentials.ts";

const OP_CLI = "op";
const TOKEN_HELP = "reference/credentials.md says how a token is renewed";

export type { Purpose } from "./credentials.ts";

const firstLine = (text: string): string => text.trim().split("\n")[0];

// A token's session ends two hours after its sign-in and says nothing reliable when it has (a
// deleted token and a locked session offline print the same line), so no wording is read: a call
// that fails signs in again, once per run however many calls failed together, and is made again.
let signedIn: Promise<string | null> | null = null;

// The token, from its command's output: it goes into a manager's environment and nowhere else.
async function tokenOf(token: Token): Promise<string> {
  const printed = await run(token.command);
  const value = printed.out.trim();
  if (printed.code !== 0 || !value) {
    throw new CredentialError(`secrets.token_command gave no token: ${firstLine(printed.err) || `it exited ${printed.code}`}`);
  }

  return value;
}

// Why the sign-in failed, or null.
async function signIn(token: Token): Promise<string | null> {
  const value = await tokenOf(token);

  const session = tokenEnv(token);
  await run([PASS_CLI, "logout", "--force"], { env: session }); // a sign-in over a session, ended or not, is refused
  const login = await run([PASS_CLI, "login"], { env: { ...session, [TOKEN_ENV]: value } });

  return login.code === 0
    ? null
    : `Proton Pass took no sign-in with the token (expired, revoked, or no network): ${firstLine(login.err).replaceAll(value, "<token>")}; ${TOKEN_HELP}`;
}

async function inTokenSession(token: Token, argv: string[], purpose?: Purpose): Promise<Ran> {
  const env = tokenEnv(token, purpose);
  const ran = await run(argv, { env });
  if (ran.code === 0) {
    return ran;
  }

  const problem = await (signedIn ??= signIn(token));
  if (problem) {
    throw new CredentialError(problem);
  }

  return run(argv, { env });
}

// A 1Password service account keeps no session: each op call runs under the token, printed once a run.
let serviceToken: Promise<string> | null = null;
const underToken = async (token: Token, argv: string[]): Promise<Ran> =>
  run(argv, { env: { [OP_TOKEN_ENV]: await (serviceToken ??= tokenOf(token)) } });

const exec = (source: Source, argv: string[], purpose: Purpose): Promise<Ran> =>
  !source.token ? run(argv) : source.manager === "1password" ? underToken(source.token, argv) : inTokenSession(source.token, argv, purpose);
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

// Each item read whole once a run, kept only when it answered: what proves whose it is and, for
// Proton Pass, its login and password too.
const items = new Map<string, Promise<Ran>>();

function itemOf(source: Source, purpose: Purpose): Promise<Ran> {
  const key = JSON.stringify(source.item);
  const kept = items.get(key);
  if (kept) {
    return kept;
  }

  const reading = exec(source, source.item, purpose);
  items.set(key, reading);
  const drop = (): boolean => items.delete(key);
  reading.then((ran) => ran.code !== 0 && drop(), drop);

  return reading;
}

// The item as read, once it says it is the source's use's own: a site's login by its address, a
// mailbox's by its email or user name. Otherwise nothing of it goes anywhere: on 25-11-2026 four
// logins named at the wrong questions were sent to the wrong sites as sign-ins. `field` names what
// was wanted, for a read that fails; `purpose` is the reason a token's session logs with the read.
export async function checkItem(source: Source, field: Field, purpose: Purpose): Promise<Ran> {
  if (!Bun.which(source.item[0])) {
    throw new CredentialError(`${source.item[0]} is not installed (credentials from ${source.name})`);
  }

  const ran = await itemOf(source, purpose);
  if (ran.code !== 0) {
    refuse(source, field, ran);
  }

  const problem = useProblem(source, source.identity(ran.out));
  if (problem) {
    throw new CredentialError(problem);
  }

  return ran;
}

export async function readSecret(source: Source, field: Field, purpose: Purpose): Promise<string> {
  const item = await checkItem(source, field, purpose);
  const argv = source.command(field);

  return secretFrom(source, field, same(argv, source.item) ? item : await exec(source, argv, purpose));
}

type MailboxLogin = { user: string; password: string };

// A mailbox's item held against the mailbox's login. himalaya asks for a mailbox's password
// itself, so this is asked before it is started.
export const mailboxItem = (secrets: Secrets, m: MailboxLogin): Promise<Ran> =>
  checkItem(credentialSource(secrets, m.password, { mailbox: m.user }), "login", "mail");

// Before himalaya is started for these mailboxes: the manager answers, and each item is its
// mailbox's own.
export async function ensureMailboxes(secrets: Secrets, mailboxes: readonly MailboxLogin[]): Promise<void> {
  await ensureSignedIn(secrets);
  await Promise.all(mailboxes.map((m) => mailboxItem(secrets, m)));
}

// Before several readers start at once (himalaya per mailbox): one cheap call finds a manager
// that will not answer, so the user reads one reason, not one per mailbox. A token's session
// that has ended is signed in here.
export async function ensureSignedIn(secrets: Secrets): Promise<void> {
  const { manager, token } = secrets;

  // 1Password unlocks through its app. `vault list` asks the app (its Touch ID prompt); `whoami`
  // may say "not signed in" to a new terminal session even with the app unlocked (unverified
  // live: op is not installed here).
  if (manager === "1password") {
    if (!Bun.which(OP_CLI)) {
      throw new CredentialError(`${OP_CLI} is not installed (the profile's manager is 1Password): install the 1Password CLI`);
    }

    const listing = [OP_CLI, "vault", "list", "--format", "json"];
    const probe = await (token ? underToken(token, listing) : run(listing));
    if (probe.code !== 0) {
      throw new CredentialError(
        token
          ? `1Password took no sign-in with the service account's token (expired, revoked, or no network): ${OP_TOKEN_HELP}`
          : "1Password is not signed in: unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again",
      );
    }

    return;
  }

  if (!Bun.which(PASS_CLI)) {
    throw new CredentialError(`${PASS_CLI} is not installed (the profile's manager is Proton Pass)`);
  }

  const listed = token ? await inTokenSession(token, VAULT_LIST) : await run(VAULT_LIST);
  if (listed.code === 0) {
    return;
  }

  if (!token && PASS_LOCKED.test(listed.err)) {
    throw new CredentialError(`Proton Pass is locked: ${PASS_UNLOCK}`);
  }

  throw new CredentialError(`could not reach Proton Pass: ${firstLine(listed.err) || `pass-cli exited ${listed.code}`}`);
}
