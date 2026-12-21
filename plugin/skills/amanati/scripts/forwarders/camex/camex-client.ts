// camex-client.ts — a Camex (camex.ge) account through its web pages: a server-rendered site with
// no API, official or otherwise. It signs in, reads the parcel tabs and a parcel's declaration,
// and holds the two writes of a filing: the declaration form and the invoice upload. Every other
// address the site's scripts call is in forwarders/camex.md, so none is requested by accident:
// several change something with a plain GET.
//
// Auth: POST ?module=login {username, password, submited=1} -> 302 to ?module=profile, with session
// cookies. The login is read from the profile's password manager (secrets.ts). The session lives
// in this object only: nothing is cached, and signing in here does not sign the browser out.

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
import { credentialSource, readSecret } from "../../managers/secrets.ts";

const REQUEST_TIMEOUT_MS = 30_000;
const MS_PER_S = 1_000;
const HTTP_FOUND = 302;
const LOGIN = "?module=login&lang=en";
const PROFILE = "?module=profile&lang=en";
const DECLARE = "?module=predeclare";
const UPLOAD = "?module=upload";
const CHECK_INVOICE = "?module=check_invoice";
// The two JSON reads answer "Error!" to a request that does not say it is the page's own script.
const FROM_PAGE = { "X-Requested-With": "XMLHttpRequest" };
// What Cloudflare marks its "Just a moment..." page with, sent in place of the site's own answer.
const CHALLENGE = { header: "cf-mitigated", value: "challenge" };
// What ?module=predeclare answers a write with.
const DECLARED = "1";
const TRACK_EXISTS = "2";

export class Camex {
  private cookies: string | null = null;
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
      return await fetch(this.settings.api + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      const what = path.split("&")[0];
      throw new ParcelError(
        (e as Error).name === "TimeoutError"
          ? `Camex did not answer ${what} within ${this.timeoutMs / MS_PER_S} s`
          : `cannot reach ${this.settings.api}: ${(e as Error).message}`,
      );
    }
  }

  private async signIn(): Promise<string> {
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

    return [...byName.values()].join("; ");
  }

  // Every parcel the account shows, each tab read whole (camex-rules.ts refuses a tab that is not).
  // One tab after another: the site keeps one session per account.
  async parcels(): Promise<CamexParcel[]> {
    this.cookies ??= await this.signIn();
    const all: CamexParcel[] = [];
    for (const { tab } of TABS) {
      const res = await this.reach(`${PROFILE}&t=${tab}`, { headers: { Cookie: this.cookies } });
      if (!res.ok) {
        throw new ParcelError(
          res.status === HTTP_FOUND ? `Camex ended the session before tab ${tab}: run it again` : `Camex's tab ${tab}: HTTP ${res.status}`,
        );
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

  private async read(path: string): Promise<string> {
    this.cookies ??= await this.signIn();
    const res = await this.reach(path, { headers: { Cookie: this.cookies, ...FROM_PAGE } });
    if (!res.ok) {
      throw new ParcelError(`Camex's ${path.split("&")[0]}: HTTP ${res.status}`);
    }

    return res.text();
  }

  // A parcel's declaration as Camex holds it; only for a parcel not yet handed over.
  async stored(id: number): Promise<StoredDeclaration> {
    return parseStored(await this.read(`${DECLARE}&id=${id}`), id);
  }

  async invoiceOnFile(id: number): Promise<boolean> {
    const body = await this.read(`${CHECK_INVOICE}&id=${id}`);
    try {
      return Number((JSON.parse(body) as { invoice?: unknown } | null)?.invoice) === 1;
    } catch {
      throw new ParcelError(`Camex did not say whether parcel ${id} has an invoice on file`);
    }
  }

  // WRITES a declaration, new (`id` empty) or edited, as the site's own script sends the form.
  // "1" is done and "2" a refusal; any other answer, or none, may or may not have been applied.
  async declare(fields: Record<string, string>): Promise<void> {
    this.cookies ??= await this.signIn();
    let answer: string;
    try {
      const res = await this.reach(DECLARE, {
        method: "POST",
        headers: { Cookie: this.cookies, ...FROM_PAGE },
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

  // WRITES a parcel's invoice file. The answer's shape has not been seen: invoiceOnFile is the check.
  async uploadInvoice(id: number, track: string, file: Blob, name: string): Promise<void> {
    this.cookies ??= await this.signIn();
    const body = new FormData();
    body.append("tracking", track);
    body.append("package_id", String(id));
    body.append("file", file, name);
    const res = await this.reach(UPLOAD, { method: "POST", headers: { Cookie: this.cookies, ...FROM_PAGE }, body });
    if (!res.ok) {
      throw new ParcelError(`Camex's invoice upload: HTTP ${res.status}`);
    }
  }
}
