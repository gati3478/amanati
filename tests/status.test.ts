// status.ts end to end: the fake Boxette's parcels, the ledger, the stored results.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "./fake-boxette.ts";
import { type ExportAnswer, HTML_TYPE, startFakeChromium } from "./fake-chromium.ts";
import { fakeBin, himalayaBin, ledgerFile, passItem, PLUGIN_ROOT, runScript, secret, tempDir } from "./harness.ts";
import { ADDON_ID } from "./addon-words.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
// No browser answers and none can be started: no run here reaches the user's Chromium.
const NO_BROWSER = '\n[browser]\ncdp_url = "http://127.0.0.1:1"\nchromium = "/nonexistent/chromium"\n';
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

// `browser`: the profile's [browser] table, given the run's folder.
async function setup(parcels: Record<string, unknown>[], browser: (dir: string) => string = () => NO_BROWSER) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels };
  const fake = startFakeBoxette(state);
  stop = fake.stop;
  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(join(dir, "profile.toml"), `${readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`)}${browser(dir)}`);
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_APPLICATIONS: join(dir, "Applications") };
  return { fake, dir, run: (args: string[]) => runScript("status.ts", args, env) };
}

const listed = (over: Record<string, unknown>) => ({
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
  ...over,
});

test("what needs the user, most urgent first, then how old each stored source is; nothing is written at the forwarder", async () => {
  const t = await setup([
    listed({ shipmentId: 5, commonStatusCode: "COMMON_STATUS_READY_FOR_PICKUP", isPaid: false }),
    listed({ shipmentId: 6 }),
  ]);
  writeFileSync(
    ledgerFile(t.dir),
    `${JSON.stringify({ at: "2026-11-10T10:00:00Z", forwarder: "boxette", parcel: 5, event: "create", trackCode: null, currency: "USD", declared: 2000, lines: [] })}\n`,
  );
  const r = await t.run([]);
  expect(r.err).toBe("");
  expect(r.code).toBe(0);
  const lines = r.out.trim().split("\n");
  expect(lines[1]).toContain("shop.example: in Tbilisi with freight unpaid");
  expect(lines[2]).toContain("parcel 6 (shop.example): no order on record");
  expect(r.out).toContain("mail never searched");
  expect(r.out).not.toContain("Nothing needs you");
  expect(writes(t.fake.requests)).toEqual([]);
});

test("a parcel under a code its order was filed with before is named as that order, by status and on the page it writes", async () => {
  const CODE = "9300120111400000001234";
  const t = await setup([
    listed({ shipmentId: 6, trCode: "BXN0000000001" }),
    listed({
      shipmentId: 5,
      commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
      trCode: `42019720${CODE}`,
      onlineShop: "",
      isDeclared: false,
      declaredUsd: null,
    }),
  ]);
  const LINES = [{ key: "widgets.example #5150 /1", title: "Widget", qty: 1, paid: 2000, declared: 2000 }];
  const row = (parcel: number, event: string, trackCode: string, lines: unknown[]) =>
    `${JSON.stringify({ at: "2026-12-28T10:00:00Z", forwarder: "boxette", parcel, event, trackCode, currency: "USD", declared: 2000, lines })}\n`;
  writeFileSync(ledgerFile(t.dir), row(4, "create", CODE, LINES) + row(6, "update", "BXN0000000001", LINES) + row(4, "delete", CODE, []));
  const SAID =
    "arrived as widgets.example #5150, by the track code that order was filed under before; it is on record as boxette:6, a box that came under another code";
  const r = await t.run([]);
  expect(r.err).toBe("");
  expect(r.out).toContain(
    `  parcel 5: ${SAID} \u2014 build its spec from widgets.example's order mail (\`mail.ts find --from widgets.example\`), then \`boxette.ts update 5 spec.json --replaces 6\` (a preview until --yes)`,
  );
  expect(readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8")).toContain(SAID);
});

