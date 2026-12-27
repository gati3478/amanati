// credentials.ts — what a secret read from the profile's password manager is, said once for every
// manager: the profile's [secrets] table, what a login is for and what an item says of itself, the
// guard that holds the two together (`useProblem`), and the protocol a manager's module meets
// (`SecretsProvider`). Each manager is one module behind it, registered in managers.ts; secrets.ts
// runs the reads.
// Pure: it names no manager's command and runs nothing.

import { ParcelError } from "../core/errors.ts";
import { FORWARDER_TABLES } from "../forwarders/forwarders.ts";

export type Field = "login" | "password" | "totp";

export type Manager = "proton-pass" | "1password" | "bitwarden";
export const MANAGERS: readonly Manager[] = ["proton-pass", "1password", "bitwarden"];

// Why a script wants a credential: a forwarder's sign-in, an add-on's own use, Amazon, a mailbox.
// A token session logs the reason with every read, and the user reads that log, so a reason is
// built here from the purpose and never taken from a caller.
export type Purpose = { forwarder: string } | { addon: string } | "amazon" | "mail";
const FIXED_REASON = {
  amazon: "amanati: sign in to Amazon to read an order",
  mail: "amanati: read a mailbox for order mail",
} as const;

// A forwarder is named as its table names it ("amanati: sign in to <name>"), an add-on by its id.
export function reasonFor(purpose: Purpose): string {
  if (typeof purpose === "string") {
    return FIXED_REASON[purpose];
  }

  return "forwarder" in purpose
    ? `amanati: sign in to ${FORWARDER_TABLES[purpose.forwarder]?.name ?? purpose.forwarder}`
    : `amanati: the add-on ${purpose.addon}`;
}

const REASON_HEAD = "amanati: ";

// What a token's session logs with a find for `purpose`: the login looked for, by the read's own
// reason ("amanati: find the login to sign in to <name>").
export const findReason = (purpose: Purpose): string => `${REASON_HEAD}find the login to ${reasonFor(purpose).slice(REASON_HEAD.length)}`;

// A token of the scripts' own: `command` prints it. A manager that keeps a session signs one in
// with it, in `sessionDir`, apart from the user's own; one that keeps none runs each call under it.
export type Token = { command: string[]; sessionDir: string };

// The profile's [secrets] table.
// `account`: which of the user's accounts the manager reads, where it has the notion and they
// have more than one.
export type Secrets = { manager: Manager; token: Token | null; account?: string };

// What a login is for. A site's sign-in takes an item that carries an address of one of `sites`,
// or of a host under one; a mailbox takes an item whose email or user name is the mailbox's login.
export type Use = { sites: readonly string[] } | { mailbox: string };

// What an item says of itself: the hosts of its addresses, and its email and user name.
export type Identity = { hosts: string[]; logins: string[] };

// An item to read: `ref` in the manager's form, for `use`, said in messages as `name`.
export type Source = { secrets: Secrets; ref: string; use: Use; name: string };

// A command run to its end: exit code, standard output, standard error.
export type Ran = { code: number; out: string; err: string };

// `state` is the manager's own, where a failed read was one (a lock), for a caller that acts on it.
export class CredentialError extends ParcelError {
  constructor(
    message: string,
    readonly state: Failure["state"] | null = null,
  ) {
    super(message);
  }
}

// The manager took no sign-in with the profile's token: of a token's failures, the one a new token mends.
export class TokenRefused extends CredentialError {}

// What secret.ts prints, on a line of its own, when the manager is locked: the mail driver finds
// it in the mail client's failure, whichever manager it was.
export const LOCKED_MARK = "amanati: the password manager is locked";

// --- the protocol each manager's module meets --------------------------------------------------

// A failed call that is the manager's own state, with what the user does about it.
export type Failure = { state: "locked" | "signed-out" | "rate-limited"; fix: string };

// An agent of the user's own session as its listing shows it: `listed` is whether any line names
// it, `expires` its day when the line carries one.
export type AgentListing = { listed: boolean; expires: string | null };

// The question setup puts for a token of the scripts' own: `why` what a yes costs, then what each answer does.
export type TokenQuestion = { ask: string; why?: string; yes: string; no: string };

