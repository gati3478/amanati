// setup.ts's named commands: each answer under a flag of its own, so none can land on another
// question, and no terminal. A harness drives them, one fact a command. On the stand-ins of
// tests/setup-world.ts; `set` on its first two keys is in tests/setup-set.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writes } from "./fake-boxette.ts";
import { install } from "../scripts/machine.ts";
import { passItem, runScript } from "./harness.ts";
import {
  ALL_MAIL,
  BW,
  EXPIRES,
  OP,
  PASS_CLI,
  PASSWORD,
  RENEWED,
  SECRET_TOOL,
  TOKEN,
  calls,
  folders,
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
const LAW = ["--shipping", "y", "--gift-cards", "n"];
const IN_PARCELS = ["--vault", "Parcels"];
const MINT = ["add", "secrets", "--manager", "proton-pass", "--token", "y", ...IN_PARCELS];
const SERVICE_ACCOUNT = ["add", "secrets", "--manager", "1password", "--token", "y"];
const BW_SESSION = ["add", "secrets", "--manager", "bitwarden", "--token", "y"];
const MADE = /agent (create|renew)|vault create|security -i/;
const TOKEN_SECRETS = `[secrets]\nmanager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\ntoken_expires = "${EXPIRES}"\n`;
const STOPPED = "needs an answer. Put the question to the user, then run it again with every flag.";

function seeded(text: string, bins: Record<string, string | null> = {}): World {
  const w = world(bins);
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, text);
  return w;
}

