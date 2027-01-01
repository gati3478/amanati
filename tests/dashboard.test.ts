// dashboard.ts end to end: a ledger beside a fixture profile, the fake Boxette.
// It only reads Boxette and writes the seven datasets and the local page that draws them, or nothing
// when one would leak.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startFakeBoxette, type FakeState } from "./fake-boxette.ts";
import { existsSync } from "node:fs";
import { fakeBin, ledgerFile, passItem, runScript, secret, SKILL_ROOT, tempDir } from "./harness.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;

const TRACK = "1Z9990001999";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

async function setup(listed: Record<string, unknown> = {}) {
  const state: FakeState = {
    token: "t",
    roomCode: "BX5555",
    parcels: [
      {
        shipmentId: 7,
        commonStatusCode: "COMMON_STATUS_STATUS_WAITING_TO_RECEIVE",
        onlineShop: "store.moma.org",
        declaredUsd: "52.00",
        isDeclared: true,
        services: [113, 209],
        trCode: TRACK,
        description: "",
        shipmentTypeId: 3,
        isPaid: null,
        isDetainedAtCustoms: false,
        commonStatusDate: null,
        receiveTcountryExpectedDate: null,
        ...listed,
      },
    ],
  };
  const fake = startFakeBoxette(state);
  stop = fake.stop;

  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(
    join(dir, "profile.toml"),
    readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`),
  );

  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  return { fake, dir, env, run: (args: string[]) => runScript("dashboard.ts", args, env) };
}

describe("dashboard.ts refresh", () => {
  test("both files, though they existed readable by others, end owner-only", async () => {
    const t = await setup();
    const out = join(t.dir, "out");
    mkdirSync(out, { mode: 0o755 });
    writeFileSync(join(out, "dashboard.json"), "{}", { mode: 0o644 });
    writeFileSync(join(out, "dashboard.html"), "old", { mode: 0o644 });
    const r = await t.run(["refresh", "--out", out]);
    expect(r.code).toBe(0);
    expect(statSync(join(out, "dashboard.json")).mode & 0o777).toBe(0o600);
    expect(statSync(join(out, "dashboard.html")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(out, "dashboard.html"), "utf8")).not.toBe("old");
  });

  test("the page wears the shipped look, or the one the profile names: a shipped one by name, the user's own by its path", async () => {
    const t = await setup();
    const out = join(t.dir, "out");
    const page = async (): Promise<string> => {
      await t.run(["refresh", "--out", out]);
      return readFileSync(join(out, "dashboard.html"), "utf8");
    };
    const profile = join(t.dir, "profile.toml");
    const plain = readFileSync(profile, "utf8");
    expect(await page()).toContain("--color-bg:#ffffff");
    writeFileSync(profile, `${plain}\n[dashboard]\nlook = "gruvbox-hard"\n`);
    expect(await page()).toContain("--color-bg:#f9f5d7");
    writeFileSync(join(t.dir, "mine.json"), readFileSync(join(SKILL_ROOT, "dashboard", "look.json"), "utf8").replace("#ffffff", "#fefefe"));
    writeFileSync(profile, `${plain}\n[dashboard]\nlook = "mine.json"\n`);
    expect(await page()).toContain("--color-bg:#fefefe");
  });

  test("a parcel dismissed in the ledger is no to-do", async () => {
    const t = await setup();
    writeFileSync(
      ledgerFile(t.dir),
      `${JSON.stringify({ at: "2026-11-10T10:00:00Z", event: "not-filed", forwarder: "boxette", parcel: 7, reason: "a gift" })}\n`,
    );
    const out = join(t.dir, "out");
    const r = await t.run(["refresh", "--out", out]);
    expect(r.code).toBe(0);
    const d = JSON.parse(readFileSync(join(out, "dashboard.json"), "utf8"));
    expect(d.todo.rows.map((x: { kind: string }) => x.kind)).toEqual(["stale"]);
  });

  // One place a user can keep open in a browser, whatever harness ran the refresh.
  test("without --out both files go to the cache's dashboard folder, which only its owner can list", async () => {
    const t = await setup();
    const r = await t.run(["refresh"]);
    expect(r.err).toBe("");
    const folder = join(t.dir, ".cache", "amanati", "dashboard");
    expect(r.out.trim().split("\n")[0]).toBe(join(folder, "dashboard.html"));
    expect(existsSync(join(folder, "dashboard.json"))).toBe(true);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  test("export, the command's name until 26-11-2026, is refused with the commands there are", async () => {
    const t = await setup();
    const r = await t.run(["export", "--out", join(t.dir, "out")]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("refresh");
    expect(existsSync(join(t.dir, "out"))).toBe(false);
  });
});

describe("without an add-on", () => {
  test("the parcels, to-dos and limits are written with no month or add-on's row; with a dashboard of the user's, its url, the data file and what its page takes next", async () => {
    const t = await setup();
    writeFileSync(
      t.env.AMANATI_PROFILE,
      `${readFileSync(t.env.AMANATI_PROFILE, "utf8")}\n[dashboard]\nurl = "https://claude.ai/artifact/abc"\n`,
    );
    const out = join(t.dir, "out");
    const r = await t.run(["refresh", "--out", out]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const d = JSON.parse(readFileSync(join(out, "dashboard.json"), "utf8"));
    expect(d.parcels.rows).toHaveLength(1);
    expect(d.months.rows).toEqual([]);
    expect(d.lines.rows.every((l: { month: unknown }) => l.month === null)).toBe(true);
    const at = d.limits.rows[0].exportedAt;
    expect(r.out.trim().split("\n").slice(2)).toEqual([
      `data: ${join(out, "dashboard.json")}`,
      "dashboard: https://claude.ai/artifact/abc",
      `next: upload the data file to the dashboard (asset), then update datasets parcels, lines, months, todo, limits, rates, flights: source.url = the upload's /_blob/ url, updated = {at: "${at}", by: "Claude"}, staleAfterHours = 48, fixed = true; then \`dashboard.ts handed ${at}\``,
    ]);
  });
});

