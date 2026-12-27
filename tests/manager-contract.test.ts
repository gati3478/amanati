// The password-manager contract: one list of rules every manager meets, in the user's own session
// and under an access token, worded once and run over each. A new manager is added by writing its
// adapter (its fake CLI and the shape of its calls) and passing the same tests.

import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Field,
  MANAGERS,
  type Manager,
  type Purpose,
  type Secrets,
  type Use,
} from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { PROVIDERS } from "../plugin/skills/amanati/scripts/managers/managers.ts";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

type Mode = "own" | "token";
const MODES: readonly Mode[] = ["own", "token"];

type Login = { login: string; password: string; site: string | null };
// "locked" is the own session's locked answer; under a token it is a token the manager refuses.
type State = "answers" | "locked" | "signed-out" | "fails" | "absent";
// An item a find's listing holds: a login unless `other`, in `vault`, titled `title`, at `urls`,
// with `user` as its user name.
type Stored = { vault: string; title: string; urls: string[]; user?: string; other?: true };
// `stored` is what the listings hold; `listing` "fails" fails each listing after it printed it.
type World = {
  item: Login;
  code: string;
  state: State;
  session: "live" | "ended";
  stored: Stored[];
  listing: "answers" | "fails";
};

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
// The password of every login a find's listing holds.
const LISTED_PASSWORD = secret("invented-listed-password");
const SECOND_SITE = "shop.example";
const LOOK_ALIKE = "notshop.test";
const VAULT = "Parcels"; // the vault a token is given
const OTHER_VAULT = "Private"; // one it is not
const STAMP = "2026-12-14T09:00:00Z";

const TOKEN_PRINTER = "print-token";
const SESSION_DIR = "/cache/contract-session";
const TOKEN_MARK = "[token]";

const SITE_PURPOSE: Purpose = { forwarder: "boxette" };
const MAIL_PURPOSE: Purpose = "mail";
const SHOP: Use = { sites: [SITE] };
const FIELDS: readonly Field[] = ["login", "password", "totp"];
// What a Proton Pass token's session logs with a read and with a find for SITE_PURPOSE: the user
// reads these in Proton's log, so they are pinned.
const READ_REASON = "amanati: sign in to Boxette";
const FIND_REASON = "amanati: find the login to sign in to Boxette";

// What the item holds, by the field that hands it out: a child prints the field's name, never a secret.
const UNKNOWN = "something else";
const known = (w: World): Record<string, Field> => ({ [w.item.login]: "login", [w.item.password]: "password", [w.code]: "totp" });

const OWN_ITEM: Login = { login: LOGIN, password: PASSWORD, site: SITE };
const world = (over: Partial<World> = {}): World => ({
  item: OWN_ITEM,
  code: CODE,
  state: "answers",
  session: "live",
  stored: [],
  listing: "answers",
  ...over,
});
const at = (title: string, urls: string[], over: Partial<Stored> = {}): Stored => ({ vault: VAULT, title, urls, ...over });
// The vaults a session's listing shows: a token is given one.
const vaultsOf = (mode: Mode): string[] => (mode === "token" ? [VAULT] : [VAULT, OTHER_VAULT]);
const inVault = (w: World, vault: string): [Stored, number][] =>
  w.stored.flatMap((s, i): [Stored, number][] => (s.vault === vault ? [[s, i]] : []));

// A run that went wrong where the manager answered, failing until a run heals it.
const failUntilHealed = `[ -f "$HEALED" ] || { echo "${DECOY}"; printf '%s\\n%s\\n' "${FAIL_FIRST}" "${FAIL_SECOND}" >&2; exit 1; }`;
const refuseWith = (stderr: string): string => `echo "${DECOY}"; echo "${stderr}" >&2; exit 1`;
// A listing that fails after it printed what it holds, passwords and all.
const spill = (stdout: string): string =>
  `echo '${stdout}'; echo "${DECOY}"; printf '%s\\n%s\\n' "${FAIL_FIRST}" "${FAIL_SECOND}" >&2; exit 1`;
