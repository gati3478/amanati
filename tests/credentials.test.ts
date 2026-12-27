import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CredentialError,
  type Field,
  reasonFor,
  type Token,
  type Use,
  useProblem,
} from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import {
  fieldCommand as opFieldCommand,
  itemCommand as opItemCommand,
} from "../plugin/skills/amanati/scripts/managers/manager-1password.ts";
import {
  agentIn,
  fieldCommand as passFieldCommand,
  itemCommand as passItemCommand,
  tokenEnv,
  tokenIn,
  vaultNames,
} from "../plugin/skills/amanati/scripts/managers/manager-proton-pass.ts";
import { PROVIDERS } from "../plugin/skills/amanati/scripts/managers/managers.ts";
import { secretFrom, credentialSource as sourceOf } from "../plugin/skills/amanati/scripts/managers/secrets.ts";
import { passItem, SCRIPTS } from "./harness.ts";
import { ADDON_ID } from "./addon-words.ts";

const SHOP: Use = { sites: ["shop.test"] };
// The managers whose calls are built from a reference alone.
type ByRef = "proton-pass" | "1password";
const COMMANDS: Record<ByRef, { item: (ref: string) => string[]; command: (ref: string, field: Field) => string[] }> = {
  "proton-pass": { item: passItemCommand, command: passFieldCommand },
  "1password": { item: opItemCommand, command: opFieldCommand },
};
// Without a token, which is every test here but the last group's: the source, with the commands
// its manager's module builds for it, what it reads of an item, and whether stderr means locked.
const credentialSource = (manager: ByRef, ref: string, use: Use = SHOP) => {
  const provider = PROVIDERS[manager];
  return {
    ...sourceOf({ manager, token: null }, ref, use),
    manager,
    item: COMMANDS[manager].item(ref),
    command: (field: Field) => COMMANDS[manager].command(ref, field),
    identity: provider.identity,
    lockedHint: { test: (err: string) => provider.classify(err, false)?.state === "locked" },
  };
};
describe("credentialSource", () => {
  test("Proton Pass: the item whole, in one read, for its login and its password; both lock messages", () => {
    const s = credentialSource("proton-pass", "Personal/Boxette");
    expect(s.manager).toBe("proton-pass");
    expect(s.item).toEqual(["pass-cli", "item", "view", "--vault-name", "Personal", "--item-title", "Boxette", "--output", "json"]);
    expect(s.command("login")).toEqual(s.item);
    expect(s.command("password")).toEqual(s.item);
    expect(s.lockedHint.test("Error: SessionLocked")).toBe(true);
    expect(s.lockedHint.test("Session is locked. Please unlock your session and try again.")).toBe(true);
  });

  test("1Password: the item whole, in one read, for whose it is, its login and its password", () => {
    const s = credentialSource("1password", "op://Private/Boxette");
    expect(s.item).toEqual(["op", "item", "get", "Boxette", "--vault", "Private", "--format", "json", "--reveal"]);
    expect(s.command("login")).toEqual(s.item);
    expect(s.command("password")).toEqual(s.item);
    expect(s.lockedHint.test("[ERROR] account is not signed in")).toBe(true);
  });

  test("a Proton item title may contain spaces and slashes after the vault", () => {
    expect(credentialSource("proton-pass", "Shared/Boxette / main").item.slice(3, 7)).toEqual([
      "--vault-name",
      "Shared",
      "--item-title",
      "Boxette / main",
    ]);
  });

  test("malformed references are refused in the manager's form", () => {
    expect(() => credentialSource("1password", "Private/Boxette")).toThrow(/op:\/\/<vault>\/<item>/);
    expect(() => credentialSource("1password", "op://Private/Boxette/password")).toThrow(/without the field/);
    expect(() => credentialSource("proton-pass", "Boxette")).toThrow(/<vault>\/<item title>/);
  });
});

