// doctor.ts end to end with a [sheet], sealed as the skill's own doctor tests are: the sheet's line,
// "Google", asked of a stand-in Chromium's export. Then that check alone.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { amazon } from "../../amanati/scripts/checks.ts";
import type { Profile } from "../../amanati/scripts/profile.ts";
import { startFakeBoxette, writes, type FakeState } from "../../amanati/tests/fake-boxette.ts";
import { CSV_TYPE, HTML_TYPE, startFakeChromium, toCsv, type FakeChromium } from "../../amanati/tests/fake-chromium.ts";
import { fakeBin, passItem, runScript, secret, tempDir } from "../../amanati/tests/harness.ts";
import { google } from "../scripts/sheet-doctor.ts";

const PASSWORD = secret("invented-password");
const PLANNER_GID = 11;
const PASS_CLI = `echo "pass-cli $*" >> "$CALLS"
case "$*" in --version) echo "Proton Pass CLI 9.8.7 (stand-in)";; *"--item-title Boxette "*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://boxette.ge"] })}';; *"--item-title Mail "*) echo '${passItem({ email: "someone@example.test", password: PASSWORD })}';; *"--item-title Second "*) echo '${passItem({ username: "other@example.test", password: PASSWORD })}';; "vault list"*) echo '{"vaults":[]}';; *) exit 1;; esac`;
// Every folder answers one envelope, bar the folder named in $BROKEN.
const HIMALAYA = `case "$*" in --version) echo "himalaya v9.8.7 +imap"; exit 0;; esac
echo "$*" >> "$CALLS"
m=""; prev=""; for a in "$@"; do if [ "$prev" = "-m" ]; then m="$a"; fi; prev="$a"; done
if [ -n "$BROKEN" ] && [ "$m" = "$BROKEN" ]; then echo "Error: cannot select mailbox $m" >&2; exit 1; fi
echo '{"envelopes":[{"id":"1"}]}'`;
// As the real one: -v prints the version on standard error, and any other word is a file to open.
const PDFTOTEXT = `case "$1" in -v) echo "pdftotext version 9.8.7" >&2;; *) echo "I/O Error: Couldn't open file '$1'" >&2;; esac`;

// What Amazon's page probe answers: an order list when signed in, the sign-in's email step when not.
const amazonPage = (host: string, signedIn: boolean) => ({
  host: `www.${host}`,
  path: signedIn ? "/your-orders/orders" : "/ap/signin",
  visible: signedIn ? [] : ["#ap_email"],
  text: "",
});

let stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
});

type Options = { noAmazon?: boolean; bins?: Record<string, string | null>; env?: Record<string, string>; secrets?: string; signedOut?: string[]; sheet?: { type: string; body: string; status?: number } | null; browser?: boolean; binary?: boolean; api?: string; cachedToken?: boolean };

async function setup(o: Options = {}) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels: [{ shipmentId: 1, commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY", onlineShop: "shop.example", declaredUsd: "20.00", isDeclared: true, services: [113, 209], trCode: null, description: "", shipmentTypeId: 3 }] };
  const boxette = startFakeBoxette(state);
  const chromium: FakeChromium = startFakeChromium();
  stops.push(boxette.stop, chromium.stop);
  if (o.sheet !== null) {
    chromium.exports.set(PLANNER_GID, o.sheet ?? { type: CSV_TYPE, body: toCsv([["Name"]]) });
  }

  let navigated = "";
  chromium.evaluate = (expression) => {
    if (expression === "location.href") {
      return undefined;
    }

    navigated = String(chromium.sent.findLast((s) => s.method === "Page.navigate")?.params.url ?? "");
    const host = new URL(navigated).hostname.replace(/^www\./, "");
    return amazonPage(host, !(o.signedOut ?? []).includes(host));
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
    mkdirSync(join(dir, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(dir, ".cache", "amanati", "boxette.json"), JSON.stringify({ token: "t", at: new Date().toISOString() }));
  }

  writeFileSync(join(dir, "profile.toml"), `[secrets]
manager = "proton-pass"
${o.secrets ?? ""}

[browser]
cdp_url = "${o.browser === false ? "http://127.0.0.1:1" : chromium.url}"
chromium = "${join(dir, o.binary ? "chromium-binary" : "no-such-chromium")}"

[sheet]
spreadsheet_id = "SHEET"
planner_gid = ${PLANNER_GID}
incoming_gid = 22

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
lane = "Boxette 🇺🇸"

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
`.replace(o.noAmazon ? '[amazon]\nlogin = "Test/Amazon"\n\n' : "\n\n\n\n", ""));
  const calls = join(dir, "calls");
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), CALLS: calls, ...o.env };
  const run = await runScript("doctor.ts", [], env);
  const lines = run.out.trim().split("\n");
  return { ...run, lines, dir, boxette, chromium, calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [] };
}

