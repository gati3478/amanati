// carrier-track.ts — asks carriers' own trackers (core/carriers.ts) whether they handed a parcel on
// to another carrier, in a headless Chromium of its own: each code's page is opened and the answer
// to the page's own request read. A page that shows a captcha instead fails its code; nothing here
// solves one or asks again.

import { carrierOf, type Handoff } from "../core/carriers.ts";
import { ParcelError } from "../core/errors.ts";
import { normalizeStored } from "../core/track.ts";
import { openTab, withTab } from "./browser.ts";
import { type Headless, launchHeadless } from "./browser-launch.ts";

// YunExpress's page asks for its answer 24 to 29 s after it opens (seen 22-12-2026): three times that.
const LISTEN_MS = 90_000;

// `notHandedOn`: codes their carrier still carries; `failed`: codes whose tracker could not be read, and why.
export type Lookup = {
  found: Handoff[];
  notHandedOn: { code: string; carrier: string }[];
  failed: { code: string; carrier: string; why: string }[];
};

// Each code a carrier in the table reads, asked of that carrier's tracker; any other is not asked.
// One browser for them all, stopped after; none is started when no code is asked.
export async function lookUpHandoffs(chromium: string, codes: string[]): Promise<Lookup> {
  const asked = [...new Set(codes.map(normalizeStored))].flatMap((code) => {
    const carrier = code ? carrierOf(code) : null;
    return code && carrier ? [{ code, carrier }] : [];
  });
  const looked: Lookup = { found: [], notHandedOn: [], failed: [] };
  if (!asked.length) {
    return looked;
  }

  const failed = (code: string, carrier: string, e: unknown): void => {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    looked.failed.push({ code, carrier, why: e.message });
  };

  let browser: Headless;
  try {
    browser = await launchHeadless(chromium);
  } catch (e) {
    asked.forEach(({ code, carrier }) => failed(code, carrier.name, e));
    return looked;
  }

  try {
    for (const { code, carrier } of asked) {
      try {
        const tab = await openTab(browser.base);
        const heard = await withTab(tab, () => tab.listen(carrier.page(code), carrier.answer, LISTEN_MS));
        const handoff = carrier.read(heard.body, code);
        if (handoff) {
          looked.found.push(handoff);
        } else {
          looked.notHandedOn.push({ code, carrier: carrier.name });
        }
      } catch (e) {
        failed(code, carrier.name, e);
      }
    }
  } finally {
    await browser.stop();
  }

  return looked;
}
