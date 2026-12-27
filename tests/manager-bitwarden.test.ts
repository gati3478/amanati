// Bitwarden's own rules, past what tests/manager-contract.test.ts holds every manager to: the one
// login picked out of a search's listing by its exact title, a code that is never the item's seed,
// what each refusal and each `bw status` is read as. On a stand-in bw that answers as bw 2026.11.2
// did on 13-12-2026.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BITWARDEN } from "../plugin/skills/amanati/scripts/managers/manager-bitwarden.ts";
import { credentialSource, secretFrom } from "../plugin/skills/amanati/scripts/managers/secrets.ts";
import { fakeBin, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

const TITLE = "Store";
const ID = "0a1b2c3d-0000-4000-8000-000000000001";
const TWIN_ID = "0a1b2c3d-0000-4000-8000-000000000002";
const LOGIN = "ana@provider.test";
// What a run here prints when it reads the login. Those below it are a run's to never print.
const PASSWORD = "invented-bitwarden-password";
const OTHER_PASSWORD = secret("invented-bitwarden-other");
const SEED = secret("INVENTEDBITWARDENSEED");
const CODE = "123456";
const SESSION = secret("invented+bitwarden/session==");
const SESSION_ENV = "BW_SESSION";
const LOGIN_TYPE = 1;
const NOTE_TYPE = 2;

const SIGNED_OUT = "You are not logged in.";
const LOCKED = "Vault is locked.";
const NOT_FOUND = "Not found.";

const LOGIN_FIX = "run `bw login` in a terminal of your own, then run this again";
const UNLOCK_FIX =
  "run `bw unlock --raw` in a terminal of your own, give the scripts the session it prints with `setup.ts add secrets --token y`, then run this again";
const SESSION_FIX = "replace the session secrets.token_command prints (a new `bw unlock --raw`)";
const NONE = "no login carries exactly that title: check which item the profile names";

type Entry = { type: number; id: string; name: string; login?: Record<string, unknown> };
const login = (name: string, id = ID, password = PASSWORD): Entry => ({
  type: LOGIN_TYPE,
  id,
  name,
  login: { uris: [{ uri: "https://store.example/login" }], username: LOGIN, password, totp: SEED },
});
const note = (name: string): Entry => ({ type: NOTE_TYPE, id: "0a1b2c3d-0000-4000-8000-000000000009", name });

// bw as the search answers it: `listing` whatever the title asked for, a code for ID alone. Each
// call is logged with whether it ran under a session and whether it was told not to prompt.
const bw = (
  listing: Entry[],
  status = "unlocked",
): string => `echo "bw $* [\${${SESSION_ENV}:+session}] [\${BW_NOINTERACTION:-may prompt}]" >> "$CALLS"
case "$1 $2" in
  "status ") echo '{"serverUrl":"https://vault.test","lastSync":"2026-12-12T21:41:49.851Z","status":"${status}"}' ;;
  "sync ") echo "Syncing complete." ;;
  "list items") echo '${JSON.stringify(listing)}' ;;
  "get totp") if [ "$3" = "${ID}" ]; then echo ${CODE}; else echo "${NOT_FOUND}" >&2; exit 1; fi ;;
esac`;
// bw holding what it last fetched: `held`, until a `bw sync` brings \`fetched\` (or fails, offline).
const stale = (
  fetched: Entry[],
  offline = false,
  held: Entry[] = [],
): string => `echo "bw $* [\${${SESSION_ENV}:+session}] [\${BW_NOINTERACTION:-may prompt}]" >> "$CALLS"
case "$1 $2" in
  "sync ") ${offline ? `echo "Failed to fetch" >&2; exit 1` : `: > "$CALLS.fetched"; echo "Syncing complete."`} ;;
  "list items") if [ -f "$CALLS.fetched" ]; then echo '${JSON.stringify(fetched)}'; else echo '${JSON.stringify(held)}'; fi ;;
esac`;
const refusing = (stderr: string, status: string): string => `echo "bw $*" >> "$CALLS"
case "$1" in status) echo '{"serverUrl":null,"lastSync":null,"status":"${status}"}' ;; *) echo "${stderr}" >&2; exit 1 ;; esac`;

const OWN = `{ manager: "bitwarden", token: null }`;
const TOKEN = `{ manager: "bitwarden", token: { command: ["print-token"], sessionDir: "/unused" } }`;
const SHOP = `{ sites: ["store.example"] }`;
const PURPOSE = `{ forwarder: "boxette" }`;
const read = (field: string, secrets = OWN): string =>
  `console.log(await readSecret(credentialSource(${secrets}, "${TITLE}", ${SHOP}), "${field}", ${PURPOSE}));`;
const SEARCH = `bw list items --search ${TITLE}`;
const SYNC = "bw sync";
// The profile's token command, which prints the session.
const PRINTS = `echo print-token >> "$CALLS"; echo "${SESSION}"`;
const UNPROMPTED = "[true]";

// A sealed run of readSecret or ensureSignedIn: fake binaries only, HOME a temp dir.
async function sealed(code: string, bins: Record<string, string>, env: Record<string, string> = {}) {
  const dir = tempDir();
  for (const [name, body] of Object.entries(bins)) {
    fakeBin(dir, name, body);
  }

  const script = `import { BITWARDEN } from ${JSON.stringify(join(SCRIPTS, "managers/manager-bitwarden.ts"))};
import { credentialSource, ensureSignedIn, readSecret } from ${JSON.stringify(join(SCRIPTS, "managers/secrets.ts"))};
try { ${code} } catch (e) { console.error(e.constructor.name + ": " + e.message); process.exit(1); }`;
  const ran = await runScript("-e", [script], { PATH: dir, HOME: dir, CALLS: join(dir, "calls"), ...env });
  const calls = existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : [];

  return { ...ran, calls };
}

describe("the login a title names", () => {
  test("is the one login of exactly that title, whatever else the search touched: a longer title, another case, a note of the same title", async () => {
    const listing = [
      login(`${TITLE} two`, TWIN_ID, OTHER_PASSWORD),
      login(TITLE.toLowerCase(), TWIN_ID, OTHER_PASSWORD),
      note(TITLE),
      login(TITLE),
    ];
    const r = await sealed(`${read("login")} ${read("password")}`, { bw: bw(listing) });
    expect(r.err).toBe("");
    expect(r.out.trim().split("\n")).toEqual([LOGIN, PASSWORD]);
    expect(r.calls).toEqual([`${SEARCH} [] ${UNPROMPTED}`]);
  });

  test("no login of that title is said, and nothing of a near one is read: an empty listing, a longer title, a note alone", async () => {
    for (const listing of [[], [login(`${TITLE} two`)], [note(TITLE)]]) {
      const r = await sealed(read("password"), { bw: bw(listing) });
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(`CredentialError: could not read the password from Bitwarden ${TITLE}: ${NONE}`);
      expect(r.calls).toEqual([`${SEARCH} [] ${UNPROMPTED}`, `${SYNC} [] ${UNPROMPTED}`, `${SEARCH} [] ${UNPROMPTED}`]);
    }
  });

  // Seen 13-12-2026: bw answers from what it last fetched, so a login stored in the app since is
  // not there until `bw sync`.
  test("a login stored elsewhere since bw last fetched is found after one `bw sync`, under the scripts' session when there is one", async () => {
    const own = await sealed(read("password"), { bw: stale([login(TITLE)]) });
    expect([own.err, own.out.trim()]).toEqual(["", PASSWORD]);
    expect(own.calls).toEqual([`${SEARCH} [] ${UNPROMPTED}`, `${SYNC} [] ${UNPROMPTED}`, `${SEARCH} [] ${UNPROMPTED}`]);

    const token = await sealed(read("password", TOKEN), { bw: stale([login(TITLE)]), "print-token": PRINTS });
    expect([token.err, token.out.trim()]).toEqual(["", PASSWORD]);
    expect(token.calls).toEqual([
      "print-token",
      `${SEARCH} [session] ${UNPROMPTED}`,
      `${SYNC} [session] ${UNPROMPTED}`,
      `${SEARCH} [session] ${UNPROMPTED}`,
    ]);
  });

  test("bw fetches once a run, however many titles it lacks, and a title asked for after it is listed once", async () => {
    const both = `for (const title of ["${TITLE}", "Absent", "Missing"]) {
  try { console.log(await readSecret(credentialSource(${OWN}, title, ${SHOP}), "password", ${PURPOSE})); } catch (e) { console.log(e.message); }
}`;
    const r = await sealed(both, { bw: stale([login(TITLE)]) });
    expect(r.out.trim().split("\n")).toEqual([
      PASSWORD,
      `could not read the password from Bitwarden Absent: ${NONE}`,
      `could not read the password from Bitwarden Missing: ${NONE}`,
    ]);
    expect(r.calls.map((c) => c.split(" [")[0])).toEqual([
      SEARCH,
      SYNC,
      SEARCH,
      "bw list items --search Absent",
      "bw list items --search Missing",
    ]);
  });

  // `status` reads every forwarder's login at once: titles missed together share the one fetch.
  test("titles missed at the same moment wait on one fetch between them", async () => {
    const together = `const said = await Promise.all(["${TITLE}", "Absent"].map((title) =>
  readSecret(credentialSource(${OWN}, title, ${SHOP}), "password", ${PURPOSE}).catch((e) => e.message)));
console.log(said.join("\\n"));`;
    const r = await sealed(together, { bw: stale([login(TITLE)]) });
    expect(r.out.trim().split("\n")).toEqual([PASSWORD, `could not read the password from Bitwarden Absent: ${NONE}`]);
    expect(r.calls.filter((c) => c.startsWith(SYNC))).toHaveLength(1);
    expect(r.calls).toHaveLength(5);
  });

  test("a fetch that fails changes nothing: the title is still said as not there", async () => {
    const r = await sealed(read("password"), { bw: stale([login(TITLE)], true) });
    expect(r.err.trim()).toBe(`CredentialError: could not read the password from Bitwarden ${TITLE}: ${NONE}`);
    expect(r.calls.map((c) => c.split(" [")[0])).toEqual([SEARCH, SYNC, SEARCH]);
  });

  test("several logins of that title are counted, and neither is read", async () => {
    const r = await sealed(read("password"), { bw: bw([login(TITLE), login(TITLE, TWIN_ID, OTHER_PASSWORD), login(TITLE, TWIN_ID)]) });
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      `CredentialError: could not read the password from Bitwarden ${TITLE}: 3 logins carry that title: give all but the one meant another title in Bitwarden`,
    );
    expect(r.calls.map((c) => c.split(" [")[0])).toEqual([SEARCH, SYNC, SEARCH]);
  });

  // The stop says to give the others another title, which is done in the app.
  test("a title given to another login elsewhere since bw last fetched stops nothing: read and found after one `bw sync`", async () => {
    const before = [login(TITLE), login(TITLE, TWIN_ID, OTHER_PASSWORD)];
    const after = [login(TITLE), login(`${TITLE} two`, TWIN_ID, OTHER_PASSWORD)];
    const r = await sealed(read("password"), { bw: stale(after, false, before) });
    expect([r.err, r.out.trim()]).toEqual(["", PASSWORD]);
    expect(r.calls.map((c) => c.split(" [")[0])).toEqual([SEARCH, SYNC, SEARCH]);

    const find = `console.log(JSON.stringify(await BITWARDEN.findLogins(${OWN}, ["store.example"], ${PURPOSE})));`;
    const found = await sealed(find, { bw: stale(after, false, before) });
    expect(JSON.parse(found.out)).toEqual([
      { ref: TITLE, shared: false },
      { ref: `${TITLE} two`, shared: false },
    ]);
    expect(found.calls.filter((c) => c.startsWith(SYNC))).toHaveLength(1);
  });

  test("any title is a reference, slashes and spaces included: Bitwarden has no vault to name before it", () => {
    expect(BITWARDEN.refProblem("Shops/Store / main", "the item reference")).toBeNull();
  });
});

