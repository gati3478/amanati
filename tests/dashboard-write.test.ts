// The dashboard's one writer (scripts/dashboard/dashboard-write.ts), which dashboard.ts refresh and status.ts
// share: it takes the reads a command already makes, and an add-on's part of the page starts at
// once rather than after them.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Addon } from "../plugin/skills/amanati/scripts/addon/addon.ts";
import { NO_EXTRAS } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { handOverLine, readsOf, writeDashboard, type DashboardReads } from "../plugin/skills/amanati/scripts/dashboard/dashboard-write.ts";
import { handed, keep, thisAccount, thisSession } from "../plugin/skills/amanati/scripts/dashboard/hand-over.ts";
import type { Landing, ParcelSource, ParcelView } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { loadProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { readState } from "../plugin/skills/amanati/scripts/core/state.ts";
import { tempDir } from "./harness.ts";
import { lacking, type Loose } from "./specs.ts";

const FIXTURE = join(import.meta.dir, "fixtures", "profile-proton.toml");

let kept: string | undefined;
beforeEach(() => {
  kept = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = tempDir();
});
afterEach(() => {
  if (kept === undefined) {
    delete process.env.XDG_CACHE_HOME;
  } else {
    process.env.XDG_CACHE_HOME = kept;
  }
});

const source: ParcelSource = {
  forwarder: "boxette",
  keepsDelivered: false,
  parcels: async () => [],
  line: async () => ({ limitGel: 300, rates: { USD: 2.7 } }),
  secrets: async () => ["BX5555"],
};

// A USA2Georgia parcel in the air from Delaware, with the day it is expected.
const flying = (over: Loose<ParcelView>): ParcelView =>
  lacking<ParcelView>({
    forwarder: "usa2georgia",
    id: 1,
    track: null,
    shop: null,
    stage: "transit",
    declared: 3900,
    currency: "USD",
    freightPaid: null,
    heldAtCustoms: false,
    notDeclared: false,
    splitFlights: false,
    readyForPickup: false,
    since: "2026-11-18",
    eta: "2026-12-02",
    origin: "DELAWARE",
    ...over,
  });

// An add-on whose part of the dashboard says whether the reads were in when it began.
function addon(began: boolean[]): Addon {
  const extras: Addon["dashboard"]["extras"] = async (_profile, _opts, read) => {
    let settled = false;
    void read.then(() => (settled = true));
    await Promise.resolve();
    began.push(settled);
    await read;
    return NO_EXTRAS;
  };
  return { dashboard: { options: {}, panel: () => "", extras } } as unknown as Addon;
}

test("an add-on's part starts before the forwarders' lists are in, and the files and the moment follow them", async () => {
  const profile = await loadProfile({ AMANATI_PROFILE: FIXTURE, HOME: process.env.HOME });
  const out = tempDir();
  let give: (r: DashboardReads) => void = () => {};
  const reads = new Promise<DashboardReads>((resolve) => (give = resolve));
  const began: boolean[] = [];

  const written = writeDashboard(profile, [source], reads, { installed: [addon(began)], opts: new Map(), out });
  await Bun.sleep(5);
  expect(began).toEqual([false]);

  give({ parcels: [], ledger: new Map(), line: { limitGel: 300, rates: { USD: 2.7 } } });
  const w = await written;
  expect(w.page).toBe(join(out, "dashboard.html"));
  expect(JSON.parse(readFileSync(w.file, "utf8")).parcels.rows).toEqual([]);
  expect(existsSync(w.page)).toBe(true);
  expect(readState().state.dashboard).toEqual({ at: w.at });
});

// A forwarder that tells its landings apart from its parcels (USA2Georgia's flights) is asked for them
// only while one of its parcels is in the air with an expected day: the only lane they shape.
test("the reads: a forwarder's landings, asked only while one of its parcels flies to an expected day", async () => {
  const profile = await loadProfile({ AMANATI_PROFILE: FIXTURE, HOME: process.env.HOME });
  const landing: Landing = { forwarder: "usa2georgia", origin: "DELAWARE", of: "flight", day: "2026-11-30", after: -2, stated: true };
  const asked = async (views: ParcelView[]) => {
    let calls = 0;
    const u2g: ParcelSource = {
      ...source,
      forwarder: "usa2georgia",
      parcels: async () => views,
      landings: async () => {
        calls += 1;
        return [landing];
      },
    };
    const reads = await readsOf(profile, [source, u2g]);
    return [calls, reads.landings];
  };
  expect([
    await asked([flying({})]),
    await asked([flying({ eta: undefined })]),
    await asked([flying({ stage: "arrived" })]),
    await asked([flying({ landed: "2026-12-01" })]),
    await asked([]),
  ]).toEqual([
    [1, [landing]],
    [0, []],
    [0, []],
    [0, []],
    [0, []],
  ]);
});

test("the reads' landings reach the export: a flight's lane takes its record from them", async () => {
  const profile = await loadProfile({ AMANATI_PROFILE: FIXTURE, HOME: process.env.HOME });
  const landings: Landing[] = Array.from({ length: 10 }, (_, n) => ({
    forwarder: "usa2georgia",
    origin: "DELAWARE",
    of: "flight",
    day: `2026-11-${10 + n}`,
    after: -2,
    stated: true,
  }));
  const reads = Promise.resolve({ parcels: [flying({})], ledger: new Map(), line: { limitGel: 300, rates: { USD: 2.7 } }, landings });
  const w = await writeDashboard(profile, [source], reads, { installed: [], opts: new Map(), out: tempDir() });
  const [row] = JSON.parse(readFileSync(w.file, "utf8")).flights.rows;
  expect([row.basis, row.recordFrom]).toEqual([10, "Delaware"]);
});

describe("the hand-over a written dashboard leaves while a page of the user's waits for it", () => {
  const marker = (): string => join(process.env.XDG_CACHE_HOME!, "amanati", "dashboard", "hand-over");
  const write = async (dashboard: string) => {
    const dir = tempDir();
    writeFileSync(join(dir, "profile.toml"), `${readFileSync(FIXTURE, "utf8")}\n${dashboard}`);
    const profile = await loadProfile({ AMANATI_PROFILE: join(dir, "profile.toml"), HOME: process.env.HOME });
    const reads = Promise.resolve({ parcels: [], ledger: new Map(), line: { limitGel: 300, rates: { USD: 2.7 } } });
    return writeDashboard(profile, [source], reads, { installed: [], opts: new Map(), out: tempDir() });
  };

  const PAGE = '[dashboard]\nurl = "https://example.test/d"\n';

  test("a page of the user's: its moment, its data file, `update` and the page, and the line that prints the moment", async () => {
    const w = await write(PAGE);
    expect(readFileSync(marker(), "utf8")).toBe(`${w.at}\n${w.file}\nupdate https://example.test/d\n`);
    expect(handOverLine(w)).toBe(`dashboard written ${w.at}, to hand over`);
  });

  test("no page and none declined: the page is to be made", async () => {
    const w = await write("");
    expect(readFileSync(marker(), "utf8")).toBe(`${w.at}\n${w.file}\nmake\n`);
  });

  test("handed takes it away for its own moment only: a later write's hand-over stays", async () => {
    expect(handed("2026-12-14T00:00:00.000Z")).toBe("none");
    const w = await write("");
    expect(handed("2026-12-14T00:00:00.000Z")).toBe("newer");
    expect(existsSync(marker())).toBe(true);
    expect(handed(w.at)).toBe("handed");
    expect(existsSync(marker())).toBe(false);
  });

  // 01-01-2027: a session on the user's other account got `not found`, closed the hand-over, and the
  // page stayed old with nothing left to say so.
  test("keep leaves it, with each account or session that could not bring it, once; handed still ends it", async () => {
    const w = await write(PAGE);
    const left = readFileSync(marker(), "utf8");
    expect(keep(w.at, "/home/me/.claude-work")).toBe("kept");
    expect(keep(w.at, "/home/me/.claude-work")).toBe("kept");
    expect(readFileSync(marker(), "utf8")).toBe(`${left}/home/me/.claude-work\n`);
    expect(keep(w.at, "5bd6-session")).toBe("kept");
    expect(readFileSync(marker(), "utf8")).toBe(`${left}/home/me/.claude-work\n5bd6-session\n`);
    expect(handed(w.at)).toBe("handed");
    expect(existsSync(marker())).toBe(false);
  });

  test("keep is for its own moment only, and a later write is everyone's to try again", async () => {
    expect(keep("2026-12-14T00:00:00.000Z", "/home/me/.claude")).toBe("none");
    expect(existsSync(marker())).toBe(false);
    const first = await write(PAGE);
    keep(first.at, "/home/me/.claude-work");
    await Bun.sleep(2); // the next write's moment is another
    const w = await write(PAGE);
    const left = `${w.at}\n${w.file}\nupdate https://example.test/d\n`;
    expect(readFileSync(marker(), "utf8")).toBe(left);
    expect(keep(first.at, "/home/me/.claude-work")).toBe("newer");
    expect(readFileSync(marker(), "utf8")).toBe(left);
  });

  test("an account is its config folder, the default one where none is named; a session is its id, its account where it has none", () => {
    expect(thisAccount({ HOME: "/home/me", CLAUDE_CONFIG_DIR: "/home/me/.claude-work" })).toBe("/home/me/.claude-work");
    expect(thisAccount({ HOME: "/home/me", CLAUDE_CONFIG_DIR: "" })).toBe("/home/me/.claude");
    expect(thisSession({ HOME: "/home/me", CLAUDE_CODE_SESSION_ID: "5bd6-session" })).toBe("5bd6-session");
    expect(thisSession({ HOME: "/home/me" })).toBe("/home/me/.claude");
  });

  test("a page declined: none, and one left from before is taken away", async () => {
    await write("");
    const w = await write("[dashboard]\nartifact = false\n");
    expect(existsSync(marker())).toBe(false);
    expect(handOverLine(w)).toBeNull();
  });
});
