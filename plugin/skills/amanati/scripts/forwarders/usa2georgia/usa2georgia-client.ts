// usa2georgia-client.ts — a USA2Georgia (usa2georgia.com) account through the API behind its web
// app (core.usa2georgia.com/api/client/v1). No official API: use at your own risk. It signs in,
// reads, and holds the four writes of a filing, each marked WRITES: a track code added, a
// declaration, an invoice upload, a comment. Every other address the web app calls is in
// forwarders/usa2georgia.md, so none is requested by accident.
//
// Auth: POST auth/login {email, password} -> data.tokens.accessToken, sent as "Authorization:
// Bearer" (the web app sends the same token as a cookie). The login is read from the profile's
// password manager (secrets.ts). The token lives in this object only, for one run: it lasts half an
// hour, nothing is cached, and a second sign-in does not end the first (seen 26-12-2026, between two
// of this file's; the web app's own session was not watched).

import type { Secrets } from "../../managers/credentials.ts";
import { AmbiguousWrite, ParcelError, Refusal } from "../../core/errors.ts";
import { CENTS } from "../../core/money.ts";
import { credentialSource, readSecret } from "../../managers/secrets.ts";
import { U2G_TABLE, type U2gSettings } from "./usa2georgia-profile.ts";
import type { Declared } from "./usa2georgia-plan.ts";
import {
  U2G_ID,
  LISTS,
  PAGE,
  parseCodes,
  parseComment,
  parseCustoms,
  parseFlights,
  parsePage,
  parseReading,
  parseShops,
  parseStored,
  U2G_NAME,
  type CustomsGroup,
  type CustomsRequest,
  type Flight,
  type Read,
  type Shop,
  type Stored,
  type U2gParcel,
} from "./usa2georgia-rules.ts";

const REQUEST_TIMEOUT_MS = 30_000;
// The site's AI reads the invoice before the upload answers.
const UPLOAD_TIMEOUT_MS = 120_000;
const HTTP_OK = 200;
const HTTP_REDIRECT = 300;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const MS_PER_S = 1_000;
const HTTP_UNAUTHORIZED = 401;
// The most customs requests one answer gives, whatever it is asked for.
const CUSTOMS_PAGE = 50;
// A list of parcels on their way longer than this is not one: the paging went wrong.
const MAX_PAGES = 20;
const JSON_HEADERS = { "Content-Type": "application/json", Accept: "application/json" };

// A failure is {success: false, error}, the error a sentence or {message}. Only that sentence is
// ever quoted: an answer's body may carry the account holder's name.
function said(body: unknown): string {
  const error = (body as { error?: unknown } | null)?.error;
  const message = typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;

  return typeof message === "string" ? ` ${message}` : "";
}

export class Usa2Georgia {
  private token: string | null = null;

  constructor(
    readonly settings: U2gSettings,
    private readonly secrets: Secrets,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS,
  ) {}

