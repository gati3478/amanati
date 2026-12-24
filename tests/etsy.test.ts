// etsy.ts: the purchase page read on a scripted tab, the wait for the user when it is not showing,
// a cancelled order refused, the arguments refused before any profile or browser is touched, and a
// whole read on a stand-in Chromium, its ship-to address in the record and the summary.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserError } from "../plugin/skills/amanati/scripts/browser/browser.ts";
import { Canceled, HandOver, readBlocks } from "../plugin/skills/amanati/scripts/etsy.ts";
import { type Blocks, EXTRACT, READY } from "../plugin/skills/amanati/scripts/etsy/etsy-page.ts";
import { startFakeChromium } from "./fake-chromium.ts";
import { runScript, sealedHome, tempDir } from "./harness.ts";

const ID = "1000000001";
const URL = `https://www.etsy.com/your/purchases/${ID}`;
const NONE: Blocks = { path: "/signin", info: [], items: [], summary: [], status: [], links: [], shipTo: null };
const SHOWN: Blocks = {
  ...NONE,
  path: `/your/purchases/${ID}`,
  info: [`Order #${ID}`],
  items: [["A Made-Up Mod", "$1.00", "Qty: 1"]],
  summary: ["Total", "$1.00"],
};
const CANCELED: Blocks = { ...NONE, path: "/your/purchases/canceled" };
const ADDRESS = "Jane Example, 1 Made-Up Street, Room XX0000, Testville";
const READ: Blocks = {
  ...SHOWN,
  info: [`Order #${ID}`, "Purchased on Dec 22, 2026"],
  summary: ["Item(s) total", "$1.00", "Total", "$1.00"],
  status: ["Order status", "In the works"],
  shipTo: ADDRESS,
};

// Each EXTRACT answers the next page in `pages`; waitFor answers as `waited` says.
function scripted(pages: Blocks[], waited: () => Promise<boolean> = async () => true) {
  const calls: string[] = [];
  let at = 0;
  const tab = {
    navigate: async (url: string) => {
      calls.push(`navigate ${url}`);
    },
    evaluate: async <T>(expression: string): Promise<T> => {
      expect(expression).toBe(EXTRACT);
      calls.push("extract");
      return pages[Math.min(at++, pages.length - 1)] as T;
    },
    front: async () => {
      calls.push("front");
    },
    waitFor: async <T>(expression: string, ms: number): Promise<T> => {
      calls.push(`wait ${expression === READY ? "READY" : expression} ${ms}`);
      return (await waited()) as T;
    },
  };
  return { tab, calls };
}

// A hand-over tells the user on stderr; captured, so the suite prints nothing.
let said: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  said = spyOn(console, "error").mockImplementation(() => {});
});
const stops: (() => void)[] = [];
afterEach(() => {
  said.mockRestore();
  stops.splice(0).forEach((s) => s());
});

describe("readBlocks", () => {
  test("a purchase page is read at once: nothing brought forward, no wait", async () => {
    const s = scripted([SHOWN]);
    expect(await readBlocks(s.tab, ID, 1000)).toEqual(SHOWN);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract"]);
    expect(said).not.toHaveBeenCalled();
  });

  test("no purchase page: the tab comes forward, the user is told, and the page is read once it shows", async () => {
    const s = scripted([NONE, SHOWN]);
    expect(await readBlocks(s.tab, ID, 120_000)).toEqual(SHOWN);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract", "front", "wait READY 120000", "extract"]);
    expect(said.mock.calls[0]![0]).toMatch(/sign in, or answer the check, in the Chromium window brought forward.*waiting up to 2 min/);
  });

  test("a wait that runs out is a hand-over: exit code 2, the reason said", async () => {
    const s = scripted([NONE], async () => {
      throw new BrowserError("Etsy's purchase page: nothing within 1 s");
    });
    const e = await readBlocks(s.tab, ID, 1000).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HandOver);
    expect((e as HandOver).exitCode).toBe(2);
    expect((e as HandOver).message).toMatch(/no purchase page \(not signed in, or a check of its own\).*tab left open/);
  });

  test("a cancelled order is refused at once: exit code 1, the order named, nothing brought forward, no wait", async () => {
    const s = scripted([CANCELED]);
    const e = await readBlocks(s.tab, ID, 1000).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Canceled);
    expect((e as Canceled).exitCode).toBe(1);
    expect((e as Canceled).message).toMatch(/^Etsy order 1000000001 was cancelled: .*nothing to read or file/);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract"]);
    expect(said).not.toHaveBeenCalled();
  });

  test("a cancelled order that shows once the user signs in ends the wait and is refused", async () => {
    const s = scripted([NONE, CANCELED]);
    await expect(readBlocks(s.tab, ID, 120_000)).rejects.toBeInstanceOf(Canceled);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract", "front", "wait READY 120000", "extract"]);
  });

  test("any other failure of the wait is not taken for the user's", async () => {
    const s = scripted([NONE], async () => {
      throw new TypeError("broken");
    });
    await expect(readBlocks(s.tab, ID, 1000)).rejects.toThrow(TypeError);
  });
});

