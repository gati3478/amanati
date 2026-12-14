// The machine setup.ts's tests run on: a stand-in Proton Pass that keeps an own session and a
// token's session apart, a stand-in Keychain, himalaya, openssl, Boxette and an autoconfig server.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FakeState, startFakeBoxette } from "./fake-boxette.ts";
import { fakeBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

export const PASSWORD = secret("invented-password");
export const TOKEN = secret("pst_invented::first");
export const RENEWED = secret("pst_invented::second");
export const EXPIRES = "2027-11-25";

// A login of every site asked about, as an item that exists; a mailbox's carries its login.
export const ITEM = passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge", "https://www.amazon.com"] });
export const mailItem = (...logins: string[]): string => passItem({ email: logins[0], username: logins[1], password: PASSWORD });

// The logins a token's vault holds unless a test says otherwise, by the id a listing gives each:
// Boxette's and Amazon's each at its own site, the mailbox's at none.
const AT_SITE: Record<string, string> = {
  boxette: passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge"] }),
  amazon: passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://www.amazon.com"] }),
  mail: mailItem("test@example.test"),
};
const TOKEN_LISTING = JSON.stringify({
  items: ["Amazon", "Boxette", "Mail"].map((title) => ({ id: title.toLowerCase(), share_id: "share", title })),
});

// Proton Pass. With PROTON_PASS_SESSION_DIR it is the token's session: signed in only by `login`
// with the token the last `agent create` or `renew` gave, reading only the vaults $STATE/token-vault
// names, a line each: the one it was made on. A listing of another's logins is refused in pass-cli's
// own words (seen 13-12-2026, pass-cli 2.8.1); its listing names no address, so a login is opened
// by its id, $STATE/view-<id> else AT_SITE's.
// Without, the user's own: locked while $STATE/locked exists; a vault's listing, addresses and all,
// is $STATE/list-<vault>, its titles alone $STATE/bare-<vault> (\`stored\`); a login titled T is
// moved unless $STATE/unmoved-T exists. Every call is logged with its session.
// An item read whole by its title is the one a test put there, else ITEM.
export const PASS_CLI = `echo "pass-cli $* [\${PROTON_PASS_SESSION_DIR:+token}]" >> "$CALLS"
S="$STATE"
item() {
  if [ -f "$S/item" ]; then /bin/cat "$S/item"
  else echo '${ITEM}'; fi
}
byId() {
  all="$*"; id="\${all##*--item-id }"; id="\${id%% *}"
  if [ -f "$S/view-$id" ]; then /bin/cat "$S/view-$id"; return; fi
  case "$id" in
${Object.entries(AT_SITE)
  .map(([id, view]) => `    ${id}) echo '${view}';;`)
  .join("\n")}
    *) echo "Error: No item found" >&2; exit 1;;
  esac
}
if [ -n "$PROTON_PASS_SESSION_DIR" ]; then
  case "$1" in
    logout) /bin/rm -f "$S/session"; exit 0;;
    login) if [ -f "$S/token" ] && [ "$PROTON_PASS_PERSONAL_ACCESS_TOKEN" = "$(/bin/cat "$S/token")" ]; then : > "$S/session"; exit 0; fi
           echo "Error: Error in personal access token login flow" >&2; exit 1;;
  esac
  [ -f "$S/session" ] || { echo "Error: Error listing vaults" >&2; exit 1; }
  case "$*" in
    "vault list"*) list=""; while read -r v || [ -n "$v" ]; do list="$list\${list:+,}{\\"name\\":\\"$v\\"}"; done < "$S/token-vault"; echo "{\\"vaults\\":[$list]}";;
    "item list"*) reads=""; while read -r v || [ -n "$v" ]; do [ "$v" = "$3" ] && reads=y; done < "$S/token-vault"
                  [ -n "$reads" ] || { echo "Error: Error finding vault" >&2; exit 1; }
                  if [ -f "$S/titles" ]; then /bin/cat "$S/titles"; else echo '${TOKEN_LISTING}'; fi;;
    *"--item-title Missing"*) echo "Error: No item found with title" >&2; exit 1;;
    "item view"*"--item-id "*) byId "$@";;
    "item view"*) item;;
    *) exit 1;;
  esac
  exit 0
fi
[ -f "$S/locked" ] && { echo "Error: SessionLocked" >&2; exit 1; }
case "$*" in
  "item view"*) item; exit 0;;
  "item list"*"--show-secrets"*) if [ -f "$S/list-$3" ]; then /bin/cat "$S/list-$3"; else echo '{"items":[]}'; fi; exit 0;;
  "item list"*) if [ -f "$S/bare-$3" ]; then /bin/cat "$S/bare-$3"; else echo '{"items":[]}'; fi; exit 0;;
  "item move"*) all="$*"; t="\${all##*--item-title }"; t="\${t%% --to-vault-name*}"
                [ -f "$S/unmoved-$t" ] && { echo "Error: Error moving item" >&2; exit 1; }; exit 0;;
esac
case "$1 $2" in
  "vault list") list=""; [ -f "$S/vaults" ] && while read -r v; do list="$list\${list:+,}{\\"name\\":\\"$v\\"}"; done < "$S/vaults"; echo "{\\"vaults\\":[$list]}";;
  "vault create") echo "$4" >> "$S/vaults";;
  "agent list") [ -f "$S/agents" ] && /bin/cat "$S/agents"; exit 0;;
  "agent create") echo "${TOKEN}" > "$S/token"; echo "$7" > "$S/token-vault"; echo "- [id1]: $3 (expires: ${EXPIRES})" > "$S/agents"; echo '{"token":"PROTON_PASS_PERSONAL_ACCESS_TOKEN=${TOKEN}"}';;
  "agent renew") echo "${RENEWED}" > "$S/token"; echo "PROTON_PASS_PERSONAL_ACCESS_TOKEN=${RENEWED}";;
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
// bw under a session of the scripts' own: unlocked only with it in its environment.
export const BW = `echo "bw $* [\${BW_SESSION:+session}]" >> "$CALLS"
[ "$1" = status ] || exit 1
if [ "$BW_SESSION" = "${TOKEN}" ]; then echo '{"serverUrl":"https://vault.test","status":"unlocked"}'; else echo '{"serverUrl":"https://vault.test","status":"locked"}'; fi`;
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
// A provider whose IMAP takes OAuth alone, as Outlook.com publishes it.
const OAUTH_ONLY = `<clientConfig version="1.1"><emailProvider id="oauth.test">
<incomingServer type="imap"><hostname>imap.oauth.test</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username><authentication>OAuth2</authentication></incomingServer>
</emailProvider></clientConfig>`;
const PUBLISHED: Record<string, string> = { "/provider.test": AUTOCONFIG, "/oauth.test": OAUTH_ONLY };
export const folders = (...listed: [string, ...string[]][]): string =>
  JSON.stringify({ mailboxes: listed.map(([name, ...attributes]) => ({ name, delimiter: "/", attributes })) });
export const ALL_MAIL = folders(["INBOX"], ["Everything", "\\All"], ["Bin", "\\Trash"]);

const stops: (() => void)[] = [];
// For a test file's afterEach: every stand-in server a world started is stopped.
export const stopWorlds = (): void => stops.splice(0).forEach((stop) => stop());

// `parcels`: what the stand-in Boxette lists, a test's to fill. `account`: the stand-in's whole
// state, for what else a test changes of it (its pick-up office).
export type World = {
  dir: string;
  state: string;
  profile: string;
  env: Record<string, string>;
  boxetteUrl: string;
  boxette: ReturnType<typeof startFakeBoxette>;
  parcels: Record<string, unknown>[];
  account: FakeState;
};

// A machine with every stand-in installed and nothing made yet.
export function world(bins: Record<string, string | null> = {}): World {
  const parcels: Record<string, unknown>[] = [];
  const account: FakeState = { token: "t", roomCode: "BX5555", parcels };
  const boxette = startFakeBoxette(account);
  const autoconfig = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const published = PUBLISHED[new URL(req.url).pathname];
      return published ? new Response(published) : new Response("", { status: 404 });
    },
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
  return { dir, state, profile, env, boxetteUrl: boxette.url, boxette, parcels, account };
}

export const put = (w: World, name: string, text: string): void => writeFileSync(join(w.state, name), text);

// Logins in the user's own Proton Pass, each in its vault, which the own session then lists: as
// `item list <vault> --show-secrets` printed them (pass-cli 2.8.1, 14-12-2026), the title and
// addresses inside \`content\`, beside the password.
export type Stored = { vault: string; title: string; urls: string[] };
export function stored(w: World, ...logins: Stored[]): void {
  const vaults = [...new Set(logins.map((l) => l.vault))];
  put(w, "vaults", `${vaults.join("\n")}\n`);
  for (const vault of vaults) {
    const items = logins
      .filter((l) => l.vault === vault)
      .map((l, i) => ({
        id: `${vault}-${i}`,
        share_id: vault,
        content: { title: l.title, content: { Login: { email: "test@example.test", password: PASSWORD, urls: l.urls } } },
      }));
    put(w, `list-${vault}`, JSON.stringify({ items }));
    put(w, `bare-${vault}`, JSON.stringify({ items: items.map(({ id, share_id, content }) => ({ id, share_id, title: content.title })) }));
  }
}
export const calls = (w: World): string[] => (existsSync(w.env.CALLS) ? readFileSync(w.env.CALLS, "utf8").trim().split("\n") : []);
export const written = (w: World): Record<string, unknown> => Bun.TOML.parse(readFileSync(w.profile, "utf8")) as Record<string, unknown>;

// The forwarders asked about: none, or Boxette answering at the stand-in, with its room code
// asked, read from the account, or left out.
export const registry = (w: World, roomCode?: "asked" | "read" | "none"): string =>
  roomCode
    ? `{ boxette: { ...BOXETTE_TABLE, roomCode: ${JSON.stringify(roomCode)}, defaults: { ...BOXETTE_TABLE.defaults, api: ${JSON.stringify(w.boxetteUrl)} } } }`
    : "{}";

// A named command as the command line makes it (`argv` after "setup.ts"), with no terminal.
export async function named(w: World, argv: string[], forwarders = "{}") {
  const script = `import { named } from ${JSON.stringify(join(SCRIPTS, "setup.ts"))};
import { BOXETTE_TABLE } from ${JSON.stringify(join(SCRIPTS, "boxette-profile.ts"))};
process.exit(await named(${JSON.stringify(argv)}, process.env, ${forwarders}));`;
  const r = await runScript("-e", [script], w.env);
  return { ...r, lines: r.out.trimEnd().split("\n") };
}
