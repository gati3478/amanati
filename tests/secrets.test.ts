import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

// A sealed run of readSecret or ensureSignedIn: fake binaries only, HOME a temp dir.
async function sealed(code: string, bins: Record<string, string>) {
  const dir = tempDir();
  for (const [name, body] of Object.entries(bins)) {
    fakeBin(dir, name, body);
  }

  const script = `import { credentialSource, ensureMailboxes, ensureSignedIn, readSecret } from ${JSON.stringify(join(SCRIPTS, "managers/secrets.ts"))};
try { ${code} } catch (e) { console.error(e.constructor.name + ": " + e.message); process.exit(1); }`;

  const ran = await runScript("-e", [script], { PATH: dir, HOME: dir, MARK: join(dir, "unlocked"), CALLS: join(dir, "calls") });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];

  return { ...ran, calls };
}

const PROTON = `{ manager: "proton-pass", token: null }`;
const OP = `{ manager: "1password", token: null }`;
const SHOP = `{ sites: ["shop.test"] }`;
const READ = `console.log(await readSecret(credentialSource(${PROTON}, "Test/Item", ${SHOP}), "password", { forwarder: "boxette" }));`;
const VIEW = "pass-cli item view --vault-name Test --item-title Item --output json";
// The shop's own login, as pass-cli prints an item.
const ITEM = passItem({ email: "me@example.test", password: "invented-secret", urls: ["https://www.shop.test/sign-in"] });
const LOCKED = `echo "pass-cli $*" >> "$CALLS"; echo "invented-secret-on-stdout"; echo "Error: SessionLocked" >&2; exit 1`;

describe("readSecret", () => {
  test("the secret is what the manager printed", async () => {
    const r = await sealed(READ, { "pass-cli": `echo "pass-cli $*" >> "$CALLS"; echo '${ITEM}'` });
    expect(r.out.trim()).toBe("invented-secret");
    expect(r.calls).toEqual([VIEW]);
  });

  test("a Proton item is read once for its login and its password, together or one after the other", async () => {
    const both = `const s = credentialSource(${PROTON}, "Test/Item", ${SHOP}); console.log(await readSecret(s, "login", { forwarder: "boxette" }), await readSecret(s, "password", { forwarder: "boxette" }), (await Promise.all([readSecret(s, "login", { forwarder: "boxette" }), readSecret(credentialSource(${PROTON}, "Test/Item", ${SHOP}), "password", { forwarder: "boxette" })])).join(" "));`;
    const r = await sealed(both, { "pass-cli": `echo "pass-cli $*" >> "$CALLS"; echo '${ITEM}'` });
    expect(r.out.trim()).toBe("me@example.test invented-secret me@example.test invented-secret");
    expect(r.calls).toEqual([VIEW]);
  });

  test("a read that failed is not kept: the next one asks again", async () => {
    const twice = `const s = credentialSource(${PROTON}, "Test/Item", ${SHOP}); try { await readSecret(s, "password", { forwarder: "boxette" }); } catch (e) { console.log(e.message); } console.log(await readSecret(s, "password", { forwarder: "boxette" }));`;
    const r = await sealed(twice, {
      "pass-cli": `echo "pass-cli $*" >> "$CALLS"; if [ -f "$MARK" ]; then echo '${ITEM}'; else : > "$MARK"; echo "Error: try again" >&2; exit 1; fi`,
    });
    expect(r.out.trim().split("\n")).toEqual([
      "could not read the password from Proton Pass Test/Item: Error: try again",
      "invented-secret",
    ]);
    expect(r.calls).toEqual([VIEW, VIEW]);
  });

  test("a locked session is the user's to unlock: said once with how, read once, no stdout quoted", async () => {
    const r = await sealed(READ, { "pass-cli": LOCKED });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(
      /CredentialError: Proton Pass Test\/Item is locked: run `pass-cli session unlock` in a terminal of your own, then run this again/,
    );
    expect(r.err).not.toContain("invented-secret");
    expect(r.calls).toHaveLength(1);
  });

  test("a missing binary is named", async () => {
    const r = await sealed(READ, {});
    expect(r.err).toMatch(/CredentialError: pass-cli is not installed \(credentials from Proton Pass Test\/Item\)/);
  });

  test("a failure that is not a lock quotes nothing the manager printed", async () => {
    const r = await sealed(READ, { "pass-cli": `echo "invented-secret"; echo "Error: no such field" >&2; exit 1` });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/could not read the password from Proton Pass Test\/Item: Error: no such field/);
    expect(`${r.out}${r.err}`).not.toContain("invented-secret");
  });
});

