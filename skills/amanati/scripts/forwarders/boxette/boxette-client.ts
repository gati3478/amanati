// boxette-client.ts — a Boxette (boxette.ge) account through the API behind its web app
// (api.boxette.ge/api/v1, the axios client of profile1.boxette.ge). No official API: use at your
// own risk. The only file that knows Boxette's endpoints; every answer comes back typed, every
// failure as a ParcelError.
//
// Auth: POST common/log-in {email, password} -> data.token, sent as "Authorization: Bearer". The
// login is read from the profile's password manager (secrets.ts). The token is cached in
// ~/.cache/amanati/boxette.json (0600) and renewed on a 401, so the manager is touched
// only on re-login. A login here does not log the browser out.

import { join } from "node:path";
import { BOXETTE_TABLE } from "./boxette-profile.ts";
import {
  BOXETTE_ID,
  parseLimits,
  parseOffices,
  parseParcels,
  parseTrackExists,
  type BoxetteSettings,
  type Category,
  type EditForm,
  type Limits,
  type ListedParcel,
} from "./boxette-rules.ts";
import type { Secrets } from "../../managers/credentials.ts";
import { AmbiguousWrite, ParcelError } from "../../core/errors.ts";
import { cacheDir } from "../../core/dirs.ts";
import { writePrivate } from "../../core/cache.ts";
import { credentialSource, readSecret } from "../../managers/secrets.ts";
import type { AccountAnswer } from "../forwarder-table.ts";

const TOKEN_FILE = "boxette.json";

const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVER_ERROR = 500;
const REQUEST_TIMEOUT_MS = 30_000;
const MS_PER_S = 1_000;

// `write`: a request that changes a parcel, whose failure may still have reached Boxette.
type Init = { method?: string; body?: unknown; write?: boolean };

type Me = { roomNumberToShow: string; [field: string]: unknown };

function fail(msg: string): never {
  throw new ParcelError(msg);
}

// A body that is not Boxette's JSON error is quoted only this far.
const EXCERPT = 300;

const EDITING_IMPOSSIBLE = 30;

function editingImpossible(text: string): boolean {
  try {
    return JSON.parse(text)?.error?.code === EDITING_IMPOSSIBLE;
  } catch {
    return false;
  }
}

// Boxette's own refusal: the body only it writes, so the write was not applied.
function isRefusal(text: string): boolean {
  try {
    return typeof JSON.parse(text)?.error?.message === "string";
  } catch {
    return false;
  }
}

// Boxette's refusals are {"error": {message, error_fields: [{field: why}]}}, with every Georgian
// letter escaped: the fields that say what to fix sit far down the body, so they are printed
// decoded and whole.
function httpFailure(what: string, status: number, text: string): string {
  try {
    const e = JSON.parse(text)?.error;
    if (typeof e?.message === "string") {
      const fields = Array.isArray(e.error_fields)
        ? e.error_fields.flatMap((f: unknown) => Object.entries(f ?? {}).map(([k, v]) => `${k}: ${v}`))
        : [];
      return `${what}: HTTP ${status} ${e.message}${fields.length ? ` — ${fields.join("; ")}` : ""}`;
    }
  } catch {
    // not JSON: quote it
  }

  return `${what}: HTTP ${status} ${text.slice(0, EXCERPT)}`;
}

// The account: auth, the token cache and the JSON envelope ({data}) around every answer.
export class Boxette {
  private readonly tokenFile = join(cacheDir(), TOKEN_FILE);

  constructor(
    readonly settings: BoxetteSettings,
    private readonly secrets: Secrets,
    private readonly timeoutMs = REQUEST_TIMEOUT_MS,
  ) {}

