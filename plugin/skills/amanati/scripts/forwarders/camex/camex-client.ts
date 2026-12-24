// camex-client.ts — a Camex (camex.ge) account through its web pages: a server-rendered site with
// no API, official or otherwise. It signs in, reads the parcel tabs and a parcel's declaration,
// and holds the two writes of a filing: the declaration form and the invoice upload. Every other
// address the site's scripts call is in docs/forwarders/camex.md, so none is requested by accident:
// several change something with a plain GET.
//
// Auth: POST ?module=login {username, password, submited=1} -> 302 to ?module=profile, with session
// cookies. The login is read from the profile's password manager (secrets.ts). Camex keeps one
// session per account: a sign-in ends the one before, another script's included (seen 24-12-2026).
// So the scripts share one, kept in ~/.cache/amanati/camex.json (0600) with the profile, login and
// address it was made with, and sign in only once it has ended or one of the three is another.

import { CAMEX_TABLE, type CamexSettings } from "./camex-profile.ts";
import {
  CAMEX_ID,
  parseDeclForm,
  parseStored,
  parseTab,
  TABS,
  type CamexParcel,
  type DeclForm,
  type StoredDeclaration,
} from "./camex-rules.ts";
import type { Secrets } from "../../managers/credentials.ts";
import { AmbiguousWrite, ParcelError, Refusal } from "../../core/errors.ts";
import { keepSignIn, keptSignIn } from "../../core/cache.ts";
import { credentialSource, readSecret } from "../../managers/secrets.ts";

const SESSION_FILE = "camex.json";
const COOKIES = "cookies"; // its field there
// How many sessions a read may find ended: the kept one, one that a script beside it opened since,
// and its own.
const SESSIONS = 3;
const REQUEST_TIMEOUT_MS = 30_000;
const MS_PER_S = 1_000;
const HTTP_FOUND = 302;
const LOGIN = "?module=login&lang=en";
const PROFILE = "?module=profile&lang=en";
const DECLARE = "?module=predeclare";
const UPLOAD = "?module=upload";
const INVOICE = "?module=invoice";
// The two JSON reads answer "Error!" to a request that does not say it is the page's own script.
const FROM_PAGE = { "X-Requested-With": "XMLHttpRequest" };
// The cookie every answer on an ended session deletes: a tab's redirect to the sign-in, and the
// JSON reads' empty page, which a parcel in the history answers too, deleting nothing.
const SESSION_ENDED = /^hash=deleted;/;
// What Cloudflare marks its "Just a moment..." page with, sent in place of the site's own answer.
const CHALLENGE = { header: "cf-mitigated", value: "challenge" };
// What ?module=predeclare answers a write with.
const DECLARED = "1";
const TRACK_EXISTS = "2";

const signedOut = (res: Response): boolean => res.status === HTTP_FOUND || res.headers.getSetCookie().some((c) => SESSION_ENDED.test(c));

export class Camex {
  private ended: string | null = null; // the last session Camex ended, never sent again
  private page: string | null = null; // the last tab read: every tab carries the declaration form

  constructor(
    readonly settings: CamexSettings,
    private readonly secrets: Secrets,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS,
  ) {}

  // Redirects are never followed: a 302 is itself the answer (signed in, or the session ended).
  private async reach(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.ask(path, init);
    if (res.headers.get(CHALLENGE.header) === CHALLENGE.value) {
      throw new ParcelError(
        `${CAMEX_TABLE.site} is checking that its visitors are human (Cloudflare), and a script cannot answer that: try again later, or use the site in a browser. It says nothing about your login`,
      );
    }

    return res;
  }

