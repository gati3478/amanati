// Offline tests for USA2Georgia's read side: usa2georgia-rules.ts on answers in the API's shapes
// (tests/fake-usa2georgia.ts says which were captured live), usa2georgia-client.ts and the command
// against the stand-in on loopback in the sealed harness, its profile table and its source.

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sourcesFor, u2gOpener, u2gSource } from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import type { Usa2Georgia } from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-client.ts";
import {
  LISTS,
  parseFlights,
  parsePage,
  u2gView,
  type U2gParcel,
} from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-rules.ts";
import { startFakeU2g, type FakeRow, type FakeShipment, type FakeU2g } from "./fake-usa2georgia.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";
import { parcelItems, STAGE_AGE_DAYS } from "../plugin/skills/amanati/scripts/core/status-items.ts";
import { Usa2Georgia as Client } from "../plugin/skills/amanati/scripts/forwarders/usa2georgia/usa2georgia-client.ts";
import { TOKEN } from "./fake-usa2georgia.ts";

const USER = "user@example.test";
const PASSWORD = secret("sesame-0000");
const site = (over: Partial<FakeU2g> = {}): FakeU2g => ({ email: USER, password: PASSWORD, ...over });

const ROW = {
  packageId: 20000001,
  tracking: "TBA000000000001",
  aliasTracking: "",
  comment: "",
  country: "DELAWARE",
  transportMethod: "PLANE",
  shipperName: "books.example",
  price: "39.00",
};
const flat = (rows: unknown[], packageCount = rows.length) => ({ packages: rows, packageCount });
const grouped = (
  shipments: { hawb: unknown; packages: object[] }[],
  packageCount = shipments.reduce((n, s) => n + s.packages.length, 0),
) => ({ shipments, shipmentCount: shipments.length, packageCount });

