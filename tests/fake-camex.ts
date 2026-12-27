// fake-camex.ts — a stand-in for camex.ge on loopback: the sign-in form, the profile page's parcel
// tabs with their declaration form, a parcel's stored declaration, and the two writes of a filing,
// rendered from and applied to `state`.
//
// Captured from the live site on 19-11-2026: the tab bar with its counters, a flight's box, a
// parcel row's cells in a stage tab and in the history, the redirect a signed-out profile request
// gets, and the redirect and cookie names of a sign-in that worked. On 20-11-2026: the box and row
// in tab 6 of a parcel declared before Camex received it, and its stored declaration. Not captured:
// what a refused sign-in answers (here: the form again, HTTP 200), a row of class to-be-paid or
// needs-to-declared outside the history, and a parcel Camex registered itself in tab 6 or 1. A
// test that leans on one of those proves the script's logic, not Camex's behaviour. On 25-12-2026: a
// parcel's invoice file at its own address, byte for byte as it was uploaded, and the empty page that
// address gives for a parcel in the history and on an ended session. Not captured: a parcel not yet
// handed over that has no invoice (here: that empty page).

export type FakeParcel = {
  id: number;
  tab: number;
  track?: string;
  shop?: string;
  amount?: string; // as printed: "39", "37.2", ""
  currency?: string; // "EUR"; "" as the history prints it
  state?: string; // the row's class
  freight?: string; // "36.53 ₾"; "" before a weight
  flight?: string;
  note?: string; // the flight heading's note, "(Estimated date 30/11/26)" as read 23-12-2026 (tab 7, raw: the name, three spaces, the note, a space); "" for none. Tab 7 defaults to the one captured 19-11-2026
  noteAfterLink?: boolean; // the note after the pick-up office link, not before it (never captured: where a flight in the air prints one is unseen)
  origin?: string; // the cc of the flight's countrys<cc> class
  handedOver?: string; // the history's day, "Nov 3, 2026"
  comment?: string; // the declaration's other fields, as ?module=predeclare&id= gives them
  type?: string;
  quantity?: string | null;
  invoice?: boolean | Uint8Array<ArrayBuffer>; // the file stored; true: OLD_INVOICE
  pre?: boolean; // declared before Camex received it: its own box and row, as captured
  declaredAt?: string; // a pre-declared parcel's box: "20.11.2026 14:50"
  wasPre?: boolean; // declared in advance and since received: its row keeps the track code as plain text, as captured
};

export type FakeCamex = {
  username: string;
  password: string;
  parcels: FakeParcel[];
  counters?: Record<number, number>; // a tab's counter, in place of its true count
  tabAnswer?: Record<number, { status: number; body: string }>; // a tab's whole answer
  signInCookies?: string[]; // what a working sign-in sets, in order, in place of the session's three cookies
  hangs?: boolean; // the tabs never answer
  challenged?: boolean; // Cloudflare, before the site, asks every visitor to prove it is human
  signedInElsewhere?: (request: string, nth: number) => boolean; // whether someone else signs in to the account just before this request ("GET ?module=…", its nth time)
  signInForbidden?: boolean; // the sign-in answers a plain 403, with no mark of Cloudflare's check
  form?: string; // the declaration form's markup, in place of DECL_FORM
  declare?: { answer?: string; status?: number; stores?: boolean; hidden?: boolean; breaksTabs?: boolean; breaksStored?: boolean }; // a write's answer in place of "1"; whether it is stored all the same (default: not); a new parcel no tab shows; every tab failing once the write is in; the stored declaration's read failing once it is in
  upload?: { status?: number; stores?: boolean; breaksFile?: boolean; cutsFile?: boolean }; // an upload's answer; whether the file is kept (default: when the answer is 200); the stored file's read failing once it is in, or breaking off midway
};

