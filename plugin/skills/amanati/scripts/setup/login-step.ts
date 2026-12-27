// login-step.ts — a login in the password manager: named by its reference, or found by its site's address.

import { orList } from "../core/cli.ts";
import { type Located, namedIn, namesTwo, type Purpose, type Secrets } from "../managers/credentials.ts";
import { ParcelError } from "../core/errors.ts";
import { PROVIDERS } from "../managers/managers.ts";
import type { Choice } from "../forwarders/forwarder-table.ts";
import { ensureSignedIn, findLogins, isShared, mailboxLogins } from "../managers/secrets.ts";
import { type Io, oneText } from "./setup-io.ts";
import type { Draft, Registry } from "./draft.ts";
import { quoted, noVault, tokenVault } from "./secrets-step.ts";
import { BRIDGE_PASSWORD, type MailPassword } from "./setup-mail.ts";

// An item reference from what was typed: a bare title is an item of `vault`, the token's, when there is one.
const reference = (vault: string | null, typed: string): string => (vault !== null && !typed.includes("/") ? `${vault}/${typed}` : typed);

// The vault a whole reference names, of those the token reads.
async function namedVault(secrets: Secrets, ref: string): Promise<string | undefined> {
  await ensureSignedIn(secrets);
  return namedIn(await PROVIDERS[secrets.manager].tokenVaults!(secrets.token!), ref.slice(0, ref.indexOf("/")));
}

// The question for the item `what` signs in with: `holds` what the item is, `why` a line on it.
// A token's vault is listed, so the user picks a login instead of recalling its title. By title
// alone: a number is always one off the logins found at the site (foundLogin), another list.
// `typed` is what --login gave: a whole reference names its vault, so --vault need not.
type LoginAsk = { text: string; titles: string[] | null; vault: string | null };
async function loginAsk(d: Draft, typed: string | undefined, what: string, holds: string, why?: string): Promise<LoginAsk> {
  const { manager, token } = d.profile!.secrets;
  const provider = PROVIDERS[manager];
  let titles: string[] | null = null;
  let vault: string | null = null;
  if (provider.listLogins && provider.tokenVaults && token) {
    vault = (d.vault === null && typed?.includes("/") && (await namedVault(d.profile!.secrets, typed))) || (await tokenVault(d));
    titles = await provider.listLogins(vault, token);
  }

  const how = !titles
    ? `  As ${provider.refForm}.`
    : titles.length
      ? "  Its title."
      : `  That vault holds no login yet: store it there in ${provider.name}, then give its title.`;
  const lines = [
    `${what}: which item in ${titles ? `"${vault}"` : provider.name} holds ${holds}?`,
    ...(why ? [`  ${why}`] : []),
    ...(titles ?? []).map((t) => `    ${t}`),
    how,
  ];
  return { text: lines.join("\n"), titles, vault };
}

// The reference of the login `what` signs in with: one that exists, by its title. Empty:
// skipped. A login is stored in the manager's own app, never here.
async function loginFor(io: Io, d: Draft, about: [what: string, holds: string, why?: string]): Promise<string> {
  for (;;) {
    const { text, titles, vault } = await loginAsk(d, io.given("login"), ...about);
    const item = await io.ask("login", text);
    const ref = item && reference(vault, item);
    if (!item || !titles || item.includes("/") || titles.includes(item)) {
      return ref;
    }

    io.say(`  no login titled "${item}" in "${vault}"`);
  }
}

// Stops at a reference that names more than one item.
export async function refuseShared(secrets: Secrets, ref: string): Promise<void> {
  if (await isShared(secrets, ref)) {
    throw namesTwo(ref, PROVIDERS[secrets.manager].name);
  }
}

const NUMBER = /^\d+$/;

// What a find looks for: `what`'s login at `sites`, for `purpose`. A mailbox's is an item that
// carries its login (`user`), its password the one `takes` says.
type Sought = { what: string; sites: readonly string[]; purpose: Purpose; mailbox?: { user: string; takes: MailPassword } };

const siteAddress = (site: string): string => `https://${site}`;

// The stop when a find finds none: the manager, where it looked (`where`), and what to store there.
function noneFound(manager: string, where: string, s: Sought): string {
  if (s.mailbox) {
    const { page, bridge } = s.mailbox.takes;
    const store = page ? `make an app password at ${page} and store it` : bridge ? `store ${BRIDGE_PASSWORD},` : "store it";
    return `${manager} holds no password for ${s.what}${where}: ${store} there with the address ${siteAddress(s.sites[0]!)} and the user name ${s.mailbox.user}, then run this again`;
  }

  const address =
    s.sites.length === 1 ? `the address ${siteAddress(s.sites[0]!)}` : `the address you sign in at (${orList(s.sites.map(siteAddress))})`;
  return `${manager} holds no login at ${orList([...s.sites])}${where}: store yours there with ${address}, then run this again`;
}

// The reference of a login located, unless it names another too; `again` is what to do once it does not.
function meant(d: Draft, { ref, shared }: Located, again?: string): string {
  if (shared) {
    throw namesTwo(ref, PROVIDERS[d.profile!.secrets.manager].name, again);
  }

  return ref;
}

