// Every command on a profile with no add-on's table and no [dashboard]: what each says there, and what it
// leaves alone. status.ts is in tests/status.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, writes } from "./fake-boxette.ts";
import { startFakeCamex } from "./fake-camex.ts";
import { startFakeChromium } from "./fake-chromium.ts";
import { ORDER_LINKS, PAGE_TEXT, TRACK_LINKS } from "../plugin/skills/amanati/scripts/amazon/amazon-pages.ts";
import { PAGE_PROBE } from "../plugin/skills/amanati/scripts/amazon/amazon-signin.ts";
import { startFakeU2g } from "./fake-usa2georgia.ts";
import { fakeBin, passItem, runScript, secret, tempDir } from "./harness.ts";
import { ADDON_PREVIEW, ADDON_RECORDS, ADDON_SAYS, ADDON_TABLE } from "./addon-words.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
const PASSWORD = secret("invented-password");
const USER = "test@example.test";
const TRACK = "1Z9990001999";

const stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((s) => s());
});

// The fixture as it is, bar the stand-ins' addresses: no add-on's table, no [dashboard]. A [browser] on a
// stand-in Chromium records any read an add-on would make.
function minimal(over: (toml: string) => string = (t) => t) {
  const boxette = startFakeBoxette({
    token: "t",
    roomCode: "BX5555",
    parcels: [
      {
        shipmentId: 7,
        commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
        onlineShop: "store.moma.org",
        declaredUsd: "52.00",
        isDeclared: true,
        services: [113, 209],
        trCode: TRACK,
        description: "",
        shipmentTypeId: 3,
        isPaid: null,
        isDetainedAtCustoms: false,
        commonStatusDate: null,
        receiveTcountryExpectedDate: null,
      },
    ],
  });
  const chromium = startFakeChromium();
  stops.push(boxette.stop, chromium.stop);

  const dir = tempDir();
  const calls = join(dir, "calls");
  fakeBin(
    dir,
    "pass-cli",
    `echo "pass-cli $*" >> "${calls}"\ncase "$*" in "item view"*) echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`,
  );
  const toml =
    readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${boxette.url}"`) +
    `\n[browser]\ncdp_url = "${chromium.url}"\nchromium = "/nonexistent/chromium"\n`;
  expect(toml).not.toMatch(ADDON_TABLE);
  expect(toml).not.toMatch(/^\[dashboard\]/m);
  writeFileSync(join(dir, "profile.toml"), over(toml));

  // NBG's address on a closed port: a rate read none of these commands should make fails loudly.
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: "http://127.0.0.1:1/nbg" };
  const called = (): string[] => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
  return { boxette, chromium, dir, env, called, run: (script: string, args: string[]) => runScript(script, args, env) };
}

const noAddonPart = (out: string): void => {
  expect(out).not.toMatch(ADDON_SAYS);
};