export interface SecretsProvider {
  readonly id: Manager;
  readonly name: string;
  readonly cli: string;
  // The manager's own app, which first contact finds it by when no manager's CLI is installed:
  // on macOS a bundle in the Applications folder, on Linux its binary.
  readonly app: { darwin: string; linux: string };
  readonly refForm: string;
  // Whether a user may hold several accounts, so the profile may name one (`secrets.account`).
  readonly accounts: boolean;
  // Why `ref` is not an item reference in the manager's form, or null when it is. `where` names it.
  refProblem(ref: string, where: string): string | null;
  // One read of the item whole, in the session the profile names.
  readItem(secrets: Secrets, ref: string, purpose: Purpose): Promise<Ran>;
  // What that read says of the item: the guard's input.
  identity(out: string): Identity;
  // The finished call that holds `field`: `item` itself where the whole read carries it, else a call of its own.
  field(secrets: Secrets, ref: string, field: Field, purpose: Purpose, item: Ran): Promise<Ran>;
  // `field` out of that call's output; "" when it holds none.
  value(field: Field, out: string): string;
  // The logins the session reads whose address is at one of `sites`: their references, each once, in
  // order.
  findLogins(secrets: Secrets, sites: readonly string[], purpose: Purpose): Promise<Located[]>;
  // Whether `ref`, not off a find, names more than one item of its vault; false for a vault the session
  // does not list, which the read refuses. Absent where the read itself refuses such a title.
  isShared?(secrets: Secrets, ref: string): Promise<boolean>;
  // A failed call's stderr read as the manager's own state, or null when it is something else.
  classify(err: string, token: boolean): Failure | null;
  // Why the manager does not answer, said whole, or null when it does. One probe.
  health(secrets: Secrets): Promise<string | null>;

  // What doctor says: the fact for a session of the user's own that answers, and how a token near
  // its end is renewed.
  readonly ownAnswers: string;
  readonly renewHelp: string;
  // What setup asks before it uses a token of the scripts' own.
  tokenQuestion(vault: string): TokenQuestion;
  // Where setup makes no token (no `mint`): what the user puts in the keyring themselves, as setup names it.
  readonly tokenByHand?: string;
  // The token is an unlocked session of the user's own account: it has no day it ends on, and the
  // user's own lock ends it. Setup asks for no day, and doctor offers no token "that never locks".
  readonly tokenIsSession?: true;

  // What setup can do in the manager itself, where the manager lets it; absent, setup takes the
  // by-hand path. Each runs in the user's own session but `tokenVaults` and `listLogins`; `secrets`
  // names its account, where the manager has the notion.
  // A token for `agent` on `vault`, kept in `keyring`, made or renewed; the day it ends.
  mint?(agent: string, vault: string, keyring: Keyring, renew: boolean): Promise<string>;
  // An agent as the manager lists it.
  agentOf?(agent: string): Promise<AgentListing>;
  // The vaults the user's own session lists; one that will not answer is said with what to do.
  ownVaults?(secrets: Secrets): Promise<string[]>;
  // The vaults `token` reads, as its own session lists them.
  tokenVaults?(token: Token): Promise<string[]>;
  // The titles of the logins in `vault`, as the token's session lists them.
  listLogins?(vault: string, token: Token): Promise<string[]>;
  // D19: the reference the login `ref` takes in `vault`; `ref` itself where it sits there already.
  refIn?(ref: string, vault: string): string;
  // D19: `vault` made where absent, then each login of `refs` moved into it, `moved` told of each as
  // it lands. `refuseMoves` stops it before the first where a title could mean two logins.
  moveLogins?(secrets: Secrets, refs: readonly string[], vault: string, moved: (ref: string) => void): Promise<void>;
}

// The one of `names` that `name` is: itself, else in another case, which 1Password takes for the same
// (its page on references, 27-12-2026).
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
export const namedIn = (names: readonly string[], name: string): string | undefined =>
  names.find((n) => n === name) ?? names.find((n) => same(n, name));

// Whether more than one of `titles`, a vault's, is `title`.
export const isTwice = (titles: readonly string[], title: string): boolean => titles.filter((t) => same(t, title)).length > 1;

