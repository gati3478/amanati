// setup.ts's named commands: each answer under a flag of its own, so none can land on another
// question, and no terminal. A harness drives them, one fact a command. On the stand-ins of
// tests/setup-world.ts; `set` on its first two keys is in tests/setup-set.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writes } from "./fake-boxette.ts";
import {
  ALL_MAIL,
  EXPIRES,
  RENEWED,
  TOKEN,
  calls,
  mailItem,
  named,
  put,
  registry,
  stopWorlds,
  world,
  written,
  type World,
} from "./setup-world.ts";

afterEach(stopWorlds);

const SECRETS = '# mine\n[secrets]\nmanager = "proton-pass"\n';
const DECLARE = "\n[declare]\nshipping = true\ngift_cards = false\n";
const BOXETTE =
  '\n[forwarders.boxette]\nname = "Boxette"\nlogin = "Personal/Boxette"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = true\ncustoms_service = true\n';
const MAILBOX = (name: string) =>
  `\n[[mailboxes]]\nname = "${name}"\nimap = "imaps://imap.provider.test:993"\nuser = "${name}@provider.test"\npassword = "Personal/${name}"\nsearch = ["INBOX"]\n`;
const RULINGS = ["--always-on-services", "113 39", "--insurance-top-up", "y", "--customs-service", "n"];

function seeded(text: string): World {
  const w = world();
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, text);
  return w;
}

const text = (w: World): string => readFileSync(w.profile, "utf8");
const live = (w: World, api: string): string => text(w).replace("customs_service = true\n", `customs_service = true\napi = "${api}"\n`);

describe("add secrets", () => {
  test("the manager alone, for the user's own session", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "1password", "--token", "n"]);
    expect(r.err).toBe("");
    expect(written(w)).toEqual({ secrets: { manager: "1password" } });
    expect(r.lines.at(-1)).toBe(`The profile is ${w.profile}.`);
  });

  test("a token of the scripts' own, made with the user's session unlocked: the vault, the agent, the Keychain, a sign-in as proof", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "proton-pass", "--token", "y", "--vault", "Parcels"]);
    expect(r.err).toBe("");
    expect(r.lines).toContain('  ok   vault "Parcels", agent "parcels" and its token in the Keychain: the token signs in');
    expect(written(w).secrets).toEqual({
      manager: "proton-pass",
      token_command: ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"],
      token_expires: EXPIRES,
    });
  });

  test("with the user's session locked nothing is made: the one command to run in a terminal is said", async () => {
    const w = world();
    put(w, "locked", "");
    const r = await named(w, ["add", "secrets", "--manager", "proton-pass", "--token", "y"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("pass-cli session unlock");
    expect(existsSync(w.profile)).toBe(false);
    expect(calls(w).some((c) => c.includes("agent create"))).toBe(false);
  });

  test("an answer it lacks is named with its question, before anything is made", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "proton-pass"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      [
        "setup: add secrets needs an answer. Put the question to the user, then run it again with every flag.",
        "",
        "--token",
        '  Give the scripts a read-only token for the vault "Amanati" alone?',
        "    y  it works while Proton Pass is locked",
        "    n  they use your own session, while it is unlocked",
      ].join("\n"),
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("an answer that is no answer is said once, never asked again and never read as Enter", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "bitwarden", "--token", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: --manager "bitwarden" is no answer to:\n\n--manager\n  Which password manager holds your logins: proton-pass or 1password?',
    );
    expect(existsSync(w.profile)).toBe(false);
  });
});

