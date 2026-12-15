// Offline tests for boxette-client.ts against tests/fake-boxette.ts. Each runs in the sealed
// harness: a temporary HOME holding a cached token, and a PATH with no password manager, so no
// test can reach a real login. (In-process, os.homedir() ignores a HOME changed at run time.)

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, type FakeState } from "./fake-boxette.ts";
import { runScript, SCRIPTS, tempDir } from "./harness.ts";
import { SETTINGS } from "./specs.ts";

const TOKEN = "cached-token";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

// Runs `code` with `bx`, a client of a fake Boxette in state `over`; returns what it printed as JSON.
async function withClient(
  over: Partial<FakeState>,
  code: string,
  timeoutMs?: number,
): Promise<{ code: number; out: unknown; err: string }> {
  const fake = startFakeBoxette({ token: TOKEN, roomCode: "GE0000", parcels: [], ...over });
  stop = fake.stop;

  const home = tempDir();
  mkdirSync(join(home, ".cache", "amanati"), { recursive: true });
  writeFileSync(join(home, ".cache", "amanati", "boxette.json"), JSON.stringify({ token: TOKEN }));
  const settings = JSON.stringify({ ...SETTINGS, api: fake.url, name: "Boxette", roomCodes: [] });

  const r = await runScript(
    "-e",
    [
      `import { Boxette } from "./scripts/forwarders/boxette/boxette-client.ts";
     import { AmbiguousWrite, ParcelError } from "./scripts/core/errors.ts";
     const bx = new Boxette(${settings}, { manager: "proton-pass", token: null }${timeoutMs === undefined ? "" : `, ${timeoutMs}`});
     try {
       console.log(JSON.stringify(await (async () => { ${code} })()));
     } catch (e) {
       console.log(JSON.stringify({ error: e.message, parcelError: e instanceof ParcelError, ambiguous: e instanceof AmbiguousWrite }));
     }`,
    ],
    { HOME: home, PATH: home },
  );

  return { code: r.code, out: r.out.trim() ? JSON.parse(r.out) : null, err: r.err };
}