// A token made before: the keyring holds it, it signs in, and it reads `vault`.
function holding(w: World, vault = "Parcels"): World {
  put(w, "keychain", TOKEN);
  put(w, "token", TOKEN);
  put(w, "token-vault", vault);
  put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n`);
  return w;
}

// A question a stop names, under its flag, as the stop puts it.
const stated = (flag: string, ...lines: string[]): string => [`--${flag}`, ...lines.map((l) => `  ${l}`)].join("\n");

const text = (w: World): string => readFileSync(w.profile, "utf8");
const live = (w: World, api: string): string => text(w).replace("customs_service = true\n", `customs_service = true\napi = "${api}"\n`);

describe("add secrets", () => {
  test("the manager alone, for the user's own session: one whose program is not installed is refused, and nothing is written", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "1password", "--token", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toStartWith("setup: op is not installed (the profile's manager is 1Password)");
    expect(existsSync(w.profile)).toBe(false);

    // Installed, and its app not unlocked for the CLI: said, and still nothing is written.
    const locked = world({ op: OP });
    const shut = await named(locked, ["add", "secrets", "--manager", "1password", "--token", "n"]);
    expect(shut.err.trim()).toStartWith("setup: 1Password is not signed in: unlock the 1Password app");
    expect(existsSync(locked.profile)).toBe(false);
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
        "  Give the scripts a read-only token of their own?",
        '    It reads the vault "Amanati" alone: every login must sit there.',
        "    y  they work while Proton Pass is locked",
        "    n  they read through your own session, while it is unlocked",
      ].join("\n"),
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("an answer that is no answer is said once, never asked again and never read as Enter", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "no-such-manager", "--token", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: --manager "no-such-manager" is no answer to:\n\n--manager\n  Which password manager holds your logins: proton-pass or 1password or bitwarden?',
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a token the keyring already holds and that signs in is kept: nothing is made, and with the user's session locked its day is the answer under --expires", async () => {
    const w = holding(world());
    put(w, "locked", "");
    const kept = '  ok   the token in the Keychain signs in and reads "Parcels": kept';
    const asked = await named(w, MINT);
    expect(asked.code).toBe(1);
    expect(asked.lines).toEqual([kept]);
    expect(asked.err.trim()).toBe(
      `setup: add secrets ${STOPPED}\n\n${stated("expires", "The day that token ends, as YYYY-MM-DD? Empty leaves it unrecorded.")}`,
    );
    expect(existsSync(w.profile)).toBe(false);

    const wrong = await named(w, [...MINT, "--expires", "2027-13-01"]);
    expect(wrong.lines).toEqual([kept, "  2027-13-01 is not a day as YYYY-MM-DD"]);
    expect(wrong.err.trim()).toStartWith('setup: --expires "2027-13-01" is no answer to:');
    expect(existsSync(w.profile)).toBe(false);

    const r = await named(w, [...MINT, "--expires", "2027-06-30"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect((written(w).secrets as Record<string, unknown>).token_expires).toBe("2027-06-30");
    expect(calls(w).some((c) => MADE.test(c))).toBe(false);
  });

  test("a kept token's day given empty is no key at all", async () => {
    const w = holding(world());
    put(w, "locked", "");
    const r = await named(w, [...MINT, "--expires", ""]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(w).secrets).toEqual({ manager: "proton-pass", token_command: expect.any(Array) });
  });

  test("a kept token that reads another vault is refused, naming --vault, and no profile is written", async () => {
    const w = holding(world(), "Elsewhere");
    const r = await named(w, MINT);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('setup: the token the keyring holds does not read the vault "Parcels": name the vault it reads with --vault');
    expect(existsSync(w.profile)).toBe(false);
  });

  test("an agent that exists with no token in the keyring is renewed only on a yes under --renew; without one it is asked by name", async () => {
    const w = world();
    put(w, "vaults", "Parcels\n");
    put(w, "agents", "- [id1]: parcels (expires: 2026-12-01)\n");
    put(w, "token-vault", "Parcels");
    const asked = await named(w, MINT);
    expect(asked.err.trim()).toBe(
      `setup: add secrets ${STOPPED}\n\n${stated(
        "renew",
        'The agent "parcels" exists and the Keychain holds no token of its. Renew it?',
        "  y  a token of its kept anywhere else stops working",
        "  n  nothing is made",
      )}`,
    );
    const no = await named(w, [...MINT, "--renew", "n"]);
    expect(no.code).toBe(1);
    expect(no.err.trim()).toBe(
      "setup: nothing made: name another vault with --vault, or delete the agent (`pass-cli agent delete parcels`) and run this again",
    );
    expect(calls(w).some((c) => c.includes("agent renew"))).toBe(false);
    expect(existsSync(w.profile)).toBe(false);

    const yes = await named(w, [...MINT, "--renew", "y"]);
    expect([yes.err, yes.code]).toEqual(["", 0]);
    expect(calls(w)).toContain("pass-cli agent renew parcels --expiration 1y []");
    expect(calls(w).some((c) => c.includes("vault create") || c.includes("agent create"))).toBe(false);
    expect(readFileSync(join(w.state, "keychain"), "utf8").trim()).toBe(RENEWED);
  });

  test("a made token that signs in nowhere is said, and no profile is written", async () => {
    const refused = 'echo "Error: Error in personal access token login flow" >&2; exit 1';
    const w = world({ "pass-cli": `if [ -n "$PROTON_PASS_SESSION_DIR" ] && [ "$1" = login ]; then ${refused}; fi\n${PASS_CLI}` });
    const r = await named(w, MINT);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass took no sign-in with the token (expired, revoked, or no network): Error: Error in personal access token login flow; `setup.ts add secrets --renew y` renews it, with your own Proton Pass session unlocked",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a Keychain that does not keep the token is said, and no profile is written", async () => {
    const w = world({ security: `case "$1" in -i) read -r line; exit 1;; *) exit 44;; esac` });
    const r = await named(w, MINT);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: the keyring did not keep the token (security exited 1): the agent parcels now has a token nothing holds; run this again and it is renewed",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("on Linux the token goes to libsecret's keyring, every byte of it and no newline, and is read back from there", async () => {
    const w = world({ security: null, "secret-tool": SECRET_TOOL });
    const r = await named(w, MINT);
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
    const r = await named(w, MINT);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: a token needs a keyring to be kept in, and this machine has none: install libsecret's tools (apt install libsecret-tools, dnf install libsecret, pacman -S libsecret)",
    );
    expect(calls(w)).toEqual([]);
    expect(existsSync(w.profile)).toBe(false);
  });

  test("--vault names the vault, with its agent and Keychain item after it", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "proton-pass", "--token", "y", "--vault", "Amanati Rehearsal"]);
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
  });

  // The token is the user's to put in the keyring, at that command's own prompt with the echo
  // off: setup never takes it.
  test("a 1Password service account: the token the keyring holds is proven by a listing under it, and [secrets] reads it from there", async () => {
    const w = world({ op: OP });
    put(w, "keychain", TOKEN);
    const r = await named(w, [...SERVICE_ACCOUNT, "--expires", "2027-03-01"]);
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   the service account's token in the Keychain signs in");
    expect(calls(w)).toEqual([
      "security find-generic-password -s amanati -a 1password-token -w",
      "security find-generic-password -s amanati -a 1password-token -w",
      "op vault list --format json [token]",
    ]);
    expect(written(w).secrets).toEqual({
      manager: "1password",
      token_command: ["security", "find-generic-password", "-s", "amanati", "-a", "1password-token", "-w"],
      token_expires: "2027-03-01",
    });
  });

  test("a keyring with no token of the service account's stops setup with the one command that takes it", async () => {
    const mac = world({ op: OP });
    expect((await named(mac, SERVICE_ACCOUNT)).err.trim()).toBe(
      "setup: the Keychain holds no token: in a terminal run `security add-generic-password -U -s amanati -a 1password-token -w`, paste the service account's token at its prompt, then run this again",
    );
    expect(existsSync(mac.profile)).toBe(false);
    const linux = world({ op: OP, security: null, "secret-tool": SECRET_TOOL });
    expect((await named(linux, SERVICE_ACCOUNT)).err.trim()).toBe(
      "setup: the keyring holds no token: in a terminal run `secret-tool store --label amanati-1password-token service amanati account 1password-token`, paste the service account's token at its prompt, then run this again",
    );
    expect(existsSync(linux.profile)).toBe(false);
  });

  test("a token 1Password refuses is said, and no profile is written", async () => {
    const w = world({ op: OP });
    put(w, "keychain", "ops_another");
    const r = await named(w, [...SERVICE_ACCOUNT, "--expires", "2027-03-01"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: 1Password took no sign-in with the service account's token (expired, revoked, or no network): replace the token secrets.token_command prints",
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  // Bitwarden makes setup no token either: the session `bw unlock --raw` prints is the user's to
  // put in the keyring, and it has no day to end on, so no day is asked for.
  test("a Bitwarden session: the one the keyring holds is proven by one `bw status` under it, and [secrets] reads it from there", async () => {
    const w = world({ bw: BW });
    put(w, "keychain", TOKEN);
    const r = await named(w, BW_SESSION);
    expect(r.err).toBe("");
    expect(r.lines).toContain("  ok   the session from `bw unlock --raw` in the Keychain signs in");
    expect(calls(w)).toEqual([
      "security find-generic-password -s amanati -a bitwarden-token -w",
      "security find-generic-password -s amanati -a bitwarden-token -w",
      "bw status [session]",
    ]);
    expect(written(w).secrets).toEqual({
      manager: "bitwarden",
      token_command: ["security", "find-generic-password", "-s", "amanati", "-a", "bitwarden-token", "-w"],
    });
  });

  test("a keyring with no Bitwarden session, or one that has ended, stops setup with what to do, and no profile is written", async () => {
    const none = world({ bw: BW });
    expect((await named(none, BW_SESSION)).err.trim()).toBe(
      "setup: the Keychain holds no token: in a terminal run `security add-generic-password -U -s amanati -a bitwarden-token -w`, paste the session from `bw unlock --raw` at its prompt, then run this again",
    );
    expect(existsSync(none.profile)).toBe(false);

    const ended = world({ bw: BW });
    put(ended, "keychain", "another-session");
    expect((await named(ended, BW_SESSION)).err.trim()).toBe(
      "setup: Bitwarden does not open to the scripts' session (ended by `bw lock`, `bw logout` or a new `bw unlock`): replace the session secrets.token_command prints (a new `bw unlock --raw`)",
    );
    expect(existsSync(ended.profile)).toBe(false);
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

  test("a token's day not yet recorded goes in as one line under [secrets]; every other byte stays", async () => {
    const had =
      '# mine: a comment setup must keep\n[secrets]\nmanager = "proton-pass"\n# kept where it is\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\n\n[dashboard]\nurl = "https://example.test/dash"\n';
    const w = holding(seeded(had));
    const r = await named(w, ["add", "secrets", ...IN_PARCELS]);
    expect(r.err).toBe("");
    expect(text(w)).toBe(had.replace('"-w"]\n', `"-w"]\ntoken_expires = "${EXPIRES}"\n`));
  });

  // A profile whose token reads "Parcels", its day `expires`, with the agent "parcels" listed.
  const onParcels = (expires: string, signsIn = true): World => {
    const w = seeded(
      `[secrets]\nmanager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\ntoken_expires = "${expires}"\n`,
    );
    for (const [name, value] of [
      ["keychain", TOKEN],
      ["token", signsIn ? TOKEN : "pst_invented::ended"],
      ["token-vault", "Parcels"],
      ["vaults", "Parcels\n"],
      ["agents", `- [id1]: parcels (expires: ${EXPIRES})\n`],
    ]) {
      put(w, name, value);
    }

    return w;
  };
  const daysOn = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const made = (w: World): string[] => calls(w).filter((c) => /vault create|agent renew|agent create/.test(c));

  test("with no --vault the agent renewed is the one of the vault the token reads, and no vault is made", async () => {
    const w = onParcels(daysOn(5));
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   the token is renewed", `The profile is ${w.profile}.`]);
    expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
    expect(calls(w).some((c) => c.startsWith("add-generic-password -U -s parcels -a proton-pass-token"))).toBe(true);
    expect(readFileSync(`${w.state}/keychain`, "utf8").trim()).toBe(RENEWED);
  });

  test("with no --vault a token's day not yet recorded is read off the agent of the vault the token reads", async () => {
    const had = TOKEN_SECRETS.replace(`token_expires = "${EXPIRES}"\n`, "");
    const w = holding(seeded(had));
    const r = await named(w, ["add", "secrets"]);
    expect(r.err).toBe("");
    expect(text(w)).toBe(TOKEN_SECRETS);
  });

  test("a token that no longer signs in cannot say its vault: --vault names it, and a renewal makes no vault", async () => {
    const w = onParcels(daysOn(-1), false);
    rmSync(`${w.state}/vaults`);
    const r = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   the token is renewed", `The profile is ${w.profile}.`]);
    expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
  });

  test("a token that no longer signs in, with no --vault and no agent of the default vault: refused, nothing made", async () => {
    const w = onParcels(daysOn(-1), false);
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('setup: Proton Pass lists no agent "amanati" to renew: name the vault the token reads with --vault');
    expect(made(w)).toEqual([]);
    expect(readFileSync(`${w.state}/keychain`, "utf8").trim()).toBe(TOKEN);
  });

  test("a service account's token near its end is not setup's to renew: nothing is asked, and nothing is made at Proton Pass", async () => {
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10);
    const profile = `[secrets]\nmanager = "1password"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "1password-token", "-w"]\ntoken_expires = "${soon}"\n`;
    const w = holding(seeded(profile, { op: OP }));
    const r = await named(w, ["add", "secrets"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toEqual([
      expect.stringMatching(/^  FIX  1Password token: [45] days left \(expires .*\) → make the service account a new token/),
      "Nothing to change.",
    ]);
    expect(calls(w).filter((c) => c.startsWith("pass-cli"))).toEqual([]);
    expect(text(w)).toBe(profile);
  });

  test("with nothing to do it says what the token has left and that nothing changed, never the profile's path alone", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const r = await named(w, ["add", "secrets", ...IN_PARCELS]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toEqual([
      expect.stringMatching(/^  ok   Proton Pass token: \d+ days left \(expires 25 Nov 2027\)$/),
      "Nothing to change.",
    ]);
    expect(text(w)).toBe(TOKEN_SECRETS);
  });
});

describe("a profile the scripts refuse", () => {
  test("stops every named command in the refusal's words, before anything is asked", async () => {
    const w = seeded('[secrets]\nmanagr = "proton-pass"\n');
    for (const argv of [["show"], ["add", "secrets"]]) {
      const r = await named(w, argv);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe('setup: profile: secrets: unknown key "managr" (known: manager, token_command, token_expires, account)');
    }

    expect(calls(w)).toEqual([]);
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
    expect(r.lines).toEqual([
      "  ok   Boxette: signed in, 0 parcels read",
      "  ok   pick-up office: Office One, the account's own",
      `The profile is ${w.profile}.`,
    ]);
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
    expect(said[0]).toBe(
      "setup: add forwarder boxette needs 5 answers: 1 typed, 4 yes or no. Put each to the user, then run it again with every flag.",
    );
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
        "  Which Boxette services go on every parcel?",

        ...[2, 39, 113, 201, 203, 209].map((id) => `    ${String(id).padStart(3)}  service ${String(id).padEnd(3)}  $0.00`),
        "    Their numbers, spaces between; empty for none.",
      ].join("\n"),
    );
    expect(text(w)).toBe(SECRETS + DECLARE);

    const off = await named(w, [...flags, "--always-on-services", "113 208"], registry(w, "none"));
    expect(off.err.trim()).toStartWith('setup: --always-on-services "113 208" is no answer to:');
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  // 07-12-2026, the first live run: a newcomer's first status listed nine parcels as "no order on record".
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
        "  Boxette already has 2 parcels from before this setup. Leave them out of your to-dos?",
        "    y  they stay on the dashboard and are never raised",
        "    n  each is raised until you record or dismiss it",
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

  test("a flag it never asks, a forwarder it does not know and one the profile has are each refused before anything is asked", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    const flag = await named(seeded(SECRETS), ["add", "forwarder", "boxette", "--login", "a/b", "--archive", "y"], registry(w, "none"));
    expect(flag.err.trim()).toBe(
      "setup: add forwarder boxette takes --login, --shipping, --gift-cards, --pickup-office-id, --always-on-services, --insurance-top-up, --customs-service, --earlier, not --archive",
    );
    const unknown = await named(w, ["add", "forwarder", "fedex", "--login", "a/b"], registry(w, "none"));
    expect(unknown.err.trim()).toBe("setup: no forwarder fedex: boxette");
    const twice = await named(w, ["add", "forwarder", "boxette", "--login", "a/b", ...RULINGS], registry(w, "none"));
    expect(twice.err.trim()).toBe(
      "setup: boxette is in the profile: `setup.ts set forwarders.boxette.<key> <value>` changes it, `setup.ts remove forwarder boxette` takes it out",
    );
    expect(calls(w)).toEqual([]);
  });

  test("a room code the account itself gives is read from it; one it does not is the answer under --room-code", async () => {
    const roomCodes = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette.room_codes;
    const flags = ["add", "forwarder", "boxette", "--login", "Personal/Boxette", ...RULINGS];
    const read = seeded(SECRETS + DECLARE);
    expect((await named(read, flags, registry(read, "read"))).err).toBe("");
    expect(roomCodes(read)).toEqual(["BX5555"]);

    const asked = seeded(SECRETS + DECLARE);
    const stop = await named(asked, flags, registry(asked, "asked"));
    expect(stop.err.trim()).toBe(
      `setup: add forwarder boxette ${STOPPED}\n\n${stated("room-code", "Your room code at Boxette, from the address it gave you to ship to?")}`,
    );
    expect(asked.boxette.requests).toEqual([]);
    expect(text(asked)).toBe(SECRETS + DECLARE);
    expect((await named(asked, [...flags, "--room-code", "ROOM77"], registry(asked, "asked"))).err).toBe("");
    expect(roomCodes(asked)).toEqual(["ROOM77"]);
  });

  // 25-11-2026: answers a question out of step sent four logins to the wrong sites as sign-ins.
  test("a login of another site, or of none, is refused before anything is sent to the forwarder", async () => {
    for (const [urls, said] of [
      [["https://camex.ge/"], "its address is another site's. Check which item the profile names there"],
      [[], "add the site's address to the item"],
    ] as const) {
      const w = seeded(SECRETS + DECLARE);
      put(w, "item", passItem({ email: "test@example.test", password: PASSWORD, urls: [...urls] }));
      const r = await named(w, ["add", "forwarder", "boxette", "--login", "Personal/Camex", ...RULINGS], registry(w, "none"));
      expect(r.code).toBe(1);
      expect(r.lines.find((l) => l.startsWith("  FIX  Boxette: Proton Pass Personal/Camex"))).toEndWith(said);
      expect(r.err.trim()).toStartWith('setup: --login "Personal/Camex" is no answer to:');
      expect(w.boxette.requests).toEqual([]);
      expect(text(w)).toBe(SECRETS + DECLARE);
    }
  });

  test('without a token a login is a reference given whole, and a bare title is none; under 1Password "new" is only a word: each is said, and nothing is written', async () => {
    const own = seeded(SECRETS + DECLARE);
    const asked = await named(own, ["add", "forwarder", "boxette"], registry(own, "none"));
    expect(asked.err).toContain(
      stated("login", "Boxette (boxette.ge): which item in Proton Pass holds your login?", "  As <vault>/<item title>."),
    );
    const bare = await named(own, ["add", "forwarder", "boxette", "--login", "Bare", ...RULINGS], registry(own, "none"));
    expect(bare.code).toBe(1);
    expect(bare.lines).toContain("  FIX  profile: forwarders.boxette.login must be <vault>/<item title>, got Bare");
    expect(text(own)).toBe(SECRETS + DECLARE);

    const ONE_PASSWORD = '[secrets]\nmanager = "1password"\n';
    const op = seeded(ONE_PASSWORD + DECLARE);
    expect((await named(op, ["add", "forwarder", "boxette"], registry(op, "none"))).err).toContain(
      stated("login", "Boxette (boxette.ge): which item in 1Password holds your login?", "  As op://<vault>/<item>."),
    );
    const word = await named(op, ["add", "forwarder", "boxette", "--login", "new", ...RULINGS], registry(op, "none"));
    expect(word.code).toBe(1);
    expect(word.lines).toContain("  FIX  profile: forwarders.boxette.login must be op://<vault>/<item> without the field, got new");
    expect(calls(op)).toEqual([]);
    expect(text(op)).toBe(ONE_PASSWORD + DECLARE);
  });
});

describe("add forwarder, with a token of the scripts' own", () => {
  const boxette = ["add", "forwarder", "boxette", ...IN_PARCELS];
  const login = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette.login;

  test("the stop lists the vault's logins under --login, which takes one by its number or its title as an item of that vault", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const asked = await named(w, boxette, registry(w, "none"));
    expect(asked.err).toContain(
      stated(
        "login",
        'Boxette (boxette.ge): which item in "Parcels" holds your login?',
        "    1  Amazon",
        "    2  Boxette",
        "    3  Mail",
        "  Number or title.",
      ),
    );
    expect(calls(w)).toContain("pass-cli item list Parcels --filter-type login --filter-state active --output json [token]");
    expect(text(w)).toBe(TOKEN_SECRETS);

    for (const given of ["2", "Boxette"]) {
      const at = holding(seeded(TOKEN_SECRETS));
      const r = await named(at, [...boxette, "--login", given, ...LAW, ...RULINGS], registry(at, "none"));
      expect([r.err, r.code]).toEqual(["", 0]);
      expect(r.lines).toContain("  ok   Boxette: signed in, 0 parcels read");
      expect(login(at)).toBe("Parcels/Boxette");
      expect(writes(at.boxette.requests)).toEqual([]);
    }
  });

  test("a vault with no login in it says so in the question, with where to store one", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    put(w, "titles", '{"items":[]}');
    const r = await named(w, boxette, registry(w, "none"));
    expect(r.err).toContain(
      stated(
        "login",
        'Boxette (boxette.ge): which item in "Parcels" holds your login?',
        "  That vault holds no login yet: store it there in Proton Pass, then give its title.",
      ),
    );
  });

  test("a title the vault lacks is said and is no answer: nothing is read, nothing is written", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const r = await named(w, [...boxette, "--login", "Boxete", ...LAW, ...RULINGS], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.lines).toContain('  no login titled "Boxete" in "Parcels"');
    expect(r.err.trim()).toStartWith('setup: --login "Boxete" is no answer to:');
    expect(calls(w).filter((c) => c.includes("item view"))).toEqual([]);
    expect(w.boxette.requests).toEqual([]);
    expect(text(w)).toBe(TOKEN_SECRETS);
  });

  test("a sign-in kept from an earlier run does not stand in for the login given", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    mkdirSync(join(w.dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(w.dir, ".cache", "amanati", "boxette.json"), JSON.stringify({ token: "t", at: new Date().toISOString() }));
    const r = await named(w, [...boxette, "--login", "Parcels/Missing", ...LAW, ...RULINGS], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.lines).toContain(
      '  FIX  Boxette: could not read the login from Proton Pass Parcels/Missing: Error: No item found with title; the token reads the vault "Parcels" alone: the item must sit there',
    );
    expect(text(w)).toBe(TOKEN_SECRETS);
  });
});

// The vault a login is looked up in, and whose agent a renewal renews, is the one the profile's
// token reads, asked of the token's own session: --vault names a vault to make, and on a profile
// with a token only picks among several the token reads.
describe("the vault of a profile's token, with no --vault", () => {
  const boxette = ["add", "forwarder", "boxette"];
  const login = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette.login;
  const listings = (w: World): string[] => calls(w).filter((c) => c.includes("item list"));

  test("the stop lists the logins of the vault the token reads, and a title given is an item of that vault", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const asked = await named(w, boxette, registry(w, "none"));
    expect(asked.err).toContain(
      stated(
        "login",
        'Boxette (boxette.ge): which item in "Parcels" holds your login?',
        "    1  Amazon",
        "    2  Boxette",
        "    3  Mail",
        "  Number or title.",
      ),
    );
    expect(listings(w)).toEqual(["pass-cli item list Parcels --filter-type login --filter-state active --output json [token]"]);

    const at = holding(seeded(TOKEN_SECRETS));
    const r = await named(at, [...boxette, "--login", "Boxette", ...LAW, ...RULINGS], registry(at, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(login(at)).toBe("Parcels/Boxette");
  });

  test("--vault naming a vault the token does not read is refused, saying which it reads: nothing is listed, nothing written", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const r = await named(w, [...boxette, "--vault", "Amanati"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('setup: the profile\'s token reads the vault "Parcels", not "Amanati": leave --vault out');
    expect(listings(w)).toEqual([]);
    expect(text(w)).toBe(TOKEN_SECRETS);
  });

  test("a token that reads several vaults: the stop names them, and --vault picks one", async () => {
    const w = holding(seeded(TOKEN_SECRETS), "Parcels\nSpare\n");
    const r = await named(w, boxette, registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: the profile\'s token reads 2 vaults ("Parcels", "Spare"): name the one your logins are in with --vault',
    );
    expect(listings(w)).toEqual([]);

    const picked = await named(w, [...boxette, "--vault", "Spare"], registry(w, "none"));
    expect(picked.err).toContain('Boxette (boxette.ge): which item in "Spare" holds your login?');
    const other = await named(w, [...boxette, "--vault", "Amanati"], registry(w, "none"));
    expect(other.err.trim()).toBe(
      'setup: the profile\'s token reads the vaults "Parcels", "Spare", not "Amanati": name one of them with --vault',
    );
  });

  test("a token that reads no vault says so, with what to do", async () => {
    const w = holding(seeded(TOKEN_SECRETS), "");
    const r = await named(w, boxette, registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: the profile's token reads no vault: give it one in Proton Pass, then run this again");
    expect(text(w)).toBe(TOKEN_SECRETS);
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

  test("with neither its server published nor its login given, both are named in one stop", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "a@unknown.test"]);
    expect(r.code).toBe(1);
    expect(
      r.err
        .trim()
        .split("\n")
        .filter((l) => l.startsWith("--")),
    ).toEqual(["--imap", "--login"]);
    expect(r.err).toStartWith("setup: add mailbox a@unknown.test needs 2 answers: 2 typed. Put each to the user");
    expect(text(w)).toBe(SECRETS);
  });

  test("without himalaya none is added: how to install it is said, before anything is asked", async () => {
    const w = seeded(SECRETS, { himalaya: null });
    const r = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: himalaya is not installed: ${install("himalaya")}, then run this again`);
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("what is no address is refused", async () => {
    const r = await named(seeded(SECRETS), ["add", "mailbox", "nobody", "--login", "a/b"]);
    expect(r.err.trim()).toBe("setup: nobody is not an email address");
  });

  test("a second mailbox of one provider is numbered, and archiving is never asked: off unless --archive says yes", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-provider.json", ALL_MAIL);
    put(w, "folders-provider2.json", folders(["INBOX"], ["Archive"], ["Deleted", "\\Trash"]));
    put(w, "item", mailItem("a", "b"));
    expect((await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/A"])).err).toBe("");
    expect((await named(w, ["add", "mailbox", "b@provider.test", "--login", "Personal/B", "--archive", "n"])).err).toBe("");
    expect((written(w).mailboxes as Record<string, unknown>[]).map((m) => [m.name, m.search, m.archive])).toEqual([
      ["provider", ["Everything", "Bin"], undefined],
      ["provider2", ["INBOX", "Archive", "Deleted"], undefined],
    ]);
  });

  test("--archive y on a server that marks no archive folder, or what is neither y nor n, is said and nothing is written", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-provider.json", folders(["INBOX"], ["Bin", "\\Trash"]));
    put(w, "item", mailItem("a"));
    const none = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/A", "--archive", "y"]);
    expect(none.err.trim()).toBe("setup: mailbox provider's server marks no archive folder: there is nowhere to move its mail to");
    const word = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/A", "--archive", "maybe"]);
    expect(word.err.trim()).toBe("setup: a mailbox's archiving takes y or n, not maybe");
    expect(text(w)).toBe(SECRETS);
  });

  // Microsoft closed Outlook.com to every password over IMAP on 16-09-2024, app passwords included.
  test("a provider that publishes OAuth alone for IMAP is refused in a line, before a login is asked for or a server is spoken to", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "someone@oauth.test"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: oauth.test opens to no password over IMAP, an app password included (OAuth only; Outlook.com since 16-09-2024), and these scripts sign in no other way: hand over each order's invoice PDF, or forward its mail to a mailbox that takes an app password",
    );
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("a Proton address goes through the Bridge, its certificate read off it and kept beside the profile", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-proton.json", folders(["Inbox"], ["All Mail", "\\All"], ["Trash", "\\Trash"], ["Archive", "\\Archive"]));
    put(w, "item", mailItem("someone@proton.me"));
    const r = await named(w, ["add", "mailbox", "someone@proton.me", "--login", "Personal/Bridge", "--archive", "y"]);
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
    const cert = join(dirname(w.profile), "bridge-cert.pem");
    expect(readFileSync(cert, "utf8")).toBe("-----BEGIN CERTIFICATE-----\naW52ZW50ZWQ=\n-----END CERTIFICATE-----\n");
    expect(statSync(cert).mode & 0o777).toBe(0o600);
  });

  test("a Bridge certificate already beside the profile is kept as it is", async () => {
    const w = seeded(SECRETS);
    put(w, "no-bridge", ""); // and so the Bridge is not asked for one
    const cert = join(dirname(w.profile), "bridge-cert.pem");
    writeFileSync(cert, "MINE\n");
    put(w, "folders-pm.json", folders(["INBOX"]));
    put(w, "item", mailItem("someone@pm.me"));
    const r = await named(w, ["add", "mailbox", "someone@pm.me", "--login", "Personal/Bridge"]);
    expect(r.err).toBe("");
    expect(readFileSync(cert, "utf8")).toBe("MINE\n");
    expect((written(w).mailboxes as Record<string, unknown>[])[0]).toMatchObject({ name: "pm", cert: "bridge-cert.pem" });
  });

  test("a Bridge that does not answer is said, and nothing is written", async () => {
    const w = seeded(SECRETS);
    put(w, "no-bridge", "");
    const r = await named(w, ["add", "mailbox", "someone@proton.me", "--login", "Personal/Bridge"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: Proton's Bridge did not answer on 127.0.0.1:1143: start it, then run this again");
    expect(calls(w).filter((c) => c.startsWith("himalaya"))).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("under --imap, what is not host:port is said and nothing is written; a plain port with starttls is taken", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-elsewhere.json", folders(["INBOX"]));
    put(w, "item", mailItem("me@elsewhere.test"));
    const flags = ["add", "mailbox", "me@elsewhere.test", "--login", "Personal/Else"];
    const wrong = await named(w, [...flags, "--imap", "mail.elsewhere.test"]);
    expect(wrong.code).toBe(1);
    expect(wrong.err.trim()).toBe("setup: that is not host:port");
    expect(text(w)).toBe(SECRETS);

    expect((await named(w, [...flags, "--imap", "mail.elsewhere.test:143 starttls"])).err).toBe("");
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

  test("a sign-in the server refuses is said, and nothing is written", async () => {
    const w = seeded(SECRETS);
    put(w, "item", mailItem("a"));
    const r = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/A"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: himalaya -a provider --json imap failed: Error: authentication failed");
    expect(text(w)).toBe(SECRETS);
  });

  test("an item that is not the mailbox's login is refused before any server is asked", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-provider.json", ALL_MAIL);
    const r = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/Boxette", "--archive", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass Personal/Boxette is not the login of a: neither its email nor its user name says so. Name the right item for that mailbox; only if this is its item, set the item's user name to the address",
    );
    expect(calls(w).filter((c) => c.startsWith("himalaya"))).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });
});

