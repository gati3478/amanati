// doctor.ts end to end, sealed: a stand-in Boxette, Chromium, himalaya and password manager. Then
// the verdicts that are decided without a machine: a token's days, an installed plugin's version.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { browser, forwarder, pluginVerdicts, render, tokenVerdict, versionIn } from "../plugin/skills/amanati/scripts/setup/checks.ts";
import { BREWED_BROWSER, install, installFirst, upgrade } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import type { ParcelSource } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import type { Profile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { startFakeBoxette, type FakeState } from "./fake-boxette.ts";
import { startFakeChromium, type FakeChromium } from "./fake-chromium.ts";
import { fakeBin, himalayaBin, keptSignIn, passItem, runScript, secret, tempDir } from "./harness.ts";

const PASSWORD = secret("invented-password");
const PASS_CLI = `echo "pass-cli $*" >> "$CALLS"
case "$*" in --version) echo "Proton Pass CLI 9.8.7 (stand-in)";; *"--item-title Boxette "*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge"] })}';; *"--item-title Mail "*) echo '${passItem({ email: "someone@example.test", password: PASSWORD })}';; *"--item-title Second "*) echo '${passItem({ username: "other@example.test", password: PASSWORD })}';; "vault list"*) echo '{"vaults":[]}';; *) exit 1;; esac`;
// Every folder answers one envelope, bar the folder named in $BROKEN.
const HIMALAYA = `case "$*" in --version) echo "himalaya v9.8.7 +imap"; exit 0;; esac
${himalayaBin(`echo "$*" >> "$CALLS"
m=""; prev=""; for a in "$@"; do if [ "$prev" = "-m" ]; then m="$a"; fi; prev="$a"; done
if [ -n "$BROKEN" ] && [ "$m" = "$BROKEN" ]; then refuse "cannot select mailbox $m" mailbox-not-found; return; fi
echo '{"envelopes":[{"id":"1"}]}'`)}`;
// As the real one: -v prints the version on standard error, and any other word is a file to open.
const PDFTOTEXT = `case "$1" in -v) echo "pdftotext version 9.8.7" >&2;; *) echo "I/O Error: Couldn't open file '$1'" >&2;; esac`;

// What Amazon's page probe answers: an order list when signed in, the sign-in's email step when not.
const amazonPage = (host: string, signedIn: boolean) => ({
  host: `www.${host}`,
  path: signedIn ? "/your-orders/orders" : "/ap/signin",
  visible: signedIn ? [] : ["#ap_email"],
  text: "",
});

const stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
});

type Options = {
  bins?: Record<string, string | null>;
  env?: Record<string, string>;
  secrets?: string;
  signedOut?: string[];
  // Sites that answer /nojavascript until their home page is opened; `alwaysNoScript`, whatever is opened.
  noScript?: string[];
  alwaysNoScript?: string[];
  browser?: boolean;
  binary?: boolean;
  api?: string;
  cachedToken?: boolean;
};

