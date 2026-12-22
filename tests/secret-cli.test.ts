// secret.ts password <mailbox>: the command himalaya runs for a mailbox's password. It is the one
// guarded read (secrets.ts), so the mail path hands out nothing of an item that is not the
// mailbox's own, under either manager, in the user's session or a token's.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOCKED_MARK } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { parseProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { himalayaConfig } from "../plugin/skills/amanati/scripts/mail/himalaya-config.ts";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";
import { BUN_FLAGS } from "../plugin/skills/amanati/scripts/core/launch.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const PROTON = readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8");
const ONE_PASSWORD = readFileSync(join(FIXTURES, "profile-1password.toml"), "utf8");
const PASSWORD = secret("invented-mail-password");
const TOKEN = secret("pst_invented::mailkey");
const LOGS = 'echo "pass-cli $* [${PROTON_PASS_AGENT_REASON:-no reason}]" >> "$CALLS"';
const VIEW = 'pass-cli item view --vault-name Test --item-title Mail "main" box --output json';

async function shim(profileText: string, bins: Record<string, string>, args = ["password", "mail"]) {
  const dir = tempDir();
  for (const [name, body] of Object.entries(bins)) {
    fakeBin(dir, name, body);
  }

  const profile = join(dir, "profile.toml");
  writeFileSync(profile, profileText);
  const ran = await runScript("secret.ts", args, { PATH: dir, HOME: dir, AMANATI_PROFILE: profile, CALLS: join(dir, "calls") });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];

  return { ...ran, calls };
}

// runScript refuses a run that prints a registered secret, so the password is compared unregistered.
const printed = (out: string): boolean => out === `${"invented-mail"}-password\n`;
const item = (email: string) => passItem({ email, password: "invented-mail-password" });

describe("secret.ts password", () => {
  test("the mailbox's own item: its password alone on stdout, from one read of the item whole", async () => {
    const dir = tempDir();
    fakeBin(dir, "pass-cli", `${LOGS}; echo '${item("someone@example.test")}'`);
    const profile = join(dir, "profile.toml");
    writeFileSync(profile, PROTON);
    const ran = Bun.spawnSync([process.execPath, ...BUN_FLAGS, join(SCRIPTS, "secret.ts"), "password", "mail"], {
      env: { PATH: dir, HOME: dir, AMANATI_PROFILE: profile, CALLS: join(dir, "calls") },
    });

    expect(ran.stderr.toString()).toBe("");
    expect(printed(ran.stdout.toString())).toBe(true);
    expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n")).toEqual([`${VIEW} [no reason]`]);
  });

  test("an item that is not the mailbox's login hands out nothing, and says whose it is not", async () => {
    const r = await shim(PROTON, { "pass-cli": `${LOGS}; echo '${item("another@example.test")}'` });
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("someone@example.test");
    expect(r.err).not.toContain(PASSWORD);
  });

  test("a locked session is marked as locked, with what the user does, and nothing is printed", async () => {
    const r = await shim(PROTON, { "pass-cli": `${LOGS}; echo "Error: SessionLocked" >&2; exit 1` });
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.split("\n")[0]).toBe(LOCKED_MARK);
    expect(r.err).toContain("is locked: run `pass-cli session unlock`");
  });

  test("a read that fails otherwise carries no mark", async () => {
    const r = await shim(PROTON, { "pass-cli": `${LOGS}; echo "no such item" >&2; exit 1` });
    expect(r.code).toBe(1);
    expect(r.err).not.toContain(LOCKED_MARK);
    expect(r.err).toContain("no such item");
  });

  test("under a token the read is in the token's session, logged as reading mail, the token on no command line", async () => {
    const withToken = PROTON.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_command = ["print-token"]');
    const mine = passItem({ email: "someone@example.test", password: "x" });
    const r = await shim(withToken, { "pass-cli": `${LOGS}; echo '${mine}'`, "print-token": `echo "${TOKEN}"` });
    expect(r.err).toBe("");
    expect(r.out).toBe("x\n");
    expect(r.calls).toEqual([`${VIEW} [amanati: read a mailbox for order mail]`]);
  });

  test("1Password: the password comes out of the one read of the item whole", async () => {
    const op = `echo "op $*" >> "$CALLS"; case "$1" in item) echo '{"fields":[{"id":"username","value":"someone@example.test"},{"id":"password","value":"invented-mail-password"}]}';; esac`;
    const dir = tempDir();
    fakeBin(dir, "op", op);
    const profile = join(dir, "profile.toml");
    writeFileSync(profile, ONE_PASSWORD);
    const ran = Bun.spawnSync([process.execPath, ...BUN_FLAGS, join(SCRIPTS, "secret.ts"), "password", "mail"], {
      env: { PATH: dir, HOME: dir, AMANATI_PROFILE: profile, CALLS: join(dir, "calls") },
    });

    expect(ran.stderr.toString()).toBe("");
    expect(printed(ran.stdout.toString())).toBe(true);
    expect(readFileSync(join(dir, "calls"), "utf8").trim().split("\n")).toEqual([
      "op item get Mail --vault Private --format json --reveal",
    ]);
  });

  test("1Password under a service account: op runs with the token in its environment alone, printed once", async () => {
    const opToken = secret("ops_invented_mail_account");
    const op = `echo "op $* [\${OP_SERVICE_ACCOUNT_TOKEN:+token}]" >> "$CALLS"; case "$1" in item) echo '{"fields":[{"id":"username","value":"someone@example.test"},{"id":"password","value":"x"}]}';; esac`;
    const withToken = ONE_PASSWORD.replace('manager = "1password"', 'manager = "1password"\ntoken_command = ["print-token"]');
    const r = await shim(withToken, { op, "print-token": `echo "print-token" >> "$CALLS"; echo "${opToken}"` });
    expect(r.err).toBe("");
    expect(r.out).toBe("x\n");
    expect(r.calls).toEqual(["print-token", "op item get Mail --vault Private --format json --reveal [token]"]);
  });

  test("a name that is no mailbox of the profile is refused with the names that are, before the manager is asked", async () => {
    const r = await shim(PROTON, { "pass-cli": LOGS }, ["password", "Test/Boxette"]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err.trim()).toBe("secret: Test/Boxette is no mailbox of the profile: mail, bridge");
    expect(r.calls).toEqual([]);
  });
});

describe("himalaya's password command", () => {
  test("is this script by the mailbox's name, under either manager: no reference, session or token of the manager's in the config", () => {
    for (const text of [
      PROTON,
      ONE_PASSWORD,
      PROTON.replace('manager = "proton-pass"', 'manager = "proton-pass"\ntoken_command = ["print-token"]'),
    ]) {
      const config = Bun.TOML.parse(himalayaConfig(parseProfile(text, FIXTURES))) as {
        accounts: { mail: { imap: { sasl: { plain: { password: { command: string[] } } } } } };
      };
      expect(config.accounts.mail.imap.sasl.plain.password.command).toEqual([
        process.execPath,
        ...BUN_FLAGS,
        join(SCRIPTS, "secret.ts"),
        "password",
        "mail",
      ]);
      expect(himalayaConfig(parseProfile(text, FIXTURES))).not.toMatch(/pass-cli|op:\/\/|PROTON_PASS|Test\/Mail/);
    }
  });
});