describe("Boxette client", () => {
  test("typed reads: room code, parcels, limits", async () => {
    const r = await withClient(
      {
        parcels: [
          {
            shipmentId: 4,
            commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
            isDeclared: true,
            declaredUsd: "10.00",
            onlineShop: "shop.example",
            trCode: null,
            description: "",
            services: [],
            shipmentTypeId: 3,
            isPaid: null,
            isDetainedAtCustoms: false,
            commonStatusDate: null,
            receiveTcountryExpectedDate: null,
          },
        ],
      },
      `return [(await bx.me()).roomNumberToShow, (await bx.parcels()).map((p) => p.shipmentId), (await bx.limits()).limitGel];`,
    );
    expect(r.out).toEqual(["GE0000", [4], 300]);
  });

  test("a list row without its id, and a track check that does not say, are failures: neither is handed on as read", async () => {
    const row = { shipmentID: 4, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE" };
    const list = await withClient({ parcels: [row] }, `return await bx.parcels();`);
    expect(list.out).toMatchObject({ parcelError: true, error: expect.stringContaining("row 1 has no shipmentId") });
    stop?.();
    const check = await withClient({ trackAnswer: {} }, `return await bx.trackExists("1Z999AA10000000009");`);
    expect(check.out).toMatchObject({ parcelError: true, error: expect.stringContaining("Boxette's track code check answered {}") });
    stop?.();
    expect((await withClient({ trackAnswer: { exists: true } }, `return await bx.trackExists("1Z999AA10000000009");`)).out).toBe(true);
  });

  test("the pick-up offices: the account's own off its create form, and the offices Boxette lists, a courier address left out", async () => {
    const office = (addressId: number, addressBaseType = "department") => ({
      addressId,
      addressLabel: `office ${addressId}`,
      cityName: "Tbilisi",
      streetName: `${addressId} Example St`,
      addressBaseType,
    });
    const listed = [office(4), office(7), office(9, "delivery")];
    const read = `return await bx.offices();`;
    const offices = [
      { id: 4, label: "office 4", note: "4 Example St" },
      { id: 7, label: "office 7", note: "7 Example St" },
    ];

    expect((await withClient({ office: 7, offices: listed }, read)).out).toEqual({ own: 7, choices: offices });
    stop?.();
    // An account set to courier delivery has no office; one Boxette no longer lists is no answer either.
    expect((await withClient({ office: null, offices: listed }, read)).out).toEqual({ own: null, choices: offices });
    stop?.();
    expect((await withClient({ office: 9, offices: listed }, read)).out).toEqual({ own: null, choices: offices });
  });

  test("a create form without its office field, and an office list that is no list or holds no office, are failures: no office is assumed", async () => {
    const read = `return await bx.offices();`;
    const form = await withClient({ createForm: { trackCode: null } }, read);
    expect(form.out).toMatchObject({
      parcelError: true,
      error: expect.stringContaining("Boxette's create form has no departIdPreDelivery"),
    });
    stop?.();
    const list = await withClient({ offices: { rows: [] } }, read);
    expect(list.out).toMatchObject({ parcelError: true, error: expect.stringContaining("Boxette's office list is not a list") });
    stop?.();
    const none = await withClient({ offices: [{ addressId: 9, addressLabel: "home", streetName: "", addressBaseType: "delivery" }] }, read);
    expect(none.out).toMatchObject({ parcelError: true, error: expect.stringContaining("Boxette's office list holds no office") });
  });

  test("create returns the id when the answer has one, null when not", async () => {
    expect((await withClient({}, `return (await bx.create({})).id;`)).out).toBe(999);
    stop?.();
    expect((await withClient({ createAnswer: { completed: true } }, `return (await bx.create({})).id;`)).out).toBeNull();
  });

  test("a refusal is a ParcelError carrying Boxette's message and fields", async () => {
    const r = await withClient({ refuseWrites: true }, `return await bx.update({ shipmentId: 1 });`);
    expect(r.out).toMatchObject({ parcelError: true });
    expect((r.out as { error: string }).error).toContain("fileExtension: მნიშვნელობა არ უნდა იყოს ცარიელი.");
  });

  test("an edit form is null once the parcel has shipped", async () => {
    const r = await withClient(
      { parcels: [{ shipmentId: 5, commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY" }] },
      `return await bx.editForm(5);`,
    );
    expect(r.out).toBeNull();
  });

  test("no other script holds an endpoint path", () => {
    const holders = readdirSync(SCRIPTS, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /["`](shipment|common|dictionary)\//.test(readFileSync(join(SCRIPTS, f), "utf8")));
    expect(holders).toEqual(["forwarders/boxette/boxette-client.ts"]);
  });
});

describe("a write whose outcome is unknown", () => {
  const create = `return await bx.create({ x: 1 });`;

  test("a 5xx after the write is ambiguous: Boxette may have stored it", async () => {
    const r = await withClient({ writeAnswer: { status: 502, body: "Bad Gateway" } }, create);
    expect(r.out).toMatchObject({ ambiguous: true, error: expect.stringContaining("HTTP 502") });
  });

  test("Boxette's own refusal is not ambiguous", async () => {
    const r = await withClient({ writeAnswer: { status: 400, body: JSON.stringify({ error: { message: "bad field" } }) } }, create);
    expect(r.out).toMatchObject({ ambiguous: false, parcelError: true, error: expect.stringContaining("bad field") });
  });

  test("a write with no answer within the timeout is ambiguous", async () => {
    const r = await withClient({ hangs: ["shipment/create-shipment"] }, create, 200);
    expect(r.out).toMatchObject({ ambiguous: true });
  });

  test("a read with no answer within the timeout is a plain failure that says so", async () => {
    const r = await withClient({ hangs: ["shipment/get-shipment-list"] }, `return await bx.parcels();`, 200);
    expect(r.out).toMatchObject({
      ambiguous: false,
      parcelError: true,
      error: expect.stringContaining("did not answer shipment/get-shipment-list within 0.2 s"),
    });
  });
});

describe("ambiguity is decided by status first", () => {
  const create = `return await bx.create({ x: 1 });`;

  test("a 5xx with Boxette's own error body is still ambiguous: its handler formats a 500 the same way", async () => {
    const r = await withClient(
      { writeAnswer: { status: 500, body: JSON.stringify({ error: { code: 1, message: "server error" } }) } },
      create,
    );
    expect(r.out).toMatchObject({ ambiguous: true });
  });

  test("an answer whose body stops after the headers is ambiguous", async () => {
    const r = await withClient({ writeStalls: true }, create, 300);
    expect(r.out).toMatchObject({ ambiguous: true });
  });
});
