// setup.ts's interview with the spending-sheet add-on installed: its question, the [sheet] it
// writes, and what the add-on's question changes in the interview's count of questions. Sealed as
// the skill's tests/setup-cli.test.ts is, on the same stand-ins.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXPIRES, TOKEN, interview, put, registry, world, written, named, stopWorlds, type World } from "../../amanati/tests/setup-world.ts";
import { install } from "../../amanati/scripts/machine.ts";

afterEach(stopWorlds);

describe("a profile that exists", () => {
  const EXISTING = '# mine: a comment setup must keep\n[secrets]\nmanager = "proton-pass"\n# kept where it is\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\n\n[dashboard]\nurl = "https://example.test/dash"\n';
  const seeded = (text: string): World => {
    const w = world();
    mkdirSync(join(w.dir, "config"));
    writeFileSync(w.profile, text);
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    return w;
  };

  // Review 30-11-2026: with a lane required beside a [sheet], a forwarder already in the profile
  // made the sheet step throw, and the interview stopped there.
  test("a sheet added to a profile whose forwarder names no lane is written, and the interview goes on", async () => {
    const w = seeded('[secrets]\nmanager = "1password"\n\n[declare]\nshipping = false\ngift_cards = false\n\n[forwarders.boxette]\nname = "Boxette"\nlogin = "op://Private/Boxette"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = true\ncustoms_service = true\n');
    const PLANNER = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit?gid=11#gid=11";
    const INCOMING = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit#gid=22";
    const r = await interview(w, ["", "", PLANNER, INCOMING], { forwarders: registry(w, "none") });
    expect(r.err).toBe("");
    expect(written(w)).toMatchObject({ sheet: { spreadsheet_id: "SHEET_id-1" } });
    expect(r.lines.at(-1)).toBe("left: 0");
  });

  test("a token's day not yet recorded goes in as one line under [secrets]; every other byte stays", async () => {
    const w = seeded(EXISTING);
    put(w, "agents", `- [id1]: parcels (expires: ${EXPIRES})\n`);
    const r = await interview(w, ["", "", ""]);
    expect(r.err).toBe("");
    expect(r.lines).toContain(`${w.profile} exists: setup adds to it and rewrites nothing in it.`);
    expect(readFileSync(w.profile, "utf8")).toBe(EXISTING.replace('"-w"]\n', `"-w"]\ntoken_expires = "${EXPIRES}"\n`));
    expect(r.lines.at(-1)).toBe("left: 0");
  });

  test("nothing to add: nothing is written, and only what the profile lacks is asked", async () => {
    const text = EXISTING.replace('"-w"]\n', `"-w"]\ntoken_expires = "2099-01-01"\n`);
    const w = seeded(text);
    const before = statSync(w.profile).mtimeMs;
    const r = await interview(w, ["", "", ""]);
    expect(r.asked).toEqual([
      "? A mailbox that gets your order mail: its address? Enter when done.",
      '? Amazon: which item in "Parcels" holds your Amazon login?',
      "? Spending sheet (optional): the address of its Planner tab? Enter to skip.",
    ]);
    expect(readFileSync(w.profile, "utf8")).toBe(text);
    expect(statSync(w.profile).mtimeMs).toBe(before);
  });
});

describe("a mailbox", () => {
  const start = ["proton-pass", "n"];

  test("without himalaya the mailboxes are left out and said", async () => {
    const w = world({ himalaya: null });
    const r = await interview(w, [...start, "", ""]);
    expect(r.lines).toContain(`  --   mailboxes: left out (himalaya is not installed: ${install("himalaya")}, then run setup again)`);
    expect(r.lines.at(-1)).toBe("left: 0");
  });
});

describe("Amazon and the sheet", () => {
  const PLANNER = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit?gid=11#gid=11";
  const INCOMING = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit#gid=22";

  test("each is a table when answered: the sheet's id and tabs come out of its two addresses", async () => {
    const w = world();
    const r = await interview(w, ["proton-pass", "n", "", "Personal/Amazon", PLANNER, INCOMING]);
    expect(r.err).toBe("");
    expect(written(w)).toEqual({
      secrets: { manager: "proton-pass" },
      amazon: { login: "Personal/Amazon" },
      sheet: { spreadsheet_id: "SHEET_id-1", planner_gid: 11, incoming_gid: 22 },
    });
    expect(r.lines.at(-2)).toBe(`The profile is ${w.profile}.`);
  });

  test("two addresses that are not tabs of one sheet are said and asked again", async () => {
    const w = world();
    const r = await interview(w, ["proton-pass", "n", "", "", PLANNER, INCOMING.replace("SHEET_id-1", "another"), "", ""]);
    expect(r.lines).toContain("  those are not two tabs of one sheet: an address is https://docs.google.com/spreadsheets/d/<id>/edit#gid=<number>");
    expect(written(w).sheet).toBeUndefined();
  });
});

describe("add sheet, the named command", () => {
  const PLANNER = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit?gid=11#gid=11";
  const INCOMING = "https://docs.google.com/spreadsheets/d/SHEET_id-1/edit#gid=22";
  const seeded = (): World => {
    const w = world();
    mkdirSync(join(w.dir, "config"));
    writeFileSync(w.profile, '[secrets]\nmanager = "proton-pass"\n');
    return w;
  };

  test("the sheet's two addresses, each under its flag, are its table", async () => {
    const w = seeded();
    const r = await named(w, ["add", "sheet", "--planner", PLANNER, "--incoming", INCOMING]);
    expect(r.err).toBe("");
    expect(written(w).sheet).toEqual({ spreadsheet_id: "SHEET_id-1", planner_gid: 11, incoming_gid: 22 });
  });

  test("an address it lacks is named, and two that are not one sheet's tabs are refused; nothing is written", async () => {
    const w = seeded();
    expect((await named(w, ["add", "sheet", "--planner", PLANNER])).err.trim()).toBe("setup: add sheet needs an answer. Put the question to the user, then run it again with every flag.\n\n--incoming\n  The address of its Incoming tab?");
    const r = await named(w, ["add", "sheet", "--planner", PLANNER, "--incoming", "https://example.test/x"]);
    expect(r.code).toBe(1);
    expect(r.out).toContain("those are not two tabs of one sheet");
    expect(written(w).sheet).toBeUndefined();
  });
});
