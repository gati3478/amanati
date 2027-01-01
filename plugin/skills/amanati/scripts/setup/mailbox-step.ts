// mailbox-step.ts — adding a mailbox: its server, its login and its folders.

import { promises as dns } from "node:dns";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAIL_PROGRAMS, mailbox } from "./checks.ts";
import { ParcelError } from "../core/errors.ts";
import { writeOwnerOnly } from "../core/files.ts";
import { ensureCacheDir } from "../core/cache.ts";
import { himalayaConfig } from "../mail/himalaya-config.ts";
import { answerLimitMs, himalaya } from "../mail/mail-driver.ts";
import { run } from "../core/proc.ts";
import { overImap, type Mailbox, type Profile } from "../core/profile.ts";
import { append, table, type Value } from "../core/profile-text.ts";
import { ensureMailboxes } from "../managers/secrets.ts";
import type { Io } from "./setup-io.ts";
import {
  appPasswordOf,
  autoconfigUrl,
  BRIDGE,
  BRIDGE_PASSWORD,
  foldersFrom,
  imapFromAutoconfig,
  isProton,
  type Listed,
  mailboxName,
  type MailPassword,
  mxDomains,
  oauthOnly,
  preferredMx,
  type Server,
  serverFrom,
  typedForm,
  wrongPassword,
} from "./setup-mail.ts";
import { type Draft, YES, YES_OR_NO, parse, said, save, takesTable } from "./draft.ts";
import { installWithBrowser } from "./install-step.ts";
import { refuseTwin, throughSession } from "./gmail-step.ts";
import { isGmail } from "../mail/gmail-read.ts";
import { foundLogin, loginOf } from "./login-step.ts";

const BRIDGE_CERT = "bridge-cert.pem";
const AUTOCONFIG_TIMEOUT_MS = 10_000;
const DNS_TIMEOUT_MS = 5_000;
// Replace the autoconfig's address and the DNS server an MX is asked of ("host:port"), for the
// sealed tests; whoever sets the environment is trusted.
const AUTOCONFIG_ENV = "AMANATI_AUTOCONFIG_URL";
const DNS_ENV = "AMANATI_DNS";

const certPath = (d: Draft): string => join(dirname(d.path), BRIDGE_CERT);
const CERTIFICATE = /-----BEGIN CERTIFICATE-----([^-]+)-----END CERTIFICATE-----/;
// A certificate's own bytes, as PEM spells them: a file's line ends and what stands around it are not its.
const inPem = (pem: string): string | undefined => CERTIFICATE.exec(pem)?.[1]?.replace(/\s/g, "");

// The certificate Proton's Bridge on this machine shows. The one a mailbox was added with is held
// to: another in its place may be a Bridge installed again, or another program on its port, which
// would be sent the password. One no mailbox uses is left over, and says nothing. Null: the file a
// mailbox already uses is the one shown, and stays as it is.
async function bridgeCert(d: Draft): Promise<string | null> {
  const at = new URL(BRIDGE.imap).host;
  const shown = await run(["openssl", "s_client", "-starttls", "imap", "-connect", at], { timeoutMs: answerLimitMs() });
  const pem = await run(["openssl", "x509", "-outform", "PEM"], { stdin: shown.out });
  if (pem.code !== 0 || !inPem(pem.out)) {
    throw new ParcelError(
      `Proton Mail is read through its Bridge, which needs a paid Proton Mail plan, and no Bridge answered on ${at}: start it, then run this again`,
    );
  }

  const path = certPath(d);
  const user = d.profile!.mailboxes.filter(overImap).find((m) => m.cert === path);
  if (!user || !existsSync(path)) {
    return pem.out;
  }

  if (inPem(readFileSync(path, "utf8")) !== inPem(pem.out)) {
    throw new ParcelError(
      `Proton Mail Bridge shows another certificate than the one mailbox ${user.name} was added with. If you installed the Bridge again, \`setup.ts remove mailbox ${user.name}\`, then add it again`,
    );
  }

  return null;
}

// What a mailbox's login question is about: which password it takes, where that is known.
function mailLogin(address: string, { page, bridge }: MailPassword): [string, string, string?] {
  const why = page ? `An app password, made at ${page}.` : bridge ? `It is ${BRIDGE_PASSWORD}.` : null;
  return why ? [address, "its password", why] : [address, "its password"];
}

// What the autoconfig publishes for a domain: "" for nothing, or no answer.
function published(d: Draft, domain: string): Promise<string> {
  const url = d.env[AUTOCONFIG_ENV] ? `${d.env[AUTOCONFIG_ENV]}/${domain}` : autoconfigUrl(domain);
  return fetch(url, { signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS) }).then(
    (r) => (r.ok ? r.text() : ""),
    () => "",
  );
}

