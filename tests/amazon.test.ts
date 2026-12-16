// amazon.ts's sign-in loop against a scripted tab: each probe returns the current page, each
// submit moves to the next one. Nothing reaches a browser or a password manager.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { backOn, HandOver, signIn, waitForSignIn } from "../plugin/skills/amanati/scripts/amazon.ts";
import { openPage } from "../plugin/skills/amanati/scripts/amazon/amazon-tab.ts";
import { OrderError } from "../plugin/skills/amanati/scripts/amazon/amazon-pages.ts";
import { PAGE_PROBE, type Page } from "../plugin/skills/amanati/scripts/amazon/amazon-signin.ts";
import type { Field } from "../plugin/skills/amanati/scripts/managers/credentials.ts";

const HOST = "amazon.com";
const SITE = "www.amazon.com";

const EMAIL: Page = { host: SITE, path: "/ap/signin", visible: ["#ap_email_login"], text: "Sign in" };
const PASSWORD: Page = { host: SITE, path: "/ap/signin", visible: ["#ap_password"], text: "Password" };
const CODE: Page = { host: SITE, path: "/ap/mfa", visible: ["#auth-mfa-otpcode"], text: "Enter the code from your authenticator app" };
const CAPTCHA: Page = { host: SITE, path: "/ap/signin", visible: ["#captchacharacters"], text: "Type the characters" };
const ORDER: Page = { host: SITE, path: "/your-orders/order-details", visible: [], text: "Order Details" };

function scripted(pages: Page[]) {
  let at = 0;
  const typed: string[] = [];
  const asked: Field[] = [];

  const tab = {
    evaluate: async <T>(expression: string): Promise<T> => (expression === PAGE_PROBE ? pages[at] : true) as T,
    typeText: async (text: string) => {
      typed.push(text);
    },
    submit: async () => {
      at = Math.min(at + 1, pages.length - 1);
    },
  };

  const secret = async (f: Field) => {
    asked.push(f);
    return `invented-${f}`;
  };

  return { tab, secret, typed, asked };
}

// A hand-over tells the user on stderr; captured, so the suite prints nothing.
let said: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => {
  said = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  said.mockRestore();
});

describe("signIn", () => {
  test("email, password, code: each typed once, then off the sign-in pages", async () => {
    const s = scripted([EMAIL, PASSWORD, CODE, ORDER]);
    expect(await signIn(s.tab, HOST, s.secret)).toBe(true);
    expect(s.asked).toEqual(["login", "password", "totp"]);
    expect(s.typed).toEqual(["invented-login", "invented-password", "invented-totp"]);
  });

  test("a step asked twice hands over instead of typing again", async () => {
    const s = scripted([PASSWORD, PASSWORD]);
    await expect(signIn(s.tab, HOST, s.secret)).rejects.toThrow(HandOver);
    expect(s.typed).toEqual(["invented-password"]);
  });

  test("a captcha hands over without reading or typing anything", async () => {
    const s = scripted([CAPTCHA]);
    await expect(signIn(s.tab, HOST, s.secret)).rejects.toThrow(/captcha/);
    expect(s.asked).toEqual([]);
    expect(s.typed).toEqual([]);
  });

  test("no sign-in page: nothing typed, false", async () => {
    const s = scripted([ORDER]);
    expect(await signIn(s.tab, HOST, s.secret)).toBe(false);
    expect(s.asked).toEqual([]);
  });
});

describe("waitForSignIn", () => {
  // The user solves the captcha in the window brought forward: the probe sees the order page later.
  const pagesThen = (pages: Page[]) => {
    let at = 0;
    const seen: string[] = [];
    return {
      seen,
      tab: {
        evaluate: async <T>(): Promise<T> => pages[Math.min(at++, pages.length - 1)] as T,
        front: async () => {
          seen.push("front");
        },
      },
    };
  };
  const waits = { waitMs: 9_000, pollMs: 3_000, sleep: async () => undefined };

  test("the tab comes forward and the run goes on once Amazon lets the user through", async () => {
    const s = pagesThen([CAPTCHA, CAPTCHA, ORDER]);
    await waitForSignIn(s.tab, HOST, new HandOver("a captcha"), waits);
    expect(s.seen).toEqual(["front"]);
    expect(said).toHaveBeenCalledWith("amazon: a captcha; finish it in the Chromium window brought forward (waiting up to 0.15 min)");
  });

  test("still on Amazon's sign-in when the wait runs out: the hand-over stands, exit 2", async () => {
    const s = pagesThen([CAPTCHA]);
    const failure = await waitForSignIn(s.tab, HOST, new HandOver("a captcha"), waits).catch((e) => e);
    expect(failure).toBeInstanceOf(HandOver);
    expect(failure.exitCode).toBe(2);
  });
});

