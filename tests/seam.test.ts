// The seam an add-on attaches at (scripts/addon/addon.ts), with a made-up add-on: how one is found, the
// profile keys it owns, its source of status items, its stored part, and its rows on the dashboard.
// The add-on's own tests, beside its skill, run every command through the real one.

import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addonsIn } from "../plugin/skills/amanati/scripts/addon/addon-files.ts";
import { buildDashboard, mergeExtras, NO_EXTRAS, type Extras } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { parseProfile, type ProfilePart } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { readState } from "../plugin/skills/amanati/scripts/core/state.ts";
import { DASHBOARD, MAIL, rank, storedItems, type Source } from "../plugin/skills/amanati/scripts/core/status-items.ts";
import { tempDir } from "./harness.ts";

describe("finding add-ons", () => {
  test("each sibling folder holding a parcel-addon.ts, in folder order; any other folder is passed over", async () => {
    const skills = tempDir();
    for (const [folder, file, id] of [
      ["b-skill", "parcel-addon.ts", "b"],
      ["a-skill", "parcel-addon.ts", "a"],
      ["c-skill", "addon.ts", "c"],
    ] as const) {
      mkdirSync(join(skills, folder));
      writeFileSync(join(skills, folder, file), `export default { id: ${JSON.stringify(id)} };\n`);
    }

    expect(await addonsIn(skills)).toEqual([{ id: "a" }, { id: "b" }]);
  });
});

describe("an add-on's keys of the profile", () => {
  const TOML =
    '[secrets]\nmanager = "proton-pass"\n\n[forwarders.far]\nname = "Far"\nroom_codes = ["F1"]\n\n[notes]\nfile = "n.md"\n\n[notes.colours]\nfar = "red"\n\n[dashboard]\nurl = "https://example.test/d"\n';
  const coloured = (toml: string): string => toml.replace('room_codes = ["F1"]\n', 'room_codes = ["F1"]\ncolour = "red"\n');
  const part = (seen: unknown[]): ProfilePart => ({
    id: "notes",
    tables: ["notes"],
    byForwarder: ["notes.colours"],
    moved: { colour: "notes.colours" },
    read: (written) => {
      seen.push(written);
      return "read";
    },
  });

  test("reach it as written, only its own, beside the profile's forwarders; what it reads is kept under its id", () => {
    const seen: unknown[] = [];
    const profile = parseProfile(TOML, "/p", "/d", {}, "/c", [part(seen)]);
    expect(seen).toEqual([{ tables: { notes: { file: "n.md", colours: { far: "red" } } }, forwarders: ["far"] }]);
    expect(profile.parts).toEqual(new Map([["notes", "read"]]));
    expect(profile.forwarders).toEqual([{ id: "far", name: "Far", roomCodes: ["F1"] }]);
  });

  test("with no add-on to own them, a table and a forwarder's key are unknown keys, refused by name", () => {
    expect(() => parseProfile(TOML, "/p", "/d", {}, "/c")).toThrow(/unknown key "notes"/);
    expect(() =>
      parseProfile(coloured(TOML.replace(/\[notes\]\nfile = "n.md"\n\n\[notes.colours\]\nfar = "red"\n/, "")), "/p", "/d", {}, "/c"),
    ).toThrow(/forwarders\.far: unknown key "colour"/);
  });

  // Since 5.0.0 a forwarder's table holds the core's keys alone.
  test("a key it moved out of a forwarder's table is refused, naming where it is now", () => {
    expect(() => parseProfile(coloured(TOML), "/p", "/d", {}, "/c", [part([])])).toThrow("forwarders.far.colour is now notes.colours.far");
  });

  test("its own refusal stops the profile, as any key's does", () => {
    const strict: ProfilePart = {
      id: "notes",
      tables: ["notes"],
      byForwarder: [],
      read: () => {
        throw new Error("notes.file must end in .txt");
      },
    };
    expect(() => parseProfile(TOML, "/p", "/d", {}, "/c", [strict])).toThrow("notes.file must end in .txt");
  });
});

describe("an add-on's source of status items", () => {
  const now = Date.parse("2026-11-17T12:00:00Z");
  const NOTES: Source = {
    name: "notes",
    never: "notes never read",
    refresh: "`notes.ts read`",
    texts: (stored) => (stored as unknown as { lines: string[] }).lines,
  };
  const unfiled = (subject: string) => ({
    order: `a.com #${subject.length}`,
    from: "shop@a.com",
    fromName: "A",
    subject,
    date: "2026-11-16T10:00:00Z",
    account: "mail",
  });

  test("each stored text is an item under the source's name, ranked after a shipped order to file and before one not shipped", () => {
    const state = {
      mail: { at: "2026-11-17T11:00:00Z", unfiled: [unfiled("Preparing"), unfiled("Order shipped")] },
      notes: { at: "2026-11-17T11:00:00Z", lines: ["which month?"] },
    };
    const { items } = storedItems(state, now, undefined, [MAIL, NOTES, DASHBOARD]);
    expect(rank(items).map((i) => [i.kind, i.text])).toEqual([
      ["unfiled-mail", "shipped, not filed (mail of 16 Nov)"],
      ["notes", "which month?"],
      ["unshipped", "not shipped yet (mail of 16 Nov)"],
    ]);
  });

  test("its age is said where it stands among the sources, in its own words when never stored or over a day old", () => {
    const parts = [MAIL, NOTES, DASHBOARD];
    expect(storedItems({}, now, undefined, parts).sources).toEqual([
      "mail never searched",
      "notes never read",
      "dashboard never refreshed",
    ]);
    const old = storedItems({ notes: { at: "2026-11-15T08:00:00Z", lines: [] } }, now, undefined, parts).sources[1];
    expect(old).toBe("notes as of 15 Nov 2026, 12:00 PM, 2 days old — `notes.ts read` refreshes it");
  });

  test("a profile without it: its stored part is neither said nor raised", () => {
    const state = { notes: { at: "2026-11-17T11:00:00Z", lines: ["which month?"] } };
    expect(storedItems(state, now, undefined, [DASHBOARD])).toEqual({ items: [], sources: ["dashboard never refreshed"] });
  });
});

