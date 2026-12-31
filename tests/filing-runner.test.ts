// The filing runner (filing.ts, runFiling): the flow every forwarder's create and update share, run
// here over a forwarder that is only its port (tests/fake-forwarder.ts), so each rule of the flow
// is held apart from any site: what is asked of the port and in which order, that a dry run sends
// and records nothing, that the ledger holds the entry before the forwarder's own last steps, and
// what a refusal leaves behind.

import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ledgerFile, runScript, SCRIPTS, tempDir, type Ran } from "./harness.ts";

const PROFILE = '[secrets]\nmanager = "proton-pass"\n\n[forwarders.parcelo]\nname = "Parcelo"\nroom_codes = ["PQ0000"]\n';
const SPEC = {
  shipTo: ["A Reader", "1 Depot Rd PQ0000", "Wilmington, DE"],
  invoice: null,
  trackCode: null,
  orders: [
    {
      shop: "shop.example",
      orderId: "O-1",
      currency: "USD",
      lines: [{ title: "item 1", qty: 1, price: 25, categoryId: 1 }],
      discount: 0,
      tax: 0,
      shipping: 0,
      total: 25,
    },
  ],
};
const WARNINGS = "parcelo: warning: a warning of the plan's\nparcelo: warning: a warning of the guard's\n";
const NOTHING_SENT = "nothing sent: on the user's yes, run it again with --yes";

const said = (out: string, by: string): string[] =>
  out
    .split("\n")
    .filter((l) => l.startsWith(by))
    .map((l) => l.slice(by.length));

type Run = Ran & { calls: string[]; addon: string[]; ledger: Record<string, unknown>[] };

