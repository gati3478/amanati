// parcel-addon.ts — the spending sheet as an add-on of the amanati skill (its addon.ts
// says what one is; its addon-files.ts finds this file). The skill files a parcel and ends at the
// ledger; this adds the sheet's part of a filing's one yes, of status, doctor, the dashboard and
// setup. Each part does nothing for a profile with no [sheet].

import { join } from "node:path";
import type { Addon } from "../amanati/scripts/addon.ts";
import { isObject } from "../amanati/scripts/order.ts";
import type { Profile } from "../amanati/scripts/profile.ts";
import { confirmSheet, previewSheet, sheetWithoutParcel } from "./scripts/filing-sheet.ts";
import { sheetExtras } from "./scripts/sheet-dashboard.ts";
import { google, googleLine } from "./scripts/sheet-doctor.ts";
import { loadSync, READ_OPTIONS, sheetReads } from "./scripts/sheet-io.ts";
import { SHEET, sheetOf, sheetPart } from "./scripts/sheet-profile.ts";
import { planSync } from "./scripts/sheet-sync.ts";

const on = (profile: Profile): boolean => sheetOf(profile).sheetId !== null;

// What `sheet.ts plan` stores for status: the plan's questions and the notes to act on.
type Stored = { at: string; questions: { text: string }[]; notes: { text: string }[] };
const texts = (v: unknown): boolean => Array.isArray(v) && v.every((x) => isObject(x) && typeof x.text === "string");

const SHEET_ADDRESS = /\/spreadsheets\/d\/([\w-]+)\/.*[#&?]gid=(\d+)/;

const PLANNER_ASK = "Spending sheet (optional): the address of its Planner tab? Enter to skip.";
const INCOMING_ASK = "The address of its Incoming tab?";

const addon: Addon = {
  ...sheetPart,
  usesBrowser: on,

  filing: {
    async preview(profile, ...filing) {
      if (on(profile)) {
        await previewSheet(profile, ...filing);
      }
    },
    async filed(profile, ...filing) {
      if (on(profile)) {
        await confirmSheet(profile, ...filing);
      }
    },
    unnumbered(profile, spec) {
      if (on(profile)) {
        sheetWithoutParcel(spec);
      }
    },
  },

  status: {
    source: SHEET,
    has: on,
    never: "sheet never planned",
    refresh: "`sheet.ts plan`",
    command: [join(import.meta.dir, "scripts", "sheet.ts"), "plan"],
    shape: (v) => isObject(v) && typeof v.at === "string" && texts(v.questions) && texts(v.notes),
    texts: (v) => [...(v as Stored).questions, ...(v as Stored).notes].map((n) => n.text),
  },

  checks: async (profile, browser) => [await googleLine(profile, browser)],

  dashboard: {
    options: READ_OPTIONS,
    // With saved reads the sheet's part is drawn for any profile; else only for one with a [sheet].
    async extras(profile, opts, read) {
      if (!sheetOf(profile).gids && !opts.has("--planner") && !opts.has("--incoming")) {
        return null;
      }

      const { reads, sources } = await sheetReads(profile, opts);
      const { input, planner, incoming } = await loadSync(profile, reads, sources, "the dashboard", read);
      return sheetExtras(planner, incoming, planSync(input), read.at);
    },
  },

  setup: {
    done: on,
    flags: ["planner", "incoming"],
    async ask(io) {
      io.needs([["planner", PLANNER_ASK], ["incoming", INCOMING_ASK]]);
      for (;;) {
        const planner = await io.ask("planner", PLANNER_ASK);
        if (!planner) {
          return null;
        }

        const [first, second] = [SHEET_ADDRESS.exec(planner), SHEET_ADDRESS.exec(await io.ask("incoming", INCOMING_ASK))];
        if (first && second && first[1] === second[1]) {
          return { header: "[sheet]", values: { spreadsheet_id: first[1], planner_gid: Number(first[2]), incoming_gid: Number(second[2]) } };
        }

        io.say("  those are not two tabs of one sheet: an address is https://docs.google.com/spreadsheets/d/<id>/edit#gid=<number>");
      }
    },
    check: google,
  },
};

export default addon;