// A reference names its login by title, so one two items share names neither: whichever the manager
// took would be used unsaid. The one meant keeps the title: renamed, it would leave the other's to be taken for it.
export const namesTwo = (ref: string, manager: string, again = "run this again"): CredentialError =>
  new CredentialError(`"${ref}" names more than one item: give all but the one meant another title in ${manager}, then ${again}`);

// What a manager holds, as `refuseMoves` reads it: `item`, its word for a login; `parts`, a
// reference's vault and title, and `refOf`, the reference they make; `own`, its vaults; `titles`,
// what `vault` and each vault of `refs` holds, under the name the reference gives it.
type Holdings = {
  name: string;
  item: string;
  parts: (ref: string) => [vault: string, title: string];
  refOf: (vault: string, title: string) => string;
  own: readonly string[];
  titles: ReadonlyMap<string, readonly string[]>;
};

// D19: stops before any of `refs` is moved into `vault` where a title could then mean two logins. One
// that is not in its own vault while `vault` holds its namesake is either a login that a run cut off
// there has moved, or someone else's: only the user can tell, so it is never taken for moved. Nor is
// one of two logins its own vault holds under its title.
export function refuseMoves(refs: readonly string[], vault: string, { name, item, parts, refOf, own, titles }: Holdings): void {
  for (const ref of refs) {
    const [from, title] = parts(ref);
    if (namedIn(own, from) === undefined) {
      throw new CredentialError(
        `${name} lists no vault named "${from}", where the profile has "${ref}": write that vault's name in the profile, then run this again`,
      );
    }

    if (isTwice(titles.get(from)!, title)) {
      throw namesTwo(ref, name);
    }

    const there = namedIn(titles.get(vault)!, title);
    if (there !== undefined) {
      throw new CredentialError(
        namedIn(titles.get(from)!, title) === undefined
          ? `"${ref}" is not in its vault under that title, and "${vault}" holds ${item} titled "${there}". If that is the login you mean, name it "${refOf(vault, there)}" in the profile, else name the right one there; then run this again`
          : `the vault "${vault}" already holds ${item} titled "${there}": rename one in ${name}, then run this again`,
      );
    }
  }

  const named = refs.map((ref) => refOf(vault, parts(ref)[1]));
  const twice = named.findIndex((ref, i) => named.findIndex((other) => same(other, ref)) !== i);
  if (twice !== -1) {
    const first = refs[named.findIndex((other) => same(other, named[twice]!))];
    throw new CredentialError(
      `"${first}" and "${refs[twice]}" would both be "${named[twice]}": rename one in ${name}, then run this again`,
    );
  }
}

// --- reading what a manager printed --------------------------------------------------------------

export const firstLine = (text: string): string => text.trim().split("\n")[0]!;

export const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
export const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

// A web address's host, without its port (a URL's host name is already lower case); one typed
// without its scheme counts too.
export function hostOf(address: string): string[] {
  const url = address.includes("://") ? address : `https://${address}`;
  return address && URL.canParse(url) && /^https?:$/.test(new URL(url).protocol) ? [new URL(url).hostname] : [];
}

// The token out of what its command printed: it goes into a manager's environment and nowhere else.
export function tokenFrom(printed: Ran): string {
  const value = printed.out.trim();
  if (printed.code !== 0 || !value) {
    throw new CredentialError(`secrets.token_command gave no token: ${firstLine(printed.err) || `it exited ${printed.code}`}`);
  }

  return value;
}

const under = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

// Whether one of `hosts` is at one of `sites`: the site itself or a host under it (`www.shop.test`
// is at `shop.test`, `notshop.test` is not).
export const atSite = (hosts: readonly string[], sites: readonly string[]): boolean => hosts.some((h) => sites.some((s) => under(h, s)));

// A login a find located. `shared`: its reference names another item too, whatever that one's site.
export type Located = { ref: string; shared: boolean };

// The references found, each once, in order.
export const foundOnce = (refs: readonly string[]): string[] => [...new Set(refs)].sort((a, b) => a.localeCompare(b));

