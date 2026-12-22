// First contact: a machine with no profile, and the one command that begins one. `add forwarder`
// finds the password manager, proves it and writes [secrets] with the forwarder, so the first
// filing costs the forwarder's own questions and nothing else. On the stand-ins of
// tests/setup-world.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { install, installFirst } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import {
  EXPIRES,
  OP,
  TOKEN,
  calls,
  installable,
  named,
  put,
  registry,
  stopWorlds,
  stored,
  withApp,
  world,
  written,
  type World,
} from "./setup-world.ts";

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
const lacking = (err: string): string[] => [...err.matchAll(/^--([a-z-]+)$/gm)].map((m) => m[1]!);
const proofs = (w: World): string[] => calls(w).filter((c) => c.startsWith("pass-cli vault list"));

function seeded(text: string): World {
  const w = world();
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, text);
  return w;
}

// Each manager's line as a stop names it, on the world's PATH alone: on Linux, what the line needs first.
const managerLines = (w: World): string =>
  ["pass-cli", "op", "bw"].map((cli) => installFirst(cli, process.platform, (c) => existsSync(join(w.dir, c)))).join(", or ");

describe("add forwarder, with no profile", () => {
  test("finds the one password manager installed, proves its session and finds the login by its address: nothing is asked", async () => {
    const w = world();
    stored(w, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] });
    const r = await named(w, ADD, registry(w, "none"));

    expect([r.err, r.code]).toEqual(["", 0]);
    expect(proofs(w)[0]).toBe("pass-cli vault list --output json []");
    expect(written(w)).toMatchObject({ secrets: OWN_SESSION, forwarders: { boxette: { login: "Personal/Boxette" } } });
  });

  test("a manager's program and its own app are one manager: nothing is asked", async () => {
    const w = world();
    stored(w, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] });
    withApp(w, "proton-pass");
    const r = await named(w, ADD, registry(w, "none"));

    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(w)).toMatchObject({ secrets: OWN_SESSION });
  });

  test("with no login at its address, the stop names the manager and the address to store it under, asks nothing, and writes nothing", async () => {
    const w = world();
    const r = await named(w, ADD, registry(w, "none"));

    expect(r.code).toBe(1);
    expect(lacking(r.err)).toEqual([]);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass holds no login at boxette.ge: store yours there with the address https://boxette.ge, then run this again",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  // D17, ruled 14-12-2026: a new profile's rulings as the forwarders usually operate, unasked.
  test("the login alone then writes [secrets], [declare] and its table at once, read through the user's own session, every ruling at its default", async () => {
    const w = world();
    const r = await named(w, [...ADD, "--login", "Personal/Boxette"], registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(written(w)).toMatchObject({
      secrets: OWN_SESSION,
      declare: { shipping: false, gift_cards: false },
      forwarders: {
        boxette: { login: "Personal/Boxette", always_on_services: [2, 113, 203, 209], insurance_top_up: true, customs_service: true },
      },
    });
    expect(readFileSync(w.profile, "utf8").indexOf("[secrets]")).toBe(0);
    // Nothing is made at the manager for a first filing: no vault, no agent, no keyring item.
    expect(calls(w).filter((c) => /vault create|agent |security /.test(c))).toEqual([]);
  });

  test("a ruling's flag still answers it: given, it is written in place of its default", async () => {
    const w = world();
    const given = [...ADD, "--login", "Personal/Boxette", "--shipping", "y", "--gift-cards", "y", "--insurance-top-up", "n"];
    const r = await named(w, [...given, "--customs-service", "n", ...SERVICES], registry(w, "none"));
    expect(r.err).toBe("");
    expect(written(w)).toMatchObject({
      declare: { shipping: true, gift_cards: true },
      forwarders: { boxette: { always_on_services: [113, 209], insurance_top_up: false, customs_service: false } },
    });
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

  test("with both managers' programs installed, which one is asked first and alone: the login is then looked for in that one", async () => {
    const w = world({ op: OP });
    const r = await named(w, ADD, registry(w, "none"));
    expect(lacking(r.err)).toEqual(["manager"]);

    const next = await named(w, [...ADD, "--manager", "proton-pass"], registry(w, "none"));
    expect(next.err.trim()).toStartWith("setup: Proton Pass holds no login at boxette.ge");
    expect(existsSync(w.profile)).toBe(false);
  });

  test("with no manager's program installed nothing is asked: the stop is the command that installs each", async () => {
    const w = world({ "pass-cli": null });
    const r = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));

    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: no password manager's program is installed: ${managerLines(w)}`);
    expect(existsSync(w.profile)).toBe(false);
  });

  // Seen 17-12-2026 in a bare Debian 13: Proton's installer had put pass-cli there, and setup said none was installed.
  test("a manager's program in ~/.local/bin, off PATH, is named as such, not as missing", async () => {
    const w = world({ "pass-cli": null });
    const bin = join(w.dir, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "pass-cli"), "#!/bin/sh\n", { mode: 0o755 });
    const r = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));

    expect(r.err.trim()).toBe(
      "setup: pass-cli is installed in ~/.local/bin, which is not on PATH: add that folder to PATH, then start a new session and run this again",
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

// Phase 3e: a manager's app installed and not its CLI is the manager, and its CLI one yes away.
describe("add forwarder, with no profile and no manager's CLI installed", () => {
  // The one command that installs pass-cli with no sudo: Homebrew's, or Proton's own installer.
  const RUN = install("pass-cli");
  const BOXETTE_LOGIN = { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] };
  const installers = (w: World): string[] => calls(w).filter((c) => /^(brew|curl|bash|tar) /.test(c));

  function bare(): World {
    const w = world({ "pass-cli": null });
    installable(w, ["pass-cli"]);
    stored(w, BOXETTE_LOGIN);
    return w;
  }

  test("the manager whose app is installed is taken: the one question is the yes that runs the command shown, and nothing runs before it", async () => {
    const w = bare();
    withApp(w, "proton-pass");
    const r = await named(w, ADD, registry(w, "none"));

    expect(r.code).toBe(1);
    expect(lacking(r.err)).toEqual(["install"]);
    expect(r.err).toContain(
      [
        "--install",
        "  The scripts need pass-cli: install it now?",
        `    ${RUN}`,
        "    y  it is installed now, with no password asked",
        "    n  nothing is installed, and setup stops",
      ].join("\n"),
    );
    expect(calls(w)).toEqual([]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("on a yes the command runs, the CLI is there, and setup goes on in the same run", async () => {
    const w = bare();
    withApp(w, "proton-pass");
    const r = await named(w, [...ADD, "--install", "y"], registry(w, "none"));

    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines[0]).toBe("  ok   pass-cli: installed");
    expect(installers(w).length).toBeGreaterThan(0);
    expect(written(w)).toMatchObject({ secrets: OWN_SESSION, forwarders: { boxette: { login: "Personal/Boxette" } } });
  });

  test("on a no nothing runs and nothing is written: the stop names the command", async () => {
    const w = bare();
    withApp(w, "proton-pass");
    const r = await named(w, [...ADD, "--install", "n"], registry(w, "none"));

    expect(r.err.trim()).toBe(`setup: nothing installed: in a terminal run \`${RUN}\`, then run this again`);
    expect(installers(w)).toEqual([]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("with no app it is today's stop: the command that installs each manager's CLI, and nothing runs", async () => {
    const w = bare();
    const r = await named(w, [...ADD, "--install", "y"], registry(w, "none"));

    expect(r.err.trim()).toBe(`setup: no password manager's program is installed: ${managerLines(w)}`);
    expect(installers(w)).toEqual([]);
  });

  test("with several apps the manager is asked first and alone, then the yes that installs its CLI", async () => {
    const w = bare();
    withApp(w, "proton-pass");
    withApp(w, "1password");
    expect(lacking((await named(w, ADD, registry(w, "none"))).err)).toEqual(["manager"]);

    const next = await named(w, [...ADD, "--manager", "proton-pass"], registry(w, "none"));
    expect(lacking(next.err)).toEqual(["install"]);

    const done = await named(w, [...ADD, "--manager", "proton-pass", "--install", "y"], registry(w, "none"));
    expect([done.err, done.code]).toEqual(["", 0]);
    expect(written(w)).toMatchObject({ secrets: OWN_SESSION });
  });

  // A program on PATH says nothing of where the logins are: on the maintainer's Mac, pass-cli
  // made setup take Proton Pass for logins held in the 1Password app (22-12-2026).
  test("with one manager's program and another's app, which one is asked first and alone: the app's is then its CLI's yes away", async () => {
    const w = world({ "pass-cli": null, op: OP });
    installable(w, ["pass-cli"]);
    stored(w, BOXETTE_LOGIN);
    withApp(w, "proton-pass");
    expect(lacking((await named(w, ADD, registry(w, "none"))).err)).toEqual(["manager"]);

    const next = await named(w, [...ADD, "--manager", "proton-pass"], registry(w, "none"));
    expect(lacking(next.err)).toEqual(["install"]);

    const done = await named(w, [...ADD, "--manager", "proton-pass", "--install", "y"], registry(w, "none"));
    expect([done.err, done.code]).toEqual(["", 0]);
    expect(written(w)).toMatchObject({ secrets: OWN_SESSION });
  });

  test("a CLI the command put in ~/.local/bin, off PATH, stops saying so", async () => {
    const w = world({ "pass-cli": null });
    installable(w, ["pass-cli"], join(w.dir, ".local", "bin"));
    withApp(w, "proton-pass");
    const r = await named(w, [...ADD, "--install", "y"], registry(w, "none"));

    expect(r.err.trim()).toBe(
      "setup: pass-cli is installed in ~/.local/bin, which is not on PATH: add that folder to PATH, then start a new session and run this again",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a command that fails stops with its last line of standard error", async () => {
    const w = bare();
    withApp(w, "proton-pass");
    put(w, "install-fails", "");
    const r = await named(w, [...ADD, "--install", "y"], registry(w, "none"));

    expect(r.err.trim()).toBe("setup: pass-cli is still not installed: [ERROR] the download failed");
    expect(existsSync(w.profile)).toBe(false);
  });
});

describe("setup.ts install, with no profile", () => {
  test("installs the CLI of the manager whose app is installed, on the one yes, and writes nothing", async () => {
    const w = world({ "pass-cli": null });
    installable(w, ["pass-cli"]);
    withApp(w, "proton-pass");
    expect(lacking((await named(w, ["install"])).err)).toEqual(["install"]);

    const r = await named(w, ["install", "--install", "y"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["  ok   pass-cli: installed"], 0]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("with a manager's CLI installed, there is nothing to install", async () => {
    const r = await named(world(), ["install"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["Nothing to install: pass-cli is installed."], 0]);
  });

  test("with every manager found holding its CLI, nothing is asked: there is nothing to pick between", async () => {
    const r = await named(world({ op: OP }), ["install"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["Nothing to install: pass-cli and op are installed."], 0]);
  });

  test("with one manager's CLI and another's app, which one is asked: the app's CLI is then one yes away, the other's already there", async () => {
    const w = world({ "pass-cli": null, op: OP });
    installable(w, ["pass-cli"]);
    withApp(w, "proton-pass");
    expect(lacking((await named(w, ["install"])).err)).toEqual(["manager"]);
    expect(lacking((await named(w, ["install", "--manager", "proton-pass"])).err)).toEqual(["install"]);

    const r = await named(w, ["install", "--manager", "1password"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["Nothing to install: op is installed."], 0]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("with no manager's CLI or app, the stop is the command that installs each", async () => {
    const w = world({ "pass-cli": null });
    const r = await named(w, ["install"]);
    expect(r.err.trim()).toBe(`setup: no password manager's program is installed: ${managerLines(w)}`);
  });
});

// ONB-9: every profile was written office 1, whichever office the account collects from.
describe("add forwarder boxette, its pick-up office", () => {
  const ALL = [...ADD, ...FIRST_STOP, ...SERVICES];
  const office = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.pickup_office_id;

  test("is the one the account itself collects from: read, said and written, never asked", async () => {
    const w = world();
    w.account.office = 2;
    const r = await named(w, ALL, registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   pick-up office: Office Two, the account's own");
    expect(office(w)).toBe(2);
  });

  test("of an account that names none, or one Boxette no longer lists, is asked once off Boxette's own list, alone", async () => {
    for (const none of [null, 7]) {
      const w = world();
      w.account.office = none;
      const r = await named(w, [...ADD, ...FIRST_STOP], registry(w, "none"));
      expect(lacking(r.err)).toEqual(["pickup-office-id"]);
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
        `setup: no profile at ${w.profile}: begin with \`setup.ts add forwarder\``,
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
