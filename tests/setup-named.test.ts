// setup.ts's named commands: each answer under a flag of its own, so none can land on another
// question, and no terminal. A harness drives them, one fact a command. On the stand-ins of
// tests/setup-world.ts; `set` on its first two keys is in tests/setup-set.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { LIMITS, writes } from "./fake-boxette.ts";
import { install } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { fakeBin, keptSignIn, passItem, runScript, secret, SKILL_ROOT } from "./harness.ts";
import {
  ALL_MAIL,
  BW,
  EXPIRES,
  OP,
  OP_OWN,
  opStored,
  PASS_CLI,
  PASSWORD,
  RENEWED,
  SECRET_TOOL,
  TOKEN,
  browserIn,
  calls,
  DEAD_CAMEX,
  debuggingPort,
  folders,
  installable,
  mailItem,
  named,
  put,
  registry,
  stopWorlds,
  type Stored,
  stored,
  withBrowser,
  withoutBrowser,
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
// A profile's browser that is not there, so that none is found to print mail with (withoutBrowser).
const NO_BROWSER = '\n[browser]\nchromium = "/nowhere/chromium"\n';
const IN_PARCELS = ["--vault", "Parcels"];
const MINT = ["add", "secrets", "--manager", "proton-pass", "--token", "y", ...IN_PARCELS];
const SERVICE_ACCOUNT = ["add", "secrets", "--manager", "1password", "--token", "y"];
const BW_SESSION = ["add", "secrets", "--manager", "bitwarden", "--token", "y"];
const MADE = /agent (create|renew)|vault create|security -i/;
const TOKEN_SECRETS = `[secrets]\nmanager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\ntoken_expires = "${EXPIRES}"\n`;
const STOPPED = "needs an answer. Put the question to the user, then run it again with every flag.";
// The flags a stop names, in the order it names them.
const lacking = (err: string): string[] => [...err.matchAll(/^--([a-z-]+)$/gm)].map((m) => m[1]!);
// What paste-in-a-terminal line a stop names: Homebrew's own installer on a Mac without it; on
// Linux the package manager's.
const HOMEBREW = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';
const pasting = (line: string): string => `setup: in a terminal run \`${line}\`, which asks for your password, then run this again`;
// Homebrew's installer: a program it installs is on PATH only in a new session (its own lines put it there).
const noHomebrew = `setup: Homebrew is not installed: in a terminal run \`${HOMEBREW}\`, which asks for your password, then start a new session and run this again`;
const machinePaste = (linux: string): string => (process.platform === "darwin" ? noHomebrew : pasting(linux));
// The one command that installs himalaya with no sudo: Homebrew's, or its release binary on Linux.
const HIMALAYA_RUN =
  process.platform === "darwin"
    ? "brew install himalaya"
    : 'mkdir -p "$HOME/.local/bin" && curl -fsSL "https://github.com/pimalaya/himalaya/releases/latest/download/himalaya.$(uname -m)-linux.tgz" | tar -xz -C "$HOME/.local/bin" himalaya';
const installers = (w: World): string[] => calls(w).filter((c) => /^(brew|curl|bash|tar) /.test(c));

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
  // Phase 3e: a manager given whose program is missing is installed where it can be; here neither
  // Homebrew nor, on Linux, a command of op's own is there, so the stop says what to do.
  test("the manager alone, for the user's own session: one whose program is not installed stops with how to install it, and nothing is written", async () => {
    const w = world();
    const r = await named(w, ["add", "secrets", "--manager", "1password", "--token", "n"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(process.platform === "darwin" ? noHomebrew : `setup: by hand, op: ${install("op")}, then run this again`);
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
    const quiet = "";
    const saying = 'echo "security: invented, near $line" >&2; ';
    for (const [says, why] of [
      [quiet, "security exited 1"],
      [
        saying,
        'security: invented, near add-generic-password -U -s parcels -a proton-pass-token -l "parcels: Proton Pass access token" -w "<token>"',
      ],
    ] as const) {
      const w = world({ security: `case "$1" in -i) read -r line; ${says}exit 1;; *) exit 44;; esac` });
      const r = await named(w, MINT);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(
        `setup: the keyring did not keep the token (${why}): the agent parcels now has a token nothing holds; run this again and it is renewed`,
      );
      expect(existsSync(w.profile)).toBe(false);
    }
  });

  test("a keyring that does not keep the token is quoted by its own word, whatever a library warned first, and by its refused read", async () => {
    const lost = "the agent parcels now has a token nothing holds; run this again and it is renewed";
    const warned = `echo "(process:12): dconf-WARNING **: invented" >&2; echo "secret-tool: Cannot create an item in a locked collection" >&2; exit 1`;
    const linux = world({ security: null, "secret-tool": `case "$1" in store) /bin/cat >/dev/null; ${warned};; *) exit 1;; esac` });
    expect((await named(linux, MINT)).err.trim()).toBe(
      `setup: the keyring did not keep the token (secret-tool: Cannot create an item in a locked collection): ${lost}`,
    );

    const refused = `[ -f "$STATE/stored" ] || exit 44; echo "security: SecKeychainSearchCopyNext: User interaction is not allowed." >&2; exit 36`;
    const mac = world({ security: `case "$1" in -i) read -r line; : > "$STATE/stored";; *) ${refused};; esac` });
    expect((await named(mac, MINT)).err.trim()).toBe(
      `setup: the keyring did not keep the token (security: SecKeychainSearchCopyNext: User interaction is not allowed.): ${lost}`,
    );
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
      'setup: the Keychain holds no token: paste `printf \'add-generic-password -U -s amanati -a 1password-token -w "%s"\\n\' "$(pbpaste)" | security -i` in a terminal without running it, copy the service account\'s token, press Return there, then run this again',
    );
    expect(existsSync(mac.profile)).toBe(false);
    const linux = world({ op: OP, security: null, "secret-tool": SECRET_TOOL });
    expect((await named(linux, SERVICE_ACCOUNT)).err.trim()).toBe(
      "setup: the keyring holds no token: in a terminal run `secret-tool store --label amanati-1password-token service amanati account 1password-token`, paste the service account's token at its prompt, then run this again",
    );
    expect(existsSync(linux.profile)).toBe(false);
  });

  // The Keychain's own prompt keeps 128 characters; a service account's token has some 850.
  test("the command a stop names puts a token of any length in the Keychain whole, and the next run takes it from there", async () => {
    const long = secret(`ops_${"invented".repeat(110)}`);
    const w = world({ op: OP.replaceAll(TOKEN, long), pbpaste: `echo '${long}'` });
    const stop = (await named(w, SERVICE_ACCOUNT)).err;
    const command = /`(.+)`/.exec(stop)![1]!;
    const run = Bun.spawnSync(["/bin/sh", "-c", command], { env: w.env, stdin: new TextEncoder().encode(`${long}\n`) });
    expect(run.exitCode).toBe(0);
    const r = await named(w, [...SERVICE_ACCOUNT, "--expires", "2027-03-01"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toContain("  ok   the service account's token in the Keychain signs in");
    expect(calls(w).join("\n")).not.toContain(long);
  });

  test("a keyring that cannot be read is no keyring without a token: setup stops with its reason, and nothing is made", async () => {
    const LINUX = { security: null, "secret-tool": SECRET_TOOL };
    const mac = "the Keychain cannot be read (security: SecKeychainSearchCopyNext: User interaction is not allowed.)";
    const linux = "the keyring cannot be read (secret-tool: Cannot autolaunch D-Bus without X11 $DISPLAY)";
    for (const [argv, bins, why] of [
      [MINT, {}, mac],
      [MINT, LINUX, linux],
      [SERVICE_ACCOUNT, { op: OP }, mac],
      [SERVICE_ACCOUNT, { op: OP, ...LINUX }, linux],
    ] as const) {
      const w = world(bins);
      put(w, "vaults", "Parcels\n");
      put(w, "agents", "- [id1]: parcels (expires: 2026-12-01)\n");
      put(w, "no-keyring", "");
      const r = await named(w, [...argv, "--renew", "y"]);
      expect([r.code, r.err.trim()]).toEqual([1, `setup: ${why}: unlock it, or start it, then run this again`]);
      expect(calls(w).some((c) => MADE.test(c))).toBe(false);
      expect(existsSync(w.profile)).toBe(false);
    }
  });

  test("a vault whose name has no Latin letter or digit is refused before a question or a vault: its token would have no name", async () => {
    for (const manager of ["proton-pass", "1password"]) {
      const w = world({ op: OP });
      const r = await named(w, ["add", "secrets", "--manager", manager, "--vault", "日本"]);
      expect([r.code, r.err.trim()]).toEqual([
        1,
        'setup: the vault name "日本" has no Latin letter or digit, and setup names the token after it: rename the vault, or name another with --vault',
      ]);
      expect(calls(w)).toEqual([]);
      expect(existsSync(w.profile)).toBe(false);
    }
  });

  test("a token 1Password refuses is said, and no profile is written", async () => {
    const w = world({ op: OP });
    put(w, "keychain", "ops_another");
    const r = await named(w, [...SERVICE_ACCOUNT, "--expires", "2027-03-01"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      `setup: 1Password took no sign-in with the service account's token (expired, revoked, or no network): replace the token secrets.token_command prints. To put it in the Keychain again, paste \`printf 'add-generic-password -U -s amanati -a 1password-token -w "%s"\\n' "$(pbpaste)" | security -i\` in a terminal without running it, copy the service account's token, press Return there, then run this again`,
    );
    expect(existsSync(w.profile)).toBe(false);
  });

  test("a service account past its reads is told to wait, and nothing of its token", async () => {
    const w = world({ op: `echo "[ERROR] 2026/12/27 10:00:00 (429) Too Many Requests" >&2; exit 1` });
    put(w, "keychain", TOKEN);
    const r = await named(w, SERVICE_ACCOUNT);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      "setup: 1Password is rate-limited: it allows a service account so many reads an hour; wait, then run this again",
    ]);
  });

  // Copied in the other order, the clipboard holds the command itself or nothing, and the Keychain takes either.
  test("a Keychain given nothing from the clipboard is told how to be given it again", async () => {
    const w = world({ op: OP });
    put(w, "keychain", "");
    const r = await named(w, SERVICE_ACCOUNT);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      `setup: secrets.token_command gave no token: it exited 0. To put it in the Keychain again, paste \`printf 'add-generic-password -U -s amanati -a 1password-token -w "%s"\\n' "$(pbpaste)" | security -i\` in a terminal without running it, copy the service account's token, press Return there, then run this again`,
    ]);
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
      'setup: the Keychain holds no token: paste `printf \'add-generic-password -U -s amanati -a bitwarden-token -w "%s"\\n\' "$(pbpaste)" | security -i` in a terminal without running it, copy the session from `bw unlock --raw`, press Return there, then run this again',
    );
    expect(existsSync(none.profile)).toBe(false);

    const ended = world({ bw: BW });
    put(ended, "keychain", "another-session");
    expect((await named(ended, BW_SESSION)).err.trim()).toBe(
      'setup: Bitwarden does not open to the scripts\' session (ended by `bw lock`, `bw logout` or a new `bw unlock`): replace the session secrets.token_command prints (a new `bw unlock --raw`). To put it in the Keychain again, paste `printf \'add-generic-password -U -s amanati -a bitwarden-token -w "%s"\\n\' "$(pbpaste)" | security -i` in a terminal without running it, copy the session from `bw unlock --raw`, press Return there, then run this again',
    );
    expect(existsSync(ended.profile)).toBe(false);
  });
});