describe("one-time codes", () => {
  const pass = credentialSource("proton-pass", "Personal/Amazon");
  const op = credentialSource("1password", "op://Private/Shop");
  const ok = (stdout: string) => ({ code: 0, out: stdout, err: "" });
  const SEED_URI = "otpauth://totp/Shop?secret=INVENTEDSEED";

  test("each manager's command", () => {
    expect(pass.command("totp")).toEqual([
      "pass-cli",
      "item",
      "totp",
      "--vault-name",
      "Personal",
      "--item-title",
      "Amazon",
      "--output",
      "json",
    ]);
    expect(op.command("totp")).toEqual(["op", "item", "get", "Shop", "--vault", "Private", "--otp"]);
  });

  test("Proton prints JSON: only the code is taken", () => {
    expect(secretFrom(pass, "totp", ok(JSON.stringify({ totp: "123456", totp_uri: SEED_URI })))).toBe("123456");
    expect(secretFrom(op, "totp", ok("654321\n"))).toBe("654321");
  });

  test("output without a usable code is refused without quoting it", () => {
    for (const stdout of [JSON.stringify({ totp_uri: SEED_URI }), `not json ${SEED_URI}`, JSON.stringify({ totp: SEED_URI })]) {
      const failure = (() => {
        try {
          return secretFrom(pass, "totp", ok(stdout));
        } catch (e) {
          return e;
        }
      })();

      expect(failure).toBeInstanceOf(CredentialError);
      expect((failure as Error).message).not.toContain("INVENTEDSEED");
    }
  });
});

describe("secretFrom", () => {
  const pass = credentialSource("proton-pass", "Personal/Boxette");

  const ok = (out: string) => ({ code: 0, out, err: "" });

  test("a Proton login and password come out of the item; a login with no email is its user name", () => {
    const item = ok(passItem({ email: " me@example.test ", username: "me", password: "invented-value" }));
    expect(secretFrom(pass, "login", item)).toBe("me@example.test");
    expect(secretFrom(pass, "password", item)).toBe("invented-value");
    expect(secretFrom(pass, "login", ok(passItem({ username: "me", password: "x" })))).toBe("me");
  });

  test("a 1Password login or password is the item's own field, by its id or its purpose, whatever else the item holds", () => {
    const s = credentialSource("1password", "op://Private/Boxette");
    const item = JSON.stringify({
      fields: [
        { id: "notesPlain", purpose: "NOTES", value: "a note" },
        { id: "x2", label: "password", value: "a custom field of that label" },
        { id: "x3", label: "username", value: "a custom field of that label" },
        { id: "username", purpose: "USERNAME", value: "me@example.test" },
        { id: "x1", purpose: "PASSWORD", value: "invented-value" },
      ],
    });
    expect(secretFrom(s, "password", ok(item))).toBe("invented-value");
    expect(secretFrom(s, "login", ok(item))).toBe("me@example.test");
    for (const out of [
      "invented-value\n",
      "null",
      "[]",
      JSON.stringify({ fields: "invented-value" }),
      JSON.stringify({ fields: [{ id: "password" }] }),
    ]) {
      expect(() => secretFrom(s, "password", ok(out))).toThrow("1Password op://Private/Boxette has no password");
    }
  });

  test("what is not a login item has neither, and is not quoted", () => {
    for (const out of [
      "not json invented-value",
      JSON.stringify({ item: { content: { content: { Note: { text: "invented-value" } } } } }),
      "null",
    ]) {
      expect(() => secretFrom(pass, "password", ok(out))).toThrow(/^Proton Pass Personal\/Boxette has no password$/);
    }
  });

  test("a locked session maps to the unlock instruction", () => {
    expect(() => secretFrom(pass, "password", { code: 1, out: "", err: "Error: SessionLocked" })).toThrow(
      /Proton Pass Personal\/Boxette is locked: run `pass-cli session unlock` in a terminal of your own, then run this again/,
    );
  });

  test("any other failure quotes the first line of stderr", () => {
    // Seen 20-11-2026, pass-cli 2.7.1 after its session ended: the line as printed, colour codes and all.
    const signedOut =
      "\u001b[2m2026-11-20T19:56:48.367110Z\u001b[0m \u001b[31mERROR\u001b[0m \u001b[2mpass-cli/src/main.rs\u001b[0m\u001b[2m:\u001b[0m\u001b[2m360:\u001b[0m Command is not logout there is no session";
    expect(() => secretFrom(pass, "login", { code: 1, out: "", err: signedOut })).toThrow(
      /^Proton Pass is signed out: run `pass-cli login` in a terminal, then run this again$/,
    );
    expect(() => secretFrom(pass, "login", { code: 1, out: "", err: "item not found\nmore" })).toThrow(
      /could not read the login from Proton Pass Personal\/Boxette: item not found$/,
    );
  });

  test("empty output is no secret", () => {
    expect(() => secretFrom(pass, "password", { code: 0, out: "\n", err: "" })).toThrow(/has no password/);
    expect(() => secretFrom(pass, "login", ok(passItem({ password: "x" })))).toThrow(/has no login/);
  });
});

