// boxette.ts end to end against a fake Boxette: the real script, a fixture profile, a fake
// pass-cli, and HOME in a temp dir so the token cache is the test's own.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "./fake-boxette.ts";
import { fakeBin, keptSignIn, ledgerFile, passItem, runScript, secret, SKILL_ROOT, tempDir } from "./harness.ts";
import { ADDON_SAYS } from "./addon-words.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
const ROOM = "BX5555";
const TOKEN = secret("fresh-token");
const EXPECTED = "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE";
const WAREHOUSE = "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK";
const TRANSIT = "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY";
const READY = "COMMON_STATUS_READY_FOR_PICKUP";
const DELIVERED = "COMMON_STATUS_DELIVERED";

const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) echo "Error: no such field" >&2; exit 1;; esac`;

const API_LINE = /^api = "?(.*?)"?$/m;

let stop: (() => void) | null = null;
const stops: (() => void)[] = [];
afterEach(() => {
  stop?.();
  stop = null;
  stops.splice(0).forEach((s) => s());
});

type Setup = {
  parcels?: Record<string, unknown>[];
  profile?: (toml: string) => string;
  cachedToken?: string;
  cachedFor?: Record<string, string>; // the login or address the token was made with, in place of the profile's
  refuseWrites?: boolean;
  fake?: Partial<FakeState>;
};

async function setup(s: Setup = {}) {
  const state: FakeState = {
    token: TOKEN,
    roomCode: ROOM,
    parcels: s.parcels ?? [],
    ...(s.refuseWrites === undefined ? {} : { refuseWrites: s.refuseWrites }),
    ...s.fake,
  };
  const fake = startFakeBoxette(state);
  stop = fake.stop;

  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  const toml = readFileSync(FIXTURE, "utf8").replace(API_LINE, `api = "${fake.url}"`);
  const profile = (s.profile ?? ((t) => t))(toml);
  writeFileSync(join(dir, "profile.toml"), profile);
  writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 stand-in");

  if (s.cachedToken) {
    keptSignIn(dir, "boxette.json", { token: s.cachedToken, login: "Test/Boxette", api: API_LINE.exec(profile)![1]!, ...s.cachedFor });
  }

  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  const spec = (over: Record<string, unknown> = {}) => {
    const path = join(dir, `spec-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(
      path,
      JSON.stringify({
        shipTo: ["Someone", `1 Warehouse Rd ${ROOM}`, "Wilmington, DE"],
        invoice: join(dir, "invoice.pdf"),
        orders: [order(20)],
        trackCode: null,
        ...over,
      }),
    );
    return path;
  };

  const ledger = (): Record<string, unknown>[] => {
    const path = ledgerFile(dir);
    return existsSync(path)
      ? readFileSync(path, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  };

  return {
    fake,
    env,
    spec,
    dir,
    ledger,
    run: (args: string[]) => runScript("boxette.ts", args, env),
    // dismiss and the ledger's check, which boxette.ts took before 5.0.0.
    ledgerRun: (args: string[]) => runScript("ledger.ts", args, env),
  };
}

// A ledger that reads but takes no append: the filing's checks pass, its record fails.
function readOnlyLedger(dir: string): void {
  mkdirSync(dirname(ledgerFile(dir)), { recursive: true });
  writeFileSync(ledgerFile(dir), "");
  chmodSync(ledgerFile(dir), 0o444);
}

// One $price order from shop.example, as a spec's `orders` entry.
const order = (price: number) => ({
  shop: "shop.example",
  orderId: "1",
  currency: "USD",
  tax: 0,
  shipping: 0,
  total: price,
  lines: [{ title: "toy", categoryId: 3, qty: 1, price, description: "სათამაშო" }],
});

// The entry a filing prints when it could not record one: the line after its warning, JSON alone.
function printedEntry(err: string): string {
  const lines = err.split("\n");
  const at = lines.findIndex((l) => l.includes("save the next line as entry.json"));
  expect(at).toBeGreaterThanOrEqual(0);
  expect(lines.length).toBeGreaterThan(at + 1);
  return lines[at + 1]!;
}

const parcel = (over: Record<string, unknown>) => ({
  shipmentId: 1,
  commonStatusCode: EXPECTED,
  onlineShop: "other.example",
  declaredUsd: "10.00",
  isDeclared: true,
  services: [113],
  trCode: null,
  description: "",
  shipmentTypeId: 3,
  isPaid: null,
  isDetainedAtCustoms: false,
  commonStatusDate: null,
  receiveTcountryExpectedDate: null,
  editForm: {
    trackCode: null,
    isDeclared: true,
    shipmentServiceIds: [113, 39, 203, 209],
    departIdPreDelivery: 1,
    addressIdPreDelivery: null,
  },
  ...over,
});

const DRY_RUN_LINES_MAX = 10; // docs/VOICE.md: a one-line order's dry run fits a glance
// The fixture's rulings at their defaults, said first in a dry run until Boxette has an order on
// record (rulings.ts, D17): once, so outside the glance the declaration fits.
const OPENING = [
  "Set for you, until you rule otherwise:",
  "  postage is left out of a declaration — `setup.ts set declare.shipping true`",
  "  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`",
  "  extra insurance covers a parcel's value beyond Boxette's own — `setup.ts set forwarders.boxette.insurance_top_up false`",
  "  Boxette clears a parcel through customs at the 300 GEL limit — `setup.ts set forwarders.boxette.customs_service false`",
];

describe("create", () => {
  test("without --yes a create is a dry run: nothing sent", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec()]);
    expect(r.err).toBe("");
    expect(r.out).toContain("declared 20.00 USD");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  // docs/VOICE.md: a dry run is what a yes approves, not the request. 42 lines became 7 on 12-12-2026.
  test("a dry run says the parcel, its lines, the total against the limit and the services by Boxette's names; the request only under --body", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec()]);
    expect(r.err).toBe("");
    const all = r.out.trimEnd().split("\n");
    expect(all.slice(0, OPENING.length)).toEqual(OPENING);
    const said = all.slice(OPENING.length);
    expect(said[0]).toBe("shop.example, no track code yet, invoice attached (pdf)");
    const tracked = await t.run(["create", t.spec({ trackCode: "1Z123" })]);
    expect(tracked.out.split("\n")[OPENING.length]).toBe("shop.example, track 1Z123, invoice attached (pdf)");
    expect(said.slice(-3)).toEqual([
      "declared 20.00 USD = 54.00 GEL at NBG 2.7 (limit 300 GEL)",
      "services: service 113, service 39, service 203, service 209; extra insurance: no",
      "nothing sent: on the user's yes, run it again with --yes",
    ]);
    expect(r.out).not.toContain("{");
    expect(said.length).toBeLessThanOrEqual(DRY_RUN_LINES_MAX);

    // The request as it would be sent, for whoever asks: the same lines, then the body.
    const whole = await t.run(["create", t.spec(), "--body"]);
    const lines = whole.out.trimEnd().split("\n").slice(OPENING.length);
    expect(lines.slice(0, said.length - 1)).toEqual(said.slice(0, -1));
    expect(JSON.parse(lines.slice(said.length - 1, -1).join("\n"))).toMatchObject({
      onlineShop: "shop.example",
      shipmentServiceIds: [113, 39, 203, 209],
      invoiceFile: { fileExtension: "pdf", fileContentInBase64: expect.stringMatching(/^<\d+ base64 chars>$/) },
    });
    expect(lines.at(-1)).toBe(said.at(-1));
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a total just under the line is said under it: 299.997 GEL prints as 299.99, with no 208", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec({ orders: [order(111.11)] })]);
    expect(r.out).toContain(
      "declared 111.11 USD = 299.99 GEL at NBG 2.7 (limit 300 GEL)\nservices: service 113, service 39, service 203, service 209;",
    );
    expect(r.err).toContain("299.99 GEL today is within 5% of 300");
  });

  test("an update's dry run opens with its parcel, and still lists what changes against the parcel as Boxette has it", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const r = await t.run(["update", "4", t.spec({ invoice: null })]);
    const said = r.out.trimEnd().split("\n");
    expect(said[OPENING.length]).toMatch(/^parcel 4: shop\.example, /);
    expect(said).toContain("--- changes against the parcel as Boxette has it:");
    expect(said).not.toContain("{"); // the request's first line: a change may quote a value as JSON
    expect((await t.run(["update", "4", t.spec({ invoice: null }), "--body"])).out).toContain('"shipmentId": 4');
  });

  test("files with the profile's settings", async () => {
    const t = await setup({ profile: (toml) => toml.replace("pickup_office_id = 1", "pickup_office_id = 4") });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    const [sent] = writes(t.fake.requests);
    expect(sent!.path).toBe("shipment/create-shipment");
    expect(sent!.body).toMatchObject({
      fromCountryId: 2,
      deliveryFromFcountryTypeId: 1,
      departIdPreDelivery: 4,
      shipmentServiceIds: [113, 39, 203, 209],
    });
  });

  test("the address gate refuses another forwarder's room code, naming it", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec({ shipTo: ["Someone", "9 Other St OF1234", "Newark, DE"] }), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not filed: the order ships to OtherForwarder's warehouse, not Boxette's");
    expect(writes(t.fake.requests)).toEqual([]);

    // An update that gives an address is held to it too, and records nothing: its parcel is filed already.
    const u = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const updated = await u.run([
      "update",
      "4",
      u.spec({ shipTo: ["Someone", "9 Other St OF1234", "Newark, DE"], invoice: null }),
      "--yes",
    ]);
    expect(updated.err).toContain("not filed: the order ships to OtherForwarder's warehouse, not Boxette's");
    expect(updated.err).not.toContain("recorded");
    expect(u.ledger()).toEqual([]);
    expect(writes(u.fake.requests)).toEqual([]);
  });

  // Where an order ships is asked before what money it is in: an amazon.es order sent to an
  // address in Portugal is not this forwarder's, and its euros are beside the point.
  test("an order in euros shipped past every forwarder is not filed for its address, and nothing is recorded", async () => {
    const t = await setup();
    const euro = { ...order(20), shop: "amazon.es", orderId: "222-0000000-0000013", currency: "EUR" };
    const r = await t.run([
      "create",
      t.spec({ shipTo: ["Alex Example", "Rua de Teste 1", "SEIXAL, SEIXAL 0000-000", "Portugal"], orders: [euro] }),
      "--yes",
    ]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      "not filed: the order ships to an address with no forwarder's room code: Alex Example, Rua de Teste 1, SEIXAL, SEIXAL 0000-000, Portugal",
    );
    expect(r.err).toContain('if it truly ships elsewhere: `ledger.ts dismiss "amazon.es #222-0000000-0000013" --reason …`');
    expect(r.err).not.toContain("declares in USD");
    expect(t.ledger()).toEqual([]);
    expect(writes(t.fake.requests)).toEqual([]);

    // Shipped to this account in euros, the money is what stops it.
    const here = await t.run(["create", t.spec({ orders: [euro] }), "--yes"]);
    expect(here.err).toContain("the invoice is in EUR, but this forwarder declares in USD");
  });

  test("a profile room code that is not the account's stops the run", async () => {
    const t = await setup({ profile: (toml) => toml.replace('name = "Boxette"', 'name = "Boxette"\nroom_codes = ["ZZ0000"]') });
    const r = await t.run(["create", t.spec()]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`the account's room code ${ROOM} is not in [forwarders.boxette] room_codes`);
  });

  test("no [forwarders.boxette] stops boxette.ts", async () => {
    const t = await setup({ profile: (toml) => toml.replace(/\[forwarders\.boxette\][\s\S]*?(?=\n\[)/, "") });
    const r = await t.run(["list"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("Boxette is not set up: `setup.ts add forwarder boxette`");
  });

  test("a USPS twin of a stored code is a duplicate", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, trCode: "420197209300100000000000000258" })] });
    const r = await t.run(["create", t.spec({ trackCode: "9300100000000000000258" }), "--yes"]);
    expect(r.err).toContain("is already on parcel 7");
    expect(writes(t.fake.requests)).toEqual([]);
  });
});

describe("update and delete", () => {
  test("update on an expected parcel sends one write, and with no add-on says nothing of one", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const r = await t.run(["update", "4", t.spec({ invoice: null }), "--yes"]);
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests)).toHaveLength(1);
    expect(r.out).not.toMatch(ADDON_SAYS);
  });

  test("an update without --yes on an expected parcel sends no write and lists the change", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const d = await t.run(["update", "4", t.spec({ invoice: null })]);
    expect(d.err).toBe("");
    expect(d.out).toContain("--- changes against the parcel as Boxette has it:");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("invoice null re-sends the stored invoice, which Boxette demands on a parcel with 208", async () => {
    const stored = { fileExtension: "pdf", fileContentInBase64: "U1RPUkVE" };
    const above = { shipmentServiceIds: [113, 39, 203, 209, 208], invoiceFile: stored };
    const t = await setup({ parcels: [parcel({ shipmentId: 13, editForm: { ...parcel({}).editForm, ...above } })] });
    const big = t.spec({ invoice: null, orders: [order(200)] });

    const d = await t.run(["update", "13", big]);
    expect(d.out).toContain("invoiceFile: the stored one, sent back unchanged");
    expect(writes(t.fake.requests)).toEqual([]);

    const r = await t.run(["update", "13", big, "--yes"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect((writes(t.fake.requests)[0]!.body as Record<string, unknown>).invoiceFile).toEqual(stored);
  });

  test("a parcel with 208 and no stored invoice is refused before the dry run, not by Boxette", async () => {
    const t = await setup({
      parcels: [parcel({ shipmentId: 14, editForm: { ...parcel({}).editForm, shipmentServiceIds: [113, 39, 203, 209, 208] } })],
    });
    const big = t.spec({ invoice: null, orders: [order(200)] });
    for (const args of [
      ["update", "14", big],
      ["update", "14", big, "--yes"],
    ]) {
      const r = await t.run(args);
      expect(r.code).toBe(1);
      expect(r.err).toContain("parcel 14 has no invoice stored and 208 needs one: give the spec an invoice file");
    }

    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a refusal prints Boxette's message and every field it names, however long the body", async () => {
    const t = await setup({ refuseWrites: true });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("create: HTTP 400 მონაცემები არასწორია. გთხოვთ, შეამოწმოთ ველები.");
    expect(r.err).toContain("fileExtension: მნიშვნელობა არ უნდა იყოს ცარიელი.");
    expect(r.err).toContain("fileContentInBase64: მნიშვნელობა არ უნდა იყოს ცარიელი.");
  });

  test("past expected, a declared parcel is refused", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 5, commonStatusCode: WAREHOUSE })] });
    const r = await t.run(["update", "5", t.spec(), "--yes"]);
    expect(r.err).toMatch(/parcel 5 is RECEIVED_AT_THE_INSTOCK and already declared/);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("delete refuses a parcel past expected and sends nothing", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 6, commonStatusCode: TRANSIT })] });
    const r = await t.run(["delete", "6", "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/the web app deletes only expected parcels/);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("delete without --yes shows the parcel and sends nothing", async () => {
    const t = await setup({
      parcels: [parcel({ shipmentId: 4, onlineShop: "shop.example", trCode: "1Z999AA10123456784", declaredUsd: "42.50" })],
    });
    const r = await t.run(["delete", "4"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("parcel 4");
    expect(r.out).toContain("shop.example");
    expect(r.out).toContain("…6784");
    expect(r.out).toContain("$42.50");
    expect(r.out).toContain("not deleted: run again with --yes");
    expect(writes(t.fake.requests)).toEqual([]);
    expect(t.ledger()).toEqual([]);
  });

  test("delete --yes sends the delete and records it", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const r = await t.run(["delete", "4", "--yes"]);
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests)).toEqual([{ method: "DELETE", path: "shipment/delete-shipment", body: { shipmentId: 4 } }]);
    expect(t.ledger().map((e) => e.event)).toEqual(["delete"]);
    expect(r.out.trim()).toMatch(/^parcel 4 · \S+ · (…\d{4}|no track code) · (\$\d+\.\d{2}|not declared)\ndeleted$/);
  });
});

