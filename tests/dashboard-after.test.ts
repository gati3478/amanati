// A ledger write ends with the dashboard written anew (dashboard-write.ts, rewriteDashboard), where
// one was written before: the local page then shows the parcel the user just filed. A profile that
// never wrote one gets none, and a dashboard that cannot be written never fails the write before it.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startFakeBoxette, type FakeState } from "./fake-boxette.ts";
import { fakeBin, ledgerFile, passItem, runScript, secret, tempDir } from "./harness.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");
// No browser answers and none can be started: no run here reaches the user's Chromium.
const NO_BROWSER = '\n[browser]\ncdp_url = "http://127.0.0.1:1"\nchromium = "/nonexistent/chromium"\n';
const PASSWORD = secret("invented-password");
const PASS_CLI = `case "$*" in "item view"*) echo '${passItem({ email: "test@example.test", password: PASSWORD, urls: ["https://profile1.boxette.ge/"] })}';; *) exit 1;; esac`;
const TRACK = "1Z9990001999";

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

const listed = (over: Record<string, unknown>) => ({
  shipmentId: 7,
  commonStatusCode: "COMMON_STATUS_SHIPPED_FROM_FCOUNTRY",
  onlineShop: "a.com",
  declaredUsd: "20.00",
  isDeclared: true,
  services: [113, 209],
  trCode: TRACK,
  description: "",
  shipmentTypeId: 3,
  isPaid: null,
  isDetainedAtCustoms: false,
  commonStatusDate: null,
  receiveTcountryExpectedDate: null,
  ...over,
});

async function setup(fake: Partial<FakeState> = {}) {
  const state: FakeState = { token: "t", roomCode: "BX5555", parcels: [listed({})], ...fake };
  const started = startFakeBoxette(state);
  stop = started.stop;
  const dir = tempDir();
  fakeBin(dir, "pass-cli", PASS_CLI);
  writeFileSync(
    join(dir, "profile.toml"),
    `${readFileSync(FIXTURE, "utf8").replace(/^api = .*$/m, `api = "${started.url}"`)}${NO_BROWSER}`,
  );
  writeFileSync(join(dir, "invoice.pdf"), "%PDF-1.4 stand-in");
  const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml") };
  const data = join(dir, ".cache", "amanati", "dashboard", "dashboard.json");
  return {
    dir,
    run: (script: string, args: string[]) => runScript(script, args, env),
    // The moment of the dashboard on disk, null while there is none.
    exported: (): string | null => (existsSync(data) ? JSON.parse(readFileSync(data, "utf8")).parcels.meta[0].value : null),
    entry: (title: string): string => {
      const path = join(dir, "entry.json");
      writeFileSync(path, JSON.stringify({ parcel: 7, lines: [{ key: "a.com #1 /1", title, qty: 1, paid: 20 }] }));
      return path;
    },
    spec: (): string => {
      const path = join(dir, "spec.json");
      writeFileSync(
        path,
        JSON.stringify({
          shipTo: ["Someone", "1 Warehouse Rd BX5555", "Wilmington, DE"],
          invoice: join(dir, "invoice.pdf"),
          trackCode: null,
          // boxette.test.ts's line, its description as there.
          orders: [
            {
              shop: "b.com",
              orderId: "B-1",
              currency: "USD",
              tax: 0,
              shipping: 0,
              total: 30,
              lines: [{ title: "toy", categoryId: 3, qty: 1, price: 30, description: "სათამაშო" }],
            },
          ],
        }),
      );
      return path;
    },
  };
}

const ledger = (dir: string): string => (existsSync(ledgerFile(dir)) ? readFileSync(ledgerFile(dir), "utf8") : "");

describe("where a dashboard was written before", () => {
  test("a filing's --yes writes it anew, the new parcel on it", async () => {
    const t = await setup({ createAdds: listed({ shipmentId: 999, onlineShop: "b.com", trCode: null }) });
    expect((await t.run("dashboard.ts", ["refresh"])).code).toBe(0);
    const before = t.exported();
    const r = await t.run("boxette.ts", ["create", t.spec(), "--yes"]);
    expect(r.code).toBe(0);
    expect(t.exported()).not.toBe(before);
    const rows = JSON.parse(readFileSync(join(t.dir, ".cache", "amanati", "dashboard", "dashboard.json"), "utf8")).parcels.rows;
    expect(rows.map((p: { ref: string }) => p.ref)).toContain("boxette:999");
  });

  test("a ledger-add and a dismissal write it anew; a dry run of either does not", async () => {
    const t = await setup();
    await t.run("dashboard.ts", ["refresh"]);
    const first = t.exported();

    expect((await t.run("boxette.ts", ["ledger-add", t.entry("Umbrella")])).code).toBe(0);
    expect((await t.run("ledger.ts", ["dismiss", "shop.example #2", "--reason", "a gift"])).code).toBe(0);
    expect(t.exported()).toBe(first);

    expect((await t.run("boxette.ts", ["ledger-add", t.entry("Umbrella"), "--yes"])).code).toBe(0);
    const added = t.exported();
    expect(added).not.toBe(first);
    expect((await t.run("ledger.ts", ["dismiss", "shop.example #2", "--reason", "a gift", "--yes"])).code).toBe(0);
    expect(t.exported()).not.toBe(added);
  });

  test("a dashboard the write cannot follow with is one line; the ledger holds the entry and the command succeeds", async () => {
    const t = await setup();
    await t.run("dashboard.ts", ["refresh"]);
    const first = t.exported();
    const r = await t.run("boxette.ts", ["ledger-add", t.entry(`Umbrella, tracked ${TRACK}`), "--yes"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(
      "boxette: dashboard not written: parcels row 1 name: a full track code (…1999); lines row 1 title: a full track code (…1999). Fix the text at its source, then refresh again\n",
    );
    expect(ledger(t.dir)).toContain('"event":"backfill"');
    expect(t.exported()).toBe(first);
  });
});

test("where none was written, a filing's --yes and a ledger-add write none", async () => {
  const t = await setup({ createAdds: listed({ shipmentId: 999, onlineShop: "b.com", trCode: null }) });
  expect((await t.run("boxette.ts", ["create", t.spec(), "--yes"])).code).toBe(0);
  expect((await t.run("boxette.ts", ["ledger-add", t.entry("Umbrella"), "--yes"])).code).toBe(0);
  expect(t.exported()).toBeNull();
  expect(existsSync(join(t.dir, ".cache", "amanati", "dashboard"))).toBe(false);
});
