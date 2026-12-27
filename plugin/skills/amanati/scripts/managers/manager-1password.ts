// manager-1password.ts — 1Password, read through `op`. A reference is op://<vault>/<item>.
// `op item get` prints the item whole in one read: whose it is, its login and its password; a
// one-time code is a second call, asked for by type (`--otp`), so a field's label never matters.
// Read through the user's own session, which unlocks through the 1Password app (and names
// `secrets.account` where the user has two), or, with `secrets.token_command` in the profile,
// under a service account's token: it keeps no session, and every op call runs under it.
// Setup's writes (D19) run in the user's own session: a vault made, logins moved into it.
//
// Seen in a trial account (op 2.42.0, a Linux container, 13-12-2026): the item's shape, the flags,
// the reads under a session signed in by hand and under a token, and their refusals; the 1Password
// app's unlock is not (no app there). A service account is allowed so many reads an hour, and a
// call that names an item or a vault costs three of them (its reference): hence one read of the
// item, not one a field.

import {
  CredentialError,
  type Field,
  firstLine,
  hostOf,
  type Identity,
  isTwice,
  locate,
  type Located,
  namedIn,
  type Ran,
  refuseMoves,
  type Secrets,
  type SecretsProvider,
  text,
  type Token,
  tokenFrom,
} from "./credentials.ts";
import { run } from "../core/proc.ts";

const OP_CLI = "op";
const NAME = "1Password";
const REF_FORM = "op://<vault>/<item>";
export const OP_TOKEN_ENV = "OP_SERVICE_ACCOUNT_TOKEN";
const OP_TOKEN_HELP = "replace the token secrets.token_command prints";
const OP_REF = /^op:\/\/[^/]+\/[^/]+$/;
// stderr that means "unlock or sign in first", not a wrong item.
export const OP_LOCKED = /not signed in|sign in|authorization|locked/i;
const OP_UNLOCK = "unlock the 1Password app (or `op signin`) and retry";
// op 2.42.0 with no session, and with no account added (seen 13-12-2026); 2.44.0 with the app's CLI
// integration off (22-12-2026).
const OP_SIGNED_OUT = /not currently signed in|no accounts configured/i;
const OP_SIGN_IN = "unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again";
// op 2.42.0 refusing a token it cannot decode, and an expired one (seen 13-12-2026). Not every
// failure under a token: one with no network is not the token's.
const OP_TOKEN_REFUSED = /DecodeSACredentials|\(403\) \(Forbidden\)/;

const TOTP_FIELD = "totp" satisfies Field;
// 1Password's words for a service account past its reads (its rate-limits page): "(429) Too Many Requests".
const OP_LIMITED = /\(429\)|too many requests/i;
const OP_WAIT = "it allows a service account so many reads an hour; wait, then run this again";

// A ref here has passed refProblem, at the profile's load and again in secrets.ts: two parts.
const select = (ref: string): string[] => {
  const [vault, item] = ref.slice("op://".length).split("/");
  return [OP_CLI, "item", "get", item!, "--vault", vault!];
};
// The user's account, where they have more than one; a service account's token is one account's.
const account = (secrets: Secrets): string[] => (secrets.account && !secrets.token ? ["--account", secrets.account] : []);

// The command that prints the item whole, its password not hidden, and the one that prints `field`:
// the whole read itself but for a one-time code.
export const itemCommand = (ref: string): string[] => [...select(ref), "--format", "json", "--reveal"];
export const fieldCommand = (ref: string, field: Field): string[] => (field === TOTP_FIELD ? [...select(ref), "--otp"] : itemCommand(ref));

// `op item get --format json`: {"urls": [{"href": an address}], "fields": [{"id": "username",
// "purpose": "USERNAME", "value": …}, {"id": "password", "purpose": "PASSWORD", "value": …}, …]}.
type OpItem = { urls?: { href?: unknown }[]; fields?: { id?: unknown; purpose?: unknown; value?: unknown }[] };
function opItem(stdout: string): OpItem {
  try {
    const item = JSON.parse(stdout) as OpItem | null;
    return item && typeof item === "object" ? item : {};
  } catch {
    return {};
  }
}

const OP_FIELD: Record<Exclude<Field, "totp">, { id: string; purpose: string }> = {
  login: { id: "username", purpose: "USERNAME" },
  password: { id: "password", purpose: "PASSWORD" },
};
const fieldsOf = (item: OpItem, field: Exclude<Field, "totp">): string[] =>
  (Array.isArray(item.fields) ? item.fields : [])
    .filter((f) => f.id === OP_FIELD[field].id || f.purpose === OP_FIELD[field].purpose)
    .map((f) => text(f.value))
    .filter(Boolean);

const hostsOf = (urls: OpItem["urls"]): string[] => (Array.isArray(urls) ? urls : []).flatMap((u) => hostOf(text(u.href)));

