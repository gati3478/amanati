// carrier-track.ts — asks carriers' own trackers (core/carriers.ts) whether they handed a parcel on
// to another carrier: a tracker that is a plain request is asked directly; a page is opened in a
// headless Chromium of its own, started only for such a code, and the answer to the page's own
// request read. A page that shows a captcha instead fails its code; nothing here solves one or asks
// again.

import { type Carrier, carrierOf, type Handoff } from "../core/carriers.ts";
import { ParcelError } from "../core/errors.ts";
import { normalizeStored } from "../core/track.ts";
import { openTab, withTab } from "./browser.ts";
import { type Headless, launchHeadless } from "./browser-launch.ts";

// YunExpress's page asks for its answer 24 to 29 s after it opens (seen 22-12-2026): three times that.
const LISTEN_MS = 90_000;
// ShipBob's API answered in about a second (seen 22-12-2026).
const REQUEST_TIMEOUT_MS = 30_000;

// AMANATI_TRACKERS_URL stands in for every tracker's host in the sealed tests: the request's path
// is asked of it instead, as AMANATI_NBG_URL does for NBG.
function requestUrl(url: string): string {
  const standIn = process.env.AMANATI_TRACKERS_URL;
  if (!standIn) {
    return url;
  }

  const u = new URL(url);
  return `${standIn.replace(/\/$/, "")}${u.pathname}${u.search}`;
}

// A plain request's answer, or a ParcelError naming the carrier: no answer, or a status that is no success.
async function requested(carrier: Carrier & { request: (code: string) => string }, code: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(requestUrl(carrier.request(code)), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw new ParcelError(`${carrier.name}'s tracker did not answer (${(e as Error).message})`);
  }

  if (!res.ok) {
    throw new ParcelError(`${carrier.name}'s tracker answered HTTP ${res.status}`);
  }

  return await res.text();
}

// `notHandedOn`: codes their carrier still carries; `failed`: codes whose tracker could not be read, and why.
export type Lookup = {
  found: Handoff[];
  notHandedOn: { code: string; carrier: string }[];
  failed: { code: string; carrier: string; why: string }[];
};

// Each code a carrier in the table reads, asked of that carrier's tracker; any other is not asked.
// One browser for every code whose tracker is a page, started at the first and stopped after; none
// when no such code is asked.
export async function lookUpHandoffs(chromium: string, codes: string[]): Promise<Lookup> {
  const asked = [...new Set(codes.map(normalizeStored))].flatMap((code) => {
    const carrier = code ? carrierOf(code) : null;
    return code && carrier ? [{ code, carrier }] : [];
  });
  const looked: Lookup = { found: [], notHandedOn: [], failed: [] };

  // The browser once started, or why it could not be: every page's code then fails with that.
  let browser = null as Headless | ParcelError | null;
  const heard = async (carrier: Carrier & { page: (code: string) => string; answer: string }, code: string): Promise<string> => {
    if (browser === null) {
      try {
        browser = await launchHeadless(chromium);
      } catch (e) {
        if (!(e instanceof ParcelError)) {
          throw e;
        }

        browser = e;
      }
    }

    if (browser instanceof ParcelError) {
      throw browser;
    }

    const tab = await openTab(browser.base);
    return (await withTab(tab, () => tab.listen(carrier.page(code), carrier.answer, LISTEN_MS))).body;
  };

  try {
    for (const { code, carrier } of asked) {
      try {
        const body = "request" in carrier ? await requested(carrier, code) : await heard(carrier, code);
        const handoff = carrier.read(body, code);
        if (handoff) {
          looked.found.push(handoff);
        } else {
          looked.notHandedOn.push({ code, carrier: carrier.name });
        }
      } catch (e) {
        if (!(e instanceof ParcelError)) {
          throw e;
        }

        looked.failed.push({ code, carrier: carrier.name, why: e.message });
      }
    }
  } finally {
    if (browser !== null && !(browser instanceof ParcelError)) {
      await browser.stop();
    }
  }

  return looked;
}