// The declaration form as every tab of the live site carried it on 19-11-2026, its 33 package
// types cut to four. Not captured: the answers to its two writes (shaped after the site's own
// script: "1" done, "2" the track code exists).
export const DECL_FORM = `
              <div class="form-box">
                <form id="decl" method="post" enctype="multipart/form-data">
                  <input type="text" name="tracking" id="tracking" placeholder="Tracking code*" required/>
                  <input class="name" type="text" name="shop" id="shop" placeholder="Shop Name*" required/>
                  <select data-live-search="true" id="product_type" name="product_type">
                    <option value="">Package Type *</option>
                    <option value="9">Other</option>
                    <option value="1">Clothing</option>
                    <option value="23">CD/ DVD</option>
                    <option value="8">Books</option>
                  </select>
                  <input class="price" type="text" name="price" id="price" placeholder="Price*" required>
                  <select name="currency" class="usd-choose" id="currency">
                    <option value="USD">USD</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                    <option value="TRY">TRY</option>
                  </select>
                  <input class="items" type="text" name="quantity" id="quantity" value="" placeholder="Number of Items in the package">
                  <textarea name="comment" id="comment" placeholder="Comment"></textarea>
                  <input type="file" name="invoice" id="invoice" placeholder="">
                  <input type="file" name="receipt_file" id="receipt_file" placeholder="">
                  <input type="submit" value="Save" id="submit" name="submit" class="btn">
                  <input type="hidden" name="id" id="id" />
                </form>
              </div>`;

// The file a parcel holds before a test uploads one.
export const OLD_INVOICE = new TextEncoder().encode("%PDF-1.4 the invoice before");

const HANG_MS = 10_000;
const TAB_NAMES: [number, string][] = [
  [6, "On the way to our warehouse"],
  [1, "In our warehouse"],
  [2, "On the way"],
  [3, "Received"],
];
// The account's nth session. Camex keeps one per account: each sign-in ends the one before.
export const camexSession = (n: number): string => `PHPSESSID=s${n}; id=1; hash=h${n}`;
// What every answer on an ended session sets, as captured on 24-12-2026: a tab is a redirect to the
// sign-in, and the two JSON reads an empty page.
const SIGNED_OUT = ["id", "hash"].map((n): [string, string] => [
  "Set-Cookie",
  `${n}=deleted; expires=Thu, 01-Jan-1970 00:00:01 GMT; Max-Age=0; path=/`,
]);

const row = (p: FakeParcel): string => `
            <div class="item-box">
              <div class="item ${p.state ?? "paid"}">
                <div class="check-box">
                  <div style="display:inline-block;"><table><tr><td><span>&nbsp;&nbsp;</span></td></tr></table></div>
                </div>
                <div class="box size1" style="background-image: url(//camex.ge/modules/fav.php?shop=${p.shop ?? "shop.example"});">
                  <span>${p.wasPre ? "" : `<a href='?module=tracking&order_id=${p.id}' class="trackorder">`}${p.track ?? "UK0000000001"}${p.wasPre ? "" : "</a>"}</span>
                  <span>${p.shop ?? "shop.example"} (${p.amount ?? "39"} ${p.currency ?? "EUR"})</span> ${p.tab === 7 ? "" : "<span><i>წიგნი</i></span>"} </div>
                <div class="box size2"><span>&nbsp;</span></div>
                <div class="box size3"><span>1.4 kg</span></div>
                <div class="box size4"><span>${p.freight ?? "36.53 ₾"}</span></div>
                <div class="box size5 "><span>Digomi Office</span></div>
                <div class="box size6"> <form action="" method="" class="edit">
                  ${p.tab === 7 ? (p.handedOver ?? "Nov 3, 2026") : `<a href="#declaration" id="declare" data-id="${p.id}"><button class="reset" type="reset" value="Reset" title="Declaration"></button></a>`} <div class="clear"></div>
                  </form>
                  <div></div>
                </div>
                <div class="clear"></div>
              </div>
            </div>`;

