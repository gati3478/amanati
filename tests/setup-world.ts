// The machine setup.ts's tests run on: a stand-in Proton Pass that keeps an own session and a
// token's session apart, a stand-in Keychain, himalaya, pdftotext, openssl, Boxette, an
// autoconfig server and a DNS server; and, where a test asks, stand-in installers, a password manager's app, a
// browser and its debugging port. No browser is found and no port answers unless a test says so:
// a test never starts the machine's own browser, nor reaches one on its port.

import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { dataDir } from "../plugin/skills/amanati/scripts/core/dirs.ts";
import type { Manager } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { PROVIDERS } from "../plugin/skills/amanati/scripts/managers/managers.ts";
import { type FakeState, startFakeBoxette } from "./fake-boxette.ts";
import { type FakeChromium, startFakeChromium } from "./fake-chromium.ts";
import { startFakeDns } from "./fake-dns.ts";
import { fakeBin, himalayaBin, passItem, runScript, SCRIPTS, secret, tempDir } from "./harness.ts";

export const PASSWORD = secret("invented-password");
export const TOKEN = secret("pst_invented::first");
export const RENEWED = secret("pst_invented::second");
export const EXPIRES = "2027-11-25";

// A login of every site asked about, as an item that exists; a mailbox's carries its login.
export const ITEM = passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge", "https://www.amazon.com"] });
export const mailItem = (email: string, username?: string): string => passItem({ email, username, password: PASSWORD });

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
// names, a line each: the one it was made on, each listed as $STATE/titles-<vault>, else titles. A listing of another's logins, and a read there by title, are refused
// in pass-cli's own words (seen 13-12-2026, pass-cli 2.8.1); its listing names no address, so a login is opened
// by its id, $STATE/view-<id> else AT_SITE's.
// Without, the user's own: locked while $STATE/locked exists; each login it holds is a folder
// $STATE/pass/<vault>/<n>~<title> (`stored`), listed with its addresses (`full`) or by title alone
// (`bare`), read whole (`view`), and moved to another vault, unless $STATE/unmoved-<title> exists.
// Every call is logged with its session.
// An item read whole by its title is the one a test put there; else the login of that vault and
// title, and none is an error, as a move of none is; else, in a world that stored no login, ITEM,
// though a listing of any vault there is empty.
// Of two logins of one title each acts on one: which one pass-cli takes was never seen.
export const PASS_CLI = `echo "pass-cli $* [\${PROTON_PASS_SESSION_DIR:+token}]" >> "$CALLS"
S="$STATE"
item() {
  all="$*"; v="\${all#*--vault-name }"; v="\${v%% --item-title*}"; t="\${all#*--item-title }"; t="\${t%% --output*}"
  if [ -f "$S/item" ]; then /bin/cat "$S/item"
  elif [ ! -d "$S/pass" ]; then echo '${ITEM}'
  else for i in "$S/pass/$v"/*~"$t"; do [ -d "$i" ] || none; /bin/cat "$i/view"; break; done; fi
}
none() { echo "Error: No item found with title" >&2; exit 1; }
listing() {
  s=""; for i in "$S/pass/$1"/*/; do [ -d "$i" ] && s="$s\${s:+,}$(/bin/cat "$i$2")"; done
  echo "{\\"items\\":[$s]}"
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
  [ -f "$S/down" ] && { echo "Error: 503 Service Unavailable" >&2; exit 1; }
  case "$*" in
    "vault list"*) list=""; while read -r v || [ -n "$v" ]; do list="$list\${list:+,}{\\"name\\":\\"$v\\"}"; done < "$S/token-vault"; echo "{\\"vaults\\":[$list]}";;
    "item list"*) reads=""; while read -r v || [ -n "$v" ]; do [ "$v" = "$3" ] && reads=y; done < "$S/token-vault"
                  [ -n "$reads" ] || { echo "Error: Error finding vault" >&2; exit 1; }
                  if [ -f "$S/titles-$3" ]; then /bin/cat "$S/titles-$3"; elif [ -f "$S/titles" ]; then /bin/cat "$S/titles"; else echo '${TOKEN_LISTING}'; fi;;
    *"--item-title Missing"*) echo "Error: No item found with title" >&2; exit 1;;
    "item view"*"--item-id "*) byId "$@";;
    "item view"*) all="$*"; at="\${all#*--vault-name }"; at="\${at%% --item-title*}"
                  reads=""; while read -r v || [ -n "$v" ]; do [ "$v" = "$at" ] && reads=y; done < "$S/token-vault"
                  [ -n "$reads" ] || none; item "$@";;
    *) exit 1;;
  esac
  exit 0
fi
[ -f "$S/locked" ] && { echo "Error: SessionLocked" >&2; exit 1; }
case "$*" in
  "item view"*) item "$@"; exit 0;;
  "item list"*) known=""; [ ! -f "$S/vaults" ] || while read -r v; do [ "$v" = "$3" ] && known=y; done < "$S/vaults"
                [ -n "$known" ] || [ ! -d "$S/pass" ] || { echo "Error: Error finding vault" >&2; exit 1; };;
esac
case "$*" in
  "item list"*"--show-secrets"*) listing "$3" full; exit 0;;
  "item list"*) listing "$3" bare; exit 0;;
  "item move"*) all="$*"; v="\${all#*--from-vault-name }"; v="\${v%% --item-title*}"; to="\${all##*--to-vault-name }"
                t="\${all##*--item-title }"; t="\${t%% --to-vault-name*}"
                [ -f "$S/unmoved-$t" ] && { echo "Error: Error moving item" >&2; exit 1; }
                /bin/mkdir -p "$S/pass/$to"
                for i in "$S/pass/$v"/*~"$t"; do [ -d "$i" ] || none; /bin/mv "$i" "$S/pass/$to/"; break; done; exit 0;;
esac
case "$1 $2" in
  "vault list") list=""; [ -f "$S/vaults" ] && while read -r v; do list="$list\${list:+,}{\\"name\\":\\"$v\\"}"; done < "$S/vaults"; echo "{\\"vaults\\":[$list]}";;
  "vault create") echo "$4" >> "$S/vaults";;
  "agent list") [ -f "$S/agents" ] && /bin/cat "$S/agents"; exit 0;;
  "agent create") echo "${TOKEN}" > "$S/token"; echo "$7" > "$S/token-vault"; echo "- [id1]: $3 (expires: ${EXPIRES})" > "$S/agents"; echo '{"token":"PROTON_PASS_PERSONAL_ACCESS_TOKEN=${TOKEN}"}';;
  "agent renew") echo "${RENEWED}" > "$S/token"; echo "PROTON_PASS_PERSONAL_ACCESS_TOKEN=${RENEWED}";;
  *) exit 1;;
esac`;
// The Keychain: \`security -i\` takes its command on standard input and keeps what follows -w; a -w
// with nothing after it asks for the password and keeps 128 characters of what is typed (measured
// 27-12-2026). An item stored is found under its own service and account; $STATE/keychain put there
// by a test, under any. While $STATE/no-keyring exists it does not open, as over SSH.
export const SECURITY = `echo "security $*" >> "$CALLS"
[ -f "$STATE/no-keyring" ] && { echo "security: SecKeychainSearchCopyNext: User interaction is not allowed." >&2; exit 36; }
none() { echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2; exit 44; }
case "$1" in
  -i) read -r line; t="\${line##*-w \\"}"; echo "\${t%\\"}" > "$STATE/keychain"; echo "\${line%% -w *}" >> "$CALLS"
      s="\${line#* -s }"; a="\${line#* -a }"; echo "\${s%% *} \${a%% *}" > "$STATE/keychain-item";;
  add-generic-password) read -r t; printf '%.128s\\n' "$t" > "$STATE/keychain"; echo "$4 $6" > "$STATE/keychain-item";;
  find-generic-password) [ -f "$STATE/keychain" ] || none
      [ ! -f "$STATE/keychain-item" ] || [ "$(/bin/cat "$STATE/keychain-item")" = "$3 $5" ] || none
      /bin/cat "$STATE/keychain";;
esac`;
// libsecret's secret-tool, Linux's keyring: \`store\` keeps every byte of its standard input. No
// such item is exit 1 without a word; what it cannot do is exit 1 too, with a line of its own (its
// source, read 27-12-2026), as while $STATE/no-keyring exists.
export const SECRET_TOOL = `echo "secret-tool $*" >> "$CALLS"
[ -f "$STATE/no-keyring" ] && { echo "secret-tool: Cannot autolaunch D-Bus without X11 \\$DISPLAY" >&2; exit 1; }
case "$1" in
  store) /bin/cat > "$STATE/keychain"; echo "$5 $7" > "$STATE/keychain-item";;
  lookup) [ -f "$STATE/keychain" ] || exit 1
      [ ! -f "$STATE/keychain-item" ] || [ "$(/bin/cat "$STATE/keychain-item")" = "$3 $5" ] || exit 1
      /bin/cat "$STATE/keychain";;
esac`;
// op under a service account: it answers only with the token in its environment.
export const OP = `echo "op $* [\${OP_SERVICE_ACCOUNT_TOKEN:+token}]" >> "$CALLS"
[ "$OP_SERVICE_ACCOUNT_TOKEN" = "${TOKEN}" ] || { echo "[ERROR] not signed in" >&2; exit 1; }
echo '[{"name":"Parcels"}]'`;
// op in the user's own session, beside OP: each vault a folder of $STATE/op, each login a folder
// <n>~<title> in it holding its id, addresses and fields (\`opStored\`), printed as op 2.42.0 prints them (seen
// 14-12-2026). \`item move\` takes the login out of its vault and puts it, with a new id, in the
// destination, unless $STATE/op-unmoved-<title> exists. Signed out while $STATE/op-signed-out
// exists, in op's own words; locked while $STATE/op-locked does, in the words of a dismissed
// authorization prompt (op 2.44.0 under the Mac app, seen 22-12-2026). A vault and a login are told by
// name, in any case, or by id (1Password's page on its references, 27-12-2026); a title two logins
// of a vault share is refused, in words from memory. Under a token it reads the vaults $STATE/op-token-vaults names, a line each (else
// Parcels), and no other. Every call is logged.
export const OP_OWN = `echo "op $* [\${OP_SERVICE_ACCOUNT_TOKEN:+token}]" >> "$CALLS"
if [ -n "$OP_SERVICE_ACCOUNT_TOKEN" ]; then
  [ "$OP_SERVICE_ACCOUNT_TOKEN" = "${TOKEN}" ] || { echo "[ERROR] not signed in" >&2; exit 1; }
  reads=Parcels; [ -f "$STATE/op-token-vaults" ] && reads="$(/bin/cat "$STATE/op-token-vaults")"
  if [ "$1 $2" = "vault list" ]; then
    s=""; while read -r v; do s="$s\${s:+,}{\\"name\\":\\"$v\\"}"; done <<READS
$reads
READS
    echo "[$s]"; exit 0
  fi
  prev=""; for x in "$@"; do [ "$prev" = --vault ] && in="$x"; prev="$x"; done
  case "
$reads
" in *"
$in
"*) ;; *) echo "[ERROR] 2026/12/27 10:00:00 \\"$in\\" isn't a vault in this account." >&2; exit 1;; esac
fi
[ -f "$STATE/op-signed-out" ] && { echo '[ERROR] 2026/12/13 21:34:55 error initializing client: You are not currently signed in. Please run \`op signin --help\` for instructions' >&2; exit 1; }
[ -f "$STATE/op-locked" ] && { echo '[ERROR] 2026/12/15 12:00:00 authorization prompt dismissed, please try again' >&2; exit 1; }
O="$STATE/op"
/bin/mkdir -p "$O"
flag() { want="$1"; shift; prev=""; for x in "$@"; do [ "$prev" = "$want" ] && { printf '%s' "$x"; return; }; prev="$x"; done; }
vault() { printf '{"id":"vault-%s","name":"%s"}' "$1" "$1"; }
low() { printf '%s' "$1" | /usr/bin/tr A-Z a-z; }
vin() { for d in "$O"/*/; do n="\${d%/}"; n="\${n##*/}"; [ "$(low "$n")" = "$(low "$1")" ] || [ "vault-$n" = "$1" ] || continue; printf '%s' "$n"; return; done
  echo "[ERROR] 2026/12/27 10:00:00 \\"$1\\" isn't a vault in this account." >&2; return 1; }
titled() { hit=""; for d in "$O/$1"/*/; do [ -d "$d" ] || continue; n="\${d%/}"; n="\${n##*/}"
    [ "$(/bin/cat "$d/id")" = "$2" ] && { printf '%s' "$n"; return; }
    [ "$(low "\${n#*~}")" = "$(low "$2")" ] || continue
    [ -z "$hit" ] || { echo "[ERROR] 2026/12/27 10:00:00 More than one item matches \\"$2\\". Try again and specify the item by its ID:" >&2; return 1; }
    hit="$n"; done; printf '%s' "\${hit:-$2}"; }
entry() { printf '"id":"%s","title":"%s","vault":%s,"category":"LOGIN","urls":%s' "$(/bin/cat "$O/$1/$2/id")" "\${2#*~}" "$(vault "$1")" "$(/bin/cat "$O/$1/$2/urls")"; }
case "$1 $2" in
  "vault list") s=""; for d in "$O"/*/; do [ -d "$d" ] || continue; v="\${d%/}"; s="$s\${s:+,}$(vault "\${v##*/}")"; done; echo "[$s]";;
  "vault create") /bin/mkdir "$O/$3" || exit 1; vault "$3";;
  "item list") V="$(flag --vault "$@")"; s=""; [ -z "$V" ] || V="$(vin "$V")" || exit 1
    for d in "$O"/*/*/; do [ -d "$d" ] || continue; t="\${d%/}"; v="\${t%/*}"; v="\${v##*/}"; t="\${t##*/}"
      [ -z "$V" ] || [ "$V" = "$v" ] || continue
      s="$s\${s:+,}{$(entry "$v" "$t")}"; done; echo "[$s]";;
  "item get") V="$(vin "$(flag --vault "$@")")" || exit 1; t="$(titled "$V" "$3")" || exit 1
    [ -d "$O/$V/$t" ] || { echo "[ERROR] 2026/12/14 10:00:00 \\"$3\\" isn't an item in the \\"$V\\" vault." >&2; exit 1; }
    echo "{$(entry "$V" "$t"),\\"fields\\":$(/bin/cat "$O/$V/$t/fields")}";;
  "item move") from="$(vin "$(flag --current-vault "$@")")" && to="$(vin "$(flag --destination-vault "$@")")" || exit 1
    [ -f "$STATE/op-unmoved-$3" ] && { echo "[ERROR] 2026/12/14 10:00:00 invented: the item was not moved" >&2; echo "invented second line" >&2; exit 1; }
    t="$(titled "$from" "$3")" || exit 1
    [ -d "$O/$from/$t" ] && [ -d "$O/$to" ] || { echo "[ERROR] 2026/12/14 10:00:00 \\"$3\\" isn't an item in the \\"$from\\" vault." >&2; exit 1; }
    /bin/mv "$O/$from/$t" "$O/$to/$t"; id="$(/bin/cat "$O/$to/$t/id")"; echo "moved-$id" > "$O/$to/$t/id";;
  *) exit 1;;
esac`;
// bw under a session of the scripts' own: unlocked only with it in its environment.
export const BW = `echo "bw $* [\${BW_SESSION:+session}]" >> "$CALLS"
[ "$1" = status ] || exit 1
if [ "$BW_SESSION" = "${TOKEN}" ]; then echo '{"serverUrl":"https://vault.test","status":"unlocked"}'; else echo '{"serverUrl":"https://vault.test","status":"locked"}'; fi`;
// himalaya 3.0.0's words for a password the server refused, at a loopback server that did (26-12-2026).
export const PASSWORD_REFUSED = "IMAP AUTHENTICATE PLAIN failed: NO Invalid credentials (Failure)";
// himalaya: an account's folders from $STATE/folders-<account>.json, one envelope from any folder.
// Its version is no call: nothing of a mailbox is asked.
export const HIMALAYA = himalayaBin(
  `case "$*" in --version) echo "himalaya v3.0.0 +imap"; return;; esac
echo "himalaya $*" >> "$CALLS"
case "$*" in
  *"imap list --all"*) if [ -f "$STATE/folders-$account.json" ]; then /bin/cat "$STATE/folders-$account.json"; else refuse "${PASSWORD_REFUSED}"; fi;;
  *"envelope list"*) echo '{"envelopes":[{"id":"1"}]}';;
esac`,
  true,
);
// pdftotext: setup only looks for it; doctor asks its version, which it prints on standard error.
export const PDFTOTEXT = `case "$1" in -v) echo "pdftotext version 9.8.7" >&2;; esac`;
// openssl at the Bridge, which shows its certificate only to a client that asks for STARTTLS first.
export const OPENSSL = `case "$1" in s_client) [ -f "$STATE/no-bridge" ] && exit 1; case "$*" in *"-starttls imap"*) ;; *) exit 1;; esac; echo "CONNECTED"; echo "-----BEGIN CERTIFICATE-----"; echo "aW52ZW50ZWQ="; echo "-----END CERTIFICATE-----";; x509) /bin/cat | while read -r l; do case "$l" in -----*|aW52*) echo "$l";; esac; done;; esac`;

