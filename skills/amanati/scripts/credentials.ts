// credentials.ts — how a secret is read from the profile's password manager. A reference is in
// the manager's form:
//   1password     op://<vault>/<item>          `op read`, fields username, password and
//                                              `one-time password`; `op item get` for whose it is
//   proton-pass   <vault>/<item title>         `pass-cli item view`, the whole item in one read:
//                                              login, password and its addresses; `item totp`
//                                              for a one-time code
// Before a login or password is handed out, the item must say it is that use's own (`useProblem`).
// Proton Pass is read through the user's own session, or, with `secrets.token_command` in the
// profile, through a session of the scripts' own, signed in with an access token (an "agent":
// one vault, read-only, every read logged with its reason).
// Pure: it builds the command lines and reads what they printed; secrets.ts runs them.

import { ParcelError } from "./errors.ts";

export type Field = "login" | "password" | "totp";

export type Manager = "proton-pass" | "1password";
export const MANAGERS: readonly Manager[] = ["proton-pass", "1password"];

export const PASS_CLI = "pass-cli";

// Why a script wants a credential, from a fixed list: a token session logs the reason with every
// read, and the user reads that log.
export type Purpose = "boxette" | "camex" | "usa2georgia" | "amazon" | "mail";
export const REASON: Record<Purpose, string> = {
  boxette: "amanati: sign in to Boxette",
  camex: "amanati: sign in to Camex",
  usa2georgia: "amanati: sign in to USA2Georgia",
  amazon: "amanati: sign in to Amazon to read an order",
  mail: "amanati: read a mailbox for order mail",
};

// A token of the scripts' own: `command` prints it. A Proton Pass access token signs in to a session
// the scripts keep in `sessionDir`, apart from the user's own; a 1Password service account's has no
// session, and every `op` call runs under it.
export type Token = { command: string[]; sessionDir: string };

// The profile's [secrets] table.
export type Secrets = { manager: Manager; token: Token | null };

export const TOKEN_ENV = "PROTON_PASS_PERSONAL_ACCESS_TOKEN";
export const OP_TOKEN_ENV = "OP_SERVICE_ACCOUNT_TOKEN";
const SESSION_ENV = "PROTON_PASS_SESSION_DIR";
const REASON_ENV = "PROTON_PASS_AGENT_REASON";

// What a pass-cli call in the token's session runs under. An item read there fails without a
// reason: `item view`, and `item totp` too, which Proton's list of such commands leaves out
// (seen 25-11-2026, pass-cli 2.7.1). A listing needs none.
export function tokenEnv(token: Token, purpose?: Purpose): Record<string, string> {
  return { [SESSION_ENV]: token.sessionDir, ...(purpose ? { [REASON_ENV]: REASON[purpose] } : {}) };
}

export const OP_TOKEN_HELP = "replace the token secrets.token_command prints (reference/credentials.md)";
const OP_REF = /^op:\/\/[^/]+\/[^/]+$/;

// Why `ref` is not an item reference in `manager`'s form, or null when it is. `where` names it.
export function refProblem(manager: Manager, ref: string, where: string): string | null {
  if (manager === "1password") {
    return OP_REF.test(ref) ? null : `${where} must be op://<vault>/<item> without the field, got ${ref}`;
  }

  const slash = ref.indexOf("/");
  return slash > 0 && slash < ref.length - 1 ? null : `${where} must be <vault>/<item title>, got ${ref}`;
}

// Proton Pass splits at the first slash: the title may hold more ("Shared/Boxette / main").
const passSelect = (ref: string): string[] => {
  const slash = ref.indexOf("/");
  return ["--vault-name", ref.slice(0, slash), "--item-title", ref.slice(slash + 1)];
};

// The command that prints a mailbox's password, for a client that runs it itself (himalaya). In a
// token's session the command sets its own environment, since nothing of ours starts it.
export function passwordCommand(secrets: Secrets, ref: string): string[] {
  if (secrets.manager === "1password") {
    // Under a service account the shell puts the token in op's environment alone: "$@" is the
    // command that prints it, "$0" what to read, so neither is quoted into the script.
    return secrets.token
      ? ["sh", "-c", `${OP_TOKEN_ENV}="$("$@")" op read "$0"`, `${ref}/password`, ...secrets.token.command]
      : ["op", "read", `${ref}/password`];
  }

  const view = [PASS_CLI, "item", "view", ...passSelect(ref), "--field", "password"];
  return secrets.token ? ["env", ...Object.entries(tokenEnv(secrets.token, "mail")).map(([k, v]) => `${k}=${v}`), ...view] : view;
}

