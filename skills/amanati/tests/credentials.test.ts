import { describe, expect, test } from "bun:test";
import {
  agentIn,
  CredentialError,
  credentialSource as sourceOf,
  loginTemplate,
  passwordCommand as commandOf,
  REASON,
  secretFrom,
  tokenEnv,
  tokenIn,
  useProblem,
  vaultNames,
  type Manager,
  type Token,
  type Use,
} from "../scripts/credentials.ts";
import { passItem } from "./harness.ts";

const SHOP: Use = { sites: ["shop.test"] };
// Without a token, which is every test here but the last group's.
const credentialSource = (manager: Manager, ref: string, use: Use = SHOP) => sourceOf({ manager, token: null }, ref, use);
const passwordCommand = (manager: Manager, ref: string) => commandOf({ manager, token: null }, ref);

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

  test("1Password: op read of username and password, and the item whole for whose it is", () => {
    const s = credentialSource("1password", "op://Private/Boxette");
    expect(s.item).toEqual(["op", "item", "get", "Boxette", "--vault", "Private", "--format", "json"]);
    expect(s.command("login")).toEqual(["op", "read", "op://Private/Boxette/username"]);
    expect(s.command("password")).toEqual(["op", "read", "op://Private/Boxette/password"]);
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

  test("a mailbox password for a client that runs the command itself", () => {
    expect(passwordCommand("proton-pass", "Personal/Mail box")).toEqual([
      "pass-cli",
      "item",
      "view",
      "--vault-name",
      "Personal",
      "--item-title",
      "Mail box",
      "--field",
      "password",
    ]);
    expect(passwordCommand("1password", "op://Private/Mail")).toEqual(["op", "read", "op://Private/Mail/password"]);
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
    expect(op.command("totp")).toEqual(["op", "read", "op://Private/Shop/one-time password?attribute=otp"]);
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

  test("a 1Password login or password is the trimmed output", () => {
    expect(secretFrom(credentialSource("1password", "op://Private/Boxette"), "password", ok("invented-value\n"))).toBe("invented-value");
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
      /Proton Pass Personal\/Boxette is locked: run `pass-cli session unlock` in a terminal of your own, then retry; a token never locks/,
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
      "Proton Pass Parcels/Shop is not the login Me@Example.test: neither its email nor its user name says so. Check which item the profile names for that mailbox, or set the item's user name to it",
    );
    expect(useProblem(box, logins())).not.toBeNull();
  });

  test("a login setup stores says whose it is: a site's by its address, a mailbox's by the login its server takes", () => {
    const stored = (template: string) => passItem(JSON.parse(template) as { email: string; urls: string[] });
    expect(
      useProblem(pass(SHOP), pass(SHOP).identity(stored(loginTemplate("Shop", "me@example.test", "x", { site: "shop.test" })))),
    ).toBeNull();
    expect(JSON.parse(loginTemplate("Mail", "me@example.test", "x", { user: "me@example.test" }))).toMatchObject({
      urls: [],
      email: "me@example.test",
      username: null,
    });
    expect(JSON.parse(loginTemplate("Mail", "me@example.test", "x", { user: "me" }))).toMatchObject({
      urls: [],
      email: "me@example.test",
      username: "me",
    });
    for (const user of ["me@example.test", "me"]) {
      const box = pass({ mailbox: user });
      expect(useProblem(box, box.identity(stored(loginTemplate("Mail", "me@example.test", "x", { user }))))).toBeNull();
    }
  });
});

describe("a Proton Pass access token", () => {
  const token: Token = { command: ["print-token"], sessionDir: "/cache/pass-session" };
  const secrets = { manager: "proton-pass" as const, token };

  test("the item is read by the same command, in the token's own session, with the purpose's reason", () => {
    const s = sourceOf(secrets, "Parcels/Boxette", SHOP);
    expect(s.command("password")).toEqual(credentialSource("proton-pass", "Parcels/Boxette").command("password"));
    expect(s.token).toBe(token);
    expect(tokenEnv(token, "boxette")).toEqual({
      PROTON_PASS_SESSION_DIR: "/cache/pass-session",
      PROTON_PASS_AGENT_REASON: REASON.boxette,
    });
    expect(tokenEnv(token)).toEqual({ PROTON_PASS_SESSION_DIR: "/cache/pass-session" });
  });

  test("a mailbox's password command carries the session and the reason itself: himalaya runs it", () => {
    expect(commandOf(secrets, "Parcels/Mail box")).toEqual([
      "env",
      "PROTON_PASS_SESSION_DIR=/cache/pass-session",
      `PROTON_PASS_AGENT_REASON=${REASON.mail}`,
      "pass-cli",
      "item",
      "view",
      "--vault-name",
      "Parcels",
      "--item-title",
      "Mail box",
      "--field",
      "password",
    ]);
  });

  test("every reason names the skill and fits Proton's 300 characters", () => {
    for (const reason of Object.values(REASON)) {
      expect(reason).toMatch(/^amanati: \S/);
      expect(reason.length).toBeLessThanOrEqual(300);
    }
  });

  test("1Password has no token", () => {
    expect(sourceOf({ manager: "1password", token: null }, "op://Private/Boxette", SHOP).token).toBeNull();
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
    const { keyring } = await import("../scripts/credentials.ts");
    expect(keyring("parcels", "proton-pass", has("security", "secret-tool"))).toMatchObject({
      name: "the Keychain",
      read: ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"],
    });
    const linux = keyring("parcels", "1password", has("secret-tool"))!;
    expect(linux).toMatchObject({
      name: "the keyring",
      read: ["secret-tool", "lookup", "service", "parcels", "account", "1password-token"],
      store: ["secret-tool", "store", "--label", "parcels: 1Password access token", "service", "parcels", "account", "1password-token"],
    });
    // secret-tool keeps every byte of its input: no newline goes in with the token.
    expect(linux.stdin("tok")).toBe("tok");
    expect(keyring("parcels", "proton-pass", has())).toBeNull();
  });
});