export const AUTOCONFIG = `<clientConfig version="1.1"><emailProvider id="provider.test">
<incomingServer type="imap"><hostname>imap.provider.test</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username></incomingServer>
</emailProvider></clientConfig>`;
// A provider whose IMAP takes OAuth alone, as Outlook.com publishes it.
const OAUTH_ONLY = `<clientConfig version="1.1"><emailProvider id="oauth.test">
<incomingServer type="imap"><hostname>imap.oauth.test</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username><authentication>OAuth2</authentication></incomingServer>
</emailProvider></clientConfig>`;
// A provider whose IMAP host is Gmail's, the login the whole address, as gmail.com publishes it.
const GMAIL = `<clientConfig version="1.1"><emailProvider id="googlemail.com">
<incomingServer type="imap"><hostname>imap.gmail.com</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username><authentication>OAuth2</authentication><authentication>password-cleartext</authentication></incomingServer>
</emailProvider></clientConfig>`;
// A provider's regional servers, published apart from its own.
const REGIONAL = AUTOCONFIG.replace("imap.provider.test", "imap.eu.provider.test");
const PUBLISHED: Record<string, string> = {
  "/provider.test": AUTOCONFIG,
  "/eu.provider.test": REGIONAL,
  "/oauth.test": OAUTH_ONLY,
  "/gmail.com": GMAIL,
  // Where a domain's mail goes, as Thunderbird's database answered for each on 22-12-2026:
  // Microsoft 365 under its MX's own domain, Outlook.com under the base one.
  "/google.com": GMAIL,
  "/mail.protection.outlook.com": OAUTH_ONLY,
  "/outlook.com": OAUTH_ONLY,
};
// Each domain's MX: Google Workspace's, a Proton domain's and Microsoft 365's as each provider
// publishes them; a filtering service the autoconfig does not know; a provider's regional host; a
// domain that takes no mail. Any other domain does not exist.
const MX = {
  "workspace.test": [
    [10, "alt1.aspmx.l.google.com."],
    [1, "aspmx.l.google.com."],
  ],
  "protondomain.test": [
    [10, "mail.protonmail.ch."],
    [20, "mailsec.protonmail.ch."],
  ],
  "m365.test": [[0, "m365-test.mail.protection.outlook.com."]],
  "filtered.test": [[10, "mx1.filter.test."]],
  "regional.test": [[10, "mx.eu.provider.test."]],
  "nomail.test": [[0, ""]],
} as const;
const DNS = await startFakeDns(MX);
export const folders = (...listed: [string, ...string[]][]): string =>
  JSON.stringify({ mailboxes: listed.map(([name, ...attributes]) => ({ name, delimiter: "/", attributes })) });