// Of `located`, the mailbox `user`'s own.
async function ownOf(secrets: Secrets, user: string, located: readonly Located[]): Promise<Located[]> {
  const alone = located.filter((l) => !l.shared);
  const own = await mailboxLogins(
    secrets,
    user,
    alone.map((l) => l.ref),
  );
  return alone.filter((l) => own.includes(l.ref));
}

// The login sought, found in the manager when --login gives no reference: one found is the answer,
// said; several are one pick, by number; none stops, saying where to store it. A mailbox's keeps
// only the items that are its own: another mailbox's at the same site is passed over unsaid, and one
// whose title another shares is not read, as either could answer. Null when --login names the item,
// which is taken as given.
type Found = { login: string } | { question: string; choices: Choice[]; found: Located[] };
export async function foundLogin(io: Io, d: Draft, s: Sought): Promise<Found | null> {
  const given = io.given("login");
  if (given !== undefined && !NUMBER.test(given.trim())) {
    return null;
  }

  const { secrets } = d.profile!;
  // Under a token, --vault narrows the find to that vault, which the token must read.
  const vault = secrets.token && d.vault !== null ? await tokenVault(d) : null;
  const known = s.sites.length === 1 ? d.loginsAt?.get(s.sites[0]!) : undefined;
  const atSites = (known ?? (await findLogins(secrets, s.sites, s.purpose))).filter(
    ({ ref }) => vault === null || ref.startsWith(`${vault}/`),
  );
  const found = s.mailbox ? await ownOf(secrets, s.mailbox.user, atSites) : atSites;
  if (found.length === 1 && given === undefined) {
    const login = meant(d, found[0]!);
    io.say(`  ok   ${s.what}: login ${login}, found by its address`);
    return { login };
  }

  if (!found.length) {
    const provider = PROVIDERS[secrets.manager];
    const reads = vault !== null ? [vault] : secrets.token && provider.tokenVaults ? await provider.tokenVaults(secrets.token) : null;
    if (reads?.length === 0) {
      throw noVault(provider);
    }

    const where = reads ? ` in the vault${reads.length === 1 ? "" : "s"} its token reads (${quoted(reads)})` : "";
    const unread = atSites.filter((l) => l.shared).map((l) => l.ref);
    const twice = unread.length
      ? `. ${quoted(unread)} ${unread.length === 1 ? "was not read, since it names" : "were not read, since each names"} more than one item: if one of them is meant, give the others another title`
      : "";
    throw new ParcelError(`${noneFound(provider.name, where, s)}${twice}`);
  }

  return {
    question: `${s.what}: which login signs in?`,
    choices: found.map(({ ref }, i) => ({ id: i + 1, label: ref })),
    found,
  };
}

// A pick's question under --login, as a stop states it.
export const loginPick = (f: Found | null): [string, string][] => (f && "found" in f ? [["login", oneText(f.question, f.choices)]] : []);
// The login: the one found, the one picked, or the reference given.
export async function loginOf(io: Io, d: Draft, f: Found | null, about: [string, string, string?]): Promise<string> {
  if (f === null) {
    const typed = await loginFor(io, d, about);
    await refuseShared(d.profile!.secrets, typed);
    return typed;
  }

  if ("login" in f) {
    return f.login;
  }

  const picked = f.found[(await io.one("login", f.question, f.choices)) - 1]!;
  // A title changed moves the list's numbers.
  const login = meant(d, picked, `run this again with --login "${picked.ref}", since a number may name another by then`);
  io.say(`  ok   ${about[0]}: login ${login}, as picked`);
  return login;
}

// The forwarder to add when none is named (ruled 22-12-2026): the one of `tables` whose site holds a
// login in the password manager, which the login's own line then names; with logins at several
// sites, one pick by number; with none, a stop naming every site and the address to store a login under.
export async function whichForwarder(io: Io, d: Draft, tables: Registry): Promise<string> {
  const ids = Object.keys(tables);
  d.loginsAt ??= new Map();
  for (const id of ids) {
    const site = tables[id]!.site;
    d.loginsAt.set(site, await findLogins(d.profile!.secrets, [site], { forwarder: id }));
  }

  const held = ids.filter((id) => d.loginsAt!.get(tables[id]!.site)!.length > 0);
  if (held.length === 1) {
    return held[0]!;
  }

  if (!held.length) {
    const sites = ids.map((id) => tables[id]!.site);
    throw new ParcelError(
      noneFound(PROVIDERS[d.profile!.secrets.manager].name, "", { what: "a forwarder", sites, purpose: { forwarder: ids[0]! } }),
    );
  }

  const question = `Which forwarder do you ship through? Logins are stored at ${held.length === 2 ? "both" : `all ${held.length}`} sites.`;
  const choices = held.map((id, i) => ({ id: i + 1, label: `${tables[id]!.name} (${tables[id]!.site})` }));
  io.needs([["forwarder", oneText(question, choices)]]);
  return held[(await io.one("forwarder", question, choices)) - 1]!;
}