// The guard of 26-11-2026: an item is handed out only for the use it says it is for.
describe("whose login an item is", () => {
  const pass = (use: Use) => credentialSource("proton-pass", "Parcels/Shop", use);
  const hosts = (...h: string[]) => ({ hosts: h, logins: [] });
  const logins = (...l: string[]) => ({ hosts: [], logins: l });

  test("Proton Pass: the hosts of the item's addresses, its email and its user name", () => {
    const said = pass(SHOP).identity(
      passItem({
        email: "me@example.test",
        username: "me",
        password: "x",
        urls: ["https://Account.Shop.test/sign-in?next=1", "http://shop.test:8080", "shop.test/login", "otpauth://totp/x", ""],
      }),
    );
    expect(said).toEqual({ hosts: ["account.shop.test", "shop.test", "shop.test"], logins: ["me@example.test", "me"] });
    expect(pass(SHOP).identity(passItem({ password: "x" }))).toEqual({ hosts: [], logins: [] });
  });

  test("1Password: the hosts of the item's websites and its username field", () => {
    const item = {
      urls: [{ primary: true, href: "https://www.shop.test/" }, { href: "shop.test" }, {}],
      fields: [
        { id: "username", purpose: "USERNAME", value: "me@example.test" },
        { id: "password", purpose: "PASSWORD", value: "x" },
        { id: "notesPlain" },
      ],
    };
    expect(credentialSource("1password", "op://Private/Shop").identity(JSON.stringify(item))).toEqual({
      hosts: ["www.shop.test", "shop.test"],
      logins: ["me@example.test"],
    });
  });

  test("what is not an item says nothing of itself", () => {
    for (const out of [
      "not json",
      "null",
      "[]",
      JSON.stringify({ item: { content: { content: { Note: {} } } } }),
      JSON.stringify({ item: { content: { content: { Login: { urls: "https://shop.test", email: 7 } } } } }),
    ]) {
      expect(pass(SHOP).identity(out)).toEqual({ hosts: [], logins: [] });
      expect(credentialSource("1password", "op://Private/Shop").identity(out)).toEqual({ hosts: [], logins: [] });
    }
  });

  test("a site's login carries an address of the site or of a host under it", () => {
    expect(useProblem(pass(SHOP), hosts("shop.test"))).toBeNull();
    expect(useProblem(pass(SHOP), hosts("elsewhere.test", "api.shop.test"))).toBeNull();
    expect(useProblem(pass({ sites: ["shop.test", "shop.example"] }), hosts("www.shop.example"))).toBeNull();
  });

  test("another site's login is refused, a look-alike host included, in words that quote none of the item", () => {
    for (const host of ["elsewhere.test", "notshop.test", "shop.test.elsewhere.test", "test", "shop.tes"]) {
      expect(useProblem(pass(SHOP), hosts(host))).toBe(
        "Proton Pass Parcels/Shop is not the login for shop.test: its address is another site's. Check which item the profile names there",
      );
    }
  });

  test("an item with no address proves nothing and is refused (ruled 26-11-2026)", () => {
    expect(useProblem(pass({ sites: ["shop.test", "shop.example"] }), logins("me@shop.test"))).toBe(
      "Proton Pass Parcels/Shop carries no address, so nothing says it is the login for shop.test, shop.example: add the site's address to the item",
    );
  });

  test("a mailbox's login is the item's email or user name, in any case; its address counts for nothing", () => {
    const box = pass({ mailbox: "Me@Example.test" });
    expect(useProblem(box, logins("other@example.test", "me@example.TEST"))).toBeNull();
    expect(useProblem(box, { hosts: ["example.test"], logins: ["me"] })).toBe(
      "Proton Pass Parcels/Shop is not the login of Me@Example.test: neither its email nor its user name says so. Name the right item for that mailbox; only if this is its item, set the item's user name to the address",
    );
    expect(useProblem(box, logins())).not.toBeNull();
  });
});

