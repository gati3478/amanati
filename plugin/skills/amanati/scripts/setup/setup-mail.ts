// setup-mail.ts — what setup works out for a mailbox without asking: its IMAP server from the
// provider's published autoconfig (Thunderbird's database, asked by domain, format read
// 25-11-2026), for a domain that publishes none asked by the host its mail goes to; where its app
// password is made and found, its folders from the marks the server itself gives them (RFC 6154),
// and a name. Pure.

export type Server = { imap: string; starttls: boolean; user: string };

// One folder of `himalaya imap list --all --json`: its name and the server's marks on it.
export type Listed = { name: string; attributes: string[] };

export function addressParts(address: string): { local: string; domain: string } | null {
  const parts = address.trim().split("@");
  return parts.length === 2 && parts[0] && /^[^.\s]+(\.[^.\s]+)+$/.test(parts[1]!)
    ? { local: parts[0], domain: parts[1]!.toLowerCase() }
    : null;
}

// Asked by domain alone: the address never leaves the machine.
export const autoconfigUrl = (domain: string): string => `https://autoconfig.thunderbird.net/v1.1/${domain}`;

// A domain's MX, as `node:dns` gives it.
export type MxRecord = { priority: number; exchange: string };

// The host a domain's mail goes to: the MX of lowest preference, or null. A null MX (RFC 7505: no
// host) says the domain takes no mail.
export function preferredMx(records: readonly MxRecord[]): string | null {
  const hosts = records.filter((r) => r.exchange).sort((a, b) => a.priority - b.priority);
  return hosts[0]?.exchange.replace(/\.$/, "").toLowerCase() ?? null;
}

// The domains a provider's settings are asked under for an MX host, nearest first, down to two
// labels; the host's first label is the machine's: aspmx.l.google.com gives l.google.com, then
// google.com. None under the address's own domain, which hosts its own mail then.
export function mxDomains(host: string, domain: string): string[] {
  if (host === domain || host.endsWith(`.${domain}`)) {
    return [];
  }

  const labels = host.split(".");
  const first = labels.length > 2 ? 1 : 0;
  return labels.slice(first, -1).map((_, i) => labels.slice(first + i).join("."));
}

// Proton serves IMAP only through its Bridge, on this machine, under a certificate of its own.
const PROTON_DOMAINS = ["proton.me", "protonmail.com", "protonmail.ch", "pm.me"];
export const isProton = (domain: string): boolean => PROTON_DOMAINS.includes(domain);
export const BRIDGE = { imap: "imap://127.0.0.1:1143", starttls: true } as const;

const HOST = /^[a-z0-9.-]+$/i;
const PORT = /^\d{1,5}$/;
const tag = (xml: string, name: string): string => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim() ?? "";

function server(host: string, port: string, starttls: boolean, user: string): Server | null {
  const imap = `${starttls ? "imap" : "imaps"}://${host}:${port}`;
  return HOST.test(host) && PORT.test(port) && URL.canParse(imap) ? { imap, starttls, user } : null;
}

const imapBlock = (xml: string): string | undefined => /<incomingServer type="imap">([\s\S]*?)<\/incomingServer>/.exec(xml)?.[1];
const OAUTH = "OAuth2";

// Whether the IMAP server an autoconfig answer names states OAuth2 as its only sign-in: no password,
// an app password included, opens such a mailbox (Outlook.com since 16-09-2024).
export function oauthOnly(xml: string): boolean {
  const ways = [...(imapBlock(xml) ?? "").matchAll(/<authentication>([^<]*)<\/authentication>/g)].map((m) => m[1]!.trim());
  return ways.length > 0 && ways.every((w) => w === OAUTH);
}

// The IMAP server an autoconfig answer names, or null: none there, or one that would take the
// password unencrypted.
export function imapFromAutoconfig(xml: string, address: string): Server | null {
  const block = imapBlock(xml);
  const parts = addressParts(address);
  if (!block || !parts) {
    return null;
  }

  const socket = tag(block, "socketType");
  if (socket !== "SSL" && socket !== "STARTTLS") {
    return null;
  }

  const user = tag(block, "username").replace("%EMAILADDRESS%", address).replace("%EMAILLOCALPART%", parts.local);
  return server(tag(block, "hostname"), tag(block, "port"), socket === "STARTTLS", user || address);
}

