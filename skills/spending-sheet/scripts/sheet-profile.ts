// sheet-profile.ts — the add-on's keys of the profile (the skill's profile.ts, `ProfilePart`): the
// [sheet] table, and `lane` on a forwarder's table. Checked here, as every other key is there.

import type { Profile, ProfilePart } from "../../amanati/scripts/profile.ts";
import { fail, int, list, str, table } from "../../amanati/scripts/toml-check.ts";
import type { Lane } from "./sheet-sync.ts";

export const SHEET = "sheet";

export type SheetProfile = {
  sheetId: string | null; // null without a [sheet]
  placeholders: string[]; // budget rows sheet sync never keys ("Artbook")
  gids: { planner: number; incoming: number } | null; // the tabs' ids, which the export reads by
  lanes: Map<string, Lane>; // by forwarder: the sheet's lane for its parcels, where its table names one
};

const NO_SHEET: SheetProfile = { sheetId: null, placeholders: [], gids: null, lanes: new Map() };

export const sheetPart: ProfilePart = {
  id: SHEET,
  tables: ["sheet"],
  forwarderKeys: ["lane"],
  read({ tables, forwarders }): SheetProfile {
    const sheet = tables.sheet === undefined ? null : table(tables.sheet, "sheet", ["spreadsheet_id", "planner_gid", "incoming_gid"], ["placeholders"]);
    return {
      sheetId: sheet ? str(sheet.spreadsheet_id, "sheet.spreadsheet_id") : null,
      placeholders: sheet?.placeholders === undefined ? [] : list(sheet.placeholders, "sheet.placeholders", str),
      gids: sheet ? { planner: int(sheet.planner_gid, "sheet.planner_gid"), incoming: int(sheet.incoming_gid, "sheet.incoming_gid") } : null,
      lanes: new Map(Object.entries(forwarders).filter(([, t]) => t.lane !== undefined).map(([id, t]) => [id, lane(t.lane, `forwarders.${id}.lane`)])),
    };
  },
};

// A profile read without the add-on (a test's) keeps no sheet.
export const sheetOf = (p: Profile): SheetProfile => (p.parts.get(SHEET) as SheetProfile | undefined) ?? NO_SHEET;

// A lane's name, trimmed as the sheet trims it, or a table of one per origin.
function lane(v: unknown, at: string): Lane {
  const name = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x.trim() : null);
  const one = name(v);
  if (one) {
    return one;
  }

  const byOrigin = v && typeof v === "object" && !Array.isArray(v) ? Object.entries(v).map(([o, x]) => [o, name(x)] as const) : [];
  if (!byOrigin.length || byOrigin.some(([, x]) => x === null)) {
    fail(`${at} must be a lane's name, or a table of one per origin`);
  }

  return Object.fromEntries(byOrigin) as Record<string, string>;
}