describe("add amazon", () => {
  test("its login is its table", async () => {
    const w = seeded(SECRETS);
    await named(w, ["add", "amazon", "--login", "Personal/Amazon"]);
    expect(written(w).amazon).toEqual({ login: "Personal/Amazon" });
  });

  test("a login the profile would refuse is said and is no answer, and the profile on disk is never left unreadable", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "amazon", "--login", "NoVault"]);
    expect(r.code).toBe(1);
    expect(r.lines).toEqual(["  FIX  profile: amazon.login must be <vault>/<item title>, got NoVault"]);
    expect(r.err.trim()).toStartWith('setup: --login "NoVault" is no answer to:');
    expect(written(w)).toEqual({ secrets: { manager: "proton-pass" } });
    expect(text(w)).toBe(SECRETS);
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
      "setup: add forwarder boxette takes --login, --pickup-office-id, --always-on-services, --insurance-top-up, --customs-service, --earlier, not --shipping",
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
    const r = await named(w, ["show"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: no profile at ${w.profile}: begin with \`setup.ts add forwarder <id>\` (<id>: boxette)`);
  });
});

describe("setup.ts itself", () => {
  test("run as a command, show says what the named command says, with its exit code", async () => {
    const w = seeded(SECRETS + DECLARE + MAILBOX("one"));
    const [ran, made] = [await runScript("setup.ts", ["show"], w.env), await named(w, ["show"])];
    expect(ran).toEqual({ code: 0, out: made.out, err: "" });
    expect(made.out).toStartWith(`${w.profile}\nsecrets: proton-pass`);

    const none = world();
    const lacking = await runScript("setup.ts", ["show"], none.env);
    expect(lacking).toEqual({
      code: 1,
      out: "",
      err: `setup: no profile at ${none.profile}: begin with \`setup.ts add forwarder <id>\` (<id>: boxette, camex or usa2georgia)\n`,
    });
  });

  // The terminal interview went on 11-12-2026: nothing is ever asked at a keyboard.
  test("run bare, or with what is no command, it says its usage and asks nothing", async () => {
    for (const args of [[], ["boxette"], ["show", "more"], ["set", "declare.shipping"]]) {
      const r = await runScript("setup.ts", args, seeded(SECRETS).env);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err.trim()).toBe(
        "setup: usage: setup.ts show | add forwarder <id>|secrets|mailbox <address>|amazon --<answer> <value> … | set <key> <value> | remove forwarder|mailbox <name>",
      );
    }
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

  test("a forwarder's pick-up office is one of the forwarder's own list, or it is refused and nothing is written", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    writeFileSync(w.profile, live(w, w.boxetteUrl));
    const before = text(w);
    const off = await named(w, ["set", "forwarders.boxette.pickup_office_id", "7"], registry(w, "none"));
    expect(off.code).toBe(1);
    expect(off.err.trim()).toBe("setup: forwarders.boxette.pickup_office_id takes one of: 1 Office One, 2 Office Two; not 7");
    expect(text(w)).toBe(before);

    expect((await named(w, ["set", "forwarders.boxette.pickup_office_id", "2"], registry(w, "none"))).err).toBe("");
    expect(text(w)).toBe(before.replace("pickup_office_id = 1", "pickup_office_id = 2"));
  });

  test("a mailbox's archiving: a yes signs in and writes the folder its server marks, a no takes the line out, and every other byte stays", async () => {
    const w = seeded(SECRETS + MAILBOX("one") + MAILBOX("two"));
    put(w, "folders-two.json", folders(["INBOX"], ["Kept", "\\Archive"]));
    const before = text(w);
    const on = await named(w, ["set", "mailboxes.two.archive", "y"]);
    expect(on.err).toBe("");
    expect(on.lines).toEqual([`mailboxes.two.archive: a received order's mail moves to "Kept", written to ${w.profile}`]);
    expect(text(w)).toBe(`${before.trimEnd()}\narchive = "Kept"\n`);
    expect(calls(w).filter((c) => c.startsWith("himalaya"))).toHaveLength(1);

    const off = await named(w, ["set", "mailboxes.two.archive", "n"]);
    expect(off.lines).toEqual([`mailboxes.two.archive: its mail is never moved, written to ${w.profile}`]);
    expect(text(w)).toBe(before);
  });

  test("a mailbox's archiving on a server that marks no archive folder, of a mailbox the profile lacks, or of any other key of one, is refused", async () => {
    const w = seeded(SECRETS + MAILBOX("one"));
    put(w, "folders-one.json", folders(["INBOX"]));
    const none = await named(w, ["set", "mailboxes.one.archive", "y"]);
    expect(none.err.trim()).toBe("setup: mailbox one's server marks no archive folder: there is nowhere to move its mail to");
    for (const key of ["mailboxes.two.archive", "mailboxes.one.imap", "mailboxes.one.password"]) {
      const r = await named(w, ["set", key, "imaps://elsewhere.test:993"]);
      expect(r.err.trim()).toStartWith(`setup: set writes an answer setup asked for, or an add-on's key of a forwarder, not ${key}: `);
    }

    expect(text(w)).toBe(SECRETS + MAILBOX("one"));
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
      "declare.shipping, declare.gift_cards, dashboard.url, dashboard.artifact, dashboard.look, forwarders.boxette.login, forwarders.boxette.pickup_office_id, forwarders.boxette.always_on_services, forwarders.boxette.insurance_top_up, forwarders.boxette.customs_service";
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