// What a login is for. A site's sign-in takes an item that carries an address of one of `sites`,
// or of a host under one; a mailbox takes an item whose email or user name is the mailbox's login.
export type Use = { sites: readonly string[] } | { mailbox: string };

// What an item says of itself: the hosts of its addresses, and its email and user name.
export type Identity = { hosts: string[]; logins: string[] };

export type Source = {
  manager: Manager;
  token: Token | null;
  name: string;
  use: Use;
  item: string[]; // the command that prints the item whole
  identity: (stdout: string) => Identity; // of what `item` printed
  command: (field: Field) => string[];
  parse: (field: Field, stdout: string) => string;
  lockedHint: RegExp; // stderr that means "unlock or sign in first", not a wrong item
  unlock: string;
};

// A command run to its end: exit code, standard output, standard error.
export type Ran = { code: number; out: string; err: string };

export class CredentialError extends ParcelError {}

const TOTP_FIELD = "totp" satisfies Field;
const ONE_TIME_CODE = /^\d{6,8}$/;

const OP_FIELD: Record<Field, string> = { login: "username", password: "password", totp: "one-time password?attribute=otp" };

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

// A web address's host, without its port (a URL's host name is already lower case); one typed
// without its scheme counts too.
function hostOf(address: string): string[] {
  const url = address.includes("://") ? address : `https://${address}`;
  return address && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? [new URL(url).hostname] : [];
}

// `pass-cli item view --output json`, as seen on 26-11-2026 (pass-cli 2.7.1, eight real items):
// {"item": {"content": {"title", "content": {"Login": {"email", "username", "password",
// "urls": [an address, …], "totp_uri", "passkeys", …}}}}, "attachments"}. Anything else is a
// login of nothing.
type PassLogin = { email?: unknown; username?: unknown; password?: unknown; urls?: unknown };
function passLogin(stdout: string): PassLogin {
  try {
    return (JSON.parse(stdout) as { item?: { content?: { content?: { Login?: PassLogin } } } }).item?.content?.content?.Login ?? {};
  } catch {
    return {};
  }
}

// `op item get --format json`, from 1Password's reference and unseen on a real one:
// {"urls": [{"href": an address}], "fields": [{"id": "username", "value": …}, …]}.
function opIdentity(stdout: string): Identity {
  try {
    const item = JSON.parse(stdout) as { urls?: { href?: unknown }[]; fields?: { id?: unknown; purpose?: unknown; value?: unknown }[] };
    return {
      hosts: (item.urls ?? []).flatMap((u) => hostOf(text(u.href))),
      logins: (item.fields ?? [])
        .filter((f) => f.id === "username" || f.purpose === "USERNAME")
        .map((f) => text(f.value))
        .filter(Boolean),
    };
  } catch {
    return { hosts: [], logins: [] };
  }
}

const under = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

// Why the item is not its use's own, or null when it is. Nothing the item holds is quoted.
export function useProblem(source: Source, said: Identity): string | null {
  const { use, name } = source;
  if ("mailbox" in use) {
    return said.logins.some((l) => l.toLowerCase() === use.mailbox.toLowerCase())
      ? null
      : `${name} is not the login ${use.mailbox}: neither its email nor its user name says so. Check which item the profile names for that mailbox, or set the item's user name to it`;
  }

  const sites = use.sites.join(", ");
  if (!said.hosts.length) {
    return `${name} carries no address, so nothing says it is the login for ${sites}: add the site's address to the item`;
  }

  return said.hosts.some((h) => use.sites.some((s) => under(h, s)))
    ? null
    : `${name} is not the login for ${sites}: its address is another site's. Check which item the profile names there`;
}

// `pass-cli item totp --output json` prints {"totp": "<code>", "totp_uri": "<the seed>"}: only the
// code may leave this function.
function passTotp(stdout: string): string {
  try {
    const code = (JSON.parse(stdout) as { totp?: unknown }).totp;
    return typeof code === "string" ? code : "";
  } catch {
    return "";
  }
}

