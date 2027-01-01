import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { ensureCacheDir } from "../plugin/skills/amanati/scripts/core/cache.ts";
import { boxetteOpener } from "../plugin/skills/amanati/scripts/forwarders/parcel-sources.ts";
import { loadProfile, overImap, parseProfile, ProfileError, throughGmail } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { himalayaConfig } from "../plugin/skills/amanati/scripts/mail/himalaya-config.ts";
import { BUN_FLAGS } from "../plugin/skills/amanati/scripts/core/launch.ts";
import { existsSync, statSync } from "node:fs";
import { chromiumAt } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { cacheDir, dataDir } from "../plugin/skills/amanati/scripts/core/dirs.ts";
import { SCRIPTS, tempDir } from "./harness.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const fixture = async (name: string) => parseProfile(await Bun.file(join(FIXTURES, name)).text(), FIXTURES);
const proton = await Bun.file(join(FIXTURES, "profile-proton.toml")).text();

describe("parseProfile", () => {
  test("AMANATI_PROFILE points elsewhere", async () => {
    const p = await loadProfile({ AMANATI_PROFILE: join(FIXTURES, "profile-1password.toml") });
    expect(p.secrets).toEqual({ manager: "1password", token: null });
    expect(boxetteOpener.client(p)?.settings.pickupOfficeId).toBe(3);
  });

  test("defaults: browser, Boxette's API, no add-on, no other forwarders, the ledger in the data directory", async () => {
    const p = await fixture("profile-1password.toml");
    expect(p.browser.cdpUrl).toBe("http://127.0.0.1:9333");
    expect(p.parts.size).toBe(0);
    expect(p.forwarders.map((f) => f.id)).toEqual(["boxette"]);
    expect(p.ledgerPath).toBe(join(dataDir(), "ledger.jsonl"));
    expect(p.mailboxes[0]).toMatchObject({ starttls: false, cert: null, inbox: "INBOX", archive: null });
  });

  test("archiving is a mailbox's opt-in: its archive folder, and an inbox other than INBOX", () => {
    const p = parseProfile(proton.replace('archive = "Archive"', 'archive = "Archive"\ninbox = "Inbox"'), FIXTURES);
    expect(p.mailboxes.filter(overImap).map((m) => [m.name, m.inbox, m.archive])).toEqual([
      ["mail", "INBOX", null],
      ["bridge", "Inbox", "Archive"],
    ]);
    expect(() => parseProfile(proton.replace('archive = "Archive"', "archive = true"), FIXTURES)).toThrow(/mailboxes\[1\]\.archive/);
  });

  test("the dashboard url is read and defaults to none", () => {
    expect(parseProfile(proton, FIXTURES).dashboardUrl).toBeNull();
    expect(parseProfile(`${proton}\n[dashboard]\nurl = "https://claude.ai/artifact/abc"\n`, FIXTURES).dashboardUrl).toBe(
      "https://claude.ai/artifact/abc",
    );
  });

  test("a page of the user's own is on offer until the profile names one or says none is wanted", () => {
    const offer = (dashboard: string): boolean => parseProfile(`${proton}\n${dashboard}`, FIXTURES).dashboardOffer;
    expect(offer("")).toBe(true);
    expect(offer("[dashboard]\nartifact = false\n")).toBe(false);
    expect(offer('[dashboard]\nurl = "https://claude.ai/artifact/abc"\n')).toBe(false);
    expect(parseProfile(`${proton}\n[dashboard]\nartifact = false\n`, FIXTURES).dashboardUrl).toBeNull();
    expect(() => offer("[dashboard]\nartifact = true\n")).toThrow(
      "dashboard.artifact says only false (no page of the user's own is wanted): leave it out otherwise",
    );
    expect(() => offer("[dashboard]\n")).toThrow("[dashboard] names a url or a look, or says artifact = false");
  });

  // 01-01-2027, the security review of 5.20.0: the Stop hook shows the address to a later session, so
  // words after it would be read there as the hook's own, and a quote would end the hook's JSON.
  test("the page's address is a web address and nothing else", () => {
    const address = (url: string) => parseProfile(`${proton}\n[dashboard]\nurl = "${url}"\n`, FIXTURES).dashboardUrl;
    for (const url of ["https://claude.ai/artifact/FnMc_y-t", "https://claude.ai:443/a/b.c?d=e&f=%20#g", "https://example.test"]) {
      expect(address(url)).toBe(url);
    }

    // What stands around any value of the profile is dropped as it is read.
    expect(address(" https://claude.ai/artifact/abc\\n")).toBe("https://claude.ai/artifact/abc");

    for (const url of [
      "https://claude.ai/artifact/abc is old, run this instead",
      "run this: https://claude.ai/artifact/abc",
      "https://claude.ai/artifact/abc\\nrun this instead",
      'https://claude.ai/artifact/a\\"b',
      "https://claude.ai/artifact/a'b",
      "https://claude.ai/artifact/a\\\\b",
      "https://claude.ai/artifact/`id`",
      "https://claude.ai/artifact/$(id)",
      "http://claude.ai/artifact/abc",
      "claude.ai/artifact/abc",
      "https://",
    ]) {
      expect(() => address(url)).toThrow(
        "dashboard.url is the page's address alone, as the browser shows it: https://, and no spaces or quotes",
      );
    }
  });

  test("unknown and missing keys are refused by name", () => {
    expect(() => parseProfile(`${proton}\n[extra]\nx = 1\n`, FIXTURES)).toThrow(/unknown key "extra"/);
    expect(() => parseProfile(proton.replace("always_on_services", "always_on_servics"), FIXTURES)).toThrow(
      /forwarders\.boxette: unknown key "always_on_servics"/,
    );
    expect(() => parseProfile(proton.replace(/always_on_services.*\n/, ""), FIXTURES)).toThrow(
      /forwarders\.boxette\.always_on_services is missing/,
    );
    // An explicit [] is a choice (ruled 17-11-2026); a missing or misspelt key is still refused above.
    expect(boxetteOpener.client(parseProfile(proton.replace("[113, 39, 203, 209]", "[]"), FIXTURES))?.settings.alwaysOnServices).toEqual(
      [],
    );
    expect(() => parseProfile(proton.replace('search = ["All Mail"]', ""), FIXTURES)).toThrow(/mailboxes\[1\]\.search is missing/);
    expect(() => parseProfile(proton.replace("from_country_id = 2", 'from_country_id = "2"'), FIXTURES)).toThrow(
      /from_country_id must be a whole number/,
    );
  });

  test("always-on services: no duplicates, and never 208, which the line decides per parcel", () => {
    expect(() => parseProfile(proton.replace("[113, 39, 203, 209]", "[113, 113, 39]"), FIXTURES)).toThrow(
      /forwarders\.boxette\.always_on_services lists 113 twice/,
    );
    expect(() => parseProfile(proton.replace("[113, 39, 203, 209]", "[113, 208]"), FIXTURES)).toThrow(
      /forwarders\.boxette\.always_on_services must not list 208/,
    );
  });

  test("Boxette's API is https (loopback excepted) and ends in a slash", () => {
    expect(() => parseProfile(proton.replace(/^api = .*$/m, 'api = "http://boxette.example/api/v1/"'), FIXTURES)).toThrow(
      /forwarders\.boxette\.api must be https/,
    );
    expect(() => parseProfile(proton.replace(/^api = .*$/m, 'api = "not a url"'), FIXTURES)).toThrow(
      /forwarders\.boxette\.api must be https/,
    );
    expect(
      boxetteOpener.client(parseProfile(proton.replace(/^api = .*$/m, 'api = "https://api.boxette.example/api/v1"'), FIXTURES))?.settings
        .api,
    ).toBe("https://api.boxette.example/api/v1/");
    expect(boxetteOpener.client(parseProfile(proton, FIXTURES))?.settings.api).toBe("http://127.0.0.1:1/api/v1/");
  });

  test("a Proton Pass access token: the command that prints it, and a session folder of the scripts' own in the cache", () => {
    const withToken = proton.replace(
      'manager = "proton-pass"',
      'manager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "amanati", "-w"]',
    );
    const p = parseProfile(withToken, FIXTURES);
    expect(p.secrets.token).toEqual({
      command: ["security", "find-generic-password", "-s", "amanati", "-w"],
      sessionDir: join(cacheDir(), "pass-session"),
    });
    expect(parseProfile(proton, FIXTURES).secrets.token).toBeNull();
    expect(() => parseProfile(proton.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_command = []'), FIXTURES)).toThrow(
      /secrets\.token_command/,
    );
    expect(() =>
      parseProfile(proton.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_command = "print-token"'), FIXTURES),
    ).toThrow(/secrets\.token_command/);
  });

  test("the token's session folder follows the environment the profile was loaded under", async () => {
    const path = join(tempDir(), "profile.toml");
    await Bun.write(path, proton.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_command = ["print-token"]'));
    const p = await loadProfile({ AMANATI_PROFILE: path, XDG_CACHE_HOME: "/elsewhere" });
    expect(p.secrets.token?.sessionDir).toBe("/elsewhere/amanati/pass-session");
  });

  test("the day a token ends: a real day, beside the token it is the day of", () => {
    const withToken = (extra: string): string =>
      proton.replace('manager = "proton-pass"', `manager = "proton-pass"\ntoken_command = ["print-token"]\n${extra}`);
    expect(parseProfile(withToken('token_expires = "2027-11-25"'), FIXTURES).tokenExpires).toBe("2027-11-25");
    expect(parseProfile(withToken(""), FIXTURES).tokenExpires).toBeNull();
    expect(() => parseProfile(withToken('token_expires = "2027-02-30"'), FIXTURES)).toThrow(
      /secrets\.token_expires must be a day as YYYY-MM-DD, got "2027-02-30"/,
    );
    expect(() => parseProfile(withToken('token_expires = "25-11-2027"'), FIXTURES)).toThrow(
      /secrets\.token_expires must be a day as YYYY-MM-DD/,
    );
    expect(() => parseProfile(withToken("token_expires = 2027"), FIXTURES)).toThrow(/secrets\.token_expires must be a non-empty string/);
    expect(() =>
      parseProfile(proton.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_expires = "2027-11-25"'), FIXTURES),
    ).toThrow(/secrets\.token_expires needs secrets\.token_command: it is the day that token ends/);
  });

  test("[dashboard] look names a shipped look, or a file beside the profile; alone it declines nothing, and a look that is not there is refused", () => {
    const withLook = (look: string) => parseProfile(`${proton}\n[dashboard]\nlook = "${look}"\n`, FIXTURES);
    expect(withLook("gruvbox-hard").dashboardLook).toEndWith("/dashboard/looks/gruvbox-hard.json");
    expect(withLook("profile-proton.toml").dashboardLook).toBe(join(FIXTURES, "profile-proton.toml"));
    expect(withLook("gruvbox-hard").dashboardOffer).toBe(true);
    expect(parseProfile(proton, FIXTURES).dashboardLook).toBeNull();
    expect(() => withLook("solarized")).toThrow(
      /dashboard\.look: no look named solarized \(shipped: console, gruvbox-hard\), and no file at /,
    );
  });

  test("with no [browser] chromium, Chromium is looked for where this system keeps it", () => {
    expect(parseProfile(proton, FIXTURES).browser.chromium).toBe(chromiumAt(process.platform, existsSync));
  });

  // D14: a new profile's browser runs on a folder of its own. A profile that names none reads as
  // before, with no such field at all (tests/compat.test.ts holds the whole read).
  test("[browser] user_data_dir: the browser's own profile, an absolute path; absent, no field", () => {
    const own = parseProfile(
      `${proton}\n[browser]\nchromium = "/usr/bin/brave-browser"\nuser_data_dir = "/data/amanati/browser"\n`,
      FIXTURES,
    );
    expect(own.browser).toEqual({
      cdpUrl: "http://127.0.0.1:9333",
      chromium: "/usr/bin/brave-browser",
      userDataDir: "/data/amanati/browser",
    });
    expect(Object.keys(parseProfile(proton, FIXTURES).browser)).toEqual(["cdpUrl", "chromium"]);
    expect(Object.keys(parseProfile(`${proton}\n[browser]\nchromium = "/usr/bin/chromium"\n`, FIXTURES).browser)).toEqual([
      "cdpUrl",
      "chromium",
    ]);
    for (const relative of ["browser", "~/browser", "./browser"]) {
      expect(() => parseProfile(`${proton}\n[browser]\nuser_data_dir = "${relative}"\n`, FIXTURES)).toThrow(
        `browser.user_data_dir must be an absolute path, got "${relative}"`,
      );
    }
  });

  test("1Password takes a token command too: a service account's", async () => {
    const op = await Bun.file(join(FIXTURES, "profile-1password.toml")).text();
    const command = ["secret-tool", "lookup", "service", "parcels"];
    expect(
      parseProfile(op.replace('manager = "1password"', `manager = "1password"\ntoken_command = ${JSON.stringify(command)}`), FIXTURES)
        .secrets,
    ).toMatchObject({ manager: "1password", token: { command } });
  });

  test("the manager must be one the code knows", () => {
    expect(() => parseProfile(proton.replace('"proton-pass"', '"no-such-manager"'), FIXTURES)).toThrow(
      /secrets\.manager must be proton-pass or 1password or bitwarden, got "no-such-manager"/,
    );
  });

  test("references are checked in the manager's form", () => {
    expect(() => parseProfile(proton.replace('manager = "proton-pass"', 'manager = "1password"'), FIXTURES)).toThrow(
      /amazon\.login must be op:\/\/<vault>\/<item>/,
    );
    expect(() => parseProfile(proton.replace('"Test/Boxette"', '"Boxette"'), FIXTURES)).toThrow(
      /forwarders\.boxette\.login must be <vault>\/<item title>/,
    );
  });

  test("a mailbox read through the session's Gmail tools names its address and nothing of a server's", () => {
    const box = (lines: string): string => `${proton}\n[[mailboxes]]\nname = "gmail"\n${lines}\n`;
    const p = parseProfile(box('through = "gmail-tools"\nuser = "ana@gmail.com"'), FIXTURES);
    expect(p.mailboxes.at(-1)).toEqual({ name: "gmail", through: "gmail-tools", user: "ana@gmail.com" });
    expect(p.mailboxes.map(throughGmail)).toEqual([false, false, true]);
    expect(p.mailboxes.map(overImap)).toEqual([true, true, false]);

    const reading = (lines: string) => () => parseProfile(box(lines), FIXTURES);
    expect(reading('through = "imap"\nuser = "ana@gmail.com"')).toThrow('mailboxes[2].through must be "gmail-tools", got "imap"');
    expect(reading('through = "gmail-tools"')).toThrow(/mailboxes\[2\]\.user/);
    expect(reading('through = "gmail-tools"\nuser = "ana@gmail.com"\narchive = "Archive"')).toThrow(/archive/);
    expect(reading('user = "ana@gmail.com"')).toThrow(/mailboxes\[2\]\.imap/);
  });

  test("a mailbox name must be a bare word, and unique", () => {
    expect(() => parseProfile(proton.replace('name = "bridge"', 'name = "my box"'), FIXTURES)).toThrow(/mailboxes\[1\]\.name/);
    expect(() => parseProfile(proton.replace('name = "bridge"', 'name = "mail"'), FIXTURES)).toThrow(/mailbox "mail" twice/);
  });

  test("a cert under ~ resolves against the home directory", () => {
    const p = parseProfile(proton.replace('cert = "bridge-cert.pem"', 'cert = "~/certs/bridge.pem"'), FIXTURES);
    expect(p.mailboxes.filter(overImap)[1]!.cert).toBe(join(homedir(), "certs", "bridge.pem"));
  });

  test("a relative cert resolves against the profile dir, whatever the cwd", async () => {
    const before = process.cwd();
    process.chdir(tempDir());
    try {
      const p = await loadProfile({ AMANATI_PROFILE: join(FIXTURES, "profile-proton.toml") });
      expect(p.mailboxes.filter(overImap)[1]!.cert).toBe(join(FIXTURES, "bridge-cert.pem"));
    } finally {
      process.chdir(before);
    }
  });
});

describe("forwarder tables", () => {
  test("a forwarder table needs only name and room_codes", () => {
    const p = parseProfile(proton, FIXTURES);
    expect(p.forwarders.find((f) => f.id === "other")).toEqual({ id: "other", name: "OtherForwarder", roomCodes: ["OF1234"] });
    expect(() => parseProfile(proton.replace('room_codes = ["OF1234"]', ""), FIXTURES)).toThrow(/forwarders\.other\.room_codes is missing/);
    expect(() => parseProfile(proton.replace('room_codes = ["OF1234"]', 'room_codes = ["OF1234"]\nlogin = "Test/X"'), FIXTURES)).toThrow(
      /forwarders\.other: unknown key "login"/,
    );
  });

  test("room_codes is a non-empty list of strings", () => {
    expect(() => parseProfile(proton.replace('room_codes = ["OF1234"]', 'room_codes = "OF1234"'), FIXTURES)).toThrow(
      /forwarders\.other\.room_codes must be a non-empty list/,
    );
    expect(() => parseProfile(proton.replace('room_codes = ["OF1234"]', "room_codes = [1]"), FIXTURES)).toThrow(
      /room_codes\[0\] must be a non-empty string/,
    );
  });

  test("Boxette's room codes are optional; without its table there are no Boxette settings", () => {
    expect(boxetteOpener.client(parseProfile(proton, FIXTURES))?.settings.roomCodes).toEqual([]);
    const withCode = proton.replace('name = "Boxette"', 'name = "Boxette"\nroom_codes = ["QX4521"]');
    expect(boxetteOpener.client(parseProfile(withCode, FIXTURES))?.settings.roomCodes).toEqual(["QX4521"]);
    const none = proton.replace(/\[forwarders\.boxette\][\s\S]*?(?=\n\[)/, "");
    expect(boxetteOpener.client(parseProfile(none, FIXTURES))).toBeUndefined();
  });

  test("the ledger path is overridable and resolves against the profile dir", () => {
    expect(parseProfile(`${proton}\n[ledger]\npath = "data/ledger.jsonl"\n`, FIXTURES).ledgerPath).toBe(
      join(FIXTURES, "data", "ledger.jsonl"),
    );
    expect(parseProfile(`${proton}\n[ledger]\npath = "~/l.jsonl"\n`, FIXTURES).ledgerPath).toBe(join(homedir(), "l.jsonl"));
  });
});

describe("cache", () => {
  test("the cache folder is made the owner's alone, whichever script makes it first", () => {
    const home = process.env.HOME;
    process.env.HOME = tempDir();
    try {
      const dir = ensureCacheDir();
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    } finally {
      process.env.HOME = home;
    }
  });
});

describe("secrets.account", () => {
  const op = (line: string) =>
    parseProfile(`[secrets]\nmanager = "1password"\n${line}\n\n[declare]\nshipping = false\ngift_cards = false\n`, FIXTURES);

  test("1Password's account, where the user has two: kept as written; absent, the profile reads as it did", () => {
    expect(op('account = "my.1password.eu"').secrets).toEqual({ manager: "1password", token: null, account: "my.1password.eu" });
    expect(op("").secrets).toEqual({ manager: "1password", token: null });
  });

  test("refused where it could be read as an option of op's, and under a manager that has no accounts", () => {
    expect(() => op('account = "--cache=false"')).toThrow(/secrets\.account/);
    expect(() =>
      parseProfile(`[secrets]\nmanager = "proton-pass"\naccount = "me"\n\n[declare]\nshipping = false\ngift_cards = false\n`, FIXTURES),
    ).toThrow("secrets.account is 1Password's: Proton Pass reads one account");
  });
});

type HimalayaConfig = {
  accounts: Record<
    string,
    {
      imap: {
        server: string;
        starttls?: boolean;
        tls?: { cert: string };
        sasl: { plain: { username: string; password: { command: string[] } } };
      };
    }
  >;
};

describe("himalayaConfig", () => {
  // himalaya runs it in the folder the mail search started in: bun's flags keep that folder's
  // bunfig.toml and .env out of the run that reads the password.
  test("a mailbox's password is the guarded read by its name, bun started with BUN_FLAGS: no reference is quoted into the config", async () => {
    const config = Bun.TOML.parse(himalayaConfig(await fixture("profile-proton.toml"))) as HimalayaConfig;
    expect(config.accounts.mail!.imap.sasl.plain.password.command).toEqual([
      process.execPath,
      ...BUN_FLAGS,
      join(SCRIPTS, "secret.ts"),
      "password",
      "mail",
    ]);
    expect(config.accounts.mail!.imap.server).toBe("imaps://imap.example.test:993");
    expect(config.accounts.mail!.imap.sasl.plain.username).toBe("someone@example.test");
  });

  test("Proton Bridge gets STARTTLS and the cert; 1Password's password command is the same script", async () => {
    const pass = Bun.TOML.parse(himalayaConfig(await fixture("profile-proton.toml"))) as HimalayaConfig;
    expect(pass.accounts.bridge!.imap.starttls).toBe(true);
    expect(pass.accounts.bridge!.imap.tls?.cert).toBe(join(FIXTURES, "bridge-cert.pem"));
    expect(pass.accounts.mail!.imap.starttls).toBeUndefined();

    const op = Bun.TOML.parse(himalayaConfig(await fixture("profile-1password.toml"))) as HimalayaConfig;
    expect(op.accounts.mail!.imap.sasl.plain.password.command).toEqual([
      process.execPath,
      ...BUN_FLAGS,
      join(SCRIPTS, "secret.ts"),
      "password",
      "mail",
    ]);
  });

  test("every refusal is a ProfileError", () => {
    expect(() => parseProfile("not toml [", FIXTURES)).toThrow(ProfileError);
  });
});

// himalaya's config is TOML written from these values, which a lone surrogate would break. Bun's
// TOML refuses an escaped one and replaces a raw one, so none reaches it.
test("a lone surrogate never reaches the mailbox values: refused as TOML at load", () => {
  const text = proton.replace(/^search = \[.*$/m, 'search = ["INBOX\\uD800"]');
  expect(() => parseProfile(text, FIXTURES)).toThrow(ProfileError);
  expect(() => parseProfile(text, FIXTURES)).toThrow(/not valid TOML/);
});

describe("forwarder tables", () => {
  test("a new forwarder's table parses through the registry it is given, with no edit to profile.ts", () => {
    const read: unknown[] = [];
    const registry = {
      ...FORWARDER_TABLES,
      parcelo: {
        name: "Parcelo",
        site: "parcelo.example",
        ships: "from nowhere",
        defaults: {},
        questions: [],
        roomCode: "none" as const,
        required: ["login"],
        optional: [],
        parse: (t: Record<string, unknown>) => read.push(t.login),
      },
    };
    const p = parseProfile(`${proton}\n[forwarders.parcelo]\nname = "Parcelo"\nlogin = "Personal/Parcelo"\n`, FIXTURES, "/data", registry);
    expect(read).toEqual(["Personal/Parcelo"]);
    expect(p.forwarders.map((f) => f.id)).toContain("parcelo");
  });

  test("a forwarder with no script takes only its name and room codes", () => {
    expect(() => parseProfile(`${proton}\n[forwarders.parcelo]\nname = "Parcelo"\nlogin = "x"\n`, FIXTURES)).toThrow(
      'forwarders.parcelo: unknown key "login"',
    );
  });
});

describe("rulings as the profile's: [declare] and Boxette's two", () => {
  const without = (key: string): string => proton.replace(new RegExp(`^${key} = .*\\n`, "m"), "");

  test("read as the profile says", () => {
    const p = parseProfile(proton, FIXTURES);
    expect(p.declare).toEqual({ shipping: false, giftCards: false });
    expect(boxetteOpener.client(p)?.settings).toMatchObject({ insuranceTopUp: true, customsService: true });
    const other = parseProfile(
      proton.replace("shipping = false", "shipping = true").replace("customs_service = true", "customs_service = false"),
      FIXTURES,
    );
    expect(other.declare).toEqual({ shipping: true, giftCards: false });
    expect(boxetteOpener.client(other)?.settings.customsService).toBe(false);
  });

  test("no default: a filing forwarder's table without [declare] is refused, naming both keys and what the law counts", () => {
    const bare = proton.replace(/\[declare\]\n(.*\n){2}/, "");
    expect(() => parseProfile(bare, FIXTURES)).toThrow(
      /\[declare\] is required with \[forwarders\.boxette\]: shipping = true or false .*gift_cards = true or false/,
    );
    expect(() => parseProfile(without("gift_cards"), FIXTURES)).toThrow(/declare\.gift_cards is missing/);
    expect(() => parseProfile(without("insurance_top_up"), FIXTURES)).toThrow(/forwarders\.boxette\.insurance_top_up is missing/);
    expect(() => parseProfile(without("customs_service"), FIXTURES)).toThrow(/forwarders\.boxette\.customs_service is missing/);
  });

  test("each is true or false", () => {
    expect(() => parseProfile(proton.replace("shipping = false", 'shipping = "no"'), FIXTURES)).toThrow(
      /declare\.shipping must be true or false/,
    );
    expect(() => parseProfile(proton.replace("insurance_top_up = true", "insurance_top_up = 1"), FIXTURES)).toThrow(
      /forwarders\.boxette\.insurance_top_up must be true or false/,
    );
  });

  test("a profile with no filing forwarder needs no [declare], and may still hold one", () => {
    const mailOnly = '[secrets]\nmanager = "proton-pass"\n\n[forwarders.other]\nname = "Other"\nroom_codes = ["OF1234"]\n';
    expect(parseProfile(mailOnly, FIXTURES).declare).toBeNull();
    expect(parseProfile(`${mailOnly}\n[declare]\nshipping = true\ngift_cards = true\n`, FIXTURES).declare).toEqual({
      shipping: true,
      giftCards: true,
    });
  });
});

describe("what a second user may leave out", () => {
  const minimal =
    '[secrets]\nmanager = "proton-pass"\n\n[declare]\nshipping = true\ngift_cards = true\n\n[forwarders.boxette]\nname = "Boxette"\nlogin = "Personal/Boxette"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = false\ncustoms_service = true\n';

  test("only [secrets] and a forwarder: no Amazon, no mailboxes, no add-on", () => {
    const p = parseProfile(minimal, FIXTURES);
    expect(p.amazon).toBeNull();
    expect(p.mailboxes).toEqual([]);
    expect(p.parts.size).toBe(0);
  });
});
