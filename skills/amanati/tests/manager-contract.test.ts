// The password-manager contract: one list of rules every manager meets, in the user's own session
// and under an access token, worded once and run over each. A new manager is added by writing its
// adapter (its fake CLI and the shape of its calls) and passing the same tests.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Field, MANAGERS, type Manager, type Purpose, type Secrets, type Use } from "../scripts/credentials.ts";
import { PROVIDERS } from "../scripts/managers.ts";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

type Mode = "own" | "token";
const MODES: readonly Mode[] = ["own", "token"];

type Login = { login: string; password: string; site: string | null };
// "locked" is the own session's locked answer; under a token it is a token the manager refuses.
type State = "answers" | "locked" | "signed-out" | "fails" | "absent";
type World = { item: Login; code: string; state: State; session: "live" | "ended" };

const LOGIN = "buyer@example.test";
const PASSWORD = secret("invented-contract-password");
const CODE = secret("90817263");
const SEED = secret("INVENTEDCONTRACTSEED");
const DECOY = secret("invented-contract-decoy");
const SITE = "shop.test";
const OTHER_SITE = "elsewhere.test";
const OTHER_MAILBOX = "someone.else@example.test";
const FAIL_FIRST = "Error: the vault is unreachable";
const FAIL_SECOND = "Error: invented second line";

const TOKEN_PRINTER = "print-token";
const SESSION_DIR = "/cache/contract-session";
const TOKEN_MARK = "[token]";

const SITE_PURPOSE: Purpose = { forwarder: "boxette" };
const MAIL_PURPOSE: Purpose = "mail";
const SHOP: Use = { sites: [SITE] };
const FIELDS: readonly Field[] = ["login", "password", "totp"];

// What the item holds, by the field that hands it out: a child prints the field's name, never a secret.
const UNKNOWN = "something else";
const known = (w: World): Record<string, Field> => ({ [w.item.login]: "login", [w.item.password]: "password", [w.code]: "totp" });

const OWN_ITEM: Login = { login: LOGIN, password: PASSWORD, site: SITE };
const world = (over: Partial<World> = {}): World => ({ item: OWN_ITEM, code: CODE, state: "answers", session: "live", ...over });

// A run that went wrong where the manager answered, failing until a run heals it.
const failUntilHealed = `[ -f "$HEALED" ] || { echo "${DECOY}"; printf '%s\\n%s\\n' "${FAIL_FIRST}" "${FAIL_SECOND}" >&2; exit 1; }`;
const refuseWith = (stderr: string): string => `echo "${DECOY}"; echo "${stderr}" >&2; exit 1`;
// Logs the call's argv, marked when the manager's token variable holds the token.
const logged = (cli: string, tokenEnv: string, token: string): string =>
  `M=""; [ "$${tokenEnv}" = "${token}" ] && M=" ${TOKEN_MARK}"; echo "${cli} $*$M" >> "$CALLS"`;

type Adapter = {
  cli: string;
  ref: string; // the item, in the manager's own form
  token: string; // what the token command prints
  refused: string; // a token the manager refuses
  tokenFix: string; // what its refusal says to do: the manager's own remedy, never a doc to read
  wholeRead: string; // the logged call that reads the item whole
  isFieldRead: (call: string) => boolean; // a call that reads one field
  signIn: string | null; // the logged call that signs a token's session in; null where there is no session
  fake: (mode: Mode, w: World) => string; // the CLI's shell body
};

const PASS_CLI = "pass-cli";
const PASS_TOKEN = secret("pst_contract_invented::key");
const PASS_TOKEN_ENV = "PROTON_PASS_PERSONAL_ACCESS_TOKEN";

function passAnswers(w: World): string {
  const item = passItem({
    email: w.item.login,
    password: w.item.password,
    urls: w.item.site ? [`https://www.${w.item.site}/sign-in`] : [],
  });
  return `case "$1 $2" in
  "vault list") echo '{"vaults":[]}' ;;
  "item totp") echo '{"totp":"${w.code}","totp_uri":"otpauth://totp/Store?secret=${SEED}"}' ;;
  "item view") echo '${item}' ;;
esac`;
}