export const ALL_MAIL = folders(["INBOX"], ["Everything", "\\All"], ["Bin", "\\Trash"]);

// Nothing listens on loopback's port 1.
const DEAD_PORT = "http://127.0.0.1:1";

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
  const all = { "pass-cli": PASS_CLI, security: SECURITY, himalaya: HIMALAYA, pdftotext: PDFTOTEXT, openssl: OPENSSL, ...bins };
  for (const [name, body] of Object.entries(all)) {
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
    AMANATI_DNS: DNS,
    // An Applications folder of the world's own, empty until a test puts an app there.
    AMANATI_APPLICATIONS: join(dir, "Applications"),
    // Homebrew's folders, the world's own: no Homebrew there until a test puts its brew in one.
    AMANATI_HOMEBREW: join(dir, "homebrew", "bin"),
    // The debugging port a new browser is written with: dead until a test hands it a stand-in's.
    AMANATI_CDP_URL: DEAD_PORT,
  };
  const w = { dir, state, profile, env, boxetteUrl: boxette.url, boxette, parcels, account };
  // A machine with a browser, which a mailbox's mail is printed with: a test of none takes it away.
  withBrowser(w, "Chromium");
  return w;
}

// The stand-in each program an installer puts in place is.
const STAND_INS: Record<string, string> = { "pass-cli": PASS_CLI, himalaya: HIMALAYA, pdftotext: PDFTOTEXT };
// Homebrew's name for each, as setup asks for it.
const FORMULA: Record<string, string> = { "proton-pass-cli": "pass-cli", himalaya: "himalaya", poppler: "pdftotext" };
// With $STATE/install-fails, an installer prints two lines on standard error and exits 1.
// The last line in colour, as Proton's installer writes its own (seen 15-12-2026).
const FAILS = `[ -f "$STATE/install-fails" ] && { echo "Error: invented first line" >&2; printf '\\033[0;31m[ERROR]\\033[0m the download failed\\n' >&2; exit 1; }`;
const putting = (program: string, folder: string): string =>
  `/bin/mkdir -p "${folder}" && /bin/cp "$STATE/stand-in-${program}" "${folder}/${program}" && /bin/chmod 755 "${folder}/${program}"`;

