// vault-setup.ts — Proton Pass's writes and the keyring's, for setup: a vault, an
// agent and its token, and the logins moved into that vault (D19). Each runs in the user's own Proton Pass session, since a
// token is a viewer; a locked one stops here with how to unlock it, and nothing works around it.
// A token goes from pass-cli's output to the keyring's standard input and is never printed.

import {
  type AgentListing,
  CredentialError,
  isTwice,
  type Keyring,
  namedIn,
  refuseMoves,
  type Secrets,
  type SecretsProvider,
  type Token,
} from "./credentials.ts";
import {
  AGENT_LIST,
  agentIn,
  agentMake,
  PASS_CLI,
  PASS_LOCKED,
  TOKEN_LIFE_YEARS,
  tokenEnv,
  tokenIn,
  VAULT_LIST,
  vaultCreate,
  vaultNames,
} from "./manager-proton-pass.ts";
import { ISO_DAY_LENGTH } from "../core/calendar.ts";
import { run } from "../core/proc.ts";

const UNLOCK = "run `pass-cli session unlock` in a terminal, then run this again";
const firstLine = (text: string): string => text.trim().split("\n")[0]!;

// The vaults the user's own session lists; a session that will not answer is said with what to do.
export async function ownVaults(): Promise<string[]> {
  const listed = await run(VAULT_LIST);
  if (listed.code === 0) {
    return vaultNames(listed.out);
  }

  throw new CredentialError(
    PASS_LOCKED.test(listed.err)
      ? `your own Proton Pass session is locked: ${UNLOCK}`
      : `your own Proton Pass session does not answer (${firstLine(listed.err) || `${PASS_CLI} exited ${listed.code}`}): unlock it or run \`pass-cli login\` in a terminal, then run this again`,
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

// `vault`, made where the user's own session lists none of that name.
async function ensureVault(vault: string): Promise<void> {
  if ((await ownVaults()).includes(vault)) {
    return;
  }

  const created = await run(vaultCreate(vault));
  if (created.code !== 0) {
    throw new CredentialError(`Proton Pass made no vault "${vault}": ${firstLine(created.err)}`);
  }
}

// A reference's vault and title: `<vault>/<title>`, split at its first slash.
const parts = (ref: string): [vault: string, title: string] => {
  const at = ref.indexOf("/");
  return [ref.slice(0, at), ref.slice(at + 1)];
};
const refOf = (vault: string, title: string): string => `${vault}/${title}`;
const refIn = (ref: string, vault: string): string => refOf(vault, parts(ref)[1]);

const tokenVaults = async (token: Token): Promise<string[]> => vaultNames((await run(VAULT_LIST, { env: tokenEnv(token) })).out);

async function isShared({ token }: Secrets, ref: string): Promise<boolean> {
  const [named, title] = parts(ref);
  const vault = namedIn(token ? await tokenVaults(token) : await ownVaults(), named);
  return vault !== undefined && isTwice(await loginTitles(vault, token ? tokenEnv(token) : {}), title);
}

// D19: each login of `refs` moved into `vault`, made where absent; every title checked first, so a
// clash moves nothing. `item move` keeps the login whole (seen 14-12-2026, pass-cli 2.8.1).
export async function moveLogins(refs: readonly string[], vault: string, moved: (ref: string) => void): Promise<void> {
  const own = await ownVaults();
  const titles = new Map<string, string[]>();
  for (const v of new Set([vault, ...refs.map((r) => parts(r)[0])])) {
    titles.set(v, own.includes(v) ? await loginTitles(v, {}) : []);
  }

  refuseMoves(refs, vault, { name: "Proton Pass", item: "a login", parts, refOf, own, titles });
  await ensureVault(vault);
  for (const ref of refs) {
    const [from, title] = parts(ref);
    const move = [PASS_CLI, "item", "move", "--from-vault-name", from, "--item-title", title, "--to-vault-name", vault];
    const ran = await run(move);
    if (ran.code !== 0) {
      throw new CredentialError(
        `Proton Pass did not move "${ref}" into "${vault}": ${firstLine(ran.err) || `${PASS_CLI} exited ${ran.code}`}`,
      );
    }

    moved(ref);
  }
}

// A token for `agent` on `vault`, kept in `keyring`: the vault made when absent and the agent made,
// or the agent renewed when `renew` says so, which makes no vault: an agent has one already. Read back from the keyring before it counts. Returns the day it ends.
export async function makeToken(agent: string, vault: string, keyring: Keyring, renew: boolean, now: number = Date.now()): Promise<string> {
  if (!renew) {
    await ensureVault(vault);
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
    // The keyring's own word on the store, else on the read back.
    const said = [stored, back].map((ran) => (ran.code === 0 ? null : keyring.fault(ran))).find((fault) => fault !== null);
    const why = said ?? (firstLine(stored.err) || `${keyring.store[0]} exited ${stored.code}`);
    throw new CredentialError(
      `the keyring did not keep the token (${why.replaceAll(token, "<token>")}): the agent ${agent} now has a token nothing holds; run this again and it is renewed`,
    );
  }

  return (await agentListed(agent)).expires ?? lifeFrom(now);
}

// Setup's abilities in Proton Pass, for its provider (managers.ts). A token's listing reads no item.
export const PROTON_PASS_WRITES: Pick<
  SecretsProvider,
  "mint" | "agentOf" | "ownVaults" | "tokenVaults" | "listLogins" | "isShared" | "refIn" | "moveLogins"
> = {
  mint: (agent, vault, keyring, renew) => makeToken(agent, vault, keyring, renew),
  agentOf: agentListed,
  ownVaults,
  tokenVaults,
  listLogins: (vault, token) => loginTitles(vault, tokenEnv(token)),
  isShared,
  refIn,
  // Proton Pass's own session is one account's: the profile's secrets name none.
  moveLogins: (_secrets, refs, vault, moved) => moveLogins(refs, vault, moved),
};