const holds = (env: string, value: string): string => `[ "$${env}" = "${value}" ]`;
// Logs the call's argv, then the reason a Proton Pass token's session is given with it, in
// parentheses after "why:", then a mark when the call runs under the token (`under`, a shell test).
const PASS_REASON_ENV = "PROTON_PASS_AGENT_REASON";
const logged = (cli: string, under: string): string =>
  `M=""; ${under} && M=" ${TOKEN_MARK}"; W=""; [ -n "$${PASS_REASON_ENV}" ] && W=" (why: $${PASS_REASON_ENV})"; echo "${cli} $*$W$M" >> "$CALLS"`;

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
  refOf: (vault: string, title: string) => string; // a found login's reference
  scoped: boolean; // whether a token reads only the vaults it is given
  listsLogins: (call: string) => boolean; // a call that lists logins
  reveal: string | null; // the flag without which a listing names no login's address
  opensOne: (call: string) => boolean; // a call that opens one item by its id
};

const PASS_CLI = "pass-cli";
const PASS_TOKEN = secret("pst_contract_invented::key");
const PASS_TOKEN_ENV = "PROTON_PASS_PERSONAL_ACCESS_TOKEN";
const PASS_SESSION_ENV = "PROTON_PASS_SESSION_DIR";

const passShare = (vault: string): string => `share-${vault}`;
const passId = (i: number): string => `item-${i}`;

// An item of `pass-cli item list <vault> --output json` (seen 14-12-2026, pass-cli 2.8.1). With
// `--show-secrets` (`whole`) its title and addresses are in its `content`, beside its password;
// without, it names no address.
function passListed(s: Stored, i: number, whole: boolean): Record<string, unknown> {
  const head = { id: passId(i), share_id: passShare(s.vault), vault_id: `vault-${s.vault}` };
  const times = { create_time: STAMP, modify_time: STAMP, last_use_time: STAMP };
  if (!whole) {
    return { ...head, title: s.title, item_type: s.other ? "Note" : "Login", state: "Active", flags: [], ...times };
  }

  const login = {
    email: "",
    username: s.user ?? "",
    password: LISTED_PASSWORD,
    urls: s.urls,
    totp_uri: "",
    passkeys: [],
    autofill_urls: [],
  };
  return {
    ...head,
    state: "Active",
    flags: [],
    pinned: false,
    ...times,
    content: {
      title: s.title,
      note: s.other ? s.urls.join(" ") : "",
      item_uuid: `uuid-${i}`,
      custom_icon: null,
      platform_specific: null,
      extra_fields: [],
      content: s.other ? { Note: null } : { Login: login },
    },
  };
}

function passAnswers(mode: Mode, w: World): string {
  const item = passItem({
    email: w.item.login,
    password: w.item.password,
    urls: w.item.site ? [`https://www.${w.item.site}/sign-in`] : [],
  });
  const readable = vaultsOf(mode);
  const vaults = JSON.stringify({ vaults: readable.map((name) => ({ name, share_id: passShare(name), vault_id: `vault-${name}` })) });
  const listing = (vault: string, whole: boolean, logins: boolean): string =>
    JSON.stringify({ items: inVault(w, vault).flatMap(([s, i]) => (logins && s.other ? [] : [passListed(s, i, whole)])), folders: [] });
  // One branch for each vault the session reads, with and without the secrets (W), logins alone or not (L).
  const lists = readable.flatMap((vault) =>
    [true, false].flatMap((whole) =>
      [true, false].map(
        (logins) =>
          `"${vault}:${whole ? "w" : ""}:${logins ? "l" : ""}") ${w.listing === "fails" ? spill(listing(vault, true, false)) : `echo '${listing(vault, whole, logins)}'`} ;;`,
      ),
    ),
  );
  const views = readable.flatMap((vault) =>
    inVault(w, vault).flatMap(([s, i]) =>
      s.other ? [] : [`${passId(i)}) echo '${passItem({ username: s.user ?? "", password: LISTED_PASSWORD, urls: s.urls })}' ;;`],
    ),
  );
  // A token's session refuses `--show-secrets` ("not allowed with agent sessions", 14-12-2026; the
  // rest of the line is invented), and a vault the token is not given (invented words).
  return `case "$1 $2" in
  "vault list") echo '${vaults}' ;;
  "item totp") echo '{"totp":"${w.code}","totp_uri":"otpauth://totp/Store?secret=${SEED}"}' ;;
  "item list")
    W=""; L=""
    case " $* " in *" --show-secrets "*) W=w ;; esac
    case " $* " in *" --filter-type login "*) L=l ;; esac
    ${mode === "token" ? `[ -z "$W" ] || { ${refuseWith("Error: --show-secrets is not allowed with agent sessions")}; }` : ""}
    case "$3:$W:$L" in
      ${lists.join("\n      ")}
      *) ${refuseWith("Error: vault not found")} ;;
    esac ;;
  "item view")
    case "$3" in
      --share-id) case "$6" in
          ${views.join("\n          ")}
          *) ${refuseWith("Error: item not found")} ;;
        esac ;;
      *) echo '${item}' ;;
    esac ;;
esac`;
}

