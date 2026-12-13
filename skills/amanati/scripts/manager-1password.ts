// manager-1password.ts — 1Password, read through `op`. A reference is op://<vault>/<item>.
// `op item get` prints the item whole in one read: whose it is, its login and its password; a
// one-time code is a second call, asked for by type (`--otp`), so a field's label never matters.
// Read through the user's own session, which unlocks through the 1Password app (and names
// `secrets.account` where the user has two), or, with `secrets.token_command` in the profile,
// under a service account's token: it keeps no session, and every op call runs under it.
//
// Seen in a trial account (op 2.42.0, a Linux container, 13-12-2026): the item's shape, the flags,
// the reads under a session signed in by hand and under a token, and their refusals; the 1Password
// app's unlock is not (no app there). A service account is allowed so many reads an hour, and a
// call that names an item or a vault costs three of them (its reference): hence one read of the
// item, not one a field.

import {
  type Field,
  hostOf,
  type Identity,
  type Ran,
  type Secrets,
  type SecretsProvider,
  text,
  type Token,
  tokenFrom,
} from "./credentials.ts";
import { run } from "./proc.ts";

const OP_CLI = "op";
const NAME = "1Password";
const REF_FORM = "op://<vault>/<item>";
export const OP_TOKEN_ENV = "OP_SERVICE_ACCOUNT_TOKEN";
const OP_TOKEN_HELP = "replace the token secrets.token_command prints";
const OP_REF = /^op:\/\/[^/]+\/[^/]+$/;
// stderr that means "unlock or sign in first", not a wrong item.
export const OP_LOCKED = /not signed in|sign in|authorization|locked/i;
const OP_UNLOCK = "unlock the 1Password app (or `op signin`) and retry";
// op 2.42.0 with no session, and with no account added (seen 13-12-2026).
const OP_SIGNED_OUT = /not currently signed in|no accounts configured/i;
const OP_SIGN_IN = "unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again";
// op 2.42.0 refusing a token it cannot decode, and an expired one (seen 13-12-2026). Not every
// failure under a token: one with no network is not the token's.
const OP_TOKEN_REFUSED = /DecodeSACredentials|\(403\) \(Forbidden\)/;

const TOTP_FIELD = "totp" satisfies Field;
// 1Password's words for a service account past its reads (its rate-limits page): "(429) Too Many Requests".
const OP_LIMITED = /\(429\)|too many requests/i;
const OP_WAIT = "it allows a service account so many reads an hour; wait, then run this again";

const select = (ref: string): string[] => {
  const [vault, item] = ref.slice("op://".length).split("/");
  return [OP_CLI, "item", "get", item, "--vault", vault];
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

function opIdentity(stdout: string): Identity {
  const item = opItem(stdout);
  return { hosts: (Array.isArray(item.urls) ? item.urls : []).flatMap((u) => hostOf(text(u.href))), logins: fieldsOf(item, "login") };
}

// A 1Password service account keeps no session: each op call runs under the token, printed once a run.
let serviceToken: Promise<string> | null = null;
const underToken = async (token: Token, argv: string[]): Promise<Ran> =>
  run(argv, { env: { [OP_TOKEN_ENV]: await (serviceToken ??= run(token.command).then(tokenFrom)) } });

const exec = (secrets: Secrets, argv: string[]): Promise<Ran> =>
  secrets.token ? underToken(secrets.token, argv) : run([...argv, ...account(secrets)]);

export const ONE_PASSWORD: SecretsProvider = {
  id: "1password",
  name: NAME,
  cli: OP_CLI,
  refForm: REF_FORM,
  accounts: true,

  refProblem: (ref, where) => (OP_REF.test(ref) ? null : `${where} must be ${REF_FORM} without the field, got ${ref}`),

  readItem: (secrets, ref) => exec(secrets, itemCommand(ref)),

  identity: opIdentity,

  // The whole read carries the login and the password; a one-time code is a call of its own.
  field: async (secrets, ref, field, _purpose, item) => (field === TOTP_FIELD ? exec(secrets, fieldCommand(ref, field)) : item),

  value: (field, out) => (field === TOTP_FIELD ? out.trim() : (fieldsOf(opItem(out), field)[0] ?? "")),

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
  // may say "not signed in" to a new terminal session even with the app unlocked (unverified: no
  // app has been seen answering op).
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
  renewHelp: "make the service account a new token and put it where secrets.token_command reads it",
  tokenByHand: "the service account's token",
  tokenQuestion: () => ({
    ask: "Give the scripts a service account's token of their own?",
    why: "It reads only the vaults that account is given: every login must sit in one.",
    yes: "they work without your own 1Password session",
    no: "they read through your own session, while it is signed in",
  }),
};
