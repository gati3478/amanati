// The machine setup.ts's tests run on: a stand-in Proton Pass that keeps an own session and a
// token's session apart, a stand-in Keychain, himalaya, openssl, Boxette and an autoconfig server;
// and the interview with its answers scripted in place of a terminal.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette } from "./fake-boxette.ts";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

export const PASSWORD = secret("invented-password");
export const TYPED = secret("typed-app-password");
export const TOKEN = secret("pst_invented::first");
export const RENEWED = secret("pst_invented::second");
export const EXPIRES = "2027-11-25";

// A login of every site asked about, as an item that exists; a mailbox's carries its login.
export const ITEM = passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge", "https://www.amazon.com"] });
export const mailItem = (...logins: string[]): string => passItem({ email: logins[0], username: logins[1], password: PASSWORD });

// Proton Pass. With PROTON_PASS_SESSION_DIR it is the token's session: signed in only by `login`
// with the token the last `agent create` or `renew` gave, reading only the vault it was made on.
// Without, the user's own: locked while $STATE/locked exists. Every call is logged with its session.
// An item read whole is the login setup stored last, else the one a test put there, else ITEM.
export const PASS_CLI = `echo "pass-cli $* [\${PROTON_PASS_SESSION_DIR:+token}]" >> "$CALLS"
S="$STATE"
item() {
  if [ -f "$S/stored-login" ]; then printf '{"item":{"content":{"content":{"Login":%s}}}}\\n' "$(/bin/cat "$S/stored-login")"
  elif [ -f "$S/item" ]; then /bin/cat "$S/item"
  else echo '${ITEM}'; fi
}
if [ -n "$PROTON_PASS_SESSION_DIR" ]; then
  case "$1" in
    logout) /bin/rm -f "$S/session"; exit 0;;
    login) if [ -f "$S/token" ] && [ "$PROTON_PASS_PERSONAL_ACCESS_TOKEN" = "$(/bin/cat "$S/token")" ]; then : > "$S/session"; exit 0; fi
           echo "Error: Error in personal access token login flow" >&2; exit 1;;
  esac
  [ -f "$S/session" ] || { echo "Error: Error listing vaults" >&2; exit 1; }
  case "$*" in
    "vault list"*) printf '{"vaults":[{"name":"%s"}]}\\n' "$(/bin/cat "$S/token-vault")";;
    "item list"*) if [ -f "$S/titles" ]; then /bin/cat "$S/titles"; else echo '{"items":[{"title":"Boxette"},{"title":"Mail"},{"title":"Amazon"}]}'; fi;;
    *"--item-title Missing"*) echo "Error: no such item" >&2; exit 1;;
    "item view"*) item;;
    *) exit 1;;
  esac
  exit 0
fi
[ -f "$S/locked" ] && { echo "Error: SessionLocked" >&2; exit 1; }
case "$*" in "item view"*) item; exit 0;; esac
case "$1 $2" in
  "vault list") list=""; [ -f "$S/vaults" ] && while read -r v; do list="$list\${list:+,}{\\"name\\":\\"$v\\"}"; done < "$S/vaults"; echo "{\\"vaults\\":[$list]}";;
  "vault create") echo "$4" >> "$S/vaults";;
  "agent list") [ -f "$S/agents" ] && /bin/cat "$S/agents"; exit 0;;
  "agent create") echo "${TOKEN}" > "$S/token"; echo "$7" > "$S/token-vault"; echo "- [id1]: $3 (expires: ${EXPIRES})" > "$S/agents"; echo '{"token":"PROTON_PASS_PERSONAL_ACCESS_TOKEN=${TOKEN}"}';;
  "agent renew") echo "${RENEWED}" > "$S/token"; echo "PROTON_PASS_PERSONAL_ACCESS_TOKEN=${RENEWED}";;
  "item create") /bin/cat > "$S/stored-login";;
  *) exit 1;;
esac`;
// The Keychain: \`security -i\` takes its command on standard input and keeps what follows -w.
export const SECURITY = `echo "security $*" >> "$CALLS"
case "$1" in
  -i) read -r line; t="\${line##*-w \\"}"; echo "\${t%\\"}" > "$STATE/keychain"; echo "\${line%% -w *}" >> "$CALLS";;
  find-generic-password) [ -f "$STATE/keychain" ] || { echo "The specified item could not be found in the keychain." >&2; exit 44; }; /bin/cat "$STATE/keychain";;
esac`;
// libsecret's secret-tool, Linux's keyring: \`store\` keeps every byte of its standard input.
export const SECRET_TOOL = `echo "secret-tool $*" >> "$CALLS"
case "$1" in
  store) /bin/cat > "$STATE/keychain";;
  lookup) [ -f "$STATE/keychain" ] || exit 1; /bin/cat "$STATE/keychain";;
esac`;
// op under a service account: it answers only with the token in its environment.
export const OP = `echo "op $* [\${OP_SERVICE_ACCOUNT_TOKEN:+token}]" >> "$CALLS"
[ "$OP_SERVICE_ACCOUNT_TOKEN" = "${TOKEN}" ] || { echo "[ERROR] not signed in" >&2; exit 1; }
echo '[{"name":"Parcels"}]'`;
// himalaya: an account's folders from $STATE/folders-<account>.json, one envelope from any folder.
export const HIMALAYA = `echo "himalaya $*" >> "$CALLS"
a=""; prev=""; for x in "$@"; do if [ "$prev" = "-a" ]; then a="$x"; fi; prev="$x"; done
case "$*" in
  *"imap list --all"*) [ -f "$STATE/folders-$a.json" ] || { echo "Error: authentication failed" >&2; exit 1; }; /bin/cat "$STATE/folders-$a.json";;
  *"envelope list"*) echo '{"envelopes":[{"id":"1"}]}';;
esac`;
export const OPENSSL = `case "$1" in s_client) [ -f "$STATE/no-bridge" ] && exit 1; echo "CONNECTED"; echo "-----BEGIN CERTIFICATE-----"; echo "aW52ZW50ZWQ="; echo "-----END CERTIFICATE-----";; x509) /bin/cat | while read -r l; do case "$l" in -----*|aW52*) echo "$l";; esac; done;; esac`;