describe("dashboard.ts refresh", () => {
  test("writes the local page and its data, prints the page's path and the summary alone, and reads nothing of an add-on's", async () => {
    const t = minimal();
    const out = join(t.dir, "out");
    const r = await t.run("dashboard.ts", ["refresh", "--out", out]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(readdirSync(out).sort()).toEqual(["dashboard.html", "dashboard.json"]);
    // No [dashboard]: no data:, dashboard: or next: line; a page of the user's own is to be made, unasked.
    const said = [join(out, "dashboard.html"), "1 parcel on its way · nothing needs you · 2 wait for your yes"];
    expect(r.out.trim().split("\n")).toEqual([...said, expect.stringMatching(/^dashboard written \S+, to hand over$/)]);
    // Declined: the local page is the dashboard, and nothing more is said.
    writeFileSync(join(t.dir, "profile.toml"), `${readFileSync(join(t.dir, "profile.toml"), "utf8")}\n[dashboard]\nartifact = false\n`);
    expect((await t.run("dashboard.ts", ["refresh", "--out", out])).out.trim().split("\n")).toEqual(said);
    expect(t.chromium.http).toEqual([]);
    expect(t.chromium.sent).toEqual([]);
  });
});

describe("boxette.ts create", () => {
  const spec = (dir: string): string => {
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 stand-in");
    const path = join(dir, "spec.json");
    writeFileSync(
      path,
      JSON.stringify({
        shipTo: ["Someone", "1 Warehouse Rd BX5555", "Wilmington, DE"],
        invoice: join(dir, "invoice.pdf"),
        orders: [
          {
            shop: "shop.example",
            orderId: "1",
            currency: "USD",
            tax: 0,
            shipping: 0,
            total: 20,
            lines: [{ title: "toy", categoryId: 3, qty: 1, price: 20, description: "სათამაშო" }],
          },
        ],
        trackCode: null,
      }),
    );
    return path;
  };

  test("the preview has no add-on's part and keeps none's preview", async () => {
    const t = minimal();
    const path = spec(t.dir);
    const r = await t.run("boxette.ts", ["create", path]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    noAddonPart(r.out);
    expect(r.out.trim().endsWith("nothing sent: on the user's yes, run it again with --yes")).toBe(true);
    expect(existsSync(path.replace(/\.json$/, ADDON_PREVIEW))).toBe(false);
    expect([writes(t.boxette.requests), t.chromium.http]).toEqual([[], []]);
  });

  test("--yes files the parcel and says nothing of an add-on after", async () => {
    const t = minimal();
    const path = spec(t.dir);
    const r = await t.run("boxette.ts", ["create", path, "--yes"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(writes(t.boxette.requests).map((w) => w.path)).toEqual(["shipment/create-shipment"]);
    // The stand-in answers id 999 and lists nothing new; the confirmation is the whole output.
    expect(r.out).toBe("filed: 999; Boxette's list does not show it yet\n");
    expect(existsSync(path.replace(/\.json$/, ADDON_RECORDS))).toBe(false);
    expect(t.chromium.http).toEqual([]);
  });
});

// Each forwarder's own profile, as its filing tests write it: no add-on's table, no [dashboard].
describe("camex.ts and usa2georgia.ts create previews", () => {
  const profile = (id: string, name: string, room: string, api: string): string =>
    `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.${id}]\nname = "${name}"\nlogin = "Test/${name}"\nroom_codes = ["${room}"]\napi = "${api}"\n`;

  function forwarder(
    fake: { url: string; stop: () => void },
    id: string,
    name: string,
    room: string,
    host: string,
    order: Record<string, unknown>,
    trackCode: string,
    shipTo: string[],
  ) {
    stops.push(fake.stop);
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: [`https://${host}/`] })}'`);
    writeFileSync(join(dir, "profile.toml"), profile(id, name, room, fake.url));
    writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 an invoice");
    const path = join(dir, "spec.json");
    writeFileSync(path, JSON.stringify({ trackCode, shipTo, invoice: join(dir, "invoice.pdf"), orders: [order] }));
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: `${fake.url}nbg` };
    return { path, run: (script: string) => runScript(script, ["create", path], env) };
  }

  test("camex.ts: no add-on's part, and none's preview kept", async () => {
    const fake = startFakeCamex({ username: USER, password: PASSWORD, parcels: [] });
    const order = {
      shop: "games.example",
      orderId: "G-1",
      currency: "GBP",
      tax: 0,
      shipping: 0,
      total: 37.2,
      lines: [{ title: "A game", qty: 1, categoryId: 23, description: "ვიდეო თამაში", price: 37.2 }],
    };
    const f = forwarder(fake, "camex", "Camex", "CX0000", "camex.ge", order, "GB000000001GB", [
      "A Reader",
      "Unit 1 CX0000",
      "London",
      "United Kingdom",
    ]);
    const r = await f.run("camex.ts");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    noAddonPart(r.out);
    expect(r.out.trim().endsWith("nothing sent: on the user's yes, run it again with --yes")).toBe(true);
    expect(existsSync(f.path.replace(/\.json$/, ADDON_PREVIEW))).toBe(false);
  });

  test("usa2georgia.ts: no add-on's part, and none's preview kept", async () => {
    const fake = startFakeU2g({ email: USER, password: PASSWORD });
    const order = {
      shop: "books.example",
      orderId: "B-1",
      currency: "USD",
      tax: 0,
      shipping: 0,
      total: 39,
      lines: [{ title: "A book", qty: 1, categoryId: 4901, price: 39 }],
    };
    const f = forwarder(fake, "usa2georgia", "USA2Georgia", "UG0000", "core.usa2georgia.com", order, "TBA000000000007", [
      "A Reader",
      "1 Warehouse Dr",
      "UG0000 X",
      "New Castle, DE 19720",
      "United States",
    ]);
    const r = await f.run("usa2georgia.ts");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    noAddonPart(r.out);
    expect(r.out.trim().endsWith("nothing sent: on the user's yes, run it again with --yes")).toBe(true);
    expect(existsSync(f.path.replace(/\.json$/, ADDON_PREVIEW))).toBe(false);
  });
});