function passFake(mode: Mode, w: World): string {
  const log = logged(PASS_CLI, PASS_TOKEN_ENV, PASS_TOKEN);
  if (mode === "own") {
    const refusal: Partial<Record<State, string>> = {
      locked: refuseWith("Error: SessionLocked"),
      "signed-out": refuseWith("ERROR pass-cli/src/main.rs:360: Command is not logout there is no session"),
      fails: failUntilHealed,
    };
    return [log, refusal[w.state] ?? "", passAnswers(w)].join("\n");
  }

  // A token's session reads only once `login` was given the token.
  return `${log}
${w.session === "live" ? ': > "$MARK"' : ""}
case "$1" in
  login) if [ "$${PASS_TOKEN_ENV}" = "${PASS_TOKEN}" ]; then : > "$MARK"; else ${refuseWith(`Error: Error in personal access token login flow $${PASS_TOKEN_ENV}`)}; fi ;;
  logout) ;;
  *) [ -f "$MARK" ] || { ${refuseWith("Error: Error listing vaults")}; }
     ${w.state === "fails" ? failUntilHealed : ""}
     ${passAnswers(w)} ;;
esac`;
}

const OP_CLI = "op";
const OP_TOKEN = secret("ops_contract_invented");
const OP_TOKEN_ENV = "OP_SERVICE_ACCOUNT_TOKEN";

function opAnswers(w: World): string {
  const item = JSON.stringify({
    urls: w.item.site ? [{ href: `https://www.${w.item.site}/sign-in` }] : [],
    fields: [
      { id: "username", purpose: "USERNAME", value: w.item.login },
      { id: "password", purpose: "PASSWORD", value: w.item.password },
    ],
  });
  // The item whole carries its login and password; its code is asked for by type (--otp). A
  // field asked for by its label (`op read`) answers nothing the item holds.
  return `case "$1" in
  vault) echo '[{"name":"Parcels"}]' ;;
  item) case "$*" in *--otp*) echo '${w.code}' ;; *) echo '${item}' ;; esac ;;
  read) echo '${UNKNOWN}' ;;
esac`;
}

// op 2.42.0's own words (seen 13-12-2026) with no session, and for an expired token. The app's
// lock is invented: no 1Password app has been seen answering op.
const OP_SIGNED_OUT =
  "[ERROR] 2026/12/13 21:34:55 error initializing client: You are not currently signed in. Please run \\`op signin --help\\` for instructions";
const OP_REFUSED =
  "[ERROR] 2026/12/13 21:33:54 error initializing client: Authentication: (failed to auth.LookupAuth), Network: (failed to request.DoUnencrypted), Authentication: (403) (Forbidden), You aren't authorized to access this resource.";

function opFake(mode: Mode, w: World): string {
  const log = logged(OP_CLI, OP_TOKEN_ENV, OP_TOKEN);
  const refusal: Partial<Record<State, string>> =
    mode === "own" ? { locked: refuseWith("[ERROR] the 1Password app is locked"), "signed-out": refuseWith(OP_SIGNED_OUT) } : {};
  const token = mode === "token" ? `[ "$${OP_TOKEN_ENV}" = "${OP_TOKEN}" ] || { ${refuseWith(OP_REFUSED)}; }` : "";
  return [log, token, refusal[w.state] ?? "", w.state === "fails" ? failUntilHealed : "", opAnswers(w)].join("\n");
}

const BW_CLI = "bw";
const BW_SESSION = secret("contract+invented/session==");
const BW_SESSION_ENV = "BW_SESSION";
const BW_TITLE = "Store";
const BW_ITEM_ID = "0a1b2c3d-0000-4000-8000-00000000c0de";
const BW_LOGIN_TYPE = 1;
const BW_NOTE_TYPE = 2;

// An item as `bw list items` prints one (seen 13-12-2026, bw 2026.11.2).
const bwEntry = (id: string, name: string, type: number, login?: Record<string, unknown>): Record<string, unknown> => ({
  type,
  favorite: false,
  reprompt: 0,
  id,
  organizationId: null,
  folderId: null,
  collectionIds: [],
  object: "item",
  name,
  notes: null,
  fields: [],
  ...(login ? { login: { fido2Credentials: [], passwordRevisionDate: null, ...login } } : { secureNote: { type: 0 } }),
  passwordHistory: [],
  creationDate: "2026-12-12T21:40:00.000Z",
  revisionDate: "2026-12-12T21:40:00.000Z",
  attachments: [],
});