async function setup(o: Options = {}) {
  const state: FakeState = {
    token: "t",
    roomCode: "BX5555",
    parcels: [
      {
        shipmentId: 1,
        commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY",
        onlineShop: "shop.example",
        declaredUsd: "20.00",
        isDeclared: true,
        services: [113, 209],
        trCode: null,
        description: "",
        shipmentTypeId: 3,
        isPaid: null,
        isDetainedAtCustoms: false,
        commonStatusDate: null,
        receiveTcountryExpectedDate: null,
      },
    ],
  };
  const boxette = startFakeBoxette(state);
  const chromium: FakeChromium = startFakeChromium();
  stops.push(boxette.stop, chromium.stop);

  let navigated = "";
  chromium.evaluate = (expression) => {
    if (expression === "location.href") {
      return undefined;
    }

    navigated = String(chromium.sent.findLast((s) => s.method === "Page.navigate")?.params.url ?? "");
    const at = new URL(navigated);
    const host = at.hostname.replace(/^www\./, "");
    const homeSeen = chromium.sent.some((s) => s.method === "Page.navigate" && s.params.url === `https://www.${host}/`);
    const noScript = at.pathname !== "/" && ((o.alwaysNoScript ?? []).includes(host) || ((o.noScript ?? []).includes(host) && !homeSeen));
    const page = noScript
      ? { host: `www.${host}`, path: "/nojavascript", visible: [], text: "" }
      : amazonPage(host, !(o.signedOut ?? []).includes(host));
    if (expression === "document.cookie") {
      return homeSeen ? "session-id=1; rxc=AB" : "session-id=1";
    }

    return expression === "location.pathname" ? page.path : page;
  };

  const dir = tempDir();
  const bins: Record<string, string | null> = { "pass-cli": PASS_CLI, himalaya: HIMALAYA, pdftotext: PDFTOTEXT, ...o.bins };
  for (const [name, body] of Object.entries(bins)) {
    if (body !== null) {
      fakeBin(dir, name, body);
    }
  }

  if (o.binary) {
    fakeBin(dir, "chromium-binary", "exit 0");
  }

  if (o.cachedToken) {
    keptSignIn(dir, "boxette.json", { token: "t", login: "Test/Boxette", api: o.api ?? boxette.url });
  }

  writeFileSync(
    join(dir, "profile.toml"),
    `[secrets]
manager = "proton-pass"
${o.secrets ?? ""}

[browser]
cdp_url = "${o.browser === false ? "http://127.0.0.1:1" : chromium.url}"
chromium = "${join(dir, o.binary ? "chromium-binary" : "no-such-chromium")}"

[amazon]
login = "Test/Amazon"

[declare]
shipping = false
gift_cards = false

[forwarders.boxette]
name = "Boxette"
login = "Test/Boxette"
api = "${o.api ?? boxette.url}"
from_country_id = 2
delivery_type_id = 1
pickup_office_id = 1
always_on_services = [113, 39, 203, 209]
insurance_top_up = true
customs_service = true

[[mailboxes]]
name = "mail"
imap = "imaps://imap.example.test:993"
user = "someone@example.test"
password = "Test/Mail"
search = ["All Mail", "Trash"]

[[mailboxes]]
name = "second"
imap = "imaps://imap.example.test:993"
user = "other@example.test"
password = "Test/Second"
search = ["INBOX"]
`,
  );
  const calls = join(dir, "calls");
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), CALLS: calls, ...o.env };
  const run = await runScript("doctor.ts", [], env);
  const lines = run.out.trim().split("\n");
  return { ...run, lines, dir, boxette, chromium, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

const line = (lines: string[], name: string): string => lines.find((l) => l.slice(7).startsWith(name)) ?? `no line for ${name}`;

describe("doctor.ts", () => {
  test("a manager that does not answer is one fix, and what needs it is not asked", async () => {
    const t = await setup({
      bins: { "pass-cli": `case "$*" in --version) echo "Proton Pass CLI 9.8.7";; *) echo "Error: SessionLocked" >&2; exit 1;; esac` },
    });
    expect(line(t.lines, "Proton Pass")).toBe(
      "  FIX  Proton Pass: locked: run `pass-cli session unlock` in a terminal of your own, then run this again → once it answers, `setup.ts add secrets --token y` gives the scripts a token that never locks",
    );
    expect(line(t.lines, "Boxette")).toBe("  --   Boxette: not checked (the password manager did not answer)");
    expect(line(t.lines, "mail")).toBe("  --   mail: not checked (the password manager did not answer)");
    expect(line(t.lines, "amazon.com")).toBe("  ok   amazon.com: signed in");
    expect(t.lines.at(-1)).toBe("1 to fix.");
    expect(t.code).toBe(1);
    expect(t.calls).toEqual([]);
    expect(t.boxette.requests).toEqual([]);
  });

  test("a program that is not installed is a fix with how to install it, and its checks are left", async () => {
    const t = await setup({ bins: { himalaya: null, pdftotext: null } });
    expect(line(t.lines, "himalaya")).toBe(`  FIX  himalaya: not installed → ${install("himalaya")}`);
    expect(line(t.lines, "pdftotext")).toBe(`  FIX  pdftotext: not installed → ${install("pdftotext")}`);
    expect(line(t.lines, "mail")).toBe("  --   mail: not checked (himalaya is not installed)");
    expect(t.lines.at(-1)).toBe("2 to fix.");
  });

  // himalaya 2 reads the search's `date:D..` as words to find: every search lists nothing, exit 0.
  test("a himalaya older than 3 is a fix: it does not read the search's query", async () => {
    const t = await setup({ bins: { himalaya: `case "$*" in --version) echo "himalaya v2.2.1 +imap"; exit 0;; esac\n${HIMALAYA}` } });
    expect(line(t.lines, "himalaya")).toBe(`  FIX  himalaya: 2.2.1, older than 3 → ${upgrade("himalaya")}`);
  });

  test("a mailbox whose item is not its login is that mailbox's fix, and no folder of it is asked for", async () => {
    const other = PASS_CLI.replace("other@example.test", "another@example.test");
    expect(other).not.toBe(PASS_CLI);
    const t = await setup({ bins: { "pass-cli": other } });
    expect(line(t.lines, "second")).toBe(
      "  FIX  second: Proton Pass Test/Second is not the login of other@example.test: neither its email nor its user name says so. Name the right item for that mailbox; only if this is its item, set the item's user name to the address",
    );
    expect(line(t.lines, "mail")).toBe("  ok   mail: 2 folders answer");
    expect(t.calls.filter((c) => c.startsWith("-a second"))).toEqual([]);
  });

  test("a mailbox is signed in to once, however many folders it searches", async () => {
    const t = await setup({});
    expect(line(t.lines, "mail")).toBe("  ok   mail: 2 folders answer");
    expect(t.calls.filter((c) => c.startsWith("sign-in")).sort()).toEqual(["sign-in mail", "sign-in second"]);
  });

  test("a folder that does not answer is that mailbox's fix, naming the folder; the other mailbox is still asked", async () => {
    const t = await setup({ env: { BROKEN: "Trash" } });
    expect(line(t.lines, "mail")).toBe('  FIX  mail: folder "Trash": cannot select mailbox Trash');
    expect(line(t.lines, "second")).toBe("  ok   second: 1 folder answers");
    expect(t.code).toBe(1);
  });

  test("a forwarder that cannot be reached is a fix in its own words", async () => {
    const t = await setup({ api: "http://127.0.0.1:1/" });
    expect(line(t.lines, "Boxette")).toMatch(/^  FIX  Boxette: cannot reach http:\/\/127\.0\.0\.1:1\//);
    expect(line(t.lines, "mail")).toBe("  ok   mail: 2 folders answer");
  });

  test("a forwarder's line proves its login item: a sign-in kept from an earlier run does not stand in for it", async () => {
    // Boxette's token from an earlier run is in the cache, and the item the profile names is gone.
    const gone = `case "$*" in --version) echo "Proton Pass CLI 9.8.7";; "vault list"*) echo '{"vaults":[]}';; *Boxette*) echo "Error: no such item" >&2; exit 1;; *"--item-title Boxette "*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge"] })}';; *"--item-title Mail "*) echo '${passItem({ email: "someone@example.test", password: PASSWORD })}';; *"--item-title Second "*) echo '${passItem({ username: "other@example.test", password: PASSWORD })}';; *) exit 1;; esac`;
    const t = await setup({ bins: { "pass-cli": gone }, cachedToken: true });
    expect(line(t.lines, "Boxette")).toBe("  FIX  Boxette: could not read the login from Proton Pass Test/Boxette: Error: no such item");
    expect(t.code).toBe(1);
  });

  // A fresh browser folder: Amazon answers /nojavascript until its home page has set its cookies,
  // a page with no sign-in on it that is no sign-in either.
  test("a site answering /nojavascript is read past its home page: signed out is said, never signed in", async () => {
    const t = await setup({ noScript: ["amazon.de"], signedOut: ["amazon.de"] });
    expect(line(t.lines, "amazon.de")).toBe("  --   amazon.de: signed out (the next order read signs in by itself)");
    expect(t.code).toBe(0);
  });

  test("a site answering /nojavascript after its home page too is a fix that says what to do", async () => {
    const t = await setup({ alwaysNoScript: ["amazon.es"] });
    expect(line(t.lines, "amazon.es")).toBe(
      "  FIX  amazon.es: amazon.es answers /your-orders/orders with /nojavascript even after its home page: open https://www.amazon.es in the browser once, then run this again",
    );
    expect(t.code).toBe(1);
  });

  test("an Amazon site that is signed out is a note, never a fix: a read signs in by itself", async () => {
    const t = await setup({ signedOut: ["amazon.de"] });
    expect(line(t.lines, "amazon.de")).toBe("  --   amazon.de: signed out (the next order read signs in by itself)");
    expect(line(t.lines, "amazon.es")).toBe("  ok   amazon.es: signed in");
    expect(t.lines.at(-1)).toBe("All good.");
    expect(t.code).toBe(0);
  });

  test("a browser that is only stopped is a note: the scripts start it", async () => {
    const t = await setup({ browser: false, binary: true });
    expect(line(t.lines, "Chromium")).toBe("  --   Chromium: not running (the scripts start it, with port 1)");
    expect(t.lines.at(-1)).toBe("All good.");
    expect(t.code).toBe(0);
  });

  test("a token that does not sign in keeps its own fix: no second token is offered", async () => {
    const t = await setup({
      secrets: 'token_command = ["print-token"]',
      bins: {
        "pass-cli": `case "$*" in --version) echo "Proton Pass CLI 9.8.7";; *) echo "Error: Error in personal access token login flow" >&2; exit 1;; esac`,
        "print-token": "echo tok-9",
      },
    });
    expect(line(t.lines, "Proton Pass:")).toBe(
      "  FIX  Proton Pass: took no sign-in with the token (expired, revoked, or no network): Error: Error in personal access token login flow; `setup.ts add secrets --renew y` renews it, with your own Proton Pass session unlocked",
    );
  });

  test("a token's days come from the profile: plenty is ok, under thirty a fix naming setup", async () => {
    const day = (ahead: number): string => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    const token = (expires: string): string => `token_command = ["print-token"]\ntoken_expires = "${expires}"`;
    const plenty = await setup({ secrets: token(day(200)) });
    expect(line(plenty.lines, "Proton Pass:")).toBe("  ok   Proton Pass: the token signs in");
    expect(line(plenty.lines, "Proton Pass token")).toMatch(
      /^  ok   Proton Pass token: (199|200) days left \(expires \d{1,2} \w{3} \d{4}\)$/,
    );
    const few = await setup({ secrets: token(day(10)) });
    expect(line(few.lines, "Proton Pass token")).toMatch(
      /^  FIX  Proton Pass token: (9|10) days left \(expires \d{1,2} \w{3} \d{4}\) → `setup\.ts add secrets --renew y`, your own Proton Pass session unlocked$/,
    );
    expect(few.code).toBe(1);
  });

  test("no profile: the fix is the one command that begins one, and only what that command needs is asked of the machine", async () => {
    const dir = tempDir();
    fakeBin(dir, "pass-cli", PASS_CLI);
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, CALLS: join(dir, "calls") });
    const lines = r.out.trim().split("\n");
    expect(line(lines, "profile")).toMatch(/^  FIX  profile: no profile at .*profile\.toml → `setup\.ts add forwarder`$/);
    expect(line(lines, "pass-cli")).toBe("  ok   pass-cli: 9.8.7");
    // A mailbox's programs are asked for once there is a mailbox: a first filing from an invoice PDF runs neither.
    expect(lines.filter((l) => /himalaya|pdftotext/.test(l))).toEqual([]);
    expect(lines.at(-1)).toBe("1 to fix.");
    expect(r.code).toBe(1);
  });

  test("no profile and no password manager's program: one fix, with the command that installs each", async () => {
    const dir = tempDir();
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir });
    expect(line(r.out.trim().split("\n"), "password manager")).toBe(
      `  FIX  password manager: neither pass-cli nor op nor bw is installed → ${["pass-cli", "op", "bw"].map((cli) => installFirst(cli, process.platform, () => false)).join(", or ")}`,
    );
  });

  test("a part the profile leaves out is a note saying what adds it, never a fix", async () => {
    const dir = tempDir();
    fakeBin(dir, "op", `case "$*" in --version) echo "9.8.7";; "vault list"*) echo "[]";; *) exit 1;; esac`);
    writeFileSync(join(dir, "profile.toml"), '[secrets]\nmanager = "1password"\n');
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
    const lines = r.out.trim().split("\n");
    expect(line(lines, "mailboxes")).toBe(
      "  --   mailboxes: none set up: an invoice PDF handed over needs none (`setup.ts add mailbox <address>` adds one)",
    );
    expect(line(lines, "Amazon")).toBe("  --   Amazon: not set up: its orders come from mail or a PDF (`setup.ts add amazon` adds it)");
  });

  test("a mailbox read through the session's Gmail tools is a note, and needs no himalaya", async () => {
    const dir = tempDir();
    fakeBin(dir, "op", `case "$*" in --version) echo "9.8.7";; "vault list"*) echo "[]";; *) exit 1;; esac`);
    fakeBin(dir, "pdftotext", `echo "pdftotext version 9.8.7" >&2`);
    writeFileSync(
      join(dir, "profile.toml"),
      '[secrets]\nmanager = "1password"\n\n[[mailboxes]]\nname = "gmail"\nthrough = "gmail-tools"\nuser = "ana@gmail.com"\n',
    );
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
    const lines = r.out.trim().split("\n");
    expect(line(lines, "gmail")).toBe(
      "  --   gmail: read through the session's own Gmail tools, which only the session can call (`mail.ts find` asks it to)",
    );
    expect(line(lines, "pdftotext")).toBe("  ok   pdftotext: 9.8.7");
    expect(r.out).not.toContain("himalaya");
    expect(r.out).not.toContain("ana@gmail.com");
  });

  test("the manager's program is the profile's: with 1Password, op is asked and pass-cli never", async () => {
    const dir = tempDir();
    fakeBin(dir, "op", `case "$*" in --version) echo "9.8.7";; "vault list"*) echo "[]";; *) exit 1;; esac`);
    writeFileSync(join(dir, "profile.toml"), '[secrets]\nmanager = "1password"\n');
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
    // No add-on, Amazon login or mailbox: nothing in this profile uses a browser, so none is asked about.
    expect(r.out.trim().split("\n").slice(1, 4)).toEqual([
      expect.stringMatching(/^  ok   bun: /),
      "  ok   op: 9.8.7",
      "  ok   1Password: its app answers",
    ]);
  });

  test("a profile with no forwarder is a fix naming the command that adds one: nothing can be filed with it", async () => {
    const dir = tempDir();
    fakeBin(dir, "op", `case "$*" in --version) echo "9.8.7";; "vault list"*) echo "[]";; *) exit 1;; esac`);
    writeFileSync(join(dir, "profile.toml"), '[secrets]\nmanager = "1password"\n');
    const r = await runScript("doctor.ts", [], { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") });
    const lines = r.out.trim().split("\n");
    expect(line(lines, "forwarders")).toBe("  FIX  forwarders: none is set up to file through → `setup.ts add forwarder`");
    expect(lines.at(-1)).toBe("1 to fix.");
    expect(r.code).toBe(1);
  });

  test("a profile the scripts refuse is a fix in the refusal's words", async () => {
    const t = await setup({ secrets: 'tokn_command = ["x"]' });
    expect(line(t.lines, "profile")).toBe(
      '  FIX  profile: secrets: unknown key "tokn_command" (known: manager, token_command, token_expires, account)',
    );
    expect(t.code).toBe(1);
  });

  test("an installed plugin older than its source is a fix with the update command, unless its source loads in place", async () => {
    const dir = tempDir();
    const source = join(dir, "source");
    mkdirSync(join(source, ".claude-plugin"), { recursive: true });
    writeFileSync(join(source, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "amanati", version: "9.9.9" }));
    writeFileSync(
      join(source, ".claude-plugin", "marketplace.json"),
      JSON.stringify({ name: "market", plugins: [{ name: "amanati", source: "./" }] }),
    );
    const t = await setup({ env: { CLAUDE_CONFIG_DIR: join(dir, "claude") } });
    expect(t.lines.some((l) => l.includes("plugin"))).toBe(false);
    mkdirSync(join(dir, "claude", "plugins"), { recursive: true });
    writeFileSync(
      join(dir, "claude", "plugins", "installed_plugins.json"),
      JSON.stringify({
        version: 2,
        plugins: { "amanati@market": [{ scope: "local", projectPath: "/somewhere/Notes", version: "9.9.8" }] },
      }),
    );
    const addedFrom = (kind: string) =>
      writeFileSync(
        join(dir, "claude", "plugins", "known_marketplaces.json"),
        JSON.stringify({ market: { source: { source: kind }, installLocation: source } }),
      );
    addedFrom("github");
    const again = await setup({ env: { CLAUDE_CONFIG_DIR: join(dir, "claude") } });
    expect(line(again.lines, "plugin")).toBe(
      "  FIX  plugin: Claude Code runs 9.9.8 in Notes, its source is 9.9.9 → claude plugin update amanati@market --scope local, from that project; a session already open runs the older copy until restarted",
    );
    expect(again.code).toBe(1);

    // the same record, its marketplace a local folder: that folder is what loads, so nothing is behind
    addedFrom("directory");
    const local = await setup({ env: { CLAUDE_CONFIG_DIR: join(dir, "claude") } });
    expect(line(local.lines, "plugin")).toBe(`  ok   plugin: Claude Code loads 9.9.9 in Notes, in place from ${source}`);
  });
});

