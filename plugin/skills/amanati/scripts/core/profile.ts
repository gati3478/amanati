// profile.ts — the one file a user configures: password manager, logins, mailboxes, forwarders
// and their rulings, browser, and what an add-on keeps there. profile.toml in the config directory (dirs.ts), or wherever
// AMANATI_PROFILE points. Every key is checked on load: a misspelled one stops the run rather
// than turning into a silent default (an empty always-on list would drop insurance).

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { installedAddons } from "../addon/addon-files.ts";
import { isIsoDay } from "./calendar.ts";
import { MANAGERS, type Manager, type Secrets } from "../managers/credentials.ts";
import { cacheDir, dataDir, PROFILE_ENV, profilePath, SKILL_DIR } from "./dirs.ts";
import type { ForwarderProfile } from "../forwarders/forwarder.ts";
import { FORWARDER_TABLES } from "../forwarders/forwarders.ts";
import { PROVIDERS } from "../managers/managers.ts";
import type { DeclarePolicy } from "./invoice.ts";
import { OPENERS, type Opener, type Scripted } from "../forwarders/parcel-sources.ts";
import { chromiumAt } from "../setup/machine.ts";
import type { BrowserSettings } from "../browser/browser-launch.ts";
import { bool, fail, list, optionalStr, str, table, type Table } from "./toml-check.ts";
import type { ForwarderTable } from "../forwarders/forwarder-table.ts";

export { ProfileError } from "./toml-check.ts";

// A mailbox read over IMAP. `archive`: the folder a received order's mail moves to from `inbox`; none
// (the default) never moves mail.
export type ImapMailbox = {
  name: string;
  imap: string;
  starttls: boolean;
  cert: string | null;
  user: string;
  password: string;
  search: string[];
  inbox: string;
  archive: string | null;
  through?: undefined;
};

// `through` of a mailbox read through the Gmail the user connected to their harness, by the session's
// own Gmail tools (gmail-read.ts): no server, password or folder is named, and its mail is never moved.
export const GMAIL_TOOLS = "gmail-tools";
export type GmailMailbox = { name: string; through: typeof GMAIL_TOOLS; user: string };
export type Mailbox = ImapMailbox | GmailMailbox;

export const overImap = (m: Mailbox): m is ImapMailbox => m.through === undefined;
export const throughGmail = (m: Mailbox): m is GmailMailbox => m.through === GMAIL_TOOLS;

// What an add-on keeps in the profile (addon.ts): its own top-level tables, checked by `read`
// alone, which gets them as written, by name, beside the profile's forwarder ids. `byForwarder`
// names those of its tables keyed by forwarder id, whose keys setup's `set`
// writes. `moved`: a key it kept in a forwarder's table before 5.0.0, with the table it is in now;
// one still there is refused naming its new place. What `read` returns is kept in `parts` under its id.
export type ProfilePart = {
  id: string;
  tables: string[];
  byForwarder: string[];
  moved?: Record<string, string>;
  read(written: { tables: Table; forwarders: string[] }): unknown;
};

export type Profile = {
  dir: string;
  secrets: Secrets;
  tokenExpires: string | null; // the day the access token ends, as setup recorded it; doctor counts down to it
  dashboardUrl: string | null; // the user's own page (a claude.ai artifact) that takes the export
  dashboardOffer: boolean; // no such page yet, and none declined: a harness that can make one offers it
  dashboardLook: string | null; // the look file the local page wears, when not the shipped one
  declare: DeclarePolicy | null; // [declare]: null only in a profile with no forwarder that files
  browser: BrowserSettings; // userDataDir only where [browser] names one: a profile without reads as before
  amazon: { login: string } | null; // null without [amazon]: no Amazon orders are read
  forwarders: ForwarderProfile[]; // every [forwarders.<id>] table, a scripted forwarder's included
  scripted: Scripted[]; // each scripted forwarder, opened (parcel-sources.ts), in the profile's order: its settings stay there
  parts: Map<string, unknown>; // by add-on: what each read from its own keys (ProfilePart)
  ledgerPath: string;
  mailboxes: Mailbox[];
};