  async login(): Promise<string> {
    const source = credentialSource(this.secrets, this.settings.login, { sites: [BOXETTE_TABLE.site] });
    const email = await readSecret(source, "login", { forwarder: BOXETTE_ID });
    const password = await readSecret(source, "password", { forwarder: BOXETTE_ID });
    const res = await this.reach("common/log-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const text = await res.text();
    let token: string | undefined;
    try {
      token = JSON.parse(text)?.data?.token;
    } catch {
      // not JSON: no token
    }

    if (!res.ok || !token) {
      fail(httpFailure("login", res.status, text));
    }

    writePrivate(TOKEN_FILE, JSON.stringify({ token, at: new Date().toISOString() }));

    return token;
  }

  // fetch rejects with a bare TypeError when the host is down or unknown, and a TimeoutError when
  // the answer does not come in time. A write that fails either way may still have arrived; a
  // read or the login cannot have changed anything.
  private async reach(path: string, init: RequestInit, write = false): Promise<Response> {
    try {
      return await fetch(this.settings.api + path, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      const timedOut = (e as Error).name === "TimeoutError";
      const what = timedOut
        ? `no answer within ${this.timeoutMs / MS_PER_S} s`
        : `cannot reach ${this.settings.api}: ${(e as Error).message}`;
      if (write) {
        throw new AmbiguousWrite(what, `${path.split("?")[0]} may have reached Boxette`);
      }

      fail(timedOut ? `Boxette did not answer ${path.split("?")[0]} within ${this.timeoutMs / MS_PER_S} s` : what);
    }
  }

  get cachedTokenFile(): string {
    return this.tokenFile;
  }

  private async token(): Promise<string> {
    try {
      const cached = (await Bun.file(this.tokenFile).json()).token;
      if (typeof cached === "string" && cached) {
        return cached;
      }
    } catch {
      // missing or corrupt cache: log in afresh
    }

    return this.login();
  }

  private async request(path: string, init: Init = {}): Promise<Response> {
    const call = async (t: string): Promise<Response> =>
      this.reach(
        path,
        {
          method: init.method ?? "GET",
          headers: {
            Authorization: `Bearer ${t}`,
            Accept: "application/json",
            ...(init.body ? { "Content-Type": "application/json" } : {}),
          },
          ...(init.body ? { body: JSON.stringify(init.body) } : {}),
        },
        init.write,
      );

    const res = await call(await this.token());
    if (res.status === HTTP_UNAUTHORIZED) {
      return call(await this.login());
    }

    return res;
  }

  // The answer's data; any failure stops the run, quoting the start of the body.
  private async data<T>(res: Response, what: string): Promise<T> {
    const text = await res.text();
    if (!res.ok) {
      fail(httpFailure(what, res.status, text));
    }

    try {
      return JSON.parse(text).data as T;
    } catch {
      fail(`${what}: HTTP ${res.status} but the body is not JSON: ${text.slice(0, EXCERPT)}`);
    }
  }

  private async api<T>(path: string, init: Init = {}): Promise<T> {
    return this.data<T>(await this.request(path, init), `${init.method ?? "GET"} ${path.split("?")[0]}`);
  }

  async limits(): Promise<Limits> {
    return parseLimits(await this.api<Record<string, unknown>>("common/get-data-for-calculate-shipment-price"), this.settings);
  }

  async parcels(): Promise<ListedParcel[]> {
    return parseParcels(await this.api<unknown>("shipment/get-shipment-list"));
  }

  async me(): Promise<Me> {
    const me = await this.api<Partial<Me> | null>("common/get-basic-user-data");
    if (typeof me?.roomNumberToShow !== "string" || !me.roomNumberToShow.trim()) {
      fail(`Boxette's account data has no room number: ${JSON.stringify(me).slice(0, EXCERPT)}`);
    }

    return me as Me;
  }

  async roomCode(): Promise<string> {
    return (await this.me()).roomNumberToShow;
  }

  async offices(): Promise<AccountAnswer> {
    return parseOffices(
      await this.api<unknown>("shipment/get-data-about-shipment-for-create-shipment"),
      await this.api<unknown>("shipment/get-available-delivery-addresses-for-shipment"),
    );
  }

  async trackExists(code: string): Promise<boolean> {
    return parseTrackExists(
      await this.api<unknown>(
        `shipment/get-check-exists-track-code?fromCountryId=${this.settings.fromCountryId}&trackCode=${encodeURIComponent(code)}`,
      ),
    );
  }

  // The edit form, or null once the parcel has shipped: Boxette answers 400 with {error: {code:
  // 30}}, "editing this parcel is impossible" (read live 17-11-2026). Any other 400 is a failure.
  async editForm(id: number): Promise<EditForm | null> {
    const res = await this.request(`shipment/get-data-about-shipment-for-edit-shipment?shipmentId=${id}`);
    if (res.status === HTTP_BAD_REQUEST) {
      const text = await res.text();
      if (editingImpossible(text)) {
        return null;
      }

      fail(httpFailure(`show ${id}`, res.status, text));
    }

    return this.data(res, `show ${id}`);
  }

  // The read-only view the web app opens on a click; it works in every state.
  async view(id: number): Promise<Record<string, unknown>> {
    return this.api(`shipment/get-data-about-shipment-for-view?shipmentId=${id}`);
  }

  // Only a 4xx carrying Boxette's own refusal ({error: {message}}) proves a write was not applied.
  // A 5xx may come after the write committed, whatever its body; so may an answer whose body never
  // ends, and a success that is not JSON: AmbiguousWrite, for the caller to resolve.
  private async write(path: string, method: string, body: Record<string, unknown>): Promise<unknown> {
    const what = method === "POST" ? "create" : method === "DELETE" ? "delete" : "update";
    const res = await this.request(path, { method, body, write: true });
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw new AmbiguousWrite(`HTTP ${res.status}`, `${path}'s answer broke off: ${(e as Error).message}`);
    }

    if (!res.ok) {
      if (res.status < HTTP_SERVER_ERROR && isRefusal(text)) {
        fail(httpFailure(what, res.status, text));
      }

      throw new AmbiguousWrite(`HTTP ${res.status}`, `${path} answered ${text.slice(0, EXCERPT) || "nothing"}`);
    }

    // Success is a body of Boxette's own shape, {data} with no error (absent or null); anything
    // else the list decides.
    let answer: unknown;
    try {
      answer = JSON.parse(text);
    } catch {
      throw new AmbiguousWrite(`HTTP ${res.status}`, `${path} answered with a body that is not JSON`);
    }

    const answered = typeof answer === "object" && answer !== null && !Array.isArray(answer) ? (answer as Record<string, unknown>) : null;
    if (!answered || !("data" in answered) || answered.error != null) {
      throw new AmbiguousWrite(`HTTP ${res.status}`, `${path} answered ${text.slice(0, EXCERPT)}`);
    }

    return answered.data ?? null;
  }

  // The id comes from the answer when Boxette sends one; null otherwise (the caller finds it).
  async create(body: Record<string, unknown>): Promise<{ id: number | null; raw: unknown }> {
    const raw = await this.write("shipment/create-shipment", "POST", body);
    const id = (raw as { shipmentId?: unknown } | null)?.shipmentId;
    return { id: Number.isInteger(id) ? (id as number) : null, raw };
  }

  async update(body: Record<string, unknown>): Promise<unknown> {
    return this.write("shipment/update-shipment", "PUT", body);
  }

  async delete(id: number): Promise<unknown> {
    return this.write("shipment/delete-shipment", "DELETE", { shipmentId: id });
  }

  async categories(): Promise<Category[]> {
    const rows = await this.api<{ shipmentTypeId: number; shipmentTypeName: string }[]>("dictionary/get-shipments-types");
    return rows.map((r) => ({ id: r.shipmentTypeId, name: r.shipmentTypeName }));
  }
}
