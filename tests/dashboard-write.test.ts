// The dashboard's one writer (scripts/dashboard/dashboard-write.ts), which dashboard.ts refresh and status.ts
// share: it takes the reads a command already makes, and an add-on's part of the page starts at
// once rather than after them.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Addon } from "../plugin/skills/amanati/scripts/addon/addon.ts";
import { NO_EXTRAS } from "../plugin/skills/amanati/scripts/dashboard/dashboard-data.ts";
import { handed, handOverLine, writeDashboard, type DashboardReads } from "../plugin/skills/amanati/scripts/dashboard/dashboard-write.ts";
import type { ParcelSource } from "../plugin/skills/amanati/scripts/core/parcel.ts";
import { loadProfile } from "../plugin/skills/amanati/scripts/core/profile.ts";
import { readState } from "../plugin/skills/amanati/scripts/core/state.ts";
import { tempDir } from "./harness.ts";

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

describe("the hand-over a written dashboard leaves while a page of the user's waits for it", () => {
  const marker = (): string => join(process.env.XDG_CACHE_HOME!, "amanati", "dashboard", "hand-over");
  const write = async (dashboard: string) => {
    const dir = tempDir();
    writeFileSync(join(dir, "profile.toml"), `${readFileSync(FIXTURE, "utf8")}\n${dashboard}`);
    const profile = await loadProfile({ AMANATI_PROFILE: join(dir, "profile.toml"), HOME: process.env.HOME });
    const reads = Promise.resolve({ parcels: [], ledger: new Map(), line: { limitGel: 300, rates: { USD: 2.7 } } });
    return writeDashboard(profile, [source], reads, { installed: [], opts: new Map(), out: tempDir() });
  };

  test("a page of the user's: its moment, its data file and `update`, and the line that prints the moment", async () => {
    const w = await write('[dashboard]\nurl = "https://example.test/d"\n');
    expect(readFileSync(marker(), "utf8")).toBe(`${w.at}\n${w.file}\nupdate\n`);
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

  test("a page declined: none, and one left from before is taken away", async () => {
    await write("");
    const w = await write("[dashboard]\nartifact = false\n");
    expect(existsSync(marker())).toBe(false);
    expect(handOverLine(w)).toBeNull();
  });
});