const DEFAULT_CDP_URL = "http://127.0.0.1:9333";
const LEDGER_FILE = "ledger.jsonl";
const PASS_SESSION_DIR = "pass-session"; // in the cache: a token signs it in again
const DEFAULT_INBOX = "INBOX";
// A mailbox name becomes a bare TOML key in himalaya's config.
const MAILBOX_NAME = /^[a-z0-9_-]+$/;

// A path from the profile: "~/" is the home directory, a relative one is the profile's folder.
const filePath = (p: string, dir: string): string =>
  p.startsWith("~/") ? join(homedir(), p.slice(2)) : isAbsolute(p) ? p : resolve(dir, p);

const LOOKS = join(SKILL_DIR, "dashboard", "looks");

// `look`: a look shipped in dashboard/looks by its name, or a file of the user's own.
function lookFile(look: string, dir: string): string {
  const shipped = join(LOOKS, `${look}.json`);
  if (existsSync(shipped)) {
    return shipped;
  }

  const own = filePath(look, dir);
  if (!existsSync(own)) {
    fail(
      `dashboard.look: no look named ${look} (shipped: ${readdirSync(LOOKS)
        .map((f) => f.replace(/\.json$/, ""))
        .toSorted()
        .join(", ")}), and no file at ${own}`,
    );
  }

  return own;
}