// The script names the account that could not reach the page and the Stop hook reads that name: here
// each runs as it does in a session, so the two spell the folder alike.
test("data that could not be brought: `unreached` keeps it for another account, `later` for another session, and the hook asks those alone", async () => {
  const t = await setup();
  writeFileSync(
    t.env.AMANATI_PROFILE,
    `${readFileSync(t.env.AMANATI_PROFILE, "utf8")}\n[dashboard]\nurl = "https://claude.ai/artifact/abc"\n`,
  );
  const WORK = { CLAUDE_CONFIG_DIR: join(t.dir, ".claude-work") };
  // The hook notes whom it asks: each question here is put to the record as the scripts left it.
  const record = join(t.dir, ".cache", "amanati", "dashboard", "hand-over");
  const held = (account: Record<string, string>): boolean => {
    const left = existsSync(record) ? readFileSync(record, "utf8") : null;
    const path = join(t.dir, "t.jsonl");
    writeFileSync(path, "{}\n");
    const ran = Bun.spawnSync(["/bin/sh", join(SKILL_ROOT, "..", "..", "hooks", "stop.sh")], {
      env: { PATH: "/usr/bin:/bin", HOME: t.dir, CLAUDE_CODE_SESSION_ATTENDED: "1", ...account },
      stdin: Buffer.from(JSON.stringify({ stop_hook_active: false, transcript_path: path })),
    });
    if (left !== null) {
      writeFileSync(record, left);
    }

    return ran.stdout.toString().includes('"decision":"block"');
  };
  const SESSION = { CLAUDE_CODE_SESSION_ID: "session-one" };
  await t.run(["refresh"]);
  const at = readFileSync(record, "utf8").split("\n")[0]!;
  expect([held(WORK), held({})]).toEqual([false, false]);

  const say = (verb: string, who: Record<string, string>) => runScript("dashboard.ts", [verb, at], { ...t.env, ...who });
  expect(await say("unreached", WORK)).toEqual({
    code: 0,
    out: "kept: this account is not asked again for this data; the next session on another Claude account is, where the user has one\n",
    err: "",
  });
  expect([held(WORK), held({ ...WORK, ...SESSION }), held({}), held(SESSION)]).toEqual([false, false, true, true]);

  // A session that cannot bring it now says so for itself alone: its account's next one is asked.
  expect(await say("later", SESSION)).toEqual({
    code: 0,
    out: "kept: this session is not asked again for this data; the user's next one is\n",
    err: "",
  });
  expect([held(SESSION), held({ CLAUDE_CODE_SESSION_ID: "session-two" }), held({})]).toEqual([false, true, true]);

  // An empty variable is the default folder to both.
  await say("unreached", { CLAUDE_CONFIG_DIR: "" });
  expect([held(WORK), held({}), held({ CLAUDE_CONFIG_DIR: "" })]).toEqual([false, false, false]);
  expect(await t.run(["unreached", "2026-12-14T00:00:00.000Z"])).toEqual({
    code: 0,
    out: "a later dashboard has been written since and is not on the page yet: the page is still behind\n",
    err: "",
  });
  expect(await t.run(["handed", at])).toEqual({ code: 0, out: "", err: "" });
  expect(await t.run(["unreached", at])).toEqual({ code: 0, out: "", err: "" });
});