// Of `held`, everything a session lists that a reference can name, a list for each vault: what is at
// one of `sites`.
export function locate(held: readonly (readonly { ref: string; hosts: string[] }[])[], sites: readonly string[]): Located[] {
  const found = held.flatMap((vault) => {
    const all = vault.map((l) => l.ref);
    return foundOnce(vault.filter((l) => atSite(l.hosts, sites)).map((l) => l.ref)).map((ref) => ({ ref, shared: isTwice(all, ref) }));
  });
  return found.sort((a, b) => a.ref.localeCompare(b.ref));
}

// Why the item is not its use's own, or null when it is. Nothing the item holds is quoted.
export function useProblem(source: Source, said: Identity): string | null {
  const { use, name } = source;
  if ("mailbox" in use) {
    return said.logins.some((l) => l.toLowerCase() === use.mailbox.toLowerCase())
      ? null
      : `${name} is not the login of ${use.mailbox}: neither its email nor its user name says so. Name the right item for that mailbox; only if this is its item, set the item's user name to the address`;
  }

  const sites = use.sites.join(", ");
  if (!said.hosts.length) {
    return `${name} carries no address, so nothing says it is the login for ${sites}: add the site's address to the item`;
  }

  return atSite(said.hosts, use.sites)
    ? null
    : `${name} is not the login for ${sites}: its address is another site's. Check which item the profile names there`;
}

// Where a token is kept, and what the user calls it. `read` prints the token (the profile's
// token_command); `store` takes `stdin(token)` on its standard input, so the token is on no command
// line; `byHand` says how the user puts in one they hold, shown nowhere. `fault` is why a failed
// `read` could not be made, or null when it was and found no such item.
export type Keyring = {
  name: string;
  read: string[];
  store: string[];
  stdin: (token: string) => string;
  byHand: (what: string) => string;
  fault: (ran: Ran) => string | null;
};

// `security`'s exit for an item that is not there (errSecItemNotFound, its last byte).
const NO_SUCH_ITEM = 44;

// Whether the keyring holds a token, by its `read`. One that cannot be read may hold one, and could
// not keep a new one, which at Proton Pass ends the old: that stops here.
export function holdsToken(kept: Keyring, ran: Ran): boolean {
  const fault = ran.code === 0 ? null : kept.fault(ran);
  if (fault !== null) {
    throw new CredentialError(`${kept.name} cannot be read (${fault}): unlock it, or start it, then run this again`);
  }

  return ran.code === 0;
}

// The keyring of this machine for `manager`'s token, under `service`: the macOS login Keychain, or
// libsecret's on Linux (GNOME Keyring, KWallet); null where neither tool is installed.
export function keyring(
  service: string,
  manager: Pick<SecretsProvider, "id" | "name">,
  has: (bin: string) => boolean = (bin) => Bun.which(bin) !== null,
): Keyring | null {
  const account = `${manager.id}-token`;
  const label = `${service}: ${manager.name} access token`;
  if (has("security")) {
    const add = ["add-generic-password", "-U", "-s", service, "-a", account];
    return {
      name: "the Keychain",
      read: ["security", "find-generic-password", "-s", service, "-a", account, "-w"],
      // `security -i` reads its command from standard input.
      store: ["security", "-i"],
      stdin: (token) => `${add.join(" ")} -l "${label}" -w "${token}"\n`,
      // Asked for by `security` itself, a token would be cut to 128 characters. The clipboard is read
      // when the command runs, so the token is copied after the command.
      byHand: (what) =>
        `paste \`printf '${add.join(" ")} -w "%s"\\n' "$(pbpaste)" | security -i\` in a terminal without running it, copy ${what}, press Return there`,
      fault: (ran) => (ran.code === NO_SUCH_ITEM ? null : firstLine(ran.err) || `security exited ${ran.code}`),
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
      byHand: (what) =>
        `in a terminal run \`${["secret-tool", "store", "--label", `${service}-${account}`, ...item].join(" ")}\`, paste ${what} at its prompt`,
      // No such item is exit 1 without a word of its own; an error is exit 1 too, with one.
      fault: (ran) => /^secret-tool: .*/m.exec(ran.err)?.[0] ?? (ran.code === 1 ? null : `secret-tool exited ${ran.code}`),
    };
  }

  return null;
}