function passFake(mode: Mode, w: World): string {
  const log = logged(PASS_CLI, `{ ${holds(PASS_TOKEN_ENV, PASS_TOKEN)} || ${holds(PASS_SESSION_ENV, SESSION_DIR)}; }`);
  if (mode === "own") {
    const refusal: Partial<Record<State, string>> = {
      locked: refuseWith("Error: SessionLocked"),
      "signed-out": refuseWith("ERROR pass-cli/src/main.rs:360: Command is not logout there is no session"),
      fails: failUntilHealed,
    };
    return [log, refusal[w.state] ?? "", passAnswers(mode, w)].join("\n");
  }

  // A token's session reads only once `login` was given the token.
  return `${log}
${w.session === "live" ? ': > "$MARK"' : ""}
case "$1" in
  login) if [ "$${PASS_TOKEN_ENV}" = "${PASS_TOKEN}" ]; then : > "$MARK"; else ${refuseWith(`Error: Error in personal access token login flow $${PASS_TOKEN_ENV}`)}; fi ;;
  logout) ;;
  *) [ -f "$MARK" ] || { ${refuseWith("Error: Error listing vaults")}; }
     ${w.state === "fails" ? failUntilHealed : ""}
     ${passAnswers(mode, w)} ;;
esac`;
}

const OP_CLI = "op";
const OP_TOKEN = secret("ops_contract_invented");
const OP_TOKEN_ENV = "OP_SERVICE_ACCOUNT_TOKEN";

// An item of `op item list --format json` (seen 14-12-2026, op 2.42.0): no secret in it. One that
// is not a login is a Password item, which carries addresses too.
const opListed = (s: Stored, i: number): Record<string, unknown> => ({
  id: `op-item-${i}`,
  title: s.title,
  version: 1,
  vault: { id: `vault-${s.vault}`, name: s.vault },
  category: s.other ? "PASSWORD" : "LOGIN",
  last_edited_by: "INVENTEDEDITOR",
  created_at: STAMP,
  updated_at: STAMP,
  additional_information: s.user ?? "",
  ...(s.urls.length ? { urls: s.urls.map((href, n) => ({ primary: n === 0, href })) } : {}),
});