// The host a domain's mail goes to, or null: no MX, no answer, or a domain that takes no mail.
function mxOf(d: Draft, domain: string): Promise<string | null> {
  const resolver = new dns.Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
  const server = d.env[DNS_ENV];
  if (server) {
    resolver.setServers([server]);
  }

  return resolver.resolveMx(domain).then(preferredMx, () => null);
}

const oauthRefused = (where: string): ParcelError =>
  new ParcelError(
    `${where} opens to no password over IMAP, an app password included (OAuth only; Outlook.com since 16-09-2024), and these scripts sign in no other way: hand over each order's invoice PDF, or forward its mail to a mailbox that takes an app password`,
  );

// The server the nearest of the MX host's domains publishes, the Bridge for Proton's, with that
// domain; null for none. One that takes OAuth alone is refused, since no answer could open it.
async function throughMx(d: Draft, address: string, domain: string): Promise<{ key: string; server: Server } | null> {
  const host = await mxOf(d, domain);
  const asked = await Promise.all(
    (host ? mxDomains(host, domain) : []).map(async (key) => [key, isProton(key) ? null : await published(d, key)] as const),
  );
  for (const [key, xml] of asked) {
    if (xml !== null && oauthOnly(xml)) {
      throw oauthRefused(`${domain}'s mail goes to ${key}, which`);
    }

    const server = xml === null ? { ...BRIDGE, user: address } : imapFromAutoconfig(xml, address);
    if (server) {
      return { key, server };
    }
  }

  return null;
}

const SCHEME = /^[a-z]+:\/\//i;
const [IMAPS_PORT, IMAP_PORT] = [993, 143];

// A server, told however a hand wrote it: in any case, its usual port left out, or its scheme, which
// himalaya takes too (3.0.0, seen 27-12-2026). What is no address is only itself.
function serverAt(imap: string): string {
  const at = URL.parse(SCHEME.test(imap) ? imap : `imaps://${imap}`);
  return at ? `${at.hostname}:${at.port || (at.protocol === "imaps:" ? IMAPS_PORT : IMAP_PORT)}`.toLowerCase() : imap;
}

// --imap where the server is known: one naming it again is taken, another refused, never dropped.
function refuseTyped(typed: string | undefined, domain: string, known: Pick<Server, "imap">): void {
  const [where = ""] = typed?.trim().split(/\s+/) ?? [];
  if (typed !== undefined && serverAt(where) !== serverAt(known.imap)) {
    throw new ParcelError(
      `${domain}'s mail is read at ${new URL(known.imap).host}, not at --imap ${JSON.stringify(typed)}: leave --imap out`,
    );
  }
}

// The mailbox's server: the Bridge for a Proton address; else the one its domain publishes; else
// the one typed. Asked first, as what can refuse a mailbox outright: a Bridge not running, a
// provider that takes no password. The one published for the host its mail goes to (its MX) is
// only offered in the question: DNS is not authenticated, so a forged answer could name the server
// the password goes to.
async function serverFor(io: Io, d: Draft, address: string, domain: string): Promise<Server | null> {
  const typed = io.given("imap");
  if (isProton(domain)) {
    refuseTyped(typed, domain, BRIDGE);
    return { ...BRIDGE, user: address };
  }

  const xml = await published(d, domain);
  if (oauthOnly(xml)) {
    throw oauthRefused(domain);
  }

  const own = imapFromAutoconfig(xml, address);
  if (own) {
    refuseTyped(typed, domain, own);
    return own;
  }

  if (typed !== undefined) {
    return serverFrom(typed, address);
  }

  const found = await throughMx(d, address, domain);
  const offered = found ? `\n  Its mail goes to ${found.key}, whose server is ${typedForm(found.server)}.` : "";
  // Its login is found at the server's host, so it is not asked for here.
  const ask = `No published settings for ${domain}. Its IMAP server, as host:port (add " starttls" after a plain port)?${offered}`;
  return serverFrom(await io.ask("imap", ask), address);
}

// A yes or a no given for a mailbox's archiving.
export function wanted(given: string): boolean {
  if (!YES_OR_NO.test(given)) {
    throw new ParcelError(`a mailbox's archiving takes y or n, not ${given}`);
  }

  return YES.test(given);
}

// The folder a received order's mail moves to: the one the server itself marks.
export function archiveOf(folders: ReturnType<typeof foldersFrom>, name: string): string {
  if (!folders.archive) {
    throw new ParcelError(`mailbox ${name}'s server marks no archive folder: there is nowhere to move its mail to`);
  }

  return folders.archive;
}

// What the server of the mailbox `name` lists, signed in to through himalaya's `config`.
export async function foldersOf(config: string, name: string): Promise<ReturnType<typeof foldersFrom>> {
  const listing = JSON.parse(new TextDecoder().decode(await himalaya(config, ["-a", name, "--json", "imap", "list", "--all"]))) as {
    mailboxes: Listed[];
  };
  return foldersFrom(listing.mailboxes);
}

