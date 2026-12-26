// parcel.ts — a parcel as every forwarder's list can give it: what status, the dashboard, an add-on and
// the ledger check read, so none of them knows any forwarder's own fields or status codes. Pure.

import type { Line300, Neighbour } from "./customs.ts";
import type { Currency } from "./money.ts";
import type { AccountAnswer } from "../forwarders/forwarder-table.ts";

// What customs asks, where its words are missing or cannot be shown.
export const UNSAID_ASK = "a question";

// The stages a forwarder's statuses map to. A status a forwarder adds later keeps its own name
// (lowercased), so the parcel still shows.
export const STAGES = ["expected", "warehouse", "transit", "arrived", "delivered"] as const;

export type ParcelView = {
  forwarder: string; // the profile's [forwarders.<id>]
  id: number; // the forwarder's parcel id
  track: string | null;
  alias?: string; // a second track code the forwarder holds for it, another carrier's
  shop: string | null; // as the forwarder stores it (a hostname, or a name typed in its web app)
  stage: string; // one of STAGES, or an unknown status's own name
  declared: number | null; // minor units of `currency`; null while not declared
  currency: Currency;
  freightPaid: boolean | null; // null until the forwarder has billed it
  heldAtCustoms: boolean;
  customsAsks?: { what: string[]; where: string }; // of a held parcel: what customs waits for, in the forwarder's words, and the address of the page that takes the answer
  customsUnread?: { where: string; why: string }; // whether customs asks anything of it could not be read: the page to look at, and what the read failed on
  notDeclared: boolean; // the forwarder registered it on arrival, with no declaration
  declareHint?: string; // how such a parcel is declared at this forwarder, as status says it
  // At a forwarder that lists a parcel declared in advance under a new id on arrival: the command
  // that moves the advance id's ledger lines onto it, given both ids.
  arrivalCommand?: string;
  // At a forwarder that lists a parcel another carrier took over under a new code as a new parcel:
  // the fix, a command of `{id}` (that parcel) and `{advance}` (the one declared in advance).
  handoffCommand?: string;
  splitFlights: boolean; // kept off a flight with same-store parcels
  readyForPickup: boolean;
  // YYYY-MM-DD the parcel entered its stage, when the forwarder says. An arrived one's may be the day it is
  // handed out from, which can be still to come (USA2Georgia's).
  since: string | null;
  eta?: string; // YYYY-MM-DD the forwarder expects it in Tbilisi, where it gives one (Boxette once flown, USA2Georgia in the air, Camex where its flight's heading says)
  landed?: string; // YYYY-MM-DD it reached Tbilisi, where the forwarder keeps that day
  origin?: string; // where it flies from, for a forwarder with several warehouses: parcels of two origins never share a flight
};

// A parcel or flight that landed in Tbilisi, as its forwarder tells it: the day it was handed out,
// and how many days after the day the forwarder expected it (−2: two days early). `stated` is false
// where the forwarder said only that it arrived: not early, and how late it does not say (`after` 0).
export type Landing = {
  forwarder: string;
  origin: string | null;
  of: "parcel" | "flight";
  day: string;
  after: number;
  stated: boolean;
};

// One forwarder's side of the seam: its parcels, and the customs line at its rates.
export interface ParcelSource {
  readonly forwarder: string;
  readonly keepsDelivered: boolean; // its list holds every parcel it ever had; false when old ones drop out of it
  parcels(): Promise<ParcelView[]>;
  line(): Promise<Line300>;
  secrets(): Promise<string[]>; // what identifies the user's account there (its room code): never exported
  // Only for a source whose list may show less of a total than it was sent: what it keeps of one,
  // in minor units. A total listed so is the total sent.
  keeps?(sent: number): number;
  // Only for a source whose table asks an `account` question: what the account holds of each, by key.
  account?(): Promise<Record<string, AccountAnswer>>;
  // Only for a source that keeps its sign-in between runs: signs in again with the profile's
  // login, so a check proves that login and not the sign-in kept.
  relogin?(): Promise<void>;
  // Only for a source whose flights say how they landed, where its parcels' own days do not: the
  // latest that landed. Asked while one of its parcels is in the air with an expected day.
  landings?(): Promise<Landing[]>;
}

type Flyer = Pick<ParcelView, "forwarder" | "origin">;

// Two parcels of one forwarder may share a flight unless both name an origin and the two differ: one
// that names none yet (declared before it arrived) may fly from either.
export const mayFlyTogether = (a: Flyer, b: Flyer): boolean =>
  a.forwarder === b.forwarder && (!a.origin || !b.origin || a.origin === b.origin);

// The parcels of `views` that each flight `p` may take could carry with it, `p` among them. A
// parcel of no origin yet may take any origin's flight, never two: one group per origin beside it.
// mayFlyTogether is not transitive (gb and eu each fly with it, never with each other), so its
// mates are not one group.
export function flightGroups(p: Flyer, views: readonly ParcelView[]): ParcelView[][] {
  const mates = views.filter((x) => mayFlyTogether(x, p));
  const origins = [...new Set(mates.map((x) => x.origin).filter(Boolean))];
  return origins.length > 1 ? origins.map((o) => mates.filter((x) => !x.origin || x.origin === o)) : [mates];
}

// Not yet left the origin warehouse.
export const isWaiting = (v: ParcelView): boolean => v.stage === "expected" || v.stage === "warehouse";

// Customs sums same-store parcels that may share a flight: those that wait.
export function neighboursOf(views: ParcelView[]): Neighbour[] {
  return views.map((v) => ({
    id: v.id,
    shop: v.shop ?? "",
    declared: v.declared,
    currency: v.currency,
    waiting: isWaiting(v),
    splitFlights: v.splitFlights,
  }));
}