describe("a one-time code", () => {
  test("is a call of its own by the item's id, after the whole read: the item's seed is never the code", async () => {
    const r = await sealed(`${read("password")} ${read("totp")}`, { bw: bw([login(TITLE)]) });
    expect(r.err).toBe("");
    expect(r.out.trim().split("\n")).toEqual([PASSWORD, CODE]);
    expect(r.calls).toEqual([`${SEARCH} [] ${UNPROMPTED}`, `bw get totp ${ID} [] ${UNPROMPTED}`]);
  });

  test("of a login that has none is bw's own refusal, and the seed of no item is printed", async () => {
    const r = await sealed(read("totp"), { bw: bw([login(TITLE, TWIN_ID)]) });
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`CredentialError: could not read the totp from Bitwarden ${TITLE}: ${NOT_FOUND}`);
  });

  test("the item as read holds its login and no seed", async () => {
    const whole = `const item = await BITWARDEN.readItem(${OWN}, "${TITLE}", ${PURPOSE}); console.log(item.code, item.out.includes("${SEED}"), BITWARDEN.value("login", item.out));`;
    const r = await sealed(whole, { bw: bw([login(TITLE)]) });
    expect([r.err, r.out.trim()]).toEqual(["", `0 false ${LOGIN}`]);
  });

  test("is never read out of the item: what holds the seed is refused, and not quoted", () => {
    const source = credentialSource({ manager: "bitwarden", token: null }, TITLE, { sites: ["store.example"] });
    const item = { code: 0, out: JSON.stringify(login(TITLE)), err: "" };
    expect(() => secretFrom(source, "totp", item)).toThrow(/^Bitwarden Store did not return a one-time code of 6 to 8 digits$/);
    expect(() => secretFrom(source, "totp", { ...item, out: `${SEED}\n` })).toThrow(/did not return a one-time code/);
    expect(BITWARDEN.value("totp", ` ${CODE}\n`)).toBe(CODE);
  });
});