export const AUTOCONFIG = `<clientConfig version="1.1"><emailProvider id="provider.test">
<incomingServer type="imap"><hostname>imap.provider.test</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
</emailProvider></clientConfig>`;
export const folders = (...listed: [string, ...string[]][]): string =>
  JSON.stringify({ mailboxes: listed.map(([name, ...attributes]) => ({ name, delimiter: "/", attributes })) });
export const ALL_MAIL = folders(["INBOX"], ["Everything", "\\All"], ["Bin", "\\Trash"]);

const stops: (() => void)[] = [];
// For a test file's afterEach: every stand-in server a world started is stopped.
export const stopWorlds = (): void => stops.splice(0).forEach((stop) => stop());

// `parcels`: what the stand-in Boxette lists, a test's to fill.
export type World = {
  dir: string;
  state: string;
  profile: string;
  env: Record<string, string>;
  boxetteUrl: string;
  boxette: ReturnType<typeof startFakeBoxette>;
  parcels: Record<string, unknown>[];
};

// A machine with every stand-in installed and nothing made yet.
export function world(bins: Record<string, string | null> = {}): World {
  const parcels: Record<string, unknown>[] = [];
  const boxette = startFakeBoxette({ token: "t", roomCode: "BX5555", parcels });
  const autoconfig = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => (new URL(req.url).pathname === "/provider.test" ? new Response(AUTOCONFIG) : new Response(AUTOCONFIG, { status: 404 })),
  });
  stops.push(boxette.stop, () => autoconfig.stop(true));
  const dir = tempDir();
  const state = join(dir, "state");
  mkdirSync(state);
  for (const [name, body] of Object.entries({ "pass-cli": PASS_CLI, security: SECURITY, himalaya: HIMALAYA, openssl: OPENSSL, ...bins })) {
    if (body !== null) {
      fakeBin(dir, name, body);
    }
  }

  const profile = join(dir, "config", "profile.toml");
  const env = {
    PATH: dir,
    HOME: dir,
    AMANATI_PROFILE: profile,
    STATE: state,
    CALLS: join(dir, "calls"),
    AMANATI_AUTOCONFIG_URL: `http://127.0.0.1:${autoconfig.port}`,
  };
  return { dir, state, profile, env, boxetteUrl: boxette.url, boxette, parcels };
}