test("a refresh keeps its time for status", async () => {
  const t = await setup();
  await t.run(["refresh", "--out", join(t.dir, "out")]);
  const state = JSON.parse(readFileSync(join(t.dir, ".cache", "amanati", "state.json"), "utf8"));
  expect(state.dashboard.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

describe("nothing identifying is written", () => {
  const entry = (title: string) =>
    `${JSON.stringify({ at: "2026-11-10T10:00:00Z", forwarder: "boxette", parcel: 7, event: "create", trackCode: TRACK, currency: "USD", declared: 5200, lines: [{ key: "store.moma.org #M1 /1", title, qty: 1, paid: 5200, declared: 5200 }] })}\n`;
  const args = (t: { dir: string }) => ["refresh", "--out", join(t.dir, "out")];

  test("one leak is enough to refuse: a code in the cheaper of two titles, which names no parcel", async () => {
    const t = await setup();
    const filed = JSON.parse(entry("Umbrella"));
    filed.lines.push({ ...filed.lines[0], key: "store.moma.org #M1 /2", title: `Bag, tracked ${TRACK}`, paid: 100, declared: 100 });
    writeFileSync(ledgerFile(t.dir), `${JSON.stringify(filed)}\n`);
    const r = await t.run(args(t));
    expect([r.code, r.err.match(/a full track code/g)?.length]).toEqual([1, 1]);
    expect(existsSync(join(t.dir, "out", "dashboard.html"))).toBe(false);
  });

  test("an item's title holding the parcel's full track code: refused by where and its last digits, no file, no stamp for status", async () => {
    const t = await setup();
    writeFileSync(ledgerFile(t.dir), entry(`Umbrella, tracked ${TRACK}`));
    const r = await t.run(args(t));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "dashboard: not written: parcels row 1 name: a full track code (…1999); lines row 1 title: a full track code (…1999). Fix the text at its source, then refresh again",
    );
    expect(r.out).toBe("");
    expect(existsSync(join(t.dir, "out", "dashboard.json"))).toBe(false);
    expect(existsSync(join(t.dir, "out", "dashboard.html"))).toBe(false);
    expect(existsSync(join(t.dir, ".cache", "amanati", "state.json"))).toBe(false);
  });

  test("the account's room code, read from the forwarder, and a mailbox's address are looked for too", async () => {
    const t = await setup();
    const login = /^user = "([^"]+@[^"]+)"/m.exec(readFileSync(t.env.AMANATI_PROFILE, "utf8"))![1]!;
    writeFileSync(ledgerFile(t.dir), entry(`Umbrella for room BX5555, ${login}`));
    const r = await t.run(args(t));
    expect(r.code).toBe(1);
    expect(r.err).toContain("lines row 1 title: a room code; lines row 1 title: a mailbox login; lines row 1 title: an email address");

    writeFileSync(ledgerFile(t.dir), entry(`Umbrella for ${login.split("@")[0]!.toUpperCase()}`));
    expect((await t.run(args(t))).err).toContain("lines row 1 title: a mailbox login");
    expect(r.err).not.toContain("BX5555");
  });

  test("an order a stranger names by a mailbox's login is shown without its number, and the page is written", async () => {
    const t = await setup();
    const login = /^user = "([^"@]+)@/m.exec(readFileSync(t.env.AMANATI_PROFILE, "utf8"))![1]!.toUpperCase();
    const mailed = { from: "x@junk.test", fromName: "", subject: "Your order", date: "2026-11-20T10:00:00Z", account: "mail" };
    const waiting = { at: "2026-11-20T10:00:00Z", unfiled: [{ ...mailed, order: `junk.test #${login}1` }] };
    writeFileSync(ledgerFile(t.dir), entry("Umbrella"));
    writeFileSync(join(dirname(ledgerFile(t.dir)), "waiting.json"), JSON.stringify(waiting));
    const r = await t.run(args(t));
    expect([r.code, r.err]).toEqual([0, ""]);
    const page = readFileSync(join(t.dir, "out", "dashboard.json"), "utf8");
    expect(page).toContain('"junk.test"');
    expect(page.toUpperCase()).not.toContain(login);
  });

  test("a room code another forwarder's profile table lists is looked for", async () => {
    const t = await setup();
    const other = /room_codes = \["([^"]+)"/.exec(readFileSync(t.env.AMANATI_PROFILE, "utf8"))![1];
    writeFileSync(ledgerFile(t.dir), entry(`Umbrella, sent to ${other}`));
    expect((await t.run(args(t))).err).toContain("lines row 1 title: a room code");
  });

  test("the track code of a parcel the forwarder no longer lists is known from the ledger", async () => {
    const t = await setup();
    const gone = JSON.stringify({
      at: "2026-10-01T10:00:00Z",
      forwarder: "boxette",
      parcel: 3,
      event: "create",
      trackCode: "1Z8880002888",
      currency: "USD",
      declared: 100,
      lines: [],
    });
    writeFileSync(ledgerFile(t.dir), `${gone}\n${entry("Umbrella, sent after 1Z8880002888")}`);
    const r = await t.run(args(t));
    expect(r.code).toBe(1);
    expect(r.err).toContain("lines row 1 title: a full track code (…2888)");
  });

  test("the same ledger with a clean title is written", async () => {
    const t = await setup();
    writeFileSync(ledgerFile(t.dir), entry("Umbrella"));
    const r = await t.run(args(t));
    expect(r.code).toBe(0);
    expect(readFileSync(join(t.dir, "out", "dashboard.json"), "utf8")).not.toContain(TRACK);
  });
});