describe("a list's page", () => {
  test("a waiting parcel: id, track code, shop, its total in its warehouse's money; no flight yet", () => {
    expect(parsePage(flat([ROW]), "awaiting")).toEqual({
      parcels: [
        {
          id: 20000001,
          stage: "expected",
          track: "TBA000000000001",
          shop: "books.example",
          priced: true,
          declared: 3900,
          currency: "USD",
          origin: "DELAWARE",
          flight: null,
        },
      ],
      units: 1,
      unitCount: 1,
      parcelCount: 1,
    });
  });

  test("each list is its stage", () => {
    const page = (path: string) =>
      parsePage(path === "awaiting" || path === "warehouse" ? flat([ROW]) : grouped([{ hawb: "H0000001", packages: [ROW] }]), path);
    expect(LISTS.map(({ path }) => [path, page(path).parcels[0]!.stage])).toEqual([
      ["awaiting", "expected"],
      ["warehouse", "warehouse"],
      ["in-transit", "transit"],
      ["arrived", "arrived"],
      ["received", "delivered"],
    ]);
  });

  test("from the flight on, parcels come by shipment: each carries its flight, and the page counts shipments", () => {
    const page = parsePage(
      grouped(
        [
          { hawb: "H0000001", packages: [ROW, { ...ROW, packageId: 20000002 }] },
          { hawb: " H0000002 ", packages: [{ ...ROW, packageId: 20000003 }] },
        ],
        7,
      ),
      "in-transit",
    );
    expect(page.parcels.map((p) => [p.id, p.flight])).toEqual([
      [20000001, "H0000001"],
      [20000002, "H0000001"],
      [20000003, "H0000002"],
    ]);
    expect([page.units, page.unitCount, page.parcelCount]).toEqual([2, 2, 7]);
  });

  test("prices: two decimals, one, none, a number; null, empty or zero is no declaration", () => {
    const read = (price: unknown) => parsePage(flat([{ ...ROW, price }]), "awaiting").parcels[0]!;
    expect(["46.98", "109.8", "95", 12.5, "0.29", "1.15"].map((p) => read(p).declared)).toEqual([4698, 10980, 9500, 1250, 29, 115]);
    expect([null, "", "0", "0.00", undefined].map((p) => [read(p).priced, read(p).declared])).toEqual(Array(5).fill([false, null]));
  });

  test("Greece's parcels are in euros; a warehouse whose money this skill holds no rate for leaves the parcel listed, priced and without a value", () => {
    const read = (country: string) => parsePage(flat([{ ...ROW, country }]), "awaiting").parcels[0]!;
    expect([read("GREECE").currency, read("GREECE").declared]).toEqual(["EUR", 3900]);
    expect(["TURKEY", "CHINA", "ELSEWHERE"].map((c) => [read(c).origin, read(c).priced, read(c).declared, read(c).currency])).toEqual([
      ["TURKEY", true, null, null],
      ["CHINA", true, null, null],
      ["ELSEWHERE", true, null, null],
    ]);
  });

  test("an empty track code or shop is none", () => {
    expect(parsePage(flat([{ ...ROW, tracking: " ", shipperName: null }]), "awaiting").parcels[0]).toMatchObject({
      track: null,
      shop: null,
    });
  });

  test("an answer in another shape is refused by what is wrong with it, never read short", () => {
    const refused = (data: unknown, path: string, what: string) =>
      expect(() => parsePage(data, path)).toThrow(`USA2Georgia's ${path} list did not read as expected (${what}): its API changed`);
    refused(flat([ROW]), "pending", "not a parcel list");
    refused({ packages: [ROW] }, "awaiting", "no parcel count");
    refused(null, "awaiting", "no parcel count");
    refused({ packageCount: 1 }, "awaiting", "neither parcels nor counted shipments");
    refused({ shipments: [], packageCount: 0 }, "arrived", "neither parcels nor counted shipments");
    refused(grouped([{ hawb: "H0000001", packages: "none" as unknown as object[] }], 0), "arrived", "a shipment without its parcels");
    refused(flat([{ ...ROW, packageId: "20000001" }]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([{ ...ROW, country: undefined }]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([null]), "awaiting", "a parcel without its id or its warehouse");
    refused(flat([{ ...ROW, price: "39,00" }]), "awaiting", 'a price given as "39,00"');
    refused(flat([{ ...ROW, price: "39.001" }]), "awaiting", 'a price given as "39.001"');
    refused(flat([{ ...ROW, price: "-1" }]), "awaiting", 'a price given as "-1"');
    refused(flat([{ ...ROW, price: "46." }]), "awaiting", 'a price given as "46."');
    refused(grouped([null as unknown as { hawb: unknown; packages: object[] }], 0), "arrived", "a shipment without its parcels");
  });
});

describe("the flights' days", () => {
  test("the day a flight left, by its number; a day written another way, or a month it does not know, dates nothing", () => {
    const flights = parseFlights({
      shipments: [
        { hawb: "H0000001", hawbDate: "November 18, 2026" },
        { hawb: "H0000002", hawbDate: "January 2, 2026" },
        { hawb: "H0000003", hawbDate: "18.11.2026" },
        { hawb: "H0000004", hawbDate: "Novembre 18, 2026" },
        { hawb: "H0000005" },
        { hawb: "H0000006", hawbDate: "Left November 18, 2026" },
        { hawb: "H0000007", hawbDate: "November 18, 2026 (late)" },
        { hawb: "H0000008", hawbDate: "November 123, 2026" },
        { hawbDate: "November 18, 2026" },
        null,
      ],
    });
    expect([...flights]).toEqual([
      ["H0000001", { left: "2026-11-18", eta: null }],
      ["H0000002", { left: "2026-01-02", eta: null }],
    ]);
    expect([...parseFlights({ shipments: [{ hawb: " H0000001 ", hawbDate: "November 18, 2026" }] })]).toEqual([
      ["H0000001", { left: "2026-11-18", eta: null }],
    ]);
    expect([...parseFlights(null), ...parseFlights({ shipments: "none" })]).toEqual([]);
  });

  // The flight list's comment, as read on 29-11-2026 across its 100 flights: in the air, landed, or late and re-dated.
  test("the day a flight is expected in Tbilisi, from its comment; a landed flight, or a comment of another kind, gives none", () => {
    const eta = (comments: unknown) =>
      parseFlights({ shipments: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments }] }).get("H0000001")!.eta;
    expect([
      eta("Expected Arrival: December 2, 2026. "),
      eta(
        "Unfortunately, there has been a delay in transit shipping, which is causing the cargo to be late. We apologize for any inconvenience caused. Expected package delivery date: December 10, 2026. ",
      ),
      eta("Arrived 1 Day Earlier. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM."),
      eta("Arrived. Delivery of Parcels Will Start from November 25, 2026, at 5:00 PM."),
      eta("Expected Arrival: Decembre 2, 2026. "),
      eta("Expected Arrival: soon. "),
      eta("Expected Arrival: December 2, 20261. "),
      eta(""),
      eta(undefined),
      eta(42),
    ]).toEqual(["2026-12-02", "2026-12-10", null, null, null, null, null, null, null, null]);
  });

  // Read on 23-12-2026 across the list's 100 flights: 67 landed saying how many days early ("Arrived
  // 4 Day Earlier", the day always singular), 18 saying only "Arrived.", 15 in the air.
  test("a landed flight says how it came against the day it was expected: so many days early, or only that it arrived; its day is the delivery's, its origin the flight's", () => {
    const landing = (comments: unknown, country: unknown = "DELAWARE") =>
      parseFlights({ shipments: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments, country }] }).get("H0000001")!.landing ??
      null;
    const at = (day: string) => `Delivery of Parcels Will Start from ${day}, at 4:00 PM.`;
    expect([
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`),
      landing(`Arrived 2 Days Earlier. ${at("December 1, 2026")}`),
      landing(`Arrived. ${at("November 25, 2026")}`, "GREECE"),
    ]).toEqual([
      { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-12-16", after: -4, stated: true },
      { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-12-01", after: -2, stated: true },
      { forwarder: "usa2georgia", origin: "GREECE", of: "flight", day: "2026-11-25", after: 0, stated: false },
    ]);
    // Anything else is no landing: in the air, another wording, no day it is handed out, no origin.
    expect([
      landing("Expected Arrival: December 2, 2026. "),
      landing(`Arrived 2 Days Later. ${at("December 1, 2026")}`),
      landing(`Arrived Earlier. ${at("December 1, 2026")}`),
      landing(`Not Arrived. ${at("December 1, 2026")}`),
      landing("Arrived 4 Day Earlier. "),
      landing(`Arrived 4 Day Earlier. ${at("Decembre 16, 2026")}`),
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`, null),
      landing(`Arrived 4 Day Earlier. ${at("December 16, 2026")}`, " "),
      landing(undefined),
    ]).toEqual([null, null, null, null, null, null, null, null, null]);
  });
});