// Each provider's app-password page, by its IMAP host: the page its own help names. Only pages
// read live are here; any other provider gets the host to store its password under, and no link.
const APP_PASSWORD_PAGES: Readonly<Record<string, string>> = {
  // 15-12-2026, Google's help, answer 185833.
  "imap.gmail.com": "https://myaccount.google.com/apppasswords",
  // 15-12-2026, Apple's support article 102654.
  "imap.mail.me.com": "https://account.apple.com",
  // 15-12-2026, Yahoo's help, SLN15241.
  "imap.mail.yahoo.com": "https://login.yahoo.com/account/security",
  // 15-12-2026, Fastmail's own help on app passwords.
  "imap.fastmail.com": "https://app.fastmail.com/settings/security",
};

// Which password a mailbox takes: an app password made at `page`, the one Proton's Bridge shows
// (`bridge`), or neither known.
export type MailPassword = { page: string | null; bridge: boolean };
export const BRIDGE_PASSWORD = "the password Proton Mail Bridge shows for this mailbox, not your Proton one";

// A mailbox's password: which it takes; and the sites a login for it is found at, the page's host
// first (where an app password's item points), then the IMAP host (the Bridge's loopback), each once.
export function appPasswordOf(server: Pick<Server, "imap">): { takes: MailPassword; sites: string[] } {
  const host = new URL(server.imap).hostname.toLowerCase();
  const page = APP_PASSWORD_PAGES[host] ?? null;
  return {
    takes: { page, bridge: server.imap === BRIDGE.imap },
    sites: [...new Set([...(page ? [new URL(page).hostname] : []), host])],
  };
}

// What is said of a password the server refused.
export const wrongPassword = ({ page, bridge }: MailPassword): string =>
  bridge
    ? `It takes ${BRIDGE_PASSWORD}`
    : page
      ? `It takes an app password, made at ${page}, not the one you sign in to its site with`
      : "Many providers take only an app password here, made in the account's own settings, not the one you sign in to the site with";

// A server the user typed: "host:port", with "starttls" after it for a plain connection upgraded.
export function serverFrom(typed: string, address: string): Server | null {
  const [where = "", mode] = typed.trim().split(/\s+/);
  const [host, port = ""] = where.split(":");
  return server(host!, port, mode?.toLowerCase() === "starttls", address);
}

// A server as it is typed, the form `serverFrom` reads: "host:port", " starttls" after it where set.
export function typedForm(server: Pick<Server, "imap" | "starttls">): string {
  return `${new URL(server.imap).host}${server.starttls ? " starttls" : ""}`;
}

// The first label of the domain, as a himalaya account name; a second mailbox there is numbered.
export function mailboxName(domain: string, taken: string[]): string {
  const base =
    domain
      .split(".")[0]!
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "") || "mail";
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}${n}`;
    if (!taken.includes(name)) {
      return name;
    }
  }
}

const INBOX = "INBOX";
const ARCHIVE_NAME = "archive";

// The folders the mail search reads, and where a received order's mail could be archived. With an
// all-mail folder, that and the trash hold everything; without one, the inbox, the archive and the
// trash do. Processed order mail is archived or deleted, so both are searched.
export function foldersFrom(listed: Listed[]): { search: string[]; archive: string | null } {
  const usable = listed.filter((f) => !f.attributes.includes("\\Noselect"));
  const marked = (mark: string): string | undefined => usable.find((f) => f.attributes.includes(mark))?.name;
  const all = marked("\\All");
  const trash = marked("\\Trash");
  const archive = marked("\\Archive") ?? usable.find((f) => f.name.toLowerCase() === ARCHIVE_NAME)?.name;
  const inbox = usable.find((f) => f.name.toUpperCase() === INBOX)?.name ?? INBOX;

  return all
    ? { search: [all, ...(trash ? [trash] : [])], archive: archive ?? all }
    : { search: [inbox, ...(archive ? [archive] : []), ...(trash ? [trash] : [])], archive: archive ?? null };
}
