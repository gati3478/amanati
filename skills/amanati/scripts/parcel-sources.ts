// parcel-sources.ts — each forwarder the profile configures, as a ParcelSource: its live parcels as
// views and its customs line. A forwarder with a client joins here.

import { Boxette } from "./boxette-client.ts";
import { BOOK_CATEGORIES, BOXETTE_ID, boxetteView } from "./boxette-rules.ts";
import { Camex } from "./camex-client.ts";
import type { CamexSettings } from "./camex-profile.ts";
import { BOOK_TYPES, CAMEX_ID, camexView } from "./camex-rules.ts";
import { CUSTOMS_LINE_GEL, type Line300 } from "./customs.ts";
import { nbgRates } from "./nbg.ts";
import { ParcelError } from "./errors.ts";
import type { ParcelSource } from "./parcel.ts";
import type { Profile } from "./profile.ts";
import { Usa2Georgia } from "./usa2georgia-client.ts";
import type { U2gSettings } from "./usa2georgia-profile.ts";
import { BOOK_CODES, U2G_ID, u2gView } from "./usa2georgia-rules.ts";

export function boxetteSource(bx: Boxette): ParcelSource {
  return {
    forwarder: BOXETTE_ID,
    bookCategories: BOOK_CATEGORIES,
    keepsDelivered: true,
    parcels: async () => (await bx.parcels()).map(boxetteView),
    line: () => bx.limits(),
    secrets: async () => [await bx.roomCode()],
    relogin: async () => void (await bx.login()),
  };
}

// Camex's site states neither the line nor a rate: the line is the law's, the rates NBG's own.
// Its list carries no category (a filing's ledger entry does), and its room code is the profile's
// (profile.forwarders), not read here.
export function camexSource(cx: Camex, rates: () => Promise<Line300["rates"]> = nbgRates): ParcelSource {
  return {
    forwarder: CAMEX_ID,
    bookCategories: BOOK_TYPES,
    keepsDelivered: false, // its history shows only the latest
    parcels: async () => (await cx.parcels()).map(camexView),
    line: async () => ({ limitGel: CUSTOMS_LINE_GEL, rates: await rates() }),
    secrets: async () => [],
  };
}

// USA2Georgia states neither the line nor a rate either. Its received list is read only as far as
// its latest page, and its lists carry no category (a filing's ledger entry does).
export function u2gSource(ug: Usa2Georgia, rates: () => Promise<Line300["rates"]> = nbgRates): ParcelSource {
  return {
    forwarder: U2G_ID,
    bookCategories: BOOK_CODES,
    keepsDelivered: false,
    parcels: async () => {
      const parcels = await ug.parcels();
      // The flights' days date only a parcel on a flight: without one, the request is not made.
      const flights = parcels.some((p) => p.flight && p.stage !== "delivered") ? await ug.flights() : new Map();
      // Freight is known only for the account as a whole, and matters only for a parcel in Tbilisi.
      const settled = parcels.some((p) => p.stage === "arrived") && !(await ug.owes());
      return parcels.map((p) => u2gView(p, flights, settled));
    },
    line: async () => ({ limitGel: CUSTOMS_LINE_GEL, rates: await rates() }),
    secrets: async () => [await ug.roomCode()],
  };
}

export function sourcesFor(profile: Profile): ParcelSource[] {
  const camex = profile.settings.get(CAMEX_ID) as CamexSettings | undefined;
  const u2g = profile.settings.get(U2G_ID) as U2gSettings | undefined;
  return [
    ...(profile.boxette ? [boxetteSource(new Boxette(profile.boxette, profile.secrets))] : []),
    ...(camex ? [camexSource(new Camex(camex, profile.secrets))] : []),
    ...(u2g ? [u2gSource(new Usa2Georgia(u2g, profile.secrets))] : []),
  ];
}

// The one customs line, at every source's rates; for a currency two sources rate, the first
// source's rate (both read NBG's).
export function mergeLines(lines: Line300[]): Line300 {
  if (!lines.length) {
    throw new ParcelError("no forwarder gave a customs line");
  }

  const limits = [...new Set(lines.map((l) => l.limitGel))];
  if (limits.length > 1) {
    throw new ParcelError(`the forwarders disagree on the customs line: ${limits.join(", ")} GEL`);
  }

  return { limitGel: limits[0], rates: Object.assign({}, ...[...lines].reverse().map((l) => l.rates)) };
}