describe("a parcel's view", () => {
  const parcel = (over: Partial<U2gParcel> = {}): U2gParcel => ({
    id: 20000001,
    stage: "transit",
    track: "TBA000000000001",
    shop: "books.example",
    priced: true,
    declared: 3900,
    currency: "USD",
    origin: "DELAWARE",
    flight: "H0000001",
    ...over,
  });
  const FLIGHTS = new Map([["H0000001", { left: "2026-11-18", eta: null }]]);

  test("what every forwarder's parcel says, and what this one's lists cannot", () => {
    expect(u2gView(parcel(), FLIGHTS)).toEqual({
      forwarder: "usa2georgia",
      id: 20000001,
      track: "TBA000000000001",
      shop: "books.example",
      stage: "transit",
      declared: 3900,
      currency: "USD",
      freightPaid: null,
      heldAtCustoms: false,
      notDeclared: false,
      declareHint: "declare it with `usa2georgia.ts update 20000001 <spec.json>`",
      splitFlights: false,
      readyForPickup: false,
      since: "2026-11-18",
      origin: "DELAWARE",
    });
  });

  test("a flight's day dates a parcel only on the flight and until it is handed over; an unknown flight dates nothing", () => {
    const since = (over: Partial<U2gParcel>) => u2gView(parcel(over), FLIGHTS).since;
    expect([
      since({ stage: "transit" }),
      since({ stage: "arrived" }),
      since({ stage: "delivered" }),
      since({ stage: "warehouse" }),
      since({ flight: "H0000009" }),
      since({ flight: null }),
    ]).toEqual(["2026-11-18", "2026-11-18", null, null, null, null]);
    expect(u2gView(parcel()).since).toBeNull();
  });

  test("a parcel in the air takes its flight's expected day; one landed, or on a flight that gives none, takes none", () => {
    const flights = new Map([
      ["H0000001", { left: "2026-11-18", eta: "2026-12-02" }],
      ["H0000002", { left: "2026-11-18", eta: null }],
    ]);
    expect(u2gView(parcel(), flights).eta).toBe("2026-12-02");
    expect(u2gView(parcel({ stage: "arrived" }), flights)).not.toContainKey("eta");
    expect(u2gView(parcel({ flight: "H0000002" }), flights)).not.toContainKey("eta");
  });

  test("arrived is ready for pick-up; freight is paid once handed over, or once arrived with nothing owed on the account", () => {
    const freight = (settled: boolean) =>
      (["expected", "warehouse", "transit", "arrived", "delivered"] as const).map((stage) => [
        u2gView(parcel({ stage }), FLIGHTS, settled).readyForPickup,
        u2gView(parcel({ stage }), FLIGHTS, settled).freightPaid,
      ]);
    expect(freight(false)).toEqual([
      [false, null],
      [false, null],
      [false, null],
      [true, null],
      [false, true],
    ]);
    expect(freight(true)).toEqual([
      [false, null],
      [false, null],
      [false, null],
      [true, true],
      [false, true],
    ]);
  });

  // status calls an arrived parcel unpaid unless its freight is known paid: both wordings must be true.
  test("in status an arrived parcel is ready for pick-up when nothing is owed, and unpaid when the account owes", () => {
    const kinds = (settled: boolean) =>
      parcelItems([u2gView(parcel({ stage: "arrived" }), FLIGHTS, settled)], new Map(), Date.now(), STAGE_AGE_DAYS).map((i) => i.kind);
    expect([kinds(true), kinds(false)]).toEqual([["pick-up"], ["pay-freight"]]);
  });

  test("no stored total is not declared; a total in money without a rate is declared, with no value", () => {
    expect(u2gView(parcel({ priced: false, declared: null }))).toMatchObject({ notDeclared: true, declared: null, currency: "USD" });
    expect(u2gView(parcel({ declared: null, currency: null, origin: "TURKEY" }))).toMatchObject({
      notDeclared: false,
      declared: null,
      currency: "USD",
      origin: "TURKEY",
    });
  });
});