describe("tokenVerdict", () => {
  const A_TOKEN = { command: ["print-token"], sessionDir: "/unused" };
  const NO_TOKEN = { manager: "proton-pass", token: null } as const;
  const PROTON_TOKEN = { manager: "proton-pass", token: A_TOKEN } as const;

  test("a 1Password service account's token is named as that, and its fix is the user's: setup renews no such token", () => {
    expect(tokenVerdict({ manager: "1password", token: A_TOKEN }, "2026-11-24", NOW)).toEqual({
      state: "fix",
      name: "1Password token",
      fact: "expired on 24 Nov 2026",
      fix: "make the service account a new token and put it where secrets.token_command reads it, then record its day: `setup.ts add secrets --expires <day>`",
    });
  });

  const NOW = Date.parse("2026-11-25T12:00:00Z");

  test("no token, no line", () => {
    expect(tokenVerdict(NO_TOKEN, null, NOW)).toBeNull();
  });

  test("a token with no day recorded is a note naming setup", () => {
    expect(tokenVerdict(PROTON_TOKEN, null, NOW)).toEqual({
      state: "note",
      name: "Proton Pass token",
      fact: "its expiry is not recorded (`setup.ts add secrets` records it)",
    });
  });

  test("a token that is an unlocked session has no day to record: no line", () => {
    expect(tokenVerdict({ manager: "bitwarden", token: A_TOKEN }, null, NOW)).toBeNull();
  });

  test("thirty days is still fine, twenty-nine is a fix, a past day says expired", () => {
    expect(tokenVerdict(PROTON_TOKEN, "2026-12-25", NOW)).toMatchObject({ state: "ok", fact: "30 days left (expires 25 Dec 2026)" });
    expect(tokenVerdict(PROTON_TOKEN, "2026-12-24", NOW)).toMatchObject({ state: "fix", fact: "29 days left (expires 24 Dec 2026)" });
    expect(tokenVerdict(PROTON_TOKEN, "2026-11-26", NOW)).toMatchObject({ state: "fix", fact: "1 day left (expires 26 Nov 2026)" });
    expect(tokenVerdict(PROTON_TOKEN, "2026-11-25", NOW)).toMatchObject({ state: "fix", fact: "0 days left (expires 25 Nov 2026)" });
    expect(tokenVerdict(PROTON_TOKEN, "2026-11-24", NOW)).toMatchObject({ state: "fix", fact: "expired on 24 Nov 2026" });
  });
});