// pass-cli 2.7 prints both forms for a locked session. Only the user's own session can lock, and
// only the user unlocks it: pass-cli takes the lock code from a terminal alone, which a command
// run through a harness does not have.
export const PASS_LOCKED = /SessionLocked|session is locked/i;
export const PASS_UNLOCK =
  "run `pass-cli session unlock` in a terminal of your own, then retry; a token never locks (reference/credentials.md)";
// pass-cli 2.7.1 once its session has ended (seen 20-11-2026): no unlock helps, only a new sign-in.
const PASS_SIGNED_OUT = /there is no session/i;

export function credentialSource(secrets: Secrets, ref: string, use: Use): Source {
  const { manager, token } = secrets;
  const problem = refProblem(manager, ref, "the item reference");
  if (problem) {
    throw new CredentialError(problem);
  }

  if (manager === "1password") {
    const [vault, item] = ref.slice("op://".length).split("/");
    return {
      manager,
      token,
      name: `1Password ${ref}`,
      use,
      item: ["op", "item", "get", item, "--vault", vault, "--format", "json"],
      identity: opIdentity,
      command: (f) => ["op", "read", `${ref}/${OP_FIELD[f]}`],
      parse: (_f, stdout) => stdout.trim(),
      lockedHint: /not signed in|sign in|authorization|locked/i,
      unlock: token ? OP_TOKEN_HELP : "unlock the 1Password app (or `op signin`) and retry",
    };
  }

  const select = passSelect(ref);
  const item = [PASS_CLI, "item", "view", ...select, "--output", "json"];
  return {
    manager,
    token,
    name: `Proton Pass ${ref}`,
    use,
    item,
    identity: (stdout) => {
      const login = passLogin(stdout);
      return { hosts: texts(login.urls).flatMap(hostOf), logins: [text(login.email), text(login.username)].filter(Boolean) };
    },
    command: (f) => (f === TOTP_FIELD ? [PASS_CLI, "item", "totp", ...select, "--output", "json"] : item),
    parse: (f, stdout) => {
      if (f === TOTP_FIELD) {
        return passTotp(stdout);
      }

      const login = passLogin(stdout);
      return f === "password" ? text(login.password) : text(login.email) || text(login.username);
    },
    lockedHint: PASS_LOCKED,
    unlock: PASS_UNLOCK,
  };
}

// Why a command that failed gave nothing. No message carries stdout: it holds the secret, and for
// a Proton one-time code the seed beside it.
export function refuse(source: Source, field: Field, ran: Ran): never {
  if (source.manager === "proton-pass" && PASS_SIGNED_OUT.test(ran.err)) {
    throw new CredentialError("Proton Pass is signed out: run `pass-cli login` in a terminal, then run this again");
  }

  if (source.lockedHint.test(ran.err)) {
    throw new CredentialError(`${source.name} is locked: ${source.unlock}`);
  }

  throw new CredentialError(`could not read the ${field} from ${source.name}: ${ran.err.trim().split("\n")[0]}`);
}

// The secret out of a finished command, or why there is none.
export function secretFrom(source: Source, field: Field, ran: Ran): string {
  if (ran.code !== 0) {
    refuse(source, field, ran);
  }

  const secret = source.parse(field, ran.out);
  if (!secret) {
    throw new CredentialError(`${source.name} has no ${field}`);
  }

  if (field === TOTP_FIELD && !ONE_TIME_CODE.test(secret)) {
    throw new CredentialError(`${source.name} did not return a one-time code of 6 to 8 digits`);
  }

  return secret;
}

// --- setup's writes: each is run in the user's own session, since a token is a viewer -----------

export const VAULT_LIST = [PASS_CLI, "vault", "list", "--output", "json"];

// The vault names of `vault list --output json` ({"vaults": [{"name": …}]}, seen 25-11-2026).
export function vaultNames(stdout: string): string[] {
  try {
    return ((JSON.parse(stdout) as { vaults?: { name?: unknown }[] }).vaults ?? []).flatMap((v) =>
      typeof v.name === "string" ? [v.name] : [],
    );
  } catch {
    return [];
  }
}

