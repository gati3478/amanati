// status.ts end to end: the fake Boxette's parcels, the ledger, the stored results.

import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, writes, type FakeState } from "./fake-boxette.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";
import { ADDON_ID } from "./addon-words.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

async function setup(parcels: Record<string, unknown>[]) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels };
  const fake = startFakeBoxette(state);
  stop = fake.stop;
  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(join(dir, "profile.toml"), readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${fake.url}"`));
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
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

test("what needs the user, most urgent first, then how old each stored source is; nothing is written", async () => {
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
  expect(r.out.trim().split("\n").slice(1)).toEqual(["Nothing needs you.", expect.stringMatching(/^\(dashboard as of [^;]+\)$/)]);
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