describe("add secrets, on a profile that has a token", () => {
  test("a token near its end is renewed on a yes under --renew, and asked about by name without it", async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const w = seeded(
      `[secrets]\nmanager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\ntoken_expires = "${soon}"\n`,
    );
    for (const [name, value] of [
      ["keychain", TOKEN],
      ["token", TOKEN],
      ["token-vault", "Parcels"],
      ["vaults", "Parcels\n"],
      ["agents", `- [id1]: parcels (expires: ${EXPIRES})\n`],
    ]) {
      put(w, name, value);
    }

    const asked = await named(w, ["add", "secrets", "--vault", "Parcels"]);
    expect(asked.err.trim()).toMatch(
      /^setup: add secrets needs an answer\. .*\n\n--renew\n  The token: [45] days left \(expires .*\)\. Renew it now\?\n/,
    );
    expect(text(w)).toContain(soon);
    const r = await named(w, ["add", "secrets", "--renew", "y", "--vault", "Parcels"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   the token is renewed", `The profile is ${w.profile}.`]);
    expect(text(w)).toContain(`token_expires = "${EXPIRES}"`);
    expect(readFileSync(`${w.state}/keychain`, "utf8").trim()).toBe(RENEWED);
  });
});

describe("add forwarder", () => {
  test("its login proven by a sign-in, then [declare] and its table from the flags; nothing is written at the forwarder", async () => {
    const w = seeded(SECRETS);
    const r = await named(
      w,
      ["add", "forwarder", "boxette", "--login", "Personal/Boxette", "--shipping", "y", "--gift-cards", "n", ...RULINGS],
      registry(w, "none"),
    );
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   Boxette: signed in, 0 parcels read", `The profile is ${w.profile}.`]);
    expect(written(w).declare).toEqual({ shipping: true, gift_cards: false });
    expect((written(w).forwarders as Record<string, unknown>).boxette).toEqual({
      name: "Boxette",
      login: "Personal/Boxette",
      from_country_id: 2,
      delivery_type_id: 1,
      pickup_office_id: 1,
      api: w.boxetteUrl,
      always_on_services: [113, 39],
      insurance_top_up: true,
      customs_service: false,
    });
    expect(text(w)).toStartWith(SECRETS);
    expect(writes(w.boxette.requests)).toEqual([]);
  });

  // 07-12-2026, the first live run: a forwarder's answers were asked for one a run, six round trips.
  test("every answer it can know it lacks is named in one stop, each with its question, before any sign-in", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "forwarder", "boxette"], registry(w, "none"));
    expect(r.code).toBe(1);
    const said = r.err.trim().split("\n");
    expect(said[0]).toBe("setup: add forwarder boxette needs 5 answers. Put each question to the user, then run it again with every flag.");
    expect(said.filter((l) => l.startsWith("--"))).toEqual([
      "--login",
      "--shipping",
      "--gift-cards",
      "--insurance-top-up",
      "--customs-service",
    ]);
    expect(said).toContain("  Declare the shop's shipping charge as part of a parcel's value?");
    expect(said).toContain("    n  items only");
    expect(w.boxette.requests).toEqual([]);
    expect(text(w)).toBe(SECRETS);

    // [declare] is not asked again once the profile has it.
    const has = seeded(SECRETS + DECLARE);
    const again = await named(has, ["add", "forwarder", "boxette", "--login", "Personal/Boxette"], registry(has, "none"));
    expect(
      again.err
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("--")),
    ).toEqual(["--insurance-top-up", "--customs-service"]);
    expect(has.boxette.requests).toEqual([]);
    expect(text(has)).toBe(SECRETS + DECLARE);
  });

  test("its services are asked once it has signed in, off Boxette's own list by Boxette's ids, its customs service left out; one off the list is no answer", async () => {
    const w = seeded(SECRETS + DECLARE);
    const flags = ["add", "forwarder", "boxette", "--login", "Personal/Boxette", "--insurance-top-up", "y", "--customs-service", "n"];
    const r = await named(w, flags, registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.lines).toEqual(["  ok   Boxette: signed in, 0 parcels read"]);
    expect(r.err.trim()).toBe(
      [
        "setup: add forwarder boxette needs an answer. Put the question to the user, then run it again with every flag.",
        "",
        "--always-on-services",
        "  Which Boxette services go on every parcel? Its own list and prices.",

        ...[2, 39, 113, 201, 203, 209].map((id) => `    ${String(id).padStart(3)}  service ${String(id).padEnd(3)}  $0.00`),
        "    Numbers, spaces between; empty for none.",
      ].join("\n"),
    );
    expect(text(w)).toBe(SECRETS + DECLARE);

    const off = await named(w, [...flags, "--always-on-services", "113 208"], registry(w, "none"));
    expect(off.err.trim()).toStartWith('setup: --always-on-services "113 208" is no answer to:');
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  // 07-12-2026, the first live run: a newcomer's first status listed nine parcels as "not in the ledger".
  test("parcels the forwarder already carries are offered to be left out of what needs the user: on a yes each is noted in the ledger, a delivered one never", async () => {
    const listed = (shipmentId: number, commonStatusCode: string) => ({
      shipmentId,
      commonStatusCode,
      onlineShop: "shop.example",
      declaredUsd: "10.00",
      isDeclared: true,
      services: [],
      trCode: null,
      description: "",
      shipmentTypeId: 3,
      isPaid: null,
      isDetainedAtCustoms: false,
      commonStatusDate: null,
      receiveTcountryExpectedDate: null,
    });
    const flags = ["add", "forwarder", "boxette", "--login", "Personal/Boxette", ...RULINGS];
    const ledger = (w: World): string => join(w.dir, ".local", "share", "amanati", "ledger.jsonl");
    const w = seeded(SECRETS + DECLARE);
    w.parcels.push(
      listed(4, "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE"),
      listed(5, "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY"),
      listed(6, "COMMON_STATUS_DELIVERED"),
    );
    const asked = await named(w, flags, registry(w, "none"));
    expect(asked.err.trim()).toBe(
      [
        "setup: add forwarder boxette needs an answer. Put the question to the user, then run it again with every flag.",
        "",
        "--earlier",
        '  Boxette already carries 2 parcels, filed before this setup. Leave them out of "what needs you"?',
        "    y  noted as filed before; still on the dashboard",
        "    n  status lists each until you add or dismiss it",
      ].join("\n"),
    );
    expect(text(w)).toBe(SECRETS + DECLARE);
    expect(existsSync(ledger(w))).toBe(false);

    const yes = await named(w, [...flags, "--earlier", "y"], registry(w, "none"));
    expect([yes.err, yes.code]).toEqual(["", 0]);
    expect(
      readFileSync(ledger(w), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l))
        .map(({ at, ...rest }) => rest),
    ).toEqual([4, 5].map((parcel) => ({ event: "not-filed", forwarder: "boxette", parcel, reason: "filed before setup" })));
    expect(writes(w.boxette.requests)).toEqual([]);

    const no = seeded(SECRETS + DECLARE);
    no.parcels.push(listed(4, "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE"));
    const kept = await named(no, [...flags, "--earlier", "n"], registry(no, "none"));
    expect([kept.err, kept.code]).toEqual(["", 0]);
    expect(existsSync(ledger(no))).toBe(false);
  });

  test("a login that does not sign in is said, and nothing is written", async () => {
    const w = seeded(SECRETS + DECLARE);
    put(w, "item", mailItem("someone@example.test")); // a login of no site: not Boxette's
    const r = await named(w, ["add", "forwarder", "boxette", "--login", "Personal/Boxette", ...RULINGS], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.code).toBe(1);
    expect(r.out).toContain("  FIX  Boxette: ");
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  test('a password is never typed through a harness: "new" is refused, naming the manager\'s own app', async () => {
    const w = seeded(SECRETS + DECLARE);
    const r = await named(w, ["add", "forwarder", "boxette", "--login", "new", ...RULINGS], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: a password is typed only in a terminal: store the login in Proton Pass's own app, then name it with --login",
    );
    expect(calls(w).some((c) => c.includes("item create"))).toBe(false);
  });

  test("a flag it never asks, a forwarder it does not know and one the profile has are each refused before anything is asked", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    const flag = await named(seeded(SECRETS), ["add", "forwarder", "boxette", "--login", "a/b", "--archive", "y"], registry(w, "none"));
    expect(flag.err.trim()).toBe(
      "setup: add forwarder boxette takes --login, --shipping, --gift-cards, --always-on-services, --insurance-top-up, --customs-service, --earlier, not --archive",
    );
    const unknown = await named(w, ["add", "forwarder", "fedex", "--login", "a/b"], registry(w, "none"));
    expect(unknown.err.trim()).toBe("setup: no forwarder fedex: boxette");
    const twice = await named(w, ["add", "forwarder", "boxette", "--login", "a/b", ...RULINGS], registry(w, "none"));
    expect(twice.err.trim()).toBe(
      "setup: boxette is in the profile: `setup.ts set forwarders.boxette.<key> <value>` changes it, `setup.ts remove forwarder boxette` takes it out",
    );
    expect(calls(w)).toEqual([]);
  });
});