test("a parcel on record too long, which its forwarder does not date, is raised by status and on the page it writes, an update since or not", async () => {
  const t = await setup([listed({ shipmentId: 7, commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE" })]);
  const filed = (at: string, event: string) =>
    JSON.stringify({ at, forwarder: "boxette", parcel: 7, event, trackCode: null, currency: "USD", declared: 2000, lines: [] });
  writeFileSync(ledgerFile(t.dir), `${filed("2026-01-05T10:00:00Z", "create")}\n${filed(new Date().toISOString(), "update")}\n`);
  const r = await t.run([]);
  expect(r.out).toMatch(/shop\.example: on record for \d+ days \(since 5 Jan\) and still expected: ask the shop where it is/);
  const page = JSON.parse(readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8"));
  expect(page.todo.rows.map((x: { kind: string }) => x.kind)).toContain("stuck");
});

const LIST = "shipment/get-shipment-list";
const listReads = (requests: { path: string }[]): number => requests.filter((r) => r.path === LIST).length;

test("status writes the dashboard from the lists it reads, reading each no more than a refresh does", async () => {
  const t = await setup([listed({ shipmentId: 6 })]);
  const r = await t.run([]);
  expect(r.code).toBe(0);
  const folder = join(t.dir, ".cache", "amanati", "dashboard");
  expect(JSON.parse(readFileSync(join(folder, "dashboard.json"), "utf8")).parcels.rows).toHaveLength(1);
  expect(readFileSync(join(folder, "dashboard.html"), "utf8")).toStartWith("<!doctype html>");
  expect(r.out).toMatch(/\(mail never searched; dashboard as of [^;)]+\)/);

  const byStatus = listReads(t.fake.requests);
  const before = t.fake.requests.length;
  await runScript("dashboard.ts", ["refresh"], { PATH: t.dir, HOME: t.dir, AMANATI_PROFILE: join(t.dir, "profile.toml") });
  expect(byStatus).toBe(listReads(t.fake.requests.slice(before)));
});

test("a dashboard status cannot write is one line; what needs the user is still said, and status succeeds", async () => {
  const track = "1Z9990001999";
  const t = await setup([listed({ shipmentId: 7, trCode: track })]);
  writeFileSync(
    ledgerFile(t.dir),
    `${JSON.stringify({ at: "2026-11-10T10:00:00Z", forwarder: "boxette", parcel: 7, event: "create", trackCode: track, currency: "USD", declared: 2000, lines: [{ key: "shop.example #1 /1", title: `Umbrella, tracked ${track}`, qty: 1, paid: 2000, declared: 2000 }] })}\n`,
  );
  const r = await t.run([]);
  expect(r.code).toBe(0);
  expect(r.err).toBe(
    "status: dashboard not written: parcels row 1 name: a full track code (…1999); lines row 1 title: a full track code (…1999). Fix the text at its source, then refresh again\n",
  );
  expect(r.out.split("\n")[0]).toStartWith("What needs you — ");
  expect(r.out).toContain("dashboard never refreshed");
});

// What the plugin's Stop hook holds a session by (tests/hook.test.ts): the moment printed here, in
// the cache status wrote to, wherever the environment puts that cache.
test("the moment status prints of a dashboard to hand over is what the stop hook holds that session by", async () => {
  const t = await setup([]);
  const hook = join(PLUGIN_ROOT, "hooks", "stop.sh");
  // A relative XDG_CACHE_HOME is bun's own cache folder too: off, or bun writes it into the working folder.
  for (const more of [{}, { XDG_CACHE_HOME: join(t.dir, "xdg") }, { XDG_CACHE_HOME: "relative", BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }]) {
    const env = { PATH: t.dir, HOME: t.dir, AMANATI_PROFILE: join(t.dir, "profile.toml"), ...more };
    const r = await runScript("status.ts", [], env);
    const line = r.out.trim().split("\n").at(-1)!;
    expect(line).toMatch(/^dashboard written \S+, to hand over$/);
    writeFileSync(join(t.dir, "t.jsonl"), `${JSON.stringify({ type: "tool_result", content: r.out })}\n`);
    const held = Bun.spawnSync(["/bin/sh", hook], {
      env: { ...env, PATH: "/usr/bin:/bin" },
      stdin: Buffer.from(JSON.stringify({ hook_event_name: "Stop", stop_hook_active: false, transcript_path: join(t.dir, "t.jsonl") })),
    });
    expect(held.stdout.toString()).toContain('"decision":"block"');
  }
});

test("a page declined: status prints no moment to hand over, and --json carries one only while a page waits", async () => {
  const t = await setup([]);
  const json = JSON.parse((await t.run(["--json"])).out);
  expect(json.handOver).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  writeFileSync(join(t.dir, "profile.toml"), `${readFileSync(join(t.dir, "profile.toml"), "utf8")}\n[dashboard]\nartifact = false\n`);
  expect((await t.run([])).out).not.toContain("to hand over");
  expect(JSON.parse((await t.run(["--json"])).out)).not.toHaveProperty("handOver");
});

test("nothing to do, and every source fresh: says so plainly", async () => {
  const t = await setup([]);
  const at = new Date().toISOString();
  const cache = join(t.dir, ".cache", "amanati");
  (await import("node:fs")).mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "state.json"), JSON.stringify({ mail: { at, unfiled: [] }, dashboard: { at } }));
  const r = await t.run([]);
  expect(r.out.trim().split("\n")[1]).toBe("Nothing needs you.");
});

test("--json gives the items and the sources", async () => {
  const t = await setup([listed({ shipmentId: 6 })]);
  const r = await t.run(["--json"]);
  expect(JSON.parse(r.out)).toMatchObject({ items: [{ kind: "ledger-gap" }], sources: expect.any(Array) });
});

test("--all runs the mail search, and what it says reaches the user as it says it; with no add-on, none's plan", async () => {
  const t = await setup([]);
  const r = await t.run(["--all"]);
  expect(r.code).toBe(0);
  const lines = r.err.split("\n");
  expect(lines).toContain("mail: could not reach Proton Pass: pass-cli exited 1");
  expect(r.err).toContain("status: mail.ts find failed; its items are as last stored");
  expect(r.err).not.toContain(ADDON_ID);
  expect(r.out).toContain("What needs you");
  expect(r.out).not.toContain(`${ADDON_ID} never planned`);
});

test("--all searches mail from a month back by the machine's own day", async () => {
  const t = await setup([]);
  const calls = join(t.dir, "calls");
  const item = passItem({ email: "someone@example.test", username: "someone@proton.test", password: PASSWORD });
  fakeBin(t.dir, "pass-cli", `case "$*" in "item view"*) echo '${item}';; esac`);
  fakeBin(t.dir, "himalaya", himalayaBin(`echo "$*" >> "${calls}"; echo '{"envelopes":[]}'`));
  // 1:30 AM on 18 Dec in Tbilisi, still 17 Dec in UTC.
  await runScript("status.ts", ["--all"], {
    PATH: t.dir,
    HOME: t.dir,
    AMANATI_PROFILE: join(t.dir, "profile.toml"),
    BUN_OPTIONS: `--preload ${join(import.meta.dir, "fake-clock.ts")}`,
    FAKE_NOW: "2026-12-17T21:30:00Z",
    TZ: "Asia/Tbilisi",
  });
  const searches = readFileSync(calls, "utf8")
    .split("\n")
    .filter((c) => c.includes(" envelope search "));
  expect(searches.length).toBeGreaterThan(0);
  expect(searches.filter((c) => !c.endsWith(" date:2026-11-18.."))).toEqual([]);
});

// status starts the mail search in its own folder, which may be a project's: the search starts bun
// with BUN_FLAGS too, or that folder's .env stops it.
test("--all from a folder holding a .env: the mail search it starts runs", async () => {
  const t = await setup([]);
  const calls = join(t.dir, "calls");
  const item = passItem({ email: "someone@example.test", username: "someone@proton.test", password: PASSWORD });
  fakeBin(t.dir, "pass-cli", `case "$*" in "item view"*) echo '${item}';; esac`);
  fakeBin(t.dir, "himalaya", himalayaBin(`echo "$*" >> "${calls}"; echo '{"envelopes":[]}'`));
  const project = tempDir();
  writeFileSync(join(project, ".env"), "SOMETHING=1\n");
  const r = await runScript("status.ts", ["--all"], { PATH: t.dir, HOME: t.dir, AMANATI_PROFILE: join(t.dir, "profile.toml") }, project);
  expect(r.err).not.toContain("mail.ts find failed");
  expect(readFileSync(calls, "utf8")).toContain(" envelope search ");
});

// A profile with no add-on, no [dashboard] url and no mailbox: only the local page is a source.
test('a profile without an add-on or mailboxes hears "Nothing needs you." once its dashboard is fresh', async () => {
  const t = await setup([]);
  writeFileSync(
    join(t.dir, "profile.toml"),
    readFileSync(join(t.dir, "profile.toml"), "utf8").replace(/\n\[\[mailboxes\]\][\s\S]*$/, "\n"),
  );
  const cache = join(t.dir, ".cache", "amanati");
  (await import("node:fs")).mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "state.json"), JSON.stringify({ dashboard: { at: new Date().toISOString() } }));
  const r = await t.run([]);
  expect(r.out.trim().split("\n").slice(1)).toEqual([
    "Nothing needs you.",
    expect.stringMatching(/^\(dashboard as of [^;]+\)$/),
    expect.stringMatching(/^dashboard written \S+, to hand over$/),
  ]);
  expect((await t.run(["--all"])).err).toBe("");
});