function opAnswers(mode: Mode, w: World): string {
  const item = JSON.stringify({
    urls: w.item.site ? [{ href: `https://www.${w.item.site}/sign-in` }] : [],
    fields: [
      { id: "username", purpose: "USERNAME", value: w.item.login },
      { id: "password", purpose: "PASSWORD", value: w.item.password },
    ],
  });
  const readable = vaultsOf(mode);
  const listing = (vaults: string[], logins: boolean): string =>
    JSON.stringify(vaults.flatMap((v) => inVault(w, v).flatMap(([s, i]) => (logins && s.other ? [] : [opListed(s, i)]))));
  const answer = (vaults: string[], logins: boolean): string =>
    w.listing === "fails" ? spill(listing(vaults, false)) : `echo '${listing(vaults, logins)}'`;
  // One branch for each vault named (V), the user's own session naming none too, logins alone or not (C).
  const lists = [...readable.map((v) => [v]), ...(mode === "own" ? [[]] : [])].flatMap((named) =>
    [true, false].map((logins) => `"${named.join("")}:${logins ? "l" : ""}") ${answer(named.length ? named : readable, logins)} ;;`),
  );
  // A service account names the vault of each item command where it reads several (1Password's
  // docs); the words of both refusals here are invented.
  const vaultNamed = mode === "token" ? `[ -n "$V" ] || { ${refuseWith("[ERROR] a vault must be named with --vault")}; }` : "";
  // The item whole carries its login and password; its code is asked for by type (--otp). A
  // field asked for by its label (`op read`) answers nothing the item holds.
  return `case "$1" in
  vault) echo '${JSON.stringify(readable.map((name) => ({ id: `vault-${name}`, name, content_version: 1 })))}' ;;
  item) case "$2" in
      list)
        V=""; P=""; for x in "$@"; do [ "$P" = "--vault" ] && V="$x"; P="$x"; done
        C=""; case " $* " in *" --categories Login "*) C=l ;; esac
        ${vaultNamed}
        case "$V:$C" in
          ${lists.join("\n          ")}
          *) ${refuseWith("[ERROR] the vault is not one this account reads")} ;;
        esac ;;
      *) case "$*" in *--otp*) echo '${w.code}' ;; *) echo '${item}' ;; esac ;;
    esac ;;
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
  const log = logged(OP_CLI, holds(OP_TOKEN_ENV, OP_TOKEN));
  const refusal: Partial<Record<State, string>> =
    mode === "own" ? { locked: refuseWith("[ERROR] the 1Password app is locked"), "signed-out": refuseWith(OP_SIGNED_OUT) } : {};
  const token = mode === "token" ? `[ "$${OP_TOKEN_ENV}" = "${OP_TOKEN}" ] || { ${refuseWith(OP_REFUSED)}; }` : "";
  return [log, token, refusal[w.state] ?? "", w.state === "fails" ? failUntilHealed : "", opAnswers(mode, w)].join("\n");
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

// A stored item as `bw list items` prints it: one that is not a login is a note whose text holds
// its addresses. Bitwarden has no vaults: a session opens every item.
const bwStored = (s: Stored, i: number): Record<string, unknown> => {
  const id = `0a1b2c3d-0000-4000-8000-1000000000${String(i).padStart(2, "0")}`;
  return s.other
    ? { ...bwEntry(id, s.title, BW_NOTE_TYPE), notes: s.urls.join(" ") }
    : bwEntry(id, s.title, BW_LOGIN_TYPE, {
        uris: s.urls.map((uri) => ({ match: null, uri })),
        username: s.user ?? null,
        password: LISTED_PASSWORD,
        totp: null,
      });
};

function bwAnswers(w: World): string {
  const uris = w.item.site ? [{ uri: `https://www.${w.item.site}/sign-in` }] : [];
  // The search is a substring match over every item: beside the login it prints a login of a longer
  // title and a note of the same one. The item holds its code's seed, never a code.
  const found = JSON.stringify([
    bwEntry("0a1b2c3d-0000-4000-8000-000000000002", `${BW_TITLE} two`, BW_LOGIN_TYPE, { uris, username: DECOY, password: DECOY }),
    bwEntry(BW_ITEM_ID, BW_TITLE, BW_LOGIN_TYPE, { uris, username: w.item.login, password: w.item.password, totp: SEED }),
    bwEntry("0a1b2c3d-0000-4000-8000-000000000003", BW_TITLE, BW_NOTE_TYPE),
  ]);
  // Any other search is the same substring match over the stored items, each printed whole.
  const stored = w.stored.map((s, i) => JSON.stringify(bwStored(s, i)));
  const search =
    w.listing === "fails"
      ? spill(`[${stored.join(",")}]`)
      : `S="$4"; O=""
    ${stored.map((j) => `case '${j}' in *"$S"*) O="$O,"'${j}' ;; esac`).join("\n    ")}
    echo "[\${O#,}]"`;
  return `case "$1 $2" in
  "status ") echo '${bwStatus("unlocked")}' ;;
  "list items") if [ "$3 $4" = "--search ${BW_TITLE}" ]; then echo '${found}'; else
    ${search}
  fi ;;
  "get totp") if [ "$3" = "${BW_ITEM_ID}" ]; then echo '${w.code}'; else echo "Not found." >&2; exit 1; fi ;;
  "get item") echo "More than one result was found. Try getting a specific object by \`id\` instead." >&2; exit 1 ;;
esac`;
}

function bwFake(mode: Mode, w: World): string {
  const log = logged(BW_CLI, holds(BW_SESSION_ENV, BW_SESSION));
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
    refOf: (vault, title) => `${vault}/${title}`,
    scoped: true,
    listsLogins: (call) => call.startsWith(`${PASS_CLI} item list `),
    reveal: "--show-secrets",
    opensOne: (call) => call.startsWith(`${PASS_CLI} item view --share-id `),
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
    refOf: (vault, title) => `op://${vault}/${title}`,
    scoped: true,
    listsLogins: (call) => call.startsWith(`${OP_CLI} item list `),
    reveal: null,
    opensOne: () => false,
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
    refOf: (_vault, title) => title,
    scoped: false,
    listsLogins: (call) => call.startsWith(`${BW_CLI} list items `),
    reveal: null,
    opensOne: () => false,
  },
};