// Runs `work` on himalaya's config for a profile that is not written yet, both in a folder of this
// run's own: himalaya asks secret.ts for the password, which finds the mailbox in a profile on disk,
// and two mailboxes added at once would share the usual config.
async function onTrial<T>(text: string, profile: Profile, work: (config: string) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(ensureCacheDir(), "trial-"));
  try {
    const [trial, config] = [join(folder, "profile.toml"), join(folder, "himalaya.toml")];
    writeOwnerOnly(trial, text);
    writeOwnerOnly(config, himalayaConfig(profile, trial));
    return await work(config);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// himalaya's words for a password the server refused (3.0.0, seen 26-12-2026). A server that says it
// cannot tell for now (RFC 5530's codes, or Gmail's own words) has refused none.
const SIGN_IN_REFUSED = "IMAP AUTHENTICATE ";
const CANNOT_TELL = /\[(UNAVAILABLE|INUSE|LIMIT)\]|too many/i;
const refusedPassword = ({ message }: ParcelError): boolean => message.includes(SIGN_IN_REFUSED) && !CANNOT_TELL.test(message);

// The mailbox of the profile that is the login `server` names, in any case of it.
const twinOf = (d: Draft, server: Server): Mailbox | undefined =>
  d
    .profile!.mailboxes.filter(overImap)
    .find((m) => serverAt(m.imap) === serverAt(server.imap) && m.user.toLowerCase() === server.user.toLowerCase());

// Where a domain of Google Workspace sends its mail.
const GOOGLES_MX = /(^|\.)(google|googlemail)\.com$/;

// One mailbox, from its address: its server, the programs it runs, its password (found at its
// provider's app-password page or its server, else the item --login names), its folders, an
// envelope from each as proof, then its table. False when it was left out. One whose Gmail the
// session itself reaches needs none of these (gmail-step.ts). `command`: this command as it was
// given, but for its --gmail.
export async function addMailbox(io: Io, d: Draft, address: string, domain: string, command: string): Promise<boolean> {
  takesTable(d, "mailboxes", "[[mailboxes]]");
  const googles = async (): Promise<boolean> => isGmail(domain) || GOOGLES_MX.test((await mxOf(d, domain)) ?? "");
  if (await throughSession(io, d, { address, domain, command }, googles)) {
    return true;
  }

  const server = await serverFor(io, d, address, domain);
  if (!server) {
    throw new ParcelError(`--imap ${JSON.stringify(io.given("imap"))} is no server as host:port, such as imap.example.com:993`);
  }

  refuseTwin(address, twinOf(d, server));

  // Before anything is asked: a Bridge that is not running can refuse the mailbox outright.
  const bridge = server.imap === BRIDGE.imap;
  const cert = bridge ? await bridgeCert(d) : null;
  await installWithBrowser(io, d, MAIL_PROGRAMS);
  const have = d.profile!.mailboxes.map((m) => m.name);
  const name = mailboxName(domain, have);
  const { takes, sites } = appPasswordOf(server);
  const found = await foundLogin(io, d, { what: address, sites, purpose: "mail", mailbox: { user: server.user, takes } });
  const password = await loginOf(io, d, found, mailLogin(address, takes));
  if (!password) {
    return false;
  }

  // Before the password meets the server: the item is this mailbox's.
  await ensureMailboxes(d.profile!.secrets, [{ user: server.user, password }]);

  const box = (search: string[], archive: string | null): string =>
    table("[[mailboxes]]", {
      name,
      imap: server.imap,
      starttls: server.starttls || null,
      cert: bridge ? BRIDGE_CERT : undefined,
      user: server.user,
      password,
      search,
      archive,
    });
  if (cert !== null) {
    writeOwnerOnly(certPath(d), cert);
  }

  // Signed in once to list its folders, then the proof: one envelope from each folder searched. On
  // [secrets] and this mailbox alone, which is all its password is read by: the rest of the profile
  // may name files beside it (a look), and the trial's folder has none.
  const { secrets } = Bun.TOML.parse(d.text) as { secrets: Record<string, Value> };
  const trial = append(table("[secrets]", secrets), box(["INBOX"], null));
  const folders = await onTrial(trial, parse(d, trial), async (config) => {
    const listed = await foldersOf(config, name).catch((e) => {
      throw e instanceof ParcelError && refusedPassword(e) ? new ParcelError(`${e.message}. ${wrongPassword(takes)}`) : e;
    });
    const candidate = parse(d, append(d.text, box(listed.search, null)));
    return said(io, await mailbox(config, candidate.mailboxes.filter(overImap).at(-1)!, candidate.secrets)) ? listed : null;
  });
  if (!folders) {
    return false;
  }

  // Archiving is off unless asked for: `--archive y` here, or `set mailboxes.<name>.archive y` later.
  const archive = wanted(io.given("archive") ?? "n") ? archiveOf(folders, name) : null;
  save(d, (text) => append(text, box(folders.search, archive)));
  return true;
}