test("a stored unfiled order filed since is not raised: status reads the ledger as it is now", async () => {
  const t = await setup([listed({ shipmentId: 5, onlineShop: "brandname.com" })]);
  const line = { key: "brandname.com #1001 /1", title: "x", qty: 1, paid: 2000, declared: 2000 };
  writeFileSync(
    ledgerFile(t.dir),
    `${JSON.stringify({ at: "2026-11-10T10:00:00Z", forwarder: "boxette", parcel: 5, event: "create", trackCode: null, currency: "USD", declared: 2000, lines: [line] })}\n`,
  );
  const at = new Date().toISOString();
  const cache = join(t.dir, ".cache", "amanati");
  (await import("node:fs")).mkdirSync(cache, { recursive: true });
  const stored = (order: string, fromName: string) => ({
    order,
    from: `no-reply@${order.split(" #")[0]}`,
    fromName,
    subject: "Your order has shipped",
    date: at,
    account: "gmail",
  });
  writeFileSync(
    join(cache, "state.json"),
    JSON.stringify({ mail: { at, unfiled: [stored("t.shopifyemail.com #1001", "Brand Name"), stored("other.example #2002", "")] } }),
  );
  const r = await t.run(["--json"]);
  expect(
    JSON.parse(r.out)
      .items.filter((i: { kind: string }) => i.kind === "unfiled-mail")
      .map((i: { name: string }) => i.name),
  ).toEqual(["other.example #2002"]);
});