// --- the one way into the code: a sealed child run, PATH holding only the fakes ------------------

const HEAL = "heal";
// What follows a reference a find says is shared.
const SHARED = " (shared)";
const HEALED_LINE = "-- healed";
type Step = Field | typeof HEAL;
type Act = { read: Use; steps: readonly Step[] } | { health: true } | { mailbox: string } | { find: readonly string[] };
// `found` is what a find returned: references, which hold no secret, each marked where it is shared.
type Outcome = { step: string; handed?: Field | typeof UNKNOWN | null; refused?: string; found?: string[] };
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
        : "find" in act
          ? `const { findLogins } = await import(${JSON.stringify(join(SCRIPTS, "managers/secrets.ts"))});
await step("find", async () =>
  (await findLogins(secrets, ${JSON.stringify(act.find)}, ${JSON.stringify(SITE_PURPOSE)})).map((l) => l.ref + (l.shared ? "${SHARED}" : "")));`
          : `await step("mailbox", () => ensureMailboxes(secrets, [{ user: ${JSON.stringify(act.mailbox)}, password: ${JSON.stringify(adapter.ref)} }]));`;

  const script = `import { appendFileSync, writeFileSync } from "node:fs";
import { credentialSource, ensureMailboxes, ensureSignedIn, readSecret } from ${JSON.stringify(join(SCRIPTS, "managers/secrets.ts"))};
const secrets = ${JSON.stringify(secrets)};
const known = ${JSON.stringify(known(w))};
async function step(name, act) {
  try {
    const value = await act();
    console.log(JSON.stringify(Array.isArray(value) ? { step: name, found: value } : { step: name, handed: value === undefined ? null : (known[value] ?? "${UNKNOWN}") }));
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
const find = (manager: Manager, mode: Mode, w: World, sites: readonly string[] = [SITE]): Promise<Run> =>
  call(manager, mode, w, { find: sites });

// --- reading the log -------------------------------------------------------------------------------

const WHY = / \(why: ([^)]*)\)$/;
const bare = (c: string): string => c.replace(` ${TOKEN_MARK}`, "").replace(WHY, "");
const reasonOf = (c: string): string | null => WHY.exec(c.replace(` ${TOKEN_MARK}`, ""))?.[1] ?? null;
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

// D19: a token that reads only the vaults it is given reads every login only once setup has moved
// each into its vault, which takes the user's own vaults and the reference a login takes there.
test("a manager moves logins where its token reads only its vaults, and then lists the user's own vaults and says each login's reference there", () => {
  const store = (m: Manager, vault: string): string => ADAPTERS[m].refOf(vault, "Store");
  const unmet = MANAGERS.filter((m) => {
    const { moveLogins, ownVaults, refIn } = PROVIDERS[m];
    if (!ADAPTERS[m].scoped) {
      return moveLogins !== undefined;
    }

    return !(
      moveLogins &&
      ownVaults &&
      refIn?.(store(m, OTHER_VAULT), VAULT) === store(m, VAULT) &&
      refIn(store(m, VAULT), VAULT) === store(m, VAULT)
    );
  });
  expect(unmet).toEqual([]);
});

// First contact with no manager's CLI installed takes the manager whose app is, and installs its CLI.
test("each manager names its app: a bundle in the Applications folder on macOS, a binary on PATH on Linux", () => {
  const unnamed = MANAGERS.filter((m) => {
    const app = PROVIDERS[m].app as { darwin?: unknown; linux?: unknown } | undefined;
    return !(
      typeof app?.darwin === "string" &&
      /^[^/]+\.app$/.test(app.darwin) &&
      typeof app.linux === "string" &&
      /^[\w-]+$/.test(app.linux)
    );
  });
  expect(unnamed).toEqual([]);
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

  // --- finding the logins at a site ----------------------------------------------------------------

  const ref = (title: string): string => a.refOf(VAULT, title);
  const finds = async (stored: Stored[], found: string[], sites?: readonly string[]): Promise<void> => {
    expect((await find(manager, mode, world({ stored }), sites)).outcomes).toEqual([{ step: "find", found }]);
  };

  it("a find gives a login whose address is at the site, as its reference", async () => {
    await finds([at("Store", ["https://shop.test/sign-in"])], [ref("Store")]);
  });

  it("a find gives a login at a host under the site, and one whose address has no scheme", async () => {
    await finds(
      [at("Store profile", ["https://profile1.shop.test/account"]), at("Store bare", [SITE])],
      [ref("Store bare"), ref("Store profile")],
    );
  });

  it("a find gives no login at another site, nor one at a look-alike of the site", async () => {
    await finds(
      [at("Elsewhere", ["https://elsewhere.test/sign-in"]), at("Look-alike", [`https://${LOOK_ALIKE}`]), at("Store", [`https://${SITE}`])],
      [ref("Store")],
    );
  });

  it("a find gives no item that is not a login, nor a login that names the site only in its user name", async () => {
    await finds(
      [
        at("Store note", [`https://${SITE}`], { other: true }),
        at("Store user", [], { user: `me@${SITE}` }),
        at("Store", [`https://${SITE}`]),
      ],
      [ref("Store")],
    );
  });

  it("a find gives each login at the sites once, however many of its addresses are, in order", async () => {
    await finds(
      [
        at("Store two", ["https://profile1.shop.test"]),
        at("Store", ["https://shop.test/sign-in", "https://www.shop.test", `https://${SECOND_SITE}/login`]),
      ],
      [ref("Store"), ref("Store two")],
      [SITE, SECOND_SITE],
    );
  });

  it("a find with no login at the site gives an empty list, not an error", async () => {
    await finds([at("Elsewhere", ["https://elsewhere.test/sign-in"])], []);
  });

  it("a listing that fails is said by the first line of its stderr, quoting nothing it printed", async () => {
    const r = await find(manager, mode, world({ stored: [at("Store", [`https://${SITE}`])], listing: "fails" }));
    const message = refusal(r.outcomes[0]);
    expect(message).toContain(FAIL_FIRST);
    expect(message).not.toContain(FAIL_SECOND);
    expect(message).not.toContain(DECOY);
    expect(message).not.toContain(LISTED_PASSWORD);
  });
});