describe("a Proton Pass access token", () => {
  const token: Token = { command: ["print-token"], sessionDir: "/cache/pass-session" };
  const secrets = { manager: "proton-pass" as const, token };

  test("the item is read by the same command, in the token's own session, with the purpose's reason", () => {
    const s = sourceOf(secrets, "Parcels/Boxette", SHOP);
    expect(COMMANDS[secrets.manager].command(s.ref, "password")).toEqual(
      credentialSource("proton-pass", "Parcels/Boxette").command("password"),
    );
    expect(s.secrets.token).toBe(token);
    expect(tokenEnv(token, { forwarder: "boxette" })).toEqual({
      PROTON_PASS_SESSION_DIR: "/cache/pass-session",
      PROTON_PASS_AGENT_REASON: "amanati: sign in to Boxette",
    });
    expect(tokenEnv(token)).toEqual({ PROTON_PASS_SESSION_DIR: "/cache/pass-session" });
  });

  // A token's log is read by the user: a reason's wording is theirs to recognise, so each is pinned.
  test("a reason is built from the purpose: a forwarder's from its table's name, an add-on's from its id", () => {
    expect(Object.keys(FORWARDER_TABLES).map((id) => reasonFor({ forwarder: id }))).toEqual([
      "amanati: sign in to Boxette",
      "amanati: sign in to Camex",
      "amanati: sign in to USA2Georgia",
    ]);
    expect(reasonFor("amazon")).toBe("amanati: sign in to Amazon to read an order");
    expect(reasonFor("mail")).toBe("amanati: read a mailbox for order mail");
    expect(reasonFor({ addon: "invented-addon" })).toBe("amanati: the add-on invented-addon");
  });

  test("every reason names the skill and fits Proton's 300 characters", () => {
    const purposes = [
      ...Object.keys(FORWARDER_TABLES).map((id) => ({ forwarder: id })),
      { addon: "invented-addon" },
      "amazon",
      "mail",
    ] as const;
    for (const reason of purposes.map(reasonFor)) {
      expect(reason).toMatch(/^amanati: \S/);
      expect(reason.length).toBeLessThanOrEqual(300);
    }
  });

  test("credentials.ts names no forwarder and no add-on: a new one edits nothing here", () => {
    const code = readFileSync(join(SCRIPTS, "managers/credentials.ts"), "utf8").toLowerCase();
    const named = [...Object.entries(FORWARDER_TABLES).flatMap(([id, t]) => [id, t.name.toLowerCase()]), ADDON_ID];
    expect(named.filter((word) => code.includes(word))).toEqual([]);
  });

  test("1Password has no token", () => {
    expect(sourceOf({ manager: "1password", token: null }, "op://Private/Boxette", SHOP).secrets.token).toBeNull();
  });
});

