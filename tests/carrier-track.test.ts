// browser.ts's listen and carrier-track.ts against the stand-in Chromium (tests/fake-chromium.ts):
// a page's own request heard and let through, and each code's hand-off read off its answer.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BrowserError, openTab, withTab } from "../plugin/skills/amanati/scripts/browser/browser.ts";
import { lookUpHandoffs } from "../plugin/skills/amanati/scripts/browser/carrier-track.ts";
import { type FakeChromium, HEARD, HTML_TYPE, PREFLIGHT_ID, startFakeChromium } from "./fake-chromium.ts";
import { tempDir } from "./harness.ts";

const BODY = readFileSync(join(import.meta.dir, "fixtures", "yuntrack-query.json"), "utf8");
const JSON_TYPE = "application/json; charset=utf-8";
const CODE = "YT2600000000000001";
const KEPT = "YT2600000000000002"; // a code YunExpress still carries
const PAGE = `https://www.yuntrack.com/parcelTracking?id=${CODE}`;
const PATTERN = "https://services.yuntrack.com/Track/Query*";

// The fixture's one entry as the answer for `code`, its fields changed.
const answerFor = (code: string, trackInfo: Record<string, unknown> = {}): string => {
  const live = JSON.parse(BODY);
  live.ResultList[0].Id = code;
  live.ResultList[0].TrackInfo = { ...live.ResultList[0].TrackInfo, WaybillNumber: code, ...trackInfo };
  return JSON.stringify(live);
};

let chromium: FakeChromium;
beforeEach(() => {
  chromium = startFakeChromium();
});
afterEach(() => {
  chromium.stop();
});

describe("listen", () => {
  test("returns the answer to the page's own request, as the page's script made it, and lets the request through", async () => {
    chromium.heard.set(PAGE, { type: JSON_TYPE, body: BODY });
    const tab = await openTab(chromium.url);
    const got = await withTab(tab, () => tab.listen(PAGE, PATTERN, 2_000));

    expect(got).toEqual({ status: 200, type: JSON_TYPE, body: BODY });
    expect(chromium.sent).toContainEqual({
      method: "Fetch.enable",
      params: { patterns: [{ urlPattern: PATTERN, requestStage: "Response" }] },
    });
    expect(chromium.sent).toContainEqual({ method: "Fetch.continueRequest", params: { requestId: HEARD } });
    expect(chromium.sent.map((s) => s.method)).not.toContain("Fetch.failRequest");
    expect(chromium.sent.map((s) => s.method).at(-1)).toBe("Fetch.disable");
  });

  test("a CORS preflight before the page's request is let through unread, and the request's own answer returned", async () => {
    chromium.heard.set(PAGE, { type: JSON_TYPE, body: BODY, preflight: true });
    const tab = await openTab(chromium.url);
    const got = await withTab(tab, () => tab.listen(PAGE, PATTERN, 2_000));

    expect(got).toEqual({ status: 200, type: JSON_TYPE, body: BODY });
    expect(chromium.sent).toContainEqual({ method: "Fetch.continueRequest", params: { requestId: PREFLIGHT_ID } });
    expect(chromium.sent).not.toContainEqual({ method: "Fetch.getResponseBody", params: { requestId: PREFLIGHT_ID } });
  });

  test("a page whose request never comes is a timeout naming the page, not the code", async () => {
    const tab = await openTab(chromium.url);
    const late = await withTab(tab, () => tab.listen(PAGE, PATTERN, 50)).catch((e: Error) => e);
    expect(late).toBeInstanceOf(BrowserError);
    expect((late as Error).message).toBe("the request https://www.yuntrack.com/parcelTracking makes took over 0.05 s");
  });

  test("a request the network fails rejects as capture's does", async () => {
    chromium.heard.set(PAGE, { type: "", body: "", errorReason: "InternetDisconnected" });
    const tab = await openTab(chromium.url);
    await expect(withTab(tab, () => tab.listen(PAGE, PATTERN, 2_000))).rejects.toThrow(
      "the browser could not load https://www.yuntrack.com/parcelTracking: InternetDisconnected",
    );
  });
});