  private async ask(path: string, init: RequestInit): Promise<Response> {
    try {
      const res = await fetch(this.settings.api + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(this.timeoutMs) });
      // The body is read here too: one that breaks off midway is no answer either.
      return new Response(res.body && (await res.bytes()), res);
    } catch (e) {
      const what = path.split("&")[0];
      throw new ParcelError(
        (e as Error).name === "TimeoutError"
          ? `Camex did not answer ${what} within ${this.timeoutMs / MS_PER_S} s`
          : `cannot reach ${this.settings.api}: ${(e as Error).message}`,
      );
    }
  }

  async login(): Promise<string> {
    const source = credentialSource(this.secrets, this.settings.login, { sites: [CAMEX_TABLE.site] });
    const username = await readSecret(source, "login", { forwarder: CAMEX_ID });
    const password = await readSecret(source, "password", { forwarder: CAMEX_ID });
    const res = await this.reach(LOGIN, { method: "POST", body: new URLSearchParams({ username, password, submited: "1" }) });
    // Each name once, at the last value it was set to, as a browser keeps it.
    const pairs = res.headers.getSetCookie().map((c) => c.split(";")[0]!);
    const byName = new Map(pairs.map((p) => [p.split("=")[0], p]));
    // Signed in is the redirect to the profile; anything else is the form again. The page is not
    // quoted: it may echo the login.
    if (!(res.headers.get("location") ?? "").includes("module=profile")) {
      throw new ParcelError(`Camex refused the sign-in (HTTP ${res.status}): check the login item ${this.settings.login}`);
    }

    if (!byName.size) {
      throw new ParcelError(`Camex took the sign-in but set no session cookie (HTTP ${res.status}): its sign-in has changed`);
    }

    const cookies = [...byName.values()].join("; ");
    keepSignIn(SESSION_FILE, this.settings, COOKIES, cookies);
    return cookies;
  }

  // The kept session, read at each request: another script may have opened a newer one.
  private async session(): Promise<string> {
    const kept = keptSignIn(SESSION_FILE, this.settings, COOKIES);
    return kept !== null && kept !== this.ended ? kept : this.login();
  }

  // A read, asked again on another session when Camex has ended the one it was sent with. Only a
  // read: a write on an ended session may have been applied.
  private async read(path: string, what: string, headers: Record<string, string> = {}): Promise<Response> {
    for (let i = 0; i < SESSIONS; i++) {
      const cookies = await this.session();
      const res = await this.reach(path, { headers: { Cookie: cookies, ...headers } });
      if (!signedOut(res)) {
        return res;
      }

      this.ended = cookies;
    }

    throw new ParcelError(`Camex ended ${SESSIONS} sessions in a row before ${what}: run it again`);
  }

  // Every parcel the account shows, each tab read whole (camex-rules.ts refuses a tab that is not).
  // One tab after another: the site answers one session's requests in turn.
  async parcels(): Promise<CamexParcel[]> {
    const all: CamexParcel[] = [];
    for (const { tab } of TABS) {
      const res = await this.read(`${PROFILE}&t=${tab}`, `tab ${tab}`);
      if (!res.ok) {
        throw new ParcelError(`Camex's tab ${tab}: HTTP ${res.status}`);
      }

      this.page = await res.text();
      all.push(...parseTab(this.page, tab));
    }

    // The site can keep a parcel under "Received" after it was picked up: the profile says which.
    return all.map((p) => (this.settings.handedOver.includes(p.id) ? { ...p, stage: "delivered" as const } : p));
  }

  // The declaration form as the account's pages carry it today.
  async form(): Promise<DeclForm> {
    if (this.page === null) {
      await this.parcels();
    }

    return parseDeclForm(this.page!);
  }

  private async json(path: string): Promise<string> {
    const what = path.split("&")[0]!;
    const res = await this.read(path, what, FROM_PAGE);
    if (!res.ok) {
      throw new ParcelError(`Camex's ${what}: HTTP ${res.status}`);
    }

    return res.text();
  }

  // A parcel's declaration as Camex holds it; only for a parcel not yet handed over.
  async stored(id: number): Promise<StoredDeclaration> {
    return parseStored(await this.json(`${DECLARE}&id=${id}`), id);
  }

  // The invoice file Camex holds for a parcel not yet handed over, byte for byte as it was uploaded;
  // null when it gives a page in the file's place.
  async invoiceFile(id: number): Promise<Uint8Array | null> {
    const res = await this.read(`${INVOICE}&package_id=${id}`, INVOICE);
    if (!res.ok) {
      throw new ParcelError(`Camex's ${INVOICE}: HTTP ${res.status}`);
    }

    return (res.headers.get("content-disposition") ?? "").startsWith("attachment") ? res.bytes() : null;
  }

  // WRITES a declaration, new (`id` empty) or edited, as the site's own script sends the form.
  // "1" is done and "2" a refusal; any other answer, or none, may or may not have been applied.
  async declare(fields: Record<string, string>): Promise<void> {
    const cookies = await this.session();
    let answer: string;
    try {
      const res = await this.reach(DECLARE, {
        method: "POST",
        headers: { Cookie: cookies, ...FROM_PAGE },
        body: new URLSearchParams(fields),
      });
      answer = res.ok ? (await res.text()).trim() : `HTTP ${res.status}`;
    } catch (e) {
      throw new AmbiguousWrite((e as Error).message, "the declaration may or may not have been stored");
    }

    if (answer === TRACK_EXISTS) {
      throw new Refusal("Camex refused the declaration: Camex says a parcel with this track code already exists");
    }

    if (answer !== DECLARED) {
      throw new AmbiguousWrite(`Camex answered ${JSON.stringify(answer.slice(0, 80))}`, "the declaration may or may not have been stored");
    }
  }

  // WRITES a parcel's invoice file. Its answer does not say which file Camex keeps, whatever it is:
  // invoiceFile does.
  async uploadInvoice(id: number, track: string, file: Blob, name: string): Promise<void> {
    const cookies = await this.session();
    const body = new FormData();
    body.append("tracking", track);
    body.append("package_id", String(id));
    body.append("file", file, name);
    const res = await this.reach(UPLOAD, { method: "POST", headers: { Cookie: cookies, ...FROM_PAGE }, body });
    if (signedOut(res)) {
      throw new ParcelError("Camex ended the session before it, and may not have kept the file");
    }

    if (!res.ok) {
      throw new ParcelError(`Camex's invoice upload: HTTP ${res.status}`);
    }
  }
}