// `bw status` always exits 0 and prints one line; signed out it names no account.
const bwStatus = (status: string): string =>
  JSON.stringify(
    status === "unauthenticated"
      ? { serverUrl: null, lastSync: null, status }
      : { serverUrl: "https://vault.test", lastSync: "2026-12-12T21:41:49.851Z", userEmail: DECOY, userId: "invented-user", status },
  );

function bwAnswers(w: World): string {
  const uris = w.item.site ? [{ uri: `https://www.${w.item.site}/sign-in` }] : [];
  // The search is a substring match over every item: beside the login it prints a login of a longer
  // title and a note of the same one. The item holds its code's seed, never a code.
  const found = JSON.stringify([
    bwEntry("0a1b2c3d-0000-4000-8000-000000000002", `${BW_TITLE} two`, BW_LOGIN_TYPE, { uris, username: DECOY, password: DECOY }),
    bwEntry(BW_ITEM_ID, BW_TITLE, BW_LOGIN_TYPE, { uris, username: w.item.login, password: w.item.password, totp: SEED }),
    bwEntry("0a1b2c3d-0000-4000-8000-000000000003", BW_TITLE, BW_NOTE_TYPE),
  ]);
  return `case "$1 $2" in
  "status ") echo '${bwStatus("unlocked")}' ;;
  "list items") if [ "$3 $4" = "--search ${BW_TITLE}" ]; then echo '${found}'; else echo '[]'; fi ;;
  "get totp") if [ "$3" = "${BW_ITEM_ID}" ]; then echo '${w.code}'; else echo "Not found." >&2; exit 1; fi ;;
  "get item") echo "More than one result was found. Try getting a specific object by \`id\` instead." >&2; exit 1 ;;
esac`;
}

function bwFake(mode: Mode, w: World): string {
  const log = logged(BW_CLI, BW_SESSION_ENV, BW_SESSION);
  // A locked bw asks for the master password at a prompt unless it is told not to.
  const prompt = `[ "$BW_NOINTERACTION" = "true" ] || { echo "? Master password: [input is hidden]" >&2; exit 1; }`;
  const shut = (status: string, stderr: string): string =>
    `case "$1" in status) echo '${bwStatus(status)}'; exit 0 ;; *) ${refuseWith(stderr)} ;; esac`;
  const locked = shut("locked", "Vault is locked.");
  const refusal: Partial<Record<State, string>> = { locked, "signed-out": shut("unauthenticated", "You are not logged in.") };
  // No session, or one that is not the account's, reads as a locked vault.
  const state = mode === "own" ? (refusal[w.state] ?? "") : `[ "$${BW_SESSION_ENV}" = "${BW_SESSION}" ] || { ${locked}; }`;
  return [log, prompt, state, w.state === "fails" ? failUntilHealed : "", bwAnswers(w)].join("\n");
}

const ADAPTERS: Record<Manager, Adapter> = {
  "proton-pass": {
    cli: PASS_CLI,
    ref: "Parcels/Store",
    token: PASS_TOKEN,
    refused: secret("pst_contract_refused::key"),
    tokenFix: "`setup.ts add secrets --renew y` renews it",
    wholeRead: `${PASS_CLI} item view --vault-name Parcels --item-title Store --output json`,
    isFieldRead: (call) => call.startsWith(`${PASS_CLI} item totp`),
    signIn: `${PASS_CLI} login`,
    fake: passFake,
  },
  "1password": {
    cli: OP_CLI,
    ref: "op://Parcels/Store",
    token: OP_TOKEN,
    refused: secret("ops_contract_refused"),
    tokenFix: "replace the token secrets.token_command prints",
    wholeRead: `${OP_CLI} item get Store --vault Parcels --format json --reveal`,
    isFieldRead: (call) => call.startsWith(`${OP_CLI} read`) || call === `${OP_CLI} item get Store --vault Parcels --otp`,
    signIn: null,
    fake: opFake,
  },
  bitwarden: {
    cli: BW_CLI,
    ref: BW_TITLE,
    token: BW_SESSION,
    refused: secret("contract+refused/session=="),
    tokenFix: "replace the session secrets.token_command prints",
    wholeRead: `${BW_CLI} list items --search ${BW_TITLE}`,
    isFieldRead: (call) => call.startsWith(`${BW_CLI} get `),
    signIn: null,
    fake: bwFake,
  },
};