// `programs` installable by the installers setup runs, each a stand-in that logs its call to
// $CALLS. On macOS Homebrew: `brew install` puts each formula's program in `into`, the world's
// folder unless a test says otherwise. On Linux (the check also runs in a container) the makers'
// own: Proton's installer, `curl … | bash`, puts pass-cli in `into`; himalaya's release binary,
// `curl … | tar -C <folder>`, goes to tar's folder, ~/.local/bin, put on the world's PATH as a
// user's shell would. The two sides of a pipe log in either order.
export function installable(w: World, programs: string[], into: string = w.dir): void {
  for (const program of programs) {
    writeFileSync(join(w.state, `stand-in-${program}`), `#!/bin/sh\n${STAND_INS[program]}\n`);
  }

  if (process.platform === "darwin") {
    const formulas = Object.entries(FORMULA)
      .map(([formula, program]) => `    ${formula}) ${putting(program, into)};;`)
      .join("\n");
    const chrome = browserIn(w, "Google Chrome");
    fakeBin(
      w.dir,
      "brew",
      `echo "brew $*" >> "$CALLS"
${FAILS}
[ "$1" = install ] || exit 1
shift
for f in "$@"; do
  case "$f" in
${formulas}
    google-chrome) /bin/mkdir -p "${dirname(chrome)}" && echo "#!/bin/sh" > "${chrome}" && /bin/chmod 755 "${chrome}";;
    *) echo "Warning: No available formula with the name \\"$f\\"." >&2; exit 1;;
  esac
done`,
    );
    return;
  }

  fakeBin(w.dir, "mkdir", `exec /bin/mkdir "$@"`);
  // The machine himalaya's release asset is named after: `uname -m`.
  fakeBin(w.dir, "uname", "echo x86_64");
  fakeBin(w.dir, "curl", `echo "curl $*" >> "$CALLS"`);
  // What Proton's installer needs beside curl, there, so pass-cli does not wait a round.
  fakeBin(w.dir, "jq", "exit 0");
  fakeBin(w.dir, "bash", `echo "bash $*" >> "$CALLS"\n/bin/cat > /dev/null\n${FAILS}\n${putting("pass-cli", into)}`);
  fakeBin(
    w.dir,
    "tar",
    `echo "tar $*" >> "$CALLS"
/bin/cat > /dev/null
${FAILS}
d=""; prev=""; for x in "$@"; do if [ "$prev" = "-C" ]; then d="$x"; fi; prev="$x"; done
${putting("himalaya", "$d")}`,
  );
  if (programs.includes("himalaya")) {
    w.env.PATH = `${w.dir}:${join(w.dir, ".local", "bin")}`;
  }
}

