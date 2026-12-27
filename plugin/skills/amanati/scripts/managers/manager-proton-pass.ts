// manager-proton-pass.ts — Proton Pass, read through `pass-cli`. A reference is <vault>/<item title>;
// `item view` prints the item whole in one read: login, password and its addresses; `item totp` a
// one-time code. Read through the user's own session, or, with `secrets.token_command` in the
// profile, through a session of the scripts' own, signed in with an access token (an "agent": one
// vault, read-only, every read logged with its reason). Also the command lines setup's writes run
// (vault-setup.ts runs them).

import {
  type AgentListing,
  CredentialError,
  type Failure,
  type Field,
  findReason,
  firstLine,
  hostOf,
  locate,
  type Located,
  type Purpose,
  type Ran,
  reasonFor,
  type Secrets,
  type SecretsProvider,
  text,
  texts,
  type Token,
  tokenFrom,
  TokenRefused,
} from "./credentials.ts";
import { run } from "../core/proc.ts";

export const PASS_CLI = "pass-cli";
const NAME = "Proton Pass";
const REF_FORM = "<vault>/<item title>";

export const TOKEN_ENV = "PROTON_PASS_PERSONAL_ACCESS_TOKEN";
const SESSION_ENV = "PROTON_PASS_SESSION_DIR";
const REASON_ENV = "PROTON_PASS_AGENT_REASON";
const TOKEN_HELP = "`setup.ts add secrets --renew y` renews it, with your own Proton Pass session unlocked";

// What a pass-cli call in the token's session runs under. An item read there fails without a
// reason: `item view`, and `item totp` too, which Proton's list of such commands leaves out
// (seen 25-11-2026, pass-cli 2.7.1). A listing needs none.
export function tokenEnv(token: Token, purpose?: Purpose): Record<string, string> {
  return { [SESSION_ENV]: token.sessionDir, ...(purpose ? { [REASON_ENV]: reasonFor(purpose) } : {}) };
}

// Proton Pass splits at the first slash: the title may hold more ("Shared/Shop / main").
const passSelect = (ref: string): string[] => {
  const slash = ref.indexOf("/");
  return ["--vault-name", ref.slice(0, slash), "--item-title", ref.slice(slash + 1)];
};

const TOTP_FIELD = "totp" satisfies Field;

// The command that prints the item whole, and the one that prints `field`: the whole read itself
// but for a one-time code.
export const itemCommand = (ref: string): string[] => [PASS_CLI, "item", "view", ...passSelect(ref), "--output", "json"];
export const fieldCommand = (ref: string, field: Field): string[] =>
  field === TOTP_FIELD ? [PASS_CLI, "item", "totp", ...passSelect(ref), "--output", "json"] : itemCommand(ref);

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
export const PASS_UNLOCK = "run `pass-cli session unlock` in a terminal of your own, then run this again";
// pass-cli 2.7.1 once its session has ended (seen 20-11-2026): no unlock helps, only a new sign-in.
const PASS_SIGNED_OUT = /there is no session/i;
const PASS_LOGIN = "run `pass-cli login` in a terminal, then run this again";

// A token's session ends two hours after its sign-in and says nothing reliable when it has (a
// deleted token and a locked session offline print the same line), so no wording is read: a call
// that fails signs in again, once per run however many calls failed together, and is made again.
let signedIn: Promise<string | null> | null = null;

// Why the sign-in failed, or null.
async function signIn(token: Token): Promise<string | null> {
  const value = tokenFrom(await run(token.command));

  const session = tokenEnv(token);
  await run([PASS_CLI, "logout", "--force"], { env: session }); // a sign-in over a session, ended or not, is refused
  const login = await run([PASS_CLI, "login"], { env: { ...session, [TOKEN_ENV]: value } });

  return login.code === 0
    ? null
    : `Proton Pass took no sign-in with the token (expired, revoked, or no network): ${firstLine(login.err).replaceAll(value, "<token>")}; ${TOKEN_HELP}`;
}

async function inTokenSession(token: Token, argv: string[], env: Record<string, string> = tokenEnv(token)): Promise<Ran> {
  const ran = await run(argv, { env });
  if (ran.code === 0) {
    return ran;
  }

  const problem = await (signedIn ??= signIn(token));
  if (problem) {
    throw new TokenRefused(problem);
  }

  return run(argv, { env });
}

const exec = (secrets: Secrets, argv: string[], purpose: Purpose): Promise<Ran> =>
  secrets.token ? inTokenSession(secrets.token, argv, tokenEnv(secrets.token, purpose)) : run(argv);