describe("an add-on's stored part", () => {
  const stored = (state: object) => {
    const home = tempDir();
    mkdirSync(join(home, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(home, ".cache", "amanati", "state.json"), JSON.stringify(state));
    return { HOME: home };
  };
  const lines = (v: unknown): boolean => Array.isArray((v as { lines?: unknown }).lines);

  test("is checked by the shape its add-on gives, and a part that fails it sets the whole file aside, saying so", () => {
    const env = stored({ notes: { at: "2026-11-17T11:00:00Z", lines: "one" } });
    expect(readState(env, { notes: lines }).stale).toContain("notes is not what this version writes");
    expect(readState(env, { notes: lines }).state).toEqual({});
  });

  test("is not looked at when no add-on names it", () => {
    const env = stored({ notes: 5, dashboard: { at: "2026-11-17T11:00:00Z" } });
    expect(readState(env)).toEqual({ state: { notes: 5, dashboard: { at: "2026-11-17T11:00:00Z" } } as never, stale: null });
  });
});

describe("an add-on's part of the dashboard", () => {
  const AT = "2026-11-17T12:00:00Z";
  const parcel = {
    forwarder: "far",
    id: 4,
    stage: "expected",
    shop: "store.example.org",
    track: "1Z999AA10000004321",
    declared: 2000,
    currency: "USD",
    since: null,
    splitFlights: false,
    heldAtCustoms: false,
    notDeclared: false,
    freightPaid: false,
  } as never;
  const input = (extras: Extras) => ({
    parcels: [parcel],
    forwarders: [{ id: "far", name: "Far" }],
    line: { limitGel: 300, rates: { USD: 2.5 } },
    ledger: new Map(),
    dismissed: [],
    mail: null,
    extras,
    at: AT,
  });
  const notes: Extras = {
    shops: new Map([["store.example.org", "Example"]]),
    where: new Map(),
    months: [{ month: "2026-11", imports: 50, vat: 0, freight: 5, total: 55, owed: null }],
    todo: (labelOf) => [{ kind: "answer", tier: "you", label: labelOf.get("far:4") ?? null, text: "which month?" }],
    names: new Map([["store.example.org #A1", { name: "Lamp", others: 0 }]]),
    inputs: { lines: ["Notes"], months: ["Notes"], todo: ["Notes"] },
  };

  test("its shop name labels the parcel, its months are the months, and its rows follow the forwarders' own, each in its tier", () => {
    const d = buildDashboard(input(notes));
    expect(d.parcels.rows[0]!.label).toBe("Example …4321");
    expect(d.months.rows).toEqual(notes.months);
    expect(d.todo.rows.map((r) => [r.kind, r.tier, r.label, r.text])).toEqual([
      ["answer", "you", "Far parcel 4", "which month?"],
      ["ledger-gap", "yes", "Example …4321", "no order on record"],
      ["stale", "yes", null, "Order mail has never been searched"],
    ]);
    expect(d.todo.meta[1]!.value).toBe("the forwarders' parcel lists, the ledger, the last mail search, Notes");
    expect(d.lines.meta[1]!.value).toBe("the ledger, Notes");
  });

  test("without one: the shop's host, no month, only the forwarders' rows", () => {
    const d = buildDashboard(input(NO_EXTRAS));
    expect(d.parcels.rows[0]!.label).toBe("store.example.org …4321");
    expect(d.months).toEqual({
      rows: [],
      meta: [
        { label: "Exported", value: AT },
        { label: "Inputs", value: "no add-on" },
      ],
    });
    expect(d.todo.rows.map((r) => r.kind)).toEqual(["ledger-gap", "stale"]);
  });

  test("two add-ons' parts are one: every month and row, and the first to name a shop stands", () => {
    const other: Extras = {
      ...NO_EXTRAS,
      shops: new Map([
        ["store.example.org", "Other"],
        ["b.example", "B"],
      ]),
      names: new Map([
        ["store.example.org #A1", { name: "Other", others: 1 }],
        ["b.example #B1", { name: "Mug", others: 0 }],
      ]),
      months: [{ month: "2026-12", imports: 1, vat: 0, freight: 0, total: 1, owed: null }],
      todo: () => [{ kind: "sync", tier: "yes", label: null, text: "1 change to write" }],
      inputs: { lines: [], months: ["Other"], todo: [] },
    };
    const merged = mergeExtras([notes, other]);
    expect([...merged.shops]).toEqual(
      expect.arrayContaining([
        ["store.example.org", "Example"],
        ["b.example", "B"],
      ]),
    );
    expect([...merged.names!].toSorted()).toEqual([
      ["b.example #B1", { name: "Mug", others: 0 }],
      ["store.example.org #A1", { name: "Lamp", others: 0 }],
    ]);
    // An add-on written before there were names has none.
    const { names: _, ...before } = other;
    expect([...mergeExtras([before]).names!]).toEqual([]);
    expect(merged.months.map((m) => m.month)).toEqual(["2026-11", "2026-12"]);
    expect(merged.todo(new Map(), new Map()).map((r) => r.kind)).toEqual(["answer", "sync"]);
    expect(merged.inputs.months).toEqual(["Notes", "Other"]);
    expect(mergeExtras([])).toMatchObject({ months: [], inputs: { lines: [], months: [], todo: [] } });
  });
});