// `manager`'s app installed: its bundle in the world's Applications folder on macOS, its binary
// on the world's PATH on Linux.
export function withApp(w: World, manager: Manager): void {
  const { app } = PROVIDERS[manager];
  if (process.platform === "darwin") {
    mkdirSync(join(w.env.AMANATI_APPLICATIONS!, app.darwin), { recursive: true });
  } else {
    fakeBin(w.dir, app.linux, "exit 0");
  }
}

// Where setup looks for each browser: its bundle's binary in the world's Applications folder on
// macOS, its command on the world's PATH elsewhere (Homebrew's cask app names; Debian's packages).
const BROWSERS: Record<string, { darwin: string; linux: string }> = {
  "Google Chrome": { darwin: "Google Chrome.app/Contents/MacOS/Google Chrome", linux: "google-chrome-stable" },
  Brave: { darwin: "Brave Browser.app/Contents/MacOS/Brave Browser", linux: "brave-browser" },
  "Microsoft Edge": { darwin: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", linux: "microsoft-edge-stable" },
  Chromium: { darwin: "Chromium.app/Contents/MacOS/Chromium", linux: "chromium" },
};

export const browserIn = (w: World, name: string): string =>
  process.platform === "darwin" ? join(w.env.AMANATI_APPLICATIONS!, BROWSERS[name]!.darwin) : join(w.dir, BROWSERS[name]!.linux);

// `name` installed: a stub of its binary where setup looks for it, executable unless `mode` says
// otherwise. Its path.
export function withBrowser(w: World, name: string, mode = 0o755): string {
  const binary = browserIn(w, name);
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, "#!/bin/sh\nexit 0\n");
  chmodSync(binary, mode);
  return binary;
}

