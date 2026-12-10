// The filing runner (filing.ts, runFiling): the flow every forwarder's create and update share, run
// here over a forwarder that is only its port (tests/fake-forwarder.ts), so each rule of the flow
// is held apart from any site: what is asked of the port and in which order, that a dry run sends
// and records nothing, that the ledger holds the entry before the forwarder's own last steps, and
// what a refusal leaves behind.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ledgerFile, runScript, tempDir, type Ran } from "./harness.ts";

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
const NOTHING_SENT = "nothing sent: on the user's yes, run it again with --yes";

const said = (out: string, by: string): string[] =>
  out
    .split("\n")
    .filter((l) => l.startsWith(by))
    .map((l) => l.slice(by.length));

type Run = Ran & { calls: string[]; addon: string[]; ledger: Record<string, unknown>[] };

async function file(args: string[], fault = "none"): Promise<Run> {
  const home = tempDir();
  writeFileSync(join(home, "profile.toml"), PROFILE);
  writeFileSync(join(home, "spec.json"), JSON.stringify(SPEC));
  const ledger = ledgerFile(home);
  const positional = args.filter((a) => a !== "--yes");
  const r = await runScript(
    join("..", "tests", "fake-forwarder.ts"),
    [...positional, join(home, "spec.json"), ...(args.includes("--yes") ? ["--yes"] : [])],
    { PATH: "/bin:/usr/bin", HOME: home, AMANATI_PROFILE: join(home, "profile.toml"), FAKE_FAULT: fault },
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

  test("leaves the plan's warnings to the preview, which says them in their place", async () => {
    expect((await file(["create"])).err).toBe("");
  });

  test("of an update names the parcel", async () => {
    expect((await file(["update", "9"])).calls[0]).toBe("facts update 9");
  });
});

describe("a filing", () => {
  test("warns, sends once, and records the entry before the forwarder's own last steps", async () => {
    const r = await file(["create", "--yes"]);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual(["facts create null", "plan", "guard", "send", "filed, with 1 in the ledger"]);
    expect(r.err).toBe("parcelo: warning: a warning of the plan's\n");
    expect(r.out).not.toContain(NOTHING_SENT);
    expect(r.ledger).toHaveLength(1);
    expect(r.ledger[0]).toMatchObject({ forwarder: "parcelo", parcel: 7, event: "create", declared: 2500, currency: "USD" });
    // Stamped to the second, as a filing's entry always was.
    expect(r.ledger[0].at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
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