describe("the profile's table", () => {
  const profile = (table: string) =>
    parseProfile(
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\n${table}\n`,
      "/x",
    );

  test("name, login and room codes; the API's address by default", () => {
    const p = profile('name = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]');
    expect(u2gOpener.client(p)?.settings).toEqual({
      name: "USA2Georgia",
      roomCodes: ["UG0000"],
      login: "Test/U2G",
      api: "https://core.usa2georgia.com/api/client/v1/",
    });
    expect(p.forwarders).toEqual([{ id: "usa2georgia", name: "USA2Georgia", roomCodes: ["UG0000"] }]);
  });

  test("the login is required; the address is https, or loopback; another key is refused", () => {
    expect(() => profile('name = "USA2Georgia"\nroom_codes = ["UG0000"]')).toThrow(/forwarders\.usa2georgia\.login is missing/);
    expect(() => profile('name = "USA2Georgia"\nlogin = "Test/U2G"\napi = "http://core.usa2georgia.com"')).toThrow(
      /forwarders\.usa2georgia\.api must be https/,
    );
    expect(u2gOpener.client(profile('name = "USA2Georgia"\nlogin = "Test/U2G"\napi = "http://127.0.0.1:9"'))?.settings.api).toBe(
      "http://127.0.0.1:9/",
    );
    expect(() => profile('name = "USA2Georgia"\nlogin = "Test/U2G"\nhanded_over = [1]')).toThrow(/unknown key "handed_over"/);
  });
});

describe("the source", () => {
  const client = (parcels: U2gParcel[], calls: string[] = []) =>
    ({
      parcels: async () => parcels,
      flights: async () => {
        calls.push("flights");
        return new Map([["H0000001", { left: "2026-11-18", eta: null }]]);
      },
      owes: async () => {
        calls.push("owes");
        return false;
      },
      roomCode: async () => "UG0000",
    }) as unknown as Usa2Georgia;
  const parcel = (over: Partial<U2gParcel>): U2gParcel => ({
    id: 20000001,
    stage: "transit",
    track: null,
    shop: null,
    priced: true,
    declared: 3900,
    currency: "USD",
    origin: "DELAWARE",
    flight: "H0000001",
    ...over,
  });

  test("its line is the law's 300 GEL at NBG's rates; its room code is its secret; its list drops old parcels", async () => {
    const source = u2gSource(client([parcel({})]), async () => ({ USD: 2.7 }));
    expect(await source.line()).toEqual({ limitGel: 300, rates: { USD: 2.7 } });
    expect((await source.parcels()).map((v) => [v.forwarder, v.id, v.since])).toEqual([["usa2georgia", 20000001, "2026-11-18"]]);
    expect([await source.secrets(), source.keepsDelivered]).toEqual([["UG0000"], false]);
  });

  test("the flights are asked for only when a parcel is on one", async () => {
    const asked = async (parcels: U2gParcel[]) => {
      const calls: string[] = [];
      await u2gSource(client(parcels, calls)).parcels();
      return calls.sort().join(" ");
    };
    expect([
      await asked([parcel({})]),
      await asked([parcel({ stage: "arrived" })]),
      await asked([parcel({ stage: "delivered" }), parcel({ stage: "expected", flight: null })]),
      await asked([]),
    ]).toEqual(["flights", "flights owes", "", ""]);
  });

  test("its landings are its landed flights', from the one read of the flight list its parcels made", async () => {
    const landing = { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-11-30", after: -2, stated: true } as const;
    const calls: string[] = [];
    const source = u2gSource({
      ...client([parcel({})]),
      flights: async () => {
        calls.push("flights");
        return new Map([
          ["H0000001", { left: "2026-11-18", eta: "2026-12-02" }],
          ["H0000000", { left: "2026-11-16", eta: null, landing }],
        ]);
      },
    } as unknown as Usa2Georgia);
    await source.parcels();
    expect(await source.landings!()).toEqual([landing]);
    expect(calls).toEqual(["flights"]);
  });

  test("an arrived parcel's freight is paid when the account owes nothing", async () => {
    const paid = async (owes: boolean) =>
      (await u2gSource({ ...client([parcel({ stage: "arrived" })]), owes: async () => owes } as unknown as Usa2Georgia).parcels())[0]!
        .freightPaid;
    expect([await paid(false), await paid(true)]).toEqual([true, null]);
  });

  // Left out of this list, a forwarder vanishes from status, the dashboard and any add-on without a word.
  test("the profile's table makes it a source, after the others", () => {
    const tables =
      '[forwarders.camex]\nname = "Camex"\nlogin = "Test/C"\nroom_codes = ["CX0000"]\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]\n';
    expect(
      sourcesFor(
        parseProfile(`[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n${tables}`, "/x"),
      ).map((s) => s.forwarder),
    ).toEqual(["camex", "usa2georgia"]);
  });
});

const shipments = (from: number, n: number, hawb = (i: number) => `H${String(i).padStart(7, "0")}`): FakeShipment[] =>
  Array.from({ length: n }, (_, i) => ({ hawb: hawb(from + i), packages: [{ packageId: 20000000 + from + i }] }));

describe("the client", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  // The password manager on the sealed PATH answers the login and the password; `password` is
  // what it gives, right or wrong.
  async function withClient(state: FakeU2g, call = "parcels", password = PASSWORD) {
    const fake = startFakeU2g(state);
    stop = fake.stop;
    const home = tempDir();
    fakeBin(home, "pass-cli", `echo '${passItem({ email: USER, password: password, urls: ["https://usa2georgia.com/"] })}'`);
    const settings = JSON.stringify({ name: "USA2Georgia", roomCodes: ["UG0000"], login: "Test/U2G", api: fake.url });
    const r = await runScript(
      "-e",
      [
        `import { Usa2Georgia } from "./scripts/forwarders/usa2georgia/usa2georgia-client.ts";
       import { ParcelError } from "./scripts/core/errors.ts";
       const ug = new Usa2Georgia(${settings}, { manager: "proton-pass", token: null });
       try {
         const got = await ug.${call}();
         console.log(JSON.stringify(got instanceof Map ? { map: [...got] } : Array.isArray(got) ? { ids: got.map((p) => [p.id, p.stage]) } : { got }));
       } catch (e) {
         console.log(JSON.stringify({ error: e.message, parcelError: e instanceof ParcelError }));
       }`,
      ],
      { HOME: home, PATH: `${home}:/bin:/usr/bin` },
    );
    return {
      ...(JSON.parse(r.out) as {
        ids?: [number, string][];
        map?: [string, unknown][];
        got?: unknown;
        error?: string;
        parcelError?: boolean;
      }),
      err: r.err,
      requests: fake.requests,
    };
  }

  test("every list in a parcel's order, after one sign-in; nothing but the sign-in is not a GET", async () => {
    const r = await withClient(
      site({
        awaiting: [{ packageId: 20000001 }],
        warehouse: [{ packageId: 20000002 }],
        inTransit: [{ hawb: "H0000001", packages: [{ packageId: 20000003 }, { packageId: 20000004 }] }],
        arrived: [{ hawb: "H0000002", packages: [{ packageId: 20000005 }] }],
        received: [{ hawb: "H0000003", packages: [{ packageId: 20000006 }] }],
      }),
    );
    expect(r.ids).toEqual([
      [20000001, "expected"],
      [20000002, "warehouse"],
      [20000003, "transit"],
      [20000004, "transit"],
      [20000005, "arrived"],
      [20000006, "delivered"],
    ]);
    expect(r.requests.map((q) => `${q.method} ${q.path}`)).toEqual([
      "POST auth/login",
      ...["awaiting", "warehouse", "in-transit", "arrived", "received"].map((l) => `GET packages/${l}?offset=0&limit=100`),
    ]);
  });

  test("a list longer than a page is read to its end, by the list's own unit", async () => {
    const rows: FakeRow[] = Array.from({ length: 205 }, (_, i) => ({ packageId: 20000001 + i }));
    // Two parcels to a flight: the offset counts flights, not parcels.
    const flights = shipments(1001, 101).map((s) => ({ ...s, packages: [...s.packages, { packageId: s.packages[0]!.packageId + 1000 }] }));
    const r = await withClient(site({ awaiting: rows, inTransit: flights }));
    expect(r.ids!.length).toBe(407);
    expect(r.requests.map((q) => q.path).filter((p) => /awaiting|in-transit/.test(p))).toEqual([
      "packages/awaiting?offset=0&limit=100",
      "packages/awaiting?offset=100&limit=100",
      "packages/awaiting?offset=200&limit=100",
      "packages/in-transit?offset=0&limit=100",
      "packages/in-transit?offset=100&limit=100",
    ]);
  });

  test("the received list is read only as far as its first page", async () => {
    const r = await withClient(site({ received: shipments(1, 250) }));
    expect(r.ids!.length).toBe(100);
    expect(r.requests.filter((q) => q.path.includes("received")).length).toBe(1);
  });

  test("a list that states another count than was read is refused; the received list's count is not held to its page", async () => {
    const r = await withClient(site({ awaiting: [{ packageId: 20000001 }], miscount: 1 }));
    expect(r).toMatchObject({
      error:
        "USA2Georgia's awaiting list says 2 parcels, 1 were read: run it again; if it repeats, its API changed and this version of Amanati cannot read it",
      parcelError: true,
    });
    const short = await withClient(site({ inTransit: [{ hawb: "H0000001", packages: [{ packageId: 20000001 }] }], miscount: -1 }));
    expect(short.error).toBe(
      "USA2Georgia's awaiting list says -1 parcels, 0 were read: run it again; if it repeats, its API changed and this version of Amanati cannot read it",
    );
  });

  test("a refused sign-in names the login item and what the site said, and reads nothing", async () => {
    const r = await withClient(site(), "parcels", "wrong-0000");
    expect(r).toMatchObject({
      error: "USA2Georgia refused the sign-in (HTTP 401 Invalid email or password): check the login item Test/U2G",
      parcelError: true,
    });
    expect(r.requests.length).toBe(1);
    expect(JSON.stringify(r) + r.err).not.toContain("wrong-0000");
  });

  test("a session ended midway, and an answer that is not a success, stop the run with what was asked", async () => {
    expect((await withClient(site({ endSessionAt: "packages/warehouse" }))).error).toBe(
      "USA2Georgia ended the session before packages/warehouse: run it again",
    );
    expect((await withClient(site({ fail: "packages/arrived" }))).error).toBe("USA2Georgia's packages/arrived: HTTP 500 Internal error");
  });

  test("a sign-in the site could not answer is not a refused password", async () => {
    expect((await withClient(site({ down: true }))).error).toBe("USA2Georgia's sign-in: HTTP 503");
    expect((await withClient(site({ token: "" }))).error).toBe("USA2Georgia's sign-in: HTTP 200");
  });

  // A client already signed in, in this process: what the lists do between two reads is the test's.
  const signedIn = (url: string, timeoutMs?: number): Client => {
    const ug = new Client(
      { name: "USA2Georgia", roomCodes: ["UG0000"], login: "Test/U2G", api: url },
      { manager: "proton-pass", token: null },
      timeoutMs,
    );
    (ug as unknown as { token: string }).token = TOKEN;
    return ug;
  };
  const failure = (ug: Client) =>
    ug.parcels().then(
      () => "read",
      (e: Error) => e.message,
    );

  test("a list that changes between its pages is refused: a parcel that left would hide another", async () => {
    const rows: FakeRow[] = Array.from({ length: 101 }, (_, i) => ({ packageId: 20000001 + i }));
    let fake!: ReturnType<typeof startFakeU2g>;
    const reads = () => fake.requests.filter((r) => r.path.startsWith("packages/awaiting")).length;
    fake = startFakeU2g({
      email: USER,
      password: PASSWORD,
      get awaiting() {
        return reads() <= 1 ? rows : rows.slice(1);
      },
    } as FakeU2g);
    stop = fake.stop;
    expect(await failure(signedIn(fake.url))).toBe(
      "USA2Georgia's awaiting list changed while it was read (101 parcels, then 100): run it again",
    );
  });

  test("a parcel in two lists, moved on between their reads, is refused", async () => {
    const fake = startFakeU2g(site({ awaiting: [{ packageId: 20000001 }], warehouse: [{ packageId: 20000001 }] }));
    stop = fake.stop;
    expect(await failure(signedIn(fake.url))).toBe(
      "USA2Georgia's lists changed while they were read (parcel 20000001 is in two): run it again",
    );
  });

  test("an answer whose body never ends is said to be late; a redirect is an answer, never followed", async () => {
    const stalled = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () =>
        new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode('{"success":')) }), {
          headers: { "Content-Type": "application/json" },
        }),
    });
    const elsewhere = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => new Response("", { status: 307, headers: { Location: `http://127.0.0.1:${stalled.port}/` } }),
    });
    stop = () => {
      stalled.stop(true);
      elsewhere.stop(true);
    };
    expect(await failure(signedIn(`http://127.0.0.1:${stalled.port}/`, 200))).toBe(
      "USA2Georgia did not answer packages/awaiting within 0.2 s",
    );
    expect(await failure(signedIn(`http://127.0.0.1:${elsewhere.port}/`, 200))).toBe("USA2Georgia's packages/awaiting: HTTP 307");
  });

  test("the invoice's upload waits longer than any other request: the site's AI reads it first", async () => {
    const slow = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async () => {
        await Bun.sleep(400);
        return Response.json({ success: true, data: {} });
      },
    });
    stop = () => slow.stop(true);
    const ug = signedIn(`http://127.0.0.1:${slow.port}/`, 100);
    expect(await ug.uploadInvoice(20000001, new Uint8Array([1]), "pdf")).toBeNull();
    expect(
      await ug.declare(20000001, { shipper: 108, shipperName: "books.example", country: "DELAWARE", items: [] }).then(
        () => "stored",
        (e: Error) => e.message,
      ),
    ).toBe("USA2Georgia did not answer packages/20000001/declare within 0.1 s: the declaration may or may not have been stored");
  });

  test("an answer that is not JSON, and a success said with another status, stop the run", async () => {
    const page = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("<html>Bad Gateway</html>", { status: 502 }) });
    const odd = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ success: true, data: { packages: [], packageCount: 0 } }, { status: 203 }),
    });
    stop = () => {
      page.stop(true);
      odd.stop(true);
    };
    expect(await failure(signedIn(`http://127.0.0.1:${page.port}/`))).toBe("USA2Georgia's packages/awaiting: HTTP 502");
    expect(await failure(signedIn(`http://127.0.0.1:${odd.port}/`))).toBe("USA2Georgia's packages/awaiting: HTTP 203");
  });

  test("what the account owes", async () => {
    expect([(await withClient(site(), "owes")).got, (await withClient(site({ payable: "10.88" }), "owes")).got]).toEqual([false, true]);
    expect((await withClient(site({ payable: "soon" }), "owes")).error).toBe("USA2Georgia's balance did not say what is owed");
  });

  test("the flights' days and the account's room code", async () => {
    expect(
      (
        await withClient(
          site({ flights: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments: "Expected Arrival: December 2, 2026. " }] }),
          "flights",
        )
      ).map,
    ).toEqual([["H0000001", { left: "2026-11-18", eta: "2026-12-02" }]]);
    const landed = {
      hawb: "H0000002",
      hawbDate: "November 16, 2026",
      comments: "Arrived 2 Day Earlier. Delivery of Parcels Will Start from November 28, 2026, at 4:00 PM.",
      country: "GREECE",
    };
    expect((await withClient(site({ flights: [landed] }), "flights")).map).toEqual([
      [
        "H0000002",
        {
          left: "2026-11-16",
          eta: null,
          landing: { forwarder: "usa2georgia", origin: "GREECE", of: "flight", day: "2026-11-28", after: -2, stated: true },
        },
      ],
    ]);
    expect((await withClient(site({ suite: " UG0000 " }), "roomCode")).got).toBe("UG0000");
    expect((await withClient(site({ suite: " " }), "roomCode")).error).toBe("USA2Georgia's account data has no room code");
  });
});