// --- the one way into the code: a sealed child run, PATH holding only the fakes ------------------

const HEAL = "heal";
const HEALED_LINE = "-- healed";
type Step = Field | typeof HEAL;
type Act = { read: Use; steps: readonly Step[] } | { health: true } | { mailbox: string };
type Outcome = { step: string; handed?: Field | typeof UNKNOWN | null; refused?: string };
type Run = { outcomes: Outcome[]; calls: string[] };

async function call(manager: Manager, mode: Mode, w: World, act: Act): Promise<Run> {
  const adapter = ADAPTERS[manager];
  const dir = tempDir();
  if (w.state !== "absent") {
    fakeBin(dir, adapter.cli, adapter.fake(mode, w));
  }

  if (mode === "token") {
    const printed = w.state === "locked" || w.state === "signed-out" ? adapter.refused : adapter.token;
    fakeBin(dir, TOKEN_PRINTER, `echo ${TOKEN_PRINTER} >> "$CALLS"; echo "${printed}"`);
  }

  const secrets: Secrets = { manager, token: mode === "token" ? { command: [TOKEN_PRINTER], sessionDir: SESSION_DIR } : null };
  const body =
    "read" in act
      ? `const source = credentialSource(secrets, ${JSON.stringify(adapter.ref)}, ${JSON.stringify(act.read)});
for (const s of ${JSON.stringify(act.steps)}) {
  if (s === "${HEAL}") { writeFileSync(process.env.HEALED, ""); appendFileSync(process.env.CALLS, "${HEALED_LINE}\\n"); }
  else { await step(s, () => readSecret(source, s, ${JSON.stringify("mailbox" in act.read ? MAIL_PURPOSE : SITE_PURPOSE)})); }
}`
      : "health" in act
        ? `await step("health", () => ensureSignedIn(secrets));`
        : `await step("mailbox", () => ensureMailboxes(secrets, [{ user: ${JSON.stringify(act.mailbox)}, password: ${JSON.stringify(adapter.ref)} }]));`;

  const script = `import { appendFileSync, writeFileSync } from "node:fs";
import { credentialSource, ensureMailboxes, ensureSignedIn, readSecret } from ${JSON.stringify(join(SCRIPTS, "secrets.ts"))};
const secrets = ${JSON.stringify(secrets)};
const known = ${JSON.stringify(known(w))};
async function step(name, act) {
  try {
    const value = await act();
    console.log(JSON.stringify({ step: name, handed: value === undefined ? null : (known[value] ?? "${UNKNOWN}") }));
  } catch (e) {
    console.log(JSON.stringify({ step: name, refused: String(e.message) }));
  }
}
${body}`;

  const callsFile = join(dir, "calls");
  const ran = await runScript("-e", [script], {
    PATH: dir,
    HOME: dir,
    MARK: join(dir, "signed-in"),
    HEALED: join(dir, "healed"),
    CALLS: callsFile,
  });
  if (ran.code !== 0 || ran.err) {
    throw new Error(`the run crashed (${ran.code}): ${ran.err}`);
  }

  return {
    outcomes: ran.out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Outcome),
    calls: existsSync(callsFile) ? readFileSync(callsFile, "utf8").trim().split("\n").filter(Boolean) : [],
  };
}

const read = (manager: Manager, mode: Mode, w: World, steps: readonly Step[], use: Use = SHOP): Promise<Run> =>
  call(manager, mode, w, { read: use, steps });
const health = (manager: Manager, mode: Mode, w: World): Promise<Run> => call(manager, mode, w, { health: true });
const mailbox = (manager: Manager, mode: Mode, w: World, user: string): Promise<Run> => call(manager, mode, w, { mailbox: user });

// --- reading the log -------------------------------------------------------------------------------