describe("etsy.ts order's arguments", () => {
  const env = (): Record<string, string> => ({ HOME: sealedHome(), PATH: process.env.PATH ?? "" });

  test("an order id that is not Etsy's digits is refused before anything is read", async () => {
    const r = await runScript("etsy.ts", ["order", "../1000000001"], env());
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("orderId must be Etsy's digits");
  });

  test("--pdf must name a .pdf file", async () => {
    const r = await runScript("etsy.ts", ["order", "1000000001", "--pdf", "out.txt"], env());
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("--pdf must name a .pdf file, got out.txt");
  });
});

describe("etsy.ts order on a stand-in Chromium", () => {
  // A stand-in Chromium whose EXTRACT answers `blocks`, and the env of a profile that names it.
  function world(blocks: Blocks) {
    const chromium = startFakeChromium();
    stops.push(chromium.stop);
    chromium.evaluate = (expression) => (expression === EXTRACT ? blocks : expression === READY ? true : undefined);
    const dir = tempDir();
    const fixture = readFileSync(join(import.meta.dir, "fixtures", "profile-proton.toml"), "utf8");
    writeFileSync(join(dir, "profile.toml"), `${fixture}\n[browser]\ncdp_url = "${chromium.url}"\nchromium = "/nonexistent/chromium"\n`);
    const env = { PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), AMANATI_NBG_URL: "http://127.0.0.1:1/nbg" };
    return { chromium, env };
  }

  test("an order read: its ship-to address as the page prints it, in the record and in the summary", async () => {
    const { env } = world(READ);
    const json = await runScript("etsy.ts", ["order", ID, "--json"], env);
    expect(json.code).toBe(0);
    const record = JSON.parse(json.out) as { shipTo: string[] | null; order: { total: number } | null };
    expect(record.shipTo).toEqual([ADDRESS]);
    expect(record.order?.total).toBe(1);

    const plain = await runScript("etsy.ts", ["order", ID], env);
    expect(plain.code).toBe(0);
    expect(plain.out.split("\n")).toContain(`ship to: ${ADDRESS}`);
  });

  test("a page that shows no address: shipTo null in the record, and the summary says so", async () => {
    const { env } = world({ ...READ, shipTo: null });
    const json = await runScript("etsy.ts", ["order", ID, "--json"], env);
    expect(json.code).toBe(0);
    expect((JSON.parse(json.out) as { shipTo: unknown }).shipTo).toBeNull();

    const plain = await runScript("etsy.ts", ["order", ID], env);
    expect(plain.out.split("\n")).toContain("ship to: not shown");
  });

  test("a cancelled order: its own page opened, one line naming it, exit code 1, nothing brought forward, the tab closed", async () => {
    const { chromium, env } = world(CANCELED);

    const r = await runScript("etsy.ts", ["order", ID], env);
    expect(r.code).toBe(1);
    expect(r.err.trim().split("\n")).toEqual([
      `etsy: Etsy order ${ID} was cancelled: Etsy opens its cancelled orders in place of the purchase page, so there is nothing to read or file`,
    ]);
    expect(r.out).toBe("");
    expect(chromium.sent.filter((c) => c.method === "Page.navigate").map((c) => c.params.url)).toEqual([URL]);
    expect(chromium.sent.map((c) => c.method)).not.toContain("Page.bringToFront");
    expect(chromium.http).toContain("GET /json/close/TAB1");
  });
});