describe("what an item says of itself", () => {
  const item = (over: Record<string, unknown>): string => JSON.stringify({ ...login(TITLE), login: over });

  test("the hosts of its web addresses and its user name; an app's address and an empty one say nothing", () => {
    const uris = [{ uri: "https://store.example/login" }, { uri: "androidapp://example.store" }, { uri: "shop.test" }, { uri: null }, {}];
    expect(BITWARDEN.identity(item({ uris, username: LOGIN, password: PASSWORD }))).toEqual({
      hosts: ["store.example", "shop.test"],
      logins: [LOGIN],
    });
    expect(BITWARDEN.value("login", item({ username: LOGIN }))).toBe(LOGIN);
    expect(BITWARDEN.value("password", item({ password: PASSWORD }))).toBe(PASSWORD);
  });

  test("what is not a login says nothing and holds nothing", () => {
    for (const out of ["", "not json", "null", "[]", JSON.stringify(note(TITLE)), JSON.stringify({ login: null })]) {
      expect(BITWARDEN.identity(out)).toEqual({ hosts: [], logins: [] });
      expect(BITWARDEN.value("password", out)).toBe("");
    }
  });
});

describe("a refusal read as Bitwarden's own state", () => {
  test("signed out is the user's to sign in, with a session or without", () => {
    for (const token of [false, true]) {
      expect(BITWARDEN.classify(SIGNED_OUT, token)).toEqual({ state: "signed-out", fix: LOGIN_FIX });
    }
  });

  test("locked: the user unlocks and hands the scripts the session; under a session of the scripts' own, that session is replaced", () => {
    expect(BITWARDEN.classify(LOCKED, false)).toEqual({ state: "locked", fix: UNLOCK_FIX });
    expect(BITWARDEN.classify(LOCKED, true)).toEqual({ state: "locked", fix: SESSION_FIX });
  });

  test("anything else is no state of its", () => {
    for (const err of [NOT_FOUND, NONE, "", "More than one result was found."]) {
      expect(BITWARDEN.classify(err, false)).toBeNull();
    }
  });

  test("a read says each in one line", async () => {
    const out = await sealed(read("password"), { bw: refusing(SIGNED_OUT, "unauthenticated") });
    expect(out.err.trim()).toBe(`CredentialError: Bitwarden is signed out: ${LOGIN_FIX}`);
    const locked = await sealed(read("password"), { bw: refusing(LOCKED, "locked") });
    expect(locked.err.trim()).toBe(`CredentialError: Bitwarden ${TITLE} is locked: ${UNLOCK_FIX}`);
    expect(locked.calls).toEqual([SEARCH]);
  });
});