// --- setup's writes: each is run in the user's own session, since a token is a viewer -----------

export const VAULT_LIST = [PASS_CLI, "vault", "list", "--output", "json"];

// The vault names of `vault list --output json` ({"vaults": [{"name": …}]}, seen 25-11-2026), each
// once: a vault is listed and read by its name, so two of one name are one here.
export function vaultNames(stdout: string): string[] {
  try {
    const { vaults = [] } = JSON.parse(stdout) as { vaults?: { name?: unknown }[] };
    return [...new Set(vaults.flatMap((v) => (typeof v.name === "string" ? [v.name] : [])))];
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
// `listed` is whether any line names the agent; `expires` its day when the line carries one. No
// line names an agent of no name.
export function agentIn(listing: string, agent: string): AgentListing {
  const line = agent ? listing.split("\n").find((l) => l.split(/[\s:()]+/).includes(agent)) : undefined;
  return { listed: line !== undefined, expires: /\(expires: (\d{4}-\d{2}-\d{2})/.exec(line ?? "")?.[1] ?? null };
}

// A failed call's stderr as the session's own state: ended, which only a new sign-in mends, or
// locked. One reading for a read and for the health probe.
const STATE_WORD: Record<Failure["state"], string> = { locked: "locked", "signed-out": "signed out", "rate-limited": "rate-limited" };
function classify(err: string): Failure | null {
  if (PASS_SIGNED_OUT.test(err)) {
    return { state: "signed-out", fix: PASS_LOGIN };
  }

  return PASS_LOCKED.test(err) ? { state: "locked", fix: PASS_UNLOCK } : null;
}

// --- finding the logins at a site -------------------------------------------------------------

// `item list <vault> --output json` (pass-cli 2.8.1, 14-12-2026): {"items": [{"id", "share_id",
// "title", …}], "folders"}, no address. With `--show-secrets`, which a token's session refuses,
// each item's title and addresses are in its `content` instead, beside its password:
// {"content": {"title", "content": {"Login": {"urls", "password", …}}}}.
const loginList = (vault: string, whole: boolean): string[] => [
  PASS_CLI,
  "item",
  "list",
  vault,
  "--filter-type",
  "login",
  "--filter-state",
  "active",
  "--output",
  "json",
  ...(whole ? ["--show-secrets"] : []),
];
// One login opened by its id: `item view`'s whole read.
const loginById = (share: string, id: string): string[] => [
  PASS_CLI,
  "item",
  "view",
  "--share-id",
  share,
  "--item-id",
  id,
  "--output",
  "json",
];

// A token's session opens each login by itself, a second each one after another (nine took 12 s
// on 14-12-2026, 1.6 s all at once), so several are opened together.
const OPENED_AT_ONCE = 8;

type PassListed = { id?: unknown; share_id?: unknown; title?: unknown; content?: { title?: unknown; content?: { Login?: PassLogin } } };
// A login as a find keeps it: its title and the hosts of its addresses, nothing else it printed.
type Kept = { title: unknown; hosts: string[] };

// The items a listing printed, or why there are none. Its output may hold every password of the
// vault: nothing of it is quoted.
function listedIn(vault: string, ran: Ran): PassListed[] {
  let items: unknown;
  try {
    items = ran.code === 0 ? (JSON.parse(ran.out) as { items?: unknown }).items : undefined;
  } catch {
    items = undefined;
  }

  if (!Array.isArray(items)) {
    throw new CredentialError(`${NAME} did not list the logins in "${vault}": ${firstLine(ran.err) || "its answer was not a list"}`);
  }

  return items.filter((i): i is PassListed => typeof i === "object" && i !== null);
}

// `each` over `items`, at most `cap` at a time, its answers in the items' order.
async function capped<T, R>(items: readonly T[], cap: number, each: (item: T) => Promise<R>): Promise<R[]> {
  const answers: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const at = next++;
      answers[at] = await each(items[at]!);
    }
  };

  await Promise.all(Array.from({ length: Math.min(cap, items.length) }, worker));
  return answers;
}

// A find's call: in a token's session, logged with the find's reason, never the read's.
function finder(secrets: Secrets, purpose: Purpose): (argv: string[]) => Promise<Ran> {
  const token = secrets.token;
  return token ? (argv) => inTokenSession(token, argv, { ...tokenEnv(token), [REASON_ENV]: findReason(purpose) }) : (argv) => run(argv);
}

// The logins of `vault`. In the user's own session one listing names their addresses; a token's
// session lists them bare and opens each by itself.
async function loginsIn(vault: string, inToken: boolean, call: (argv: string[]) => Promise<Ran>): Promise<Kept[]> {
  if (!inToken) {
    return listedIn(vault, await call(loginList(vault, true))).map((i) => ({
      title: i.content?.title,
      hosts: texts(i.content?.content?.Login?.urls).flatMap(hostOf),
    }));
  }

  return capped(listedIn(vault, await call(loginList(vault, false))), OPENED_AT_ONCE, async (i) => {
    const opened = await call(loginById(text(i.share_id), text(i.id)));
    if (opened.code !== 0) {
      throw new CredentialError(
        `${NAME} did not open the login "${text(i.title)}" in "${vault}": ${firstLine(opened.err) || `${PASS_CLI} exited ${opened.code}`}`,
      );
    }

    return { title: i.title, hosts: texts(passLogin(opened.out).urls).flatMap(hostOf) };
  });
}

async function findLogins(secrets: Secrets, sites: readonly string[], purpose: Purpose): Promise<Located[]> {
  const call = finder(secrets, purpose);
  const listed = await call(VAULT_LIST);
  if (listed.code !== 0) {
    throw new CredentialError(`${NAME} did not list its vaults: ${firstLine(listed.err) || `${PASS_CLI} exited ${listed.code}`}`);
  }

  const held = await Promise.all(
    vaultNames(listed.out).map(async (vault) =>
      (await loginsIn(vault, Boolean(secrets.token), call)).flatMap((l) =>
        typeof l.title === "string" ? [{ ref: `${vault}/${l.title}`, hosts: l.hosts }] : [],
      ),
    ),
  );
  return locate(held, sites);
}

// --- the provider; setup's writes join it in managers.ts, from vault-setup.ts ------------------

export const PROTON_PASS: SecretsProvider = {
  id: "proton-pass",
  name: NAME,
  cli: PASS_CLI,
  // The macOS bundle seen on the maintainer's Mac (15-12-2026); the Linux binary from memory.
  app: { darwin: "Proton Pass.app", linux: "proton-pass" },
  refForm: REF_FORM,
  accounts: false,

  refProblem: (ref, where) => {
    const slash = ref.indexOf("/");
    return slash > 0 && slash < ref.length - 1 ? null : `${where} must be ${REF_FORM}, got ${ref}`;
  },

  readItem: (secrets, ref, purpose) => exec(secrets, itemCommand(ref), purpose),

  identity: (out) => {
    const login = passLogin(out);
    return { hosts: texts(login.urls).flatMap(hostOf), logins: [text(login.email), text(login.username)].filter(Boolean) };
  },

  // The whole read carries the login and the password; a one-time code is a call of its own.
  field: async (secrets, ref, field, purpose, item) => (field === TOTP_FIELD ? exec(secrets, fieldCommand(ref, field), purpose) : item),

  value: (field, out) => {
    if (field === TOTP_FIELD) {
      return passTotp(out);
    }

    const login = passLogin(out);
    return field === "password" ? text(login.password) : text(login.email) || text(login.username);
  },

  findLogins,

  classify,

  // One vault listing, in the token's session when there is one: an ended session is signed in here.
  health: async ({ token }) => {
    if (!Bun.which(PASS_CLI)) {
      return `${PASS_CLI} is not installed (the profile's manager is ${NAME})`;
    }

    const listed = token ? await inTokenSession(token, VAULT_LIST) : await run(VAULT_LIST);
    if (listed.code === 0) {
      return null;
    }

    // Only the user's own session locks or ends for good: a token's was signed in again above.
    const failure = token ? null : classify(listed.err);
    if (failure) {
      return `${NAME} is ${STATE_WORD[failure.state]}: ${failure.fix}`;
    }

    return `could not reach ${NAME}: ${firstLine(listed.err) || `${PASS_CLI} exited ${listed.code}`}`;
  },

  ownAnswers: "your own session answers",
  // Setup renews a token through the user's own session.
  renewHelp: "`setup.ts add secrets --renew y`, your own Proton Pass session unlocked",
  tokenQuestion: (vault) => ({
    ask: "Give the scripts a read-only token of their own?",
    why: `It reads the vault "${vault}" alone: every login must sit there.`,
    yes: "they work while Proton Pass is locked",
    no: "they read through your own session, while it is unlocked",
  }),
};