  private async reach(path: string, init: RequestInit, timeoutMs = this.timeoutMs): Promise<{ status: number; body: unknown }> {
    const what = path.split("?")[0];
    let status: number;
    let text: string;
    try {
      // A redirect is itself the answer: followed, it would carry the login to another address.
      const res = await fetch(this.settings.api + path, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
      status = res.status;
      text = await res.text();
    } catch (e) {
      throw new ParcelError(
        (e as Error).name === "TimeoutError"
          ? `${U2G_NAME} did not answer ${what} within ${timeoutMs / MS_PER_S} s`
          : `cannot reach ${this.settings.api}: ${(e as Error).message}`,
      );
    }

    try {
      return { status, body: JSON.parse(text) };
    } catch {
      return { status, body: null }; // a proxy's page: the status says what happened
    }
  }

  private async signIn(): Promise<string> {
    const source = credentialSource(this.secrets, this.settings.login, { sites: [U2G_TABLE.site] });
    const email = await readSecret(source, "login", { forwarder: U2G_ID });
    const password = await readSecret(source, "password", { forwarder: U2G_ID });
    const { status, body } = await this.reach("auth/login", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ email, password }),
    });
    const token = (body as { data?: { tokens?: { accessToken?: unknown } } } | null)?.data?.tokens?.accessToken;
    if (status === HTTP_UNAUTHORIZED) {
      throw new ParcelError(`${U2G_NAME} refused the sign-in (HTTP ${status}${said(body)}): check the login item ${this.settings.login}`);
    }

    // Anything else without a token is the site failing, not the password.
    if (typeof token !== "string" || !token) {
      throw new ParcelError(`${U2G_NAME}'s sign-in: HTTP ${status}${said(body)}`);
    }

    return token;
  }

  // An answer's `data`; anything but a success stops the run.
  private async get(path: string, headers: Record<string, string> = {}): Promise<unknown> {
    this.token ??= await this.signIn();
    const { status, body } = await this.reach(path, { headers: { ...JSON_HEADERS, ...headers, Authorization: `Bearer ${this.token}` } });
    const what = path.split("?")[0];
    if (status === HTTP_UNAUTHORIZED) {
      throw new ParcelError(`${U2G_NAME} ended the session before ${what}: run it again`);
    }

    const answer = body as { success?: unknown; data?: unknown } | null;
    if (status !== 200 || answer?.success !== true) {
      throw new ParcelError(`${U2G_NAME}'s ${what}: HTTP ${status}${said(body)}`);
    }

    return answer.data;
  }

  // One list, page after page. A list of parcels on their way is read whole and held to its own
  // count; the received list (every parcel the account ever had) only as far as its first page.
  private async list(path: string, whole: boolean): Promise<U2gParcel[]> {
    const parcels: U2gParcel[] = [];
    let offset = 0;
    let stated: number | null = null;
    for (let pages = 1; ; pages++) {
      const page = parsePage(await this.get(`packages/${path}?offset=${offset}&limit=${PAGE}`), path);
      // A parcel that left the list between two pages shifts the rest: one would be skipped.
      if (stated !== null && page.parcelCount !== stated) {
        throw new ParcelError(
          `${U2G_NAME}'s ${path} list changed while it was read (${stated} parcels, then ${page.parcelCount}): run it again`,
        );
      }

      if (pages > MAX_PAGES) {
        throw new ParcelError(
          `${U2G_NAME}'s ${path} list did not end within ${MAX_PAGES} pages: its API changed, and this version of Amanati cannot read it`,
        );
      }

      stated = page.parcelCount;
      parcels.push(...page.parcels);
      offset += page.units;
      if (!whole) {
        return parcels;
      }

      if (offset >= page.unitCount || page.units === 0) {
        if (parcels.length !== page.parcelCount) {
          throw new ParcelError(
            `${U2G_NAME}'s ${path} list says ${page.parcelCount} parcels, ${parcels.length} were read: run it again; if it repeats, its API changed and this version of Amanati cannot read it`,
          );
        }

        return parcels;
      }
    }
  }

  // Every parcel on its way, and the latest received. One list after another.
  async parcels(): Promise<U2gParcel[]> {
    const all: U2gParcel[] = [];
    for (const { path, stage } of LISTS) {
      all.push(...(await this.list(path, stage !== "delivered")));
    }

    // A parcel that moved on between two lists' reads is in both, or in neither: the first is seen.
    const twice = all.find((p, i) => all.findIndex((q) => q.id === p.id) !== i);
    if (twice) {
      throw new ParcelError(`${U2G_NAME}'s lists changed while they were read (parcel ${twice.id} is in two): run it again`);
    }

    return all;
  }

  // The day each of the latest flights left and is expected, by flight number.
  async flights(): Promise<Map<string, Flight>> {
    return parseFlights(await this.get("shipments/hawb/list"));
  }

  // What customs asks and has not settled. The page for it is one of the account's features, asked first
  // as the web app does. An answer counts every group: the second is read unless the first counts none.
  // Customs seldom asks anything, so a read that fails is `unread`, beside what was read before it, and
  // never the end of a list of parcels.
  async customsRequests(): Promise<{ requests: CustomsRequest[]; unread: string | null }> {
    const requests: CustomsRequest[] = [];
    const read = async (group: CustomsGroup): Promise<unknown> => {
      const data = await this.get(`customs/requests?group=${group}&offset=0&limit=${CUSTOMS_PAGE}`);
      requests.push(...parseCustoms(data, group));
      return data;
    };
    try {
      const features = ((await this.get("features")) as { features?: { customsRequests?: unknown } } | null)?.features;
      if (features?.customsRequests !== false) {
        const { counts } = (await read("waiting")) as { counts?: { checking?: unknown } };
        if (counts?.checking !== 0) {
          await read("checking");
        }
      }
    } catch (e) {
      if (!(e instanceof ParcelError)) {
        throw e;
      }

      return { requests, unread: e.message };
    }

    return { requests, unread: null };
  }

  // Whether the account owes anything: `payable` of its balance, "0.00" when nothing is.
  async owes(): Promise<boolean> {
    const payable = ((await this.get("startup?include=balance")) as { balance?: { payable?: unknown } } | null)?.balance?.payable;
    if ((typeof payable !== "string" && typeof payable !== "number") || !/^\d+(\.\d+)?$/.test(String(payable))) {
      throw new ParcelError(`${U2G_NAME}'s balance did not say what is owed`);
    }

    return Number(payable) > 0;
  }

  // The room code the account's warehouse addresses carry.
  async roomCode(): Promise<string> {
    const suite = ((await this.get("auth/me")) as { customer?: { suite?: unknown } } | null)?.customer?.suite;
    if (typeof suite !== "string" || !suite.trim()) {
      throw new ParcelError(`${U2G_NAME}'s account data has no room code`);
    }

    return suite.trim();
  }

  // The product codes a declaration's items carry, each with its English name.
  async codes(): Promise<Map<string, string>> {
    return parseCodes(await this.get("descriptions", { "Accept-Language": "en" }));
  }

  // The site's shops whose name starts with `filter`.
  async shops(filter: string): Promise<Shop[]> {
    return parseShops(await this.get(`shippers?filter=${encodeURIComponent(filter)}`));
  }

  // The declaration the site holds for a parcel.
  async stored(id: number): Promise<Stored> {
    return parseStored(await this.get(`packages/${id}/declaration`));
  }

  // How many files a parcel has on record.
  async files(id: number): Promise<number> {
    const files = ((await this.get(`packages/${id}/orders`)) as { files?: unknown } | null)?.files;
    return Array.isArray(files) ? files.length : 0;
  }

  // A write's `data`. No answer to one has been seen (docs/forwarders/usa2georgia.md § Not known), so
  // only two are taken as clear: a 2xx saying success as every read does, and a 4xx carrying the
  // API's own refusal. Anything else may or may not have been applied.
  private async send(path: string, body: unknown, what: string, timeoutMs = this.timeoutMs): Promise<unknown> {
    this.token ??= await this.signIn();
    const unclear = `${what} may or may not have been stored`;
    let status: number;
    let answer: { success?: unknown; data?: unknown } | null;
    try {
      const res = await this.reach(
        path,
        { method: "POST", headers: { ...JSON_HEADERS, Authorization: `Bearer ${this.token}` }, body: JSON.stringify(body) },
        timeoutMs,
      );
      status = res.status;
      answer = res.body as typeof answer;
    } catch (e) {
      throw new AmbiguousWrite((e as Error).message, unclear);
    }

    if (status === HTTP_UNAUTHORIZED) {
      throw new ParcelError(`${U2G_NAME} ended the session before ${what} was sent`);
    }

    if (status >= HTTP_OK && status < HTTP_REDIRECT && answer?.success === true) {
      return answer.data;
    }

    if (status >= HTTP_BAD_REQUEST && status < HTTP_SERVER_ERROR && answer?.success === false) {
      throw new Refusal(`${U2G_NAME} refused ${what} (HTTP ${status}${said(answer)})`);
    }

    throw new AmbiguousWrite(`HTTP ${status}${said(answer)}`, unclear);
  }

  // WRITES a new parcel by its track code; it then waits in the awaiting list, not declared.
  async addTrack(tracking: string, country: string): Promise<void> {
    await this.send("packages", { tracking, country }, "the track code");
  }

  // WRITES a parcel's declaration, new or corrected: the same call until the site closes it.
  async declare(id: number, d: Declared): Promise<void> {
    await this.send(
      `packages/${id}/declare`,
      { ...d, items: d.items.map((i) => ({ code: i.code, unitPrice: i.unitPrice / CENTS, unitCount: i.unitCount })) },
      "the declaration",
    );
  }

  // A parcel's comment, the note its card shows; null when it has none.
  async comment(id: number): Promise<string | null> {
    return parseComment(await this.get(`packages/${id}`));
  }

  // WRITES a parcel's comment, replacing any it has.
  async setComment(id: number, comment: string): Promise<void> {
    await this.send(`packages/${id}/comment`, { comment }, "the comment");
  }

  // WRITES a file onto a parcel and has the site's AI read it; its reading, or null without one.
  async uploadInvoice(id: number, file: Uint8Array, extension: string): Promise<Read[] | null> {
    return parseReading(
      await this.send(
        `packages/${id}/orders`,
        { file: Buffer.from(file).toString("base64"), extension, analyze: true },
        "the invoice",
        UPLOAD_TIMEOUT_MS,
      ),
    );
  }
}