test("a profile without mailboxes has no mail to search: the list does not ask for a search", async () => {
  const t = await setup();
  writeFileSync(t.env.AMANATI_PROFILE, readFileSync(t.env.AMANATI_PROFILE, "utf8").replace(/\n\[\[mailboxes\]\][\s\S]*$/, "\n"));
  const r = await t.run(["refresh", "--out", join(t.dir, "out")]);
  expect(r.err).toBe("");
  const d = JSON.parse(readFileSync(join(t.dir, "out", "dashboard.json"), "utf8"));
  expect(d.todo.rows.map((x: { kind: string }) => x.kind)).toEqual(["ledger-gap"]);
  expect(r.out).toContain("1 parcel on its way · nothing needs you · 1 waits for your yes");
});

test("the summary counts what the user must do apart from what waits for a yes", async () => {
  const t = await setup({ commonStatusCode: "COMMON_STATUS_READY_FOR_PICKUP", isPaid: false, isDetainedAtCustoms: true });
  const r = await t.run(["refresh", "--out", join(t.dir, "out")]);
  expect(r.err).toBe("");
  // Held at customs and freight unpaid are the user's; the ledger gap and the mail never searched wait for a yes.
  expect(r.out.trim().split("\n")[1]).toBe("1 parcel on its way · 2 things need you · 2 wait for your yes");
  const one = await setup({ commonStatusCode: "COMMON_STATUS_READY_FOR_PICKUP", isPaid: true });
  const said = await one.run(["refresh", "--out", join(one.dir, "out")]);
  expect(said.out.trim().split("\n")[1]).toBe("1 parcel on its way · 1 thing needs you · 2 wait for your yes");
});

test("a list with nothing on it says nothing needs you", async () => {
  const t = await setup();
  writeFileSync(t.env.AMANATI_PROFILE, readFileSync(t.env.AMANATI_PROFILE, "utf8").replace(/\n\[\[mailboxes\]\][\s\S]*$/, "\n"));
  writeFileSync(
    ledgerFile(t.dir),
    `${JSON.stringify({ at: new Date().toISOString(), forwarder: "boxette", parcel: 7, event: "create", trackCode: TRACK, currency: "USD", declared: 5200, lines: [] })}\n`,
  );
  const r = await t.run(["refresh", "--out", join(t.dir, "out")]);
  expect(r.err).toBe("");
  expect(r.out).toContain("1 parcel on its way · nothing needs you");
});

// The page a deploy writes to the user's own page (harness/claude-code.md): the shipped page with
// the panels of the add-ons the profile sets up. It reads no forwarder.
describe("dashboard.ts page", () => {
  test("writes the page's source, the slot's mark gone, and prints its path; with no add-on set up, no panel", async () => {
    const t = await setup();
    const out = join(t.dir, "out");
    const r = await t.run(["page", "--out", out]);
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe(join(out, "dashboard-page.html"));
    const page = readFileSync(join(out, "dashboard-page.html"), "utf8");
    // The fixture profile sets up no add-on: the shipped page, less the slot's mark.
    expect(page).toBe(readFileSync(join(SKILL_ROOT, "dashboard", "index.html"), "utf8").replace("<!-- panels -->", ""));
    expect(t.fake.requests).toEqual([]);
  });
});
