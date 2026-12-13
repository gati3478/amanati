// First contact: a machine with no profile, and the one command that begins one. `add forwarder`
// finds the password manager, proves it and writes [secrets] with the forwarder, so the first
// filing costs the forwarder's own questions and nothing else. On the stand-ins of
// tests/setup-world.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { install } from "../scripts/machine.ts";
import { EXPIRES, OP, TOKEN, calls, named, put, registry, stopWorlds, world, written, type World } from "./setup-world.ts";

afterEach(stopWorlds);

const ADD = ["add", "forwarder", "boxette"];
const FIRST_STOP = [
  "--login",
  "Personal/Boxette",
  "--shipping",
  "n",
  "--gift-cards",
  "n",
  "--insurance-top-up",
  "y",
  "--customs-service",
  "y",
];
const SERVICES = ["--always-on-services", "113 209"];
const OWN_SESSION = { manager: "proton-pass" };

// The flags a stop names, in the order it names them.
const lacking = (err: string): string[] => [...err.matchAll(/^--([a-z-]+)$/gm)].map((m) => m[1]);
const proofs = (w: World): string[] => calls(w).filter((c) => c.startsWith("pass-cli vault list"));

function seeded(text: string): World {
  const w = world();
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, text);
  return w;
}

describe("add forwarder, with no profile", () => {
  test("finds the one password manager installed and proves its session: its first stop names the login and every ruling, the manager and a token never, and nothing is written", async () => {
    const w = world();
    const r = await named(w, ADD, registry(w, "none"));

    expect(r.code).toBe(1);
    expect(lacking(r.err)).toEqual(["login", "shipping", "gift-cards", "insurance-top-up", "customs-service"]);
    expect(proofs(w)).toEqual(["pass-cli vault list --output json []"]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("those answers and its services then write [secrets], [declare] and its table at once, read through the user's own session", async () => {
    const w = world();
    const second = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));
    expect(lacking(second.err)).toEqual(["always-on-services"]);
    expect(existsSync(w.profile)).toBe(false);

    const r = await named(w, [...ADD, ...FIRST_STOP, ...SERVICES], registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(written(w)).toMatchObject({
      secrets: OWN_SESSION,
      declare: { shipping: false, gift_cards: false },
      forwarders: { boxette: { login: "Personal/Boxette", always_on_services: [113, 209], insurance_top_up: true, customs_service: true } },
    });
    expect(readFileSync(w.profile, "utf8").indexOf("[secrets]")).toBe(0);
    // Nothing is made at the manager for a first filing: no vault, no agent, no keyring item.
    expect(calls(w).filter((c) => /vault create|agent |security /.test(c))).toEqual([]);
  });

  test("a locked session stops it before any question, with how to unlock, and nothing is written", async () => {
    const w = world();
    put(w, "locked", "");
    const r = await named(w, [...ADD, ...FIRST_STOP, ...SERVICES], registry(w, "none"));

    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^setup: Proton Pass is locked: .*pass-cli/);
    expect(lacking(r.err)).toEqual([]);
    expect(existsSync(w.profile)).toBe(false);
    expect(w.boxette.requests).toEqual([]);
  });

  test("with both managers' programs installed, which one is asked first and alone: the login's question is the manager's own", async () => {
    const w = world({ op: OP });
    const r = await named(w, ADD, registry(w, "none"));
    expect(lacking(r.err)).toEqual(["manager"]);

    const next = await named(w, [...ADD, "--manager", "proton-pass"], registry(w, "none"));
    expect(lacking(next.err)).toEqual(["login", "shipping", "gift-cards", "insurance-top-up", "customs-service"]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("with no manager's program installed nothing is asked: the stop is the command that installs each", async () => {
    const w = world({ "pass-cli": null });
    const r = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));

    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      `setup: no password manager's program is installed: ${install("pass-cli")}, or ${install("op")}, or ${install("bw")}`,
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a forwarder it does not know is refused before the manager is looked for", async () => {
    const w = world();
    const r = await named(w, ["add", "forwarder", "nowhere"], registry(w, "none"));

    expect(r.err.trim()).toBe("setup: no forwarder nowhere: boxette");
    expect(calls(w)).toEqual([]);
  });
});

// ONB-9: every profile was written office 1, whichever office the account collects from.
describe("add forwarder boxette, its pick-up office", () => {
  const ALL = [...ADD, ...FIRST_STOP, ...SERVICES];
  const office = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette.pickup_office_id;

  test("is the one the account itself collects from: read, said and written, never asked", async () => {
    const w = world();
    w.account.office = 2;
    const r = await named(w, ALL, registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   pick-up office: Office Two, the account's own");
    expect(office(w)).toBe(2);
  });

  test("of an account that names none, or one Boxette no longer lists, is asked once off Boxette's own list, with the services", async () => {
    for (const none of [null, 7]) {
      const w = world();
      w.account.office = none;
      const r = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));
      expect(lacking(r.err)).toEqual(["always-on-services", "pickup-office-id"]);
      expect(r.err).toContain(
        "--pickup-office-id\n  Which Boxette office do you collect your parcels from?\n      1  Office One  1 Example St\n      2  Office Two  2 Example Ave\n    One number.",
      );
      expect(existsSync(w.profile)).toBe(false);

      const answered = await named(w, [...ALL, "--pickup-office-id", "2"], registry(w, "none"));
      expect(answered.err).toBe("");
      expect(office(w)).toBe(2);
    }
  });

  test("answered with what is not one office of the list is no answer, and nothing is written", async () => {
    for (const given of ["3", "1 2", "Office One", ""]) {
      const w = world();
      w.account.office = null;
      const r = await named(w, [...ALL, "--pickup-office-id", given], registry(w, "none"));
      expect(r.code).toBe(1);
      expect(r.err).toStartWith(`setup: --pickup-office-id "${given}" is no answer to:`);
      expect(existsSync(w.profile)).toBe(false);
    }
  });
});

describe("any other part, with no profile", () => {
  test("is refused with the command that begins one", async () => {
    const w = world();
    for (const argv of [["show"], ["add", "mailbox", "someone@provider.test"], ["add", "amazon"], ["set", "declare.shipping", "true"]]) {
      const r = await named(w, argv, registry(w, "none"));
      expect([argv.join(" "), r.code, r.err.trim()]).toEqual([
        argv.join(" "),
        1,
        `setup: no profile at ${w.profile}: begin with \`setup.ts add forwarder <id>\` (<id>: boxette)`,
      ]);
    }

    expect(calls(w)).toEqual([]);
  });
});

describe("add secrets", () => {
  test("with one manager installed it is not asked: the token's question is the one stop", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets"]);

    expect(lacking(r.err)).toEqual(["token"]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("the user's own session is proven before [secrets] is written: locked, nothing is", async () => {
    const w = world();
    put(w, "locked", "");
    const locked = await named(w, ["add", "secrets", "--token", "n"]);
    expect(locked.err).toMatch(/^setup: Proton Pass is locked: /);
    expect(existsSync(w.profile)).toBe(false);

    const open = world();
    expect((await named(open, ["add", "secrets", "--token", "n"])).code).toBe(0);
    expect(written(open)).toEqual({ secrets: OWN_SESSION });
    expect(proofs(open)).toEqual(["pass-cli vault list --output json []"]);
  });

  test("on a profile read through the user's own session, a yes makes the token and [secrets] gains its command; a no leaves every byte", async () => {
    const text = '# mine\n[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = true\ngift_cards = false\n';
    const no = seeded(text);
    expect((await named(no, ["add", "secrets", "--token", "n"])).code).toBe(0);
    expect(readFileSync(no.profile, "utf8")).toBe(text);

    const w = seeded(text);
    const asked = await named(w, ["add", "secrets"]);
    expect(lacking(asked.err)).toEqual(["token"]);

    const r = await named(w, ["add", "secrets", "--token", "y"]);
    expect(r.err).toBe("");
    expect(`${r.out}${r.err}`).not.toContain(TOKEN);
    expect(written(w)).toMatchObject({
      secrets: { manager: "proton-pass", token_command: expect.arrayContaining(["security"]), token_expires: EXPIRES },
      declare: { shipping: true, gift_cards: false },
    });
    expect(readFileSync(w.profile, "utf8").startsWith("# mine\n[secrets]\n")).toBe(true);
  });
});
