// setup.ts's interview, sealed: answers scripted in place of a terminal, against the stand-ins of
// tests/setup-world.ts. Then the command itself: it takes no piped answer.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writes } from "./fake-boxette.ts";
import { passItem, SCRIPTS } from "./harness.ts";
import {
  ALL_MAIL,
  EXPIRES,
  PASSWORD,
  RENEWED,
  TOKEN,
  TYPED,
  calls,
  folders,
  interview,
  mailItem,
  put,
  registry,
  world,
  written,
  stopWorlds,
  type World,
  OP,
  SECRET_TOOL,
} from "./setup-world.ts";

afterEach(stopWorlds);

// Enter at every question a finished profile still asks: another mailbox, Amazon, the sheet.
// Without the spending-sheet add-on installed the sheet is not asked, and one Enter is left over.
const NO_MORE = ["", "", ""];
const ADDONS = existsSync(join(SCRIPTS, "..", "..", "spending-sheet")) ? 1 : 0;
// The one forwarder of a test's registry, picked off the menu; [declare] at Enter, the law's
// answers; then Boxette's own rulings: its services by their place on its list (113, 39, 203,
// 209 of the stand-in's 2, 39, 113, 201, 203, 209), the top-up and 208.
const PICK = "1";
const LAW = ["", ""];
const RULINGS = ["3 2 5 6", "", ""];