const line = (lines: string[], name: string): string => lines.find((l) => l.slice(7).startsWith(name)) ?? `no line for ${name}`;

describe("doctor.ts", () => {
  test("everything answers: a line each in the order things depend on, exit 0, and nothing written or brought forward", async () => {
    const t = await setup();
    expect(t.err).toBe("");
    expect(t.lines[0]).toMatch(/^doctor — \d{1,2} \w{3} \d{4}, \d{1,2}:\d{2} [AP]M$/);
    expect(t.lines.slice(1)).toEqual([
      expect.stringMatching(/^  ok   bun: \d+\.\d+/),
      "  ok   pass-cli: 9.8.7",
      "  ok   himalaya: 9.8.7",
      "  ok   pdftotext: 9.8.7",
      expect.stringMatching(/^  ok   Chromium: answers on port \d+$/),
      "  ok   Proton Pass: your own session answers",
      "  ok   Boxette: signed in, 1 parcel read",
      "  ok   mail: 2 folders answer",
      "  ok   second: 1 folder answers",
      "  ok   Google: the sheet answers",
      "  ok   amazon.com: signed in",
      "  ok   amazon.co.uk: signed in",
      "  ok   amazon.de: signed in",
      "  ok   amazon.es: signed in",
      "All good.",
    ]);
    expect(t.code).toBe(0);
    expect(writes(t.boxette.requests)).toEqual([]);
    expect(t.chromium.sent.some((s) => s.method === "Page.bringToFront")).toBe(false);
    // Each Amazon site's order list was the page opened.
    expect(t.chromium.sent.filter((s) => s.method === "Page.navigate" && String(s.params.url).includes("amazon")).map((s) => s.params.url)).toEqual([
      "https://www.amazon.com/your-orders/orders", "https://www.amazon.co.uk/your-orders/orders", "https://www.amazon.de/your-orders/orders", "https://www.amazon.es/your-orders/orders",
    ]);
    // One listing of one envelope per searched folder.
    expect(t.calls.filter((c) => c.includes("envelope list")).sort()).toEqual([
      expect.stringMatching(/-a mail --json envelope list -m All Mail -s 1$/),
      expect.stringMatching(/-a mail --json envelope list -m Trash -s 1$/),
      expect.stringMatching(/-a second --json envelope list -m INBOX -s 1$/),
    ]);
  });

  test("a profile with a sheet and no Amazon login still needs the browser: its port is asked, then Google", async () => {
    const t = await setup({ noAmazon: true });
    expect(t.lines.filter((l) => /Chromium|Google|amazon/.test(l))).toEqual([expect.stringMatching(/^  ok   Chromium: answers on port \d+$/), "  ok   Google: the sheet answers"]);
    expect(t.code).toBe(0);
  });

  test("Google's sign-in page in place of the cells is a fix, and no tab is brought forward", async () => {
    const t = await setup({ sheet: { type: HTML_TYPE, body: "<html>Sign in</html>" } });
    expect(line(t.lines, "Google")).toBe("  FIX  Google: the sheet answers with a page, not its cells → sign in to Google in that Chromium (sheet.ts plan opens the sign-in and waits), or the signed-in account cannot open the sheet");
    expect(t.chromium.sent.some((s) => s.method === "Page.bringToFront")).toBe(false);
    expect(t.code).toBe(1);
  });

  test("an export that fails is a fix with its status", async () => {
    const t = await setup({ sheet: { type: HTML_TYPE, body: "<html>Error</html>", status: 500 } });
    expect(line(t.lines, "Google")).toBe("  FIX  Google: the sheet's export answered HTTP 500");
  });

  test("no browser on the port and no binary: one fix, and Google and Amazon are not asked", async () => {
    const t = await setup({ browser: false });
    expect(line(t.lines, "Chromium")).toMatch(/^  FIX  Chromium: nothing answers on port 1 and there is no binary at .*no-such-chromium → install Chromium \(.*\), or set \[browser\] chromium in the profile to the binary of one you have$/);
    expect(line(t.lines, "Google")).toBe("  --   Google: not checked (no browser answers)");
    expect(line(t.lines, "Amazon")).toBe("  --   Amazon: not checked (no browser answers)");
  });
});

describe("a check alone", () => {
  const profile = (over: Partial<Profile>): Profile => ({ secrets: { manager: "proton-pass", token: null }, mailboxes: [], amazon: null, parts: new Map(), browser: { cdpUrl: "http://127.0.0.1:1", chromium: "/nowhere" }, ...over } as Profile);

  test("a profile with no sheet and no Amazon login asks neither, and opens no tab", async () => {
    expect(await google(profile({}))).toBeNull();
    expect(await amazon(profile({}))).toEqual([]);
  });
});
