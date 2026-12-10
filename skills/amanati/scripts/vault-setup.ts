// vault-setup.ts — the only writes to a password manager or a keyring, for setup: a vault, an
// agent and its token, a stored login. Each runs in the user's own Proton Pass session, since a
// token is a viewer; a locked one stops here with how to unlock it, and nothing works around it.
// A token goes from pass-cli's output to the keyring's standard input and is never printed.

import { type AgentListing, CredentialError, type Keyring, type Own, type SecretsProvider, type Token } from "./credentials.ts";
import {
  AGENT_LIST,
  agentIn,
  agentMake,
  loginCreate,
  loginTemplate,
  PASS_CLI,
  PASS_LOCKED,
  TOKEN_LIFE_YEARS,
  tokenEnv,
  tokenIn,
  VAULT_LIST,
  vaultCreate,
  vaultNames,
} from "./manager-proton-pass.ts";
import { ISO_DAY_LENGTH } from "./calendar.ts";
import { run } from "./proc.ts";

const UNLOCK = "run `pass-cli session unlock` in a terminal, then run setup again";
const firstLine = (text: string): string => text.trim().split("\n")[0];

// The vaults the user's own session lists; a session that will not answer is said with what to do.
export async function ownVaults(): Promise<string[]> {
  const listed = await run(VAULT_LIST);
  if (listed.code === 0) {
    return vaultNames(listed.out);
  }

  throw new CredentialError(
    PASS_LOCKED.test(listed.err)
      ? `your own Proton Pass session is locked: ${UNLOCK}`
      : `your own Proton Pass session does not answer (${firstLine(listed.err) || `${PASS_CLI} exited ${listed.code}`}): unlock it or run \`pass-cli login\` in a terminal, then run setup again`,
  );
}

// The titles of the logins in `vault`, as the session of `env` lists them: a listing reads no item.
export async function loginTitles(vault: string, env: Record<string, string>): Promise<string[]> {
  const listed = await run([PASS_CLI, "item", "list", vault, "--filter-type", "login", "--filter-state", "active", "--output", "json"], {
    env,
  });
  let items: { title?: unknown }[] | undefined;
  try {
    items = listed.code === 0 ? (JSON.parse(listed.out) as { items?: { title?: unknown }[] }).items : undefined;
  } catch {
    items = undefined;
  }

  if (!Array.isArray(items)) {
    throw new CredentialError(`Proton Pass did not list the logins in "${vault}": ${firstLine(listed.err) || "its answer was not a list"}`);
  }

  return items.flatMap((i) => (typeof i.title === "string" ? [i.title] : [])).sort((a, b) => a.localeCompare(b));
}

// The same calendar day, `TOKEN_LIFE_YEARS` on: what a token's day is when the listing gives none.
const lifeFrom = (now: number): string => {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear() + TOKEN_LIFE_YEARS, d.getUTCMonth(), d.getUTCDate())).toISOString().slice(0, ISO_DAY_LENGTH);
};

// An agent of the own session's, as its listing shows it.
export async function agentListed(agent: string): Promise<AgentListing> {
  const listing = await run(AGENT_LIST);
  if (listing.code !== 0) {
    throw new CredentialError(`Proton Pass did not list its agents: ${firstLine(listing.err)}`);
  }

  return agentIn(listing.out, agent);
}

// A token for `agent` on `vault`, kept in `keyring`: the vault made when absent, the agent made, or
// renewed when `renew` says so. Read back from the keyring before it counts. Returns the day it ends.
export async function makeToken(agent: string, vault: string, keyring: Keyring, renew: boolean, now: number = Date.now()): Promise<string> {
  if (!(await ownVaults()).includes(vault)) {
    const created = await run(vaultCreate(vault));
    if (created.code !== 0) {
      throw new CredentialError(`Proton Pass made no vault "${vault}": ${firstLine(created.err)}`);
    }
  }

  const made = await run(agentMake(agent, vault, renew));
  const token = tokenIn(made.out);
  if (made.code !== 0 || !token) {
    // Standard output is never quoted: it may hold the token.
    throw new CredentialError(
      `Proton Pass gave no token for the agent ${agent}: ${firstLine(made.err).replaceAll(token || "\0", "<token>") || `${PASS_CLI} exited ${made.code}`}`,
    );
  }

  const stored = await run(keyring.store, { stdin: keyring.stdin(token) });
  const back = await run(keyring.read);
  if (stored.code !== 0 || back.out.trim() !== token) {
    throw new CredentialError(
      `the keyring did not keep the token (${keyring.store[0]} exited ${stored.code}): the agent ${agent} now has a token nothing holds; run setup again and it is renewed`,
    );
  }

  return (await agentListed(agent)).expires ?? lifeFrom(now);
}

// A login item of the user's own, saying whose it is: the password goes in on standard input.
export async function storeLogin(vault: string, title: string, email: string, password: string, own: Own): Promise<void> {
  const made = await run(loginCreate(vault), { stdin: loginTemplate(title, email, password, own) });
  if (made.code !== 0) {
    throw new CredentialError(
      `Proton Pass stored no login "${title}" in ${vault}: ${firstLine(made.err).replaceAll(password, "<password>")}`,
    );
  }
}

// Setup's abilities in Proton Pass, for its provider (managers.ts). A token's listing reads no item.
export const PROTON_PASS_WRITES: Pick<SecretsProvider, "mint" | "agentOf" | "ownVaults" | "tokenReads" | "listLogins" | "storeLogin"> = {
  mint: (agent, vault, keyring, renew) => makeToken(agent, vault, keyring, renew),
  agentOf: agentListed,
  ownVaults,
  tokenReads: async (token: Token, vault: string) => vaultNames((await run(VAULT_LIST, { env: tokenEnv(token) })).out).includes(vault),
  listLogins: (vault, token) => loginTitles(vault, tokenEnv(token)),
  storeLogin,
};