// 25-11-2026: four logins named at the wrong questions were sent to the wrong sites. Since
// 26-11-2026 nothing of an item is handed out unless the item says it is that use's own.
describe("whose login an item is", () => {
  const LOGGED = `echo "pass-cli $*" >> "$CALLS"; `;
  const bothFields = (use: string) =>
    `const s = credentialSource(${PROTON}, "Test/Item", ${use}); for (const f of ["login", "password", "totp"]) { try { console.log("HANDED OUT " + await readSecret(s, f, { forwarder: "camex" })); } catch (e) { console.log(e.message); } }`;

  test("another site's login: neither its login, its password nor a one-time code is handed out, and nothing of it is quoted", async () => {
    const r = await sealed(bothFields(`{ sites: ["elsewhere.test"] }`), { "pass-cli": `${LOGGED}echo '${ITEM}'` });
    expect(r.out.trim().split("\n")).toEqual(
      Array(3).fill(
        "Proton Pass Test/Item is not the login for elsewhere.test: its address is another site's. Check which item the profile names there",
      ),
    );
    expect(`${r.out}${r.err}`).not.toMatch(/invented-secret|me@example|shop\.test/);
    expect(r.calls).toEqual([VIEW]);
  });

  test("an item with no address is refused the same way, with what to add", async () => {
    const r = await sealed(bothFields(SHOP), {
      "pass-cli": `${LOGGED}echo '${passItem({ email: "me@example.test", password: "invented-secret" })}'`,
    });
    expect(r.out.trim().split("\n")).toEqual(
      Array(3).fill(
        "Proton Pass Test/Item carries no address, so nothing says it is the login for shop.test: add the site's address to the item",
      ),
    );
    expect(r.calls).toEqual([VIEW]);
  });

  test("the one-time code of a site's own login is read after the item, never before", async () => {
    const r = await sealed(`console.log(await readSecret(credentialSource(${PROTON}, "Test/Item", ${SHOP}), "totp", "amazon"));`, {
      "pass-cli": `${LOGGED}case "$2" in totp) echo '{"totp":"123456"}';; *) echo '${ITEM}';; esac`,
    });
    expect(r.out.trim()).toBe("123456");
    expect(r.calls).toEqual([VIEW, "pass-cli item totp --vault-name Test --item-title Item --output json"]);
  });

  test("1Password: the password comes out of the one whole read, and another site's item hands out nothing", async () => {
    const op = (site: string) =>
      `echo "op $*" >> "$CALLS"; case "$1" in item) echo '{"urls":[{"href":"https://${site}/"}],"fields":[{"id":"username","value":"me@example.test"},{"id":"password","purpose":"PASSWORD","value":"invented-secret"}]}';; *) echo by-label;; esac`;
    const read = `console.log(await readSecret(credentialSource(${OP}, "op://Private/Shop", ${SHOP}), "password", { forwarder: "boxette" }));`;
    const own = await sealed(read, { op: op("shop.test") });
    expect(own.out.trim()).toBe("invented-secret");
    expect(own.calls).toEqual(["op item get Shop --vault Private --format json --reveal"]);
    const other = await sealed(read, { op: op("elsewhere.test") });
    expect(other.err).toMatch(/CredentialError: 1Password op:\/\/Private\/Shop is not the login for shop\.test/);
    expect(other.calls).toEqual(["op item get Shop --vault Private --format json --reveal"]);
  });

  test("mailboxes: each item is held against its mailbox's login before any client asks for a password", async () => {
    const boxes = (second: string) =>
      `await ensureMailboxes(${PROTON}, [{ user: "me@example.test", password: "Test/Item" }, { user: "${second}", password: "Test/Other" }]); console.log("ok");`;
    const pass = `${LOGGED}case "$*" in "vault list"*) echo '{"vaults":[]}';; *Other*) echo '${passItem({ username: "Second@Example.test", password: "invented-secret", urls: ["https://shop.test"] })}';; *) echo '${ITEM}';; esac`;
    const ok = await sealed(boxes("second@example.test"), { "pass-cli": pass });
    expect(ok.out.trim()).toBe("ok");
    expect(ok.calls[0]).toBe("pass-cli vault list --output json");
    expect(ok.calls.slice(1).sort()).toEqual([VIEW, "pass-cli item view --vault-name Test --item-title Other --output json"]);
    const wrong = await sealed(boxes("third@example.test"), { "pass-cli": pass });
    expect(wrong.code).toBe(1);
    expect(wrong.err.trim()).toBe(
      "CredentialError: Proton Pass Test/Other is not the login of third@example.test: neither its email nor its user name says so. Name the right item for that mailbox; only if this is its item, set the item's user name to the address",
    );
  });
});