// A web address and nothing after it: hooks/stop.sh shows it to a later session, which would read
// words there as the hook's own.
const PAGE_ADDRESS = /^https:\/\/[\w.-]+(:\d+)?([/?#][\w.~%/?#=&:@+,-]*)?$/;

function pageAddress(written: unknown): string {
  const url = str(written, "dashboard.url");
  if (!PAGE_ADDRESS.test(url)) {
    fail("dashboard.url is the page's address alone, as the browser shows it: https://, and no spaces or quotes");
  }

  return url;
}

// [dashboard]: the address of the user's own page, or `artifact = false`, the user's no to one;
// and the look the local page wears.
function dashboard(written: unknown, dir: string): Pick<Profile, "dashboardUrl" | "dashboardOffer" | "dashboardLook"> {
  if (written === undefined) {
    return { dashboardUrl: null, dashboardOffer: true, dashboardLook: null };
  }

  const { url, artifact, look } = table(written, "dashboard", [], ["url", "artifact", "look"]);
  const dashboardLook = look === undefined ? null : lookFile(str(look, "dashboard.look"), dir);
  if (artifact !== undefined && artifact !== false) {
    fail("dashboard.artifact says only false (no page of the user's own is wanted): leave it out otherwise");
  }

  if (url === undefined && artifact === undefined && look === undefined) {
    fail("[dashboard] names a url or a look, or says artifact = false");
  }

  return {
    dashboardUrl: url === undefined ? null : pageAddress(url),
    dashboardOffer: url === undefined && artifact === undefined,
    dashboardLook,
  };
}

// `data` is where the ledger goes when the profile names no path.
// `registry`: the forwarders with a script, whose tables carry settings (forwarders.ts).
// `addons`: the installed add-ons' parts; a key none of them owns is as unknown as any other.
// `openers`: what opens a scripted forwarder; a table none of them reads is only read.
export function parseProfile(
  text: string,
  dir: string,
  data: string = dataDir(),
  registry: Readonly<Record<string, ForwarderTable>> = FORWARDER_TABLES,
  cache: string = cacheDir(),
  addons: readonly ProfilePart[] = [],
  openers: readonly Opener[] = OPENERS,
): Profile {
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch (e) {
    fail(`not valid TOML: ${(e as Error).message}`);
  }

  const top = table(
    raw,
    "",
    ["secrets"],
    ["amazon", "mailboxes", "browser", "forwarders", "ledger", "dashboard", "declare", ...addons.flatMap((a) => a.tables)],
  );
  const secrets = table(top.secrets, "secrets", ["manager"], ["token_command", "token_expires", "account"]);
  const manager = secrets.manager as Manager;
  if (!MANAGERS.includes(manager)) {
    fail(`secrets.manager must be ${MANAGERS.join(" or ")}, got ${JSON.stringify(secrets.manager)}`);
  }

  if (
    secrets.token_expires !== undefined &&
    (secrets.token_command === undefined || !isIsoDay(str(secrets.token_expires, "secrets.token_expires")))
  ) {
    fail(
      secrets.token_command === undefined
        ? "secrets.token_expires needs secrets.token_command: it is the day that token ends"
        : `secrets.token_expires must be a day as YYYY-MM-DD, got ${JSON.stringify(secrets.token_expires)}`,
    );
  }

  const token =
    secrets.token_command === undefined
      ? null
      : { command: list(secrets.token_command, "secrets.token_command", str), sessionDir: join(cache, PASS_SESSION_DIR) };

  // An account as 1Password takes it: a sign-in address, an id or a shorthand, never an option.
  const account = secrets.account === undefined ? undefined : str(secrets.account, "secrets.account");
  if (account !== undefined && !PROVIDERS[manager].accounts) {
    fail(`secrets.account is 1Password's: ${PROVIDERS[manager].name} reads one account`);
  }

  if (account !== undefined && !ACCOUNT.test(account)) {
    fail(`secrets.account must be an account's sign-in address, id or shorthand, got ${JSON.stringify(account)}`);
  }

  const ref = (v: unknown, at: string): string => {
    const r = str(v, at);
    const problem = PROVIDERS[manager].refProblem(r, at);
    if (problem) {
      fail(problem);
    }

    return r;
  };

  const browser = top.browser === undefined ? {} : table(top.browser, "browser", [], ["cdp_url", "chromium", "user_data_dir"]);
  // The folder of the browser's profile of its own (D14), which setup writes for a new profile.
  const userDataDir = browser.user_data_dir === undefined ? undefined : str(browser.user_data_dir, "browser.user_data_dir");
  if (userDataDir !== undefined && !isAbsolute(userDataDir)) {
    fail(`browser.user_data_dir must be an absolute path, got ${JSON.stringify(userDataDir)}`);
  }

  const amazon = top.amazon === undefined ? null : { login: ref(table(top.amazon, "amazon", ["login"]).login, "amazon.login") };
  const forwarderTables = top.forwarders === undefined ? {} : table(top.forwarders, "forwarders", [], Object.keys(top.forwarders as Table));
  const forwarders: ForwarderProfile[] = [];
  const opened = new Map<string, Scripted>();
  const readSecrets: Secrets = { manager, token, ...(account ? { account } : {}) };
  const moved = addons.flatMap((a) => Object.entries(a.moved ?? {}));
  for (const [id, v] of Object.entries(forwarderTables)) {
    const at = `forwarders.${id}`;
    const left = moved.find(([key]) => (v as Table)[key] !== undefined);
    if (left) {
      fail(`${at}.${left[0]} is now ${left[1]}.${id}`);
    }

    const scripted = registry[id];
    const t = scripted
      ? table(v, at, ["name", ...scripted.required], ["room_codes", ...scripted.optional])
      : table(v, at, ["name", "room_codes"]);
    const roomCodes = t.room_codes === undefined ? [] : list(t.room_codes, `${at}.room_codes`, str);
    forwarders.push({ id, name: str(t.name, `${at}.name`), roomCodes });
    // An opener speaks for its own table's reading (a copy with other defaults reads the same):
    // under another reading of its name, that reading stands and nothing is opened.
    const open = openers.find((o) => o.id === id && o.table.parse === scripted?.parse);
    if (open) {
      opened.set(id, open.open(t, at, roomCodes, ref, readSecrets));
    } else if (scripted) {
      scripted.parse(t, at, roomCodes, ref);
    }
  }

  // What is declared is the user's own ruling, so a forwarder that files needs it said: no default.
  const declared = top.declare === undefined ? null : table(top.declare, "declare", ["shipping", "gift_cards"]);
  const filing = forwarders.find((f) => registry[f.id]);
  if (filing && !declared) {
    fail(
      `[declare] is required with [forwarders.${filing.id}]: shipping = true or false (are postage and its tax declared? the law counts them), gift_cards = true or false (is what a gift card, store credit or points paid declared? customs counts it)`,
    );
  }

  const ledger = top.ledger === undefined ? {} : table(top.ledger, "ledger", [], ["path"]);
  const ledgerPath = ledger.path === undefined ? join(data, LEDGER_FILE) : filePath(str(ledger.path, "ledger.path"), dir);

  const mailboxes =
    top.mailboxes === undefined
      ? []
      : list(top.mailboxes, "mailboxes", (x, at): Mailbox => {
          const through = (x as Table | null)?.through;
          const t =
            through === undefined
              ? table(x, at, ["name", "imap", "user", "password", "search"], ["starttls", "cert", "inbox", "archive"])
              : table(x, at, ["name", "through", "user"]);
          const name = str(t.name, `${at}.name`);
          if (!MAILBOX_NAME.test(name)) {
            fail(`${at}.name must be lowercase letters, digits, - or _, got ${name}`);
          }

          if (through !== undefined) {
            return through === GMAIL_TOOLS
              ? { name, through, user: str(t.user, `${at}.user`) }
              : fail(`${at}.through must be "${GMAIL_TOOLS}", got ${JSON.stringify(through)}`);
          }

          if (t.starttls !== undefined && typeof t.starttls !== "boolean") {
            fail(`${at}.starttls must be true or false`);
          }

          const cert = t.cert === undefined ? null : str(t.cert, `${at}.cert`);

          return {
            name,
            imap: str(t.imap, `${at}.imap`),
            starttls: t.starttls === true,
            cert: cert && filePath(cert, dir),
            user: str(t.user, `${at}.user`),
            password: ref(t.password, `${at}.password`),
            search: list(t.search, `${at}.search`, str),
            inbox: optionalStr(t.inbox, `${at}.inbox`, DEFAULT_INBOX),
            archive: t.archive === undefined ? null : str(t.archive, `${at}.archive`),
          };
        });

  const twice = mailboxes.find((m, i) => mailboxes.findIndex((n) => n.name === m.name) !== i);
  if (twice) {
    fail(`mailbox "${twice.name}" twice`);
  }

  const only = (t: Table, keys: string[]): Table => Object.fromEntries(keys.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]));
  const parts = new Map(
    addons.map((a) => [
      a.id,
      a.read({
        tables: only(top, a.tables),
        forwarders: forwarders.map((f) => f.id),
      }),
    ]),
  );

  return {
    dir,
    secrets: readSecrets,
    tokenExpires: secrets.token_expires === undefined ? null : str(secrets.token_expires, "secrets.token_expires"),
    ...dashboard(top.dashboard, dir),
    declare: declared && {
      shipping: bool(declared.shipping, "declare.shipping"),
      giftCards: bool(declared.gift_cards, "declare.gift_cards"),
    },
    browser: {
      cdpUrl: optionalStr(browser.cdp_url, "browser.cdp_url", DEFAULT_CDP_URL).replace(/\/+$/, ""),
      chromium: optionalStr(browser.chromium, "browser.chromium", chromiumAt(process.platform, existsSync)),
      ...(userDataDir === undefined ? {} : { userDataDir }),
    },
    amazon,
    forwarders,
    scripted: [...opened.values()],
    parts,
    ledgerPath,
    mailboxes,
  };
}

// A forwarder that files makes [declare] required, so its command always finds one.
export const declarePolicy = (p: Profile): DeclarePolicy => p.declare ?? fail("[declare] is missing: it says what is declared");

export async function loadProfile(env: Record<string, string | undefined>): Promise<Profile> {
  const path = profilePath(env);
  const file = Bun.file(path);
  if (!(await file.exists())) {
    fail(`no profile at ${path}${env[PROFILE_ENV] ? ` (${PROFILE_ENV})` : ""}`);
  }

  return parseProfile(
    await file.text(),
    dirname(path),
    dataDir(env),
    FORWARDER_TABLES,
    cacheDir(env),
    (await installedAddons()) as ProfilePart[],
  );
}

const ACCOUNT = /^[\w@][\w.@-]*$/;
