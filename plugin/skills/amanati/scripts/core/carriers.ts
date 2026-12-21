// carriers.ts — carriers whose own public tracker shows the code of the carrier they handed a parcel
// on to, as a forwarder then lists it: a box YunExpress carried as YT… reaches Boxette under the
// last-mile carrier's code, as a parcel with no order on record. Pure.

import { ParcelError } from "./errors.ts";
import { isObject } from "./order.ts";
import { normalizeStored, sameTrack, trackSuffix } from "./track.ts";

// `next`: the code the carrier handed the parcel on under; `nextCarrier`: who took it, as the tracker names them.
export type Handoff = { code: string; carrier: string; next: string; nextCarrier: string | null };

export type Carrier = {
  name: string;
  code: RegExp; // a normalized track code of this carrier's
  page: (code: string) => string; // the tracker's page for a code
  answer: string; // the request the page's own script makes for it, as a CDP Fetch urlPattern glob
  read: (body: string, code: string) => Handoff | null; // that request's answer: null when not handed on
};

// The text of an HTML note, a line per paragraph.
const textOf = (html: string): string =>
  html
    .replace(/<\/p>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replaceAll("&nbsp;", " ");

const LAST_MILE = /^\s*Last Mile:\s*(.+?)\s*$/m;

const YUNEXPRESS = "YunExpress";

// The page signs its own Track/Query request, and one without that signature is refused (HTTP 405,
// 21-12-2026): the page is opened and its request's answer heard, never asked for directly.
const yunExpress: Carrier = {
  name: YUNEXPRESS,
  code: /^YT\d{16}$/,
  page: (code) => `https://www.yuntrack.com/parcelTracking?id=${code}`,
  answer: "https://services.yuntrack.com/Track/Query*",
  read: (body, code) => {
    const missing = (what: string): never => {
      throw new ParcelError(`${YUNEXPRESS}'s answer ${what}`);
    };

    let answer: unknown;
    try {
      answer = JSON.parse(body);
    } catch {
      return missing("is not JSON");
    }

    const list = isObject(answer) ? answer.ResultList : undefined;
    if (!Array.isArray(list)) {
      return missing("has no ResultList");
    }

    const entry = list.find(
      (x) =>
        isObject(x) &&
        (sameTrack(normalizeStored(x.Id), code) || (isObject(x.TrackInfo) && sameTrack(normalizeStored(x.TrackInfo.WaybillNumber), code))),
    ) as Record<string, unknown> | undefined;
    if (!entry) {
      return missing(`lists no parcel …${trackSuffix(code)}`);
    }

    const info = entry.TrackInfo;
    if (!isObject(info)) {
      return missing("has no TrackInfo for its parcel");
    }

    const next = normalizeStored(info.TrackingNumber);
    if (!next || sameTrack(next, code)) {
      return null;
    }

    const notes = typeof info.AdditionalNotes === "string" ? LAST_MILE.exec(textOf(info.AdditionalNotes)) : null;
    return { code, carrier: YUNEXPRESS, next, nextCarrier: notes?.[1] || null };
  },
};

export const CARRIERS: readonly Carrier[] = [yunExpress];

// The carrier in the table whose tracker reads this track code, as a forwarder or the ledger stores it.
export function carrierOf(track: string | null): Carrier | null {
  const code = normalizeStored(track);
  return (code && CARRIERS.find((c) => c.code.test(code))) || null;
}