async function file(args: string[], fault = "none", profile = PROFILE, env: Record<string, string> = {}, before = ""): Promise<Run> {
  const home = tempDir();
  writeFileSync(join(home, "profile.toml"), profile);
  writeFileSync(join(home, "spec.json"), JSON.stringify(SPEC));
  const ledger = ledgerFile(home);
  if (before) {
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, before);
  }

  const positional = args.filter((a) => a !== "--yes");
  const r = await runScript(
    relative(SCRIPTS, join(import.meta.dir, "fake-forwarder.ts")),
    [...positional, join(home, "spec.json"), ...(args.includes("--yes") ? ["--yes"] : [])],
    { PATH: "/bin:/usr/bin", HOME: home, AMANATI_PROFILE: join(home, "profile.toml"), FAKE_FAULT: fault, ...env },
  );
  const lines = existsSync(ledger) ? readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean) : [];

  return {
    ...r,
    calls: said(r.out, "port: "),
    addon: said(r.out, "addon: "),
    ledger: lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe("a dry run", () => {
  test("asks the port for its facts, its plan, its guard and its preview, in that order, and ends on the line that says nothing was sent", async () => {
    const r = await file(["create"]);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(["facts create null", "plan", "guard", "preview"]);
    expect(r.out.trimEnd().split("\n").at(-1)).toBe(NOTHING_SENT);
    expect(r.ledger).toEqual([]);
  });

  test("leaves the plan's warnings and the guard's to the preview, which says them in their place", async () => {
    expect((await file(["create"])).err).toBe(WARNINGS);
  });

  test("of an update names the parcel", async () => {
    expect((await file(["update", "9"])).calls[0]).toBe("facts update 9");
  });
});

// D17, ruled 14-12-2026: a new profile's rulings are taken unasked, so a dry run says them.
describe("a dry run's rulings at their defaults", () => {
  const DECLARED = (shipping: boolean, giftCards: boolean): string =>
    `${PROFILE}\n[declare]\nshipping = ${shipping}\ngift_cards = ${giftCards}\n`;
  const HEADER = "Set for you, until you rule otherwise:";
  // What the runner prints between the guard and the preview.
  const opening = (r: Run): string[] => {
    const lines = r.out.split("\n");
    return lines.slice(lines.indexOf("port: guard") + 1, lines.indexOf("port: preview"));
  };

  test("while the forwarder has no order on record, open it: each ruling, the declaration's and the forwarder's own, with the command that changes it", async () => {
    const r = await file(["create"], "none", DECLARED(false, false), { FAKE_INSURED: "true" });
    expect(r.code).toBe(0);
    expect(opening(r)).toEqual([
      HEADER,
      "  postage is left out of a declaration — `setup.ts set declare.shipping true`",
      "  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`",
      "  every parcel is insured — `setup.ts set forwarders.parcelo.insured false`",
    ]);
  });

  test("name only those still at their defaults, and nothing once none is", async () => {
    const one = await file(["create"], "none", DECLARED(true, false), { FAKE_INSURED: "false" });
    expect(opening(one)).toEqual([
      HEADER,
      "  what a gift card or store credit paid is left out of a declaration — `setup.ts set declare.gift_cards true`",
    ]);
    expect(opening(await file(["create"], "none", DECLARED(true, true), { FAKE_INSURED: "false" }))).toEqual([]);
    expect(opening(await file(["create"]))).toEqual([]);
  });

  test("are not said once the forwarder has an order on record, while another forwarder's order leaves them said", async () => {
    const entry = (forwarder: string): string =>
      `${JSON.stringify({ at: "2026-12-01T10:00:00.000Z", forwarder, parcel: 3, event: "create", trackCode: null, currency: "USD", declared: 100, lines: [] })}\n`;
    const own = await file(["create"], "none", DECLARED(false, false), { FAKE_INSURED: "true" }, entry("parcelo"));
    expect(opening(own)).toEqual([]);
    const other = await file(["create"], "none", DECLARED(false, false), { FAKE_INSURED: "true" }, entry("elsewhere"));
    expect(opening(other)[0]).toBe(HEADER);
  });

  // Ruled 22-12-2026: a forwarder's parcels from before setup are left out unasked, so the dry run says so.
  test("say the parcels setup left out of the to-dos, with the command that records one; another forwarder's, or another reason, are not counted", async () => {
    const left = (forwarder: string, parcel: number, reason = "filed before setup"): string =>
      `${JSON.stringify({ at: "2026-12-01T10:00:00.000Z", event: "not-filed", forwarder, parcel, reason })}\n`;
    const two = await file(["create"], "none", DECLARED(true, true), { FAKE_INSURED: "false" }, left("parcelo", 4) + left("parcelo", 5));
    expect(opening(two)).toEqual([
      HEADER,
      "  2 parcels at Parcelo from before setup are left out of your to-dos — `parcelo.ts ledger-add entry.json` records one",
    ]);

    const one = await file(
      ["create"],
      "none",
      DECLARED(true, true),
      { FAKE_INSURED: "false" },
      left("parcelo", 4) + left("elsewhere", 5) + left("parcelo", 6, "another order"),
    );
    expect(opening(one)).toEqual([
      HEADER,
      "  a parcel at Parcelo from before setup is left out of your to-dos — `parcelo.ts ledger-add entry.json` records it",
    ]);
  });
});

describe("a filing", () => {
  test("warns, sends once, and records the entry before the forwarder's own last steps", async () => {
    const r = await file(["create", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(["facts create null", "plan", "guard", "send", "filed, with 1 in the ledger"]);
    expect(r.err).toBe(WARNINGS);
    expect(r.out).not.toContain(NOTHING_SENT);
    expect(r.ledger).toHaveLength(1);
    expect(r.ledger[0]).toMatchObject({ forwarder: "parcelo", parcel: 7, event: "create", declared: 2500, currency: "USD" });
    // Stamped to the second, as a filing's entry always was.
    expect(r.ledger[0]!.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  test("of an update records it under the parcel's own id", async () => {
    const r = await file(["update", "9", "--yes"]);
    expect(r.ledger.map((e) => [e.parcel, e.event])).toEqual([[9, "update"]]);
  });

  test("whose parcel got no id records nothing, prints the entry for ledger-add, and still runs the forwarder's last steps", async () => {
    const r = await file(["create", "--yes"], "no-id");
    expect(r.code).toBe(0);
    expect(r.calls.at(-1)).toBe("filed, with 0 in the ledger");
    expect(r.ledger).toEqual([]);
    expect(r.err).toContain("parcelo: warning: the new parcel's id is unknown");
    expect(r.err).toContain("`list` shows");
    expect(r.err).toContain('{"parcel":null,"lines":[{"key":"shop.example #O-1 /1"');
  });

  test("the send refused: nothing is recorded, and the forwarder's last steps never run", async () => {
    const r = await file(["create", "--yes"], "send-fails");
    expect(r.code).toBe(1);
    expect(r.calls).toEqual(["facts create null", "plan", "guard", "send"]);
    expect(r.err).toContain("parcelo: the site refused the declaration");
    expect(r.ledger).toEqual([]);
  });
});

describe("a refusal", () => {
  test("by the guard stops before the preview and before anything is sent", async () => {
    for (const args of [["create"], ["create", "--yes"]]) {
      const r = await file(args, "held");
      expect(r.code).toBe(1);
      expect(r.calls).toEqual(["facts create null", "plan", "guard"]);
      expect(r.ledger).toEqual([]);
    }
  });

  test("by the address gate is recorded once for a create, dry or not, so status stops raising the order; never for an update", async () => {
    for (const args of [["create"], ["create", "--yes"]]) {
      const r = await file(args, "not-filed");
      expect(r.code).toBe(1);
      expect(r.calls).toEqual(["facts create null", "plan"]);
      expect(r.ledger).toHaveLength(1);
      expect(r.ledger[0]).toMatchObject({ event: "not-filed", order: "shop.example #O-1", reason: "ships to Elsewhere" });
      expect(r.err).toContain("parcelo: recorded shop.example #O-1 as not filed (ships to Elsewhere)");
    }

    expect((await file(["update", "9"], "not-filed")).ledger).toEqual([]);
  });
});

describe("an add-on's part", () => {
  test("of a dry run comes after the preview: a create's parcel under the number of one not filed yet, as it will be listed; an update's as it is", async () => {
    const create = await file(["create"]);
    expect(create.addon).toEqual(["preview create 0, as expected 0"]);
    expect(create.out.trimEnd().split("\n").slice(-3)).toEqual(["port: preview", "addon: preview create 0, as expected 0", NOTHING_SENT]);
    expect((await file(["update", "9"])).addon).toEqual(["preview update 9, as listed"]);
  });

  test("of a filing comes last, with the parcel's id: as its forwarder lists it, or as it will be listed while the list does not show it", async () => {
    const shown = await file(["create", "--yes"]);
    expect(shown.addon).toEqual(["filed create 7, as listed"]);
    expect(shown.out.trimEnd().split("\n").at(-1)).toBe("addon: filed create 7, as listed");
    expect((await file(["create", "--yes"], "unlisted")).addon).toEqual(["filed create 7, as expected 7"]);
    expect((await file(["update", "9", "--yes"])).addon).toEqual(["filed update 9, as listed"]);
  });

  test("of a filing whose parcel got no id is told so, and given no entry", async () => {
    expect((await file(["create", "--yes"], "no-id")).addon).toEqual(["unnumbered"]);
  });

  test("is not asked for when the guard, the gate or the send refuses", async () => {
    for (const fault of ["held", "not-filed", "send-fails"]) {
      expect((await file(["create", "--yes"], fault)).addon).toEqual([]);
    }
  });
});