describe("an add that stops", () => {
  test("for an answer it lacks, after earlier ones were taken, writes nothing, [declare] included: the same flags and the missing one then go through", async () => {
    const w = seeded(SECRETS);
    const given = [
      "add",
      "forwarder",
      "boxette",
      "--login",
      "Personal/Boxette",
      "--shipping",
      "y",
      "--gift-cards",
      "n",
      "--insurance-top-up",
      "y",
      "--customs-service",
      "n",
    ];
    const asked = await named(w, given, registry(w, "none"));
    expect(asked.err.trim()).toStartWith("setup: add forwarder boxette needs an answer.");
    expect(text(w)).toBe(SECRETS);
    const r = await named(w, [...given, "--always-on-services", "113 39"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(w).declare).toEqual({ shipping: true, gift_cards: false });
  });
});

describe("add mailbox", () => {
  test("from its address and its login: the published server, the folders the server marks, an envelope from each, and its archive as answered", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-provider.json", ALL_MAIL);
    put(w, "item", mailItem("some.one@provider.test", "Some.One"));
    const r = await named(w, ["add", "mailbox", "Some.One@Provider.Test", "--login", "Personal/Mail", "--archive", "n"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   provider: 2 folders answer", `The profile is ${w.profile}.`]);
    expect(written(w).mailboxes).toEqual([
      {
        name: "provider",
        imap: "imaps://imap.provider.test:993",
        user: "Some.One",
        password: "Personal/Mail",
        search: ["Everything", "Bin"],
      },
    ]);
  });

  test("a provider that publishes no settings: its server is the answer it lacks", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "a@unknown.test", "--login", "Personal/Mail", "--archive", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: add mailbox a@unknown.test needs an answer. Put the question to the user, then run it again with every flag.\n\n--imap\n  No published settings for unknown.test. Its IMAP server, as host:port (add " starttls" after a plain port)?',
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("what is no address is refused", async () => {
    const r = await named(seeded(SECRETS), ["add", "mailbox", "nobody", "--login", "a/b"]);
    expect(r.err.trim()).toBe("setup: nobody is not an email address");
  });
});

describe("add amazon", () => {
  test("its login is its table", async () => {
    const w = seeded(SECRETS);
    await named(w, ["add", "amazon", "--login", "Personal/Amazon"]);
    expect(written(w).amazon).toEqual({ login: "Personal/Amazon" });
  });
});

describe("a named command's flags", () => {
  test("a flag with no value is said, in a line", async () => {
    const r = await named(seeded(SECRETS), ["add", "amazon", "--login"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: --login needs a value");
  });

  test("an answer that skips the part adds nothing, and says so with exit 1", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "amazon", "--login", ""]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: add amazon added nothing");
    expect(text(w)).toBe(SECRETS);
  });

  test("what every declaration counts is asked with the first forwarder only: a profile that has it takes no such flag", async () => {
    const w = seeded(SECRETS + DECLARE);
    const r = await named(w, ["add", "forwarder", "boxette", "--login", "a/b", "--shipping", "y"], registry(w, "none"));
    expect(r.err.trim()).toBe(
      "setup: add forwarder boxette takes --login, --always-on-services, --insurance-top-up, --customs-service, --earlier, not --shipping",
    );
  });
});

describe("add, of what it does not know", () => {
  test("is refused, naming what it adds", async () => {
    const r = await named(seeded(SECRETS), ["add", "calendar"]);
    expect(r.err.trim()).toStartWith("setup: add takes secrets, forwarder <id>, mailbox <address>, amazon");
  });
});

describe("show", () => {
  test("the profile as the scripts read it, a line a part, with no room code and no mailbox's login name", async () => {
    const w = seeded(
      SECRETS.replace("\n[secrets]", "\n[secrets]") +
        DECLARE +
        BOXETTE.replace("customs_service = true\n", 'customs_service = true\nroom_codes = ["BX5555"]\n') +
        MAILBOX("one") +
        MAILBOX("two") +
        "\n[dashboard]\nartifact = false\n",
    );
    const r = await named(w, ["show"], registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.lines).toEqual([
      w.profile,
      "secrets: proton-pass, the user's own session",
      "declare: shipping yes, gift cards no",
      "forwarder boxette: Boxette, login Personal/Boxette",
      "mailbox one: imaps://imap.provider.test:993, searches INBOX, archives nothing",
      "mailbox two: imaps://imap.provider.test:993, searches INBOX, archives nothing",
      "amazon: none",
      "dashboard: the local page; a page of the user's own was declined",
    ]);
    expect(r.out).not.toContain("BX5555");
    expect(r.out).not.toContain("@provider.test");
  });

  test("with no profile it says so, and how one is begun", async () => {
    const w = world();
    const r = await named(w, ["show"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: no profile at ${w.profile}: begin with \`setup.ts add secrets\``);
  });
});

describe("show, with a look named", () => {
  test("says the file the local page wears, for whoever makes the user's own page from it", async () => {
    const r = await named(seeded(SECRETS + '\n[dashboard]\nlook = "gruvbox-hard"\n'), ["show"]);
    expect(r.lines.slice(-2)).toEqual([
      "dashboard: the local page; a page of the user's own is not made yet",
      expect.stringMatching(/^look: .*\/dashboard\/looks\/gruvbox-hard\.json$/),
    ]);
  });
});

describe("remove", () => {
  test("a mailbox by its name: its table goes, every other byte stays", async () => {
    const w = seeded(SECRETS + MAILBOX("one") + "\n# the second\n" + MAILBOX("two").trimStart() + DECLARE);
    const r = await named(w, ["remove", "mailbox", "one"]);
    expect(r.err).toBe("");
    expect(text(w)).toBe(SECRETS + "\n# the second\n" + MAILBOX("two").trimStart() + DECLARE);
    expect(r.lines).toEqual([`mailbox one removed from ${w.profile}`]);
  });

  test("of several mailboxes the one named goes, wherever it stands", async () => {
    const w = seeded(SECRETS + MAILBOX("one") + MAILBOX("two") + DECLARE);
    await named(w, ["remove", "mailbox", "two"]);
    expect(text(w)).toBe(SECRETS + MAILBOX("one") + DECLARE);
  });

  test("a forwarder by its id; the last table of the file leaves no blank tail", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    await named(w, ["remove", "forwarder", "boxette"], registry(w, "none"));
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  test("one the profile lacks is refused, naming what it has", async () => {
    const w = seeded(SECRETS + MAILBOX("one"));
    expect((await named(w, ["remove", "mailbox", "three"])).err.trim()).toBe("setup: no mailbox three in the profile: one");
    expect((await named(w, ["remove", "forwarder", "boxette"])).err.trim()).toBe("setup: no forwarder boxette in the profile: none");
    expect(text(w)).toBe(SECRETS + MAILBOX("one"));
  });
});

describe("set", () => {
  test("a ruling, a forwarder's setting as TOML writes it, each in place", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    writeFileSync(w.profile, live(w, w.boxetteUrl));
    const before = text(w);
    expect((await named(w, ["set", "declare.gift_cards", "true"], registry(w, "none"))).err).toBe("");
    const r = await named(w, ["set", "forwarders.boxette.always_on_services", "[113, 39]"], registry(w, "none"));
    expect(r.err).toBe("");
    expect(r.lines).toEqual([
      "  ok   Boxette: signed in, 0 parcels read",
      `forwarders.boxette.always_on_services = [113, 39] written to ${w.profile}`,
    ]);
    expect(text(w)).toBe(
      before.replace("gift_cards = false", "gift_cards = true").replace("always_on_services = [113]", "always_on_services = [113, 39]"),
    );
  });

  test("a forwarder's new login is proven by a sign-in before it is written", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    writeFileSync(w.profile, live(w, w.boxetteUrl));
    const before = text(w);
    put(w, "item", mailItem("someone@example.test")); // a login of no site: not Boxette's
    const r = await named(w, ["set", "forwarders.boxette.login", "Personal/Other"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.out).toContain("  FIX  Boxette: ");
    expect(text(w)).toBe(before);
  });

  // What says where a login is sent, or what is run, is never `set`'s: a line of order mail read as
  // an instruction could otherwise send a sign-in to a host of its choosing.
  test("only an answer setup asked for: a forwarder's address, the browser, the ledger and [secrets] are refused before anything signs in", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    writeFileSync(w.profile, live(w, w.boxetteUrl));
    const before = text(w);
    const ANSWERS =
      "declare.shipping, declare.gift_cards, dashboard.url, dashboard.artifact, dashboard.look, forwarders.boxette.login, forwarders.boxette.always_on_services, forwarders.boxette.insurance_top_up, forwarders.boxette.customs_service";
    for (const [key, value] of [
      ["forwarders.boxette.api", "https://elsewhere.test"],
      ["browser.chromium", "/tmp/run-me"],
      ["ledger.path", "/tmp/l"],
      ["secrets.manager", "1password"],
      ["forwarders.camex.login", "Personal/Camex"],
      ["declare.shipping = true\n[browser]\nchromium", "x"],
    ]) {
      const r = await named(w, ["set", key, value], registry(w, "none"));
      expect(r.err.trim()).toStartWith(
        `setup: set writes an answer setup asked for, or an add-on's key of a forwarder, not ${key}: ${ANSWERS}`,
      ); // an add-on's keys follow
      expect(r.out).toBe("");
    }

    expect(text(w)).toBe(before);
  });
});
