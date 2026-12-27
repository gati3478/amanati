// fake-usa2georgia.ts — a stand-in for USA2Georgia's client API on loopback, answering in the
// shapes read live on 19-11-2026: the sign-in and its refusal, a request without a session, the
// account, the in-transit and received lists with their rows and counts, the empty awaiting,
// warehouse and arrived lists, the flight list, the balance with nothing owed, and a page capped
// at 100 whatever is asked.
// Also read live that day: the product codes, the shop search, a stored declaration, a parcel's
// uploaded files.
// Not seen live: a row in the awaiting, warehouse or arrived list. Those are shaped after the
// in-transit rows, whose fields the site's own script reads in every list.
// Read live on 26-12-2026, over every parcel the account ever received: a row's comment and its
// second track code (`aliasTracking`), a string each, "" for none; the shop search, which gives the
// shops whose name starts with the filter, at most 30; a parcel's detail; and the declaration of a
// parcel never declared, its shipper null and its products empty; the account's features; and what
// customs asked of its parcels, each request answered. NOT SEEN: a request not settled yet. Its shape here is an answered one's, with the group and the states the web app's script names.
// NOT SEEN, any of it: an answer to a write, as this file shapes it. The three a filing sends (a
// track code added, a declaration, an invoice upload) answer here as the web app's script reads them:
// {success, data}, the upload's data carrying `order.aiData`. A refusal's status and wording are
// invented. A comment's write (`packages/<id>/comment`) was never sent; its shape is that script's.

import { secret } from "./harness.ts";

export type FakeRow = {
  packageId: number;
  tracking?: string;
  aliasTracking?: string;
  shipperName?: string;
  price?: string | number | null;
  country?: string;
};
// `shipment` is its shipment's id, 1 when left out; `group` is read off its asks' states unless given; without `demands` the request has none.
export type FakeCustoms = { shipment?: number; group?: string; demands?: { title?: string; tracking: string | null; state?: string }[] };
// `id` is its shipmentId, by default its place in its list from 1 on.
export type FakeShipment = { id?: number; hawb: string; packages: FakeRow[] };

export type FakeU2g = {
  email: string;
  password: string;
  suite?: string;
  awaiting?: FakeRow[];
  warehouse?: FakeRow[];
  inTransit?: FakeShipment[];
  arrived?: FakeShipment[];
  received?: FakeShipment[];
  flights?: { hawb: string; hawbDate: string; comments?: string; country?: string }[];
  miscount?: number; // added to every list's stated parcel count
  endSessionAt?: string; // a path answered 401 though signed in
  fail?: string; // a path answered 500 {success: false, error: {message}}
  failAfterWrite?: string; // the same, once a write was sent
  payable?: string; // what the account owes, as startup prints it
  token?: string; // what the sign-in gives in place of TOKEN
  down?: boolean; // the sign-in answered 503 with a page, as a proxy would
  codes?: { code: string; description: string }[];
  shops?: { id: number; name: string }[];
  declarations?: Record<number, { shipper: string; products: { code: number | string; unitPrice: number; unitCount: number }[] }>;
  files?: Record<number, string[]>;
  reading?: { category: string; price: string | number; quantity: string | number }[] | null; // what the AI reads from an upload; null: no aiData
  // A write (its path, "packages/20000009/declare") answered with a page, 502 unless `status` says: after it was applied, or instead.
  break?: { path: string; applied: boolean; status?: number };
  hang?: string; // a write's path never answered
  refuse?: string; // a write's path answered 400 with the API's refusal
  soft?: string; // a write's path answered 200 saying {success: false}, nothing applied
  noStoredAfter?: boolean; // the stored declaration fails to read once a write was sent
  comments?: Record<number, string>; // each parcel's comment; absent is none
  typed?: Record<number, string>; // a comment typed after the lists were read: only the parcel's detail has it
  customs?: FakeCustoms[]; // what customs asked and has not settled: "checking" when every ask is, else "waiting"
  features?: Record<string, unknown>; // the account's, {customsRequests: true} by default; false there, and the list answers 404
  customsBroken?: Record<string, "fails" | "odd">; // a group of the customs list answered 500, or by a body that is no list
  noCounts?: boolean; // the customs list answers without its groups' counts
  renames?: string; // the code a new parcel is listed under, the one sent becoming its alias
};

