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
  firstLine,
  hostOf,
  type Own,
  type Purpose,
  type Ran,
  reasonFor,
  type Secrets,
  type SecretsProvider,
  text,
  texts,
  type Token,
  tokenFrom,
} from "./credentials.ts";
import { run } from "./proc.ts";

export const PASS_CLI = "pass-cli";
const NAME = "Proton Pass";
const REF_FORM = "<vault>/<item title>";

export const TOKEN_ENV = "PROTON_PASS_PERSONAL_ACCESS_TOKEN";
const SESSION_ENV = "PROTON_PASS_SESSION_DIR";
const REASON_ENV = "PROTON_PASS_AGENT_REASON";
const TOKEN_HELP = "reference/credentials.md says how a token is renewed";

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
export const PASS_UNLOCK =
  "run `pass-cli session unlock` in a terminal of your own, then retry; a token never locks (reference/credentials.md)";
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

const exec = (secrets: Secrets, argv: string[], purpose: Purpose): Promise<Ran> =>
  secrets.token ? inTokenSession(secrets.token, argv, purpose) : run(argv);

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
export function agentIn(listing: string, agent: string): AgentListing {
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

// A failed call's stderr as the session's own state: ended, which only a new sign-in mends, or
// locked. One reading for a read and for the health probe.
const STATE_WORD: Record<Failure["state"], string> = { locked: "locked", "signed-out": "signed out", "rate-limited": "rate-limited" };
function classify(err: string): Failure | null {
  if (PASS_SIGNED_OUT.test(err)) {
    return { state: "signed-out", fix: PASS_LOGIN };
  }

  return PASS_LOCKED.test(err) ? { state: "locked", fix: PASS_UNLOCK } : null;
}

// --- the provider; setup's writes join it in managers.ts, from vault-setup.ts ------------------

export const PROTON_PASS: SecretsProvider = {
  id: "proton-pass",
  name: NAME,
  cli: PASS_CLI,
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
    ask: `Give the scripts a read-only token for the vault "${vault}" alone?`,
    yes: "it works while Proton Pass is locked",
    no: "they use your own session, while it is unlocked",
    enter: "y",
  }),
};