// The token's last day is the profile's, as setup records it: doctor and status both raise it.
test("a Proton Pass token under thirty days from its end is raised, with setup as the way to renew it", async () => {
  const t = await setup([]);
  const base = readFileSync(join(t.dir, "profile.toml"), "utf8");
  const ending = async (ahead: number): Promise<string> => {
    const day = new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    writeFileSync(
      join(t.dir, "profile.toml"),
      base.replace('manager = "proton-pass"\n', `manager = "proton-pass"\ntoken_command = ["print-token"]\ntoken_expires = "${day}"\n`),
    );
    return (await t.run([])).out;
  };

  expect(await ending(10)).toMatch(
    /^  Proton Pass token: (9|10) days left \(expires \d{1,2} \w{3} \d{4}\) — `setup\.ts add secrets --renew y`, your own Proton Pass session unlocked$/m,
  );
  expect(await ending(200)).not.toContain("Proton Pass token");
});

// An ended token usually stops the forwarders' sign-ins first, which once left doctor alone to say it.
test("an expired token is said before any forwarder is signed in to, as the one thing to fix", async () => {
  const t = await setup([]);
  const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  writeFileSync(
    join(t.dir, "profile.toml"),
    readFileSync(join(t.dir, "profile.toml"), "utf8").replace(
      'manager = "proton-pass"\n',
      `manager = "proton-pass"\ntoken_command = ["print-token"]\ntoken_expires = "${day}"\n`,
    ),
  );
  const r = await t.run([]);

  expect(r.code).toBe(1);
  expect(r.err).toMatch(
    /^status: Proton Pass token: expired on \d{1,2} \w{3} \d{4} — `setup\.ts add secrets --renew y`, your own Proton Pass session unlocked\n$/,
  );
  expect(t.fake.requests).toEqual([]);
});