export const put = (w: World, name: string, text: string): void => writeFileSync(join(w.state, name), text);
export const calls = (w: World): string[] => (existsSync(w.env.CALLS) ? readFileSync(w.env.CALLS, "utf8").trim().split("\n") : []);
export const written = (w: World): Record<string, unknown> => Bun.TOML.parse(readFileSync(w.profile, "utf8")) as Record<string, unknown>;

// The forwarders asked about: none, or Boxette answering at the stand-in, with its room code
// asked, read from the account, or left out.
export const registry = (w: World, roomCode?: "asked" | "read" | "none"): string =>
  roomCode
    ? `{ boxette: { ...BOXETTE_TABLE, roomCode: ${JSON.stringify(roomCode)}, defaults: { ...BOXETTE_TABLE.defaults, api: ${JSON.stringify(w.boxetteUrl)} } } }`
    : "{}";

// The interview with `answers` given in order (an empty one is Enter) and `typed` as the passwords.
// The output is what was said, each question as the terminal puts it after "? " (its last line
// the prompt, with what Enter gives in brackets), each password prompt after "?* ", then how many
// answers were left.
export async function interview(
  w: World,
  answers: string[],
  o: { typed?: string[]; forwarders?: string; vault?: string; argv?: string[] } = {},
) {
  // With `argv`, the whole run as the command makes it; else the interview alone.
  const call = o.argv
    ? `console.log("doctor exited " + (await setup(io, ${JSON.stringify(o.argv)}, process.env, {})));`
    : `await interview(io, process.env, ${JSON.stringify(o.vault ?? "Parcels")}, ${o.forwarders ?? "{}"}); console.log("left: " + answers.length);`;
  const script = `import { interview, setup } from ${JSON.stringify(join(SCRIPTS, "setup.ts"))};
import { BOXETTE_TABLE } from ${JSON.stringify(join(SCRIPTS, "boxette-profile.ts"))};
import { asking } from ${JSON.stringify(join(SCRIPTS, "setup-io.ts"))};
const answers = ${JSON.stringify(answers)};
const typed = ${JSON.stringify(o.typed ?? [])};
const io = {
  ...asking(async (prompt) => { console.log("? " + prompt.trim()); if (!answers.length) { throw new Error("no answer left for: " + prompt.trim()); } return answers.shift(); }, (line) => console.log(line)),
  secret: async (q) => { console.log("?* " + q); return typed.shift(); },
  passwords: true,
};
try { ${call} }
catch (e) { console.error(e.constructor.name + ": " + e.message); process.exit(1); }`;
  const r = await runScript("-e", [script], w.env);
  // `asked`: each question's first line; `prompts`: each whole, down to its prompt.
  const prompts = [...r.out.matchAll(/^\? ([\s\S]*?^(?:\[[^\]\n]*\] )?>)$/gm)].map((m) => m[1]);
  return {
    ...r,
    lines: r.out.trim().split("\n"),
    asked: r.out.split("\n").filter((l) => l.startsWith("? ") || l.startsWith("?* ")),
    prompts,
  };
}

// A named command as the command line makes it (`argv` after "setup.ts"), with no terminal.
export async function named(w: World, argv: string[], forwarders = "{}") {
  const script = `import { named } from ${JSON.stringify(join(SCRIPTS, "setup.ts"))};
import { BOXETTE_TABLE } from ${JSON.stringify(join(SCRIPTS, "boxette-profile.ts"))};
process.exit(await named(${JSON.stringify(argv)}, process.env, ${forwarders}));`;
  const r = await runScript("-e", [script], w.env);
  return { ...r, lines: r.out.trimEnd().split("\n") };
}
