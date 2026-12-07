// The add-on's keys of the profile: [sheet], and `lane` on a forwarder's table (sheet-profile.ts).

import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseProfile, type Profile } from "../../amanati/scripts/profile.ts";
import { sheetOf, sheetPart } from "../scripts/sheet-profile.ts";

const FIXTURES = join(import.meta.dir, "..", "..", "amanati", "tests", "fixtures");
const proton = (await Bun.file(join(FIXTURES, "profile-proton.toml")).text()).replace(/^customs_service = true$/m, '$&\nlane = "Boxette 🇺🇸"');
const parse = (text: string): Profile => parseProfile(text, FIXTURES, undefined, undefined, undefined, [sheetPart]);

const SHEET = '\n[sheet]\nspreadsheet_id = "x"\nplanner_gid = 11\nincoming_gid = 22\n';

describe("parseProfile", () => {
  test("a sheet names its Planner and Incoming tabs by gid", () => {
    expect(sheetOf(parse(proton + SHEET)).gids).toEqual({ planner: 11, incoming: 22 });
    expect(() => parse(proton + '\n[sheet]\nspreadsheet_id = "x"\nincoming_gid = 22\n')).toThrow(/sheet\.planner_gid/);
    expect(sheetOf(parse(proton)).gids).toBeNull();
  });

  test("sheet placeholders are read and default to none", () => {
    expect(sheetOf(parse(proton + SHEET)).placeholders).toEqual([]);
    const p = parse(proton + SHEET + 'placeholders = ["Artbook", "LPs"]\n');
    expect(sheetOf(p).placeholders).toEqual(["Artbook", "LPs"]);
  });
});

// The sheet's import takes a lane only as its Lanes list spells it, so the name is the profile's.
describe("lanes: the sheet's name for each forwarder's parcels", () => {
  const unlaned = proton.replace(/^lane = .*\n/m, "");
  const otherLane = (lane: string): string => proton.replace('room_codes = ["OF1234"]', `room_codes = ["OF1234"]\nlane = ${lane}`);

  test("one name, or one per origin, on any forwarder's table", () => {
    expect(sheetOf(parse(proton)).lanes).toEqual(new Map([["boxette", "Boxette 🇺🇸"]]));
    expect(sheetOf(parse(otherLane('{ gb = "OF 🇬🇧", de = "OF 🇩🇪" }'))).lanes.get("other")).toEqual({ gb: "OF 🇬🇧", de: "OF 🇩🇪" });
  });

  test("trimmed, as the sheet trims it, so a row in the lane never reads as another", () => {
    expect(sheetOf(parse(otherLane('" OF 🇬🇧 "'))).lanes.get("other")).toBe("OF 🇬🇧");
    expect(sheetOf(parse(otherLane('{ gb = "OF 🇬🇧 " }'))).lanes.get("other")).toEqual({ gb: "OF 🇬🇧" });
  });

  test("anything else is refused by name", () => {
    for (const bad of ["1", '""', "{}", "{ gb = 1 }", '{ gb = "" }', '{ gb = "OF 🇬🇧", de = 2 }']) {
      expect(() => parse(otherLane(bad))).toThrow(/forwarders\.other\.lane must be a lane's name, or a table of one per origin/);
    }
  });

  // Review 30-11-2026: required beside a [sheet], it stopped setup, which adds the sheet after the
  // forwarders. A plan says what lacks one instead (sheet-sync.ts).
  test("optional, a [sheet] beside it or not", () => {
    expect(sheetOf(parse(unlaned + SHEET)).lanes.size).toBe(0);
    expect(sheetOf(parse(unlaned)).lanes.size).toBe(0);
  });
});
