// mailbox-step.ts — adding a mailbox: its server, its login and its folders.

import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { MAIL_PROGRAMS, mailbox, mailConfig } from "./checks.ts";
import { ParcelError } from "../core/errors.ts";
import { writeOwnerOnly } from "../core/files.ts";
import { himalaya } from "../mail/mail-driver.ts";
import { run } from "../core/proc.ts";
import type { Profile } from "../core/profile.ts";
import { append, table } from "../core/profile-text.ts";
import { ensureMailboxes } from "../managers/secrets.ts";
import type { Io } from "./setup-io.ts";
import {
  appPasswordOf,
  autoconfigUrl,
  BRIDGE,
  foldersFrom,
  imapFromAutoconfig,
  isProton,
  type Listed,
  mailboxName,
  oauthOnly,
  type Server,
  serverFrom,
} from "./setup-mail.ts";
import { type Draft, YES, YES_OR_NO, parse, said, save } from "./draft.ts";
import { installStep } from "./install-step.ts";
import { foundLogin, loginOf } from "./login-step.ts";

const BRIDGE_CERT = "bridge-cert.pem";
const AUTOCONFIG_TIMEOUT_MS = 10_000;
// Replaces the autoconfig's address, for the sealed tests; whoever sets the environment is trusted.
const AUTOCONFIG_ENV = "AMANATI_AUTOCONFIG_URL";

// The Bridge's own certificate, read off the Bridge on this machine and kept beside the profile.
async function bridgeCert(d: Draft): Promise<string> {
  const path = join(dirname(d.path), BRIDGE_CERT);
  if (!existsSync(path)) {
    const at = new URL(BRIDGE.imap).host;
    const shown = await run(["openssl", "s_client", "-starttls", "imap", "-connect", at]);
    const pem = await run(["openssl", "x509", "-outform", "PEM"], { stdin: shown.out });
    if (pem.code !== 0 || !pem.out.includes("BEGIN CERTIFICATE")) {
      throw new ParcelError(
        `Proton Mail is read through its Bridge, which needs a paid Proton Mail plan, and no Bridge answered on ${at}: start it, then run this again`,
      );
    }

    writeOwnerOnly(path, pem.out);
  }

  return BRIDGE_CERT;
}

// What a mailbox's login question is about: where the provider makes its app password, if known.
const mailLogin = (address: string, page: string | null): [string, string, string?] =>
  page ? [address, "its password", `An app password, made at ${page}.`] : [address, "its password"];

// The mailbox's server: the Bridge for a Proton address, else the one its provider publishes, else
// the one typed. Asked first, as what can refuse a mailbox outright: a Bridge not running, a
// provider that takes no password.
async function serverFor(io: Io, d: Draft, address: string, domain: string): Promise<(Server & { cert?: string }) | null> {
  if (isProton(domain)) {
    return { ...BRIDGE, user: address, cert: await bridgeCert(d) };
  }

  const url = d.env[AUTOCONFIG_ENV] ? `${d.env[AUTOCONFIG_ENV]}/${domain}` : autoconfigUrl(domain);
  const xml = await fetch(url, { signal: AbortSignal.timeout(AUTOCONFIG_TIMEOUT_MS) }).then(
    (r) => (r.ok ? r.text() : ""),
    () => "",
  );
  if (oauthOnly(xml)) {
    throw new ParcelError(
      `${domain} opens to no password over IMAP, an app password included (OAuth only; Outlook.com since 16-09-2024), and these scripts sign in no other way: hand over each order's invoice PDF, or forward its mail to a mailbox that takes an app password`,
    );
  }

  const published = imapFromAutoconfig(xml, address);
  if (published) {
    return published;
  }

  // Its login is found at the server's host, so it is not asked for here.
  const ask = `No published settings for ${domain}. Its IMAP server, as host:port (add " starttls" after a plain port)?`;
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

// What a mailbox's server lists, signed in as the profile `p` says.
export async function foldersOf(p: Profile, name: string): Promise<ReturnType<typeof foldersFrom>> {
  const listing = JSON.parse(new TextDecoder().decode(await himalaya(mailConfig(p), ["-a", name, "--json", "imap", "list", "--all"]))) as {
    mailboxes: Listed[];
  };
  return foldersFrom(listing.mailboxes);
}

// One mailbox, from its address: its server, the programs it runs, its password (found at its
// provider's app-password page or its server, else the item --login names), its folders, an
// envelope from each as proof, then its table. False when it was left out.
export async function addMailbox(io: Io, d: Draft, address: string, domain: string): Promise<boolean> {
  const server = await serverFor(io, d, address, domain);
  if (!server) {
    throw new ParcelError("that is not host:port");
  }

  await installStep(io, d, MAIL_PROGRAMS);
  const have = d.profile!.mailboxes.map((m) => m.name);
  const name = mailboxName(domain, have);
  const { page, sites } = appPasswordOf(server);
  const found = await foundLogin(io, d, { what: address, sites, purpose: "mail", mailbox: { user: server.user, page } });
  const password = await loginOf(io, d, found, mailLogin(address, page));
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
      cert: server.cert,
      user: server.user,
      password,
      search,
      archive,
    });
  // Signed in once to list its folders, then the proof: one envelope from each folder searched.
  const folders = await foldersOf(parse(d, append(d.text, box(["INBOX"], null))), name);
  const candidate = parse(d, append(d.text, box(folders.search, null)));
  if (!said(io, await mailbox(mailConfig(candidate), candidate.mailboxes.at(-1)!, candidate.secrets))) {
    return false;
  }

  // Archiving is off unless asked for: `--archive y` here, or `set mailboxes.<name>.archive y` later.
  const archive = wanted(io.given("archive") ?? "n") ? archiveOf(folders, name) : null;
  save(d, append(d.text, box(folders.search, archive)));
  return true;
}
