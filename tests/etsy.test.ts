// etsy.ts: the purchase page read on a scripted tab, the wait for the user when it is not showing,
// and the arguments refused before any profile or browser is touched.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { BrowserError } from "../plugin/skills/amanati/scripts/browser/browser.ts";
import { HandOver, readBlocks } from "../plugin/skills/amanati/scripts/etsy.ts";
import { type Blocks, EXTRACT, READY } from "../plugin/skills/amanati/scripts/etsy/etsy-page.ts";
import { runScript, sealedHome } from "./harness.ts";

const URL = "https://www.etsy.com/your/purchases/1000000001";
const NONE: Blocks = { info: [], items: [], summary: [], status: [], links: [] };
const SHOWN: Blocks = { ...NONE, info: ["Order #1000000001"], items: [["A Made-Up Mod", "$1.00", "Qty: 1"]], summary: ["Total", "$1.00"] };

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
afterEach(() => {
  said.mockRestore();
});

describe("readBlocks", () => {
  test("a purchase page is read at once: nothing brought forward, no wait", async () => {
    const s = scripted([SHOWN]);
    expect(await readBlocks(s.tab, URL, 1000)).toEqual(SHOWN);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract"]);
    expect(said).not.toHaveBeenCalled();
  });

  test("no purchase page: the tab comes forward, the user is told, and the page is read once it shows", async () => {
    const s = scripted([NONE, SHOWN]);
    expect(await readBlocks(s.tab, URL, 120_000)).toEqual(SHOWN);
    expect(s.calls).toEqual([`navigate ${URL}`, "extract", "front", "wait READY 120000", "extract"]);
    expect(said.mock.calls[0]![0]).toMatch(/sign in, or answer the check, in the Chromium window brought forward.*waiting up to 2 min/);
  });

  test("a wait that runs out is a hand-over: exit code 2, the reason said", async () => {
    const s = scripted([NONE], async () => {
      throw new BrowserError("Etsy's purchase page: nothing within 1 s");
    });
    const e = await readBlocks(s.tab, URL, 1000).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(HandOver);
    expect((e as HandOver).exitCode).toBe(2);
    expect((e as HandOver).message).toMatch(/no purchase page \(not signed in, or a check of its own\).*tab left open/);
  });

  test("any other failure of the wait is not taken for the user's", async () => {
    const s = scripted([NONE], async () => {
      throw new TypeError("broken");
    });
    await expect(readBlocks(s.tab, URL, 1000)).rejects.toThrow(TypeError);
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
