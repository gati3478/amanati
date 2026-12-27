// harness.ts — runs a script the way the user does, but sealed: HOME is a temp dir, PATH holds only
// the fake binaries a test writes, and nothing is inherited from the real environment.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dataDir } from "../plugin/skills/amanati/scripts/core/dirs.ts";
import { BUN_FLAGS } from "../plugin/skills/amanati/scripts/core/launch.ts";

// The plugin a user installs is plugin/ at the repository's top; the tests sit beside it, outside
// what Claude Code copies into a user's cache.
export const REPO_ROOT = dirname(import.meta.dir);
export const PLUGIN_ROOT = join(REPO_ROOT, "plugin");
export const SKILL_ROOT = join(PLUGIN_ROOT, "skills", "amanati");
export const SCRIPTS = join(SKILL_ROOT, "scripts");
export const FIXTURES = join(import.meta.dir, "fixtures");
// The preload that stops a script's clock at FAKE_NOW (fake-clock.ts), for BUN_OPTIONS.
export const FAKE_CLOCK = join(import.meta.dir, "fake-clock.ts");

// tests/setup.ts removes these after the tests (bunfig.toml preloads it): `bun test` fires no
// process exit event.
const made: string[] = [];

export function removeTempDirs(): void {
  made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
}

// Where NBG's rates are asked for when a test names no stand-in: nothing listens on loopback's
// discard port, so the ask fails at once instead of reaching the live site.
export const DEAD_NBG = "http://127.0.0.1:9/nbg";

// Where carriers' trackers are asked when a test names no stand-in, for the same reason.
export const DEAD_TRACKERS = "http://127.0.0.1:9/trackers";

// The Applications folder where a test names none: a headless job falls back to a browser found
// there, which would be this Mac's own.
export const NO_APPLICATIONS = "/nonexistent-applications";

// The folder tests/setup.ts points HOME at, made before HOME is sealed.
export function sealedHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "parcel-test-"));
  made.push(dir);
  return dir;
}

// Checked where a test first touches files, not at import: tests/setup.ts imports this file
// before it seals HOME.
function sealed(): void {
  if (!(process.env.HOME ?? "").startsWith(tmpdir())) {
    throw new Error("HOME is not a temp folder: run bun test from the repository's root, where bunfig.toml preloads tests/setup.ts");
  }
}

export function tempDir(): string {
  sealed();
  return sealedHome();
}

// A #!/bin/sh script on the test's PATH; `script` is its body.
export function fakeBin(dir: string, name: string, script: string): void {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
}

