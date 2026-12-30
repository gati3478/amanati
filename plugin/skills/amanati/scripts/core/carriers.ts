// carriers.ts — carriers whose own public tracker shows the code of the carrier they handed a parcel
// on to, as a forwarder then lists it: a box YunExpress carried as YT…, or a shop shipped through
// ShipBob as SB…, reaches Boxette under the last-mile carrier's code, as a parcel with no order on
// record. Pure.

import { ParcelError } from "./errors.ts";
import { isObject } from "./order.ts";
import { normalizeStored, sameTrack, trackSuffix } from "./track.ts";

// `next`: the code the carrier handed the parcel on under; `nextCarrier`: who took it, as the tracker names them.
export type Handoff = { code: string; carrier: string; next: string; nextCarrier: string | null };

// Whether a carrier's tracker showed a parcel under code `from` handed on under code `to`.
export const isHandedOn = (handoffs: readonly Handoff[], from: string | null, to: string | null): boolean =>
  handoffs.some((h) => sameTrack(h.code, from) && sameTrack(h.next, to));

// A tracker is read one of two ways: a page whose own request is heard in a browser (one that
// signs its request), or a plain request any client may make, with no browser started.
export type Carrier = {
  name: string;
  code: RegExp; // a normalized track code of this carrier's
  read: (body: string, code: string) => Handoff | null; // the tracker's answer: null when not handed on
} & (
  | {
      page: (code: string) => string; // the tracker's page for a code
      answer: string; // the request the page's own script makes for it, as a CDP Fetch urlPattern glob
    }
  | { request: (code: string) => string } // the tracker's own answer for a code, asked directly
);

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

const SHIPBOB = "ShipBob";

// A fulfilment service: its code names the shop's box, which a last-mile carrier relabels. Its API
// answers a plain GET, and a code it does not know with 204 and no body (both seen 22-12-2026).
const shipBob: Carrier = {
  name: SHIPBOB,
  code: /^SB[A-Z0-9]{15}$/,
  request: (code) => `https://api.shipbob.com/tracking/api/v1/tracking/${code}`,
  read: (body, code) => {
    const missing = (what: string): never => {
      throw new ParcelError(`${SHIPBOB}'s answer ${what}`);
    };

    if (!body.trim()) {
      return missing(`knows no parcel …${trackSuffix(code)}`);
    }

    let answer: unknown;
    try {
      answer = JSON.parse(body);
    } catch {
      return missing("is not JSON");
    }

    if (!isObject(answer) || !sameTrack(normalizeStored(answer.tracking_id), code)) {
      return missing(`is for no parcel …${trackSuffix(code)}`);
    }

    const next = normalizeStored(answer.carrier_tracking_number);
    if (!next || sameTrack(next, code)) {
      return null;
    }

    const lastMile = typeof answer.lastmile_carrier === "string" ? answer.lastmile_carrier.trim() : "";
    return { code, carrier: SHIPBOB, next, nextCarrier: lastMile || null };
  },
};

export const CARRIERS: readonly Carrier[] = [yunExpress, shipBob];

// The carrier in the table whose tracker reads this track code, as a forwarder or the ledger stores it.
export function carrierOf(track: string | null): Carrier | null {
  const code = normalizeStored(track);
  return (code && CARRIERS.find((c) => c.code.test(code))) || null;
}