// The world's own browser taken away. A profile with no [browser] chromium prints with the
// machine's own Chromium where it has one, so a test of none names a binary that is not there.
export function withoutBrowser(w: World): void {
  rmSync(browserIn(w, "Chromium"));
}

// A stand-in for a browser's debugging port, the one a new browser is written with; stopped with the world.
// Behind it, a process on the folder of its own a new browser is written with, as `ps` shows a
// browser started there: a port answering with none on that folder is another profile's, refused.
// `quit` ends that process; the port goes on answering.
export function debuggingPort(w: World): FakeChromium & { quit: () => Promise<void> } {
  const chromium = startFakeChromium();
  stops.push(chromium.stop);
  w.env.AMANATI_CDP_URL = chromium.url;
  const onItsFolder = Bun.spawn([
    process.execPath,
    "-e",
    "setInterval(() => {}, 1 << 30)",
    "--",
    `--user-data-dir=${join(dataDir(w.env), "browser")}`,
  ]);
  const quit = async (): Promise<void> => {
    onItsFolder.kill();
    await onItsFolder.exited;
  };
  stops.push(() => onItsFolder.kill());
  return { ...chromium, quit };
}

export const put = (w: World, name: string, text: string): void => writeFileSync(join(w.state, name), text);

// Logins in the user's own Proton Pass, each in its vault, which the own session then lists: as
// `item list <vault> --show-secrets` printed them (pass-cli 2.8.1, 14-12-2026), the title and
// addresses inside \`content\`, beside the password. Each is read whole by its title too. Its email
// is test@example.test unless a test gives one; it has a user name only where a test gives one.
export type Stored = { vault: string; title: string; urls: string[]; email?: string; username?: string };
const login = (l: Stored) => ({ email: l.email ?? "test@example.test", username: l.username ?? "", password: PASSWORD, urls: l.urls });
export function stored(w: World, ...logins: Stored[]): void {
  put(w, "vaults", `${[...new Set(logins.map((l) => l.vault))].join("\n")}\n`);
  rmSync(join(w.state, "pass"), { recursive: true, force: true });
  logins.forEach((l, i) => {
    const at = join(w.state, "pass", l.vault, `${i}~${l.title}`);
    const item = { id: `${l.vault}-${i}`, share_id: l.vault };
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "full"), JSON.stringify({ ...item, content: { title: l.title, content: { Login: login(l) } } }));
    writeFileSync(join(at, "bare"), JSON.stringify({ ...item, title: l.title }));
    writeFileSync(join(at, "view"), passItem(login(l)));
  });
}
// Logins in the user's own 1Password, each in its vault (OP_OWN): its user name, else its email,
// else test@example.test, as its USERNAME field.
export function opStored(w: World, ...logins: Stored[]): void {
  logins.forEach((l, i) => {
    const at = join(w.state, "op", l.vault, `${i}~${l.title}`);
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, "id"), `${l.vault}-${i}`);
    writeFileSync(join(at, "urls"), JSON.stringify(l.urls.map((href, n) => ({ primary: n === 0, href }))));
    const user = l.username || (l.email ?? "test@example.test");
    const fields = [
      { id: "username", type: "STRING", purpose: "USERNAME", label: "username", value: user },
      { id: "password", type: "CONCEALED", purpose: "PASSWORD", label: "password", value: PASSWORD },
    ];
    writeFileSync(join(at, "fields"), JSON.stringify(fields));
  });
}
export const calls = (w: World): string[] => (existsSync(w.env.CALLS!) ? readFileSync(w.env.CALLS!, "utf8").trim().split("\n") : []);
export const written = (w: World): Record<string, unknown> => Bun.TOML.parse(readFileSync(w.profile, "utf8")) as Record<string, unknown>;