// Where a reference is a vault and a title, two logins of a vault may carry one title, and the
// reference then names neither. Bitwarden's search sees one site at a time, so its read refuses them.
describe.each(CASES.filter(([manager]) => manager !== "bitwarden"))("%s, %s session", (manager, mode) => {
  const a = ADAPTERS[manager];
  const it = (title: string, fn: () => Promise<void>) => contract(manager, mode, title)(title, fn);
  const store = at("Store", [`https://${SITE}`]);

  it("a find says so of a login whose title another login of its vault carries, whatever its site or case, and gives it once", async () => {
    for (const twin of [store, at("Store", ["https://elsewhere.test"]), at("store", [])]) {
      const r = await find(manager, mode, world({ stored: [store, twin, at("Another", [`https://${SITE}`])] }));
      expect(r.outcomes).toEqual([{ step: "find", found: [a.refOf(VAULT, "Another"), `${a.refOf(VAULT, "Store")}${SHARED}`] }]);
    }
  });

  it("a find says nothing of two logins of one title at another site", async () => {
    const elsewhere = at("Elsewhere", ["https://elsewhere.test"]);
    const r = await find(manager, mode, world({ stored: [store, elsewhere, elsewhere] }));
    expect(r.outcomes).toEqual([{ step: "find", found: [a.refOf(VAULT, "Store")] }]);
  });
});

// Bitwarden's search sees one site, where its find can tell two of one title; its titles are held to their case.
describe.each(["own", "token"] as const)("bitwarden, %s session", (mode) => {
  const it = (title: string, fn: () => Promise<void>) => contract("bitwarden", mode, title)(title, fn);

  it("a find says so of a title two logins at the site carry", async () => {
    const stored = ["Sign in", "Sign in", "sign in"].map((title) => at(title, [`https://${SITE}`]));
    const r = await find("bitwarden", mode, world({ stored }));
    expect(r.outcomes).toEqual([{ step: "find", found: ["sign in", `Sign in${SHARED}`] }]);
  });
});

// `op` takes a title from an item of any kind, and refuses one that two carry.
describe.each(["own", "token"] as const)("1password, %s session", (mode) => {
  const it = (title: string, fn: () => Promise<void>) => contract("1password", mode, title)(title, fn);

  it("a find says so of a login whose title an item of another kind carries, and never gives that item", async () => {
    const stored = [at("Store", [`https://${SITE}`]), at("store", [`https://${SITE}`], { other: true })];
    const r = await find("1password", mode, world({ stored }));
    expect(r.outcomes).toEqual([{ step: "find", found: [`${ADAPTERS["1password"].refOf(VAULT, "Store")}${SHARED}`] }]);
  });
});

