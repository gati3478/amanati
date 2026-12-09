// The password-manager contract: one list of rules every manager meets, in the user's own session
// and under an access token, worded once and run over each. A new manager is added by writing its
// adapter (its fake CLI and the shape of its calls) and passing the same tests.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Field, MANAGERS, type Manager, type Purpose, type Secrets, type Use } from "../scripts/credentials.ts";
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
const TOKEN_DOC = "reference/credentials.md";

const SITE_PURPOSE: Purpose = "boxette";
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
  return `case "$1" in
  vault) echo '[{"name":"Parcels"}]' ;;
  item) echo '${item}' ;;
  read) case "$2" in */username) echo '${w.item.login}' ;; */password) echo '${w.item.password}' ;; *attribute=otp) echo '${w.code}' ;; esac ;;
esac`;
}

function opFake(mode: Mode, w: World): string {
  const log = logged(OP_CLI, OP_TOKEN_ENV, OP_TOKEN);
  const refusal: Partial<Record<State, string>> =
    mode === "own"
      ? { locked: refuseWith("[ERROR] the 1Password app is locked"), "signed-out": refuseWith("[ERROR] account is not signed in") }
      : {};
  const token =
    mode === "token" ? `[ "$${OP_TOKEN_ENV}" = "${OP_TOKEN}" ] || { ${refuseWith(`[ERROR] not signed in $${OP_TOKEN_ENV}`)}; }` : "";
  return [log, token, refusal[w.state] ?? "", w.state === "fails" ? failUntilHealed : "", opAnswers(w)].join("\n");
}

const ADAPTERS: Record<Manager, Adapter> = {
  "proton-pass": {
    cli: PASS_CLI,
    ref: "Parcels/Store",
    token: PASS_TOKEN,
    refused: secret("pst_contract_refused::key"),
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
    wholeRead: `${OP_CLI} item get Store --vault Parcels --format json`,
    isFieldRead: (call) => call.startsWith(`${OP_CLI} read`),
    signIn: null,
    fake: opFake,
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
import { credentialSource } from ${JSON.stringify(join(SCRIPTS, "credentials.ts"))};
import { ensureMailboxes, ensureSignedIn, readSecret } from ${JSON.stringify(join(SCRIPTS, "secrets.ts"))};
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
const KNOWN_FAILURES: Record<string, string> = {
  "proton-pass own signed-out, the health check gives one error that says what the user does, asking once and quoting nothing of stdout":
    "ensureSignedIn tells a lock only: a signed-out session gives `could not reach Proton Pass: <stderr's first line>`, naming no act, where a read says to run `pass-cli login`",
};
const contract = (manager: Manager, mode: Mode, title: string) => test.failingIf(`${manager} ${mode} ${title}` in KNOWN_FAILURES);

test("every manager the code knows has an adapter here", () => {
  expect(Object.keys(ADAPTERS).sort()).toEqual([...MANAGERS].sort());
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
      expect(message).toContain(TOKEN_DOC);
      expect(message).not.toContain(a.refused);
      expect(message).not.toContain(DECOY);
    }
  });
});