describe("pluginVerdicts", () => {
  const install = (version: string, scope = "user", projectPath?: string) => ({
    scope,
    version,
    ...(projectPath === undefined ? {} : { projectPath }),
  });

  test("the installed version equal to the source's is ok, per install", () => {
    expect(pluginVerdicts("p", { "p@m": [install("1.2.0"), install("1.1.0", "local", "/a/Vault")] }, { m: { version: "1.2.0" } })).toEqual([
      { state: "ok", name: "plugin", fact: "Claude Code runs 1.2.0, as its source" },
      {
        state: "fix",
        name: "plugin",
        fact: "Claude Code runs 1.1.0 in Vault, its source is 1.2.0",
        fix: "claude plugin update p@m --scope local, from that project; a session already open runs the older copy until restarted",
      },
    ]);
  });

  test("a source loaded in place is what runs, whatever version the install recorded", () => {
    const installs = { "p@m": [install("1.2.0"), install("1.1.0", "local", "/a/Vault")] };
    expect(pluginVerdicts("p", installs, { m: { version: "1.2.0", folder: "/code/p" } })).toEqual([
      { state: "ok", name: "plugin", fact: "Claude Code loads 1.2.0, in place from /code/p" },
      { state: "ok", name: "plugin", fact: "Claude Code loads 1.2.0 in Vault, in place from /code/p" },
    ]);
  });

  test("another plugin's installs are not this one's, and a source that cannot be read is a note", () => {
    expect(pluginVerdicts("p", { "q@m": [install("0.1.0")], "p@gone": [install("1.0.0")] }, {})).toEqual([
      { state: "note", name: "plugin", fact: "Claude Code runs 1.0.0; its source (marketplace gone) could not be read" },
    ]);
  });
});