describe("errors are one line that says what to do", () => {
  const oneLine = (err: string) => expect(err.trim().split("\n")).toHaveLength(1);

  test("an unreachable API is named, not a stack trace", async () => {
    // A cached token sends the first call through request(), not login().
    const t = await setup({ cachedToken: "cached", profile: (toml) => toml.replace(/^api = .*$/m, 'api = "http://127.0.0.1:1/api/v1/"') });
    const r = await t.run(["me"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toMatch(/^boxette: cannot reach http:\/\/127\.0\.0\.1:1\/api\/v1\/: /);
  });

  test("a spec that is not JSON names the file", async () => {
    const t = await setup();
    const bad = t.spec().replace(/\.json$/, "-bad.json");
    writeFileSync(bad, "{ not json");
    const r = await t.run(["create", bad]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain(`boxette: spec ${bad} is not JSON`);
  });

  test("a spec or ledger-add file holding null names the file", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
    const nul = join(t.dir, "null.json");
    writeFileSync(nul, "null");

    for (const args of [
      ["create", nul],
      ["ledger-add", nul],
    ]) {
      const r = await t.run(args);
      expect(r.code).toBe(1);
      oneLine(r.err);
      expect(r.err).toContain(`${nul} is not a JSON object`);
    }
  });

  test("--status takes only the listed stages", async () => {
    const t = await setup();
    const r = await t.run(["list", "--status", "constructor"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain("--status constructor is not a stage: use one of flight, expected, warehouse, transit, arrived, all");
  });
});

describe("me", () => {
  test("me prints the room and the user, one line", async () => {
    const t = await setup();
    const r = await t.run(["me"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(`room ${ROOM}, user 1`);
  });

  test("an account answer without a user id prints the room alone", async () => {
    const t = await setup({ fake: { meAnswer: { roomNumberToShow: ROOM } } });
    expect((await t.run(["me"])).out.trim()).toBe(`room ${ROOM}`);
  });
});

describe("login", () => {
  test("the token cache is the owner's alone, file and folder", async () => {
    const t = await setup();
    await t.run(["me"]);
    const cache = join(t.env.HOME, ".cache", "amanati");
    expect(statSync(cache).mode & 0o777).toBe(0o700);
    expect(statSync(join(cache, "boxette.json")).mode & 0o777).toBe(0o600);
  });

  test("a stale token is renewed once", async () => {
    const t = await setup({ cachedToken: "stale" });
    const r = await t.run(["me"]);
    expect(r.out).toContain(ROOM);
    expect(t.fake.requests.map((x) => `${x.method} ${x.path}`)).toEqual([
      "GET common/get-basic-user-data",
      "POST common/log-in",
      "GET common/get-basic-user-data",
    ]);
  });

  test("a kept token is sent as it is; one made with another login, at another address, or under another profile, never is", async () => {
    const asked = async (cachedFor: Record<string, string>) => {
      const t = await setup({ cachedToken: TOKEN, cachedFor });
      expect((await t.run(["me"])).out).toContain(ROOM);
      stop?.();
      return t.fake.requests.map((x) => `${x.method} ${x.path}`);
    };
    const [ME, SIGN_IN] = ["GET common/get-basic-user-data", "POST common/log-in"];
    expect(await asked({})).toEqual([ME]);
    expect(await asked({ login: "Test/Another" })).toEqual([SIGN_IN!, ME!]);
    expect(await asked({ api: "https://api.boxette.ge/api/v1/" })).toEqual([SIGN_IN!, ME!]);
    expect(await asked({ profile: "/another/profile.toml" })).toEqual([SIGN_IN!, ME!]);
  });
});

describe("show and arrived", () => {
  test("show falls back to the read-only view once a parcel has shipped", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 8, commonStatusCode: TRANSIT })] });
    const r = await t.run(["show", "8"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toEqual({ view: true, shipmentId: 8 });
  });

  test("arrived lists what is left to do and skips delivered parcels without --all", async () => {
    const t = await setup({
      parcels: [
        parcel({
          shipmentId: 10,
          commonStatusCode: READY,
          isPaid: false,
          priceUsd: "12.50",
          priceNational: "33.75",
          isDetainedAtCustoms: true,
          isDeclared: false,
          readyForPickupDate: { date: "2026-11-15 10:00:00" },
        }),
        parcel({ shipmentId: 11, commonStatusCode: READY, isPaid: true, isDetainedAtCustoms: false, outstockDepartment: 1 }),
        parcel({ shipmentId: 12, commonStatusCode: DELIVERED, isPaid: true }),
      ],
    });
    const r = await t.run(["arrived"]);
    expect(r.out).toContain("10  READY_FOR_PICKUP since 2026-11-15");
    expect(r.out).toContain("open: freight unpaid ($12.50 / 33.75 GEL), held at customs, NOT DECLARED");
    expect(r.out).toMatch(/11 .*\n.*\n.*done, ready for pick-up/);
    expect(r.out).not.toContain("12  ");
    expect((await t.run(["arrived", "--all"])).out).toContain("12  DELIVERED");
  });
});

describe("the ledger", () => {
  test("create appends an entry with every line's key", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec({ trackCode: "1Z123" }), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger()).toEqual([
      expect.objectContaining({
        forwarder: "boxette",
        parcel: 999,
        event: "create",
        trackCode: "1Z123",
        currency: "USD",
        declared: 2000,
        lines: [{ key: "shop.example #1 /1", title: "toy", qty: 1, paid: 2000, declared: 2000, categoryId: 3 }],
      }),
    ]);
    expect(statSync(ledgerFile(t.dir)).mode & 0o777).toBe(0o600);
  });

  test("a dry run appends nothing to the ledger", async () => {
    const t = await setup();
    await t.run(["create", t.spec()]);
    expect(t.ledger()).toEqual([]);
  });

  test("a create answer without an id is resolved by the list diff", async () => {
    const t = await setup({ fake: { createAnswer: { completed: true }, createAdds: parcel({ shipmentId: 1234 }) } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger().map((e) => e.parcel)).toEqual([1234]);
  });

  test("a create whose parcel cannot be found prints the entry for ledger-add", async () => {
    const t = await setup({ fake: { createAnswer: { completed: true } } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger()).toEqual([]);
    expect(JSON.parse(printedEntry(r.err))).toMatchObject({ parcel: null });
    expect(r.err).toContain('"key":"shop.example #1 /1"');
  });

  test("a failed append after a filing exits 0 and prints the entry", async () => {
    const t = await setup();
    readOnlyLedger(t.dir);
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain("could not append to the ledger");
    expect(JSON.parse(printedEntry(r.err))).toMatchObject({ parcel: 999 });
  });

  // Review finding 1 (17-11-2026): the printed fallback must be what ledger-add takes, decimals
  // and all, or a $20 line is recorded as $2000.
  test("a failed append prints ledger-add's own input as JSON alone, which records the same figures", async () => {
    const failing = await setup();
    readOnlyLedger(failing.dir);
    const r = await failing.run(["create", failing.spec(), "--yes"]);
    const printed = printedEntry(r.err);
    expect(JSON.parse(printed)).toMatchObject({ parcel: 999 });
    stop?.();

    const t = await setup({ parcels: [parcel({ shipmentId: 999, declaredUsd: "20.00" })] });
    const entry = join(t.dir, "entry.json");
    writeFileSync(entry, printed);
    expect((await t.run(["ledger-add", entry, "--yes"])).code).toBe(0);
    expect(t.ledger()[0]).toMatchObject({ parcel: 999, lines: [{ key: "shop.example #1 /1", paid: 2000, declared: 2000, categoryId: 3 }] });
  });

  // Review finding 2: the parcel exists by now, so a failed second list read must not exit 1,
  // which reads as "not filed" and invites a duplicate.
  test("a failed list read after a create still exits 0 and prints the entry, its unknown id explained", async () => {
    const t = await setup({ fake: { createAnswer: { completed: true }, failListAfterCreate: true } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(printedEntry(r.err))).toMatchObject({ parcel: null });
    expect(r.err).toContain('replace "parcel": null with the id `list --status expected` shows');
  });

  // Review finding 3: a parcel Boxette registered on its own between the two reads is not ours.
  test("the list diff takes only an expected parcel with this filing's track code", async () => {
    const t = await setup({ fake: { createAnswer: { completed: true }, createAdds: parcel({ shipmentId: 55, trCode: "UNANNOUNCED1" }) } });
    const r = await t.run(["create", t.spec({ trackCode: "1Z123" }), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger()).toEqual([]);
    expect(JSON.parse(printedEntry(r.err))).toMatchObject({ parcel: null });
  });

  test("an update for a parcel not in the account asks for no edit form", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const r = await t.run(["update", "77", t.spec({ invoice: null })]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("no parcel 77 in this account");
    expect(t.fake.requests.some((q) => q.path.startsWith("shipment/get-data-about-shipment-for-edit-shipment"))).toBe(false);
  });

  test("update and delete append their events", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    await t.run(["update", "4", t.spec({ invoice: null }), "--yes"]);
    await t.run(["delete", "4", "--yes"]);
    expect(t.ledger().map((e) => [e.parcel, e.event])).toEqual([
      [4, "update"],
      [4, "delete"],
    ]);
  });

  test("ledger-add without --yes appends nothing; with it, the entry takes Boxette's figures", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, trCode: "9400111", declaredUsd: "46.80" })] });
    const entry = join(t.dir, "entry.json");
    writeFileSync(
      entry,
      JSON.stringify({ parcel: 7, lines: [{ key: "scentshelf.com #7000000 /1", title: "Samples", qty: 8, paid: 46.8 }] }),
    );

    const dry = await t.run(["ledger-add", entry]);
    expect(dry.code).toBe(0);
    expect(dry.out).toContain("--yes");
    expect(t.ledger()).toEqual([]);

    expect((await t.run(["ledger-add", entry, "--yes"])).code).toBe(0);
    expect(t.ledger()).toEqual([
      expect.objectContaining({
        parcel: 7,
        event: "backfill",
        trackCode: "9400111",
        declared: 4680,
        // To the millisecond, as every forwarder's backfill is (11-12-2026; to the second before).
        at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
        lines: [{ key: "scentshelf.com #7000000 /1", title: "Samples", qty: 8, paid: 4680, declared: null }],
      }),
    ]);
  });

  test("ledger-add refuses a line another listed parcel holds: the same package filed twice is shown, not recorded twice", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "25.00" }), parcel({ shipmentId: 8, declaredUsd: "25.00" })] });
    const line = { key: "shop.example #1 /1", title: "Case", qty: 1, paid: 25 };
    const entry = join(t.dir, "entry.json");
    writeFileSync(entry, JSON.stringify({ parcel: 7, lines: [line] }));
    expect((await t.run(["ledger-add", entry, "--yes"])).code).toBe(0);

    writeFileSync(entry, JSON.stringify({ parcel: 8, lines: [line] }));
    const r = await t.run(["ledger-add", entry, "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      "shop.example #1 /1 is already filed as parcel 7: parcels 7 and 8 may be one package filed twice (`show` both)",
    );
    expect(t.ledger().map((e) => e.parcel)).toEqual([7]);

    writeFileSync(entry, JSON.stringify({ parcel: 7, lines: [{ ...line, title: "Phone case" }] }));
    expect((await t.run(["ledger-add", entry, "--yes"])).code).toBe(0);
  });

  test("ledger-add warns of an order another parcel holds under another site of its shop, and adds it", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "25.00" }), parcel({ shipmentId: 8, declaredUsd: "25.00" })] });
    const entry = join(t.dir, "entry.json");
    const add = async (n: number, shop: string): Promise<string> => {
      writeFileSync(entry, JSON.stringify({ parcel: n, lines: [{ key: `${shop} #1 /1`, title: "Case", qty: 1, paid: 25 }] }));
      const r = await t.run(["ledger-add", entry, "--yes"]);
      expect(r.code).toBe(0);
      return r.out;
    };
    expect(await add(7, "shop.test")).not.toContain("warning");
    expect(await add(8, "shop.example")).toContain(
      "\nwarning: shop.example #1 may be filed already, as shop.test #1 on boxette:7: if they are one order, name its shop shop.test here too; if they are two, go on\n",
    );
    expect(t.ledger().map((e) => e.parcel)).toEqual([7, 8]);
  });

  test("ledger-add refuses a parcel not in the account and a malformed key", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
    const entry = join(t.dir, "entry.json");
    writeFileSync(entry, JSON.stringify({ parcel: 8, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 1 }] }));
    expect((await t.run(["ledger-add", entry, "--yes"])).err).toContain("no parcel 8 in this account");
    writeFileSync(entry, JSON.stringify({ parcel: 7, lines: [{ key: "a.com 1", title: "x", qty: 1, paid: 1 }] }));
    expect((await t.run(["ledger-add", entry, "--yes"])).err).toContain('key "a.com 1" is not "shop #orderId /line"');
  });

  const addInput = (t: { dir: string }, parcelId: number): string => {
    const path = join(t.dir, "entry.json");
    writeFileSync(path, JSON.stringify({ parcel: parcelId, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 20 }] }));
    return path;
  };
  const inLedger = (t: { dir: string }, event: string): void => {
    const e = {
      at: "2026-11-17T10:00:00Z",
      forwarder: "boxette",
      parcel: 7,
      event,
      trackCode: null,
      currency: "USD",
      declared: 2000,
      lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: event === "backfill" ? null : 2000 }],
    };
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(e)}\n`);
  };

  test("ledger-add refuses a parcel Boxette has not declared", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: null, isDeclared: false })] });
    const r = await t.run(["ledger-add", addInput(t, 7), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("not declared on Boxette");
    expect(r.err).toContain("update");
    expect(t.ledger()).toEqual([]);
  });

  // Both faults at once: the parcel's own state is said before what the ledger holds elsewhere
  // (11-12-2026, with the shared backfill; the line's other parcel was named first before).
  test("ledger-add of a parcel not declared, holding a line filed on another, says it is not declared", async () => {
    const t = await setup({
      parcels: [parcel({ shipmentId: 8, declaredUsd: null, isDeclared: false }), parcel({ shipmentId: 7, declaredUsd: "20.00" })],
    });
    inLedger(t, "create");
    const r = await t.run(["ledger-add", addInput(t, 8), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("parcel 8 is not declared on Boxette");
    expect(r.err).not.toContain("already filed");
    expect(t.ledger()).toHaveLength(1);
  });

  test("ledger-add refuses a parcel the ledger has from a filing", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" })] });
    inLedger(t, "create");
    const r = await t.run(["ledger-add", addInput(t, 7), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("recorded by its create");
    expect(t.ledger()).toHaveLength(1);
  });

  // Review 17-11-2026: an update whose append failed prints its entry for ledger-add, whose lines
  // carry their declared values; the parcel already has its create in the ledger.
  test("ledger-add takes a filing's printed entry over that parcel's earlier filing", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" })] });
    inLedger(t, "create");
    const path = join(t.dir, "entry.json");
    writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 20, declared: 20 }] }));
    const r = await t.run(["ledger-add", path, "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger()).toHaveLength(2);
    expect(t.ledger()[1]).toMatchObject({ lines: [{ declared: 2000 }] });
  });

  test("ledger-add refuses to blank the declared values a pasted filing entry recorded", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" })] });
    const path = join(t.dir, "entry.json");
    writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 20, declared: 20 }] }));
    expect((await t.run(["ledger-add", path, "--yes"])).code).toBe(0);
    const r = await t.run(["ledger-add", addInput(t, 7), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("would blank the declared values");
    expect(t.ledger()).toHaveLength(1);
  });

  test("ledger-add refuses declared values that do not add up to Boxette's", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" })] });
    const path = join(t.dir, "entry.json");
    writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 20, declared: 19 }] }));
    const r = await t.run(["ledger-add", path, "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("$19.00");
    expect(r.err).toContain("$20.00");
    expect(t.ledger()).toEqual([]);
  });

  // A filing's printed entry holds the total as sent; Boxette may list it a cent short.
  test("ledger-add takes a filing's entry whose total Boxette kept a cent short, and records Boxette's figure", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: 36.9 })] });
    const path = join(t.dir, "entry.json");
    writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 36.91, declared: 36.91 }] }));
    const r = await t.run(["ledger-add", path, "--yes"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(t.ledger()).toMatchObject([{ parcel: 7, declared: 3690, lines: [{ declared: 3691 }] }]);
    expect((await t.ledgerRun(["check"])).out.trim()).toBe("1 entry matches Boxette");

    writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 36.92, declared: 36.92 }] }));
    expect((await t.run(["ledger-add", path, "--yes"])).err).toContain(
      "the lines declare $36.92 in all, but Boxette has parcel 7 at $36.90",
    );
  });

  test("ledger-add over a backfill appends and says it replaces it", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" })] });
    inLedger(t, "backfill");
    const r = await t.run(["ledger-add", addInput(t, 7), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("replaces the backfill of 2026-11-17T10:00:00Z");
    expect(t.ledger()).toHaveLength(2);
  });

  test("ledger flags a parcel deleted in the web app", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, trCode: "1Z1", declaredUsd: "20.00" })] });
    const line = { key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: 2000 };
    const base = { at: "2026-11-17T10:00:00Z", forwarder: "boxette", event: "create", currency: "USD", declared: 2000, lines: [line] };
    const entries = [
      { ...base, parcel: 7, trackCode: "1Z1" },
      { ...base, parcel: 9, trackCode: "1Z9" },
    ];
    writeFileSync(ledgerFile(t.dir), `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`);

    const r = await t.ledgerRun(["check"]);
    expect(r.code).toBe(0);
    expect(r.out.split("\n")[0]).toBe("1 entry matches Boxette; 1 entry does not");
    expect(r.out).toContain("9  1Z9  $20.00  a.com #1 /1");
    expect(r.out).toContain("MISMATCH: parcel 9 is no longer in the account");
    expect(r.out).not.toContain("MISMATCH: parcel 7");
  });
});

describe("categories", () => {
  const SHIPPED = join(SKILL_ROOT, "boxette-categories.json");

  test("read from the shipped copy until refreshed; a refresh writes only to the cache", async () => {
    const shipped = readFileSync(SHIPPED, "utf8");
    const t = await setup();
    const before = await t.run(["categories"]);
    expect(before.code).toBe(0);
    expect(before.out).toContain("190");

    const refreshed = await t.run(["categories", "--refresh"]);
    expect(refreshed.code).toBe(0);
    const cached = join(t.dir, ".cache", "amanati", "boxette-categories.json");
    expect(statSync(cached).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(cached, "utf8"))).toEqual([
      { id: 3, name: "სხვა" },
      { id: 21, name: "სათამაშოები" },
    ]);
    expect(readFileSync(SHIPPED, "utf8")).toBe(shipped);

    const after = await t.run(["categories"]);
    expect(after.out).not.toContain("190");
  });
});

describe("a filing whose outcome is unknown", () => {
  const ledgerOf = (parcelId: number) => ({
    at: "2026-11-10T10:00:00Z",
    forwarder: "boxette",
    parcel: parcelId,
    event: "create",
    trackCode: null,
    currency: "USD",
    declared: 2000,
    lines: [{ key: "shop.example #1 /1", title: "toy", qty: 1, paid: 2000, declared: 2000, categoryId: 3 }],
  });

  test("a 502 after Boxette stored the parcel: found in the list and recorded", async () => {
    const t = await setup({ fake: { writeAnswer: { status: 502, body: "Bad Gateway" }, createAdds: parcel({ shipmentId: 1234 }) } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Boxette answered HTTP 502, but the parcel was created: 1234");
    expect(t.ledger().map((e) => e.parcel)).toEqual([1234]);
  });

  test("a 502 and no new parcel in the list: it may have been written, so say how to check", async () => {
    const t = await setup({ fake: { writeAnswer: { status: 502, body: "Bad Gateway" } } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("may have been written: run `list --status expected` before filing again");
    expect(t.ledger()).toEqual([]);
  });

  test("an update answered 502 says to look at the parcel before filing again", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { writeAnswer: { status: 502, body: "Bad Gateway" } } });
    const r = await t.run(["update", "4", t.spec({ invoice: null }), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("may have been updated: `show 4` before filing again");
  });

  test("a line already filed on a parcel Boxette lists is refused before anything is sent", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(ledgerOf(7))}\n`);
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("shop.example #1 /1 is already filed as parcel 7: use `update 7`");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a line the ledger holds on another forwarder's parcel is refused, whatever Boxette lists", async () => {
    const elsewhere = { ...ledgerOf(7), forwarder: "camex" };
    for (const parcels of [[], [parcel({ shipmentId: 7 })]]) {
      const t = await setup({ parcels });
      writeFileSync(ledgerFile(t.dir), `${JSON.stringify(elsewhere)}\n`);
      const r = await t.run(["create", t.spec(), "--yes"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("shop.example #1 /1 is already in the ledger on camex:7: one order line is in one parcel");
      expect(writes(t.fake.requests)).toEqual([]);
    }

    // Another forwarder's parcel holding some other line is no reason.
    const t = await setup();
    writeFileSync(
      ledgerFile(t.dir),
      `${JSON.stringify({ ...elsewhere, lines: [{ ...elsewhere.lines[0], key: "shop.example #2 /1" }] })}\n`,
    );
    expect((await t.run(["create", t.spec(), "--yes"])).code).toBe(0);
  });

  // 31-12-2026: an order filed under one of a shop's sites shares no key with itself under another.
  test("an order the ledger holds under another site of its shop is warned of, dry and with --yes, and goes through", async () => {
    const lines = [{ key: "shop.test #1 /1", title: "toy", qty: 1, paid: 2000, declared: 2000, categoryId: 3 }];
    const WARNED =
      "boxette: warning: shop.example #1 may be filed already, as shop.test #1 on boxette:7: if they are one order, name its shop shop.test here too; if they are two, go on";
    for (const args of [[], ["--yes"]]) {
      const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
      writeFileSync(ledgerFile(t.dir), `${JSON.stringify({ ...ledgerOf(7), lines })}\n`);
      const r = await t.run(["create", t.spec(), ...args]);
      expect(r.code).toBe(0);
      expect(r.err.split("\n").filter((l) => l.includes("shop.test"))).toEqual([WARNED]);
      expect(writes(t.fake.requests)).toHaveLength(args.length);
    }

    // Named as the ledger names it, the order is refused as any filed one is.
    const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify({ ...ledgerOf(7), lines })}\n`);
    const r = await t.run(["create", t.spec({ orders: [{ ...order(20), shop: "shop.test" }] })]);
    expect([r.code, r.err]).toEqual([1, "boxette: shop.test #1 /1 is already filed as parcel 7: use `update 7`\n"]);
  });

  test("no warning of the parcel being updated, nor of one Boxette lists no more; another forwarder's is warned of", async () => {
    const lines = [{ key: "shop.test #1 /1", title: "toy", qty: 1, paid: 2000, declared: 2000, categoryId: 3 }];
    const warned = async (entry: object, args: (spec: string) => string[]): Promise<boolean> => {
      const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
      writeFileSync(ledgerFile(t.dir), `${JSON.stringify({ ...ledgerOf(7), lines, ...entry })}\n`);
      const r = await t.run(args(t.spec()));
      expect(r.code).toBe(0);
      return r.err.includes("may be filed already");
    };
    expect(await warned({}, (spec) => ["update", "7", spec])).toBe(false);
    expect(await warned({ parcel: 8 }, (spec) => ["create", spec])).toBe(false);
    expect(await warned({ parcel: 8, forwarder: "camex" }, (spec) => ["create", spec])).toBe(true);
  });

  test("a line filed on a parcel already delivered is filed all the same: refused", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, commonStatusCode: "COMMON_STATUS_DELIVERED" })] });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(ledgerOf(7))}\n`);
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.err).toContain("shop.example #1 /1 is already filed as parcel 7");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a ledger parcel gone from the list does not block a new filing", async () => {
    const t = await setup();
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(ledgerOf(7))}\n`);
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
  });

  test("a line marked otherParcel is not checked against the ledger", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7 })] });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(ledgerOf(7))}\n`);
    const o = order(20);
    const spec = t.spec({
      orders: [
        {
          ...o,
          lines: [
            { ...o.lines[0], otherParcel: true },
            { title: "b", categoryId: 3, qty: 1, price: 30, description: "სათამაშო" },
          ],
          total: 50,
        },
      ],
    });
    const r = await t.run(["create", spec]);
    expect(r.err).not.toContain("already filed");
  });
});