// A parcel declared before Camex received it: no class, the track code as plain text, no weight,
// freight or office, and the id only in its declaration and delete links.
const preRow = (p: FakeParcel): string => `
            <div class="item-box">
                            <div class="item ">
                <div class="check-box">
                  <div style="display:inline-block;"><table><tr><td>
                                                                            </td></tr></table></div>
                </div>
                <div class="box size1" style="background-image: url(//camex.ge/modules/fav.php?shop=${p.shop ?? "shop.example"});">
                  <span>${p.track ?? "UK0000000001"}</span>
                  <span>${p.shop ?? "shop.example"} (${p.amount ?? "39"} ${p.currency ?? "EUR"})</span>                                                                      </div>
                <div class="box size2"><span>&nbsp;</span></div>
                <div class="box size3"><span></span></div>
                <div class="box size4"><span></span></div>
                <div class="box size5 empty"><span></span></div>
                <div class="box size6">                  <form action="" method="" class="edit">
                                        <a href="#declaration" id="declare" data-id="${p.id}">
                      <button class="reset" type="reset" value="Reset" title="Declaration"></button>
                    </a>
                    <button class="delete" type="submit" value="delete" id="delete" data-order_id="${p.id}"></button>                                        <div class="clear"></div>
                  </form>
                  <div>
                                      </div>
                </div>
                <div class="clear"></div>
              </div>
            </div>`;

// Its box: a `countryss` class naming no origin, a time (the page's own clock, read 23-12-2026), and the column headings.
const preBox = (declaredAt: string, rows: FakeParcel[]): string => `
          <div class="arrival-box ">
            <div class="branch-row">
              <div class="col-lg-6 lg-pl-0 col-xs-12">
                                <div class="countryss">
                  <span>${declaredAt}</span>
                </div>
              </div>
              <div class="clear"></div>
            </div>
            <div class="feature-row">
              <div class="check-box">
                <div style="display:inline-block;"><table><tr><td>
                                              </td></tr></table></div>
              </div>
              <span class="size1">Tracking code</span>
              <span class="size2"></span>
              <span class="size3"></span>
              <span class="size4"></span>
              <span class="size5"></span>
              <span class="size6">Editგატანილი </span>
            </div>${rows.map(preRow).join("")}
          </div>`;

const PRE_DECLARED_AT = "20.11.2026 14:50";

// A tab as the site prints it: the tab bar, then one box per flight, each with a modal that itself
// holds `<div class="item …">`-like markup, as the live boxes do.
export function tabPage(state: FakeCamex, tab: number): string {
  const mine = state.parcels.filter((p) => p.tab === tab);
  const count = (t: number): number => state.counters?.[t] ?? state.parcels.filter((p) => p.tab === t).length;
  const bar = TAB_NAMES.map(
    ([t, name]) => `
              <div class="item ${t === tab ? "active" : ""}">
                <a href="?module=profile&lang=en&t=${t}"><span>${name}</span>
                <span class="num">${count(t)}</span></a>
              </div>`,
  ).join("");
  const pre = mine.filter((p) => p.pre);
  const preBoxes = [...new Set(pre.map((p) => p.declaredAt ?? PRE_DECLARED_AT))]
    .map((at) =>
      preBox(
        at,
        pre.filter((p) => (p.declaredAt ?? PRE_DECLARED_AT) === at),
      ),
    )
    .join("");
  const arrived = mine.filter((p) => !p.pre);
  const flights = [...new Set(arrived.map((p) => p.flight ?? "DE 01.01.2026"))];
  const boxes =
    preBoxes +
    flights
      .map((flight, n) => {
        const rows = arrived.filter((p) => (p.flight ?? "DE 01.01.2026") === flight);
        const { note, noteAfterLink } = rows[0]!;
        const link = ` <a href="#offices-modal" id="offices" data-id="${flight}"><img src="img/pencil.png">Pick-up office location</a>`;
        const heading =
          tab === 7
            ? `${flight}   ${note ?? "(სავარაუდო ჩამოსვლის თარიღი 04/01/26)"} `
            : note
              ? noteAfterLink
                ? `${flight}${link} ${note}`
                : `${flight} ${note}${link}`
              : `${flight}${link}`;
        return `
          <div class="arrival-box ${n ? "arrival-box2" : ""}">
            <div class="branch-row">
              <div class="col-lg-6 lg-pl-0 col-xs-12">
                <div class="countrys${rows[0]!.origin ?? "eu"}">
                  <span>${heading}</span>
                </div>
              </div>
              <div class="declaration" id="offices-modal"><div class="head-row"><div class="item "><h1>Pick-up office location</h1></div></div></div>
              <div class="clear"></div>
            </div>${rows.map(row).join("")}
          </div>`;
      })
      .join("");

  return `<html><body><main class="page-dashboard">
          <div class="status-box">
            <div class="head-row">${bar}
              <div class="item ">
                <a href="?module=profile&amp;lang=ge&amp;t=7"><span><i class="fa fa-history"></i></span><span class="num">&nbsp;</span></a>
              </div>
              <div class="clear"></div>
            </div>
          </div>
          <div class="arrival-container">${boxes}
          </div>${state.form ?? DECL_FORM}</main></body></html>`;
}