describe("the health check, one `bw status`", () => {
  const health = (secrets: string): string => `await ensureSignedIn(${secrets}); console.log("ok");`;

  test("unlocked answers; the session exported to the scripts is the one bw runs under, and bw is told not to prompt", async () => {
    const r = await sealed(health(OWN), { bw: bw([]) }, { [SESSION_ENV]: SESSION });
    expect([r.err, r.out.trim()]).toEqual(["", "ok"]);
    expect(r.calls).toEqual([`bw status [session] ${UNPROMPTED}`]);
  });

  test("locked, the user's own session: unlock, and hand the scripts the session", async () => {
    const r = await sealed(health(OWN), { bw: bw([], "locked") });
    expect(r.err.trim()).toBe(`CredentialError: Bitwarden is locked: ${UNLOCK_FIX}`);
    expect(r.calls).toEqual([`bw status [] ${UNPROMPTED}`]);
  });

  test("locked under the scripts' own session: that session has ended, and is the one to replace", async () => {
    const r = await sealed(health(TOKEN), { bw: bw([], "locked"), "print-token": PRINTS });
    expect(r.err.trim()).toBe(
      `CredentialError: Bitwarden does not open to the scripts' session (ended by \`bw lock\`, \`bw logout\` or a new \`bw unlock\`): ${SESSION_FIX}`,
    );
    expect(r.calls).toEqual(["print-token", `bw status [session] ${UNPROMPTED}`]);
  });

  test("unauthenticated is signed out, in either session", async () => {
    for (const secrets of [OWN, TOKEN]) {
      const r = await sealed(health(secrets), { bw: bw([], "unauthenticated"), "print-token": PRINTS });
      expect(r.err.trim()).toBe(`CredentialError: Bitwarden is signed out: ${LOGIN_FIX}`);
    }
  });

  test("a status it does not know, or none, is not healthy: the first line of stderr, never stdout", async () => {
    const odd = await sealed(health(OWN), { bw: bw([], "syncing") });
    expect(odd.err.trim()).toBe("CredentialError: could not reach Bitwarden: `bw status` named no state");
    const failed = await sealed(health(OWN), { bw: `echo '{"status":"unlocked"}'; printf 'first\\nsecond\\n' >&2; exit 1` });
    expect(failed.err.trim()).toBe("CredentialError: could not reach Bitwarden: first");
  });

  test("absent, bw is named as the profile's manager's program", async () => {
    const r = await sealed(health(OWN), {});
    expect(r.err.trim()).toBe("CredentialError: bw is not installed (the profile's manager is Bitwarden): install the Bitwarden CLI");
  });
});

