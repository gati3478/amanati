// amazon-tab.ts — an Amazon page opened in the scripts' tab, past what a fresh browser folder
// meets first.

import type { Tab } from "../browser/browser.ts";
import { OrderError, siteOrigin } from "./amazon-pages.ts";

// Amazon answers an account page with /nojavascript while the browser lacks a cookie its home page
// sets by script about a second after loading. Seen 16-12-2026 on new folders of their own: with
// only the home page's `cmc` set, the order page still answered /nojavascript; with `rxc`, the sign-in.
const NO_SCRIPT = "/nojavascript";
const SCRIPT_COOKIE = "rxc";

export type CookieWait = { waitMs: number; pollMs: number; sleep: (ms: number) => Promise<void> };
const COOKIE_WAIT: CookieWait = { waitMs: 10_000, pollMs: 250, sleep: (ms) => Bun.sleep(ms) };

// A cookie that never comes (renamed, say) ends the wait, and the page is tried once more anyway.
export async function openPage(
  tab: Pick<Tab, "navigate" | "evaluate">,
  url: string,
  host: string,
  w: CookieWait = COOKIE_WAIT,
): Promise<void> {
  const at = (): Promise<string> => tab.evaluate<string>("location.pathname");
  const cookieSet = async (): Promise<boolean> =>
    (await tab.evaluate<string>("document.cookie")).split(";").some((c) => c.trim().startsWith(`${SCRIPT_COOKIE}=`));

  await tab.navigate(url);
  if ((await at()) !== NO_SCRIPT) {
    return;
  }

  await tab.navigate(`${siteOrigin(host)}/`);
  for (let waited = 0; waited < w.waitMs && !(await cookieSet()); waited += w.pollMs) {
    await w.sleep(w.pollMs);
  }

  await tab.navigate(url);
  if ((await at()) === NO_SCRIPT) {
    throw new OrderError(
      `${host} answers ${new URL(url).pathname} with ${NO_SCRIPT} even after its home page: open ${siteOrigin(host)} in the browser once, then run this again`,
    );
  }
}