function opIdentity(stdout: string): Identity {
  const item = opItem(stdout);
  return { hosts: hostsOf(item.urls), logins: fieldsOf(item, "login") };
}

// A 1Password service account keeps no session: each op call runs under the token, printed once a run.
let serviceToken: Promise<string> | null = null;
const underToken = async (token: Token, argv: string[]): Promise<Ran> =>
  run(argv, { env: { [OP_TOKEN_ENV]: await (serviceToken ??= run(token.command).then(tokenFrom)) } });

const exec = (secrets: Secrets, argv: string[]): Promise<Ran> =>
  secrets.token ? underToken(secrets.token, argv) : run([...argv, ...account(secrets)]);

// `op item list --format json` (op 2.42.0, 14-12-2026): [{"id", "title", "vault": {"id", "name"},
// "category": "LOGIN", "urls": [{"primary", "href"}], …}], no secret in it. A service account names
// the vault in each such call where it reads more than one (1Password's docs), so under a token the
// vaults are listed first, then each vault's items.
const ITEM_LIST = [OP_CLI, "item", "list", "--format", "json"];
const LOGIN = "LOGIN";
const VAULT_LIST = [OP_CLI, "vault", "list", "--format", "json"];
type OpListed = { id?: unknown; title?: unknown; category?: unknown; vault?: { name?: unknown } | null; urls?: OpItem["urls"] };

// What a listing printed, or why there is nothing: nothing of stdout is quoted.
function listed<T extends object>(ran: Ran, what: string): T[] {
  let found: unknown;
  try {
    found = ran.code === 0 ? JSON.parse(ran.out) : null;
  } catch {
    found = null;
  }

  if (!Array.isArray(found)) {
    throw new CredentialError(`${NAME} did not list ${what}: ${firstLine(ran.err) || "its answer was not a list"}`);
  }

  return found.filter((i): i is T => typeof i === "object" && i !== null);
}

// Every item of `vault`, whatever its kind: a reference names an item by its title alone.
const itemsIn = async (secrets: Secrets, vault: string): Promise<OpListed[]> =>
  listed<OpListed>(await exec(secrets, [...ITEM_LIST, "--vault", vault]), `the items in "${vault}"`);

// Every item the session reads, each with its vault.
async function allItems(secrets: Secrets): Promise<OpListed[]> {
  if (!secrets.token) {
    return listed<OpListed>(await exec(secrets, ITEM_LIST), "the items");
  }

  // `vault list` prints [{"id", "name", …}].
  const vaults = listed<{ name?: unknown }>(await exec(secrets, VAULT_LIST), "its vaults").flatMap((v) =>
    typeof v.name === "string" ? [v.name] : [],
  );
  return (await Promise.all(vaults.map((v) => itemsIn(secrets, v)))).flat();
}

// Only a login is at a site.
async function findLogins(secrets: Secrets, sites: readonly string[]): Promise<Located[]> {
  const held = (await allItems(secrets)).flatMap((i) =>
    typeof i.title === "string" && typeof i.vault?.name === "string"
      ? [{ ref: refOf(i.vault.name, i.title), hosts: i.category === LOGIN ? hostsOf(i.urls) : [] }]
      : [],
  );
  return locate([held], sites);
}

// --- setup's writes, in the user's own session (D19) ----------------------------------------------

const refOf = (vault: string, title: string): string => `op://${vault}/${title}`;
const parts = (ref: string): [vault: string, title: string] => {
  const [vault, title] = ref.slice("op://".length).split("/");
  return [vault!, title!];
};
const refIn = (ref: string, vault: string): string => (namedIn([vault], parts(ref)[0]) ? ref : refOf(vault, parts(ref)[1]));
const namesOf = (vaults: { name?: unknown }[]): string[] => vaults.flatMap((v) => (typeof v.name === "string" ? [v.name] : []));

// The vaults the user's own session lists; one that will not answer is said with what to do.
async function ownVaults(secrets: Secrets): Promise<string[]> {
  const ran = await exec(secrets, VAULT_LIST);
  if (ran.code !== 0 && OP_SIGNED_OUT.test(ran.err)) {
    throw new CredentialError(`your own ${NAME} session is not signed in: ${OP_SIGN_IN}`, "signed-out");
  }

  if (ran.code !== 0 && OP_LOCKED.test(ran.err)) {
    throw new CredentialError(`your own ${NAME} session is locked: ${OP_UNLOCK}`, "locked");
  }

  return namesOf(listed<{ name?: unknown }>(ran, "its vaults"));
}

const titlesOf = (items: readonly OpListed[]): string[] => items.flatMap((i) => (typeof i.title === "string" ? [i.title] : []));

async function isShared(secrets: Secrets, ref: string): Promise<boolean> {
  const [vault, title] = parts(ref);
  return Boolean(namedIn(await ownVaults(secrets), vault)) && isTwice(titlesOf(await itemsIn(secrets, vault)), title);
}