const bare = (c: string): string => c.replace(` ${TOKEN_MARK}`, "");
const reads = (a: Adapter, calls: string[]): string[] => calls.map(bare).filter((c) => c === a.wholeRead || a.isFieldRead(c));
const managerCalls = (a: Adapter, calls: string[]): string[] => calls.filter((c) => c.startsWith(`${a.cli} `));
const refusal = (o: Outcome | undefined): string => {
  expect(o?.handed).toBeUndefined();
  expect(o?.refused).toBeString();
  return o?.refused ?? "";
};

// What a message about a lock or a sign-out must hold: the act that clears it, then the come-back.
const SAYS_WHAT_TO_DO = /\b(unlock|sign ?in|login)\b.*\b(retry|run this again)\b/i;

const CASES = MANAGERS.flatMap((m) => MODES.map((mode) => [m, mode] as const));

// Contract cases today's code fails, each `test.failing` with what it does instead, so a fix turns
// the suite red here and its entry goes.
const KNOWN_FAILURES: Record<string, string> = {};
const contract = (manager: Manager, mode: Mode, title: string) => test.failingIf(`${manager} ${mode} ${title}` in KNOWN_FAILURES);

test("every manager the code knows has an adapter here", () => {
  expect(Object.keys(ADAPTERS).sort()).toEqual([...MANAGERS].sort());
});

test("where setup makes no token, the manager names the one the user puts in the keyring", () => {
  expect(MANAGERS.filter((m) => !PROVIDERS[m].mint && !PROVIDERS[m].tokenByHand)).toEqual([]);
});

describe.each(CASES)("%s, %s session", (manager, mode) => {
  const a = ADAPTERS[manager];
  const it = (title: string, fn: () => Promise<void>) => contract(manager, mode, title)(title, fn);

  it("the use's own item hands out its login, its password and its one-time code, each exactly what the item holds", async () => {
    const r = await read(manager, mode, world(), FIELDS);
    expect(r.outcomes).toEqual(FIELDS.map((f) => ({ step: f, handed: f })));
  });

  it("the item is read whole before any field is read", async () => {
    const r = await read(manager, mode, world(), FIELDS);
    const seen = reads(a, r.calls);
    expect(seen[0]).toBe(a.wholeRead);
    expect(seen.slice(1).some(a.isFieldRead)).toBe(true);
  });

  it("another site's item hands out nothing, quotes nothing of the item, and no field is read after the whole item", async () => {
    const r = await read(manager, mode, world(), FIELDS, { sites: [OTHER_SITE] });
    expect(r.outcomes).toHaveLength(FIELDS.length);
    for (const o of r.outcomes) {
      expect(refusal(o)).not.toMatch(new RegExp([LOGIN, PASSWORD, SITE].map((v) => v.replaceAll(".", "\\.")).join("|")));
    }

    expect(reads(a, r.calls)).toEqual([a.wholeRead]);
  });

  it("an item with no address is refused the same way", async () => {
    const r = await read(manager, mode, world({ item: { ...OWN_ITEM, site: null } }), FIELDS);
    expect(r.outcomes).toHaveLength(FIELDS.length);
    for (const o of r.outcomes) {
      const message = refusal(o);
      expect(message).not.toContain(LOGIN);
      expect(message).not.toContain(PASSWORD);
    }

    expect(reads(a, r.calls)).toEqual([a.wholeRead]);
  });

  it("a mailbox's item is held against the mailbox's login, in any case", async () => {
    const user = LOGIN.toUpperCase();
    expect((await read(manager, mode, world(), ["password"], { mailbox: user })).outcomes).toEqual([
      { step: "password", handed: "password" },
    ]);
    expect((await mailbox(manager, mode, world(), user)).outcomes).toEqual([{ step: "mailbox", handed: null }]);
  });

  it("a mailbox whose login the item does not carry is refused before any password is handed out", async () => {
    const r = await read(manager, mode, world(), ["login", "password"], { mailbox: OTHER_MAILBOX });
    for (const o of r.outcomes) {
      expect(refusal(o)).not.toContain(LOGIN);
    }

    expect(reads(a, r.calls)).toEqual([a.wholeRead]);
    const checked = await mailbox(manager, mode, world(), OTHER_MAILBOX);
    expect(refusal(checked.outcomes[0])).not.toContain(LOGIN);
    expect(reads(a, checked.calls).filter(a.isFieldRead)).toEqual([]);
  });

  it("a failure that is not a lock quotes at most the first line of stderr, never stdout", async () => {
    for (const r of [
      await read(manager, mode, world({ state: "fails" }), ["password"]),
      await health(manager, mode, world({ state: "fails" })),
    ]) {
      const message = refusal(r.outcomes[0]);
      expect(message).not.toContain(FAIL_SECOND);
      expect(message).not.toContain(DECOY);
    }
  });

  it("a missing CLI is named in one line", async () => {
    for (const r of [
      await read(manager, mode, world({ state: "absent" }), ["password"]),
      await health(manager, mode, world({ state: "absent" })),
    ]) {
      const message = refusal(r.outcomes[0]);
      expect(message).toContain(a.cli);
      expect(message).toMatch(/not installed/);
      expect(message).not.toContain("\n");
    }
  });

  it("a read that failed is not kept: the next read asks the manager again", async () => {
    const r = await read(manager, mode, world({ state: "fails" }), ["password", HEAL, "password"]);
    refusal(r.outcomes[0]);
    expect(r.outcomes[1]).toEqual({ step: "password", handed: "password" });
    expect(r.calls.slice(r.calls.indexOf(HEALED_LINE)).map(bare)).toContain(a.wholeRead);
  });

  it("the health check makes one probe when the manager answers", async () => {
    const r = await health(manager, mode, world());
    expect(r.outcomes).toEqual([{ step: "health", handed: null }]);
    expect(managerCalls(a, r.calls)).toHaveLength(1);
  });
});

