// sheet-doctor.ts — the sheet's line of doctor: whether Google hands the debugging browser the
// sheet's cells.

import { attempt, NO_BROWSER, notChecked, type Verdict } from "../../amanati/scripts/checks.ts";
import type { Profile } from "../../amanati/scripts/profile.ts";
import { sheetAnswer } from "./sheet-browser.ts";
import { sheetOf } from "./sheet-profile.ts";

const GOOGLE = "Google";

// One cell of Planner, asked once: no sign-in tab is opened and nothing is brought forward.
export async function google(profile: Profile): Promise<Verdict | null> {
  const { sheetId, gids } = sheetOf(profile);
  if (!sheetId || !gids) {
    return null;
  }

  const answer = await attempt(GOOGLE, async () => String(await sheetAnswer(profile.browser.cdpUrl, sheetId, gids.planner)));
  if (answer.state !== "ok") {
    return answer;
  }

  if (answer.fact === "cells") {
    return { state: "ok", name: GOOGLE, fact: "the sheet answers" };
  }

  return answer.fact === "page"
    ? { state: "fix", name: GOOGLE, fact: "the sheet answers with a page, not its cells", fix: "sign in to Google in that Chromium (sheet.ts plan opens the sign-in and waits), or the signed-in account cannot open the sheet" }
    : { state: "fix", name: GOOGLE, fact: `the sheet's export answered HTTP ${answer.fact}` };
}

// With a sheet and no browser answering, the question is not asked.
export const googleLine = (profile: Profile, browser: boolean): Promise<Verdict | null> | Verdict =>
  (browser || !sheetOf(profile).sheetId ? google(profile) : notChecked(GOOGLE, NO_BROWSER));