const LOGIN_FORM =
  '<html><body><form action="?module=login&lang=en" method="post"><input type="email" name="username"><input type="password" name="password"><input type="hidden" name="submited" value="1" /></form></body></html>';

export function startFakeCamex(state: FakeCamex): {
  url: string;
  requests: { method: string; query: string; body: string }[];
  stop: () => void;
} {
  const requests: { method: string; query: string; body: string }[] = [];
  let declared = false;
  let uploaded = false;
  let session = 0;
  const seen = new Map<string, number>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      // NBG's rates for the commands that need the customs line; not a Camex request, so not logged.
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

      const raw = await req.arrayBuffer();
      const body = new TextDecoder().decode(raw);
      requests.push({ method: req.method, query: url.search, body });
      // As camex.ge answered its home page and its sign-in on 20-12-2026.
      if (state.challenged) {
        return new Response("<title>Just a moment...</title>", { status: 403, headers: { "cf-mitigated": "challenge" } });
      }

      const request = `${req.method} ${url.search}`;
      seen.set(request, (seen.get(request) ?? 0) + 1);
      if (state.signedInElsewhere?.(request, seen.get(request)!)) {
        session++;
      }

      const signedIn = req.headers.get("cookie") === camexSession(session);
      const module = url.searchParams.get("module");
      if (module === "login" && req.method === "POST") {
        if (state.signInForbidden) {
          return new Response("Forbidden", { status: 403 });
        }

        const form = new URLSearchParams(body);
        const ok = form.get("username") === state.username && form.get("password") === state.password && form.get("submited") === "1";
        if (ok) {
          session++;
        }

        return ok
          ? new Response("", {
              status: 302,
              headers: [
                ["Location", `${url.origin}/?module=profile&lang=en`],
                ...(state.signInCookies ?? camexSession(session).split("; ")).map((c): [string, string] => ["Set-Cookie", `${c}; path=/`]),
              ],
            })
          : new Response(LOGIN_FORM, { headers: { "Set-Cookie": "PHPSESSID=anon; path=/" } });
      }

      if (module === "profile" && req.method === "GET") {
        if (!signedIn) {
          return new Response("", { status: 302, headers: [["Location", `${url.origin}/?module=login&lang=en`], ...SIGNED_OUT] });
        }

        const tab = Number(url.searchParams.get("t"));
        if (state.hangs) {
          await Bun.sleep(HANG_MS);
        }

        const answer = state.tabAnswer?.[tab];
        return answer
          ? new Response(answer.body, { status: answer.status })
          : new Response(tabPage(state, tab), { headers: { "Content-Type": "text/html; charset=UTF-8" } });
      }

      const fromPage = req.headers.get("x-requested-with") === "XMLHttpRequest";
      const parcel = state.parcels.find((p) => String(p.id) === url.searchParams.get("id"));
      // Any other address on an ended session. Captured for the two JSON reads; not for a write.
      if (!signedIn) {
        return new Response("", { headers: SIGNED_OUT });
      }

      // The two JSON reads: "Error!" to a request that is not the page's own script, nothing for
      // a parcel in the history.
      if (module === "predeclare" && req.method === "GET") {
        if (!fromPage || (declared && state.declare?.breaksStored)) {
          return new Response("Error!");
        }

        return new Response(
          !parcel || parcel.tab === 7
            ? ""
            : JSON.stringify({
                id: String(parcel.id),
                track: parcel.track ?? "UK0000000001",
                shop: parcel.shop ?? "shop.example",
                shen: parcel.amount ?? "39",
                invoice_ccy: parcel.currency ?? "EUR",
                comment: parcel.comment ?? "წიგნი",
                package_type_id: parcel.type ?? "8",
                item_count: parcel.quantity === undefined ? "1" : parcel.quantity,
                invoice_file: parcel.invoice ? `${url.origin}/?module=invoice&package_id=${parcel.id}` : null,
                receipt_file: null,
                is_pre: parcel.pre ? 1 : 0,
                country_id: parcel.pre ? "0" : 1,
              }),
        );
      }

      // The stored file itself: a link of the page, so it asks for no header.
      if (module === "invoice" && req.method === "GET") {
        if (uploaded && state.upload?.breaksFile) {
          return new Response("", { status: 500 });
        }

        if (uploaded && state.upload?.cutsFile) {
          const cut = new ReadableStream({
            async start(c) {
              c.enqueue(new TextEncoder().encode("%PDF"));
              await Bun.sleep(20);
              c.error();
            },
          });
          return new Response(cut, { headers: { "Content-Disposition": 'attachment; filename="invoice.pdf"' } });
        }

        const held = state.parcels.find((p) => String(p.id) === url.searchParams.get("package_id"));
        return held?.invoice && held.tab !== 7
          ? new Response(held.invoice === true ? OLD_INVOICE : held.invoice, {
              headers: { "Content-Type": "application/octet-stream", "Content-Disposition": 'attachment; filename="invoice.pdf"' },
            })
          : new Response("\ufeff", { headers: { "Content-Type": "text/html; charset=UTF-8" } });
      }

      // Asked by a script before 5.13.0 alone, the differentials' baseline among them.
      if (module === "check_invoice" && req.method === "GET") {
        return new Response(fromPage ? JSON.stringify({ invoice: parcel?.invoice ? 1 : 0 }) : "Error!");
      }

      // Its two writes are asked for the page's own header as its JSON reads are; not seen refused without it.
      if (req.method === "POST" && !fromPage) {
        return new Response("Error!");
      }

      if (module === "predeclare" && req.method === "POST") {
        const form = new URLSearchParams(body);
        const d = state.declare ?? {};
        const edited = state.parcels.find((p) => String(p.id) === form.get("id"));
        const taken = !edited && state.parcels.some((p) => (p.track ?? "").toLowerCase() === (form.get("tracking") ?? "").toLowerCase());
        if (taken && d.answer === undefined) {
          return new Response("2");
        }

        if (d.answer === undefined || d.stores) {
          const fields = {
            shop: form.get("shop") ?? "",
            amount: form.get("price") ?? "",
            currency: form.get("currency") ?? "",
            comment: form.get("comment") ?? "",
            type: form.get("product_type") ?? "",
            quantity: form.get("quantity"),
          };
          if (edited) {
            Object.assign(edited, fields, { state: "paid" }, form.has("tracking") ? { track: form.get("tracking")! } : {});
            if (d.hidden) {
              edited.tab = 0;
            }
          } else {
            // As seen 20-11-2026: a declaration sent before Camex has the parcel is its own row in tab 6.
            state.parcels.push({
              id: Math.max(20000100, ...state.parcels.map((p) => p.id + 1)),
              tab: d.hidden ? 0 : 6,
              pre: true,
              track: form.get("tracking")!,
              ...fields,
            });
          }
        }

        declared = true;
        if (d.breaksTabs) {
          state.tabAnswer = Object.fromEntries([6, 1, 2, 3, 7].map((t) => [t, { status: 500, body: "" }]));
        }

        return new Response(d.answer ?? "1", { status: d.status ?? 200 });
      }

      if (module === "upload" && req.method === "POST") {
        const form = await new Response(raw, { headers: { "Content-Type": req.headers.get("content-type")! } }).formData();
        const target = state.parcels.find((p) => String(p.id) === form.get("package_id"));
        const status = state.upload?.status ?? 200;
        if (target && (state.upload?.stores ?? status === 200)) {
          target.invoice = await (form.get("file") as File).bytes();
        }

        uploaded = true;
        return new Response('{"status":"ok"}', { status });
      }

      return new Response("not found", { status: 404 });
    },
  });

  return { url: `http://127.0.0.1:${server.port}/`, requests, stop: () => server.stop(true) };
}