export const CODES = [
  { code: "0902", description: "Tea" },
  { code: "3303", description: "Perfumery" },
  { code: "4901", description: "Printed Books" },
  { code: "8519-1", description: "Audio equipment parts" },
  { code: "9503", description: "Toys" },
];
export const SHOPS = [
  { id: 108, name: "books.example" },
  { id: 5647, name: "books.example.ca" },
];
export const NEW_ID = 20000900;

export const TOKEN = secret("token-0000");
const CAP = 100;

const CUSTOMS_CAP = 50;
// The most shops one search gives.
const SHOPS_SHOWN = 30;

const row = (r: FakeRow, comment = ""): object => ({
  packageId: r.packageId,
  tracking: r.tracking ?? "TBA000000000001",
  aliasTracking: r.aliasTracking ?? "",
  comment,
  country: r.country ?? "DELAWARE",
  transportMethod: "PLANE",
  shipperName: r.shipperName ?? "books.example",
  price: r.price === undefined ? "39.00" : r.price,
});
const shipment = (s: FakeShipment, n: number, comments: FakeU2g["comments"] = {}): object => ({
  shipmentId: s.id ?? n + 1,
  hawb: s.hawb,
  branchCode: "OFFICE_0",
  lockerId: null,
  proxyCountry: "",
  packages: s.packages.map((r) => row(r, comments[r.packageId])),
});
const count = (shipments: FakeShipment[]): number => shipments.reduce((n, s) => n + s.packages.length, 0);

