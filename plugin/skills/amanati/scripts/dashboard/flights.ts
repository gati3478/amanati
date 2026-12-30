// flights.ts — the dashboard's timeline (docs/DECISIONS.md § The dashboard): the parcels in the air
// as flights, each with the day its forwarder expects it in Tbilisi where one is given, and a
// window around that day from how the forwarder's own landed parcels, or flights, kept it. Nothing
// is invented: a forwarder that gives no expected day gets no window and no day. Pure.

import { DAY_MS, ISO_DAY_LENGTH } from "../core/calendar.ts";
import type { Landing, ParcelView } from "../core/parcel.ts";

// A record is the last this many landings; fewer than RECORD_MIN say too little to draw a window.
export const RECORD_SIZE = 100;
export const RECORD_MIN = 10;
const EARLY_PERCENTILE = 0.1;
const MEDIAN = 0.5;
const PERCENT = 100;

// How a forwarder's landed parcels, or flights from one origin, came against the day it expected
// them, in days (−2: two days early). `early` never passes the expected day: it is the window's end,
// and a landing after it is late. `likely` is none where most came late: no day up to it is likely. `inside`: the percentage of the record that landed
// in that window, counting only landings that said by how much; `unstated` said only that they
// arrived, so where there are any, `inside` is a floor.
export type ArrivalRecord = { basis: number; early: number; likely: number | null; inside: number; unstated: number; of: Landing["of"] };

export const LANE_STATES = ["ahead", "likely", "due", "due-today", "late", "open", "unknown"] as const;
type LaneState = (typeof LANE_STATES)[number];

// A flight: one forwarder's parcels in the air (in transit, not landed) sharing an origin, a flight day and an expected day.
// With an expected day: before the likely day (`ahead`), on it, after it (`due`), on the expected
// day, or past it (`late`, `days` past). With none: `open`, `days` since the flight; with no
// flight day either: `unknown`.
export type Lane = {
  key: string; // laneKey of its parcels
  forwarder: string;
  origin: string | null;
  flew: string | null;
  ahead: boolean; // the day it flies is still to come
  parcels: number;
  earliest: string | null;
  likely: string | null;
  expected: string | null;
  state: LaneState;
  days: number | null;
  basis: number | null;
  inside: number | null;
  unstated: number | null;
  recordOf: Landing["of"] | null;
};

const serial = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;
const dayOf = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, ISO_DAY_LENGTH);
const shift = (day: string, days: number): string => dayOf(serial(day) + days);
const at = (sorted: number[], p: number): number => sorted[Math.round((sorted.length - 1) * p)]!;

// A parcel in the air: in transit and not landed (a Boxette parcel at its Tbilisi office has).
export const inAir = (v: ParcelView): boolean => v.stage === "transit" && !v.landed;

// The flight a parcel in the air is on, as far as its forwarder's list tells flights apart.
export const laneKey = (v: ParcelView): string => [v.forwarder, v.origin ?? "", v.since ?? "", v.eta ?? ""].join("|");

// The landings among parcel views: those that carry both days.
export const parcelLandings = (views: ParcelView[]): Landing[] =>
  views
    .filter((v) => v.eta && v.landed)
    .map((v) => ({
      forwarder: v.forwarder,
      origin: v.origin ?? null,
      of: "parcel",
      day: v.landed!,
      after: serial(v.landed!) - serial(v.eta!),
      stated: true,
    }));

// The record of the landings given (one forwarder's, from one origin), the latest first. One that
// said only that it arrived counts as on the day, which no window can pass, and never as inside;
// a record none of whose landings said by how much is none.
export function arrivalRecord(landings: Landing[]): ArrivalRecord | null {
  const latest = [...landings].sort((a, b) => b.day.localeCompare(a.day)).slice(0, RECORD_SIZE);
  if (latest.length < RECORD_MIN || !latest.some((l) => l.stated)) {
    return null;
  }

  const sorted = latest.map((l) => l.after).sort((a, b) => a - b);
  const early = Math.min(0, at(sorted, EARLY_PERCENTILE));
  const median = at(sorted, MEDIAN);
  const likely = median > 0 ? null : median;
  // With no early end, or no likely day, the flight is said to land by the expected day: any day up to it is inside.
  const byLastDay = early === 0 || likely === null;
  const inside = latest.filter((l) => l.stated && l.after <= 0 && (byLastDay || l.after >= early)).length;
  return {
    basis: latest.length,
    early,
    likely,
    inside: Math.round((inside / latest.length) * PERCENT),
    unstated: latest.filter((l) => !l.stated).length,
    of: latest[0]!.of,
  };
}

// A record is one forwarder's from one origin.
const recordKey = (l: { forwarder: string; origin: string | null }): string => `${l.forwarder}|${l.origin ?? ""}`;

// Every flight among the views, in order: those with an expected day, the earliest first; then
// open ones, the oldest flight first; then those with no flight day. `today` is a Tbilisi day.
// `given`: the landings a forwarder tells apart from its parcels (ParcelSource.landings).
export function lanes(views: ParcelView[], today: string, given: Landing[] = []): Lane[] {
  const landings = [...parcelLandings(views), ...given];
  const records = new Map<string, ArrivalRecord | null>();
  const recordOf = (v: ParcelView): ArrivalRecord | null => {
    const key = recordKey({ forwarder: v.forwarder, origin: v.origin ?? null });
    if (!records.has(key)) {
      records.set(key, arrivalRecord(landings.filter((l) => recordKey(l) === key)));
    }

    return records.get(key)!;
  };

  const groups = new Map<string, [ParcelView, ...ParcelView[]]>();
  for (const v of views.filter(inAir)) {
    groups.set(laneKey(v), [...(groups.get(laneKey(v)) ?? []), v]);
  }

  const all = [...groups.values()].map(([v, ...rest]): Lane => {
    const base = {
      key: laneKey(v),
      forwarder: v.forwarder,
      origin: v.origin ?? null,
      flew: v.since,
      ahead: v.since !== null && v.since > today,
      parcels: rest.length + 1,
    };
    if (!v.eta) {
      const none = { earliest: null, likely: null, expected: null, basis: null, inside: null, unstated: null, recordOf: null };
      return v.since
        ? { ...base, ...none, state: "open", days: Math.max(0, serial(today) - serial(v.since)) } // one may be dated ahead
        : { ...base, ...none, state: "unknown", days: null };
    }

    const r = recordOf(v);
    const likely = r && r.likely !== null ? shift(v.eta, r.likely) : null;
    const t = serial(today);
    const state: LaneState =
      t > serial(v.eta)
        ? "late"
        : t === serial(v.eta)
          ? "due-today"
          : likely === null || t > serial(likely)
            ? "due"
            : t === serial(likely)
              ? "likely"
              : "ahead";
    return {
      ...base,
      earliest: r ? shift(v.eta, r.early) : v.eta,
      likely,
      expected: v.eta,
      state,
      days: state === "late" ? t - serial(v.eta) : null,
      basis: r?.basis ?? null,
      inside: r?.inside ?? null,
      unstated: r?.unstated ?? null,
      recordOf: r?.of ?? null,
    };
  });

  const rank = (l: Lane): number => (l.expected ? 0 : l.flew ? 1 : 2);
  // The day it is drawn to land on: its likely one, or once that has passed the last it may.
  const lands = (l: Lane): string => (l.likely !== null && l.likely >= today ? l.likely : (l.expected ?? ""));
  return all.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      lands(a).localeCompare(lands(b)) ||
      (a.expected ?? "").localeCompare(b.expected ?? "") ||
      (a.flew ?? "").localeCompare(b.flew ?? ""),
  );
}
