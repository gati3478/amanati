// The forwarders' registry: one array names each forwarder with a script (forwarders.ts), and what
// follows from it is derived, never listed again: the tables, each profile's sources and their
// order. A forwarder's settings are read where its client is opened and held there: the profile
// hands out none, and its own command reaches its client typed, with no cast.

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { Secrets } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { FORWARDER_TABLES, FORWARDERS } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import {
  boxetteOpener,
  camexOpener,
  type Opener,
  opener,
  OPENERS,
  sourcesFor,
  u2gOpener,
} from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import type { ParcelSource } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import type { Table } from "../plugin/skills/amanati/scripts/core/toml-check.ts";
import type { ForwarderTable } from "../plugin/skills/amanati/scripts/forwarders/forwarder-table.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const proton = await Bun.file(join(FIXTURES, "profile-proton.toml")).text();
// The other two, written in another order than the registry's.
const U2G = '\n[forwarders.usa2georgia]\nname = "USA2Georgia"\nlogin = "Test/U2G"\nroom_codes = ["UG0000"]\n';
const CAMEX = '\n[forwarders.camex]\nname = "Camex"\nlogin = "Test/Camex"\nroom_codes = ["CX0000"]\nhanded_over = [20000003]\n';
const three = parseProfile(proton + U2G + CAMEX, FIXTURES);

// A client whose every method answers that the account holds nothing: a source built on it says
// which keys its account() answers, and reaches no site. `then` stays unanswered, or an await of
// the client itself would wait for ever.
const ANY_CLIENT = new Proxy({}, { get: (_, key) => (key === "then" ? undefined : async () => ({ own: null, choices: [] })) });

// The keys an opener's table asks of the account, and those its source answers, sorted.
async function accountKeys(o: Opener): Promise<{ asked: string[]; answered: string[]; source: ParcelSource }> {
  const source = o.source(ANY_CLIENT);
  const asked = o.table.questions.filter((q) => "account" in q).map((q) => q.key);
  return { asked: asked.sort(), answered: Object.keys((await source.account?.()) ?? {}).sort(), source };
}

describe("the registry", () => {
  test("names each forwarder once, and the tables are read from it", () => {
    const ids = FORWARDERS.map((f) => f.id);
    expect(ids).toEqual(["boxette", "camex", "usa2georgia"]);
    expect(Object.keys(FORWARDER_TABLES)).toEqual(ids);
    FORWARDERS.forEach((f) => expect(FORWARDER_TABLES[f.id]).toBe(f.table));
  });

  test("every forwarder in it is opened by one opener, of its own table, and no opener is of another", () => {
    expect(OPENERS.map((o) => o.id)).toEqual(FORWARDERS.map((f) => f.id));
    OPENERS.forEach((o, i) => expect(o.table).toBe(FORWARDERS[i]!.table));
  });
});

describe("a profile's forwarders", () => {
  // Since 5.0.0 (FWD-12 of the v5 plan); before, the registry's order, whatever the profile's.
  test("give their sources in the profile's order", () => {
    expect(three.forwarders.map((f) => f.id)).toEqual(["boxette", "other", "usa2georgia", "camex"]);
    expect(sourcesFor(three).map((s) => s.forwarder)).toEqual(["boxette", "usa2georgia", "camex"]);
  });

  test("a source is opened anew each time it is asked for: no session is shared between two readers", () => {
    const [a] = sourcesFor(three);
    const [b] = sourcesFor(three);
    expect(a).not.toBe(b);
  });

  // Setup reads such an answer off the account and asks it only where the account holds none.
  test("an answer a table says the account holds is one its source gives, under a key the table requires; a table that says none has a source that gives none", async () => {
    for (const o of OPENERS) {
      const { asked, answered, source } = await accountKeys(o);
      expect({ id: o.id, answered, account: typeof source.account }).toEqual({
        id: o.id,
        answered: asked,
        account: asked.length ? "function" : "undefined",
      });
      expect(asked.filter((key) => !o.table.required.includes(key))).toEqual([]);
    }

    expect(FORWARDER_TABLES.boxette!.questions.filter((q) => "account" in q).map((q) => q.key)).toEqual(["pickup_office_id"]);
  });

  test("the profile hands out no forwarder's settings", () => {
    expect(Object.keys(three)).not.toContain("boxette");
    expect(Object.keys(three)).not.toContain("settings");
    expect(three.scripted.map((s) => ({ id: s.id, login: s.login }))).toEqual([
      { id: "boxette", login: "Test/Boxette" },
      { id: "usa2georgia", login: "Test/U2G" },
      { id: "camex", login: "Test/Camex" },
    ]);
  });

  test("each forwarder's own opener gives its client, with its settings typed", () => {
    expect(boxetteOpener.client(three)?.settings.alwaysOnServices).toEqual([113, 39, 203, 209]);
    expect(camexOpener.client(three)?.settings.handedOver).toEqual([20000003]);
    expect(u2gOpener.client(three)?.settings.api).toBe("https://core.usa2georgia.com/api/client/v1/");
    expect(camexOpener.client(parseProfile(proton, FIXTURES))).toBeUndefined();
  });
});