// D19: each login of `refs` moved into `vault`, made where absent; every title checked first, so a
// clash moves nothing. A reference names an item by its title whatever its kind, so any item of
// that title in `vault` clashes. `item move` keeps the password and gives the login a new id
// (seen 14-12-2026, op 2.42.0): its reference by title holds, and one by id is refused.
async function moveLogins(secrets: Secrets, refs: readonly string[], vault: string, moved: (ref: string) => void): Promise<void> {
  const own = await ownVaults(secrets);
  const items = new Map<string, OpListed[]>();
  for (const v of new Set([vault, ...refs.map((r) => parts(r)[0])])) {
    items.set(v, namedIn(own, v) ? await itemsIn(secrets, v) : []);
  }

  const byId = refs.find((ref) => items.get(parts(ref)[0])!.some((i) => i.id === parts(ref)[1]));
  if (byId !== undefined) {
    throw new CredentialError(`"${byId}" names its login by an id, which a move changes: name it by its title there, then run this again`);
  }

  const titles = new Map([...items].map(([v, held]) => [v, titlesOf(held)]));
  refuseMoves(refs, vault, { name: NAME, item: "an item", parts, refOf, own, titles });
  if (!namedIn(own, vault)) {
    const made = await exec(secrets, [OP_CLI, "vault", "create", vault]);
    if (made.code !== 0) {
      throw new CredentialError(`${NAME} made no vault "${vault}": ${firstLine(made.err) || `${OP_CLI} exited ${made.code}`}`);
    }
  }

  for (const ref of refs) {
    const [from, title] = parts(ref);
    const move = [OP_CLI, "item", "move", title, "--current-vault", from, "--destination-vault", vault];
    const ran = await exec(secrets, move);
    if (ran.code !== 0) {
      throw new CredentialError(`${NAME} did not move "${ref}" into "${vault}": ${firstLine(ran.err) || `${OP_CLI} exited ${ran.code}`}`);
    }

    moved(ref);
  }
}

export const ONE_PASSWORD: SecretsProvider = {
  id: "1password",
  name: NAME,
  cli: OP_CLI,
  // Unseen: the macOS bundle from the maker's name, the Linux binary from memory.
  app: { darwin: "1Password.app", linux: "1password" },
  refForm: REF_FORM,
  accounts: true,

  refProblem: (ref, where) => (OP_REF.test(ref) ? null : `${where} must be ${REF_FORM} without the field, got ${ref}`),

  readItem: (secrets, ref) => exec(secrets, itemCommand(ref)),

  identity: opIdentity,

  // The whole read carries the login and the password; a one-time code is a call of its own.
  field: async (secrets, ref, field, _purpose, item) => (field === TOTP_FIELD ? exec(secrets, fieldCommand(ref, field)) : item),

  value: (field, out) => (field === TOTP_FIELD ? out.trim() : (fieldsOf(opItem(out), field)[0] ?? "")),

  findLogins,
  isShared,

  classify: (err, token) => {
    if (OP_LIMITED.test(err)) {
      return { state: "rate-limited", fix: OP_WAIT };
    }

    if (token) {
      return OP_TOKEN_REFUSED.test(err) || OP_LOCKED.test(err) ? { state: "locked", fix: OP_TOKEN_HELP } : null;
    }

    if (OP_SIGNED_OUT.test(err)) {
      return { state: "signed-out", fix: OP_SIGN_IN };
    }

    return OP_LOCKED.test(err) ? { state: "locked", fix: OP_UNLOCK } : null;
  },

  // 1Password unlocks through its app. `vault list` asks the app (its Touch ID prompt); `whoami`
  // says "account is not signed in" while the app answers it (op 2.44.0, seen 22-12-2026).
  health: async (secrets) => {
    if (!Bun.which(OP_CLI)) {
      return `${OP_CLI} is not installed (the profile's manager is ${NAME}): install the 1Password CLI`;
    }

    const probe = await exec(secrets, [OP_CLI, "vault", "list", "--format", "json"]);
    if (probe.code === 0) {
      return null;
    }

    if (OP_LIMITED.test(probe.err)) {
      return `${NAME} is rate-limited: ${OP_WAIT}`;
    }

    return secrets.token
      ? `${NAME} took no sign-in with the service account's token (expired, revoked, or no network): ${OP_TOKEN_HELP}`
      : `${NAME} is not signed in: ${OP_SIGN_IN}`;
  },

  ownAnswers: "its app answers",
  // A service account's token is made in 1Password, not by setup.
  renewHelp:
    "make the service account a new token and put it where secrets.token_command reads it, then record its day: `setup.ts add secrets --expires <day>`",
  tokenByHand: "the service account's token",
  ownVaults,
  refIn,
  moveLogins,
  tokenQuestion: () => ({
    ask: "Give the scripts a service account's token of their own?",
    why: "It reads only the vaults that account is given: every login must sit in one.",
    yes: "they work without your own 1Password session",
    no: "they read through your own session, while it is signed in",
  }),
};
