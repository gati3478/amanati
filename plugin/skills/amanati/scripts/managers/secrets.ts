// secrets.ts — the one place a secret is read: asks the profile's password manager (managers.ts),
// in the access token's session when the profile names one, and hands out nothing of an item that
// does not say it is that use's own. Whatever the manager printed stays out of every message; the
// manager's module decides what it means.

import {
  CredentialError,
  type Field,
  type Located,
  type Purpose,
  type Ran,
  type Secrets,
  type Source,
  type Use,
  useProblem,
} from "./credentials.ts";
import { PROVIDERS } from "./managers.ts";

export type { Purpose } from "./credentials.ts";

const TOTP_FIELD = "totp" satisfies Field;
const ONE_TIME_CODE = /^\d{6,8}$/;

const providerOf = (source: Source) => PROVIDERS[source.secrets.manager];

// The item `ref` names, for `use`, once the reference is in the manager's form.
export function credentialSource(secrets: Secrets, ref: string, use: Use): Source {
  const provider = PROVIDERS[secrets.manager];
  const problem = provider.refProblem(ref, "the item reference");
  if (problem) {
    throw new CredentialError(problem);
  }

  return { secrets, ref, use, name: `${provider.name} ${ref}` };
}

// Why a command that failed gave nothing. No message carries stdout: it holds the secret, and for
// a one-time code the seed beside it.
export function refuse(source: Source, field: Field, ran: Ran, hint = ""): never {
  const provider = providerOf(source);
  const failure = provider.classify(ran.err, Boolean(source.secrets.token));
  if (failure?.state === "signed-out") {
    throw new CredentialError(`${provider.name} is signed out: ${failure.fix}`, failure.state);
  }

  if (failure?.state === "rate-limited") {
    throw new CredentialError(`${provider.name} is rate-limited: ${failure.fix}`, failure.state);
  }

  if (failure) {
    throw new CredentialError(`${source.name} is locked: ${failure.fix}`, failure.state);
  }

  throw new CredentialError(`could not read the ${field} from ${source.name}: ${ran.err.trim().split("\n")[0]}${hint}`);
}

// Which vaults a token reads, after a read in its session failed for no state of the manager's:
// pass-cli says only "No item found with title" of an item in a vault the token does not read
// (seen 13-12-2026). Nothing when the listing fails too.
async function readsUnderToken(source: Source, ran: Ran): Promise<string> {
  const provider = providerOf(source);
  const token = source.secrets.token;
  if (!token || !provider.tokenVaults || provider.classify(ran.err, true)) {
    return "";
  }

  const vaults = (await provider.tokenVaults(token)).map((v) => `"${v}"`);
  if (vaults.length > 1) {
    return `; the token reads the vaults ${vaults.slice(0, -1).join(", ")} and ${vaults.at(-1)}: the item must sit in one of them`;
  }

  return vaults.length ? `; the token reads the vault ${vaults[0]} alone: the item must sit there` : "";
}

// The secret out of a finished command, or why there is none.
export function secretFrom(source: Source, field: Field, ran: Ran): string {
  if (ran.code !== 0) {
    refuse(source, field, ran);
  }

  const secret = providerOf(source).value(field, ran.out);
  if (!secret) {
    throw new CredentialError(`${source.name} has no ${field}`);
  }

  if (field === TOTP_FIELD && !ONE_TIME_CODE.test(secret)) {
    throw new CredentialError(`${source.name} did not return a one-time code of 6 to 8 digits`);
  }

  return secret;
}

// Each item read whole once a run, kept only when it answered: what proves whose it is and, where
// the whole read carries them, its login and password too.
const items = new Map<string, Promise<Ran>>();

function itemOf(source: Source, purpose: Purpose): Promise<Ran> {
  const key = JSON.stringify([source.secrets.manager, source.ref]);
  const kept = items.get(key);
  if (kept) {
    return kept;
  }

  const reading = providerOf(source).readItem(source.secrets, source.ref, purpose);
  items.set(key, reading);
  const drop = (): boolean => items.delete(key);
  reading.then((ran) => ran.code !== 0 && drop(), drop);

  return reading;
}

// The item as read, a read that fails said, beside why it is not the source's use's own (null when
// it is). `field` names what was wanted, for a read that fails; `purpose` is the reason a token's
// session logs with the read.
async function itemFor(source: Source, field: Field, purpose: Purpose): Promise<{ ran: Ran; problem: string | null }> {
  const provider = providerOf(source);
  if (!Bun.which(provider.cli)) {
    throw new CredentialError(`${provider.cli} is not installed (credentials from ${source.name})`);
  }

  const ran = await itemOf(source, purpose);
  if (ran.code !== 0) {
    refuse(source, field, ran, await readsUnderToken(source, ran));
  }

  return { ran, problem: useProblem(source, provider.identity(ran.out)) };
}

// The item as read, once it says it is the source's use's own: a site's login by its address, a
// mailbox's by its email or user name. Otherwise nothing of it goes anywhere: on 25-11-2026 four
// logins named at the wrong questions were sent to the wrong sites as sign-ins.
export async function checkItem(source: Source, field: Field, purpose: Purpose): Promise<Ran> {
  const { ran, problem } = await itemFor(source, field, purpose);
  if (problem) {
    throw new CredentialError(problem);
  }

  return ran;
}

export async function readSecret(source: Source, field: Field, purpose: Purpose): Promise<string> {
  const item = await checkItem(source, field, purpose);

  return secretFrom(source, field, await providerOf(source).field(source.secrets, source.ref, field, purpose, item));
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

// Of the items `refs`, those that are the login `user`'s, as the guard reads them, in order: one
// that is another mailbox's (two Gmail mailboxes' app passwords share an address) is left out unsaid.
export async function mailboxLogins(secrets: Secrets, user: string, refs: readonly string[]): Promise<string[]> {
  const own = await Promise.all(
    refs.map(async (ref) => (await itemFor(credentialSource(secrets, ref, { mailbox: user }), "login", "mail")).problem === null),
  );
  return refs.filter((_, i) => own[i]);
}

// The logins the session reads whose address is at one of `sites`, as references in the manager's
// form. A manager that will not answer is said once, before any listing; `purpose` is what the
// login is looked for, which a token's session logs.
export async function findLogins(secrets: Secrets, sites: readonly string[], purpose: Purpose): Promise<Located[]> {
  await ensureSignedIn(secrets);

  return PROVIDERS[secrets.manager].findLogins(secrets, sites, purpose);
}

// Whether `ref` names more than one item of its vault, so neither. One that is no reference is the
// profile's reader's to refuse.
export async function isShared(secrets: Secrets, ref: string): Promise<boolean> {
  const provider = PROVIDERS[secrets.manager];
  if (!provider.isShared || provider.refProblem(ref, "") !== null) {
    return false;
  }

  await ensureSignedIn(secrets);
  return provider.isShared(secrets, ref);
}

// Before several readers start at once (himalaya per mailbox): one cheap call finds a manager
// that will not answer, so the user reads one reason, not one per mailbox. A token's session
// that has ended is signed in here.
export async function ensureSignedIn(secrets: Secrets): Promise<void> {
  const problem = await PROVIDERS[secrets.manager].health(secrets);
  if (problem) {
    throw new CredentialError(problem);
  }
}