describe("lookUpHandoffs", () => {
  // A stand-in for the profile's Chromium: it says the fake's port where Chromium would, logs the
  // throwaway profile it was given, and runs until stopped.
  const standIn = (): { bin: string; launches: () => string[] } => {
    const home = tempDir();
    const bin = join(home, "chromium");
    const log = join(home, "launches");
    writeFileSync(
      bin,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\necho "$d" >> "${log}"\nprintf '${new URL(chromium.url).port}\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"\nexec /bin/sleep 30\n`,
    );
    chmodSync(bin, 0o755);
    return { bin, launches: () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []) };
  };

  test("one browser for every code: each one's hand-off, or that it was not handed on; the browser stopped after", async () => {
    const { bin, launches } = standIn();
    chromium.heard.set(PAGE, { type: JSON_TYPE, body: BODY });
    chromium.heard.set(`https://www.yuntrack.com/parcelTracking?id=${KEPT}`, {
      type: JSON_TYPE,
      body: answerFor(KEPT, { TrackingNumber: "" }),
    });

    // A code no carrier in the table reads is not asked of any.
    const looked = await lookUpHandoffs(bin, [CODE, "yt 2600 0000 0000 0002", "1Z9990001999"]);
    expect(looked).toEqual({
      found: [{ code: CODE, carrier: "YunExpress", next: "SWX260000000000000099", nextCarrier: "US SWIFTX" }],
      notHandedOn: [{ code: KEPT, carrier: "YunExpress" }],
      failed: [],
    });
    expect(chromium.sent.filter((s) => s.method === "Page.navigate").map((s) => s.params.url)).toEqual([
      PAGE,
      `https://www.yuntrack.com/parcelTracking?id=${KEPT}`,
    ]);
    // Its throwaway profile is gone: stopped, and waited for.
    expect(launches()).toHaveLength(1);
    expect(existsSync(launches()[0]!)).toBe(false);
  });

  test("an answer that cannot be read (a captcha) fails that code alone, never solved or asked again", async () => {
    const { bin, launches } = standIn();
    chromium.heard.set(PAGE, { type: HTML_TYPE, body: "<html>Please verify you are human</html>" });
    chromium.heard.set(`https://www.yuntrack.com/parcelTracking?id=${KEPT}`, {
      type: JSON_TYPE,
      body: answerFor(KEPT, { TrackingNumber: "" }),
    });

    const looked = await lookUpHandoffs(bin, [CODE, KEPT]);
    expect(looked).toEqual({
      found: [],
      notHandedOn: [{ code: KEPT, carrier: "YunExpress" }],
      failed: [{ code: CODE, carrier: "YunExpress", why: "YunExpress's answer is not JSON" }],
    });
    expect(chromium.sent.filter((s) => s.method === "Page.navigate")).toHaveLength(2);
    expect(existsSync(launches()[0]!)).toBe(false);
  });

  test("no Chromium to start: every code fails, saying why", async () => {
    expect(await lookUpHandoffs("/nonexistent/chromium", [CODE])).toEqual({
      found: [],
      notHandedOn: [],
      failed: [
        {
          code: CODE,
          carrier: "YunExpress",
          why: "no Chromium at /nonexistent/chromium: install it, or set browser.chromium in the profile",
        },
      ],
    });
  });

  describe("a tracker that is a plain request (ShipBob's)", () => {
    const SB = "SBTESTAAAA0000001";
    const SB_PATH = `/tracking/api/v1/tracking/${SB}`;
    const SB_BODY = readFileSync(join(import.meta.dir, "fixtures", "shipbob-tracking.json"), "utf8");
    const SHIPBOB = { code: SB, carrier: "ShipBob", next: "SPXPHL260000000099", nextCarrier: "SpeedX" };
    const sealedTrackers = process.env.AMANATI_TRACKERS_URL;
    let server: ReturnType<typeof Bun.serve> | null = null;
    let asked: string[] = [];

    // A stand-in for the trackers' hosts at AMANATI_TRACKERS_URL, answering each path from `answers`.
    const serve = (answers: Record<string, Response | (() => Response)>): void => {
      asked = [];
      server = Bun.serve({
        port: 0,
        fetch: (req) => {
          const path = new URL(req.url).pathname.replace(/^\/trackers/, "");
          asked.push(path);
          const a = answers[path];
          return typeof a === "function" ? a() : (a?.clone() ?? new Response("not here", { status: 404 }));
        },
      });
      process.env.AMANATI_TRACKERS_URL = `http://127.0.0.1:${server.port}/trackers`;
    };
    afterEach(() => {
      server?.stop(true);
      server = null;
      process.env.AMANATI_TRACKERS_URL = sealedTrackers;
    });

    test("is asked without a browser: the hand-off read off its answer, no Chromium started", async () => {
      const { bin, launches } = standIn();
      serve({ [SB_PATH]: new Response(SB_BODY, { headers: { "content-type": JSON_TYPE } }) });

      expect(await lookUpHandoffs(bin, ["sbtest aaaa0000001"])).toEqual({ found: [SHIPBOB], notHandedOn: [], failed: [] });
      expect(asked).toEqual([SB_PATH]);
      expect(launches()).toEqual([]);
      expect(chromium.http).toEqual([]);
    });

    test("a code it does not know, an error status, or no answer fails that code alone, saying which", async () => {
      const { bin } = standIn();
      serve({ [SB_PATH]: () => new Response(null, { status: 204 }) });
      expect((await lookUpHandoffs(bin, [SB])).failed).toEqual([
        { code: SB, carrier: "ShipBob", why: "ShipBob's answer knows no parcel …0001" },
      ]);

      server!.stop(true);
      serve({ [SB_PATH]: () => new Response("busy", { status: 503 }) });
      expect((await lookUpHandoffs(bin, [SB])).failed).toEqual([
        { code: SB, carrier: "ShipBob", why: "ShipBob's tracker answered HTTP 503" },
      ]);

      process.env.AMANATI_TRACKERS_URL = sealedTrackers;
      const dead = (await lookUpHandoffs(bin, [SB])).failed;
      expect(dead).toHaveLength(1);
      expect(dead[0]!.why).toStartWith("ShipBob's tracker did not answer");
    });

    test("beside a page tracker: one browser for the page's codes, none for the request's, the codes in their order", async () => {
      const { bin, launches } = standIn();
      serve({ [SB_PATH]: new Response(SB_BODY, { headers: { "content-type": JSON_TYPE } }) });
      chromium.heard.set(PAGE, { type: JSON_TYPE, body: BODY });

      const looked = await lookUpHandoffs(bin, [SB, CODE]);
      expect(looked.found).toEqual([
        SHIPBOB,
        { code: CODE, carrier: "YunExpress", next: "SWX260000000000000099", nextCarrier: "US SWIFTX" },
      ]);
      expect(looked.failed).toEqual([]);
      expect(launches()).toHaveLength(1);
      expect(chromium.sent.filter((s) => s.method === "Page.navigate").map((s) => s.params.url)).toEqual([PAGE]);
    });
  });

  test("no code a carrier reads: no browser is started", async () => {
    const { bin, launches } = standIn();
    expect(await lookUpHandoffs(bin, ["1Z9990001999"])).toEqual({ found: [], notHandedOn: [], failed: [] });
    expect(launches()).toEqual([]);
    expect(chromium.http).toEqual([]);
  });
});
