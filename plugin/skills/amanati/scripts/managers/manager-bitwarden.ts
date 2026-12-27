// manager-bitwarden.ts — Bitwarden, read through `bw`. Bitwarden has no vaults: a reference is the
// login's exact title, and exactly one login of the account may carry it. `bw list items --search`
// prints, whole, every item its search touches (a substring match over name, user name and
// address), so the one item is picked here, by its type and its exact name; `bw get item` refuses
// when several match. A one-time code is a second call, `bw get totp <id>`: the item itself holds
// the code's seed, which never leaves this module.
// Read through the session the scripts' own environment holds (BW_SESSION, the user's to export),
// or, with `secrets.token_command` in the profile, under the session that command prints. bw
// keeps none of its own: every call runs under it. Bitwarden scopes no token: a session opens
// every login of the account, has no day it ends on, and is ended by `bw lock`, `bw logout` or
// the next `bw unlock`, which makes another.
// bw answers from what it last fetched: a login stored in the app since is not there until
// `bw sync`, so a title bw lacks is asked for once more after one sync a run.
//
// Seen on bw 2026.11.2 (Linux, a throwaway Vaultwarden, 13-12-2026, `tests/live/bitwarden.ts`):
// the item's shape, each refusal's words, `bw status`, a code, the stale listing and its sync,
// and all three ends of a session. Not seen: bitwarden.com's own servers.

import {
  atSite,
  CredentialError,
  type Field,
  firstLine,
  foundOnce,
  hostOf,
  type Identity,
  type Located,
  type Ran,
  type Secrets,
  type SecretsProvider,
  text,
  tokenFrom,
} from "./credentials.ts";
import { run } from "../core/proc.ts";

const BW_CLI = "bw";
const NAME = "Bitwarden";
const REF_FORM = "<item title>";
const BW_SESSION_ENV = "BW_SESSION";
// A locked bw asks for the master password at a prompt, which a command run through a harness
// cannot answer: told this, it fails in a line instead.
const NO_PROMPT = { BW_NOINTERACTION: "true" };

const TOTP_FIELD = "totp" satisfies Field;
// Bitwarden's number for a login; a note, a card and an identity have their own.
const LOGIN_TYPE = 1;

// bw's own words, whole, for each state a vault command is refused in.
const BW_SIGNED_OUT = "You are not logged in.";
const BW_LOCKED = "Vault is locked.";
const BW_LOGIN = "run `bw login` in a terminal of your own, then run this again";
// `bw unlock` opens the vault only to what holds the session it prints, so the scripts are given it.
const BW_UNLOCK =
  "run `bw unlock --raw` in a terminal of your own, give the scripts the session it prints with `setup.ts add secrets --token y`, then run this again";
const BW_TOKEN_HELP = "replace the session secrets.token_command prints (a new `bw unlock --raw`)";

const STATUS = { unlocked: "unlocked", locked: "locked", signedOut: "unauthenticated" } as const;

const NO_SUCH_LOGIN = "no login carries exactly that title: check which item the profile names";
const severalLogins = (n: number): string => `${n} logins carry that title: give all but the one meant another title in Bitwarden`;

// The command that prints every item the title's search touches, and the one that prints a code.
const SYNC_COMMAND = [BW_CLI, "sync"];
const itemCommand = (title: string): string[] => [BW_CLI, "list", "items", "--search", title];
const totpCommand = (id: string): string[] => [BW_CLI, "get", "totp", id];

// An item of `bw list items`: {"type": 1, "id", "name", "login": {"uris": [{"uri": an address}],
// "username", "password", "totp": the seed}, …}. A login with no one-time code has no "totp".
type BwItem = { type?: unknown; id?: unknown; name?: unknown; login?: { uris?: unknown; username?: unknown; password?: unknown } | null };

