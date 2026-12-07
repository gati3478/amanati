// track.ts — tracking codes as carriers print them and as a forwarder stores them. Pure.

import { SpecError } from "./errors.ts";

function fail(msg: string): never {
  throw new SpecError(msg);
}

// Carriers print codes in groups ("1Z 999 AA1"); the warehouse scans them without spaces.
export function normalizeTrack(v: unknown): string | null {
  if (v == null) {
    return null;
  }

  if (typeof v !== "string") {
    fail(`trackCode must be a string or null (a number loses leading zeros), got ${JSON.stringify(v)}`);
  }

  return v.replace(/\s+/g, "").toUpperCase() || null;
}

// A code as Boxette stored it: lenient, since the stored value may be null or not a string.
export const normalizeStored = (v: unknown): string | null => (typeof v === "string" ? v.replace(/\s+/g, "").toUpperCase() || null : null);

// A USPS label's barcode prefixes the tracking number with 420 + the destination ZIP (or ZIP+4);
// shipping emails give the bare number. Boxette stores whichever was typed and its duplicate check
// matches exactly, so 420197209300100000000000000258 and 9300100000000000000258 are one parcel.
const USPS_ROUTING = /^420(\d{5}|\d{9})$/;

export function sameTrack(a: string | null, b: string | null): boolean {
  if (!a || !b) {
    return false;
  }

  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short === long || (long.endsWith(short) && USPS_ROUTING.test(long.slice(0, long.length - short.length)));
}

// How much of a track code may be shown: the last four digits, in a tag, a label or a preview.
export const SUFFIX_DIGITS = 4;
const NON_DIGITS = /\D/g;

// The code's last four digits, so "LZ123456700CN" gives "6700"; null with fewer.
export function trackSuffix(track: string): string | null {
  const digits = track.replace(NON_DIGITS, "");
  return digits.length >= SUFFIX_DIGITS ? digits.slice(-SUFFIX_DIGITS) : null;
}