// D19, ruled 14-12-2026: a token reads its vault alone, so the yes that makes it moves every login
// the profile names into that vault, each named in the question.
describe("add secrets, on a profile read through the user's own session, with logins outside the token's vault", () => {
  const HELD = SECRETS + DECLARE + BOXETTE + MAILBOX("mail");
  const moves = (w: World): string[] => calls(w).filter((c) => c.includes("item move"));
  const holdingBoth = (text: string, vault = "Personal"): World => {
    const w = seeded(text);
    stored(w, { vault, title: "Boxette", urls: ["https://boxette.ge"] }, { vault: "Personal", title: "mail", urls: [] });
    return w;
  };

  test("the token's question names each login a yes moves into its vault", async () => {
    const w = seeded(HELD);
    const r = await named(w, ["add", "secrets"], registry(w, "none"));
    expect(r.err).toContain(
      stated(
        "token",
        "Give the scripts a read-only token of their own?",
        '  It reads the vault "Amanati" alone: every login must sit there. A yes moves "Personal/Boxette", "Personal/mail" to "Amanati".',
        "  y  they work while Proton Pass is locked",
        "  n  they read through your own session, while it is unlocked",
      ),
    );
    expect(text(w)).toBe(HELD);
  });

  test("a yes makes the vault, moves each login and rewrites its reference, then makes the token on that vault", async () => {
    const w = holdingBoth(HELD);
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(moves(w)).toEqual([
      "pass-cli item move --from-vault-name Personal --item-title Boxette --to-vault-name Amanati []",
      "pass-cli item move --from-vault-name Personal --item-title mail --to-vault-name Amanati []",
    ]);
    const made = calls(w).filter((c) => /vault create|item move|agent create/.test(c));
    expect(made.map((c) => c.split(" ").slice(1, 3).join(" "))).toEqual(["vault create", "item move", "item move", "agent create"]);
    expect(r.lines).toContain('  ok   Personal/Boxette moved to "Amanati"');
    const p = written(w) as {
      forwarders: Record<string, { login: string }>;
      mailboxes: { password: string }[];
      secrets: Record<string, unknown>;
    };
    expect([p.forwarders.boxette!.login, p.mailboxes[0]!.password]).toEqual(["Amanati/Boxette", "Amanati/mail"]);
    expect(p.secrets.token_command).toBeDefined();
  });

  test("a title the vault already holds is refused before anything moves, and nothing is written", async () => {
    const w = seeded(HELD);
    stored(w, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] }, { vault: "Amanati", title: "Boxette", urls: [] });
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: the vault "Amanati" already holds a login titled "Boxette": rename one in Proton Pass, then run this again',
    );
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("a title two logins of its own vault share is refused before anything moves: either could be meant", async () => {
    const w = seeded(HELD);
    stored(
      w,
      { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
      { vault: "Personal", title: "mail", urls: [] },
      { vault: "Personal", title: "mail", urls: [] },
    );
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.code, r.err.trim()]).toEqual([
      1,
      'setup: "Personal/mail" names more than one item: give all but the one meant another title in Proton Pass, then run this again',
    ]);
    expect(calls(w).filter((c) => /item move|vault create|agent create/.test(c))).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("two logins that would share a title there are refused before anything moves, both named", async () => {
    const shared = SECRETS + DECLARE + BOXETTE + MAILBOX("mail").replace('password = "Personal/mail"', 'password = "Work/Boxette"');
    const w = seeded(shared);
    stored(w, ...["Personal", "Work"].map((vault) => ({ vault, title: "Boxette", urls: [] })));
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: "Personal/Boxette" and "Work/Boxette" would both be "Amanati/Boxette": rename one in Proton Pass, then run this again',
    );
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(shared);
  });

  test("a login already in the token's vault is neither named nor moved", async () => {
    const half = SECRETS + DECLARE + BOXETTE.replace("Personal/Boxette", "Amanati/Boxette") + MAILBOX("mail");
    const w = holdingBoth(half, "Amanati");
    const asked = await named(w, ["add", "secrets"], registry(w, "none"));
    expect(asked.err).toContain('A yes moves "Personal/mail" to "Amanati".');
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(moves(w)).toEqual(["pass-cli item move --from-vault-name Personal --item-title mail --to-vault-name Amanati []"]);
  });

  test("a move that fails stops before the token, the logins moved so far already rewritten in the profile", async () => {
    const w = holdingBoth(HELD);
    put(w, "unmoved-mail", "");
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('setup: Proton Pass did not move "Personal/mail" into "Amanati": Error: Error moving item');
    const p = written(w) as {
      forwarders: Record<string, { login: string }>;
      mailboxes: { password: string }[];
      secrets: Record<string, unknown>;
    };
    expect([p.forwarders.boxette!.login, p.mailboxes[0]!.password]).toEqual(["Amanati/Boxette", "Personal/mail"]);
    expect(p.secrets.token_command).toBeUndefined();
    expect(calls(w).filter((c) => c.includes("agent create"))).toEqual([]);
  });

  test("a no moves nothing and writes nothing", async () => {
    const w = seeded(HELD);
    const r = await named(w, ["add", "secrets", "--token", "n"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(HELD);
  });
});

// D19 for 1Password: setup makes no service account, so the yes moves the logins in the user's own
// session, then stops for the token 1Password makes, naming the vault the account must be given.
describe("add secrets, on a profile read through the user's own 1Password session, with logins outside the token's vault", () => {
  const HELD =
    '[secrets]\nmanager = "1password"\naccount = "my"\n' +
    DECLARE +
    BOXETTE.replace("Personal/Boxette", "op://Personal/Boxette") +
    MAILBOX("mail").replace("Personal/mail", "op://Personal/mail");
  const LOGINS: Stored[] = [
    { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
    { vault: "Personal", title: "mail", urls: [], username: "mail@provider.test" },
  ];
  const GIVE_IT =
    'setup: the Keychain holds no token: in 1Password give the service account\'s token the vault "Amanati" to read, then paste `printf \'add-generic-password -U -s amanati -a 1password-token -w "%s"\\n\' "$(pbpaste)" | security -i` in a terminal without running it, copy the service account\'s token, press Return there, then run this again';
  type Held = { forwarders: Record<string, { login: string }>; mailboxes: { password: string }[]; secrets: Record<string, unknown> };
  const refs = (w: World): string[] => {
    const p = written(w) as Held;
    return [p.forwarders.boxette!.login, p.mailboxes[0]!.password];
  };
  const moves = (w: World): string[] => calls(w).filter((c) => c.includes("item move"));
  const inOp = (text: string, ...logins: Stored[]): World => {
    const w = seeded(text, { op: OP_OWN });
    opStored(w, ...logins);
    return w;
  };

  test("the token's question names each login a yes moves into its vault, and asks op nothing", async () => {
    const w = inOp(HELD, ...LOGINS);
    const r = await named(w, ["add", "secrets"], registry(w, "none"));
    expect(r.err).toContain(
      stated(
        "token",
        "Give the scripts a service account's token of their own?",
        '  It reads only the vaults that account is given: every login must sit in one. A yes moves "op://Personal/Boxette", "op://Personal/mail" to "Amanati".',
        "  y  they work without your own 1Password session",
        "  n  they read through your own session, while it is signed in",
      ),
    );
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("a yes makes the vault, moves each login in the profile's account and rewrites its reference, then stops naming the vault and the keyring's command", async () => {
    const w = inOp(HELD, ...LOGINS);
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([GIVE_IT, 1]);
    expect(calls(w).filter((c) => c.startsWith("op "))).toEqual([
      "op vault list --format json --account my []",
      "op item list --format json --vault Personal --account my []",
      "op vault create Amanati --account my []",
      "op item move Boxette --current-vault Personal --destination-vault Amanati --account my []",
      "op item move mail --current-vault Personal --destination-vault Amanati --account my []",
    ]);
    expect(r.lines).toContain('  ok   op://Personal/Boxette moved to "Amanati"');
    expect(refs(w)).toEqual(["op://Amanati/Boxette", "op://Amanati/mail"]);
    expect((written(w) as Held).secrets).toEqual({ manager: "1password", account: "my" });
  });

  test("a title the vault already holds is refused before anything moves, and nothing is written", async () => {
    const w = inOp(HELD, ...LOGINS, { vault: "Amanati", title: "Boxette", urls: [] });
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([
      'setup: the vault "Amanati" already holds an item titled "Boxette": rename one in 1Password, then run this again',
      1,
    ]);
    expect(calls(w).filter((c) => /item move|vault create/.test(c))).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("two logins that would share a title there are refused before anything moves, both named", async () => {
    const shared = HELD.replace('password = "op://Personal/mail"', 'password = "op://Work/Boxette"');
    const w = inOp(shared, LOGINS[0]!, { vault: "Work", title: "Boxette", urls: [] });
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([
      'setup: "op://Personal/Boxette" and "op://Work/Boxette" would both be "op://Amanati/Boxette": rename one in 1Password, then run this again',
      1,
    ]);
    expect(calls(w).filter((c) => /item move|vault create/.test(c))).toEqual([]);
    expect(text(w)).toBe(shared);
  });

  test("an own session that is not signed in stops before anything moves, saying how to sign in; nothing is written", async () => {
    const w = inOp(HELD, ...LOGINS);
    put(w, "op-signed-out", "");
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([
      "setup: your own 1Password session is not signed in: unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again",
      1,
    ]);
    expect(calls(w).filter((c) => /item move|vault create/.test(c))).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("an own session the app keeps locked stops before anything moves, saying how to unlock it; nothing is written", async () => {
    const w = inOp(HELD, ...LOGINS);
    put(w, "op-locked", "");
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([
      "setup: your own 1Password session is locked: unlock the 1Password app (or `op signin`) and retry",
      1,
    ]);
    expect(calls(w).filter((c) => /item move|vault create/.test(c))).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("a move that fails stops before the token, naming the login and op's first line of error; those moved before it stay rewritten", async () => {
    const w = inOp(HELD, ...LOGINS);
    put(w, "op-unmoved-mail", "");
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.err.trim(), r.code]).toEqual([
      'setup: 1Password did not move "op://Personal/mail" into "Amanati": [ERROR] 2026/12/14 10:00:00 invented: the item was not moved',
      1,
    ]);
    expect(refs(w)).toEqual(["op://Amanati/Boxette", "op://Personal/mail"]);
    expect((written(w) as Held).secrets.token_command).toBeUndefined();
    expect(calls(w).filter((c) => c.startsWith("security "))).toEqual([]);
  });

  test("a title two logins of its own vault share, in any case, is refused before anything moves", async () => {
    const w = inOp(HELD, ...LOGINS, { vault: "Personal", title: "Mail", urls: [] });
    const r = await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    expect([r.code, r.err.trim()]).toEqual([
      1,
      'setup: "op://Personal/mail" names more than one item: give all but the one meant another title in 1Password, then run this again',
    ]);
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(HELD);
  });

  test("run again once the keyring holds the token: nothing moves, and [secrets] reads the token from there", async () => {
    const w = inOp(HELD, ...LOGINS);
    await named(w, ["add", "secrets", "--token", "y"], registry(w, "none"));
    const moved = moves(w);
    put(w, "keychain", TOKEN);
    put(w, "op-token-vaults", "Amanati");
    const r = await named(w, ["add", "secrets", "--token", "y", "--expires", "2027-03-01"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(moves(w)).toEqual(moved);
    expect(r.lines).toContain("  ok   the service account's token in the Keychain signs in");
    expect(refs(w)).toEqual(["op://Amanati/Boxette", "op://Amanati/mail"]);
    expect((written(w) as Held).secrets).toEqual({
      manager: "1password",
      account: "my",
      token_command: ["security", "find-generic-password", "-s", "amanati", "-a", "1password-token", "-w"],
      token_expires: "2027-03-01",
    });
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
    ] as const) {
      put(w, name, value);
    }

    const asked = await named(w, ["add", "secrets", "--vault", "Parcels"]);
    expect(asked.err.trim()).toMatch(
      /^setup: add secrets needs an answer\. .*\n\n--renew\n  The token: [45] days left \(expires .*\)\. Renew it now\?\n/,
    );
    expect(text(w)).toContain(soon);
    const r = await named(w, ["add", "secrets", "--renew", "y", "--vault", "Parcels"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual([`  ok   the token is renewed, and ends on ${EXPIRES}`, `The profile is ${w.profile}.`]);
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
    ] as const) {
      put(w, name, value);
    }

    return w;
  };
  const daysOn = (days: number): string => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const made = (w: World): string[] => calls(w).filter((c) => /vault create|agent renew|agent create/.test(c));
  const ENDED =
    "setup: Proton Pass took no sign-in with the token (expired, revoked, or no network): Error: Error in personal access token login flow; `setup.ts add secrets --renew y` renews it, with your own Proton Pass session unlocked";

  test("with no --vault the agent renewed is the one of the vault the token reads, and no vault is made", async () => {
    const w = onParcels(daysOn(5));
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual([`  ok   the token is renewed, and ends on ${EXPIRES}`, `The profile is ${w.profile}.`]);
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
    expect(r.lines).toEqual([`  ok   the token is renewed, and ends on ${EXPIRES}`, `The profile is ${w.profile}.`]);
    expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
  });

  test("a token that no longer signs in, with no --vault and no agent of the default vault: refused, nothing made", async () => {
    const w = onParcels(daysOn(-1), false);
    writeFileSync(w.profile, text(w).replace('"parcels"', '"amanati"'));
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe('setup: Proton Pass lists no agent "amanati" to renew: name the vault the token reads with --vault');
    expect(made(w)).toEqual([]);
    expect(readFileSync(`${w.state}/keychain`, "utf8").trim()).toBe(TOKEN);
  });

  test("a token that no longer signs in, kept as another vault's than the default: nothing is recorded or renewed off the default's agent", async () => {
    const w = onParcels(daysOn(-1), false);
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n- [id2]: amanati (expires: 2027-09-09)\n`);
    for (const before of [text(w), text(w).replace(/token_expires = .*\n/, "")]) {
      writeFileSync(w.profile, before);
      const r = await named(w, ["add", "secrets", "--renew", "y"]);
      expect([r.code, r.err.trim()]).toEqual([1, `${ENDED}. Which vault it reads is not known: name it with --vault, then run this again`]);
      expect(made(w)).toEqual([]);
      expect(text(w)).toBe(before);
    }
  });

  // A renewal ends the token: it is offered for one the manager refused or the keyring lacks, never
  // for a failure that says nothing of the token.
  test("a failure that is not the token's own is said as it is, and no renewal is offered or made on it", async () => {
    const locked = (w: World): void => {
      writeFileSync(join(w.dir, "decrypt"), '#!/bin/sh\necho "gpg: decryption failed: No secret key" >&2; exit 2\n', { mode: 0o755 });
      writeFileSync(w.profile, text(w).replace(/token_command = .*\n/, `token_command = ["${join(w.dir, "decrypt")}"]\n`));
    };
    // The keyring's prompt refused once, then answered.
    const unlockedSince = (w: World): void => {
      const security = join(w.dir, process.platform === "darwin" ? "security" : "secret-tool");
      const once = '[ -f "$STATE/asked" ] || { : > "$STATE/asked"; exit 0; }';
      writeFileSync(security, readFileSync(security, "utf8").replace("\n", `\n${once}\n`));
    };
    for (const [broken, said] of [
      [
        locked,
        "secrets.token_command gave no token: gpg: decryption failed: No secret key. Mend what that command reads, or take the token_command and token_expires lines out of PROFILE and run this again with --vault naming the vault your logins are in",
      ],
      [
        (w: World) => {
          put(w, "down", "");
          writeFileSync(w.profile, text(w).replace(/token_command = .*\n/, `token_command = ["/bin/cat", "${w.state}/keychain"]\n`));
        },
        "could not reach Proton Pass: Error: 503 Service Unavailable",
      ],
      [unlockedSince, "secrets.token_command gave no token: it exited 0"],
      [(w: World) => put(w, "down", ""), "could not reach Proton Pass: Error: 503 Service Unavailable"],
      [(w: World) => rmSync(join(w.dir, "pass-cli")), "pass-cli is not installed (the profile's manager is Proton Pass)"],
    ] as const) {
      for (const [days, flags] of [
        [200, []],
        [200, [...IN_PARCELS, "--renew", "y"]],
        [5, [...IN_PARCELS, "--renew", "y"]],
      ] as const) {
        const w = onParcels(daysOn(days));
        broken(w);
        const before = text(w);
        const r = await named(w, ["add", "secrets", ...flags]);
        expect([r.code, r.out, r.err.trim()]).toEqual([1, "", `setup: ${said.replace("PROFILE", w.profile)}`]);
        expect(made(w)).toEqual([]);
        expect(text(w)).toBe(before);
      }
    }
  });

  // Without the vault, or with --token y dictated, the logins went to the default vault unasked.
  test("a profile whose own token command is broken for good takes a new token as its stop says, its logins left where they are", async () => {
    const broken = 'token_command = ["/bin/cat", "/nowhere/token"]\n';
    const w = onParcels(daysOn(200));
    writeFileSync(w.profile, `${text(w).replace(/token_command = .*\n/, broken)}\n[amazon]\nlogin = "Parcels/Amazon"\n`);
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n- [id2]: amanati (expires: 2027-09-09)\n`);
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect(r.err).toContain(
      `take the token_command and token_expires lines out of ${w.profile} and run this again with --vault naming the vault your logins are in`,
    );
    writeFileSync(w.profile, text(w).replace(/token_(command|expires) = .*\n/g, ""));
    rmSync(`${w.state}/keychain`);
    const asked = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS]);
    expect(asked.err).toContain("\n--token\n");
    expect(made(w)).toEqual([]);
    const again = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS, "--token", "y"]);
    expect([again.err, again.code]).toEqual(["", 0]);
    expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
    expect(calls(w).some((c) => c.includes("item move"))).toBe(false);
    expect(written(w).amazon).toEqual({ login: "Parcels/Amazon" });
  });

  test("where no keyring could keep a new token, the stop of a broken token command says only to mend it", async () => {
    const w = seeded('[secrets]\nmanager = "proton-pass"\ntoken_command = ["/bin/cat", "/nowhere/token"]\n', { security: null });
    const r = await named(w, ["add", "secrets"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toEndWith("No such file or directory. Mend what that command reads, then run this again");
  });

  test.each([
    ["no item", (w: World) => rmSync(`${w.state}/keychain`)],
    ["an empty one", (w: World) => put(w, "keychain", "\n")],
  ])("a token the keyring does not hold where the profile reads it (%s) is made anew on a yes, by its vault's agent", async (_, gone) => {
    const w = onParcels(daysOn(200));
    gone(w);
    const asked = await named(w, ["add", "secrets", ...IN_PARCELS]);
    expect(asked.err).toContain(
      '\n--renew\n  The profile\'s token is not in the Keychain. Renew the agent "parcels", of the vault "Parcels", now?\n',
    );
    const no = await named(w, ["add", "secrets", "--renew", "n", ...IN_PARCELS]);
    expect([no.code, no.err]).toEqual([1, expect.stringContaining("setup: secrets.token_command gave no token: ")]);
    expect(made(w)).toEqual([]);
    const r = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
  });

  // The token of the vault named would end for a machine that uses it, and the profile would read a
  // vault its logins are not in.
  test("a token that does not sign in, kept as one agent's, is never renewed by another's", async () => {
    const w = onParcels(daysOn(200), false);
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n- [id2]: amanati (expires: 2027-09-09)\n`);
    const before = text(w);
    const r = await named(w, ["add", "secrets", "--vault", "Amanati", "--renew", "y"]);
    expect([r.code, r.out, r.err.trim()]).toEqual([
      1,
      "",
      'setup: the profile reads the token of the agent "parcels", not of "amanati": name its vault with --vault',
    ]);
    expect(made(w)).toEqual([]);
    expect(text(w)).toBe(before);

    // A vault named as a word of the keyring's own command is told from the item all the same.
    const word = process.platform === "darwin" ? "Security" : "Service";
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n- [id2]: ${word.toLowerCase()} (expires: 2027-09-09)\n`);
    const asWord = await named(w, ["add", "secrets", "--vault", word, "--renew", "y"]);
    expect([asWord.code, asWord.err]).toEqual([1, expect.stringContaining('the profile reads the token of the agent "parcels", not of')]);
    expect(made(w)).toEqual([]);

    // An item left from an agent that is no more is no one's token.
    put(w, "agents", "- [id2]: amanati (expires: 2027-09-09)\n");
    put(w, "vaults", "Amanati\n");
    const left = await named(w, ["add", "secrets", "--vault", "Amanati", "--renew", "y"]);
    expect([left.err, left.code]).toEqual(["", 0]);
    expect(made(w)).toEqual(["pass-cli agent renew amanati --expiration 1y []"]);
  });

  // What the doctor and every stop say to do about such a token is `add secrets --renew y`.
  test("a token that does not sign in is renewed on a yes however far its day is, and its day is never read off its agent", async () => {
    for (const day of [daysOn(200), null]) {
      const w = onParcels(daysOn(200), false);
      const before = day === null ? text(w).replace(/token_expires = .*\n/, "") : text(w);
      writeFileSync(w.profile, before);
      const asked = await named(w, ["add", "secrets", ...IN_PARCELS]);
      expect(asked.err).toContain(
        '\n--renew\n  The token does not sign in (expired, revoked, or no network). Renew the agent "parcels", of the vault "Parcels", now?\n',
      );
      const no = await named(w, ["add", "secrets", "--renew", "n", ...IN_PARCELS]);
      expect([no.code, no.out, no.err.trim()]).toEqual([1, "", ENDED]);
      expect(made(w)).toEqual([]);
      expect(text(w)).toBe(before);

      const r = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS]);
      expect([r.err, r.code]).toEqual(["", 0]);
      expect(r.lines).toEqual([`  ok   the token is renewed, and ends on ${EXPIRES}`, `The profile is ${w.profile}.`]);
      expect(made(w)).toEqual(["pass-cli agent renew parcels --expiration 1y []"]);
      expect((written(w).secrets as Record<string, unknown>).token_expires).toBe(EXPIRES);
    }
  });

  test("the token's day is not read off an agent while the keyring cannot be read", async () => {
    const w = onParcels(daysOn(5));
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n- [id2]: amanati (expires: 2027-09-09)\n`);
    put(w, "no-keyring", "");
    const undated = text(w)
      .replace(/token_expires = .*\n/, "")
      .replace('"parcels"', '"amanati"');
    for (const before of [undated, undated.replace('"amanati"', '"parcels"')]) {
      writeFileSync(w.profile, before);
      const r = await named(w, ["add", "secrets"]);
      expect([r.code, r.err.trim()]).toEqual([
        1,
        "setup: the Keychain cannot be read (security: SecKeychainSearchCopyNext: User interaction is not allowed.): unlock it, or start it, then run this again",
      ]);
      expect(text(w)).toBe(before);
    }
  });

  // A new token ends the one the profile's own command goes on printing.
  test("a renewed token the profile read by a command of its own is read from the keyring that now holds it", async () => {
    const w = onParcels(daysOn(5));
    const own = text(w).replace(/token_command = .*\n/, 'token_command = ["/bin/cat", "TOKEN"]\n'.replace("TOKEN", `${w.state}/token`));
    writeFileSync(w.profile, own);
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toEqual([
      `  ok   the token is renewed, and ends on ${EXPIRES}; the profile now reads it from the Keychain`,
      `The profile is ${w.profile}.`,
    ]);
    expect(written(w).secrets).toEqual({
      manager: "proton-pass",
      token_command: ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"],
      token_expires: EXPIRES,
    });
  });

  // A renewal ends the old token at once, so a keyring that could not take the new one is found first.
  test("a token near its end is not renewed while the keyring cannot be read", async () => {
    const w = onParcels(daysOn(5));
    put(w, "no-keyring", "");
    const before = text(w);
    const r = await named(w, ["add", "secrets", "--renew", "y", ...IN_PARCELS]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      "setup: the Keychain cannot be read (security: SecKeychainSearchCopyNext: User interaction is not allowed.): unlock it, or start it, then run this again",
    ]);
    expect(made(w)).toEqual([]);
    expect(text(w)).toBe(before);
  });

  test("a hand-made token on a vault of no Latin letter: its day is asked, never another agent's, and setup renews none", async () => {
    const w = onParcels(daysOn(5));
    put(w, "token-vault", "日本");
    const dated = text(w);
    writeFileSync(w.profile, dated.replace(/token_expires = .*\n/, ""));
    const asked = await named(w, ["add", "secrets"]);
    expect(asked.err).toContain(stated("expires", "The day that token ends, as YYYY-MM-DD? Empty leaves it unrecorded."));
    writeFileSync(w.profile, dated);
    const r = await named(w, ["add", "secrets", "--renew", "y"]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      'setup: the vault name "日本" has no Latin letter or digit, and setup names the token after it: rename the vault, or name another with --vault',
    ]);
    expect(made(w)).toEqual([]);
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
  // D17, ruled 14-12-2026: the rulings are no longer asked; a new profile takes their defaults.
  test("every answer it can know it lacks is named in one stop before any sign-in: with two logins at its address, the pick alone, no ruling", async () => {
    const w = seeded(SECRETS);
    stored(
      w,
      { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
      { vault: "Shared", title: "Boxette", urls: ["https://www.boxette.ge"] },
    );
    const r = await named(w, ["add", "forwarder", "boxette"], registry(w, "none"));
    expect(r.code).toBe(1);
    const said = r.err.trim().split("\n");
    expect(said[0]).toBe(`setup: add forwarder boxette ${STOPPED}`);
    expect(said.filter((l) => l.startsWith("--"))).toEqual(["--login"]);
    expect(r.err).toContain(
      stated("login", "Boxette: which login signs in?", "    1  Personal/Boxette", "    2  Shared/Boxette", "  One number."),
    );
    expect(w.boxette.requests).toEqual([]);
    expect(text(w)).toBe(SECRETS);

    const picked = await named(w, ["add", "forwarder", "boxette", "--login", "2"], registry(w, "none"));
    expect([picked.err, picked.code]).toEqual(["", 0]);
    expect((written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.login).toBe("Shared/Boxette");
  });

  test("a login found whose sign-in fails is said once and not tried again: nothing is written", async () => {
    const w = seeded(SECRETS);
    stored(w, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] });
    w.account.loginAnswer = { status: 401, body: '{"error":"wrong password"}' };
    const r = await named(w, ["add", "forwarder", "boxette"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.lines.filter((l) => l.startsWith("  FIX  Boxette")).length).toBe(1);
    expect(r.err.trim()).toBe("setup: add forwarder boxette added nothing");
    expect(text(w)).toBe(SECRETS);
  });

  test("one login at its address is found and used, said with where it is: nothing asked, each vault listed once", async () => {
    const w = seeded(SECRETS);
    stored(
      w,
      { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
      { vault: "Bank", title: "Bank", urls: ["https://bank.example"] },
    );
    const r = await named(w, ["add", "forwarder", "boxette"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toContain("  ok   Boxette: login Personal/Boxette, found by its address");
    expect((written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.login).toBe("Personal/Boxette");
    expect(
      calls(w)
        .filter((c) => c.includes("item list"))
        .sort(),
    ).toEqual([
      "pass-cli item list Bank --filter-type login --filter-state active --output json --show-secrets []",
      "pass-cli item list Personal --filter-type login --filter-state active --output json --show-secrets []",
    ]);
  });

  test("a profile's [declare] is kept as it is: a second forwarder's defaults never touch it", async () => {
    const has = seeded(SECRETS + DECLARE);
    const r = await named(has, ["add", "forwarder", "boxette", "--login", "Personal/Boxette"], registry(has, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(has).declare).toEqual({ shipping: true, gift_cards: false });
  });

  test("its services, unasked, are those of its defaults Boxette's own list offers; one given off the list is no answer", async () => {
    const flags = ["add", "forwarder", "boxette", "--login", "Personal/Boxette"];
    const services = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.always_on_services;
    const w = seeded(SECRETS + DECLARE);
    expect((await named(w, flags, registry(w, "none"))).err).toBe("");
    expect(services(w)).toEqual([2, 113, 203, 209]);

    const offered = LIMITS.shipmentServices as Record<number, unknown>;
    const decrease = offered[2];
    delete offered[2];
    try {
      const without = seeded(SECRETS + DECLARE);
      expect((await named(without, flags, registry(without, "none"))).err).toBe("");
      expect(services(without)).toEqual([113, 203, 209]);
    } finally {
      offered[2] = decrease;
    }

    const off = seeded(SECRETS + DECLARE);
    const refused = await named(off, [...flags, "--always-on-services", "113 208"], registry(off, "none"));
    expect(refused.err.trim().split("\n").slice(0, 5)).toEqual([
      'setup: --always-on-services "113 208" is no answer to:',
      "",
      "--always-on-services",
      "  Which Boxette services go on every parcel?",
      `    ${"2".padStart(3)}  service 2    $0.00`,
    ]);
    expect(text(off)).toBe(SECRETS + DECLARE);
  });

  // 07-12-2026, the first live run: a newcomer's first status listed nine parcels as "no order on record".
  // Ruled 22-12-2026: left out unasked; `--earlier n` keeps them raised.
  test("parcels the forwarder already carries are left out of what needs the user unasked: each is noted in the ledger, a delivered one never", async () => {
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
    const unasked = await named(w, flags, registry(w, "none"));
    expect([unasked.err, unasked.code]).toEqual(["", 0]);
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

    const odd = seeded(SECRETS + DECLARE);
    odd.parcels.push(listed(4, "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE"));
    const refused = await named(odd, [...flags, "--earlier", "maybe"], registry(odd, "none"));
    expect(refused.err).toStartWith(
      'setup: --earlier "maybe" is no answer to:\n\n--earlier\n  Boxette already has a parcel from before this setup.',
    );
    expect(existsSync(ledger(odd))).toBe(false);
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
    const roomCodes = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.room_codes;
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
    const bare = await named(own, ["add", "forwarder", "boxette", "--login", "Bare", ...RULINGS], registry(own, "none"));
    expect(bare.code).toBe(1);
    expect(bare.lines).toContain("  FIX  profile: forwarders.boxette.login must be <vault>/<item title>, got Bare");
    expect(text(own)).toBe(SECRETS + DECLARE);

    const ONE_PASSWORD = '[secrets]\nmanager = "1password"\n';
    const op = seeded(ONE_PASSWORD + DECLARE);
    const word = await named(op, ["add", "forwarder", "boxette", "--login", "new", ...RULINGS], registry(op, "none"));
    expect(word.code).toBe(1);
    expect(word.lines).toContain("  FIX  profile: forwarders.boxette.login must be op://<vault>/<item> without the field, got new");
    expect(calls(op)).toEqual([]);
    expect(text(op)).toBe(ONE_PASSWORD + DECLARE);
  });
});

describe("add forwarder, with a token of the scripts' own", () => {
  const boxette = ["add", "forwarder", "boxette", ...IN_PARCELS];
  const login = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.login;

  test("the one login at its address in the token's vault is found, each opened by its id, and used; a title given is an item of that vault", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const r = await named(w, boxette, registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toContain("  ok   Boxette: login Parcels/Boxette, found by its address");
    expect(login(w)).toBe("Parcels/Boxette");
    expect(calls(w)).toContain("pass-cli item list Parcels --filter-type login --filter-state active --output json [token]");
    expect(calls(w).filter((c) => c.includes("--item-id")).length).toBe(3);
    expect(calls(w).filter((c) => c.includes("--show-secrets"))).toEqual([]);

    const at = holding(seeded(TOKEN_SECRETS));
    const titled = await named(at, [...boxette, "--login", "Boxette", ...LAW, ...RULINGS], registry(at, "none"));
    expect([titled.err, titled.code]).toEqual(["", 0]);
    expect(titled.lines).toContain("  ok   Boxette: signed in, 0 parcels read");
    expect(login(at)).toBe("Parcels/Boxette");
    expect(writes(at.boxette.requests)).toEqual([]);
  });

  test("two logins at its address are one pick, answered by its number", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    put(w, "view-amazon", passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://www.boxette.ge"] }));
    const asked = await named(w, boxette, registry(w, "none"));
    expect(asked.err).toContain(
      stated("login", "Boxette: which login signs in?", "    1  Parcels/Amazon", "    2  Parcels/Boxette", "  One number."),
    );
    const r = await named(w, [...boxette, "--login", "2"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(login(w)).toBe("Parcels/Boxette");
  });

  test("no login at its address in the token's vault stops, naming the vault and the address to store it under", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    put(w, "titles", '{"items":[]}');
    const r = await named(w, boxette, registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      'setup: Proton Pass holds no login at boxette.ge in the vault its token reads ("Parcels"): store yours there with the address https://boxette.ge, then run this again',
    );
    expect(text(w)).toBe(TOKEN_SECRETS);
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
    keptSignIn(w.dir, "boxette.json", { token: "t", login: "Parcels/Missing", api: w.boxette.url });
    const r = await named(w, [...boxette, "--login", "Parcels/Missing", ...LAW, ...RULINGS], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.lines).toContain(
      '  FIX  Boxette: could not read the login from Proton Pass Parcels/Missing: Error: No item found with title; the token reads the vault "Parcels" alone: the item must sit there',
    );
    expect(text(w)).toBe(TOKEN_SECRETS);
  });

  test("a login of a vault the session does not list is said by its own read, and asked for again", async () => {
    const under = holding(seeded(TOKEN_SECRETS));
    const r = await named(under, [...boxette, "--login", "Personal/Boxette", ...LAW, ...RULINGS], registry(under, "none"));
    expect(r.lines).toContain(
      '  FIX  Boxette: could not read the login from Proton Pass Personal/Boxette: Error: No item found with title; the token reads the vault "Parcels" alone: the item must sit there',
    );
    expect(r.err).toContain("Boxette (boxette.ge): which item in");

    const own = seeded('[secrets]\nmanager = "1password"\naccount = "my"\n', { op: OP_OWN });
    opStored(own, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] });
    const o = await named(
      own,
      ["add", "forwarder", "boxette", "--login", "op://Nowhere/Boxette", ...LAW, ...RULINGS],
      registry(own, "none"),
    );
    expect(o.out).toContain("  FIX  Boxette: could not read the login from 1Password op://Nowhere/Boxette: ");
    expect(o.err).toContain("Boxette (boxette.ge): which item in");
  });
});

// The vault a login is looked up in, and whose agent a renewal renews, is the one the profile's
// token reads, asked of the token's own session: --vault names a vault to make, and on a profile
// with a token only picks among several the token reads.
describe("the vault of a profile's token, with no --vault", () => {
  const boxette = ["add", "forwarder", "boxette"];
  const login = (w: World): unknown => (written(w).forwarders as Record<string, Record<string, unknown>>).boxette!.login;
  const listings = (w: World): string[] => calls(w).filter((c) => c.includes("item list"));

  test("a login is found in the vault the token reads, and a title given is an item of that vault", async () => {
    const w = holding(seeded(TOKEN_SECRETS));
    const found = await named(w, boxette, registry(w, "none"));
    expect([found.err, found.code]).toEqual(["", 0]);
    expect(login(w)).toBe("Parcels/Boxette");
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

  test("a token that reads several vaults: the find reads each, and --vault narrows it to one the token reads", async () => {
    const w = holding(seeded(TOKEN_SECRETS), "Parcels\nSpare\n");
    const r = await named(w, boxette, registry(w, "none"));
    expect(r.err).toContain(
      stated("login", "Boxette: which login signs in?", "    1  Parcels/Boxette", "    2  Spare/Boxette", "  One number."),
    );
    expect(listings(w).length).toBe(2);

    const other = await named(w, [...boxette, "--vault", "Amanati"], registry(w, "none"));
    expect(other.err.trim()).toBe(
      'setup: the profile\'s token reads the vaults "Parcels", "Spare", not "Amanati": name one of them with --vault',
    );
    // A title shared in a vault --vault leaves out is no concern of the pick.
    const twice = ["Boxette", "Boxette"].map((title) => ({ id: "boxette", share_id: "share", title }));
    put(w, "titles-Parcels", JSON.stringify({ items: twice }));
    const picked = await named(w, [...boxette, "--vault", "Spare"], registry(w, "none"));
    expect([picked.err, picked.code]).toEqual(["", 0]);
    expect(login(w)).toBe("Spare/Boxette");
  });

  // What the stop at a shared title says to run again.
  test("a whole reference needs no --vault under a token that reads several; one that does not sign in is asked for again off its own vault", async () => {
    const w = holding(seeded(TOKEN_SECRETS), "Parcels\nSpare\n");
    const r = await named(w, [...boxette, "--login", "Spare/Boxette", ...LAW, ...RULINGS], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(login(w)).toBe("Spare/Boxette");

    const wrong = holding(seeded(TOKEN_SECRETS), "Parcels\nSpare\n");
    const again = await named(wrong, [...boxette, "--login", "Spare/Missing", ...LAW, ...RULINGS], registry(wrong, "none"));
    expect(again.err).toContain('Boxette (boxette.ge): which item in "Spare" holds your login?');
    expect(text(wrong)).toBe(TOKEN_SECRETS);

    // --vault given is still held to what the token reads.
    const nowhere = await named(
      wrong,
      [...boxette, "--vault", "Nowhere", "--login", "Spare/Boxette", ...LAW, ...RULINGS],
      registry(wrong, "none"),
    );
    expect(nowhere.err.trim()).toBe(
      'setup: the profile\'s token reads the vaults "Parcels", "Spare", not "Nowhere": name one of them with --vault',
    );

    // A bare title is an item of one vault, which only --vault tells.
    const bare = await named(wrong, [...boxette, "--login", "Boxette", ...LAW, ...RULINGS], registry(wrong, "none"));
    expect(bare.err.trim()).toBe(
      'setup: the profile\'s token reads 2 vaults ("Parcels", "Spare"): name the one your logins are in with --vault',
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
    w.account.office = null;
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
    const r = await named(w, [...given, "--pickup-office-id", "1"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(w).declare).toEqual({ shipping: true, gift_cards: false });
  });

  // No shipped forwarder asks a yes or no beside a typed answer since 22-12-2026 (`--earlier` went unasked);
  // a table may still ask one, so a stand-in's insurance ruling here has no default.
  test("for a typed answer and a yes-or-no one at once, it says how many of each, as a question tool asks them apart", async () => {
    const w = seeded(SECRETS + DECLARE);
    stored(
      w,
      { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
      { vault: "Shared", title: "Boxette", urls: ["https://boxette.ge"] },
    );
    const asking = `{ boxette: { ...BOXETTE_TABLE, roomCode: "none", defaults: { ...BOXETTE_TABLE.defaults, api: ${JSON.stringify(w.boxetteUrl)} }, questions: BOXETTE_TABLE.questions.map((q) => (q.key === "insurance_top_up" ? { ...q, byDefault: undefined } : q)) } }`;
    const asked = await named(w, ["add", "forwarder", "boxette"], asking);
    const [first, ...questions] = asked.err.trim().split(/\n\n(?=--)/);
    expect(first).toBe(
      "setup: add forwarder boxette needs 2 answers: 1 typed, 1 yes or no. Put each to the user, then run it again with every flag.",
    );
    expect(questions.map((q) => q.split("\n")[0])).toEqual(["--login", "--insurance-top-up"]);
    expect(questions[1]).toBe(
      [
        "--insurance-top-up",
        "  When a parcel is worth more than Boxette's insurance covers, pay its extra insurance?",
        "    y  the whole value is insured",
        "    n  the rest stays uninsured",
      ].join("\n"),
    );
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  // reference/setup.md shows the agent one stop whole: a ruling that changes what a stop asks turns
  // this red (D17's defaults left the last example asking what no stop asked, found 24-12-2026).
  test("the stop reference/setup.md shows is what its command prints, on a first profile", async () => {
    const doc = readFileSync(join(SKILL_ROOT, "reference", "setup.md"), "utf8");
    const shown = [...doc.matchAll(/^```\n(setup: [\s\S]*?)\n```$/gm)].map((m) => m[1]!);
    expect(shown).toHaveLength(1);
    const w = seeded(SECRETS);
    stored(w, { vault: "Personal", title: "Camex", urls: ["https://camex.ge"] });
    const stop = await named(w, shown[0]!.match(/^setup: (.+?) needs /)![1]!.split(" "), DEAD_CAMEX);
    expect(stop.err.trim()).toBe(shown[0]!);
    expect(text(w)).toBe(SECRETS);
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

  // Phase 3e: a login is found at its server's host, so it is never asked before the server is known.
  test("with neither its server published nor its login given, the server alone is asked; its login is then looked for at that host", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "a@unknown.test"]);
    expect(r.code).toBe(1);
    expect(lacking(r.err)).toEqual(["imap"]);
    expect(r.err).toStartWith(`setup: add mailbox a@unknown.test ${STOPPED}`);
    expect(text(w)).toBe(SECRETS);

    const typed = await named(w, ["add", "mailbox", "a@unknown.test", "--imap", "mail.unknown.test:993"]);
    expect(typed.err.trim()).toBe(
      "setup: Proton Pass holds no password for a@unknown.test: store it there with the address https://mail.unknown.test and the user name a@unknown.test, then run this again",
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("with no browser found to print its mail, the one setup installs is asked for before the mailbox is added", async () => {
    const w = seeded(SECRETS + NO_BROWSER);
    withoutBrowser(w);
    installable(w, []);
    const add = ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail"];
    if (process.platform !== "darwin") {
      fakeBin(w.dir, "apt-get", "exit 0");
      expect((await named(w, add)).err.trim()).toBe(pasting("sudo apt install chromium"));
      expect(text(w)).toBe(SECRETS + NO_BROWSER);
      return;
    }

    expect((await named(w, add)).err).toContain(
      "--install\n  The scripts need Google Chrome: install it now?\n    brew install google-chrome\n",
    );
    expect(text(w)).toBe(SECRETS + NO_BROWSER);
  });

  // Phase 3e: what a mailbox runs is installed on one yes, then the mailbox is added in the same run.
  test("without himalaya the first question is the yes that installs it, the command shown; on a yes the mailbox is added", async () => {
    const w = seeded(SECRETS, { himalaya: null });
    installable(w, ["himalaya"]);
    put(w, "folders-provider.json", ALL_MAIL);
    put(w, "item", mailItem("a@provider.test", "a"));
    const add = ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail"];
    const asked = await named(w, add);
    expect(asked.err.trim()).toBe(
      `setup: add mailbox a@provider.test ${STOPPED}\n\n${stated(
        "install",
        "The scripts need himalaya: install it now?",
        `  ${HIMALAYA_RUN}`,
        "  y  it is installed now, with no password asked",
        "  n  nothing is installed, and setup stops",
      )}`,
    );
    expect(calls(w)).toEqual([]);

    const no = await named(w, [...add, "--install", "n"]);
    expect(no.err.trim()).toBe(`setup: nothing installed: in a terminal run \`${HIMALAYA_RUN}\`, then run this again`);
    expect(text(w)).toBe(SECRETS);

    const r = await named(w, [...add, "--install", "y"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   himalaya: installed", "  ok   provider: 2 folders answer", `The profile is ${w.profile}.`]);
    // The two sides of a pipe log in either order.
    expect(installers(w).sort()).toEqual(
      process.platform === "darwin"
        ? ["brew install himalaya"]
        : [
            "curl -fsSL https://github.com/pimalaya/himalaya/releases/latest/download/himalaya.x86_64-linux.tgz",
            `tar -xz -C ${w.dir}/.local/bin himalaya`,
          ],
    );
    expect((written(w).mailboxes as unknown[]).length).toBe(1);
  });

  test("what needs a password to install is one line to paste in a terminal: nothing is asked, run or written", async () => {
    const w = seeded(SECRETS, { pdftotext: null });
    // A Homebrew folder that holds no brew, as /usr/local/bin on many a Mac, is no Homebrew.
    mkdirSync(w.env.AMANATI_HOMEBREW!, { recursive: true });
    if (process.platform !== "darwin") {
      fakeBin(w.dir, "apt-get", "exit 0");
    }

    const r = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail", "--install", "y"]);
    expect(r.code).toBe(1);
    expect(lacking(r.err)).toEqual([]);
    expect(r.err.trim()).toBe(machinePaste("sudo apt install poppler-utils"));
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  // Homebrew's installer leaves PATH to the user (on Apple silicon, /opt/homebrew/bin): run again with
  // that undone, the stop names the folder rather than the installer a second time. Linux reads no
  // Homebrew folder.
  test("Homebrew in its own folder, off PATH, is named as such, not as missing", async () => {
    const w = seeded(SECRETS, { pdftotext: null });
    mkdirSync(w.env.AMANATI_HOMEBREW!, { recursive: true });
    fakeBin(w.env.AMANATI_HOMEBREW!, "brew", "exit 0");
    if (process.platform !== "darwin") {
      fakeBin(w.dir, "apt-get", "exit 0");
    }

    const r = await named(w, ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail", "--install", "y"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      process.platform === "darwin"
        ? `setup: Homebrew is installed in ${w.env.AMANATI_HOMEBREW}, which is not on PATH: add that folder to PATH, then start a new session and run this again`
        : pasting("sudo apt install poppler-utils"),
    );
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

  // Phase 3e: Proton Mail's Bridge and its paid plan are said before anything else, the install's yes included.
  test("a Bridge that does not answer stops first, saying Proton Mail is read through it on a paid plan: nothing asked, installed or written", async () => {
    const w = seeded(SECRETS, { himalaya: null });
    installable(w, ["himalaya"]);
    put(w, "no-bridge", "");
    const r = await named(w, ["add", "mailbox", "someone@proton.me"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Mail is read through its Bridge, which needs a paid Proton Mail plan, and no Bridge answered on 127.0.0.1:1143: start it, then run this again",
    );
    expect(lacking(r.err)).toEqual([]);
    expect(installers(w)).toEqual([]);
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("under --imap, what is not host:port is said and nothing is written; a plain port with starttls is taken", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-elsewhere.json", folders(["INBOX"]));
    put(w, "item", mailItem("me@elsewhere.test"));
    const flags = ["add", "mailbox", "me@elsewhere.test", "--login", "Personal/Else"];
    const wrong = await named(w, [...flags, "--imap", "mail.elsewhere.test"]);
    expect(wrong.code).toBe(1);
    expect(wrong.err.trim()).toBe('setup: --imap "mail.elsewhere.test" is no server as host:port, such as imap.example.com:993');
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
    expect(r.err.trim()).toStartWith("setup: himalaya -a provider --json imap failed: IMAP AUTHENTICATE PLAIN failed: ");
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

// 22-12-2026: a domain that publishes no settings is asked about through its MX, as Thunderbird's
// own wizard does: the host its mail goes to, then each of that host's domains, nearest first. The
// server found is offered in the --imap question and never used unconfirmed, since DNS is not
// authenticated (the maintainer, that night, on a security review). The stand-in DNS holds each
// domain's MX (setup-world.ts).
describe("add mailbox on a domain of its own, its server offered through its MX", () => {
  const boxes = (w: World): Record<string, unknown>[] => written(w).mailboxes as Record<string, unknown>[];
  const asked = (domain: string, offered?: string): string =>
    `setup: add mailbox a@${domain} ${STOPPED}\n\n--imap\n  No published settings for ${domain}. Its IMAP server, as host:port (add " starttls" after a plain port)?${offered ? `\n    ${offered}` : ""}`;

  test("Google Workspace: its MX at Google, so Gmail's server is offered and nothing else is done; confirmed, its app password is found as Gmail's is", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-workspace.json", ALL_MAIL);
    stored(w, { vault: "Personal", title: "Workspace", urls: ["https://myaccount.google.com"], email: "a@workspace.test" });
    const offered = await named(w, ["add", "mailbox", "a@workspace.test"]);
    expect(offered.code).toBe(1);
    expect(offered.err.trim()).toBe(asked("workspace.test", "Its mail goes to google.com, whose server is imap.gmail.com:993."));
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);

    const r = await named(w, ["add", "mailbox", "a@workspace.test", "--imap", "imap.gmail.com:993"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toEqual([
      "  ok   a@workspace.test: login Personal/Workspace, found by its address",
      "  ok   workspace: 2 folders answer",
      `The profile is ${w.profile}.`,
    ]);
    expect(boxes(w)).toEqual([
      {
        name: "workspace",
        imap: "imaps://imap.gmail.com:993",
        user: "a@workspace.test",
        password: "Personal/Workspace",
        search: ["Everything", "Bin"],
      },
    ]);
  });

  test("a Proton domain: its MX at Proton, so the Bridge is offered; confirmed, its certificate is read off it", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-protondomain.json", folders(["INBOX"]));
    put(w, "item", mailItem("a@protondomain.test"));
    const offered = await named(w, ["add", "mailbox", "a@protondomain.test", "--login", "Personal/Bridge"]);
    expect(offered.err.trim()).toBe(asked("protondomain.test", "Its mail goes to protonmail.ch, whose server is 127.0.0.1:1143 starttls."));
    expect(existsSync(join(dirname(w.profile), "bridge-cert.pem"))).toBe(false);

    const r = await named(w, ["add", "mailbox", "a@protondomain.test", "--login", "Personal/Bridge", "--imap", "127.0.0.1:1143 starttls"]);
    expect(r.err).toBe("");
    expect(boxes(w)).toEqual([
      {
        name: "protondomain",
        imap: "imap://127.0.0.1:1143",
        starttls: true,
        cert: "bridge-cert.pem",
        user: "a@protondomain.test",
        password: "Personal/Bridge",
        search: ["INBOX"],
      },
    ]);
  });

  test("Microsoft 365: its MX at Outlook, which takes OAuth alone, so it is refused before anything is asked, naming where its mail goes", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "a@m365.test"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: m365.test's mail goes to mail.protection.outlook.com, which opens to no password over IMAP, an app password included (OAuth only; Outlook.com since 16-09-2024), and these scripts sign in no other way: hand over each order's invoice PDF, or forward its mail to a mailbox that takes an app password",
    );
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("of the MX host's domains, the nearest that publishes settings is offered", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "a@regional.test", "--login", "Personal/Mail"]);
    expect(r.err.trim()).toBe(asked("regional.test", "Its mail goes to eu.provider.test, whose server is imap.eu.provider.test:993."));
  });

  test("an MX no provider publishes settings for (a filtering service), and a domain that takes no mail, are asked for the server as before", async () => {
    for (const domain of ["filtered.test", "nomail.test"]) {
      const w = seeded(SECRETS);
      const r = await named(w, ["add", "mailbox", `a@${domain}`, "--login", "Personal/Mail", "--archive", "n"]);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(asked(domain));
      expect(text(w)).toBe(SECRETS);
    }
  });

  test("--imap given is taken before the MX is asked: a Microsoft 365 domain's own server is used, not refused", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-m365.json", folders(["INBOX"]));
    put(w, "item", mailItem("a@m365.test"));
    const r = await named(w, ["add", "mailbox", "a@m365.test", "--login", "Personal/Mail", "--imap", "mail.m365.test:993"]);
    expect(r.err).toBe("");
    expect(boxes(w)[0]).toMatchObject({ imap: "imaps://mail.m365.test:993", user: "a@m365.test" });
  });

  test("a domain's own published settings still come before a given --imap: another server is refused, never dropped", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-provider.json", folders(["INBOX"]));
    put(w, "item", mailItem("a@provider.test", "a"));
    const adding = ["add", "mailbox", "a@provider.test", "--login", "Personal/Mail", "--imap"];
    const r = await named(w, [...adding, "mail.elsewhere.test:993"]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      `setup: provider.test's mail is read at imap.provider.test:993, not at --imap "mail.elsewhere.test:993": leave --imap out`,
    ]);
    expect(text(w)).toBe(SECRETS);

    const same = await named(w, [...adding, "imap.provider.test:993"]);
    expect(same.err).toBe("");
    expect(boxes(w)[0]).toMatchObject({ imap: "imaps://imap.provider.test:993", user: "a" });
  });
});

// Phase 3e: a mailbox's password is found as a forwarder's login is, at its provider's app-password
// page or its IMAP host, then held to the mailbox's own login: an app password's item carries the
// page's address (myaccount.google.com), and two Gmail mailboxes' items share it.
describe("add mailbox, its password found by its address", () => {
  const appPassword = (title: string, email: string, vault = "Personal"): Stored => ({
    vault,
    title,
    urls: ["https://myaccount.google.com"],
    email,
  });
  const boxes = (w: World): Record<string, unknown>[] => written(w).mailboxes as Record<string, unknown>[];
  const himalayaCalls = (w: World): string[] => calls(w).filter((c) => c.startsWith("himalaya"));
  const BANK: Stored = { vault: "Personal", title: "Bank", urls: ["https://bank.example"] };

  test("one stored for the address, at the page's host or the server's, is found and used, said in a line: nothing asked", async () => {
    for (const urls of [["https://myaccount.google.com"], ["imap.gmail.com"]]) {
      const w = seeded(SECRETS);
      put(w, "folders-gmail.json", ALL_MAIL);
      stored(w, { vault: "Personal", title: "Gmail", urls, email: "someone@gmail.com" }, BANK);
      const r = await named(w, ["add", "mailbox", "someone@gmail.com"]);
      expect([r.err, r.code]).toEqual(["", 0]);
      expect(r.lines).toEqual([
        "  ok   someone@gmail.com: login Personal/Gmail, found by its address",
        "  ok   gmail: 2 folders answer",
        `The profile is ${w.profile}.`,
      ]);
      expect(boxes(w)).toEqual([
        {
          name: "gmail",
          imap: "imaps://imap.gmail.com:993",
          user: "someone@gmail.com",
          password: "Personal/Gmail",
          search: ["Everything", "Bin"],
        },
      ]);
    }
  });

  test("two Gmail mailboxes' app passwords at the one address: each mailbox takes its own, nothing asked", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-gmail.json", ALL_MAIL);
    put(w, "folders-gmail2.json", ALL_MAIL);
    stored(w, appPassword("Gmail A", "a@gmail.com"), appPassword("Gmail B", "b@gmail.com"));
    const a = await named(w, ["add", "mailbox", "a@gmail.com"]);
    expect([a.err, a.code]).toEqual(["", 0]);
    expect(a.lines).toContain("  ok   a@gmail.com: login Personal/Gmail A, found by its address");
    const b = await named(w, ["add", "mailbox", "b@gmail.com"]);
    expect([b.err, b.code]).toEqual(["", 0]);
    expect(b.lines).toContain("  ok   b@gmail.com: login Personal/Gmail B, found by its address");
    expect(boxes(w).map((m) => [m.name, m.user, m.password])).toEqual([
      ["gmail", "a@gmail.com", "Personal/Gmail A"],
      ["gmail2", "b@gmail.com", "Personal/Gmail B"],
    ]);
  });

  test("two that both carry the address are one pick, answered by its number", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-gmail.json", ALL_MAIL);
    stored(w, appPassword("Gmail", "a@gmail.com"), appPassword("Gmail (laptop)", "a@gmail.com", "Shared"));
    const asked = await named(w, ["add", "mailbox", "a@gmail.com"]);
    expect(asked.code).toBe(1);
    expect(lacking(asked.err)).toEqual(["login"]);
    expect(asked.err).toContain(
      stated("login", "a@gmail.com: which login signs in?", "    1  Personal/Gmail", "    2  Shared/Gmail (laptop)", "  One number."),
    );
    expect(himalayaCalls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);

    const picked = await named(w, ["add", "mailbox", "a@gmail.com", "--login", "2"]);
    expect([picked.err, picked.code]).toEqual(["", 0]);
    expect(boxes(w)[0]!.password).toBe("Shared/Gmail (laptop)");
  });

  test("logins of one title that are others' stop no mailbox whose own login has a title to itself; with none such, the stop names them", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-gmail.json", ALL_MAIL);
    const google = [appPassword("Google", "a@gmail.com"), appPassword("Google", "b@gmail.com")];
    stored(w, ...google, appPassword("Gmail app password", "someone@gmail.com"));
    const r = await named(w, ["add", "mailbox", "someone@gmail.com"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(boxes(w).map((m) => m.password)).toEqual(["Personal/Gmail app password"]);
    expect(calls(w).filter((c) => c.includes("--item-title Google"))).toEqual([]);

    const none = seeded(SECRETS);
    stored(none, ...google);
    expect((await named(none, ["add", "mailbox", "b@gmail.com"])).err.trim()).toBe(
      'setup: Proton Pass holds no password for b@gmail.com: make an app password at https://myaccount.google.com/apppasswords and store it there with the address https://myaccount.google.com and the user name b@gmail.com, then run this again. "Personal/Google" was not read, since it names more than one item: if one of them is meant, give the others another title',
    );
    expect(text(none)).toBe(SECRETS);
  });

  test("none stored: one stop naming the manager, the page that makes one as a link, the address and the user name to store it under", async () => {
    const w = seeded(SECRETS);
    stored(w, BANK);
    const r = await named(w, ["add", "mailbox", "someone@gmail.com"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass holds no password for someone@gmail.com: make an app password at https://myaccount.google.com/apppasswords and store it there with the address https://myaccount.google.com and the user name someone@gmail.com, then run this again",
    );
    expect(himalayaCalls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("a provider the table does not hold: the stop names its IMAP host and the user name, and no page", async () => {
    const w = seeded(SECRETS);
    stored(w, BANK);
    const r = await named(w, ["add", "mailbox", "a@provider.test"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass holds no password for a@provider.test: store it there with the address https://imap.provider.test and the user name a, then run this again",
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("one found at the address that is another mailbox's is passed over unsaid: never used, never sent to a server", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-gmail.json", ALL_MAIL);
    stored(w, appPassword("Gmail", "other@gmail.com"));
    const r = await named(w, ["add", "mailbox", "someone@gmail.com"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.trim()).toStartWith("setup: Proton Pass holds no password for someone@gmail.com: ");
    // It was found and read, and the guard refused it.
    expect(calls(w)).toContain("pass-cli item view --vault-name Personal --item-title Gmail --output json []");
    expect(himalayaCalls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);
  });

  test("--login naming an item is taken as given: nothing is looked for but another of its title", async () => {
    const w = seeded(SECRETS);
    put(w, "folders-gmail.json", ALL_MAIL);
    stored(w, appPassword("Gmail", "someone@gmail.com"));
    put(w, "item", mailItem("someone@gmail.com"));
    const r = await named(w, ["add", "mailbox", "someone@gmail.com", "--login", "Personal/Other"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toEqual(["  ok   gmail: 2 folders answer", `The profile is ${w.profile}.`]);
    expect(boxes(w)[0]!.password).toBe("Personal/Other");
    expect(calls(w).filter((c) => c.includes("item list"))).toEqual([
      "pass-cli item list Personal --filter-type login --filter-state active --output json []",
    ]);
  });
});

describe("add amazon", () => {
  test("its login is its table", async () => {
    const w = seeded(SECRETS);
    withBrowser(w, "Google Chrome");
    debuggingPort(w);
    await named(w, ["add", "amazon", "--login", "Personal/Amazon"]);
    expect(written(w).amazon).toEqual({ login: "Personal/Amazon" });
  });

  // D14: a new Amazon's browser is found, written with a profile of its own, started, and its
  // sign-in opened for the user, who signs in there once.
  const AMAZON = '\n[amazon]\nlogin = "Personal/Amazon"\n';
  const ADD = ["add", "amazon", "--login", "Personal/Amazon"];
  const GUESSED = "  ok   browser: Google Chrome, on a profile of its own — `--browser <path>` names another";
  const SIGN_IN = (name: string): string => `  ok   Amazon: its sign-in is open in ${name} — the user signs in there once`;
  const OWN_DIR = (w: World): string => join(w.dir, ".local", "share", "amanati", "browser");
  const SIGN_IN_PAGE = "https://www.amazon.com/your-orders/orders";

  test("the first browser found is written with a profile of its own and started, and Amazon's sign-in is opened in front, the tab left open", async () => {
    const w = seeded(SECRETS);
    withBrowser(w, "Brave");
    const chrome = withBrowser(w, "Google Chrome");
    const port = debuggingPort(w);
    const r = await named(w, ADD);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([GUESSED, SIGN_IN("Google Chrome"), `The profile is ${w.profile}.`]);
    expect(written(w)).toEqual({
      secrets: { manager: "proton-pass" },
      amazon: { login: "Personal/Amazon" },
      browser: { chromium: chrome, user_data_dir: OWN_DIR(w), cdp_url: port.url },
    });
    expect(port.sent.map((s) => s.method)).toEqual(["Page.enable", "Page.navigate", "Page.bringToFront"]);
    expect(port.sent[1]!.params.url).toBe(SIGN_IN_PAGE);
    expect(port.http.filter((h) => h.includes("/json/close"))).toEqual([]);
  });

  test("--browser names another in a word: given at first, it is no guess; given after, once the first is quit, it replaces the guess in place", async () => {
    const w = seeded(SECRETS);
    const chrome = withBrowser(w, "Google Chrome");
    const brave = withBrowser(w, "Brave");
    const edge = withBrowser(w, "Microsoft Edge");
    const port = debuggingPort(w);
    const given = await named(w, [...ADD, "--browser", brave]);
    expect(given.lines).toEqual(["  ok   browser: Brave, on a profile of its own", SIGN_IN("Brave"), `The profile is ${w.profile}.`]);
    expect(written(w).browser).toEqual({ chromium: brave, user_data_dir: OWN_DIR(w), cdp_url: port.url });
    expect(written(w).browser).not.toMatchObject({ chromium: chrome });

    await port.quit();
    const after = await named(w, ["add", "amazon", "--browser", edge]);
    expect(after.err).toBe("");
    expect(after.lines[0]).toBe("  ok   browser: Microsoft Edge, on a profile of its own");
    expect(after.lines.at(-1)).toBe(`The profile is ${w.profile}.`);
    expect(written(w)).toEqual({
      secrets: { manager: "proton-pass" },
      amazon: { login: "Personal/Amazon" },
      browser: { chromium: edge, user_data_dir: OWN_DIR(w), cdp_url: port.url },
    });
  });

  test("--browser that names no program is refused, and nothing is written", async () => {
    const w = seeded(SECRETS);
    withBrowser(w, "Google Chrome");
    const port = debuggingPort(w);
    const unrunnable = withBrowser(w, "Brave", 0o644);
    for (const path of [join(w.dir, "no-such-browser"), unrunnable, w.dir]) {
      const r = await named(w, [...ADD, "--browser", path]);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(`setup: --browser ${path} is no program: give the binary of a browser you have`);
    }

    expect(text(w)).toBe(SECRETS);
    expect(port.http).toEqual([]);
  });

  test("none found and no Homebrew to install one: a stop naming the four, and nothing is written", async () => {
    const w = seeded(SECRETS);
    withoutBrowser(w);
    const r = await named(w, ADD);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: no browser found: install Google Chrome, Brave, Microsoft Edge or Chromium, or give the binary of one you have with --browser <path>, then run this again",
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("none found on macOS with Homebrew: Google Chrome installed on one yes, then found", async () => {
    const w = seeded(SECRETS);
    withoutBrowser(w);
    installable(w, []);
    const port = debuggingPort(w);
    const stop = await named(w, ADD);
    if (process.platform !== "darwin") {
      expect(stop.err.trim()).toStartWith("setup: no browser found: ");
      return;
    }

    expect(lacking(stop.err)).toEqual(["install"]);
    expect(stop.err).toContain(
      "--install\n  The scripts need Google Chrome: install it now?\n    brew install google-chrome\n    y  it is installed now, with no password asked\n",
    );
    expect(text(w)).toBe(SECRETS);

    const no = await named(w, [...ADD, "--install", "n"]);
    expect(no.err.trim()).toBe("setup: nothing installed: in a terminal run `brew install google-chrome`, then run this again");
    expect(text(w)).toBe(SECRETS);

    const r = await named(w, [...ADD, "--install", "y"]);
    expect(r.err).toBe("");
    expect(r.lines).toEqual(["  ok   Google Chrome: installed", GUESSED, SIGN_IN("Google Chrome"), `The profile is ${w.profile}.`]);
    expect(installers(w)).toEqual(["brew install google-chrome"]);
    expect(written(w).browser).toEqual({ chromium: browserIn(w, "Google Chrome"), user_data_dir: OWN_DIR(w), cdp_url: port.url });
  });

  // The port is the world's dead one, and the binary found cannot be run: the start fails at once.
  test("a browser that does not start is one line naming what to do, and the profile stays written", async () => {
    const w = seeded(SECRETS);
    const chrome = withBrowser(w, "Google Chrome", 0o644);
    const r = await named(w, ADD);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.lines).toEqual([
      GUESSED,
      `  FIX  Google Chrome: no program at ${chrome} to start: \`setup.ts add amazon --browser <path>\` names the binary of one you have`,
      `The profile is ${w.profile}.`,
    ]);
    expect(written(w).browser).toEqual({ chromium: chrome, user_data_dir: OWN_DIR(w), cdp_url: "http://127.0.0.1:1" });
  });

  test("run again on a browser of its own profile: started and Amazon's sign-in opened again, nothing written", async () => {
    const w = seeded(SECRETS);
    const chrome = withBrowser(w, "Google Chrome");
    const port = debuggingPort(w);
    const own = `${SECRETS}${AMAZON}\n[browser]\nchromium = "${chrome}"\nuser_data_dir = "${OWN_DIR(w)}"\ncdp_url = "${port.url}"\n`;
    writeFileSync(w.profile, own);
    const r = await named(w, ["add", "amazon"]);
    expect(r.lines).toEqual([SIGN_IN("Google Chrome"), "Nothing to change."]);
    expect(port.sent.map((s) => s.method)).toEqual(["Page.enable", "Page.navigate", "Page.bringToFront"]);
    expect(text(w)).toBe(own);
  });

  // A profile made before D14 keeps its browser: Chromium on its default profile, or the one it names.
  test("a profile that names its browser, or whose Amazon came before, is untouched: nothing found, written, started or opened", async () => {
    for (const before of [
      `${SECRETS}\n[browser]\ncdp_url = "PORT"\nchromium = "/nowhere/chromium"\n`,
      `${SECRETS}\n[browser]\ncdp_url = "PORT"\n${AMAZON}`,
      `${SECRETS}${AMAZON}`,
    ]) {
      const w = seeded(SECRETS);
      const chrome = withBrowser(w, "Google Chrome");
      const port = debuggingPort(w);
      writeFileSync(w.profile, before.replace("PORT", port.url));
      const has = before.includes(AMAZON);
      const r = await named(w, has ? ["add", "amazon"] : ADD);
      expect(r.err).toBe("");
      expect(written(w).amazon).toEqual({ login: "Personal/Amazon" });
      expect(text(w)).toStartWith(before.replace("PORT", port.url).trimEnd());
      expect(text(w)).not.toContain("user_data_dir");
      expect(port.http).toEqual([]);

      const refused = await named(w, ["add", "amazon", "--browser", chrome]);
      expect(refused.err.trim()).toBe("setup: add amazon takes no flag, not --browser");
    }
  });

  test("a login found that the profile would refuse is said once and not found again: nothing is written", async () => {
    const w = seeded(SECRETS);
    stored(w, { vault: "Personal", title: "", urls: ["https://www.amazon.com"] });
    const r = await named(w, ["add", "amazon"]);
    expect(r.code).toBe(1);
    expect(r.lines.filter((l) => l.startsWith("  FIX")).length).toBe(1);
    expect(r.err.trim()).toBe("setup: add amazon added nothing");
    expect(text(w)).toBe(SECRETS);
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

  test("add forwarder naming none, with every forwarder in the profile: a stop that says so and how one is changed", async () => {
    const w = seeded(SECRETS + DECLARE + BOXETTE);
    const r = await named(w, ["add", "forwarder"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: every forwarder is in the profile (boxette): `setup.ts set forwarders.<id>.<key> <value>` changes one",
    );
  });

  test("with no profile it says so, and how one is begun", async () => {
    const w = world();
    const r = await named(w, ["show"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`setup: no profile at ${w.profile}: begin with \`setup.ts add forwarder\``);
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
      err: `setup: no profile at ${none.profile}: begin with \`setup.ts add forwarder\`\n`,
    });
  });

  // The terminal interview went on 11-12-2026: nothing is ever asked at a keyboard.
  test("run bare, or with what is no command, it says its usage and asks nothing", async () => {
    for (const args of [[], ["boxette"], ["show", "more"], ["set", "declare.shipping"]]) {
      const r = await runScript("setup.ts", args, seeded(SECRETS).env);
      expect(r.code).toBe(1);
      expect(r.out).toBe("");
      expect(r.err.trim()).toBe(
        "setup: usage: setup.ts show | install | add forwarder [<id>]|secrets|mailbox <address>|amazon --<answer> <value> … | set <key> <value> | remove forwarder|mailbox <name>",
      );
    }
  });
});

describe("setup.ts install", () => {
  test("with every program the profile's parts run installed, it says so in one line and exits 0", async () => {
    const w = seeded(SECRETS + MAILBOX("one"));
    const r = await named(w, ["install"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["Nothing to install: pass-cli, himalaya and pdftotext are installed."], 0]);
    expect(calls(w)).toEqual([]);
  });

  test("installs what the profile's parts run and is missing, on the one yes; the profile is left as it was", async () => {
    const w = seeded(SECRETS + MAILBOX("one"), { himalaya: null });
    installable(w, ["himalaya"]);
    expect(lacking((await named(w, ["install"])).err)).toEqual(["install"]);

    const r = await named(w, ["install", "--install", "y"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["  ok   himalaya: installed"], 0]);
    expect(text(w)).toBe(SECRETS + MAILBOX("one"));
  });

  // Any of the four found prints mail; with none, the one setup installs joins the rest.
  test("with a mailbox and no browser found to print its mail, one is installed with the rest, on the same yes", async () => {
    const w = seeded(SECRETS + MAILBOX("one") + NO_BROWSER, { himalaya: null });
    withoutBrowser(w);
    installable(w, ["himalaya"]);
    if (process.platform !== "darwin") {
      fakeBin(w.dir, "apt-get", "exit 0");
      const r = await named(w, ["install", "--install", "y"]);
      expect([r.err.trim(), r.lines]).toEqual([pasting("sudo apt install chromium"), ["  ok   himalaya: installed"]]);
      return;
    }

    expect((await named(w, ["install"])).err).toContain(
      "--install\n  The scripts need himalaya and Google Chrome: install them now?\n    brew install himalaya google-chrome\n",
    );
    const r = await named(w, ["install", "--install", "y"]);
    expect([r.err, r.lines, r.code]).toEqual(["", ["  ok   himalaya: installed", "  ok   Google Chrome: installed"], 0]);
    expect(installers(w)).toEqual(["brew install himalaya google-chrome"]);
    expect(text(w)).toBe(SECRETS + MAILBOX("one") + NO_BROWSER);
  });

  test("a flag it never asks is refused, as is a word after it", async () => {
    const w = seeded(SECRETS);
    expect((await named(w, ["install", "--login", "a/b"])).err.trim()).toBe("setup: install takes --install, not --login");
    expect((await named(w, ["install", "himalaya"])).err.trim()).toStartWith("setup: usage: setup.ts show | install | add ");
  });

  test("doctor names it on one line before the count, once a program is not installed, and not otherwise", async () => {
    const LINE = "`setup.ts install` installs what is not installed, on one yes.";
    const missing = await runScript("doctor.ts", [], seeded(SECRETS + MAILBOX("one"), { himalaya: null }).env);
    const lines = missing.out.trimEnd().split("\n");
    expect(lines).toContain(`  FIX  himalaya: not installed → ${install("himalaya")}`);
    expect(lines.slice(-2)).toEqual([LINE, expect.stringMatching(/^\d+ to fix\.$/)]);

    const all = await runScript("doctor.ts", [], seeded(SECRETS + MAILBOX("one")).env);
    expect(all.out).not.toContain(LINE);
  });
});

describe("show, with a look named", () => {
  test("says the file the local page wears, for whoever makes the user's own page from it", async () => {
    const r = await named(seeded(`${SECRETS}\n[dashboard]\nlook = "gruvbox-hard"\n`), ["show"]);
    expect(r.lines.slice(-2)).toEqual([
      "dashboard: the local page; a page of the user's own is not made yet",
      expect.stringMatching(/^look: .*\/dashboard\/looks\/gruvbox-hard\.json$/),
    ]);
  });
});

describe("remove", () => {
  test("a mailbox by its name: its table goes, every other byte stays", async () => {
    const w = seeded(`${SECRETS}${MAILBOX("one")}\n# the second\n${MAILBOX("two").trimStart()}${DECLARE}`);
    const r = await named(w, ["remove", "mailbox", "one"]);
    expect(r.err).toBe("");
    expect(text(w)).toBe(`${SECRETS}\n# the second\n${MAILBOX("two").trimStart()}${DECLARE}`);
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
    put(w, "item", mailItem("two@provider.test"));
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
    put(w, "item", mailItem("one@provider.test"));
    const none = await named(w, ["set", "mailboxes.one.archive", "y"]);
    expect(none.err.trim()).toBe("setup: mailbox one's server marks no archive folder: there is nowhere to move its mail to");
    for (const key of ["mailboxes.two.archive", "mailboxes.one.imap", "mailboxes.one.password"]) {
      const r = await named(w, ["set", key, "imaps://elsewhere.test:993"]);
      expect(r.err.trim()).toStartWith(`setup: set writes an answer setup asked for, or an add-on's key for a forwarder, not ${key}: `);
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
    ] as const) {
      const r = await named(w, ["set", key, value], registry(w, "none"));
      expect(r.err.trim()).toStartWith(
        `setup: set writes an answer setup asked for, or an add-on's key for a forwarder, not ${key}: ${ANSWERS}`,
      ); // an add-on's keys follow
      expect(r.out).toBe("");
    }

    expect(text(w)).toBe(before);
  });
});