describe("odd answers are one line, never a stack", () => {
  const oneLine = (err: string) => expect(err.trim().split("\n")).toHaveLength(1);

  test("an account answer without a room number", async () => {
    const t = await setup({ fake: { meAnswer: { userId: 1 } } });
    const r = await t.run(["me"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain("Boxette's account data has no room number");
  });

  test("a parcel list that is not a list", async () => {
    const t = await setup({ fake: { listAnswer: {} } });
    const r = await t.run(["list"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain("Boxette's parcel list is not a list");
  });

  // The dry run is where a warning is read before the yes; the filing says it again as it sends.
  test("a plan's warning is printed by the dry run and by the filing, once each", async () => {
    const near = "boxette: warning: 297.00 GEL today is within 5% of 300; customs uses the NBG rate of the arrival day\n";
    const t = await setup();
    const spec = t.spec({ orders: [order(110)] });
    const dry = await t.run(["create", spec]);
    expect([dry.code, dry.err]).toEqual([0, near]);
    expect(writes(t.fake.requests)).toEqual([]);
    const sent = await t.run(["create", spec, "--yes"]);
    expect([sent.code, sent.err]).toEqual([0, near]);
  });

  test("a list row that lost a key stops every command that reads the list, naming the key and the parcel", async () => {
    const { trCode: _, ...renamed } = parcel({ shipmentId: 4 });
    const t = await setup({ parcels: [{ ...renamed, trackCode: null }] });
    for (const args of [["list"], ["arrived"], ["create", t.spec(), "--yes"]]) {
      const r = await t.run(args);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      oneLine(r.err);
      expect(r.err).toContain("Boxette's parcel list: parcel 4 has no trCode — the API changed");
    }

    expect(writes(t.fake.requests)).toEqual([]);
  });

  // A check read as "no" off an answer that does not say would let a second parcel take the code.
  test("a track-code check that does not say yes or no stops a filing before anything is sent", async () => {
    const t = await setup({ fake: { trackAnswer: { found: false } } });
    for (const args of [
      ["create", t.spec({ trackCode: "1Z999AA10000000009" }), "--yes"],
      ["check-track", "1Z999AA10000000009"],
    ]) {
      const r = await t.run(args);
      expect(r.code).toBe(1);
      oneLine(r.err);
      expect(r.err).toContain('Boxette\'s track code check answered {"found":false}, not {exists: true | false}');
    }

    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("an edit form refused for another reason than shipping is that failure, not the shipped view", async () => {
    const t = await setup({
      parcels: [parcel({ shipmentId: 4 })],
      fake: { editAnswer: { status: 400, body: JSON.stringify({ error: { code: 12, message: "token expired" } }) } },
    });
    const r = await t.run(["show", "4"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain("HTTP 400");
    expect(t.fake.requests.some((q) => q.path.startsWith("shipment/get-data-about-shipment-for-view"))).toBe(false);
  });

  test("a corrupt refreshed category list names itself and the fix", async () => {
    const t = await setup();
    mkdirSync(join(t.dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(t.dir, ".cache", "amanati", "boxette-categories.json"), "{not json");
    const r = await t.run(["categories"]);
    expect(r.code).toBe(1);
    oneLine(r.err);
    expect(r.err).toContain("is not JSON: run `categories --refresh`");
  });
});

describe("ambiguous answers resolved against the list", () => {
  test("a 500 with an error body after Boxette stored the parcel: found and recorded", async () => {
    const t = await setup({
      fake: {
        writeAnswer: { status: 500, body: JSON.stringify({ error: { message: "server error" } }) },
        createAdds: parcel({ shipmentId: 1234 }),
      },
    });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("but the parcel was created: 1234");
    expect(t.ledger().map((e) => e.parcel)).toEqual([1234]);
  });

  test("{data} with a null error is a plain success", async () => {
    const answer = JSON.stringify({ data: { shipmentId: 1234 }, error: null });
    const t = await setup({ fake: { writeAnswer: { status: 200, body: answer }, createAdds: parcel({ shipmentId: 1234 }) } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).not.toContain("but the parcel was created");
    expect(t.ledger().map((e) => e.parcel)).toEqual([1234]);
  });

  test("{data} beside an error is unclear: the list decides", async () => {
    const answer = JSON.stringify({ data: { shipmentId: 1234 }, error: { message: "partly saved" } });
    const t = await setup({ fake: { writeAnswer: { status: 200, body: answer }, createAdds: parcel({ shipmentId: 1234 }) } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.out).toContain("but the parcel was created: 1234");
  });

  test("an unclear create whose list cannot be read says nothing about filing", async () => {
    const t = await setup({ fake: { writeAnswer: { status: 502, body: "" }, failListAfterCreate: true } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).not.toContain("filed, but");
    expect(r.err).toContain("may have been written");
  });
});

test("a login Boxette cannot be reached for says so, and says nothing of a write", async () => {
  const t = await setup({ profile: (toml) => toml.replace(/^api = .*$/m, 'api = "http://127.0.0.1:1/api/v1/"') });
  const r = await t.run(["list"]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("cannot reach http://127.0.0.1:1/api/v1/");
  expect(r.err).not.toContain("may have reached");
});

describe("an unclear delete", () => {
  test("Boxette answered 502 but the parcel is gone: recorded as deleted", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { writeAnswer: { status: 502, body: "" } } });
    const r = await t.run(["delete", "4", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Boxette answered HTTP 502, but parcel 4 is gone: deleted");
    expect(t.ledger().map((e) => e.event)).toEqual(["delete"]);
  });
});

describe("an unclear update", () => {
  test("answered 502, but the parcel now matches what was sent: recorded", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { writeAnswer: { status: 502, body: "" }, updateApplies: true } });
    const r = await t.run(["update", "4", t.spec({ invoice: null }), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Boxette answered HTTP 502, but parcel 4 now holds this update");
    expect(t.ledger().map((e) => e.event)).toEqual(["update"]);
  });

  test("the insurance flag, which Boxette never gives back, does not hide that it was applied", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { writeAnswer: { status: 502, body: "" }, updateApplies: true } });
    const r = await t.run(["update", "4", t.spec({ orders: [order(350)] }), "--yes"]);
    expect(r.err).not.toContain("may have been updated");
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests)[0]!.body).toMatchObject({ isInsuranceAddPayment: true });
    expect(t.ledger().map((e) => e.event)).toEqual(["update"]);
  });

  // What the edit form holds once an update of `price` was applied.
  const heldAfter = async (price: number): Promise<Record<string, unknown>> => {
    const applied = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { updateApplies: true } });
    expect((await applied.run(["update", "4", applied.spec({ orders: [order(price)] }), "--yes"])).code).toBe(0);
    const sent = writes(applied.fake.requests)[0]!.body as Record<string, unknown>;
    applied.fake.stop();
    return { ...sent, isInsuranceAddPayment: null, isDeclared: true };
  };

  test.each([
    ["another", { fileExtension: "pdf", fileContentInBase64: Buffer.from("%PDF-1.4 the first one").toString("base64") }],
    ["none", null],
  ])("not applied, and only the invoice file differs, %s stored: not taken for updated", async (_, invoiceFile) => {
    const held = parcel({ shipmentId: 4, editForm: { ...(await heldAfter(20)), invoiceFile } });
    const t = await setup({ parcels: [held], fake: { writeAnswer: { status: 502, body: "" } } });
    const r = await t.run(["update", "4", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("now holds this update");
    expect(r.err).toContain(
      "HTTP 502: parcel 4 does not hold the invoice file sent, though the rest reads as sent: run the same update again, or ask Boxette when it has the parcel and lists it as declared",
    );
    expect(t.ledger()).toEqual([]);
  });

  test("an invoice file alone, which the edit form now holds: recorded", async () => {
    const held = parcel({ shipmentId: 4, editForm: { ...(await heldAfter(20)), invoiceFile: null } });
    const t = await setup({ parcels: [held], fake: { writeAnswer: { status: 502, body: "" }, updateApplies: true } });
    const r = await t.run(["update", "4", t.spec(), "--yes"]);
    expect(r.out).toContain("Boxette answered HTTP 502, but parcel 4 now holds this update");
    expect(r.code).toBe(0);
    expect(t.ledger().map((e) => e.event)).toEqual(["update"]);
  });

  // The extra insurance alone, say: the edit form reads the same before it and after.
  test("an update that changes nothing the edit form shows is never taken for applied", async () => {
    const held = parcel({ shipmentId: 4, editForm: await heldAfter(350) });
    const t = await setup({ parcels: [held], fake: { writeAnswer: { status: 502, body: "" } } });
    const r = await t.run(["update", "4", t.spec({ orders: [order(350)] }), "--yes"]);
    expect(writes(t.fake.requests)[0]!.body).toMatchObject({ isInsuranceAddPayment: true });
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("now holds this update");
    expect(r.err).toContain(
      "HTTP 502: parcel 4 read as sent before this update too, so nothing shows whether Boxette took it: run the same update again",
    );
    expect(t.ledger()).toEqual([]);
  });
});

// The declaration as customs gets it. The dry run's table is built apart from the request, so it
// would read right over a request that is wrong.
describe("the whole request", () => {
  test("a create: every line, service and setting, and the invoice", async () => {
    const t = await setup();
    const invoice = join(t.dir, "INVOICE.PDF");
    writeFileSync(invoice, "%PDF-1.4 stand-in");
    const line = (over: object) => ({ ...order(1).lines[0]!, ...over });
    const lines = [
      line({ qty: 2, price: 350 }),
      line({ title: "book", categoryId: 21, price: 20.45, description: "წიგნი" }),
      line({ title: "in another box", categoryId: 21, price: 8, description: "სხვა", otherParcel: true }),
    ];
    const r = await t.run(["create", t.spec({ invoice, orders: [{ ...order(378.45), lines }] }), "--yes"]);
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests)).toEqual([
      {
        method: "POST",
        path: "shipment/create-shipment",
        body: {
          fromCountryId: 2,
          deliveryFromFcountryTypeId: 1,
          trackCode: null,
          onlineShop: "shop.example",
          shipmentServiceIds: [113, 39, 203, 209, 208],
          departIdPreDelivery: 1,
          addressIdPreDelivery: null,
          shipmentProducts: [
            { productOrderNum: 1, productCategoryId: 3, productAmount: 2, productPriceUsd: 350, productDescription: "სათამაშო" },
            { productOrderNum: 2, productCategoryId: 21, productAmount: 1, productPriceUsd: 20.45, productDescription: "წიგნი" },
          ],
          servicePhotoOfContentsComment: "",
          serviceFunctionalityCheckComment: "",
          serviceDivideInformation: null,
          isInsuranceAddPayment: true,
          invoiceFile: { fileExtension: "pdf", fileContentInBase64: Buffer.from("%PDF-1.4 stand-in").toString("base64") },
        },
      },
    ]);
  });

  test("an update at the warehouse: the parcel's own services in its own order, office and address", async () => {
    const own = { shipmentServiceIds: [203, 39, 113, 209], departIdPreDelivery: 4, addressIdPreDelivery: 77 };
    const held = parcel({
      shipmentId: 4,
      commonStatusCode: WAREHOUSE,
      isDeclared: false,
      trCode: "1Z999",
      editForm: { trackCode: "1Z999", isDeclared: false, ...own },
    });
    const t = await setup({ parcels: [held] });
    const lines = [
      { ...order(1).lines[0]!, qty: 2, price: 40 },
      { ...order(1).lines[0]!, title: "book", categoryId: 21, price: 19.99, description: "წიგნი" },
    ];
    const r = await t.run(["update", "4", t.spec({ orders: [{ ...order(59.99), lines }] }), "--yes"]);
    expect(r.err).not.toContain("HTTP 400");
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests)).toEqual([
      {
        method: "PUT",
        path: "shipment/update-shipment",
        body: {
          shipmentId: 4,
          fromCountryId: 2,
          deliveryFromFcountryTypeId: 1,
          trackCode: "1Z999",
          onlineShop: "shop.example",
          ...own,
          shipmentProducts: [
            { productOrderNum: 1, productCategoryId: 3, productAmount: 2, productPriceUsd: 40, productDescription: "სათამაშო" },
            { productOrderNum: 2, productCategoryId: 21, productAmount: 1, productPriceUsd: 19.99, productDescription: "წიგნი" },
          ],
          servicePhotoOfContentsComment: "",
          serviceFunctionalityCheckComment: "",
          serviceDivideInformation: null,
          isInsuranceAddPayment: false,
          invoiceFile: { fileExtension: "pdf", fileContentInBase64: expect.any(String) },
        },
      },
    ]);
  });
});

test("ledger-add refuses lines of which only some carry a declared value", async () => {
  const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "30.00" })] });
  const path = join(t.dir, "entry.json");
  writeFileSync(
    path,
    JSON.stringify({
      parcel: 7,
      lines: [
        { key: "a.com #1 /1", title: "x", qty: 1, paid: 20, declared: 20 },
        { key: "a.com #1 /2", title: "y", qty: 1, paid: 10 },
      ],
    }),
  );
  const r = await t.run(["ledger-add", path, "--yes"]);
  expect(r.code).toBe(1);
  expect(r.err).toContain("every line carries a declared value, or none does");
  expect(t.ledger()).toEqual([]);
});