describe("the command", () => {
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
  });

  const SITE = site({
    awaiting: [{ packageId: 20000001, tracking: "TBA000000000001", shipperName: "games.example", price: null }],
    inTransit: [
      {
        hawb: "H0000001",
        packages: [
          { packageId: 20000002, tracking: "tba000000000002", price: "46.98" },
          { packageId: 20000003, tracking: "TBA000000000003", price: "30000", country: "TURKEY" },
        ],
      },
    ],
    arrived: [{ hawb: "H0000009", packages: [{ packageId: 20000004, tracking: "TBA000000000004", price: "9.5", country: "GREECE" }] }],
    received: [{ hawb: "H0000000", packages: [{ packageId: 20000005, tracking: "TBA000000000005", shipperName: "old.example" }] }],
    flights: [{ hawb: "H0000001", hawbDate: "November 18, 2026", comments: "Expected Arrival: December 2, 2026. " }],
  });

  function setup(ledger: object[] = []) {
    const fake = startFakeU2g(SITE);
    stop = fake.stop;
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `echo '${passItem({ email: USER, password: PASSWORD, urls: ["https://usa2georgia.com/"] })}'`);
    writeFileSync(
      join(dir, "profile.toml"),
      `[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]\napi = "${fake.url}"\n`,
    );
    const env = { PATH: `${dir}:/bin:/usr/bin`, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
    if (ledger.length) {
      writeFileSync(ledgerFile(dir), `${ledger.map((e) => JSON.stringify(e)).join("\n")}\n`);
    }

    const entry = (body: object) => {
      writeFileSync(join(dir, "entry.json"), JSON.stringify(body));
      return join(dir, "entry.json");
    };
    return { dir, fake, entry, run: (args: string[]) => runScript("usa2georgia.ts", args, env) };
  }

  const LINES = [{ key: "books.example #A-0001 /1", title: "A book", qty: 1, paid: 46.98 }];

  test("list: parcels on their way, each with its stage, value, warehouse, flight and its day; --all adds the latest received", async () => {
    const s = setup();
    expect((await s.run(["list"])).out.trim().split("\n")).toEqual([
      "4 parcels on their way",
      "20000001  expected  TBA000000000001  games.example  -  DELAWARE  -  NOT DECLARED",
      "20000002  transit  tba000000000002  books.example  $46.98  DELAWARE  H0000001 (2026-11-18, due 2026-12-02)",
      "20000003  transit  TBA000000000003  books.example  -  TURKEY  H0000001 (2026-11-18, due 2026-12-02)",
      "20000004  arrived  TBA000000000004  books.example  €9.50  GREECE  H0000009",
    ]);
    const all = (await s.run(["list", "--all"])).out.trim().split("\n");
    expect([all[0], all.at(-1)]).toEqual(["5 parcels", "20000005  delivered  TBA000000000005  old.example  $39.00  DELAWARE  H0000000"]);
  });

  test("ledger-add previews the entry with the site's track code, currency and total, and appends only with --yes", async () => {
    const s = setup();
    const path = s.entry({ parcel: 20000002, lines: LINES });
    const preview = await s.run(["ledger-add", path]);
    expect(preview.out).toContain('"forwarder": "usa2georgia"');
    expect(preview.out).toContain("not appended: run again with --yes once the entry is right");
    expect(() => readFileSync(ledgerFile(s.dir), "utf8")).toThrow();
    const done = await s.run(["ledger-add", path, "--yes"]);
    expect(done.code).toBe(0);
    const stored = JSON.parse(readFileSync(ledgerFile(s.dir), "utf8").trim());
    // A backfill keeps its milliseconds, as the ledger has held each since its first.
    expect(stored.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(stored).toMatchObject({
      forwarder: "usa2georgia",
      parcel: 20000002,
      event: "backfill",
      trackCode: "TBA000000000002",
      currency: "USD",
      declared: 4698,
      lines: [{ key: "books.example #A-0001 /1", title: "A book", qty: 1, paid: 4698, declared: null }],
    });
  });

  test("ledger-add refuses a parcel the lists do not show, one not declared, one in money without a rate, and a line another parcel holds", async () => {
    const s = setup([
      {
        at: "2026-01-01T00:00:00Z",
        forwarder: "boxette",
        parcel: 10000001,
        event: "create",
        trackCode: "TBA000000000009",
        currency: "USD",
        declared: 1000,
        lines: [{ key: "books.example #A-0002 /1", title: "Held", qty: 1, paid: 10, declared: null }],
      },
    ]);
    const refused = async (body: object) => (await s.run(["ledger-add", s.entry(body), "--yes"])).err.trim();
    expect(await refused({ parcel: 20000009, lines: LINES })).toBe(
      "usa2georgia: no parcel 20000009 in this account's lists (of the received, only the latest are read)",
    );
    expect(await refused({ parcel: 20000001, lines: LINES })).toBe(
      "usa2georgia: parcel 20000001 is not declared at USA2Georgia: declare it there first",
    );
    expect(await refused({ parcel: 20000003, lines: LINES })).toBe(
      "usa2georgia: parcel 20000003 is declared in a currency this skill holds no rate for (its warehouse is TURKEY)",
    );
    expect(await refused({ parcel: 20000002, lines: [{ ...LINES[0], key: "books.example #A-0002 /1" }] })).toBe(
      "usa2georgia: books.example #A-0002 /1 is already in the ledger on boxette:10000001: one order line is in one parcel",
    );
    expect(readFileSync(ledgerFile(s.dir), "utf8").trim().split("\n").length).toBe(1);
  });

  test("a malformed entry stops before the sign-in", async () => {
    const s = setup();
    const r = await s.run(["ledger-add", join(s.dir, "missing.json")]);
    expect(r.err).toContain("cannot read");
    expect((await s.run(["ledger-add", s.entry([{ parcel: 20000002 }])])).err.trim()).toMatch(/entry\.json is not a JSON object$/);
    expect(s.fake.requests).toEqual([]);
  });
});