test("doctor.ts with Proton Pass and a forwarder, no add-on: no Google line, all good", async () => {
  const boxette = startFakeBoxette({ token: "t", roomCode: "BX5555", parcels: [] });
  stops.push(boxette.stop);
  const dir = tempDir();
  fakeBin(
    dir,
    "pass-cli",
    `case "$*" in --version) echo "Proton Pass CLI 9.8.7 (stand-in)";; *"--item-title Boxette "*) echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://boxette.ge"] })}';; "vault list"*) echo '{"vaults":[]}';; *) exit 1;; esac`,
  );
  const toml = readFileSync(FIXTURE, "utf8")
    .replace(/^api = .*$/m, `api = "${boxette.url}"`)
    .replace(/\n\[amazon\]\n[^\n]*\n/, "\n")
    .replace(/\n\[\[mailboxes\]\][\s\S]*$/, "\n");
  writeFileSync(join(dir, "profile.toml"), toml);
  const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
  expect(r.err).toBe("");
  expect(r.out.trim().split("\n").slice(1)).toEqual([
    expect.stringMatching(/^  ok   bun: /),
    "  ok   pass-cli: 9.8.7",
    "  ok   Proton Pass: your own session answers",
    "  ok   Boxette: signed in, 0 parcels read",
    "  --   mailboxes: none set up: an invoice PDF handed over needs none (`setup.ts add mailbox <address>` adds one)",
    "  --   Amazon: not set up: its orders come from mail or a PDF (`setup.ts add amazon` adds it)",
    "All good.",
  ]);
  expect(r.code).toBe(0);
});

// Nothing missing from the profile may cost a server or a browser: the refusal comes first.
describe("a part the profile lacks", () => {
  test("mail.ts find with no [[mailboxes]]: one line with the command that adds one and the way that needs none, nothing asked of a password manager or himalaya", async () => {
    const t = minimal((toml) => toml.replace(/\n\[\[mailboxes\]\][\s\S]*?(?=\n\[browser\])/, "\n"));
    const himalaya = join(t.dir, "himalaya-calls");
    fakeBin(t.dir, "himalaya", `echo "$*" >> "${himalaya}"`);
    expect(readFileSync(t.env.AMANATI_PROFILE, "utf8")).not.toContain("[[mailboxes]]");
    const r = await t.run("mail.ts", ["find", "--since", "2026-11-01"]);
    expect(r.code).not.toBe(0);
    expect(r.err.trim().split("\n")).toEqual([
      "mail: no mailbox is set up to search: `setup.ts add mailbox <address>` adds one, and an invoice PDF handed over needs none",
    ]);
    expect(r.out).toBe("");
    expect([t.called(), existsSync(himalaya)]).toEqual([[], false]);
  });

  // A fresh browser folder (16-12-2026): Amazon answers the order page with /nojavascript until its
  // home page's script has set its cookie, and no sign-in is asked for on the way.
  test("amazon.ts order on a fresh browser folder: past /nojavascript by the home page, the order read", async () => {
    const t = minimal();
    const ORDER = "222-0000000-0000002";
    const page = readFileSync(join(import.meta.dir, "fixtures", "amazon-order-unshipped.txt"), "utf8");
    const opened = (): string[] => t.chromium.sent.filter((s) => s.method === "Page.navigate").map((s) => String(s.params.url));
    const homeSeen = (): boolean => opened().includes("https://www.amazon.com/");
    t.chromium.evaluate = (expression) => {
      const asked = new URL(opened().at(-1) ?? "about:blank").pathname;
      const path = asked === "/" || homeSeen() ? asked : "/nojavascript";
      const answers: Record<string, unknown> = {
        "location.pathname": path,
        "document.cookie": homeSeen() ? "session-id=1; rxc=AB" : "session-id=1",
        [PAGE_PROBE]: { host: "www.amazon.com", path, visible: [], text: "" },
        [PAGE_TEXT]: path === "/nojavascript" ? "JavaScript is disabled" : page,
        [TRACK_LINKS]: [],
        [ORDER_LINKS]: [],
      };
      return answers[expression];
    };

    const r = await t.run("amazon.ts", ["order", ORDER, "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).orderId).toBe(ORDER);
    expect(opened().map((u) => new URL(u).pathname)).toEqual(["/your-orders/order-details", "/", "/your-orders/order-details"]);
  });

  test("amazon.ts order with no [amazon]: one line with the command that adds it, no browser and no password manager", async () => {
    const t = minimal((toml) => toml.replace(/\n\[amazon\]\n[^\n]*\n/, "\n"));
    expect(readFileSync(t.env.AMANATI_PROFILE, "utf8")).not.toContain("[amazon]");
    const r = await t.run("amazon.ts", ["order", "111-0000000-0000000"]);
    expect(r.code).not.toBe(0);
    expect(r.err.trim().split("\n")).toEqual(["amazon: Amazon is not set up: `setup.ts add amazon`"]);
    expect(r.out).toBe("");
    expect([t.called(), t.chromium.http]).toEqual([[], []]);
  });
});