describe("ensureSignedIn", () => {
  test("1Password: never calls pass-cli", async () => {
    const r = await sealed(`await ensureSignedIn(${OP}); console.log("ok");`, {
      op: "echo '{}'",
      "pass-cli": 'echo "pass-cli" >> "$CALLS"',
    });
    expect(r.out.trim()).toBe("ok");
    expect(r.calls).toEqual([]);
  });

  test("Proton without pass-cli: named, no crash", async () => {
    const r = await sealed(`await ensureSignedIn(${PROTON});`, {});
    expect(r.err).toMatch(/CredentialError: pass-cli is not installed/);
  });

  test("Proton, answering: one listing and no more", async () => {
    const r = await sealed(`await ensureSignedIn(${PROTON}); console.log("ok");`, {
      "pass-cli": `echo "pass-cli $*" >> "$CALLS"; echo '{"vaults":[]}'`,
    });
    expect(r.out.trim()).toBe("ok");
    expect(r.calls).toEqual(["pass-cli vault list --output json"]);
  });

  test("Proton, signed out: said as signed out, with the sign-in that mends it, as a read says it", async () => {
    const ended =
      'echo "pass-cli $*" >> "$CALLS"; echo "ERROR pass-cli/src/main.rs:360: Command is not logout there is no session" >&2; exit 1';
    const r = await sealed(`await ensureSignedIn(${PROTON});`, { "pass-cli": ended });
    expect(r.code).toBe(1);
    expect(r.err).toContain("CredentialError: Proton Pass is signed out: run `pass-cli login` in a terminal, then run this again\n");
    expect(r.calls).toHaveLength(1);
  });

  // A token's session never locks: one that still fails after its sign-in is not told to unlock.
  test("Proton under a token: a listing that fails after the sign-in is unreachable, whatever its words", async () => {
    const secrets = `{ manager: "proton-pass", token: { command: ["print-token"], sessionDir: "/cache/pass-session" } }`;
    const r = await sealed(`await ensureSignedIn(${secrets});`, {
      "pass-cli": 'case "$1" in login|logout) exit 0 ;; esac; echo "Error: SessionLocked" >&2; exit 1',
      "print-token": 'echo "pst_invented::key"',
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain("CredentialError: could not reach Proton Pass: Error: SessionLocked\n");
  });

  test("Proton, locked: one CredentialError saying how to unlock", async () => {
    const r = await sealed(`await ensureSignedIn(${PROTON});`, { "pass-cli": LOCKED });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/CredentialError: Proton Pass is locked: run `pass-cli session unlock`/);
    expect(r.calls).toHaveLength(1);
  });

  test("Proton failing for another reason quotes it instead of saying locked", async () => {
    const r = await sealed(`await ensureSignedIn(${PROTON});`, { "pass-cli": `echo "Error: not logged in" >&2; exit 1` });
    expect(r.err).toMatch(/CredentialError: could not reach Proton Pass: Error: not logged in/);
    expect(r.err).not.toMatch(/is locked/);
  });
});

describe("1Password", () => {
  test("one probe before parallel reads; signed out is said with what to do", async () => {
    const ok = await sealed(`await ensureSignedIn(${OP}); console.log("ok");`, { op: `echo "op $*" >> "$CALLS"; echo '{"email":"x"}'` });
    expect(ok.out.trim()).toBe("ok");
    expect(ok.calls).toEqual(["op vault list --format json"]);
    const out = await sealed(`await ensureSignedIn(${OP});`, { op: `echo "[ERROR] account is not signed in" >&2; exit 1` });
    expect(out.code).toBe(1);
    expect(out.err).toContain(
      "1Password is not signed in: unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again",
    );
  });

  test("a one-time code is asked for by type, whatever its field is called, after the item whole", async () => {
    const r = await sealed(`console.log(await readSecret(credentialSource(${OP}, "op://Personal/Amazon", ${SHOP}), "totp", "amazon"));`, {
      op: `echo "op $*" >> "$CALLS"; case "$*" in *--otp*) echo 123456;; item*) echo '{"urls":[{"href":"shop.test"}]}';; *) echo by-label;; esac`,
    });
    expect(r.out.trim()).toBe("123456");
    expect(r.calls).toEqual(["op item get Amazon --vault Personal --format json --reveal", "op item get Amazon --vault Personal --otp"]);
  });
});

test("a 1Password profile on a machine without op says so in one line", async () => {
  const r = await sealed(`await ensureSignedIn(${OP});`, {});
  expect(r.code).toBe(1);
  expect(r.err.trim()).toBe("CredentialError: op is not installed (the profile's manager is 1Password): install the 1Password CLI");
});

// A Proton Pass access token: the session the scripts keep with it ends after two hours, so any
// failed call signs in again and is made again. The fake reads only once `login` was given the
// token; every call is logged with the session folder and the reason it ran under.
describe("a token session", () => {
  const TOKEN = secret("pst_invented::key");
  const SESSION = "/cache/pass-session";
  const SECRETS = `{ manager: "proton-pass", token: { command: ["print-token"], sessionDir: "${SESSION}" } }`;
  const SOURCE = `credentialSource(${SECRETS}, "Parcels/Item", ${SHOP})`;
  const PASS = `echo "pass-cli $* [$PROTON_PASS_SESSION_DIR] [$PROTON_PASS_AGENT_REASON]" >> "$CALLS"
case "$1" in
  login) if [ "$PROTON_PASS_PERSONAL_ACCESS_TOKEN" = "${TOKEN}" ]; then : > "$MARK"; else echo "Error: Error in personal access token login flow $PROTON_PASS_PERSONAL_ACCESS_TOKEN" >&2; exit 1; fi ;;
  logout) ;;
  *) if [ ! -f "$MARK" ]; then echo "Error: Error listing vaults" >&2; exit 1; fi
     if [ "$2" = "totp" ]; then echo '{"totp":"123456"}'; else echo '${ITEM}'; fi ;;
esac`;
  const PRINTS = `echo print-token >> "$CALLS"; echo "${TOKEN}"`;
  const LIVE = `: > "$MARK"; `; // a session that has not ended
  const bins = (pass = PASS, printer = PRINTS) => ({ "pass-cli": pass, "print-token": printer });
  const names = (calls: string[]) => calls.map((c) => c.split(" [")[0]);

  test("an ended session is signed in again and the read made again, the token never on a command line", async () => {
    const r = await sealed(`console.log(await readSecret(${SOURCE}, "password", { forwarder: "boxette" }));`, bins());
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe("invented-secret");
    const view = "pass-cli item view --vault-name Parcels --item-title Item --output json";
    expect(names(r.calls)).toEqual([view, "print-token", "pass-cli logout --force", "pass-cli login", view]);
    expect(r.calls.filter((c) => c.startsWith("pass-cli")).every((c) => c.includes(`[${SESSION}]`))).toBe(true);
    expect(r.calls[0]).toEndWith("[amanati: sign in to Boxette]");
    expect(r.calls.join("\n")).not.toContain("pst_");
  });

  test("a live session costs no sign-in; a one-time code carries its reason too", async () => {
    const r = await sealed(`console.log(await readSecret(${SOURCE}, "totp", "amazon"));`, bins(LIVE + PASS));
    expect(r.out.trim()).toBe("123456");
    expect(r.calls).toHaveLength(2);
    expect(r.calls[0]).toMatch(/^pass-cli item view .* \[amanati: sign in to Amazon/);
    expect(r.calls[1]).toMatch(/^pass-cli item totp .* \[amanati: sign in to Amazon/);
  });

  test("reads started together share one sign-in", async () => {
    const r = await sealed(
      `const s = ${SOURCE}; console.log((await Promise.all([readSecret(s, "login", { forwarder: "camex" }), readSecret(s, "password", { forwarder: "camex" })])).join());`,
      bins(),
    );
    expect(r.out.trim()).toBe("me@example.test,invented-secret");
    expect(names(r.calls).filter((c) => c === "pass-cli login")).toHaveLength(1);
  });

  test("a token command that gives none is named, and nothing signs in", async () => {
    const r = await sealed(
      `await readSecret(${SOURCE}, "password", { forwarder: "boxette" });`,
      bins(PASS, `echo print-token >> "$CALLS"; echo "no such keychain item" >&2; exit 44`),
    );
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/CredentialError: secrets\.token_command gave no token: no such keychain item/);
    expect(names(r.calls)).not.toContain("pass-cli login");
  });

  test("a token Proton Pass refuses is said with what to do, quoting neither the token nor what was printed", async () => {
    const other = secret("pst_another::key");
    const r = await sealed(`await readSecret(${SOURCE}, "password", { forwarder: "boxette" });`, bins(PASS, `echo "${other}"`));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(
      /CredentialError: Proton Pass took no sign-in with the token \(expired, revoked, or no network\): Error: Error in personal access token login flow <token>/,
    );
    expect(r.err).toContain("`setup.ts add secrets --renew y` renews it");
  });

  test("before several readers start: an ended session is signed in once, with no reason asked of a listing", async () => {
    const r = await sealed(`await ensureSignedIn(${SECRETS}); console.log("ok");`, bins());
    expect(r.out.trim()).toBe("ok");
    expect(names(r.calls)).toEqual([
      "pass-cli vault list --output json",
      "print-token",
      "pass-cli logout --force",
      "pass-cli login",
      "pass-cli vault list --output json",
    ]);
  });

  // Seen live 13-12-2026: pass-cli says only this of an item in a vault the token does not read.
  test("an item the token's session cannot read says which vaults the token reads; a listing that fails adds nothing", async () => {
    const READ_FAILS = `echo "pass-cli $*" >> "$CALLS"; : > "$MARK"
case "$1 $2" in
  "vault list") [ -f "$LISTING" ] && read -r line < "$LISTING" && echo "$line" || { echo "Error: Error listing vaults" >&2; exit 1; } ;;
  "item view") echo "Error: No item found with title" >&2; exit 1 ;;
esac`;
    const listing = (vaults: string[]) =>
      `const { writeFileSync } = await import("node:fs"); process.env.LISTING = process.env.HOME + "/listing"; writeFileSync(process.env.LISTING, ${JSON.stringify(`${JSON.stringify({ vaults: vaults.map((name) => ({ name })) })}\n`)});`;
    const READ_ONE = `await readSecret(${SOURCE}, "password", { forwarder: "boxette" });`;
    const said = async (code: string) => (await sealed(code, bins(READ_FAILS))).err.trim();
    const READ = "CredentialError: could not read the password from Proton Pass Parcels/Item: Error: No item found with title";

    expect(await said(listing(["Amanati"]) + READ_ONE)).toBe(`${READ}; the token reads the vault "Amanati" alone: the item must sit there`);
    expect(await said(listing(["Amanati", "Shops"]) + READ_ONE)).toBe(
      `${READ}; the token reads the vaults "Amanati" and "Shops": the item must sit in one of them`,
    );
    expect(await said(READ_ONE)).toBe(READ);
  });

  test("a session that will not start stops the readers with the reason", async () => {
    const r = await sealed(
      `await ensureSignedIn(${SECRETS});`,
      bins(`case "$1" in login|logout) ;; *) echo "Error: could not resolve host" >&2; exit 1 ;; esac`),
    );
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/CredentialError: could not reach Proton Pass: Error: could not resolve host/);
  });
});

describe("1Password, the user's own session", () => {
  const OP_BIN = `echo "op $*" >> "$CALLS"; case "$1" in item) echo '{"urls":[{"href":"https://shop.test"}],"fields":[{"id":"password","value":"invented-secret"}]}';; vault) echo '[]';; esac`;

  test("with secrets.account, every op call names the account: a user of two is asked for neither", async () => {
    const secrets = `{ manager: "1password", token: null, account: "my.1password.eu" }`;
    const r = await sealed(
      `await ensureSignedIn(${secrets}); const s = credentialSource(${secrets}, "op://Parcels/Shop", ${SHOP}); const p = { forwarder: "boxette" }; await readSecret(s, "password", p); await readSecret(s, "totp", p).catch(() => {});`,
      { op: OP_BIN },
    );
    expect(r.err).toBe("");
    expect(r.calls).toEqual([
      "op vault list --format json --account my.1password.eu",
      "op item get Shop --vault Parcels --format json --reveal --account my.1password.eu",
      "op item get Shop --vault Parcels --otp --account my.1password.eu",
    ]);
  });

  // op 2.42.0's own words (seen 13-12-2026): a session ended or never begun, and no account added.
  const NO_SESSION =
    "[ERROR] 2026/12/13 21:34:55 error initializing client: You are not currently signed in. Please run \\`op signin --help\\` for instructions";
  const NO_ACCOUNT = `No accounts configured for use with 1Password CLI." "" " - Turn on the 1Password desktop app integration to sign in with the accounts you've added to the app: https://www.1password.dev/cli/app-integration/ for details.`;

  test("signed out, a read says so with what the health check says to do", async () => {
    for (const words of [NO_SESSION, NO_ACCOUNT]) {
      const r = await sealed(
        `await readSecret(credentialSource(${OP}, "op://Parcels/Shop", ${SHOP}), "password", { forwarder: "boxette" });`,
        {
          op: `printf '%s\\n' "${words}" >&2; exit 1`,
        },
      );
      expect(r.err.trim()).toBe(
        "CredentialError: 1Password is signed out: unlock the 1Password app (Settings → Developer → Integrate with 1Password CLI), then run this again",
      );
    }
  });
});

// A 1Password service account: no session to keep. Every op call runs under the token, which the
// profile's command prints once a run and which is on no command line. The fake answers only then.
describe("a 1Password service account", () => {
  const TOKEN = secret("ops_invented_service_account");
  const SECRETS = `{ manager: "1password", token: { command: ["print-token"], sessionDir: "/unused" } }`;
  // op 2.42.0's own words for a token it refuses (seen 13-12-2026): one it cannot decode, and one expired.
  const REFUSED = [
    "[ERROR] 2026/12/13 21:32:52 error initializing client: Validation: (failed to session.DecodeSACredentials), Server: (failed to DecodeSACredentials), illegal base64 data at input byte 12",
    "[ERROR] 2026/12/13 21:33:54 error initializing client: Authentication: (failed to auth.LookupAuth), Network: (failed to request.DoUnencrypted), Authentication: (403) (Forbidden), You aren't authorized to access this resource.",
  ];
  const opBin = (refused: string): string => `echo "op $* [\${OP_SERVICE_ACCOUNT_TOKEN:+token}]" >> "$CALLS"
if [ "$OP_SERVICE_ACCOUNT_TOKEN" != "${TOKEN}" ]; then echo "${refused}" >&2; exit 1; fi
case "$1" in item) case "$*" in *--otp*) echo 123456;; *) echo '{"urls":[{"href":"https://shop.test"}],"fields":[{"id":"username","purpose":"USERNAME","value":"me@example.test"},{"id":"password","purpose":"PASSWORD","value":"invented-secret"}]}';; esac;; vault) echo '[{"name":"Parcels"}]';; *) echo by-label;; esac`;
  const OP_BIN = opBin(REFUSED[1]!);
  // 1Password's own words for a service account past its hourly reads (its rate-limits page, read 10-12-2026).
  const LIMITED = `echo "op $*" >> "$CALLS"; echo "[ERROR] (429) Too Many Requests: You've reached the maximum number of this type of requests this service account is allowed to make. Please retry in 59 minutes or try other requests." >&2; exit 1`;
  const PRINTS = `echo print-token >> "$CALLS"; echo "${TOKEN}"`;

  test("the item and its field are read under the token, printed once, and the token is on no command line", async () => {
    const r = await sealed(
      `const s = credentialSource(${SECRETS}, "op://Parcels/Shop", ${SHOP}); console.log(await readSecret(s, "password", { forwarder: "boxette" }), await readSecret(s, "login", { forwarder: "boxette" }));`,
      { op: OP_BIN, "print-token": PRINTS },
    );
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe("invented-secret me@example.test");
    expect(r.calls).toEqual(["print-token", "op item get Shop --vault Parcels --format json --reveal [token]"]);
  });

  // Each `op item get` and `op read` by name costs three of a service account's reads an hour.
  test("a sign-in with a code is two calls: the item whole, then its code by type, never a field by its label", async () => {
    const r = await sealed(
      `const s = credentialSource(${SECRETS}, "op://Parcels/Shop", ${SHOP}); const p = { forwarder: "boxette" }; console.log(await readSecret(s, "login", p), await readSecret(s, "password", p), await readSecret(s, "totp", p));`,
      { op: OP_BIN, "print-token": PRINTS },
    );
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe("me@example.test invented-secret 123456");
    expect(r.calls).toEqual([
      "print-token",
      "op item get Shop --vault Parcels --format json --reveal [token]",
      "op item get Shop --vault Parcels --otp [token]",
    ]);
  });

  test("past the account's reads an hour, a read and the health check each say rate-limited and to wait, not a wrong token", async () => {
    const said = "1Password is rate-limited: it allows a service account so many reads an hour; wait, then run this again";
    const read = await sealed(
      `await readSecret(credentialSource(${SECRETS}, "op://Parcels/Shop", ${SHOP}), "password", { forwarder: "boxette" });`,
      { op: LIMITED, "print-token": PRINTS },
    );
    expect(read.err.trim()).toBe(`CredentialError: ${said}`);
    const health = await sealed(`await ensureSignedIn(${SECRETS});`, { op: LIMITED, "print-token": PRINTS });
    expect(health.err.trim()).toBe(`CredentialError: ${said}`);
  });

  test("before several readers start: one listing under the token; a token 1Password refuses is said, quoting neither it nor what was printed", async () => {
    const ok = await sealed(`await ensureSignedIn(${SECRETS}); console.log("ok");`, { op: OP_BIN, "print-token": PRINTS });
    expect(ok.calls).toEqual(["print-token", "op vault list --format json [token]"]);
    const r = await sealed(`await ensureSignedIn(${SECRETS});`, { op: OP_BIN, "print-token": `echo "ops_another"` });
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "CredentialError: 1Password took no sign-in with the service account's token (expired, revoked, or no network): replace the token secrets.token_command prints",
    );
  });

  test("a read the token is refused says to replace the token, never to unlock an app the account has none of", async () => {
    for (const refused of REFUSED) {
      const r = await sealed(
        `await readSecret(credentialSource(${SECRETS}, "op://Parcels/Shop", ${SHOP}), "password", { forwarder: "boxette" });`,
        {
          op: opBin(refused),
          "print-token": `echo "ops_another"`,
        },
      );
      expect(r.code).toBe(1);
      expect(r.err).toContain("replace the token secrets.token_command prints");
      expect(r.err).not.toContain("unlock the 1Password app");
    }
  });

  test("a token command that gives none is named, and op is not called", async () => {
    const r = await sealed(`await ensureSignedIn(${SECRETS});`, { op: OP_BIN, "print-token": `echo "no such item" >&2; exit 44` });
    expect(r.err.trim()).toBe("CredentialError: secrets.token_command gave no token: no such item");
    expect(r.calls).toEqual([]);
  });
});