describe("backOn: the page asked for, after a sign-in", () => {
  const URL_ASKED = "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001";
  const waits = { waitMs: 9_000, pollMs: 3_000, sleep: async () => undefined };
  // Each navigation lands on the next of `landings`; once there, each probe reads the next of `later`.
  const tabFor = (landings: Page[], later: Page[] = []) => {
    let page = landings[0]!;
    let navigations = 0;
    const queue = [...later];
    const seen: string[] = [];
    return {
      seen,
      tab: {
        evaluate: async <T>(expression: string): Promise<T> => {
          if (expression === "location.pathname") {
            return page.path as T;
          }

          const now = page;
          if (navigations > 0 && queue.length) {
            page = queue.shift()!;
          }

          return now as T;
        },
        navigate: async () => {
          navigations++;
          page = landings[Math.min(navigations, landings.length - 1)]!;
          seen.push("navigate");
        },
        front: async () => {
          seen.push("front");
        },
      },
    };
  };

  test("landed where it was sent: nothing more", async () => {
    const t = tabFor([ORDER]);
    await backOn(t.tab, URL_ASKED, HOST, waits);
    expect(t.seen).toEqual([]);
  });

  test("a captcha on the way back is handed to the user and waited for, not an exit", async () => {
    const t = tabFor([{ ...ORDER, path: "/" }, CAPTCHA], [ORDER]);
    await backOn(t.tab, URL_ASKED, HOST, waits);
    expect(t.seen).toEqual(["navigate", "front"]);
  });

  test("asked for the password again right after a sign-in: never typed, the user's to answer", async () => {
    const t = tabFor([{ ...ORDER, path: "/" }, PASSWORD]);
    const failure = await backOn(t.tab, URL_ASKED, HOST, waits).catch((e) => e);
    expect(failure).toBeInstanceOf(HandOver);
    expect(failure.message).toContain("Amazon asked to sign in again right after a sign-in");
    expect(t.seen).toEqual(["navigate", "front"]);
  });
});

// A fresh browser folder holds none of the cookies Amazon's home page sets by script, and Amazon
// answers an account page with /nojavascript until it does (16-12-2026, the order page, twice redirected).
describe("openPage: an Amazon page, past a fresh folder's /nojavascript", () => {
  const ORDER_URL = "https://www.amazon.com/your-orders/order-details?orderID=111-0000000-0000001";
  const HOME = "https://www.amazon.com/";
  // Each navigation lands on the next of `paths`, the last kept. The home page's script sets its
  // cookie `cookieAfter` polls after the home page loads; never, when null.
  const tabOn = (paths: string[], cookieAfter: number | null = 0) => {
    const went: string[] = [];
    let at = "";
    let polls = 0;
    const naps: number[] = [];
    return {
      went,
      naps,
      wait: { waitMs: 1_000, pollMs: 250, sleep: async (ms: number) => void naps.push(ms) },
      tab: {
        navigate: async (url: string) => {
          went.push(url);
          at = paths[Math.min(went.length, paths.length) - 1]!;
        },
        evaluate: async <T>(expression: string): Promise<T> => {
          if (expression === "document.cookie") {
            const set = went.includes(HOME) && cookieAfter !== null && polls++ >= cookieAfter;
            return (set ? "session-id=1; rxc=AB" : "session-id=1") as T;
          }

          expect(expression).toBe("location.pathname");
          return at as T;
        },
      },
    };
  };

  test("a page that opens is opened once", async () => {
    const t = tabOn(["/your-orders/order-details"]);
    await openPage(t.tab, ORDER_URL, "amazon.com", t.wait);
    expect(t.went).toEqual([ORDER_URL]);
    expect(t.naps).toEqual([]);
  });

  test("/nojavascript: the site's home page, until its script has set its cookie, then the page again", async () => {
    const t = tabOn(["/nojavascript", "/", "/ap/signin"], 2);
    await openPage(t.tab, ORDER_URL, "amazon.com", t.wait);
    expect(t.went).toEqual([ORDER_URL, HOME, ORDER_URL]);
    expect(t.naps).toEqual([250, 250]);
  });

  test("the cookie never comes: the page is tried again once the wait runs out", async () => {
    const t = tabOn(["/nojavascript", "/", "/ap/signin"], null);
    await openPage(t.tab, ORDER_URL, "amazon.com", t.wait);
    expect(t.went).toEqual([ORDER_URL, HOME, ORDER_URL]);
    expect(t.naps).toEqual([250, 250, 250, 250]);
  });

  test("/nojavascript again after the home page: stopped, saying what to do", async () => {
    const t = tabOn(["/nojavascript", "/", "/nojavascript"]);
    const failure = await openPage(t.tab, ORDER_URL, "amazon.com", t.wait).catch((e) => e);
    expect(failure).toBeInstanceOf(OrderError);
    expect(failure.message).toBe(
      "amazon.com answers /your-orders/order-details with /nojavascript even after its home page: open https://www.amazon.com in the browser once, then run this again",
    );
  });
});