describe("a session of the scripts' own", () => {
  test("is printed once a run and goes to every bw call in its environment, on no command line", async () => {
    const r = await sealed(`await ensureSignedIn(${TOKEN}); ${read("password", TOKEN)} ${read("totp", TOKEN)}`, {
      bw: bw([login(TITLE)]),
      "print-token": PRINTS,
    });
    expect(r.err).toBe("");
    expect(r.out.trim().split("\n")).toEqual([PASSWORD, CODE]);
    expect(r.calls).toEqual([
      "print-token",
      `bw status [session] ${UNPROMPTED}`,
      `${SEARCH} [session] ${UNPROMPTED}`,
      `bw get totp ${ID} [session] ${UNPROMPTED}`,
    ]);
    expect(r.calls.join("\n")).not.toContain(SESSION);
  });
});

// docs/VOICE.md rule 2: one line ending in ?, then 16, 14 and 10 words at most.
describe("what setup and doctor say of it", () => {
  const words = (said: string): number => said.trim().split(/\s+/).length;

  test("the token question fits the voice's budgets, and its why says what a yes costs", () => {
    const q = BITWARDEN.tokenQuestion("Amanati");
    expect(q).toEqual({
      ask: "Give the scripts an unlocked session of their own?",
      why: "It opens every login until `bw` is locked, signed out or unlocked again.",
      yes: "they work without BW_SESSION in their environment",
      no: "they read only where your BW_SESSION is exported to them",
    });
    expect(q.ask).toMatch(/^[^\n]+\?$/);
    expect(words(q.ask)).toBeLessThanOrEqual(16);
    expect(words(q.why ?? "")).toBeLessThanOrEqual(14);
    expect(Math.max(words(q.yes), words(q.no))).toBeLessThanOrEqual(10);
  });

  // Doctor offers a locked own session "a token that never locks"; a Bitwarden session locks, and
  // its fix already names the command.
  test("doctor's line for a locked own session ends at its fix, with no offer of a token that never locks", async () => {
    const asked = `const { manager } = await import(${JSON.stringify(join(SCRIPTS, "setup/checks.ts"))});
console.log(JSON.stringify(await manager({ secrets: ${OWN} })));`;
    const r = await sealed(asked, { bw: bw([], "locked") });
    expect(r.err).toBe("");
    expect(JSON.parse(r.out)).toEqual({ state: "fix", name: "Bitwarden", fact: `locked: ${UNLOCK_FIX}` });
  });

  test("setup makes it no session: the one the user puts in the keyring is named, and a new one is how it is renewed", () => {
    expect(BITWARDEN.mint).toBeUndefined();
    expect(BITWARDEN.tokenByHand).toBe("the session from `bw unlock --raw`");
    expect(BITWARDEN.renewHelp).toBe("put the session a new `bw unlock --raw` prints where secrets.token_command reads it");
    expect(BITWARDEN.ownAnswers).toBe("your own session answers");
    expect([BITWARDEN.id, BITWARDEN.name, BITWARDEN.cli, BITWARDEN.refForm, BITWARDEN.accounts]).toEqual([
      "bitwarden",
      "Bitwarden",
      "bw",
      "<item title>",
      false,
    ]);
  });
});
