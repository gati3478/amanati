// addon.ts — the seam an add-on skill attaches at. The skill's own job ends at the ledger; an
// add-on (addon-files.ts finds it) is told of a filing's dry run and of the filing, and adds its
// part to status, doctor, the dashboard and setup. One is a skill of its own beside this one.
// Every member answers for a profile that does not configure the add-on by doing nothing.

import { installedAddons } from "./addon-files.ts";
import type { Verdict } from "../setup/checks.ts";
import type { Extras } from "../dashboard/dashboard-data.ts";
import type { LedgerEntry } from "../ledger/ledger-format.ts";
import type { ParcelSource, ParcelView } from "../core/parcel.ts";
import type { Value } from "../core/profile-text.ts";
import type { Profile, ProfilePart } from "../core/profile.ts";

// Which filing a dry run was for: a create (its parcel not numbered yet) or an update of one parcel.
export type Filing = "create" | "update";

// What setup hands an add-on: a question (its first line the question, the lines under it what it
// is for), a line said, and `needs`, the questions it will ask whatever is answered, so a named
// command lacking some names them all at once.
export type Asks = {
  ask(key: string, question: string): Promise<string>;
  say(line: string): void;
  needs(asks: readonly (readonly [string, string])[]): void;
};

export type Addon = ProfilePart & {
  usesBrowser(profile: Profile): boolean;

  // One yes covers the order (ruled 17-11-2026): `preview` prints the add-on's part of a dry run,
  // `filed` runs after the filing the user said yes to, `unnumbered` when the forwarder gave the
  // new parcel no number. `listed`: a create's parcel as its forwarder will list it; null once listed.
  filing: {
    preview(profile: Profile, spec: string, filing: Filing, entry: LedgerEntry, listed: ParcelView | null): Promise<void>;
    filed(profile: Profile, spec: string, filing: Filing, entry: LedgerEntry, listed: ParcelView | null): Promise<void>;
    unnumbered(profile: Profile, spec: string): void;
  };

  // A source of status items: what its command last stored (state.ts, under `source`), each text
  // an item, and its age said. `command` is the script `status --all` runs, then its arguments.
  status: {
    source: string;
    has(profile: Profile): boolean;
    never: string;
    refresh: string;
    command: [string, ...string[]];
    shape(stored: unknown): boolean;
    texts(stored: unknown): string[];
  };

  // Its lines of doctor. `browser`: whether the debugging browser answers.
  checks(profile: Profile, browser: boolean): Promise<(Verdict | null)[]>;

  // Its part of the dashboard, over the parcels and ledger read at `at`, the export's moment;
  // `options` are its own of `dashboard.ts refresh`. `read` is a promise, so the add-on's own reads
  // run beside the forwarders' rather than after them. null: nothing to add.
  // `panel`: the section of the page that draws its part, as dashboard-page.ts (withPanels) takes it.
  dashboard: {
    options: Record<string, string>;
    panel(): string;
    extras(
      profile: Profile,
      opts: Map<string, string>,
      read: Promise<{ parcels: ParcelView[]; ledger: Map<string, LedgerEntry>; sources: ParcelSource[]; at: string }>,
    ): Promise<Extras | null>;
  };

  // Its part of setup (`setup.ts add <id>`): `ask` gives its table, or the keys the profile's table
  // lacks, or null when there is nothing to add; `check` proves them on the profile as it would then
  // be, and a FIX writes nothing.
  setup: {
    done(profile: Profile): boolean;
    flags: string[]; // the keys its questions are asked under, a named command's flags
    ask(io: Asks, profile: Profile): Promise<{ header: string; values: Record<string, Value> } | null>;
    check(profile: Profile): Promise<Verdict | null>;
  };
};

export const addons = async (): Promise<Addon[]> => (await installedAddons()) as Addon[];