export function startFakeU2g(state: FakeU2g): {
  url: string;
  requests: { method: string; path: string; body?: unknown }[];
  stop: () => void;
} {
  const requests: { method: string; path: string; body?: unknown }[] = [];
  const every = (): FakeRow[] => [
    ...(state.awaiting ?? []),
    ...(state.warehouse ?? []),
    ...[...(state.inTransit ?? []), ...(state.arrived ?? []), ...(state.received ?? [])].flatMap((s) => s.packages),
  ];
  let wrote = false;
  const ok = (data: unknown): Response => Response.json({ success: true, data });
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      // NBG's rates for the commands that need the customs line; not a USA2Georgia request, so not logged.
      if (url.pathname === "/nbg") {
        return Response.json([
          {
            date: new Date().toISOString(),
            currencies: [
              ["GBP", 3.5],
              ["EUR", 3.1],
              ["USD", 2.7],
            ].map(([code, rate]) => ({ code, quantity: 1, rate })),
          },
        ]);
      }

      const path = url.pathname.replace(/^\//, "");
      requests.push({ method: req.method, path: path + url.search });
      if (path === "auth/login" && req.method === "POST") {
        if (state.down) {
          return new Response("<html>Service Unavailable</html>", { status: 503 });
        }

        if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) {
          return Response.json({ success: false, error: { code: 400, message: "Bad request" } }, { status: 400 });
        }

        const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
        return body?.email === state.email && body?.password === state.password
          ? ok({
              customer: { id: 1, type: "individual" },
              tokens: { accessToken: state.token ?? TOKEN, tokenType: "Bearer", expiresIn: 1800 },
            })
          : Response.json({ success: false, error: "Invalid email or password" }, { status: 401 });
      }

      const authorization = req.headers.get("authorization");
      if (authorization !== `Bearer ${TOKEN}` || path === state.endSessionAt) {
        return Response.json(
          { success: false, error: { code: 401, message: authorization ? "Invalid or expired token" : "Authentication required" } },
          { status: 401 },
        );
      }

      const parcelPath = /^packages\/(\d+)\/(declare|orders|declaration|comment)$/.exec(path);
      const target = parcelPath ? every().find((r) => r.packageId === Number(parcelPath[1])) : undefined;
      if (req.method === "POST") {
        // As at the sign-in; not seen refused for a parcel's own writes.
        if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) {
          return Response.json({ success: false, error: { code: 400, message: "Bad request" } }, { status: 400 });
        }

        const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
        requests[requests.length - 1]!.body = body;
        wrote = true;
        const broken = state.break?.path === path ? state.break : null;
        const page = new Response("<html>Bad Gateway</html>", { status: broken?.status ?? 502 });
        if (path === state.refuse) {
          return Response.json({ success: false, error: { code: 400, message: "Not accepted" } }, { status: 400 });
        }

        if (path === state.soft) {
          return Response.json({ success: false, error: "Try later" });
        }

        if (path === state.hang) {
          return new Promise<Response>(() => {});
        }

        if (broken && !broken.applied) {
          return page;
        }

        if (path === "packages") {
          if (every().some((r) => r.tracking === body?.tracking)) {
            return Response.json({ success: false, error: "Tracking already exists" }, { status: 400 });
          }

          (state.awaiting ??= []).push({
            packageId: NEW_ID,
            tracking: state.renames ?? String(body?.tracking),
            ...(state.renames ? { aliasTracking: String(body?.tracking) } : {}),
            country: String(body?.country),
            shipperName: "",
            price: null,
          });
          return broken ? page : ok({ message: "Package added" });
        }

        if (target && parcelPath?.[2] === "declare") {
          const items = (body?.items ?? []) as { code: string; unitPrice: number; unitCount: number }[];
          (state.declarations ??= {})[target.packageId] = {
            shipper: String(body?.shipperName),
            products: items.map((i) => ({ ...i, code: /^\d+$/.test(i.code) ? Number(i.code) : i.code })),
          };
          target.shipperName = String(body?.shipperName);
          target.price = items.reduce((s, i) => s + Math.round(i.unitPrice * 100) * i.unitCount, 0) / 100;
          return broken ? page : ok({});
        }

        if (target && parcelPath?.[2] === "orders") {
          ((state.files ??= {})[target.packageId] ??= []).push(
            `purchase_order_${(state.files[target.packageId] ?? []).length}.${String(body?.extension)}`,
          );
          return broken ? page : ok(state.reading === null ? {} : { order: { aiData: [{ products: state.reading ?? [] }] } });
        }

        if (target && parcelPath?.[2] === "comment") {
          (state.comments ??= {})[target.packageId] = String(body?.comment);
          return broken ? page : ok({});
        }
      }

      if (req.method !== "GET") {
        return Response.json({ success: false, error: { code: 404, message: "Route not found", errorCode: "NOT_FOUND" } }, { status: 404 });
      }

      if (path === "descriptions") {
        // The names are English only when asked for; what the site calls them otherwise is not modelled.
        if (req.headers.get("accept-language") !== "en") {
          return Response.json({ success: false, error: "the names were not asked for in English" }, { status: 400 });
        }

        return ok(state.codes ?? CODES);
      }

      if (path === "shippers") {
        const filter = (url.searchParams.get("filter") ?? "").toLowerCase();
        return ok({ shippers: (state.shops ?? SHOPS).filter((s) => s.name.toLowerCase().startsWith(filter)).slice(0, SHOPS_SHOWN) });
      }

      if (target && parcelPath?.[2] === "declaration") {
        if (state.noStoredAfter && wrote) {
          return Response.json({ success: false, error: { code: 500, message: "Internal error" } }, { status: 500 });
        }

        const d = state.declarations?.[target.packageId];
        return ok({
          declaration: { online: 1, shipper: d?.shipper ?? null, currencyCode: "USD", currencySymbol: "$", products: d?.products ?? [] },
        });
      }

      if (target && parcelPath?.[2] === "orders") {
        return ok({ files: state.files?.[target.packageId] ?? [] });
      }

      if (path === state.fail || (wrote && path === state.failAfterWrite)) {
        return Response.json({ success: false, error: { code: 500, message: "Internal error" } }, { status: 500 });
      }

      const detail = /^packages\/(\d+)$/.exec(path);
      const one = detail ? every().find((r) => r.packageId === Number(detail[1])) : undefined;
      if (one) {
        return ok({
          package: {
            id: one.packageId,
            tracking: one.tracking ?? "TBA000000000001",
            aliasTracking: one.aliasTracking ?? "",
            comment: state.typed?.[one.packageId] ?? state.comments?.[one.packageId] ?? "",
          },
        });
      }

      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Math.min(Number(url.searchParams.get("limit") ?? 20), CAP);
      const extra = state.miscount ?? 0;
      const flat = { "packages/awaiting": state.awaiting, "packages/warehouse": state.warehouse }[path];
      const grouped = { "packages/in-transit": state.inTransit, "packages/arrived": state.arrived, "packages/received": state.received }[
        path
      ];
      if (path in { "packages/awaiting": 1, "packages/warehouse": 1 }) {
        const rows = flat ?? [];
        return ok({
          packages: rows.slice(offset, offset + limit).map((r) => row(r, state.comments?.[r.packageId])),
          packageCount: rows.length + extra,
        });
      }

      if (path in { "packages/in-transit": 1, "packages/arrived": 1, "packages/received": 1 }) {
        const all = grouped ?? [];
        return ok({
          shipments: all.slice(offset, offset + limit).map((s, n) => shipment(s, offset + n, state.comments)),
          shipmentCount: all.length,
          packageCount: count(all) + extra,
        });
      }

      if (path === "shipments/hawb/list") {
        return ok({ shipments: (state.flights ?? []).map((f) => ({ comments: "", country: "DELAWARE", proxyCountry: "", ...f })) });
      }

      if (path === "features") {
        return ok({ features: state.features ?? { addressBookV2: true, customsRequests: true } });
      }

      if (path === "customs/requests" && state.features?.customsRequests !== false) {
        const groupOf = (c: FakeCustoms) => c.group ?? (c.demands?.every((d) => d.state === "checking") ? "checking" : "waiting");
        const of = (group: string | null) => (state.customs ?? []).filter((c) => groupOf(c) === group);
        const group = url.searchParams.get("group");
        const broken = state.customsBroken?.[group ?? ""];
        if (broken) {
          return broken === "odd" ? ok({}) : Response.json({ success: false, error: "Server error" }, { status: 500 });
        }

        const items = of(group);
        return ok({
          ...(state.noCounts ? {} : { counts: { waiting: of("waiting").length, checking: of("checking").length, done: 0 } }),
          items: items.map((c) => ({
            shipmentId: c.shipment ?? 1,
            hawb: "H0000001",
            group,
            closedReason: null,
            answeredAt: null,
            demands: c.demands?.map((d) => ({
              title: { ka: "", en: d.title ?? "Revenue Service fee" },
              tracking: d.tracking,
              state: d.state ?? "waiting",
            })),
          })),
          offset: 0,
          limit: CUSTOMS_CAP,
          hasMore: false,
        });
      }

      if (path === "startup") {
        return ok({ balance: { balance: "0.00", payable: state.payable ?? "0.00", invoiceAmount: "0.00" } });
      }

      if (path === "auth/me") {
        return ok({ customer: { id: 1, suite: state.suite ?? "UG0000", language: "en" } });
      }

      return Response.json({ success: false, error: { code: 404, message: "Route not found", errorCode: "NOT_FOUND" } }, { status: 404 });
    },
  });

  return { url: `http://127.0.0.1:${server.port}/`, requests, stop: () => server.stop(true) };
}