describe("the token", () => {
  test("on a machine with nothing made: the vault, the agent, the token into the Keychain on standard input, a sign-in as proof, then [secrets] with the day Proton lists", async () => {
    const w = world();
    const r = await interview(w, ["proton-pass", "y", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(r.lines).toContain('  ok   vault "Parcels", agent "parcels" and its token in the Keychain: the token signs in');
    expect(written(w)).toEqual({
      secrets: {
        manager: "proton-pass",
        token_command: ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"],
        token_expires: EXPIRES,
      },
    });
    expect(calls(w).filter((c) => !c.includes("[token]"))).toEqual([
      "security find-generic-password -s parcels -a proton-pass-token -w",
      "pass-cli vault list --output json []",
      "pass-cli agent list []",
      "pass-cli vault list --output json []",
      "pass-cli vault create --name Parcels []",
      "pass-cli agent create parcels --expiration 1y --vault Parcels []",
      "security -i",
      'add-generic-password -U -s parcels -a proton-pass-token -l "parcels: Proton Pass access token"',
      "security find-generic-password -s parcels -a proton-pass-token -w",
      "pass-cli agent list []",
      "security find-generic-password -s parcels -a proton-pass-token -w", // the token's first sign-in reads it
    ]);
    // The token is on no command line: the Keychain got it on standard input, pass-cli in its environment.
    expect(calls(w).join("\n")).not.toContain("pst_");
    expect(readFileSync(join(w.state, "keychain"), "utf8").trim()).toBe(TOKEN);
    expect(statSync(w.profile).mode & 0o777).toBe(0o600);
  });

  test("a locked own session stops it before anything is made, saying how to unlock", async () => {
    const w = world();
    put(w, "locked", "");
    const r = await interview(w, ["proton-pass", "y"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "CredentialError: your own Proton Pass session is locked: run `pass-cli session unlock` in a terminal, then run setup again",
    );
    expect(existsSync(w.profile)).toBe(false);
    expect(calls(w).some((c) => c.includes("agent") || c.includes("security -i"))).toBe(false);
  });

  test("a token the Keychain already holds and that signs in is kept: nothing is made, and with the own session locked its day is asked", async () => {
    const w = world();
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    put(w, "locked", "");
    const r = await interview(w, ["proton-pass", "y", "2027-13-01", "2027-06-30", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(r.lines).toContain('  ok   the token in the Keychain signs in and reads "Parcels": kept');
    expect(r.lines).toContain("  2027-13-01 is not a day as YYYY-MM-DD");
    expect((written(w).secrets as Record<string, unknown>).token_expires).toBe("2027-06-30");
    expect(calls(w).some((c) => /agent (create|renew)|vault create|security -i/.test(c))).toBe(false);
  });

  test("a kept token's day left unrecorded is no key at all", async () => {
    const w = world();
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    put(w, "locked", "");
    await interview(w, ["proton-pass", "y", "", ...NO_MORE]);
    expect(written(w).secrets).toEqual({ manager: "proton-pass", token_command: expect.any(Array) });
  });

  test("a kept token that reads another vault is refused, naming --vault", async () => {
    const w = world();
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Elsewhere");
    const r = await interview(w, ["proton-pass", "y"]);
    expect(r.err.trim()).toBe(
      'CredentialError: the token the keyring holds does not read the vault "Parcels": name the vault it reads with --vault',
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("an agent that exists with no token in the Keychain is renewed only on a yes", async () => {
    const w = world();
    put(w, "vaults", "Parcels\n");
    put(w, "agents", `- [id1]: parcels (expires: 2026-12-01)\n`);
    put(w, "token-vault", "Parcels");
    const no = await interview(w, ["proton-pass", "y", "n"]);
    expect(no.err.trim()).toBe(
      "ParcelError: nothing made: delete the agent (`pass-cli agent delete parcels`) or name another vault with --vault, then run setup again",
    );
    expect(calls(w).some((c) => c.includes("agent renew"))).toBe(false);
    expect(no.prompts.at(-1)).toBe(
      'The agent "parcels" exists and the Keychain holds no token of its. Renew it?\n  y  a token of its kept anywhere else stops working\n  n  nothing is made\n[n] >',
    );

    const yes = await interview(w, ["proton-pass", "y", "y", ...NO_MORE]);
    expect(yes.err).toBe("");
    expect(calls(w)).toContain("pass-cli agent renew parcels --expiration 1y []");
    expect(calls(w).some((c) => c.includes("vault create") || c.includes("agent create"))).toBe(false);
    expect(readFileSync(join(w.state, "keychain"), "utf8").trim()).toBe(RENEWED);
  });

  test("a Keychain that does not keep the token is said, and no profile is written", async () => {
    const w = world({ security: `case "$1" in -i) read -r line; exit 1;; *) exit 44;; esac` });
    const r = await interview(w, ["proton-pass", "y"]);
    expect(r.err.trim()).toBe(
      "CredentialError: the keyring did not keep the token (security exited 1): the agent parcels now has a token nothing holds; run setup again and it is renewed",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("on Linux the token goes to libsecret's keyring, every byte of it and no newline, and is read back from there", async () => {
    const w = world({ security: null, "secret-tool": SECRET_TOOL });
    const r = await interview(w, ["proton-pass", "y", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(r.lines).toContain('  ok   vault "Parcels", agent "parcels" and its token in the keyring: the token signs in');
    expect(readFileSync(join(w.state, "keychain"), "utf8")).toBe(TOKEN);
    expect(calls(w)).toContain("secret-tool store --label parcels: Proton Pass access token service parcels account proton-pass-token");
    expect(written(w).secrets).toEqual({
      manager: "proton-pass",
      token_command: ["secret-tool", "lookup", "service", "parcels", "account", "proton-pass-token"],
      token_expires: EXPIRES,
    });
  });

  test("with no keyring on the machine nothing is made: what would be one is named", async () => {
    const w = world({ security: null });
    const r = await interview(w, ["proton-pass", "y"]);
    expect(r.err.trim()).toBe(
      "ParcelError: a token needs a keyring to be kept in, and this machine has none: install libsecret's tools (apt install libsecret-tools, dnf install libsecret, pacman -S libsecret)",
    );
    expect(calls(w)).toEqual([]);
  });

  test("no token: [secrets] is the manager alone, and nothing is asked of either manager", async () => {
    const own = world();
    await interview(own, ["proton-pass", "n", ...NO_MORE]);
    expect(written(own)).toEqual({ secrets: { manager: "proton-pass" } });
    const op = world({ op: OP });
    const r = await interview(op, ["zoho", "1password", "", ...NO_MORE]);
    expect(written(op)).toEqual({ secrets: { manager: "1password" } });
    expect(r.asked.slice(0, 3)).toEqual([
      "? Which password manager holds your logins: proton-pass or 1password?",
      "? Which password manager holds your logins: proton-pass or 1password?",
      "? Read 1Password through a service account's token?",
    ]);
    expect(r.prompts[0]).toEndWith("\n[proton-pass] >");
    expect(r.prompts[2]).toEndWith("\n  n  they use your own op session\n[n] >");
    expect(calls(op)).toEqual([]);
  });

  // The token is the user's to put in the keyring, at that command's own prompt with the echo
  // off: setup never takes it, so it is the same in a terminal and under a harness.
  test("a 1Password service account: the token the keyring holds is proven by a listing under it, and [secrets] reads it from there", async () => {
    const w = world({ op: OP });
    put(w, "keychain", TOKEN);
    const r = await interview(w, ["1password", "y", "2027-03-01", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   the service account's token in the Keychain signs in");
    expect(calls(w)).toEqual([
      "security find-generic-password -s parcels -a 1password-token -w",
      "security find-generic-password -s parcels -a 1password-token -w",
      "op vault list --format json [token]",
    ]);
    expect(written(w).secrets).toEqual({
      manager: "1password",
      token_command: ["security", "find-generic-password", "-s", "parcels", "-a", "1password-token", "-w"],
      token_expires: "2027-03-01",
    });
  });

  test("a keyring with no token of the service account's stops setup with the one command that takes it", async () => {
    const mac = world({ op: OP });
    expect((await interview(mac, ["1password", "y"])).err.trim()).toBe(
      "ParcelError: the Keychain holds no token: in a terminal run `security add-generic-password -U -s parcels -a 1password-token -w`, paste the service account's token at its prompt, then run this again",
    );
    expect(existsSync(mac.profile)).toBe(false);
    const linux = world({ op: OP, security: null, "secret-tool": SECRET_TOOL });
    expect((await interview(linux, ["1password", "y"])).err.trim()).toBe(
      "ParcelError: the keyring holds no token: in a terminal run `secret-tool store --label parcels-1password-token service parcels account 1password-token`, paste the service account's token at its prompt, then run this again",
    );
  });

  test("a token 1Password refuses is said, and no profile is written", async () => {
    const w = world({ op: OP });
    put(w, "keychain", "ops_another");
    const r = await interview(w, ["1password", "y"]);
    expect(r.err.trim()).toBe(
      "CredentialError: 1Password took no sign-in with the service account's token (expired, revoked, or no network): replace the token secrets.token_command prints (reference/credentials.md)",
    );
    expect(existsSync(w.profile)).toBe(false);
  });
});

describe("a profile that exists", () => {
  const EXISTING =
    '# mine: a comment setup must keep\n[secrets]\nmanager = "proton-pass"\n# kept where it is\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\n\n[dashboard]\nurl = "https://example.test/dash"\n';
  const seeded = (text: string): World => {
    const w = world();
    mkdirSync(join(w.dir, "config"));
    writeFileSync(w.profile, text);
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    return w;
  };

  test("a token with under thirty days left is renewed on a yes, and its new day replaces the old", async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const w = seeded(EXISTING.replace('"-w"]\n', `"-w"]\ntoken_expires = "${soon}"\n`));
    put(w, "vaults", "Parcels\n");
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n`);
    const r = await interview(w, ["y", "", "", ""]);
    expect(r.err).toBe("");
    expect(r.prompts[0]).toMatch(
      /^The token: [45] days left \(expires .*\)\. Renew it now\?\n  y  a new one is made\n  n  it stays as it is\n\[y\] >$/,
    );
    expect(calls(w)).toContain("pass-cli agent renew parcels --expiration 1y []");
    expect(readFileSync(w.profile, "utf8")).toContain(`token_expires = "${EXPIRES}"`);
    expect(readFileSync(w.profile, "utf8")).not.toContain(soon);
    expect(readFileSync(join(w.state, "keychain"), "utf8").trim()).toBe(RENEWED);
  });

  test("a service account's token near its end is not setup's to renew: nothing is asked, and nothing is made at Proton Pass", async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const w = seeded(
      `[secrets]\nmanager = "1password"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "1password-token", "-w"]\ntoken_expires = "${soon}"\n`,
    );
    const r = await interview(w, ["", "", ""]);
    expect(r.err).toBe("");
    expect(r.asked.some((q) => q.includes("Renew"))).toBe(false);
    expect(calls(w).filter((c) => c.startsWith("pass-cli"))).toEqual([]);
  });

  test("a profile the scripts refuse stops setup in the refusal's words", async () => {
    const w = seeded('[secrets]\nmanagr = "proton-pass"\n');
    const r = await interview(w, []);
    expect(r.err.trim()).toBe(
      'ProfileError: profile: secrets: unknown key "managr" (known: manager, token_command, token_expires, account)',
    );
  });
});

describe("a forwarder", () => {
  const withToken = (): World => {
    const w = world();
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n`);
    return w;
  };

  test("its login picked off the vault's list by its number, proven by a sign-in, then its table with the shipped settings and the rulings asked; nothing is written at the forwarder", async () => {
    const w = withToken();
    const r = await interview(w, ["proton-pass", "y", PICK, "2", ...LAW, ...RULINGS, ...NO_MORE], { forwarders: registry(w, "none") });
    expect(r.err).toBe("");
    expect(r.prompts[2]).toBe(
      "Which forwarders do you use?\n    1  Boxette (boxette.ge)  from the USA\n  Numbers, spaces between; Enter for none.\n>",
    );
    expect(r.prompts[3]).toBe(
      'Boxette (boxette.ge): which item in "Parcels" holds your login?\n    1  Amazon\n    2  Boxette\n    3  Mail\n  Number or title; "new" to type one in; Enter to skip.\n>',
    );
    expect(calls(w)).toContain("pass-cli item list Parcels --filter-type login --filter-state active --output json [token]");
    expect(r.lines).toContain("  ok   Boxette: signed in, 0 parcels read");
    expect(written(w).declare).toEqual({ shipping: true, gift_cards: true });
    expect((written(w).forwarders as Record<string, unknown>).boxette).toEqual({
      name: "Boxette",
      login: "Parcels/Boxette",
      from_country_id: 2,
      delivery_type_id: 1,
      pickup_office_id: 1,
      api: w.boxetteUrl,
      always_on_services: [113, 39, 203, 209],
      insurance_top_up: true,
      customs_service: true,
    });
    expect(writes(w.boxette.requests)).toEqual([]);
  });

  // 29-11-2026: what is declared is the user's own ruling, so nothing is written as shipped.
  test("the rulings are asked once the login has signed in, the law's or the covering answer first: [declare], then the forwarder's own, its services off its own list by their place on it", async () => {
    const w = withToken();
    const r = await interview(w, ["proton-pass", "y", PICK, "Boxette", "maybe", "n", "n", "2 999", "", "n", "n", ...NO_MORE], {
      forwarders: registry(w, "none"),
    });
    expect(r.err).toBe("");
    expect(r.lines.indexOf("  ok   Boxette: signed in, 0 parcels read")).toBeLessThan(
      r.lines.indexOf("? Declare the shop's shipping charge as part of a parcel's value?"),
    );
    expect(r.asked.slice(4, 7)).toEqual([
      "? Declare the shop's shipping charge as part of a parcel's value?",
      "? Declare the shop's shipping charge as part of a parcel's value?",
      "? Declare what a gift card or store credit paid?",
    ]);
    expect(r.prompts[4]).toBe(
      "Declare the shop's shipping charge as part of a parcel's value?\n  The law counts it (Customs Code Art. 44 §6); 18% VAT starts at 300 GEL.\n  y  items and shipping\n  n  items only\n[y] >",
    );
    expect(r.lines).toContain("  maybe is not y or n");
    // Boxette's own list, its customs service (208) left out, each with the price Boxette gives.
    expect(r.prompts[7]).toBe(
      [
        "Which Boxette services go on every parcel? Its own list and prices.",
        ...[2, 39, 113, 201, 203, 209].map((id, i) => `    ${i + 1}  service ${String(id).padEnd(3)}  $0.00`),
        "  Numbers, spaces between; Enter for none.",
        ">",
      ].join("\n"),
    );
    expect(r.lines).toContain("  999 is not on the list");
    expect(r.asked.slice(9)).toEqual(
      expect.arrayContaining([
        "? When a parcel is worth more than Boxette's insurance covers, pay its extra insurance?",
        "? At 300 GEL or more, have Boxette file the customs declaration?",
      ]),
    );
    expect(written(w).declare).toEqual({ shipping: false, gift_cards: false });
    expect((written(w).forwarders as Record<string, unknown>).boxette).toMatchObject({
      always_on_services: [],
      insurance_top_up: false,
      customs_service: false,
    });
  });

  test("a room code the account itself gives is read from it; one it does not is asked", async () => {
    const read = withToken();
    await interview(read, ["proton-pass", "y", PICK, "Boxette", ...LAW, ...RULINGS, ...NO_MORE], { forwarders: registry(read, "read") });
    expect((written(read).forwarders as Record<string, Record<string, unknown>>).boxette.room_codes).toEqual(["BX5555"]);
    const asked = withToken();
    const r = await interview(asked, ["proton-pass", "y", PICK, "Boxette", "ROOM77", ...LAW, ...RULINGS, ...NO_MORE], {
      forwarders: registry(asked, "asked"),
    });
    expect(r.prompts[4]).toBe("Your room code at Boxette, from the address it gave you to ship to?\n>");
    expect((written(asked).forwarders as Record<string, Record<string, unknown>>).boxette.room_codes).toEqual(["ROOM77"]);
  });

  test("a title the vault lacks is said and asked again, before anything is read; [declare] is not asked again once the profile has it", async () => {
    const w = withToken();
    const r = await interview(w, ["proton-pass", "y", PICK, "Boxete", "Boxette", ...LAW, ...RULINGS, ...NO_MORE], {
      forwarders: registry(w, "none"),
    });
    expect(r.err).toBe("");
    expect(r.lines).toContain('  no login titled "Boxete" in "Parcels"');
    expect(calls(w).filter((c) => c.includes("item view"))).toHaveLength(1);
    expect((written(w).forwarders as Record<string, Record<string, unknown>>).boxette.login).toBe("Parcels/Boxette");
    const again = await interview(w, ["", "", ...NO_MORE], { forwarders: registry(w, "none") });
    expect(again.err).toBe("");
    expect(again.asked.filter((q) => q.includes("Declare"))).toEqual([]);
    expect(again.asked.filter((q) => q.includes("Which forwarders"))).toEqual([]);
  });

  test("of the forwarders on the menu only those picked are asked about; none picked, none is", async () => {
    const two = (w: World): string => `{ ...${registry(w, "none")}, camex: { ...BOXETTE_TABLE, name: "Camex", site: "camex.ge" } }`;
    const one = world();
    const r = await interview(one, ["proton-pass", "n", "2", "", ...NO_MORE], { forwarders: two(one) });
    expect(r.err).toBe("");
    expect(r.asked.filter((q) => q.includes("holds your login?"))).toEqual([
      "? Camex (camex.ge): which item in Proton Pass holds your login?",
    ]);
    const none = world();
    expect(
      (await interview(none, ["proton-pass", "n", "", ...NO_MORE], { forwarders: two(none) })).asked.filter((q) =>
        q.includes("holds your login?"),
      ),
    ).toEqual([]);
  });

  test("a vault with no login in it says so, with where to store one", async () => {
    const w = withToken();
    put(w, "titles", '{"items":[]}');
    const r = await interview(w, ["proton-pass", "y", PICK, "", ...NO_MORE], { forwarders: registry(w, "none") });
    expect(r.prompts[3]).toBe(
      'Boxette (boxette.ge): which item in "Parcels" holds your login?\n  That vault holds no login yet: store it there in Proton Pass, then give its title; "new" to type one in; Enter to skip.\n>',
    );
  });

  test("a login that does not sign in is said and asked again, before any ruling is asked; Enter then leaves the forwarder out and nothing is written", async () => {
    const w = withToken();
    const r = await interview(w, ["proton-pass", "y", PICK, "Parcels/Missing", "", ...NO_MORE], { forwarders: registry(w, "none") });
    expect(r.err).toBe("");
    expect(r.lines).toContain("  FIX  Boxette: could not read the login from Proton Pass Parcels/Missing: Error: no such item");
    expect(r.asked.filter((q) => q.startsWith("? Boxette ("))).toHaveLength(2);
    expect(r.asked.filter((q) => q.includes("Declare") || q.includes("services"))).toEqual([]);
    expect(existsSync(w.profile) ? written(w).declare : undefined).toBeUndefined();
    expect(written(w).forwarders).toBeUndefined();
  });

  // 25-11-2026: answers a question out of step sent four logins to the wrong sites as sign-ins.
  test("a login of another site, or of none, is refused before anything is sent to the forwarder", async () => {
    for (const [urls, said] of [
      [["https://camex.ge/"], "its address is another site's. Check which item the profile names there"],
      [[], "add the site's address to the item"],
    ] as const) {
      const w = withToken();
      put(w, "item", passItem({ email: "test@example.test", password: PASSWORD, urls: [...urls] }));
      const r = await interview(w, ["proton-pass", "y", PICK, "Parcels/Camex", "", ...NO_MORE], { forwarders: registry(w, "none") });
      expect(r.err).toBe("");
      expect(r.lines.find((l) => l.startsWith("  FIX  Boxette: Proton Pass Parcels/Camex"))).toEndWith(said);
      expect(w.boxette.requests).toEqual([]);
      expect(written(w).forwarders).toBeUndefined();
    }
  });

  test("a sign-in kept from an earlier run does not stand in for the login typed", async () => {
    const w = withToken();
    mkdirSync(join(w.dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(w.dir, ".cache", "amanati", "boxette.json"), JSON.stringify({ token: "t", at: new Date().toISOString() }));
    const r = await interview(w, ["proton-pass", "y", PICK, "Parcels/Missing", "", ...NO_MORE], { forwarders: registry(w, "none") });
    expect(r.lines).toContain("  FIX  Boxette: could not read the login from Proton Pass Parcels/Missing: Error: no such item");
    expect(written(w).forwarders).toBeUndefined();
  });

  test('"new" stores a login in the own session, its password on standard input and on no command line', async () => {
    const w = withToken();
    put(w, "vaults", "Parcels\n");
    const r = await interview(w, ["proton-pass", "y", PICK, "new", "me@example.test", ...LAW, ...RULINGS, ...NO_MORE], {
      forwarders: registry(w, "none"),
      typed: [TYPED],
    });
    expect(r.err).toBe("");
    expect(r.asked.slice(4, 6)).toEqual(["? Its email or user name", "?* Its password"]);
    expect(JSON.parse(readFileSync(join(w.state, "stored-login"), "utf8"))).toEqual({
      title: "Boxette",
      username: null,
      email: "me@example.test",
      password: TYPED,
      totp_uri: null,
      urls: ["https://boxette.ge"],
      extra_fields: [],
    });
    expect(calls(w)).toContain("pass-cli item create login --vault-name Parcels --from-template - []");
    expect(calls(w).join("\n")).not.toContain(TYPED);
    expect((written(w).forwarders as Record<string, Record<string, unknown>>).boxette.login).toBe("Parcels/Boxette");
  });

  test("with the own session locked nothing is stored: said, and asked again", async () => {
    const w = withToken();
    put(w, "locked", "");
    const r = await interview(w, ["proton-pass", "y", "2027-01-01", PICK, "new", "", ...NO_MORE], {
      forwarders: registry(w, "none"),
      typed: [TYPED],
    });
    expect(r.lines).toContain(
      "  FIX  your own Proton Pass session is locked: run `pass-cli session unlock` in a terminal, then run setup again",
    );
    expect(r.asked.some((q) => q.startsWith("?*"))).toBe(false);
    expect(existsSync(join(w.state, "stored-login"))).toBe(false);
  });

  test("without a token a reference is typed whole, and 1Password stores nothing", async () => {
    const own = world();
    const r = await interview(own, ["proton-pass", "n", PICK, "Personal/Boxette", ...LAW, ...RULINGS, ...NO_MORE], {
      forwarders: registry(own, "none"),
    });
    expect(r.prompts[3]).toBe(
      'Boxette (boxette.ge): which item in Proton Pass holds your login?\n  As <vault>/<item title>; "new" to type one in; Enter to skip.\n>',
    );
    expect((written(own).forwarders as Record<string, Record<string, unknown>>).boxette.login).toBe("Personal/Boxette");
    const op = world();
    const asked = (await interview(op, ["1password", "", PICK, "", ...NO_MORE], { forwarders: registry(op, "none") })).prompts;
    expect(asked[3]).toBe("Boxette (boxette.ge): which item in 1Password holds your login?\n  As op://<vault>/<item>; Enter to skip.\n>");
  });

  test('without a token a bare title is no reference, and under 1Password "new" is only a word: each is said, asked again, and nothing is written or stored', async () => {
    const own = world();
    const bare = await interview(own, ["proton-pass", "n", PICK, "Bare", "", ...NO_MORE], { forwarders: registry(own, "none") });
    expect(bare.lines).toContain("  FIX  profile: forwarders.boxette.login must be <vault>/<item title>, got Bare");
    expect(written(own).forwarders).toBeUndefined();
    const op = world();
    const r = await interview(op, ["1password", "", PICK, "new", "", ...NO_MORE], { forwarders: registry(op, "none"), typed: [TYPED] });
    expect(r.lines).toContain("  FIX  profile: forwarders.boxette.login must be op://<vault>/<item> without the field, got new");
    expect(r.asked.some((q) => q.startsWith("?*"))).toBe(false);
    expect(calls(op)).toEqual([]);
  });
});

describe("a mailbox", () => {
  const start = ["proton-pass", "n"];

  test("from its address: the published server and login form, the folders the server marks, one envelope from each as proof, and its archive on a yes", async () => {
    const w = world();
    put(w, "folders-provider.json", ALL_MAIL);
    put(w, "item", mailItem("some.one@provider.test", "Some.One"));
    const r = await interview(w, [...start, "Some.One@Provider.Test", "Personal/Mail", "y", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   provider: 2 folders answer");
    expect(written(w).mailboxes).toEqual([
      {
        name: "provider",
        imap: "imaps://imap.provider.test:993",
        user: "Some.One",
        password: "Personal/Mail",
        search: ["Everything", "Bin"],
        archive: "Everything",
      },
    ]);
    expect(r.prompts).toContain(
      'Once an order arrives, move its mail from the inbox to "Everything"?\n  y  moved\n  n  left where it is\n[n] >',
    );
    expect(r.prompts[3]).toBe(
      'Some.One@Provider.Test: which item in Proton Pass holds its password?\n  An app password for Gmail or iCloud; the Bridge\'s for Proton.\n  As <vault>/<item title>; "new" to type one in; Enter to skip.\n>',
    );
    expect(
      calls(w)
        .filter((c) => c.startsWith("himalaya"))
        .map((c) => c.replace(/ -c \S+/, "")),
    ).toEqual([
      "himalaya -a provider --json imap list --all",
      "himalaya -a provider --json envelope list -m Everything -s 1",
      "himalaya -a provider --json envelope list -m Bin -s 1",
    ]);
  });

  test("a second mailbox of one provider is numbered, and archiving is off unless asked for", async () => {
    const w = world();
    put(w, "folders-provider.json", ALL_MAIL);
    put(w, "folders-provider2.json", folders(["INBOX"], ["Archive"], ["Deleted", "\\Trash"]));
    put(w, "item", mailItem("a", "b"));
    const r = await interview(w, [...start, "a@provider.test", "Personal/A", "", "b@provider.test", "Personal/B", "n", ...NO_MORE]);
    expect(r.err).toBe("");
    expect((written(w).mailboxes as Record<string, unknown>[]).map((m) => [m.name, m.search, m.archive])).toEqual([
      ["provider", ["Everything", "Bin"], undefined],
      ["provider2", ["INBOX", "Archive", "Deleted"], undefined],
    ]);
    expect(r.prompts[2]).toBe("A mailbox that gets your order mail: its address? Enter when done.\n>");
    expect(r.prompts).toContain("Another mailbox that gets your order mail: its address? Enter when done (set up: provider).\n>");
  });

  test("a Proton address goes through the Bridge, its certificate read off it and kept beside the profile", async () => {
    const w = world();
    put(w, "folders-proton.json", folders(["Inbox"], ["All Mail", "\\All"], ["Trash", "\\Trash"], ["Archive", "\\Archive"]));
    put(w, "item", mailItem("someone@proton.me"));
    const r = await interview(w, [...start, "someone@proton.me", "Personal/Bridge", "y", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(written(w).mailboxes).toEqual([
      {
        name: "proton",
        imap: "imap://127.0.0.1:1143",
        starttls: true,
        cert: "bridge-cert.pem",
        user: "someone@proton.me",
        password: "Personal/Bridge",
        search: ["All Mail", "Trash"],
        archive: "Archive",
      },
    ]);
    const cert = join(w.dir, "config", "bridge-cert.pem");
    expect(readFileSync(cert, "utf8")).toBe("-----BEGIN CERTIFICATE-----\naW52ZW50ZWQ=\n-----END CERTIFICATE-----\n");
    expect(statSync(cert).mode & 0o777).toBe(0o600);
  });

  test("a Bridge certificate already beside the profile is kept as it is", async () => {
    const w = world();
    put(w, "no-bridge", ""); // and so the Bridge is not asked for one
    mkdirSync(join(w.dir, "config"));
    writeFileSync(join(w.dir, "config", "bridge-cert.pem"), "MINE\n");
    put(w, "folders-pm.json", folders(["INBOX"]));
    put(w, "item", mailItem("someone@pm.me"));
    const r = await interview(w, [...start, "someone@pm.me", "Personal/Bridge", ...NO_MORE]);
    expect(r.err).toBe("");
    expect(readFileSync(join(w.dir, "config", "bridge-cert.pem"), "utf8")).toBe("MINE\n");
    expect((written(w).mailboxes as Record<string, unknown>[])[0]).toMatchObject({ name: "pm", cert: "bridge-cert.pem" });
  });

  test("a Bridge that does not answer is said, and the next address is asked for", async () => {
    const w = world();
    put(w, "no-bridge", "");
    const r = await interview(w, [...start, "someone@proton.me", ...NO_MORE]);
    expect(r.lines).toContain("  FIX  Proton's Bridge did not answer on 127.0.0.1:1143: start it, then give the address again");
    expect(written(w).mailboxes).toBeUndefined();
  });

  test("a provider that publishes nothing is asked for its server; what is not host:port is said", async () => {
    const w = world();
    put(w, "folders-elsewhere.json", folders(["INBOX"]));
    put(w, "item", mailItem("me@elsewhere.test"));
    const r = await interview(w, [
      ...start,
      "me@elsewhere.test",
      "mail.elsewhere.test",
      "me@elsewhere.test",
      "mail.elsewhere.test:143 starttls",
      "Personal/Else",
      ...NO_MORE,
    ]);
    expect(r.err).toBe("");
    expect(r.prompts[3]).toBe(
      'No published settings for elsewhere.test. Its IMAP server, as host:port (add " starttls" after a plain port)?\n>',
    );
    expect(r.lines).toContain("  FIX  that is not host:port");
    expect(written(w).mailboxes).toEqual([
      {
        name: "elsewhere",
        imap: "imap://mail.elsewhere.test:143",
        starttls: true,
        user: "me@elsewhere.test",
        password: "Personal/Else",
        search: ["INBOX"],
      },
    ]);
  });

  test("what is not an address, and a sign-in the server refuses, are each said; nothing is written", async () => {
    const w = world();
    put(w, "item", mailItem("a"));
    const r = await interview(w, [...start, "not-an-address", "a@provider.test", "Personal/A", ...NO_MORE]);
    expect(r.lines).toContain("  not-an-address is not an email address");
    expect(r.lines).toContain("  FIX  himalaya -a provider --json imap failed: Error: authentication failed");
    expect(written(w).mailboxes).toBeUndefined();
  });

  test("an item that is not the mailbox's login is refused before any server is asked", async () => {
    const w = world();
    put(w, "folders-provider.json", ALL_MAIL);
    const r = await interview(w, [...start, "a@provider.test", "Personal/Boxette", ...NO_MORE]);
    expect(r.lines).toContain(
      "  FIX  Proton Pass Personal/Boxette is not the login a: neither its email nor its user name says so. Check which item the profile names for that mailbox, or set the item's user name to it",
    );
    expect(calls(w).filter((c) => c.startsWith("himalaya"))).toEqual([]);
    expect(written(w).mailboxes).toBeUndefined();
  });

  test("an app password typed here is stored under the address, and the mailbox then reads through it", async () => {
    const w = world();
    put(w, "vaults", "Personal\n");
    put(w, "folders-provider.json", ALL_MAIL);
    const r = await interview(w, [...start, "a@provider.test", "new", "Personal", "", ...NO_MORE], { typed: [TYPED] });
    expect(r.err).toBe("");
    expect(JSON.parse(readFileSync(join(w.state, "stored-login"), "utf8"))).toMatchObject({
      title: "a@provider.test (app password)",
      email: "a@provider.test",
      username: "a",
      password: TYPED,
      urls: [],
    });
    expect((written(w).mailboxes as Record<string, unknown>[])[0].password).toBe("Personal/a@provider.test (app password)");
    expect(r.asked).not.toContain("? Its email or user name");
  });
});

describe("Amazon", () => {
  test("a login the profile would refuse is said and asked again, and the profile on disk is never left unreadable", async () => {
    const w = world();
    const r = await interview(w, ["proton-pass", "n", "", "NoVault", "", "", ""]);
    expect(r.err).toBe("");
    expect(r.lines).toContain("  FIX  profile: amazon.login must be <vault>/<item title>, got NoVault");
    expect(written(w)).toEqual({ secrets: { manager: "proton-pass" } });
  });
});

describe("setup.ts itself", () => {
  test("answers that are not typed at a terminal are refused before the first question: nothing is asked of any account", async () => {
    const w = world();
    const proc = Bun.spawn([process.execPath, join(SCRIPTS, "setup.ts")], {
      env: w.env,
      stdin: new TextEncoder().encode("proton-pass\ny\n"),
      stdout: "pipe",
      stderr: "pipe",
    });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err.trim()).toBe(
      "setup: setup asks its questions in a terminal, of you: run it there yourself, never with its answers piped in",
    );
    expect(calls(w)).toEqual([]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("the whole run: --vault names the vault, with its agent and Keychain item after it, and doctor then checks what was written", async () => {
    const w = world();
    const r = await interview(w, ["proton-pass", "y", ...NO_MORE], { argv: ["--vault", "Amanati Rehearsal"] });
    expect(r.err).toBe("");
    expect(calls(w)).toContain("pass-cli agent create amanati-rehearsal --expiration 1y --vault Amanati Rehearsal []");
    expect((written(w).secrets as Record<string, unknown>).token_command).toEqual([
      "security",
      "find-generic-password",
      "-s",
      "amanati-rehearsal",
      "-a",
      "proton-pass-token",
      "-w",
    ]);
    expect(r.out).toMatch(/\ndoctor — /);
    expect(r.lines).toContain("  ok   Proton Pass: the token signs in");
    expect(r.lines.slice(0, 2)).toEqual(["Amanati: setup", ""]);
    expect(r.lines).toContain("── 1 of 4 · Password manager ──".replace("4", String(4 + ADDONS)));
    // No forwarder was picked, so nothing can be filed: doctor says so, and the run does not end on "Set up."
    expect(r.lines).toContain(
      "  FIX  forwarders: the profile has none to file through → `setup.ts add forwarder <id>`, one of boxette, camex, usa2georgia (reference/setup.md)",
    );
    expect(r.lines.slice(-4)).toEqual([
      "1 to fix.",
      "",
      "A line above says FIX: do what it says, then run doctor.ts again.",
      "doctor exited 1",
    ]);
  });

  test("an option it does not know is refused before anything is asked", async () => {
    const w = world();
    const r = await interview(w, [], { argv: ["--valt", "x"] });
    expect(r.err.trim()).toBe("CliError: setup: unknown option --valt (known: --vault)");
    expect(r.asked).toEqual([]);
  });
});