describe("dismissals", () => {
  const notFiledLines = (t: { dir: string }) =>
    readFileSync(ledgerFile(t.dir), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((e) => e.event === "not-filed");

  test("dismiss previews, and appends with --yes: a parcel by its key, an order by its key", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const preview = await t.ledgerRun(["dismiss", "boxette:4", "--reason", "filed before the ledger"]);
    expect(preview.out).toContain("not appended: run again with --yes");
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
    expect((await t.ledgerRun(["dismiss", "boxette:4", "--reason", "filed before the ledger", "--yes"])).code).toBe(0);
    expect((await t.ledgerRun(["dismiss", "amazon.com #111-1", "--reason", "ships to USA2Georgia", "--yes"])).code).toBe(0);
    expect(notFiledLines(t)).toMatchObject([
      { forwarder: "boxette", parcel: 4, reason: "filed before the ledger" },
      { order: "amazon.com #111-1", reason: "ships to USA2Georgia" },
    ]);
  });

  test("a parcel is dismissed by its forwarder's key, as status prints it; a bare id, with two forwarders, and a forwarder the profile lacks are refused", async () => {
    const t = await setup({
      parcels: [parcel({ shipmentId: 4 })],
      profile: (toml) => `${toml}\n[forwarders.elsewhere]\nname = "Elsewhere"\nroom_codes = ["EW0000"]\n`,
    });
    expect((await t.ledgerRun(["dismiss", "boxette:4", "--reason", "r", "--yes"])).code).toBe(0);
    expect((await t.ledgerRun(["dismiss", "elsewhere:5", "--reason", "r", "--yes"])).code).toBe(0);
    expect(notFiledLines(t)).toMatchObject([
      { forwarder: "boxette", parcel: 4 },
      { forwarder: "elsewhere", parcel: 5 },
    ]);
    const r = await t.ledgerRun(["dismiss", "nowhere:4", "--reason", "r", "--yes"]);
    expect(r.err).toContain("the profile has no forwarder nowhere");
    const bare = await t.ledgerRun(["dismiss", "4", "--reason", "r", "--yes"]);
    expect([bare.code, bare.err]).toEqual([1, "ledger: parcel 4 names no forwarder: dismiss it as boxette:4, other:4 or elsewhere:4\n"]);
    expect(notFiledLines(t).length).toBe(2);
  });

  test("an order under a mail relay is refused: dismissing it would silence every shop the relay mails for", async () => {
    const t = await setup();
    const r = await t.ledgerRun(["dismiss", "t.shopifyemail.com #1001", "--reason", "ships elsewhere", "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      't.shopifyemail.com sends mail for many shops: dismiss the order under the shop\'s own site, as "shop.com #1001"',
    );
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
  });

  test("dismiss names a sender host: a preview, then the lowercased host with --yes", async () => {
    const t = await setup();
    const preview = await t.ledgerRun(["dismiss", "Email.Shop.test", "--reason", "digital"]);
    expect(preview.code).toBe(0);
    expect(preview.out).toContain('"shop":"email.shop.test"');
    expect(preview.out).toContain("not appended: run again with --yes");
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
    expect((await t.ledgerRun(["dismiss", "email.shop.test", "--reason", "digital", "--yes"])).code).toBe(0);
    expect(notFiledLines(t)).toMatchObject([{ event: "not-filed", shop: "email.shop.test", reason: "digital" }]);
  });

  test("a sender host is refused when it is a mail relay, one of the user's own mailboxes, or not a hostname", async () => {
    const t = await setup();
    const refused = async (target: string, line: string) => {
      const r = await t.ledgerRun(["dismiss", target, "--reason", "digital", "--yes"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(line);
    };
    await refused("t.shopifyemail.com", "t.shopifyemail.com sends mail for many shops: dismiss its orders one by one");
    await refused("example.test", "example.test is the user's own mailbox, not a shop");
    await refused("proton.test", "proton.test is the user's own mailbox, not a shop");
    await refused("not a host", 'dismiss takes a parcel id, an order as "shop #orderId" or a sender host, got "not a host"');
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
  });

  // A dismissed host silences its subdomains, so a host many shops sit under would silence them all.
  test("a sender host is refused when many shops share it (a store platform, a bare suffix) or the user's own mailbox is under it", async () => {
    const t = await setup({ profile: (toml) => toml.replace("someone@proton.test", "someone@mail.proton.test") });
    const refused = async (target: string, line: string) => {
      const r = await t.ledgerRun(["dismiss", target, "--reason", "digital", "--yes"]);
      expect([r.code, r.err.trim().split("\n").at(-1)]).toEqual([1, `ledger: ${line}`]);
    };
    await refused("myshopify.com", "myshopify.com is shared by many shops: dismiss the shop's own host");
    await refused("co.uk", "co.uk is shared by many shops: dismiss the shop's own host");
    await refused("proton.test", "proton.test is the user's own mailbox, not a shop");
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);

    // A shop's own host on the platform or under the suffix is one shop, as is a host that only starts like a suffix.
    for (const host of ["brand.myshopify.com", "brand.co.uk", "co.brand.test"]) {
      expect((await t.ledgerRun(["dismiss", host, "--reason", "digital", "--yes"])).code).toBe(0);
    }

    expect(notFiledLines(t)).toMatchObject([{ shop: "brand.myshopify.com" }, { shop: "brand.co.uk" }, { shop: "co.brand.test" }]);
  });

  // Review 18-11-2026, M3: Amazon's senders mail every Amazon order, so dismissing one silences them all.
  test("an Amazon sender host is refused: it mails real orders", async () => {
    const t = await setup();
    for (const host of ["amazon.com", "marketplace.amazon.co.uk"]) {
      const r = await t.ledgerRun(["dismiss", host, "--reason", "digital", "--yes"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(`${host} mails real orders: dismiss an order, not the sender`);
    }
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
  });

  test("a sender whose brand the ledger files orders of is warned of, in the preview and with --yes, and still appended", async () => {
    const t = await setup();
    const entry = (parcel: number, keys: string[]) => ({
      at: "2026-11-17T10:00:00Z",
      forwarder: "boxette",
      parcel,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 2000,
      lines: keys.map((key) => ({ key, title: "x", qty: 1, paid: 1000, declared: 1000 })),
    });
    const ledger = (...entries: unknown[]) => writeFileSync(ledgerFile(t.dir), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));

    ledger(entry(7, ["store.shop.test #W0000001 /1", "store.shop.test #W0000001 /2"]), entry(8, ["other.test #W0000009 /1"]));
    const one = await t.ledgerRun(["dismiss", "email.shop.test", "--reason", "digital"]);
    expect(one.out.trim().split("\n")[0]).toBe("the ledger files 1 order of shop: mail from email.shop.test will no longer raise new ones");
    expect(one.out.trim().split("\n")[1]).toContain('"shop":"email.shop.test"');

    ledger(entry(7, ["store.shop.test #W0000001 /1"]), entry(8, ["shop.test #W0000002 /1"]));
    const many = await t.ledgerRun(["dismiss", "email.shop.test", "--reason", "digital", "--yes"]);
    expect(many.code).toBe(0);
    expect(many.out.trim().split("\n")[0]).toBe(
      "the ledger files 2 orders of shop: mail from email.shop.test will no longer raise new ones",
    );
    expect(notFiledLines(t)).toMatchObject([{ shop: "email.shop.test" }]);

    const none = await t.ledgerRun(["dismiss", "receipts.other-brand.test", "--reason", "digital"]);
    expect(none.out).not.toContain("the ledger files");
  });

  test("a sender already dismissed is said so with its earlier reason, and nothing is appended", async () => {
    const t = await setup();
    await t.ledgerRun(["dismiss", "email.shop.test", "--reason", "digital", "--yes"]);
    for (const flags of [[], ["--yes"]]) {
      const r = await t.ledgerRun(["dismiss", "Email.Shop.test", "--reason", "again", ...flags]);
      expect(r.code).toBe(0);
      expect(r.out.trim()).toBe("email.shop.test is already dismissed: digital");
    }
    expect(notFiledLines(t)).toHaveLength(1);
  });

  test("a sender under a host already dismissed is said so, naming that host, and nothing is appended; the host above a dismissed one still is", async () => {
    const t = await setup();
    await t.ledgerRun(["dismiss", "email.shop.test", "--reason", "digital", "--yes"]);
    const under = await t.ledgerRun(["dismiss", "eu.email.shop.test", "--reason", "again", "--yes"]);
    expect([under.code, under.out.trim()]).toEqual([0, "eu.email.shop.test is already dismissed, under email.shop.test: digital"]);
    expect(notFiledLines(t)).toHaveLength(1);

    expect((await t.ledgerRun(["dismiss", "shop.test", "--reason", "all of it", "--yes"])).code).toBe(0);
    expect(notFiledLines(t)).toMatchObject([{ shop: "email.shop.test" }, { shop: "shop.test" }]);
  });

  test("a sender dismissal in the ledger marks no order known: the gate's refusal is still recorded", async () => {
    const t = await setup();
    mkdirSync(dirname(ledgerFile(t.dir)), { recursive: true });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify({ at: "x", event: "not-filed", shop: "shop.example", reason: "digital" })}\n`);
    const r = await t.run(["create", t.spec({ shipTo: ["Someone", "1 Other Rd OF1234", "Wilmington, DE"] })]);
    expect(r.code).toBe(1);
    expect(notFiledLines(t)).toMatchObject([{ shop: "shop.example" }, { order: "shop.example #1" }]);
  });

  test("an order the address gate refuses is recorded as not filed, once", async () => {
    const t = await setup();
    const elsewhere = { shipTo: ["Someone", "1 Other Rd OF1234", "Wilmington, DE"] };
    for (let i = 0; i < 2; i++) {
      const r = await t.run(["create", t.spec(elsewhere)]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("not filed");
    }
    expect(notFiledLines(t)).toMatchObject([{ order: "shop.example #1", reason: expect.stringContaining("OtherForwarder") }]);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("the recording is said, with the ledger it went to", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec({ shipTo: ["Someone", "1 Other Rd OF1234", "Wilmington, DE"] })]);
    expect(r.err).toContain(`recorded shop.example #1 as not filed (ships to OtherForwarder) in ${ledgerFile(t.dir)}`);
  });

  test("an address with no room code at all is not recorded: it may be a typo; the dismiss command is named", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec({ shipTo: ["Someone", "1 Warehouse Rd", "Wilmington, DE"] })]);
    expect(r.code).toBe(1);
    expect(existsSync(ledgerFile(t.dir)) ? notFiledLines(t) : []).toEqual([]);
    expect(r.err).toContain('if it truly ships elsewhere: `ledger.ts dismiss "shop.example #1" --reason …`');
  });
});