test("a token on its last day still reads", async () => {
  const t = await setup([]);
  const base = readFileSync(join(t.dir, "profile.toml"), "utf8");
  const today = new Date().toISOString().slice(0, 10);
  writeFileSync(
    join(t.dir, "profile.toml"),
    base.replace('manager = "proton-pass"\n', `manager = "proton-pass"\ntoken_command = ["print-token"]\ntoken_expires = "${today}"\n`),
  );
  const last = await t.run([]);
  expect(last.code).toBe(0);
  expect(last.out).toMatch(/^  Proton Pass token: 0 days left/m);
});

// A box YunExpress carried as YT…, declared in advance at Boxette (listed as expected, ledgered),
// that Boxette listed on arrival under the last-mile carrier's code as a second parcel, not declared.
describe("a parcel another carrier took over under a new code", () => {
  const CODE = "YT2600000000000001";
  const NEXT = "SWX260000000000000099";
  const PAGE = `https://www.yuntrack.com/parcelTracking?id=${CODE}`;
  const ANSWER: ExportAnswer = {
    type: "application/json; charset=utf-8",
    body: readFileSync(join(import.meta.dir, "fixtures", "yuntrack-query.json"), "utf8"),
  };
  const PARCELS = [
    listed({
      shipmentId: 20000001,
      commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
      trCode: CODE,
      onlineShop: "widgets.example",
    }),
    listed({
      shipmentId: 20000002,
      commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
      trCode: NEXT,
      onlineShop: "",
      isDeclared: false,
      declaredUsd: null,
    }),
  ];
  const declared = (trackCode: string): string =>
    `${JSON.stringify({ at: "2026-11-10T10:00:00Z", forwarder: "boxette", parcel: 20000001, event: "create", trackCode, currency: "USD", declared: 2000, lines: [{ key: "widgets.example #5150 /1", title: "Widget", qty: 1, paid: 2000, declared: 2000 }] })}\n`;
  const ITEM =
    "  parcel 20000002: arrived as boxette:20000001 (widgets.example #5150), which YunExpress handed to US SWIFTX under this code — build its spec from widgets.example's order mail (`mail.ts find --from widgets.example`), then `boxette.ts update 20000002 spec.json --replaces 20000001` (a preview until --yes)";
  const ASKING = "status: asking YunExpress's tracker whether it handed 1 parcel to another carrier";

  let stopChromium: (() => void) | null = null;
  afterEach(() => {
    stopChromium?.();
    stopChromium = null;
  });

  // Status against a stand-in Chromium answering YunExpress's page with `answer`: the profile's
  // browser.chromium is a script that says the stand-in's port where Chromium would, and logs each start.
  // `found`: the profile's browser is not there, and the stand-in is where the first browser found is.
  async function handedOn(trackCode: string, answer: ExportAnswer = ANSWER, found = false) {
    const chromium = startFakeChromium();
    stopChromium = chromium.stop;
    chromium.heard.set(PAGE, answer);
    const t = await setup(PARCELS, (dir) => {
      const chrome =
        process.platform === "darwin"
          ? join(dir, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome")
          : join(dir, "google-chrome-stable");
      const bin = found ? chrome : join(dir, "chromium");
      mkdirSync(dirname(bin), { recursive: true });
      writeFileSync(
        bin,
        `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\necho started >> "${join(dir, "launches")}"\nprintf '${new URL(chromium.url).port}\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"\nexec /bin/sleep 30\n`,
      );
      chmodSync(bin, 0o755);
      return `\n[browser]\ncdp_url = "http://127.0.0.1:1"\nchromium = "${found ? "/nonexistent/chromium" : bin}"\n`;
    });
    writeFileSync(ledgerFile(t.dir), declared(trackCode));
    const launches = (): number =>
      existsSync(join(t.dir, "launches")) ? readFileSync(join(t.dir, "launches"), "utf8").trim().split("\n").length : 0;
    const stored = () => JSON.parse(readFileSync(join(t.dir, ".cache", "amanati", "state.json"), "utf8")).handoffs;
    return { ...t, chromium, launches, stored };
  }

  test("the carrier's own tracker ties it to the expected parcel: status names the pair and the fix, and keeps the answer", async () => {
    const t = await handedOn(CODE);
    const r = await t.run([]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(`${ASKING}\n`);
    expect(r.out.split("\n")).toContain(ITEM);
    // Its NOT DECLARED line leaves the declaring to that fix.
    expect(r.out.split("\n")).toContain('  parcel 20000002 …0099: NOT DECLARED — its "arrived as" line says how it is declared');
    expect(t.launches()).toBe(1);
    expect(t.stored()).toEqual({
      at: expect.any(String),
      looked: [{ code: CODE, carrier: "YunExpress", next: NEXT, nextCarrier: "US SWIFTX", at: expect.any(String) }],
    });
    expect(writes(t.fake.requests)).toEqual([]);

    // A code found handed on is never asked again: the next run reads what was kept, and starts no browser.
    const again = await t.run([]);
    expect(again.err).toBe("");
    expect(again.out.split("\n")).toContain(ITEM);
    expect(t.launches()).toBe(1);
    // The dashboard that run wrote says it too, from what the first kept.
    expect(readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8")).toContain(
      "arrived as boxette:20000001 (widgets.example #5150), which YunExpress handed to US SWIFTX under this code",
    );
  });

  test("no expected parcel under a code a tracker reads: no browser is started", async () => {
    const t = await handedOn("1Z9990001999");
    const r = await t.run([]);
    expect(r.err).toBe("");
    expect(r.out).toContain("parcel 20000002: no order on record");
    expect(t.launches()).toBe(0);
    expect(t.chromium.http).toEqual([]);
  });

  // A shop's box shipped through ShipBob as SB…, which SpeedX relabelled SPX… before Boxette read it
  // (a shop's box, 10-12-2026): ShipBob's tracker is a plain request, so no browser is started.
  test("a fulfilment service's code (ShipBob's) is asked of its tracker by a plain request: the pair named, no browser", async () => {
    const SB = "SBTESTAAAA0000001";
    const SPX = "SPXPHL260000000099";
    const server = Bun.serve({
      port: 0,
      fetch: (req) =>
        new URL(req.url).pathname === `/trackers/tracking/api/v1/tracking/${SB}`
          ? new Response(readFileSync(join(import.meta.dir, "fixtures", "shipbob-tracking.json"), "utf8"), {
              headers: { "content-type": "application/json; charset=utf-8" },
            })
          : new Response("not here", { status: 404 }),
    });
    try {
      const parcels = [
        listed({
          shipmentId: 20000001,
          commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
          trCode: SB,
          onlineShop: "widgets.example",
        }),
        listed({
          shipmentId: 20000002,
          commonStatusCode: "COMMON_STATUS_RECEIVED_AT_THE_INSTOCK",
          trCode: SPX,
          onlineShop: "",
          isDeclared: false,
          declaredUsd: null,
        }),
      ];
      const t = await setup(parcels, () => '\n[browser]\ncdp_url = "http://127.0.0.1:1"\nchromium = "/nonexistent/chromium"\n');
      writeFileSync(ledgerFile(t.dir), declared(SB));
      const r = await runScript("status.ts", [], {
        PATH: t.dir,
        HOME: t.dir,
        AMANATI_PROFILE: join(t.dir, "profile.toml"),
        AMANATI_TRACKERS_URL: `http://127.0.0.1:${server.port}/trackers`,
      });

      expect(r.code).toBe(0);
      expect(r.err).toBe("status: asking ShipBob's tracker whether it handed 1 parcel to another carrier\n");
      expect(r.out).toContain(
        "  parcel 20000002: arrived as boxette:20000001 (widgets.example #5150), which ShipBob handed to SpeedX under this code — build its spec from widgets.example's order mail",
      );
    } finally {
      server.stop(true);
    }
  });

  test("the profile's browser not there, the first browser found asks the tracker", async () => {
    const t = await handedOn(CODE, ANSWER, true);
    const r = await t.run([]);
    expect([r.code, r.err]).toEqual([0, `${ASKING}\n`]);
    expect(r.out.split("\n")).toContain(ITEM);
    expect(t.launches()).toBe(1);
  });

  test("a tracker that cannot be read (a captcha) is one line; the parcel stays one with no order on record, and status succeeds", async () => {
    const t = await handedOn(CODE, { type: HTML_TYPE, body: "<html>Please verify you are human</html>" });
    const r = await t.run([]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(
      `${ASKING}\nstatus: YunExpress's tracker could not be read (YunExpress's answer is not JSON); a parcel it handed on is not matched\n`,
    );
    expect(r.out).toContain("parcel 20000002: no order on record — `boxette.ts ledger-add` its lines");
    expect(r.out).toContain("parcel 20000002 …0099: NOT DECLARED — declare it with `update 20000002`");
    // Nothing kept of a code that failed: the next run asks again.
    expect(existsSync(join(t.dir, ".cache", "amanati", "state.json")) ? t.stored() : undefined).toBeUndefined();
    expect((await t.run([])).err).toStartWith(ASKING);
    expect(t.launches()).toBe(2);
  });
});

// A mailbox only the session can read: status starts no search of it, and says what does.
test("--all with a mailbox read through the session's Gmail tools names the search to run, unless one was stored within the hour", async () => {
  const t = await setup([]);
  const profile = join(t.dir, "profile.toml");
  writeFileSync(
    profile,
    `${readFileSync(profile, "utf8")}\n[[mailboxes]]\nname = "gmail"\nthrough = "gmail-tools"\nuser = "ana@gmail.com"\n`,
  );
  const told = await t.run(["--all"]);
  expect(told.code).toBe(0);
  const since = /mail\.ts find --since (\d{4}-\d\d-\d\d)/.exec(told.err)?.[1];
  expect(told.err).toBe(
    `status: mail is not searched here, since mailbox gmail is read through the session's own Gmail tools: run \`mail.ts find --since ${since}\` until it asks for no more calls, then \`status.ts\`, which shows what it found\n`,
  );
  expect(told.err).not.toContain("ana@gmail.com");
  expect((await t.run([])).err).toBe("");

  const MINUTE = 60_000;
  const searched = async (minutesAgo: number): Promise<string> => {
    writeFileSync(
      join(dirname(ledgerFile(t.dir)), "waiting.json"),
      JSON.stringify({ at: new Date(Date.now() - minutesAgo * MINUTE).toISOString(), unfiled: [] }),
    );
    return (await t.run(["--all"])).err;
  };
  expect(await searched(50)).toBe("");
  expect(await searched(70)).toBe(told.err);
});