describe.each(CASES.filter(([, mode]) => mode === "own"))("%s, %s session", (manager, mode) => {
  const a = ADAPTERS[manager];
  const it = (title: string, fn: () => Promise<void>) => contract(manager, mode, title)(title, fn);

  for (const state of ["locked", "signed-out"] as const) {
    for (const [what, run] of [
      ["a read", (w: World) => read(manager, mode, w, ["password"])],
      ["the health check", (w: World) => health(manager, mode, w)],
    ] as const) {
      it(`${state}, ${what} gives one error that says what the user does, asking once and quoting nothing of stdout`, async () => {
        const r = await run(world({ state }));
        expect(r.outcomes).toHaveLength(1);
        const message = refusal(r.outcomes[0]);
        expect(message).toMatch(SAYS_WHAT_TO_DO);
        expect(message).not.toContain("\n");
        expect(message).not.toContain(DECOY);
        expect(managerCalls(a, r.calls)).toHaveLength(1);
      });
    }
  }
});

describe.each(CASES.filter(([, mode]) => mode === "token"))("%s, %s session", (manager, mode) => {
  const a = ADAPTERS[manager];
  const it = (title: string, fn: () => Promise<void>) => contract(manager, mode, title)(title, fn);
  const ended = (over: Partial<World> = {}) => world({ session: "ended", ...over });

  it("the token is on no command line, only in an environment, printed once a run, or at most once a sign-in where the manager keeps a session", async () => {
    for (const r of [await read(manager, mode, ended(), [...FIELDS, ...FIELDS]), await health(manager, mode, ended())]) {
      expect(r.outcomes.every((o) => o.refused === undefined)).toBe(true);
      expect(r.calls.join("\n")).not.toContain(a.token);
      expect(r.calls.some((c) => c.endsWith(TOKEN_MARK))).toBe(true);
      const printed = r.calls.filter((c) => c === TOKEN_PRINTER).length;
      if (a.signIn === null) {
        expect(printed).toBe(1);
      } else {
        expect(printed).toBeLessThanOrEqual(r.calls.filter((c) => bare(c) === a.signIn).length);
      }
    }
  });

  it("a token the manager refuses is said with what to do, quoting neither the token nor stdout", async () => {
    for (const r of [
      await read(manager, mode, ended({ state: "locked" }), ["password"]),
      await health(manager, mode, ended({ state: "locked" })),
    ]) {
      const message = refusal(r.outcomes[0]);
      expect(message).toContain(a.tokenFix);
      expect(message).not.toContain(a.refused);
      expect(message).not.toContain(DECOY);
    }
  });
});