// A login at the site in the vault a token is given, and one in a vault it is not.
const TWO_VAULTS: Stored[] = [at("Store", [`https://${SITE}/sign-in`]), at("Old store", [`https://www.${SITE}`], { vault: OTHER_VAULT })];
const inOrder = (refs: string[]): string[] => [...refs].sort((x, y) => x.localeCompare(y));

describe.each(CASES.filter(([, mode]) => mode === "own"))("%s, %s session", (manager, mode) => {
  const a = ADAPTERS[manager];
  const it = (title: string, fn: () => Promise<void>) => contract(manager, mode, title)(title, fn);

  for (const state of ["locked", "signed-out"] as const) {
    for (const [what, run] of [
      ["a read", (w: World) => read(manager, mode, w, ["password"])],
      ["the health check", (w: World) => health(manager, mode, w)],
      ["a find", (w: World) => find(manager, mode, { ...w, stored: TWO_VAULTS })],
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

  it("one title in two vaults is two logins, neither of them shared; with no vaults it is one, shared", async () => {
    const both = [at("Store", [`https://${SITE}`]), at("Store", [`https://${SITE}`], { vault: OTHER_VAULT })];
    const r = await find(manager, mode, world({ stored: both }));
    const refs = a.scoped ? [VAULT, OTHER_VAULT].map((v) => a.refOf(v, "Store")) : [`${a.refOf(VAULT, "Store")}${SHARED}`];
    expect(r.outcomes).toEqual([{ step: "find", found: inOrder(refs) }]);
  });

  it("a find reads every vault, each in one listing that names the logins' addresses, and opens no login by itself", async () => {
    const r = await find(manager, mode, world({ stored: TWO_VAULTS }));
    expect(r.outcomes).toEqual([{ step: "find", found: inOrder([a.refOf(VAULT, "Store"), a.refOf(OTHER_VAULT, "Old store")]) }]);
    const calls = managerCalls(a, r.calls).map(bare);
    expect(calls.filter(a.opensOne)).toEqual([]);
    const listings = calls.filter(a.listsLogins);
    expect(listings.length).toBeGreaterThan(0);
    expect(listings.filter((c) => a.reveal !== null && !c.includes(a.reveal))).toEqual([]);
  });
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

  it("a find runs each call under the token and reads only the vaults it is given, asking no listing for secrets", async () => {
    const r = await find(manager, mode, ended({ stored: TWO_VAULTS }));
    const all = inOrder([a.refOf(VAULT, "Store"), a.refOf(OTHER_VAULT, "Old store")]);
    expect(r.outcomes).toEqual([{ step: "find", found: a.scoped ? [a.refOf(VAULT, "Store")] : all }]);
    const calls = managerCalls(a, r.calls);
    expect(calls.filter((c) => !c.endsWith(TOKEN_MARK))).toEqual([]);
    expect(calls.filter((c) => c.includes(OTHER_VAULT))).toEqual([]);
    expect(calls.filter((c) => a.reveal !== null && c.includes(a.reveal))).toEqual([]);
  });

  it("where a listing names no address without its secrets, a find opens each login the token reads, with the find's reason", async () => {
    const r = await find(manager, mode, ended({ stored: TWO_VAULTS }));
    expect(r.outcomes[0]?.found).toBeArray();
    const opened = managerCalls(a, r.calls).filter((c) => a.opensOne(bare(c)));
    expect(opened).toHaveLength(a.reveal === null ? 0 : TWO_VAULTS.filter((s) => s.vault === VAULT).length);
    expect(opened.map(reasonOf)).toEqual(opened.map(() => FIND_REASON));
    expect(r.calls.map(reasonOf)).not.toContain(READ_REASON);
  });

  it("a token the manager refuses stops a find before any listing, said with what to do, quoting neither the token nor stdout", async () => {
    const r = await find(manager, mode, ended({ state: "locked", stored: TWO_VAULTS }));
    const message = refusal(r.outcomes[0]);
    expect(message).toContain(a.tokenFix);
    expect(message).not.toContain(a.refused);
    expect(message).not.toContain(DECOY);
    expect(managerCalls(a, r.calls).map(bare).filter(a.listsLogins)).toEqual([]);
  });
});