test("create prints the new parcel as Boxette now lists it, so no list is needed after", async () => {
  const t = await setup({ fake: { createAdds: parcel({ shipmentId: 999, onlineShop: "shop.example", declaredUsd: "20.00" }) } });
  const r = await t.run(["create", t.spec(), "--yes"]);
  expect(r.code).toBe(0);
  expect(r.out).toMatch(/^filed: 999 {2}.*expected.*shop\.example.*\$20\.00/m);
});

describe("verdicts, not dumps", () => {
  test("list shows the parcels in flight by default; --status all shows every one", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 1 }), parcel({ shipmentId: 2, commonStatusCode: DELIVERED })] });
    expect((await t.run(["list"])).out.trim().split("\n")).toHaveLength(1);
    const every = await t.run(["list", "--status", "all"]);
    expect(every.out.trim().split("\n")).toHaveLength(2);
    // --all is the same list, as the other forwarders' commands spell it.
    expect(await t.run(["list", "--all"])).toEqual(every);
    expect(await t.run(["list", "--all", "--status", "all"])).toEqual(every);
    expect((await t.run(["list", "--all", "--json"])).out).toBe((await t.run(["list", "--status", "all", "--json"])).out);
    const both = await t.run(["list", "--all", "--status", "expected"]);
    expect([both.code, both.err.trim()]).toEqual([1, "boxette: list: --all and --status expected name two lists: give one"]);
  });

  test("limits prints the line, the rate and the services as lines; --json the object", async () => {
    const t = await setup();
    const r = await t.run(["limits"]);
    expect(r.out).toContain("customs limit: 300 GEL at NBG 2.7 GEL per $");
    expect(r.out).toMatch(/^ {2}113 /m);
    expect(JSON.parse((await t.run(["limits", "--json"])).out).limitGel).toBe(300);
  });

  test("ledger opens with its verdict, and names live parcels it lacks", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 7, declaredUsd: "20.00" }), parcel({ shipmentId: 8 })] });
    writeFileSync(
      ledgerFile(t.dir),
      `${JSON.stringify({ at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel: 7, event: "create", trackCode: null, currency: "USD", declared: 2000, lines: [{ key: "a.com #1 /1", title: "x", qty: 1, paid: 2000, declared: 2000 }] })}\n`,
    );
    const r = await t.ledgerRun(["check"]);
    expect(r.out.split("\n")[0]).toBe("1 entry matches Boxette; 1 live parcel has no order on record");
    expect(r.out).toContain("parcel 8 (other.example): no order on record");
  });
});

describe("the user's yes is the code's, not only the skill's", () => {
  test("create and update with no flag preview and send nothing; --yes sends", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })] });
    const preview = await t.run(["create", t.spec()]);
    expect(preview.code).toBe(0);
    expect(preview.out).toContain("nothing sent: on the user's yes, run it again with --yes");
    expect(writes(t.fake.requests)).toEqual([]);

    const update = await t.run(["update", "4", t.spec({ invoice: null })]);
    expect(update.code).toBe(0);
    expect(writes(t.fake.requests)).toEqual([]);

    await t.run(["create", t.spec(), "--yes"]);
    expect(writes(t.fake.requests).map((w) => w.path)).toEqual(["shipment/create-shipment"]);
  });

  test("--dry-run is gone: refused by name, nothing sent", async () => {
    const t = await setup();
    const r = await t.run(["create", t.spec(), "--dry-run"]);
    expect(r.code).toBe(1);
    expect(writes(t.fake.requests)).toEqual([]);
  });
});

describe("a write is done only when Boxette says so plainly", () => {
  test("an ambiguous delete whose parcel is still listed is not deleted, and not recorded", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 })], fake: { writeAnswer: { status: 502, body: "" }, deleteStays: true } });
    const r = await t.run(["delete", "4", "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("parcel 4 is still there, not deleted");
    expect(t.ledger()).toEqual([]);
  });

  test("a 200 carrying an error is not a filing: the list decides, and finds none", async () => {
    const t = await setup({ fake: { writeAnswer: { status: 200, body: JSON.stringify({ error: { code: 30, message: "refused" } }) } } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the parcel may have been written");
    expect(t.ledger()).toEqual([]);
  });

  test("a 200 that is not JSON is resolved by the list", async () => {
    const t = await setup({ fake: { writeAnswer: { status: 200, body: "<html>ok</html>" }, createAdds: parcel({ shipmentId: 1234 }) } });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.ledger().map((e) => e.parcel)).toEqual([1234]);
  });

  test("two new parcels after an unclear create: which is ours is not guessed", async () => {
    const t = await setup({
      fake: { writeAnswer: { status: 502, body: "" }, createAdds: [parcel({ shipmentId: 1234 }), parcel({ shipmentId: 1235 })] },
    });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(t.ledger()).toEqual([]);
  });
});