describe("a new forwarder", () => {
  type ParceloSettings = { name: string; roomCodes: string[]; login: string; depot: number };
  class Parcelo {
    constructor(
      readonly settings: ParceloSettings,
      readonly secrets: Secrets,
    ) {}
  }
  const PARCELO_TABLE: ForwarderTable<ParceloSettings> = {
    name: "Parcelo",
    site: "parcelo.example",
    ships: "from nowhere",
    defaults: {},
    questions: [],
    roomCode: "none",
    required: ["login", "depot"],
    optional: [],
    parse: (t: Table, _at, roomCodes, ref) => ({
      name: String(t.name),
      roomCodes,
      login: ref(t.login, "login"),
      depot: Number(t.depot),
    }),
  };
  const source = (c: Parcelo): ParcelSource => ({
    forwarder: "parcelo",
    keepsDelivered: true,
    parcels: async () => [],
    line: async () => ({ limitGel: c.settings.depot, rates: {} }),
    secrets: async () => [],
  });
  const parceloOpener = opener("parcelo", PARCELO_TABLE, (s, secrets) => new Parcelo(s, secrets), source);
  const text = `${proton}\n[forwarders.parcelo]\nname = "Parcelo"\nlogin = "Test/Parcelo"\ndepot = 7\n`;

  test("is one table and one opener: the profile reads it, sources hold it, its command gets its client", async () => {
    const p = parseProfile(
      text,
      FIXTURES,
      "/data",
      { ...FORWARDER_TABLES, parcelo: PARCELO_TABLE },
      "/cache",
      [],
      [...OPENERS, parceloOpener],
    );
    expect(sourcesFor(p).map((s) => s.forwarder)).toEqual(["boxette", "parcelo"]);
    expect((await sourcesFor(p)[1]!.line()).limitGel).toBe(7);
    expect(parceloOpener.client(p)?.settings.depot).toBe(7);
    expect(parceloOpener.client(p)?.secrets).toEqual(p.secrets);
    // Another forwarder's opener finds nothing of this one's.
    expect(camexOpener.client(p)).toBeUndefined();
  });

  test("whose table asks the account what its source does not answer is told apart, both ways", async () => {
    const asks: ForwarderTable<ParceloSettings> = {
      ...PARCELO_TABLE,
      questions: [{ key: "depot", ask: "Which depot?", account: "depot" }],
    };
    const answersOther = (c: Parcelo): ParcelSource => ({ ...source(c), account: async () => ({ office: { own: null, choices: [] } }) });
    const connect = (s: ParceloSettings, secrets: Secrets): Parcelo => new Parcelo(s, secrets);

    expect(await accountKeys(opener("parcelo", asks, connect, answersOther))).toMatchObject({ asked: ["depot"], answered: ["office"] });
    expect(await accountKeys(opener("parcelo", asks, connect, source))).toMatchObject({ asked: ["depot"], answered: [] });
    expect(await accountKeys(opener("parcelo", PARCELO_TABLE, connect, answersOther))).toMatchObject({ asked: [], answered: ["office"] });
  });

  test("an opener speaks for its own table's reading: a copy with other defaults is opened, another reading under its name only read", () => {
    let read = 0;
    const other: ForwarderTable = { ...PARCELO_TABLE, parse: () => (read += 1) };
    const p = parseProfile(text, FIXTURES, "/data", { ...FORWARDER_TABLES, parcelo: other }, "/cache", [], [...OPENERS, parceloOpener]);
    expect(read).toBe(1);
    expect(sourcesFor(p).map((s) => s.forwarder)).toEqual(["boxette"]);
    const copy = { ...PARCELO_TABLE, defaults: { depot: 7 } };
    const q = parseProfile(text, FIXTURES, "/data", { ...FORWARDER_TABLES, parcelo: copy }, "/cache", [], [...OPENERS, parceloOpener]);
    expect(sourcesFor(q).map((s) => s.forwarder)).toEqual(["boxette", "parcelo"]);
  });
});