function parsed(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null;

function bwItem(stdout: string): BwItem {
  const item = parsed(stdout);
  return isObject(item) ? item : {};
}

// What is read of an item after this: its id, for a code, and its login less the seed.
const kept = ({ id, login }: BwItem): BwItem => ({
  id,
  login: login ? { uris: login.uris, username: login.username, password: login.password } : null,
});

// The logins titled `title` out of a search's listing.
function titled(listing: string, title: string): BwItem[] {
  const found = parsed(listing);
  const items: BwItem[] = Array.isArray(found) ? found.filter(isObject) : [];
  return items.filter((i) => i.type === LOGIN_TYPE && i.name === title);
}

// The one login of a title, as a read of that item alone; none, or several, is a read that
// failed, said in a line.
const only = (logins: BwItem[]): Ran =>
  logins.length === 1
    ? { code: 0, out: JSON.stringify(kept(logins[0]!)), err: "" }
    : { code: 1, out: "", err: logins.length ? severalLogins(logins.length) : NO_SUCH_LOGIN };

function hostsOf(login: BwItem["login"]): string[] {
  const uris: { uri?: unknown }[] = Array.isArray(login?.uris) ? login.uris.filter(isObject) : [];
  return uris.flatMap((u) => hostOf(text(u.uri)));
}

function bwIdentity(stdout: string): Identity {
  const login = bwItem(stdout).login ?? {};
  return { hosts: hostsOf(login), logins: [text(login.username)].filter(Boolean) };
}

// The session the token command prints, once a run: it goes into bw's environment and nowhere else.
let session: Promise<string> | null = null;
const sessionEnv = async (secrets: Secrets): Promise<Record<string, string>> =>
  secrets.token ? { [BW_SESSION_ENV]: await (session ??= run(secrets.token.command).then(tokenFrom)) } : {};

const exec = async (secrets: Secrets, argv: string[]): Promise<Ran> => run(argv, { env: { ...NO_PROMPT, ...(await sessionEnv(secrets)) } });

// The one `bw sync` of a run, and whether it has ended: a listing made after it is as fresh as bw gets.
let sync: Promise<Ran> | null = null;
let synced = false;

// The logins a search for `site` printed whose address is at one of `sites`. The search is a
// substring match over name, addresses, user name and notes: it prints notes, look-alikes
// (`notshop.test`) and logins that name the site in their user name alone too.
async function searched(secrets: Secrets, site: string, sites: readonly string[]): Promise<BwItem[]> {
  const listed = await exec(secrets, itemCommand(site));
  const found = listed.code === 0 ? parsed(listed.out) : null;
  if (!Array.isArray(found)) {
    throw new CredentialError(`${NAME} did not list the logins at ${site}: ${firstLine(listed.err) || "its answer was not a list"}`);
  }

  return found.filter(isObject).filter((i: BwItem) => i.type === LOGIN_TYPE && atSite(hostsOf(i.login), sites));
}

// The logins at one of `sites`, one search a site, which one at two sites answers twice. A title that
// a login at another site shares is not seen here: the read refuses it.
async function locatedAt(secrets: Secrets, sites: readonly string[]): Promise<Located[]> {
  const found = (await Promise.all(sites.map((site) => searched(secrets, site, sites)))).flat();
  const titles = [...new Map(found.map((i) => [i.id, i.name])).values()].filter((n): n is string => typeof n === "string" && n !== "");
  return foundOnce(titles).map((ref) => ({ ref, shared: titles.filter((t) => t === ref).length > 1 }));
}

// `bw status` always exits 0 and prints one object: {"status": "unauthenticated" | "locked" | "unlocked", …}.
function statusIn(stdout: string): unknown {
  const said = parsed(stdout);
  return isObject(said) ? (said as { status?: unknown }).status : null;
}

export const BITWARDEN: SecretsProvider = {
  id: "bitwarden",
  name: NAME,
  cli: BW_CLI,
  // Unseen: the macOS bundle from the maker's name, the Linux binary from memory.
  app: { darwin: "Bitwarden.app", linux: "bitwarden" },
  refForm: REF_FORM,
  accounts: false,

  // Every title is a reference: there is no vault to name before it.
  refProblem: () => null,

  readItem: async (secrets, ref) => {
    const fresh = synced;
    const listed = await exec(secrets, itemCommand(ref));
    if (listed.code !== 0) {
      return listed;
    }

    const logins = titled(listed.out, ref);
    if (logins.length === 1 || fresh) {
      return only(logins);
    }

    // What the sync says is not read: failed, the second listing is the first again.
    await (sync ??= exec(secrets, SYNC_COMMAND));
    synced = true;
    const again = await exec(secrets, itemCommand(ref));
    return again.code === 0 ? only(titled(again.out, ref)) : again;
  },

  identity: bwIdentity,

  // The whole read carries the login and the password; a one-time code is a call of its own, by the item's id.
  field: async (secrets, _ref, field, _purpose, item) =>
    field === TOTP_FIELD ? exec(secrets, totpCommand(text(bwItem(item.out).id))) : item,

  value: (field, out) => {
    if (field === TOTP_FIELD) {
      return out.trim();
    }

    const login = bwItem(out).login ?? {};
    return text(field === "password" ? login.password : login.username);
  },

  // As for a read: none found before the run's sync, or two of one title, is looked for once more after it.
  findLogins: async (secrets, sites) => {
    const fresh = synced;
    const found = await locatedAt(secrets, sites);
    if ((found.length && !found.some((l) => l.shared)) || fresh) {
      return found;
    }

    await (sync ??= exec(secrets, SYNC_COMMAND));
    synced = true;
    return locatedAt(secrets, sites);
  },

  classify: (err, token) => {
    if (err.includes(BW_SIGNED_OUT)) {
      return { state: "signed-out", fix: BW_LOGIN };
    }

    return err.includes(BW_LOCKED) ? { state: "locked", fix: token ? BW_TOKEN_HELP : BW_UNLOCK } : null;
  },

  health: async (secrets) => {
    if (!Bun.which(BW_CLI)) {
      return `${BW_CLI} is not installed (the profile's manager is ${NAME}): install the Bitwarden CLI`;
    }

    const probe = await exec(secrets, [BW_CLI, "status"]);
    const status = probe.code === 0 ? statusIn(probe.out) : null;
    if (status === STATUS.unlocked) {
      return null;
    }

    if (status === STATUS.signedOut) {
      return `${NAME} is signed out: ${BW_LOGIN}`;
    }

    if (status === STATUS.locked) {
      // Under a session of the scripts' own, locked is that session ended: no unlock of the user's mends it.
      return secrets.token
        ? `${NAME} does not open to the scripts' session (ended by \`bw lock\`, \`bw logout\` or a new \`bw unlock\`): ${BW_TOKEN_HELP}`
        : `${NAME} is locked: ${BW_UNLOCK}`;
    }

    return `could not reach ${NAME}: ${firstLine(probe.err) || `\`${BW_CLI} status\` named no state`}`;
  },

  ownAnswers: "your own session answers",
  // A session is made by `bw unlock`, not by setup.
  renewHelp: "put the session a new `bw unlock --raw` prints where secrets.token_command reads it",
  tokenByHand: "the session from `bw unlock --raw`",
  tokenIsSession: true,
  tokenQuestion: () => ({
    ask: "Give the scripts an unlocked session of their own?",
    why: "It opens every login until `bw` is locked, signed out or unlocked again.",
    yes: "they work without BW_SESSION in their environment",
    no: "they read only where your BW_SESSION is exported to them",
  }),
};