// A stand-in himalaya 3 for fakeBin. `answer` is the sh of one command: its words are "$@", it prints
// one line of JSON or calls `refuse <text> [<code>]`, then returns. Run as one call, it answers its
// own arguments; a refusal then ends it, under --json on standard output in the session's own form
// (3.0.0 at a loopback server, 26-12-2026), else as a line of text there. Run as `repl` it is a session over one mailbox, as the real one was measured on
// 26-12-2026: a command a line, quoted as a shell's; each answer one line; a refusal a line of JSON
// too, its code null but for one of the command's own; and a sign-in, which reads the password, at
// the first command and after each that was refused ("sign-in <account>" in $CALLS).
// `asksPassword`: a sign-in runs the config's password command for the account first, as the real
// one does before it reaches the server (27-12-2026), and ends in what that said when it fails. What
// the command calls is not in $CALLS: a test counts what the script itself asked.
export const himalayaBin = (answer: string, asksPassword = false): string => `
password() {
  ${asksPassword ? "" : "return 0"}
  config=""; prev=""; for a in "$@"; do if [ "$prev" = "-c" ]; then config="$a"; fi; prev="$a"; done
  /usr/bin/grep -q "^\\[accounts\\.$account\\]" "$config" || { refuse "Account \\\`$account\\\` not found, the configuration holds: others" account-missing; return; }
  command=$(/usr/bin/sed -n '/^\\[accounts\\.'"$account"'\\]/,/^$/s/^imap\\.sasl\\.plain\\.password\\.command = \\[\\(.*\\)\\]$/\\1/p' "$config" | /usr/bin/sed 's/", "/" "/g')
  why=$(CALLS=/dev/null; export CALLS; eval "$command" 2>&1 >/dev/null) && return 0
  refuse "Secret command error: $(printf '%s' "$why" | /usr/bin/tr '\\n"\\\\' '   ')"
}
refuse() {
  if [ -z "$session$json" ]; then echo "Error: $1"; exit 1; fi
  code=null; if [ -n "$2" ]; then code="\\"$2\\""; fi
  printf '{"code":%s,"error":"%s","sources":[],"backtrace":null}\\n' "$code" "$1"
  if [ -z "$session" ]; then exit 1; fi
}
answer() {
${answer}
}
account=""; prev=""; for a in "$@"; do if [ "$prev" = "-a" ]; then account="$a"; fi; prev="$a"; done
session=""; signed=""; json=""
case "$*" in *" repl") session=1;; esac
case "$*" in *--json*) json=1;; esac
if [ -z "$session" ]; then case "$*" in --version) ;; *) password "$@";; esac; answer "$@"; exit 0; fi
echo "$*" >> "$CALLS"
password=$(password "$@")
while IFS= read -r line; do
  if [ -z "$signed" ]; then echo "sign-in $account" >> "$CALLS"; signed=1; fi
  eval "set -- $line"
  if [ -n "$password" ]; then said="$password"; else said=$(answer -a "$account" "$@"); fi
  case "$said" in '{"code"'*|*message-unreadable*) signed="";; esac
  printf '%s\\n' "$said"
done`;

export type Ran = { code: number; out: string; err: string };

// What a test's fake password manager or sign-in hands a script: a password, a token, a code.
// runScript fails any run that prints one, so every command the suite runs is held to it.
const secrets = new Set<string>();

export function secret(value: string): string {
  secrets.add(value);
  return value;
}

// What `pass-cli item view --output json` prints for a login, in the shape credentials.ts reads
// (seen 26-11-2026). A fake pass-cli echoes it in single quotes.
export function passItem(login: { email?: string; username?: string | undefined; password?: string; urls?: string[] }): string {
  const content = {
    title: "an item",
    note: "",
    content: { Login: { email: "", username: "", password: "", urls: [], totp_uri: "", passkeys: [], ...login } },
    extra_fields: [],
  };
  return JSON.stringify({ item: { id: "id", content, state: "Active" }, attachments: [] });
}

// `args` after the script; "-e" as the script runs code. `env` is the whole environment; `cwd` the
// folder it starts in. bun starts with BUN_FLAGS, as a script's first line has it.
export async function runScript(script: string, args: string[], env: Record<string, string>, cwd: string = SKILL_ROOT): Promise<Ran> {
  sealed();
  const target = script === "-e" ? "-e" : join(SCRIPTS, script);
  const proc = Bun.spawn([process.execPath, ...BUN_FLAGS, target, ...args], {
    env: { AMANATI_NBG_URL: DEAD_NBG, AMANATI_TRACKERS_URL: DEAD_TRACKERS, AMANATI_APPLICATIONS: NO_APPLICATIONS, ...env },
    stdout: "pipe",
    stderr: "pipe",
    cwd,
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if ([...secrets].some((s) => out.includes(s) || err.includes(s))) {
    throw new Error(`${script} ${args[0] ?? ""} printed a secret`);
  }

  return { code, out, err };
}

// What a forwarder's client keeps in the cache between runs, as an earlier run left it: its token or
// cookies, and the profile, login and address they were made with, without which it is not taken.
export function keptSignIn(home: string, file: string, kept: Record<string, string>): string {
  const dir = join(home, ".cache", "amanati");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), JSON.stringify({ profile: join(home, "profile.toml"), ...kept }));
  return join(dir, file);
}

// The ledger a sealed run with HOME = home writes when its profile names no path, its folder made.
export function ledgerFile(home: string): string {
  const dir = dataDir({ HOME: home });
  mkdirSync(dir, { recursive: true });
  return join(dir, "ledger.jsonl");
}