describe("a line is filed once", () => {
  const two = {
    shop: "shop.example",
    orderId: "1",
    currency: "USD",
    tax: 0,
    shipping: 0,
    total: 30,
    lines: [
      { title: "toy", categoryId: 3, qty: 1, price: 20, description: "სათამაშო" },
      { title: "toy two", categoryId: 3, qty: 1, price: 10, description: "სათამაშო" },
    ],
  };
  const filed = (parcel: number, keys: string[]) =>
    `${JSON.stringify({ at: "2026-11-17T10:00:00Z", forwarder: "boxette", parcel, event: "create", trackCode: null, currency: "USD", declared: 1000 * keys.length, lines: keys.map((key) => ({ key, title: "x", qty: 1, paid: 1000, declared: 1000 })) })}\n`;

  test("the second line of a filing, already on a live parcel, refuses it", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 9 })] });
    writeFileSync(ledgerFile(t.dir), filed(9, ["shop.example #1 /2"]));
    const r = await t.run(["create", t.spec({ orders: [two] }), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("shop.example #1 /2 is already filed as parcel 9");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a clash on a ledger entry's second line refuses it too", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 9 })] });
    writeFileSync(ledgerFile(t.dir), filed(9, ["other.example #5 /1", "shop.example #1 /1"]));
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("shop.example #1 /1 is already filed as parcel 9");
  });

  test("an update carrying a line another live parcel holds is refused; its own lines are not", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 4 }), parcel({ shipmentId: 9 })] });
    writeFileSync(ledgerFile(t.dir), filed(9, ["shop.example #1 /1"]));
    const clash = await t.run(["update", "4", t.spec({ invoice: null }), "--yes"]);
    expect(clash.code).toBe(1);
    expect(clash.err).toContain("shop.example #1 /1 is already filed as parcel 9");

    const own = await t.run(["update", "9", t.spec({ invoice: null }), "--yes"]);
    expect(own.code).toBe(0);
  });

  test("a ledger that cannot be read refuses the filing: the check it carries cannot run", async () => {
    const t = await setup();
    writeFileSync(ledgerFile(t.dir), "{not json\n");
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("the ledger could not be read, so lines filed before cannot be checked");
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a live parcel outside the ledger, same shop and total, no track code: it may be this filing", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 77, onlineShop: "shop.example", declaredUsd: "20.00", trCode: null })] });
    const r = await t.run(["create", t.spec(), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      "parcel 77 (shop.example, $20.00) has no order on record and may be this filing: `ledger-add` it, or `ledger.ts dismiss boxette:77 --reason …`, then file again",
    );
    expect(writes(t.fake.requests)).toEqual([]);
  });

  // Found 22-12-2026 by a security review of the day's change: setup leaves a forwarder's earlier parcels
  // out unasked, which says nothing of what each holds, so only the user's own dismissal clears a twin.
  test("the same, where setup left the parcel out of the to-dos; a dismissal of the user's own then lets the filing through", async () => {
    const t = await setup({ parcels: [parcel({ shipmentId: 77, onlineShop: "shop.example", declaredUsd: "20.00", trCode: null })] });
    const left = (reason: string): string =>
      `${JSON.stringify({ at: "2026-12-01T10:00:00.000Z", event: "not-filed", forwarder: "boxette", parcel: 77, reason })}\n`;
    writeFileSync(ledgerFile(t.dir), left("filed before setup"));
    const refused = await t.run(["create", t.spec(), "--yes"]);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("parcel 77 (shop.example, $20.00) has no order on record and may be this filing");
    expect(writes(t.fake.requests)).toEqual([]);

    writeFileSync(ledgerFile(t.dir), left("filed before setup") + left("another order of the shop's"));
    expect((await t.run(["create", t.spec(), "--yes"])).code).toBe(0);
  });

  // Boxette lists $36.91 as $36.90: the parcel a lost create left behind shows the kept total.
  test("the same, where Boxette kept the total a cent short of the one this filing sends", async () => {
    const kept = await setup({ parcels: [parcel({ shipmentId: 77, onlineShop: "shop.example", declaredUsd: 36.9, trCode: null })] });
    const r = await kept.run(["create", kept.spec({ orders: [order(36.91)] }), "--yes"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("parcel 77 (shop.example, $36.90) has no order on record and may be this filing");
    expect(writes(kept.fake.requests)).toEqual([]);
    stop?.();

    // A cent the other way, or two short, is another parcel.
    for (const declaredUsd of [36.92, 36.89]) {
      const other = await setup({ parcels: [parcel({ shipmentId: 77, onlineShop: "shop.example", declaredUsd, trCode: null })] });
      expect((await other.run(["create", other.spec({ orders: [order(36.91)] }), "--yes"])).code).toBe(0);
      stop?.();
    }
  });
});

describe("no secret in what a run prints", () => {
  const SECRETS = [PASSWORD, TOKEN];
  const clean = (r: { out: string; err: string }) => SECRETS.forEach((s) => expect(`${r.out}\n${r.err}`).not.toContain(s));

  test("login prints where the token went, never the token", async () => {
    const t = await setup();
    const r = await t.run(["login"]);
    expect(r.code).toBe(0);
    clean(r);
  });

  test("a refused login and an unreachable one quote neither the password nor the token", async () => {
    const refused = await setup({
      fake: { loginAnswer: { status: 401, body: JSON.stringify({ error: { message: "bad credentials" } }) } },
    });
    const r1 = await refused.run(["login"]);
    expect(r1.code).toBe(1);
    clean(r1);

    const down = await setup({ profile: (toml) => toml.replace(/^api = .*$/m, 'api = "http://127.0.0.1:9/api/v1/"') });
    const r2 = await down.run(["login"]);
    expect(r2.code).toBe(1);
    clean(r2);
  });
});

test("a profile with no always-on services files with only what the parcel needs", async () => {
  const t = await setup({ profile: (toml) => toml.replace("[113, 39, 203, 209]", "[]") });
  const r = await t.run(["create", t.spec(), "--yes"]);
  expect(r.code).toBe(0);
  expect(writes(t.fake.requests)[0]!.body).toMatchObject({ shipmentServiceIds: [] });
});

test("postage the profile declares reaches the command's preview: its own column, and in what is sent", async () => {
  const t = await setup({ profile: (toml) => toml.replace("shipping = false", "shipping = true") });
  const r = await t.run(["create", t.spec({ orders: [{ ...order(20), shipping: 5, total: 25 }] })]);
  expect(r.code).toBe(0);
  expect(r.out).toContain("    +ship ");
  expect(r.out).toMatch(/^ 1 სათამაშო +20\.00 +0\.00 +0\.00 +5\.00 +0\.00 +25\.00$/m);
});

// A parcel declared in advance whose carrier handed it to another: Boxette read the new label and
// listed a second parcel, NOT DECLARED at its warehouse, while the declaration still sits on the
// expected one. `update <listed> spec.json --replaces <expected>` declares the one and deletes the other.
describe("update --replaces: a parcel declared in advance, listed under a new id", () => {
  const LINE = "shop.example #1 /1";
  const SECOND = "shop.example #1 /2";
  const advance = (over: Record<string, unknown> = {}) =>
    parcel({ shipmentId: 4, onlineShop: "shop.example", trCode: "YT2612345678904321", declaredUsd: "20.00", ...over });
  const arrived = parcel({
    shipmentId: 5,
    commonStatusCode: WAREHOUSE,
    onlineShop: null,
    declaredUsd: null,
    isDeclared: false,
    trCode: "SWX260000000005",
    editForm: {
      trackCode: "SWX260000000005",
      isDeclared: false,
      shipmentServiceIds: [113, 39, 203, 209],
      departIdPreDelivery: 1,
      addressIdPreDelivery: null,
    },
  });
  // A parcel's entry as its create recorded it.
  const onRecord = (id: number, keys: string[]) =>
    `${JSON.stringify({ at: "2026-12-01T10:00:00Z", forwarder: "boxette", parcel: id, event: "create", trackCode: null, currency: "USD", declared: 2000 * keys.length, lines: keys.map((key) => ({ key, title: "toy", qty: 1, paid: 2000, declared: 2000 })) })}\n`;
  const twoLines = {
    ...order(30),
    lines: [order(20).lines[0]!, { title: "toy two", categoryId: 3, qty: 1, price: 10, description: "სათამაშო" }],
  };
  const DELETE_LINE = "parcel 4 · shop.example · …4321 · $20.00";

  // What status keeps once parcel 4's carrier said it handed the box on under parcel 5's code.
  const HANDED_ON = {
    at: "2026-12-20T10:00:00.000Z",
    looked: [
      { code: "YT2612345678904321", carrier: "YunExpress", next: "SWX260000000005", nextCarrier: "", at: "2026-12-20T10:00:00.000Z" },
    ],
  };
  async function replacing(s: Setup = {}, ledger = onRecord(4, [LINE]), handoffs: unknown = HANDED_ON) {
    const t = await setup({ parcels: [advance(), arrived], ...s });
    writeFileSync(ledgerFile(t.dir), ledger);
    mkdirSync(join(t.dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(t.dir, ".cache", "amanati", "state.json"), JSON.stringify(handoffs ? { handoffs } : {}));
    return t;
  }

  test("the dry run is the update's, then a line naming the parcel deleted and where its lines go; nothing is sent", async () => {
    const t = await replacing();
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const said = r.out.trimEnd().split("\n");
    expect(said[0]).toBe("parcel 5: shop.example, track SWX260000000005, invoice attached (pdf)");
    expect(said).toContain("--- changes against the parcel as Boxette has it:");
    expect(said.slice(-2)).toEqual([
      `replaces ${DELETE_LINE}: deleted once this update is filed, its order lines moved to parcel 5`,
      "nothing sent: on the user's yes, run it again with --yes",
    ]);
    expect(writes(t.fake.requests)).toEqual([]);
    expect(t.ledger()).toHaveLength(1);
  });

  test("with --yes: the update, then the delete; the ledger gains the update's entry with the lines, then the delete", async () => {
    const t = await replacing();
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests).map((q) => [q.method, q.path, (q.body as { shipmentId?: number }).shipmentId])).toEqual([
      ["PUT", "shipment/update-shipment", 5],
      ["DELETE", "shipment/delete-shipment", 4],
    ]);
    expect(
      t
        .ledger()
        .slice(1)
        .map((e) => [e.parcel, e.event, (e.lines as { key: string }[]).map((l) => l.key)]),
    ).toEqual([
      [5, "update", [LINE]],
      [4, "delete", []],
    ]);
    expect(t.ledger()[1]).toMatchObject({ trackCode: "SWX260000000005", declared: 2000 });
    expect(r.out.trimEnd().split("\n").slice(-2)).toEqual([DELETE_LINE, "deleted"]);
  });

  test("the replaced parcel's lines go through; a line a third listed parcel holds is refused as without it", async () => {
    const t = await replacing({ parcels: [advance(), arrived, parcel({ shipmentId: 9 })] }, onRecord(4, [LINE]) + onRecord(9, [SECOND]));
    // Without it, the advance declaration's line refuses the update: the two runs --replaces makes one.
    const plain = await t.run(["update", "5", t.spec()]);
    expect(plain.code).toBe(1);
    expect(plain.err).toContain(`${LINE} is already filed as parcel 4: use \`update 4\``);
    expect((await t.run(["update", "5", t.spec(), "--replaces", "4"])).code).toBe(0);

    const third = await t.run(["update", "5", t.spec({ orders: [twoLines] }), "--replaces", "4", "--yes"]);
    expect(third.code).toBe(1);
    expect(third.err).toBe(`boxette: ${SECOND} is already filed as parcel 9: use \`update 9\`\n`);
    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("an order the replaced parcel holds under another site of its shop is refused: a move keeps the ledger's name", async () => {
    const t = await replacing({}, onRecord(4, [LINE.replace("shop.example", "shop.test")]));
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4"]);
    expect([r.code, r.err]).toEqual([
      1,
      `boxette: ${LINE.replace("shop.example", "shop.test")} is on parcel 4, whose order moves, and here that order is ${LINE.replace(" /1", "")}: name its shop shop.test here too\n`,
    ]);
    expect((await t.run(["update", "5", t.spec({ orders: [{ ...order(20), shop: "shop.test" }] }), "--replaces", "4"])).code).toBe(0);
  });

  test("each refusal is one line naming what is wrong, and sends nothing", async () => {
    const t = await replacing(
      {
        parcels: [
          advance(),
          arrived,
          advance({ shipmentId: 6, commonStatusCode: WAREHOUSE }),
          advance({ shipmentId: 7 }),
          advance({ shipmentId: 8 }),
          advance({ shipmentId: 9 }),
        ],
      },
      // Parcel 9's latest entry holds no line, as a recorded delete does while the list still shows it.
      onRecord(4, [LINE]) + onRecord(6, [LINE]) + onRecord(8, [LINE, SECOND]) + onRecord(9, []),
    );
    const refusals: [string[], string][] = [
      [["create", t.spec(), "--replaces", "4"], "boxette: create: unknown option --replaces (known: --yes, --body)"],
      [["update", "5", t.spec(), "--replaces", "4x"], "boxette: update: --replaces must be a number, got 4x"],
      [
        ["update", "5", t.spec(), "--replaces", "5"],
        "boxette: update: --replaces 5 is the parcel being updated: give the parcel that has its order",
      ],
      [["update", "5", t.spec(), "--replaces", "3"], "boxette: no parcel 3 in this account"],
      [
        ["update", "5", t.spec(), "--replaces", "6"],
        "boxette: parcel 6 is past expected, so it stays, and nothing proves that its order is in parcel 5: `ledger-add` what parcel 6 holds, with no lines when nobody knows, then update without --replaces",
      ],
      [
        ["update", "5", t.spec(), "--replaces", "7"],
        "boxette: parcel 7 has no order on record, so no line moves: update without --replaces, then `delete 7`",
      ],
      [
        ["update", "5", t.spec(), "--replaces", "9"],
        "boxette: parcel 9 has no order on record, so no line moves: update without --replaces, then `delete 9`",
      ],
      [
        ["update", "5", t.spec(), "--replaces", "8", "--yes"],
        `boxette: ${SECOND} is on parcel 8, whose order moves, and not given here: a move keeps every line, so add it`,
      ],
    ];
    for (const [args, said] of refusals) {
      const r = await t.run(args);
      expect(r.code, args.join(" ")).toBe(1);
      expect(r.err, args.join(" ")).toBe(`${said}\n`);
      expect(r.out, args.join(" ")).toBe("");
    }

    expect(writes(t.fake.requests)).toEqual([]);
  });

  test("a delete Boxette refuses after the update: the filing stands, one warning names the delete to run, exit 0", async () => {
    const t = await replacing({ fake: { deleteRefused: true } });
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(
      "boxette: warning: filed, but parcel 4 was not deleted (delete: HTTP 400 deleting this parcel is impossible): `boxette.ts delete 4 --yes`\n",
    );
    expect(writes(t.fake.requests).map((q) => q.path)).toEqual(["shipment/update-shipment", "shipment/delete-shipment"]);
    expect(
      t
        .ledger()
        .slice(1)
        .map((e) => [e.parcel, e.event]),
    ).toEqual([[5, "update"]]);
  });

  test("the parcel it replaces is no same-store neighbour: the same yes deletes it", async () => {
    // 2 × $60 at 2.7 is 324 GEL: with parcel 4 counted, the dry run warns of a total that never flies.
    const t = await replacing({ parcels: [advance({ declaredUsd: "60.00" }), arrived] });
    const r = await t.run(["update", "5", t.spec({ orders: [order(60)] }), "--replaces", "4"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
  });

  test("a ledger that did not record the update keeps the parcel it replaces: no delete, one warning", async () => {
    const t = await replacing();
    chmodSync(ledgerFile(t.dir), 0o444);
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
    expect(r.code).toBe(0);
    expect(writes(t.fake.requests).map((q) => q.path)).toEqual(["shipment/update-shipment"]);
    expect(r.err).toContain(
      "boxette: warning: parcel 4 was not deleted: the ledger lacks this update, which carries its order lines; `boxette.ts delete 4 --yes`, then `ledger-add` the entry above\n",
    );
  });

  // 30-12-2026: the advice had named the two the other way round, and ledger-add refuses a line a listed parcel holds.
  test("that warning's advice, followed to the letter, ends with the order on the parcel filed", async () => {
    const listed: Record<string, unknown> = { ...arrived };
    const t = await replacing({ parcels: [advance(), listed] });
    chmodSync(ledgerFile(t.dir), 0o444);
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
    chmodSync(ledgerFile(t.dir), 0o600);
    Object.assign(listed, { isDeclared: true, declaredUsd: "20.00" });
    const entry = join(t.dir, "entry.json");
    writeFileSync(entry, r.err.split("\n").find((l) => l.startsWith("{"))!);
    expect((await t.run(["ledger-add", entry, "--yes"])).err).toBe(
      `boxette: ${LINE} is already filed as parcel 4: it is still expected: if that order came as parcel 5, \`delete 4\`, then run this again\n`,
    );
    expect((await t.run(["delete", "4", "--yes"])).code).toBe(0);
    expect((await t.run(["ledger-add", entry, "--yes"])).code).toBe(0);
    expect(t.ledger().slice(1)).toMatchObject([
      { parcel: 4, event: "delete", lines: [] },
      { parcel: 5, lines: [{ key: LINE }] },
    ]);
  });

  // 28-12-2026: a box with no readable code was paired with a tracked order by the day it came; the order arrived two days later.
  describe("a pair nothing ties", () => {
    const UNTIED =
      "boxette: warning: nothing ties parcel 5 to parcel 4: they share no track code, and no carrier is known to have handed one on as the other. The code parcel 4 waits under is …4321: if a box is still on its way under it, it will arrive as a parcel of its own, undeclared\n";

    test("the dry run and the filing both say so; the user may still say yes", async () => {
      const t = await replacing({}, undefined, null);
      const dry = await t.run(["update", "5", t.spec(), "--replaces", "4"]);
      expect(dry.code).toBe(0);
      expect(dry.err).toBe(UNTIED);
      const filed = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
      expect(filed.code).toBe(0);
      expect(filed.err).toBe(UNTIED);
      expect(writes(t.fake.requests)).toHaveLength(2);
    });

    test("a code with too few digits for a short form is said whole", async () => {
      const t = await replacing({ parcels: [advance({ trCode: "ABC12" }), arrived] }, undefined, null);
      expect((await t.run(["update", "5", t.spec(), "--replaces", "4"])).err).toContain("The code parcel 4 waits under is ABC12: if");
    });

    test("a hand-off to another code, or of another parcel's, ties nothing", async () => {
      const looked = (over: Record<string, string>) => ({ ...HANDED_ON, looked: [{ ...HANDED_ON.looked[0]!, ...over }] });
      for (const kept of [looked({ next: "SWX260000000006" }), looked({ code: "YT2612345678900000" }), looked({ next: "" })]) {
        const t = await replacing({}, undefined, kept);
        expect((await t.run(["update", "5", t.spec(), "--replaces", "4"])).err).toBe(UNTIED);
      }
    });

    test("one code in a carrier's two forms ties them; a parcel filed with no code is said to have none", async () => {
      const usps = "9300120111400000001234";
      const same = await replacing(
        {
          parcels: [
            advance({ trCode: usps }),
            { ...arrived, trCode: `42019720${usps}`, editForm: { ...arrived.editForm, trackCode: `42019720${usps}` } },
          ],
        },
        undefined,
        null,
      );
      expect((await same.run(["update", "5", same.spec(), "--replaces", "4"])).err).toBe("");
      const untracked = await replacing({ parcels: [advance({ trCode: null }), arrived] }, undefined, null);
      expect((await untracked.run(["update", "5", untracked.spec(), "--replaces", "4"])).err).toBe(
        "boxette: warning: nothing ties parcel 5 to parcel 4: parcel 4 was filed with no track code, so only its shop, dates and weight can say whether they are one box\n",
      );
    });
  });

  // The other half of 28-12-2026: the order's own box arrives while the ledger has it on one that has flown.
  describe("an order on record in a box that is not its own", () => {
    const CODE = "9300120111400000001234";
    const wrong = (over: Record<string, unknown> = {}) =>
      parcel({
        shipmentId: 6,
        commonStatusCode: TRANSIT,
        onlineShop: "shop.example",
        trCode: "BXN0000000001",
        declaredUsd: "20.00",
        ...over,
      });
    const own = { ...arrived, trCode: `42019720${CODE}`, editForm: { ...arrived.editForm, trackCode: `42019720${CODE}` } };
    const at = (n: number) => `2026-12-0${n}T10:00:00Z`;
    const entry = (n: number, parcel: number, event: string, trackCode: string, keys: string[]) =>
      `${JSON.stringify({ at: at(n), forwarder: "boxette", parcel, event, trackCode, currency: "USD", declared: 2000, lines: keys.map((key) => ({ key, title: "toy", qty: 1, paid: 2000, declared: 2000 })) })}\n`;
    // Filed as parcel 4 under its code, declared as parcel 6 by mistake, parcel 4 deleted.
    const MIXED_UP = entry(1, 4, "create", CODE, [LINE]) + entry(2, 6, "update", "BXN0000000001", [LINE]) + entry(3, 4, "delete", CODE, []);
    const mixedUp = (ledger = MIXED_UP, over: Record<string, unknown> = {}) => replacing({ parcels: [wrong(over), own] }, ledger, null);
    const STAYS =
      "takes the order off parcel 6 · shop.example · …0001 · $20.00: it stays as it is declared, with no order on record until someone says what it holds";
    const CODE_ALONE =
      "only the track code says this order is in parcel 5: it was last filed under it. If parcel 6 is known to hold it, stop here";
    const DOUBT = `boxette: warning: ${CODE_ALONE}\n`;
    const holds = (t: { dir: string }, parcel: number, ...keys: string[]): string => {
      const path = join(t.dir, `holds-${parcel}-${keys.length}.json`);
      writeFileSync(path, JSON.stringify({ parcel, lines: keys.map((key) => ({ key, title: "toy", qty: 1, paid: 20 })) }));
      return path;
    };

    test("without --replaces the refusal names it, since a declared parcel past expected takes no update", async () => {
      const t = await mixedUp();
      const r = await t.run(["update", "5", t.spec()]);
      expect(r.code).toBe(1);
      expect(r.err).toBe(
        `boxette: ${LINE} is already filed as parcel 6: it is past expected and declared, so it takes no update; if that order is not in it, run this update with \`--replaces 6\`\n`,
      );
    });

    test("without that proof the refusal names what frees the order, and it works word for word", async () => {
      const t = await mixedUp(entry(2, 6, "update", "BXN0000000001", [LINE]));
      const refused = (await t.run(["update", "5", t.spec()])).err;
      expect(refused).toBe(
        `boxette: ${LINE} is already filed as parcel 6: it is past expected and declared, so it takes no update; if that order is not in it, \`ledger-add\` what parcel 6 holds, with no lines when nobody knows, then run this again\n`,
      );
      expect((await t.run(["create", t.spec()])).err).toBe(refused);
      const held = join(t.dir, "held.json");
      writeFileSync(held, JSON.stringify({ parcel: 6, lines: [{ key: "lamps.example #9 /1", title: "lamp", qty: 1, paid: 13 }] }));
      const add = await t.run(["ledger-add", held, "--yes"]);
      expect(add.err).toBe("");
      expect(add.out).toContain(`, leaving on no parcel ${LINE}: file that when its own parcel comes, since nothing else asks for it\n`);
      expect((await t.run(["update", "5", t.spec(), "--yes"])).code).toBe(0);
      expect(t.ledger().at(-1)).toMatchObject({ parcel: 5, lines: [{ key: LINE }] });
    });

    test("a box still at the warehouse, not declared, takes an update of its own", async () => {
      const t = await mixedUp(MIXED_UP, { commonStatusCode: WAREHOUSE, isDeclared: false });
      expect((await t.run(["update", "5", t.spec()])).err).toBe(`boxette: ${LINE} is already filed as parcel 6: use \`update 6\`\n`);
    });

    // The update reached Boxette and the ledger has neither line of it: a run cut short, or one made in the web app.
    describe("an update the ledger never got", () => {
      const declared = { ...own, isDeclared: true, declaredUsd: "20.00" };
      const lines = (...keys: string[]) => ({
        parcel: 5,
        lines: keys.map((key) => ({ key, title: "toy", qty: 1, paid: 20, declared: 20 / keys.length, categoryId: 3 })),
      });
      const cutShort = async (ledger = MIXED_UP, given: unknown = lines(LINE), other = wrong()) => {
        const t = await replacing({ parcels: [other, declared] }, ledger, null);
        const path = join(t.dir, "entry.json");
        writeFileSync(path, JSON.stringify(given));
        return { ...t, add: (...yes: string[]) => t.run(["ledger-add", path, ...yes]) };
      };

      test("ledger-add takes the order off the box as the update would, on the same proof", async () => {
        const t = await cutShort();
        const dry = await t.add();
        expect(dry.err).toBe("");
        expect(dry.out).toContain(`\n${STAYS}\n${CODE_ALONE}\nnot appended`);
        expect(t.ledger()).toHaveLength(3);
        expect((await t.add("--yes")).code).toBe(0);
        expect(t.ledger().slice(3)).toMatchObject([
          { parcel: 6, event: "delete", trackCode: "BXN0000000001", lines: [] },
          { parcel: 5, event: "backfill", lines: [{ key: LINE }] },
        ]);
        expect(writes(t.fake.requests)).toEqual([]);
      });

      test("the order on both parcels, the box's end having failed: the same command ends it", async () => {
        const t = await cutShort(MIXED_UP + entry(4, 5, "update", CODE, [LINE]));
        expect((await t.add("--yes")).code).toBe(0);
        expect(t.ledger().slice(4)).toMatchObject([
          { parcel: 6, lines: [] },
          { parcel: 5, lines: [{ key: LINE }] },
        ]);
      });

      test("without the proof it is refused as before, and with it a line left out is", async () => {
        const never = await cutShort(entry(2, 6, "update", "BXN0000000001", [LINE]));
        expect((await never.add("--yes")).err).toContain("parcels 6 and 5 may be one package filed twice");
        const both = MIXED_UP.replaceAll('"lines":[{', `"lines":[{"key":"${SECOND}","title":"toy","qty":1,"paid":0,"declared":0},{`);
        const part = await cutShort(both);
        expect((await part.add("--yes")).err).toBe(
          `boxette: ${SECOND} is on parcel 6, whose order moves, and not given here: add it if it is in this parcel; if parcel 6 holds it, \`ledger-add\` what parcel 6 holds, then run this again\n`,
        );
        expect(part.ledger()).toHaveLength(3);
        expect((await part.run(["ledger-add", holds(part, 6, SECOND), "--yes"])).err).toBe("");
        expect((await part.add("--yes")).err).toBe("");
        expect(part.ledger().slice(3)).toMatchObject([
          { parcel: 6, lines: [{ key: SECOND }] },
          { parcel: 5, lines: [{ key: LINE }] },
        ]);
      });

      test("a parcel still expected keeps its order until it is deleted, as status says to do first", async () => {
        const t = await cutShort(MIXED_UP, lines(LINE), advance({ shipmentId: 6, trCode: "BXN0000000001" }));
        expect((await t.add("--yes")).err).toContain("if that order came as parcel 5, `delete 6`, then run this again");
        expect(t.ledger()).toHaveLength(3);
        expect((await t.run(["delete", "6", "--yes"])).code).toBe(0);
        expect((await t.add("--yes")).code).toBe(0);
        expect(t.ledger().at(-1)).toMatchObject({ parcel: 5, lines: [{ key: LINE }] });
      });

      test("lines of another order leave the box alone", async () => {
        const t = await cutShort(MIXED_UP, lines("lamps.example #9 /1"));
        expect((await t.add("--yes")).out).not.toContain("takes the order off");
        expect(t.ledger().slice(3)).toMatchObject([{ parcel: 5 }]);
      });
    });

    test("the code as Boxette may store it, spaced or in lower case, is the same proof", async () => {
      const lz = MIXED_UP.replaceAll(CODE, "LZ123456700CN");
      for (const trCode of ["lz123456700cn", "LZ 123 456 700 CN"]) {
        const mine = { ...arrived, trCode, editForm: { ...arrived.editForm, trackCode: trCode } };
        const t = await replacing({ parcels: [wrong(), mine] }, lz, null);
        expect((await t.run(["update", "5", t.spec(), "--replaces", "6"])).err).toBe(DOUBT);
      }
    });

    test("an order sent in two boxes: the box holding its other part is not taken for a mix-up", async () => {
      const split =
        entry(1, 4, "create", CODE, [LINE, SECOND]) + entry(2, 6, "update", "1Z999AA10000004444", [LINE]) + entry(3, 4, "delete", CODE, []);
      const t = await mixedUp(split);
      const r = await t.run(["update", "5", t.spec({ orders: [twoLines] }), "--replaces", "6"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("nothing proves that its order is in parcel 5");
    });

    test("filed again as a parcel still expected: tied by the order's old code, and only that parcel's own box is in question", async () => {
      const again = (trCode: string | null) =>
        replacing({ parcels: [advance({ shipmentId: 7, trCode }), own] }, MIXED_UP.replaceAll('"parcel":6', '"parcel":7'), null);
      const none = await again(null);
      expect((await none.run(["update", "5", none.spec(), "--replaces", "7"])).err).toBe("");
      const another = await again("YT2612345678904321");
      expect((await another.run(["update", "5", another.spec(), "--replaces", "7"])).err).toBe(
        "boxette: warning: parcel 5 has the track code this order was filed under before, and parcel 7 another. The code parcel 7 waits under is …4321: if a box is still on its way under it, it will arrive as a parcel of its own, undeclared\n",
      );
    });

    test("the dry run says the order leaves it and it stays; nothing is sent or written", async () => {
      const t = await mixedUp();
      const r = await t.run(["update", "5", t.spec(), "--replaces", "6"]);
      expect(r.err).toBe(DOUBT);
      expect(r.code).toBe(0);
      expect(r.out.trimEnd().split("\n").slice(-2)).toEqual([STAYS, "nothing sent: on the user's yes, run it again with --yes"]);
      expect(writes(t.fake.requests)).toEqual([]);
      expect(t.ledger()).toHaveLength(3);
    });

    test("with --yes one update is sent and no delete; the ledger has the order on the box it is in, and nothing on the other", async () => {
      const t = await mixedUp();
      const r = await t.run(["update", "5", t.spec(), "--replaces", "6", "--yes"]);
      expect(r.err).toBe(DOUBT);
      expect(r.code).toBe(0);
      expect(writes(t.fake.requests).map((q) => [q.method, q.path, (q.body as { shipmentId?: number }).shipmentId])).toEqual([
        ["PUT", "shipment/update-shipment", 5],
      ]);
      expect(t.ledger().slice(3)).toMatchObject([
        { parcel: 6, event: "delete", trackCode: "BXN0000000001", declared: 2000, lines: [] },
        { parcel: 5, event: "update", trackCode: `42019720${CODE}`, lines: [{ key: LINE }] },
      ]);
      const check = await t.ledgerRun(["check"]);
      expect(check.out).toContain("parcel 6");
    });

    test("refused when the code is not the one that order was filed under, or the box holds a line filed elsewhere", async () => {
      const other = MIXED_UP.replaceAll(CODE, "9300120111400000009999");
      const more =
        entry(1, 4, "create", CODE, [LINE]) + entry(2, 6, "update", "BXN0000000001", [LINE, SECOND]) + entry(3, 4, "delete", CODE, []);
      const never = entry(2, 6, "update", "BXN0000000001", [LINE]);
      for (const ledger of [other, more, never]) {
        const t = await mixedUp(ledger);
        const r = await t.run(["update", "5", t.spec({ orders: [ledger === more ? twoLines : order(20)] }), "--replaces", "6", "--yes"]);
        expect(r.code).toBe(1);
        expect(r.err).toStartWith("boxette: parcel 6 is past expected, so it stays, and nothing proves that its order is in parcel 5");
        expect(writes(t.fake.requests)).toEqual([]);
        expect(t.ledger()).toHaveLength(ledger.trim().split("\n").length);
      }
    });

    test("still at the warehouse it flies as declared, so it stays a same-store neighbour", async () => {
      // 2 × $60 at 2.7 is 324 GEL.
      const lines = MIXED_UP.replaceAll("2000", "6000");
      const t = await replacing({ parcels: [wrong({ commonStatusCode: WAREHOUSE, declaredUsd: "60.00" }), own] }, lines, null);
      const r = await t.run(["update", "5", t.spec({ orders: [order(60)] }), "--replaces", "6"]);
      expect(r.code).toBe(0);
      expect(r.err).toContain("with 6 ($60.00, NO split flights) from shop.example, the same-store total is $120.00");
    });

    test("the proof is of the box named: another one past expected is refused though the order itself is proven", async () => {
      const other = "shop.example #7 /1";
      const t = await replacing(
        { parcels: [wrong(), wrong({ shipmentId: 7, trCode: "BXN0000000002" }), own] },
        MIXED_UP + entry(4, 7, "update", "BXN0000000002", [other]),
        null,
      );
      const r = await t.run(["update", "5", t.spec({ orders: [{ ...order(20), orderId: "7" }] }), "--replaces", "7", "--yes"]);
      expect(r.code).toBe(1);
      expect(r.err).toStartWith("boxette: parcel 7 is past expected, so it stays, and nothing proves that its order is in parcel 5");
      expect(writes(t.fake.requests)).toEqual([]);
    });

    test("refused when the box has no order on record, with no delete advised for one that cannot be deleted", async () => {
      const t = await mixedUp(MIXED_UP + entry(4, 6, "delete", "BXN0000000001", []));
      const r = await t.run(["update", "5", t.spec(), "--replaces", "6"]);
      expect(r.code).toBe(1);
      expect(r.err).toBe("boxette: parcel 6 has no order on record, so no line moves: update without --replaces\n");
    });

    test("a ledger that takes no line: the filing stands, and the advice followed to the letter puts it right", async () => {
      const listed: Record<string, unknown> = { ...own };
      const t = await replacing({ parcels: [wrong(), listed] }, MIXED_UP, null);
      chmodSync(ledgerFile(t.dir), 0o444);
      const r = await t.run(["update", "5", t.spec(), "--replaces", "6", "--yes"]);
      chmodSync(ledgerFile(t.dir), 0o600);
      expect(r.code).toBe(0);
      const said = r.err.replace(DOUBT, "").split("\n");
      expect(said[0]).toStartWith(`boxette: warning: the ledger ${ledgerFile(t.dir)} still has this order on parcel 6 (`);
      expect(said[0]).toEndWith("): `ledger-add` the next line first, then any entry below");
      Object.assign(listed, { isDeclared: true, declaredUsd: "20.00" });
      const path = join(t.dir, "entry.json");
      for (const line of [said[1]!, said.find((l) => l.startsWith('{"parcel":5'))!]) {
        writeFileSync(path, line);
        expect((await t.run(["ledger-add", path, "--yes"])).err).toBe("");
      }

      expect(t.ledger().slice(3)).toMatchObject([
        { parcel: 6, event: "delete", lines: [] },
        { parcel: 5, lines: [{ key: LINE }] },
      ]);
    });

    // A second read of this change, 30-12-2026: each of these ended in a message that led nowhere, or to a false declaration.
    describe("every way out leads out", () => {
      const twoItems = (split: boolean) => ({
        ...twoLines,
        lines: [{ ...twoLines.lines[0]!, ...(split && { otherParcel: true }) }, twoLines.lines[1]!],
      });
      const WHOLE = [LINE, SECOND];
      const WHOLE_ON_6 =
        entry(1, 4, "create", CODE, WHOLE) + entry(2, 6, "update", "BXN0000000001", WHOLE) + entry(3, 4, "delete", CODE, []);

      test("an order in two boxes, on record whole in the first: the part that came is declared, and no item twice", async () => {
        const t = await mixedUp(WHOLE_ON_6);
        const spec = t.spec({ orders: [twoItems(true)] });
        expect((await t.run(["update", "5", spec, "--replaces", "6"])).err).toBe(
          `boxette: ${LINE} is on parcel 6, whose order moves, and not given here: add it if it is in this parcel; if parcel 6 holds it, \`ledger-add\` what parcel 6 holds, then update without --replaces\n`,
        );
        const add = await t.run(["ledger-add", holds(t, 6, LINE), "--yes"]);
        expect(add.err).toBe("");
        expect(add.out).toContain(
          `, leaving on no parcel ${SECOND}: file that when its own parcel comes, since nothing else asks for it\n`,
        );
        expect((await t.run(["update", "5", spec, "--yes"])).code).toBe(0);
        expect(t.ledger().slice(3)).toMatchObject([
          { parcel: 6, event: "backfill", lines: [{ key: LINE }] },
          { parcel: 5, event: "update", lines: [{ key: SECOND }] },
        ]);
      });

      test("nobody knows what the box holds: no lines take the order off it, and the parcel is declared", async () => {
        const t = await mixedUp(entry(2, 6, "update", "BXN0000000001", [LINE]));
        expect((await t.run(["ledger-add", holds(t, 6)])).out).toContain(
          `leaving on no parcel ${LINE}: file that when its own parcel comes, since nothing else asks for it\nnot appended`,
        );
        expect(t.ledger()).toHaveLength(1);
        expect((await t.run(["ledger-add", holds(t, 6), "--yes"])).err).toBe("");
        expect(t.ledger()[1]).toMatchObject({ parcel: 6, event: "delete", trackCode: "BXN0000000001", declared: 2000, lines: [] });
        expect((await t.run(["update", "5", t.spec(), "--yes"])).code).toBe(0);
        expect((await t.run(["ledger-add", holds(t, 6), "--yes"])).err).toBe(
          "boxette: the ledger has no order on parcel 6: there is none to take off it\n",
        );
      });

      test("what the box holds is announced as a parcel still expected: that one's delete is named", async () => {
        const nine = "lamps.example #9 /1";
        const t = await replacing(
          { parcels: [wrong(), own, advance({ shipmentId: 8, trCode: null })] },
          entry(2, 6, "update", "BXN0000000001", [LINE]) + entry(3, 8, "create", "", [nine]).replace('"trackCode":""', '"trackCode":null'),
          null,
        );
        expect((await t.run(["ledger-add", holds(t, 6, nine), "--yes"])).err).toBe(
          `boxette: ${nine} is already filed as parcel 8: it is still expected: if that order came as parcel 6, \`delete 8\`, then run this again\n`,
        );
        expect((await t.run(["delete", "8", "--yes"])).code).toBe(0);
        expect((await t.run(["ledger-add", holds(t, 6, nine), "--yes"])).err).toBe("");
      });

      test("two boxes with each other's orders: the refusal names what untangles them", async () => {
        const nine = "lamps.example #9 /1";
        const t = await replacing(
          { parcels: [wrong(), wrong({ shipmentId: 7, trCode: "BXN0000000002" })] },
          entry(2, 6, "update", "BXN0000000001", [LINE]) + entry(3, 7, "update", "BXN0000000002", [nine]),
          null,
        );
        expect((await t.run(["ledger-add", holds(t, 6, nine), "--yes"])).err).toBe(
          `boxette: ${nine} is already filed as parcel 7: parcels 7 and 6 may be one package filed twice (\`show\` both); if that order is not in parcel 7, \`ledger-add\` what parcel 7 holds, with no lines when nobody knows, then run this again\n`,
        );
        expect((await t.run(["ledger-add", holds(t, 7), "--yes"])).err).toBe("");
        expect((await t.run(["ledger-add", holds(t, 6, nine), "--yes"])).err).toBe("");
        expect((await t.run(["ledger-add", holds(t, 7, LINE), "--yes"])).err).toBe("");
        expect(t.ledger().slice(-2)).toMatchObject([
          { parcel: 6, lines: [{ key: nine }] },
          { parcel: 7, lines: [{ key: LINE }] },
        ]);
      });

      test("a parcel that still takes an update is changed by that alone, not by hand", async () => {
        const t = await replacing({ parcels: [advance(), own] }, undefined, null);
        const before = t.ledger().length;
        expect((await t.run(["ledger-add", holds(t, 4, "lamps.example #9 /1"), "--yes"])).err).toContain("change it with `update`");
        expect((await t.run(["ledger-add", holds(t, 4), "--yes"])).err).toBe(
          "boxette: parcel 4 still takes an `update`: only a parcel past that is said to hold nothing known\n",
        );
        expect(t.ledger()).toHaveLength(before);
      });

      test("the same lines without their declared values say nothing new, and would blank them", async () => {
        const t = await mixedUp();
        expect((await t.run(["ledger-add", holds(t, 6, LINE), "--yes"])).err).toContain("would blank the declared values");
      });

      test("a box the order was handed on to by its carrier is that order's own: the old code proves nothing", async () => {
        const kept = { ...HANDED_ON, looked: [{ ...HANDED_ON.looked[0]!, code: CODE, next: "BXN0000000001" }] };
        const t = await replacing({ parcels: [wrong(), own] }, MIXED_UP, kept);
        expect((await t.run(["update", "5", t.spec(), "--replaces", "6"])).err).toContain("nothing proves that its order is in parcel 5");
        // Nor when its lines are added by hand.
        const filed = await replacing({ parcels: [wrong(), { ...own, isDeclared: true, declaredUsd: "20.00" }] }, MIXED_UP, kept);
        expect((await filed.run(["ledger-add", holds(filed, 5, LINE), "--yes"])).err).toContain("may be one package filed twice");
        expect(filed.ledger()).toHaveLength(3);
      });

      test("the order on both parcels: ending one leaves no line on none", async () => {
        const t = await mixedUp(MIXED_UP + entry(4, 5, "update", CODE, [LINE]));
        const out = (await t.run(["ledger-add", holds(t, 6), "--yes"])).out;
        expect(out).toContain("replaces the update of ");
        expect(out).not.toContain("leaving on no parcel");
      });

      test("the order on a parcel still expected, proven: the refusal names --replaces, as status does", async () => {
        const t = await replacing(
          { parcels: [advance({ shipmentId: 7, trCode: null }), own] },
          MIXED_UP.replaceAll('"parcel":6', '"parcel":7'),
          null,
        );
        expect((await t.run(["update", "5", t.spec()])).err).toBe(
          `boxette: ${LINE} is already filed as parcel 7: it is still expected, and this parcel has the track code that order was last filed under: run this update with \`--replaces 7\`\n`,
        );
      });
    });
  });

  test("an unclear delete is settled by the list, as `delete` settles it", async () => {
    const t = await replacing({ fake: { writeAnswer: { status: 502, body: "" }, updateApplies: true } });
    const r = await t.run(["update", "5", t.spec(), "--replaces", "4", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Boxette answered HTTP 502, but parcel 4 is gone: deleted");
    expect(
      t
        .ledger()
        .slice(1)
        .map((e) => [e.parcel, e.event]),
    ).toEqual([
      [5, "update"],
      [4, "delete"],
    ]);
  });
});