export const vaultCreate = (vault: string): string[] => [PASS_CLI, "vault", "create", "--name", vault];

// The longest life Proton gives a token.
const TOKEN_LIFE = "1y";
export const TOKEN_LIFE_YEARS = 1;

// A new agent on one vault, or a new token for one that exists (its old token ends at once).
export const agentMake = (agent: string, vault: string, renew: boolean): string[] =>
  renew
    ? [PASS_CLI, "agent", "renew", agent, "--expiration", TOKEN_LIFE]
    : [PASS_CLI, "agent", "create", agent, "--expiration", TOKEN_LIFE, "--vault", vault];

// The token, printed once by `agent create` and `agent renew`, inside JSON or after
// PROTON_PASS_PERSONAL_ACCESS_TOKEN= (both seen 25-11-2026): only its own characters are taken.
const TOKEN_SHAPE = /pst_[\w\-=+/.:]+/;
export const tokenIn = (stdout: string): string => TOKEN_SHAPE.exec(stdout)?.[0] ?? "";

export const AGENT_LIST = [PASS_CLI, "agent", "list"];

// An agent's line in `agent list`: "- [id]: name (expires: YYYY-MM-DD)", as Proton documents it.
// `listed` is whether any line names the agent; `expires` its day when the line carries one.
export function agentIn(listing: string, agent: string): { listed: boolean; expires: string | null } {
  const line = listing.split("\n").find((l) => l.split(/[\s:()]+/).includes(agent));
  return { listed: line !== undefined, expires: /\(expires: (\d{4}-\d{2}-\d{2})/.exec(line ?? "")?.[1] ?? null };
}

// A login made from a template on standard input, so its password is on no command line.
export const loginCreate = (vault: string): string[] => [
  PASS_CLI,
  "item",
  "create",
  "login",
  "--vault-name",
  vault,
  "--from-template",
  "-",
];
// What makes a stored login its use's own (`useProblem`): a site's address, or the login a mailbox's
// server takes where that is not the address itself.
export type Own = { site: string } | { user: string };
export const loginTemplate = (title: string, email: string, password: string, own: Own): string =>
  JSON.stringify({
    title,
    username: "user" in own && own.user !== email ? own.user : null,
    email,
    password,
    totp_uri: null,
    urls: "site" in own ? [`https://${own.site}`] : [],
    extra_fields: [],
  });

// Where a token is kept, and what the user calls it. `read` prints the token (the profile's
// token_command); `store` takes `stdin(token)` on its standard input, so the token is on no command
// line; `type` asks for one at its own prompt with the echo off, for a token the user holds.
export type Keyring = { name: string; read: string[]; store: string[]; stdin: (token: string) => string; type: string[] };

const MANAGER_TOKEN: Record<Manager, string> = { "proton-pass": "Proton Pass", "1password": "1Password" };

// The keyring of this machine for `manager`'s token, under `service`: the macOS login Keychain, or
// libsecret's on Linux (GNOME Keyring, KWallet); null where neither tool is installed.
export function keyring(
  service: string,
  manager: Manager,
  has: (bin: string) => boolean = (bin) => Bun.which(bin) !== null,
): Keyring | null {
  const account = `${manager}-token`;
  const label = `${service}: ${MANAGER_TOKEN[manager]} access token`;
  if (has("security")) {
    const add = ["add-generic-password", "-U", "-s", service, "-a", account];
    return {
      name: "the Keychain",
      read: ["security", "find-generic-password", "-s", service, "-a", account, "-w"],
      // `security -i` reads its command from standard input.
      store: ["security", "-i"],
      stdin: (token) => `${add.join(" ")} -l "${label}" -w "${token}"\n`,
      type: ["security", ...add, "-w"],
    };
  }

  if (has("secret-tool")) {
    const item = ["service", service, "account", account];
    return {
      name: "the keyring",
      read: ["secret-tool", "lookup", ...item],
      store: ["secret-tool", "store", "--label", label, ...item],
      // secret-tool keeps every byte of its input: a newline would be part of the token.
      stdin: (token) => token,
      type: ["secret-tool", "store", "--label", `${service}-${account}`, ...item],
    };
  }

  return null;
}
