// parcel-sources.ts — each forwarder the profile configures, as a ParcelSource: its live parcels as
// views and its customs line. A forwarder with a client joins here, by one opener: it reads the
// forwarder's table into its settings and keeps them, so no other file holds them untyped.

import { Boxette } from "./boxette/boxette-client.ts";
import { BOXETTE_TABLE, OFFICE_KEY } from "./boxette/boxette-profile.ts";
import { BOXETTE_ID, boxetteView, keptCents } from "./boxette/boxette-rules.ts";
import { Camex } from "./camex/camex-client.ts";
import { CAMEX_TABLE } from "./camex/camex-profile.ts";
import { CAMEX_ID, camexView } from "./camex/camex-rules.ts";
import type { Secrets } from "../managers/credentials.ts";
import { CUSTOMS_LINE_GEL, type Line300 } from "../core/customs.ts";
import { nbgRates } from "../core/nbg.ts";
import { ParcelError } from "../core/errors.ts";
import type { ParcelSource } from "../core/parcel.ts";
import type { Table } from "../core/toml-check.ts";
import type { ForwarderTable } from "./forwarder-table.ts";
import { Usa2Georgia } from "./usa2georgia/usa2georgia-client.ts";
import { U2G_TABLE } from "./usa2georgia/usa2georgia-profile.ts";
import { U2G_ID, customsAsks, onFlight, u2gView } from "./usa2georgia/usa2georgia-rules.ts";

export function boxetteSource(bx: Boxette): ParcelSource {
  return {
    forwarder: BOXETTE_ID,
    keepsDelivered: true,
    keeps: keptCents,
    parcels: async () => (await bx.parcels()).map(boxetteView),
    line: () => bx.limits(),
    secrets: async () => [await bx.roomCode()],
    account: async () => ({ [OFFICE_KEY]: await bx.offices() }),
    relogin: async () => void (await bx.login()),
  };
}

// Camex's site states neither the line nor a rate: the line is the law's, the rates NBG's own.
// Its list carries no category (a filing's ledger entry does), and its room code is the profile's
// (profile.forwarders), not read here.
export function camexSource(cx: Camex, rates: () => Promise<Line300["rates"]> = nbgRates): ParcelSource {
  return {
    forwarder: CAMEX_ID,
    keepsDelivered: false, // its history shows only the latest
    parcels: async () => (await cx.parcels()).map(camexView),
    line: async () => ({ limitGel: CUSTOMS_LINE_GEL, rates: await rates() }),
    secrets: async () => [],
    relogin: async () => void (await cx.login()),
  };
}

// USA2Georgia states neither the line nor a rate either. Its received list is read only as far as
// its latest page, and its lists carry no category (a filing's ledger entry does). Its landings are
// its landed flights', from the same read of the flight list as its parcels' days.
export function u2gSource(ug: Usa2Georgia, rates: () => Promise<Line300["rates"]> = nbgRates): ParcelSource {
  let read: ReturnType<Usa2Georgia["flights"]> | null = null;
  const flightList = (): ReturnType<Usa2Georgia["flights"]> => (read ??= ug.flights());
  return {
    forwarder: U2G_ID,
    keepsDelivered: false,
    parcels: async () => {
      const parcels = await ug.parcels();
      // The flights' days date only a parcel on a flight, and customs asks only of one: without one,
      // neither is read.
      const flying = parcels.some(onFlight);
      const flights = flying ? await flightList() : new Map();
      const { requests, unread } = flying ? await ug.customsRequests() : { requests: [], unread: null };
      const asks = customsAsks(parcels, requests);
      // Freight is known only for the account as a whole, and matters only for a parcel in Tbilisi.
      const settled = parcels.some((p) => p.stage === "arrived") && !(await ug.owes());
      return parcels.map((p) => u2gView(p, flights, settled, { asks: asks.get(p.id), unread }));
    },
    line: async () => ({ limitGel: CUSTOMS_LINE_GEL, rates: await rates() }),
    secrets: async () => [await ug.roomCode()],
    landings: async () => [...(await flightList()).values()].flatMap((f) => (f.landing ? [f.landing] : [])),
  };
}

// A scripted forwarder of one profile, opened: the reference of its login, and its source on a
// client made anew for each asker, so two readers share no session.
export type Scripted = { id: string; login: string; source(): ParcelSource };

// A profile, as far as this file reads one (profile.ts imports this file, never the reverse).
type Opened = { readonly scripted: readonly Scripted[] };

// What opens a forwarder of `table`. `open` reads the table as the profile's loader hands it over;
// `client` gives the forwarder's own command its client for that profile, typed, or undefined when
// the profile has no such table. `source` builds its source on a client: a test builds one on a
// stand-in, to hold the table's account questions to the keys the source's account() answers.
export type Opener<C = unknown> = {
  id: string;
  table: ForwarderTable;
  source(client: C): ParcelSource;
  open(t: Table, at: string, roomCodes: string[], ref: (v: unknown, at: string) => string, secrets: Secrets): Scripted;
  client(profile: Opened): C | undefined;
};

// The settings `table` reads never leave this closure: a client is made from them here, and found
// again by the opened forwarder it was made for.
export function opener<S extends { login: string }, C>(
  id: string,
  table: ForwarderTable<S>,
  connect: (settings: S, secrets: Secrets) => C,
  source: (client: C) => ParcelSource,
): Opener<C> {
  const clients = new WeakMap<Scripted, () => C>();
  return {
    id,
    table,
    source,
    open(t, at, roomCodes, ref, secrets) {
      const settings = table.parse(t, at, roomCodes, ref);
      const client = (): C => connect(settings, secrets);
      const scripted: Scripted = { id, login: settings.login, source: () => source(client()) };
      clients.set(scripted, client);
      return scripted;
    },
    client(profile) {
      const scripted = profile.scripted.find((s) => s.id === id);
      return scripted && clients.get(scripted)?.();
    },
  };
}

export const boxetteOpener = opener(BOXETTE_ID, BOXETTE_TABLE, (s, secrets) => new Boxette(s, secrets), boxetteSource);
export const camexOpener = opener(
  CAMEX_ID,
  CAMEX_TABLE,
  (s, secrets) => new Camex(s, secrets),
  (cx) => camexSource(cx),
);
export const u2gOpener = opener(
  U2G_ID,
  U2G_TABLE,
  (s, secrets) => new Usa2Georgia(s, secrets),
  (ug) => u2gSource(ug),
);

// One opener for each forwarder of forwarders.ts, in its order; a profile's sources take the
// profile's own.
export const OPENERS: readonly Opener[] = [boxetteOpener, camexOpener, u2gOpener];

export const sourcesFor = (profile: Opened): ParcelSource[] => profile.scripted.map((s) => s.source());

// The one customs line, at every source's rates; for a currency two sources rate, the first
// source's rate (both read NBG's).
export function mergeLines(lines: Line300[]): Line300 {
  if (!lines.length) {
    throw new ParcelError("no forwarder gave a customs limit");
  }

  const limits = [...new Set(lines.map((l) => l.limitGel))];
  if (limits.length > 1) {
    throw new ParcelError(`the forwarders disagree on the customs limit: ${limits.join(", ")} GEL`);
  }

  return { limitGel: limits[0]!, rates: Object.assign({}, ...[...lines].reverse().map((l) => l.rates)) };
}