describe("a check alone", () => {
  const source = (parcels: ParcelSource["parcels"]): ParcelSource => ({ parcels }) as ParcelSource;
  const profile = (over: Partial<Profile>): Profile =>
    ({
      secrets: { manager: "proton-pass", token: null },
      mailboxes: [],
      amazon: null,
      browser: { cdpUrl: "http://127.0.0.1:1", chromium: "/nowhere" },
      ...over,
    }) as Profile;

  test("an expected failure is a fix in its own words; anything else is a bug and is thrown", async () => {
    expect(
      await forwarder(
        "Shipper",
        source(async () => {
          throw new ParcelError("refused the sign-in");
        }),
      ),
    ).toEqual({ state: "fix", name: "Shipper", fact: "refused the sign-in" });
    expect(
      forwarder(
        "Shipper",
        source(async () => {
          throw new TypeError("a bug");
        }),
      ),
    ).rejects.toThrow(TypeError);
  });

  test("a Chromium running without its port is a fix: quit it, the scripts start it with the port", async () => {
    expect(
      await browser(
        profile({ amazon: { login: "x/y" }, browser: { cdpUrl: "http://127.0.0.1:9000", chromium: "/nowhere" } }),
        async () => "no-port",
        true,
        "darwin",
      ),
    ).toEqual({
      state: "fix",
      name: "Chromium",
      fact: "running without its debugging port",
      fix: "quit it (⌘Q); the scripts start it with --remote-debugging-port=9000",
    });
    expect(
      await browser(
        profile({ amazon: { login: "x/y" }, browser: { cdpUrl: "http://127.0.0.1:9000", chromium: "/nowhere" } }),
        async () => "no-port",
        true,
        "linux",
      ),
    ).toMatchObject({ fix: "quit it; the scripts start it with --remote-debugging-port=9000" });
  });

  // D14: Chrome refuses the port only on its default profile; a profile of its own adds one state, the
  // port answered from another profile.
  test("a browser on a profile of its own is named as the user knows it, with that profile", async () => {
    const app = join(tempDir(), "Google Chrome.app", "Contents", "MacOS");
    mkdirSync(app, { recursive: true });
    const chrome = join(app, "Google Chrome");
    writeFileSync(chrome, "");
    const own = (chromium: string): Profile =>
      profile({ amazon: { login: "x/y" }, browser: { cdpUrl: "http://127.0.0.1:9000", chromium, userDataDir: "/data/amanati/browser" } });

    expect(await browser(own(chrome), async () => "answers")).toEqual({
      state: "ok",
      name: "Google Chrome",
      fact: "answers on port 9000, on its own profile",
    });
    expect(await browser(own(chrome), async () => "stopped")).toEqual({
      state: "note",
      name: "Google Chrome",
      fact: "not running (the scripts start it on its own profile, with port 9000)",
    });
    expect(await browser(own("/usr/bin/brave-browser"), async () => "no-port", true, "darwin")).toEqual({
      state: "fix",
      name: "Brave",
      fact: "its window on its own profile is running without its debugging port",
      fix: "quit it (⌘Q); the scripts start it with --remote-debugging-port=9000",
    });
    expect(await browser(own(chrome), async () => "another", true, "darwin")).toEqual({
      state: "fix",
      name: "Google Chrome",
      fact: "port 9000 answers from a browser on another profile, not its own",
      fix: "quit it (⌘Q); the scripts start Google Chrome on its own profile, with port 9000",
    });
    expect(await browser(own("/nowhere/microsoft-edge"), async () => "stopped")).toEqual({
      state: "fix",
      name: "Microsoft Edge",
      fact: "nothing answers on port 9000 and there is no binary at /nowhere/microsoft-edge",
      fix: "`setup.ts add amazon --browser <path>` names the binary of one you have",
    });
  });

  test("the browser is asked about only when a part uses it: its port for an add-on or Amazon, its binary alone for mail", async () => {
    const never = async (): Promise<never> => {
      throw new Error("the port was asked");
    };
    const mailbox = { name: "mail", search: ["INBOX"] } as Profile["mailboxes"][number];
    expect(await browser(profile({}), never)).toBeNull();
    // The profile's binary gone, the first browser found prints (a Mac's Chrome, a Linux PATH's
    // Chromium); none found is a program to install, which `setup.ts install` does.
    const apps = tempDir();
    const none = { AMANATI_APPLICATIONS: apps, PATH: tempDir() };
    expect(await browser(profile({ mailboxes: [mailbox] }), never, false, "darwin", none)).toEqual({
      state: "fix",
      name: BREWED_BROWSER,
      fact: "not installed",
      fix: install(BREWED_BROWSER, "darwin"),
    });
    expect(await browser(profile({ mailboxes: [mailbox] }), never, false, "linux", none)).toEqual({
      state: "fix",
      name: "chromium",
      fact: "not installed",
      fix: install("chromium", "linux"),
    });
    const chrome = join(apps, "Google Chrome.app", "Contents", "MacOS");
    mkdirSync(chrome, { recursive: true });
    fakeBin(chrome, "Google Chrome", "exit 0");
    expect(await browser(profile({ mailboxes: [mailbox] }), never, false, "darwin", none)).toEqual({
      state: "ok",
      name: "Google Chrome",
      fact: "its binary is there, to print mail as invoices",
    });
    fakeBin(none.PATH, "chromium", "exit 0");
    expect(await browser(profile({ mailboxes: [mailbox] }), never, false, "linux", none)).toEqual({
      state: "ok",
      name: "Chromium",
      fact: "its binary is there, to print mail as invoices",
    });
    expect(
      await browser(profile({ mailboxes: [mailbox], browser: { cdpUrl: "http://127.0.0.1:1", chromium: process.execPath } }), never),
    ).toEqual({ state: "ok", name: "Chromium", fact: "its binary is there, to print mail as invoices" });
    expect(await browser(profile({ amazon: { login: "x/y" } }), async () => "answers")).toMatchObject({
      state: "ok",
      fact: "answers on port 1",
    });
  });
});

test("versionIn: the first dotted number a --version prints", () => {
  expect(versionIn("himalaya v2.2.1 +imap +gmail")).toBe("2.2.1");
  expect(versionIn("Proton Pass CLI 2.7.1 (unknown)")).toBe("2.7.1");
  expect(versionIn("pdftotext version 26.02\nCopyright")).toBe("26.02");
  expect(versionIn("no number")).toBe("");
});

test("render: ok, a fix with its arrow, a note; then the count", () => {
  expect(
    render([
      { state: "ok", name: "a", fact: "fine" },
      { state: "fix", name: "b", fact: "broken", fix: "mend it" },
      { state: "fix", name: "c", fact: "refused" },
      { state: "note", name: "d", fact: "stopped" },
    ]),
  ).toEqual(["  ok   a: fine", "  FIX  b: broken → mend it", "  FIX  c: refused", "  --   d: stopped"]);
});