describe("what setup reads of Proton Pass", () => {
  const LISTING = "- [id1]: parcels-old (expires: 2026-12-01)\n- [id2]: parcels (expires: 2027-11-25)\n- [id3]: undated\n";

  test("an agent's own line, by its whole name: its day when the line carries one", () => {
    expect(agentIn(LISTING, "parcels")).toEqual({ listed: true, expires: "2027-11-25" });
    expect(agentIn(LISTING, "parcels-old")).toEqual({ listed: true, expires: "2026-12-01" });
    expect(agentIn(LISTING, "undated")).toEqual({ listed: true, expires: null });
    expect(agentIn(LISTING, "parcel")).toEqual({ listed: false, expires: null });
    expect(agentIn("", "parcels")).toEqual({ listed: false, expires: null });
    expect(agentIn(LISTING, "")).toEqual({ listed: false, expires: null });
  });

  test("the token out of what agent create and renew print, in either form, and nothing around it", () => {
    expect(tokenIn('{"token":"PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_invented::key"}')).toBe("pst_invented::key");
    expect(tokenIn("PROTON_PASS_PERSONAL_ACCESS_TOKEN=pst_invented::key\n")).toBe("pst_invented::key");
    expect(tokenIn("Error: no agent")).toBe("");
  });

  test("vault names out of a listing; anything else is none", () => {
    expect(vaultNames('{"vaults":[{"name":"A","share_id":"x"},{"name":"B c"},{"other":1}]}')).toEqual(["A", "B c"]);
    expect(vaultNames("not json")).toEqual([]);
  });
});

describe("where a token is kept", () => {
  const has =
    (...bins: string[]) =>
    (bin: string): boolean =>
      bins.includes(bin);

  test("the macOS Keychain where `security` is, libsecret's secret-tool where it is not, and nowhere otherwise", async () => {
    const { keyring } = await import("../plugin/skills/amanati/scripts/managers/credentials.ts");
    expect(keyring("parcels", PROVIDERS["proton-pass"], has("security", "secret-tool"))).toMatchObject({
      name: "the Keychain",
      read: ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"],
    });
    const linux = keyring("parcels", PROVIDERS["1password"], has("secret-tool"))!;
    expect(linux).toMatchObject({
      name: "the keyring",
      read: ["secret-tool", "lookup", "service", "parcels", "account", "1password-token"],
      store: ["secret-tool", "store", "--label", "parcels: 1Password access token", "service", "parcels", "account", "1password-token"],
    });
    // secret-tool keeps every byte of its input: no newline goes in with the token.
    expect(linux.stdin("tok")).toBe("tok");
    expect(linux.byHand("the token")).toBe(
      "in a terminal run `secret-tool store --label parcels-1password-token service parcels account 1password-token`, paste the token at its prompt",
    );
    expect(keyring("parcels", PROVIDERS["proton-pass"], has())).toBeNull();
  });

  test("a read that finds no item says there is no token; one the keyring could not make is an error, with its reason", async () => {
    const { holdsToken, keyring } = await import("../plugin/skills/amanati/scripts/managers/credentials.ts");
    const mac = keyring("parcels", PROVIDERS["proton-pass"], has("security"))!;
    const linux = keyring("parcels", PROVIDERS["proton-pass"], has("secret-tool"))!;
    const failed = (code: number, err: string) => ({ code, out: "", err });
    expect(holdsToken(mac, { code: 0, out: "tok\n", err: "" })).toBe(true);
    expect(
      holdsToken(mac, failed(44, "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n")),
    ).toBe(false);
    expect(holdsToken(linux, failed(1, ""))).toBe(false);
    // A library's own warning is no word of secret-tool's.
    expect(holdsToken(linux, failed(1, "(process:12): dconf-WARNING **: invented\n"))).toBe(false);
    const refused = (name: string, why: string): string => `${name} cannot be read (${why}): unlock it, or start it, then run this again`;
    expect(() => holdsToken(mac, failed(36, "security: User interaction is not allowed.\nmore"))).toThrow(
      refused("the Keychain", "security: User interaction is not allowed."),
    );
    expect(() => holdsToken(mac, failed(1, ""))).toThrow(refused("the Keychain", "security exited 1"));
    expect(() => holdsToken(linux, failed(1, "(process:12): dconf-WARNING **: invented\nsecret-tool: no bus\n"))).toThrow(
      refused("the keyring", "secret-tool: no bus"),
    );
    expect(() => holdsToken(linux, failed(127, ""))).toThrow(refused("the keyring", "secret-tool exited 127"));
  });
});