// The forwarders asked about: none, or Boxette answering at the stand-in, with its room code
// asked, read from the account, or left out.
export const registry = (w: World, roomCode?: "asked" | "read" | "none"): string =>
  roomCode
    ? `{ boxette: { ...BOXETTE_TABLE, roomCode: ${JSON.stringify(roomCode)}, defaults: { ...BOXETTE_TABLE.defaults, api: ${JSON.stringify(w.boxetteUrl)} } } }`
    : "{}";
// Camex as the registry has it, at a dead address: a run that got as far as its sign-in fails
// there and never reaches camex.ge.
export const DEAD_CAMEX = '{ camex: { ...CAMEX_TABLE, defaults: { api: "http://127.0.0.1:9/camex" } } }';

// A named command as the command line makes it (`argv` after "setup.ts"), with no terminal. It ends as
// setup.ts does, by itself: one that left something running would not, and its test times out.
export async function named(w: World, argv: string[], forwarders = "{}") {
  const script = `import { named } from ${JSON.stringify(join(SCRIPTS, "setup/named.ts"))};
import { BOXETTE_TABLE } from ${JSON.stringify(join(SCRIPTS, "forwarders/boxette/boxette-profile.ts"))};
import { CAMEX_TABLE } from ${JSON.stringify(join(SCRIPTS, "forwarders/camex/camex-profile.ts"))};
process.exitCode = await named(${JSON.stringify(argv)}, process.env, ${forwarders});`;
  const r = await runScript("-e", [script], w.env);
  return { ...r, lines: r.out.trimEnd().split("\n") };
}
