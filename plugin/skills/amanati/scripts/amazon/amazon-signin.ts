// amazon-signin.ts — which step of Amazon's sign-in a page is, and the expressions that fill it.
// Pure; amazon.ts drives the browser. Page shapes are as amazon-pages.ts dates them.

import { siteHost } from "./amazon-pages.ts";
import type { Field } from "../managers/credentials.ts";

const SIGN_IN_PATHS = ["/ap/", "/ax/"]; // the older flow; the newer one's password step (/ax/claim, seen 19-11-2026)
// Offered once a sign-in is through: nothing is answered, the page asked for is opened over it.
const PASSKEY_OFFER = "/ax/claim/webauthn/nudge";
const MFA_PATH = "/ap/mfa";
const APPROVAL_PATH = "/ap/cvf";

const EMAIL_INPUTS = ["#ap_email_login", "#ap_email"]; // current layout, then the older one
const PASSWORD_INPUT = "#ap_password";
const OTP_INPUT = "#auth-mfa-otpcode";
const ERROR_BOX = "#auth-error-message-box";
const CAPTCHA = ["#auth-captcha-image", "#captchacharacters"];

// The visible "Continue" is a span; only the submit input inside it reacts to a click.
const EMAIL_SUBMITS = ["span#continue input.a-button-input[type=submit]", "input#continue"];
const PASSWORD_SUBMITS = ["#signInSubmit"];
const OTP_SUBMITS = ["#auth-signin-button"];

const AUTHENTICATOR_HINT = /authenticator app/i;

const WATCHED = [...EMAIL_INPUTS, PASSWORD_INPUT, OTP_INPUT, ERROR_BOX, ...CAPTCHA];

// What amazon.ts reads off a page to decide the next step. `visible` lists the WATCHED selectors
// that are on screen: sign-in pages keep hidden copies of other steps' inputs.
export type Page = { host: string; path: string; visible: string[]; text: string };

export const PAGE_PROBE = `(() => {
  const shown = (s) => { const e = document.querySelector(s); return !!e && e.getClientRects().length > 0; };
  return {
    host: location.hostname,
    path: location.pathname,
    visible: ${JSON.stringify(WATCHED)}.filter(shown),
    text: document.body ? document.body.innerText : "",
  };
})()`;

export type SignInStep =
  | { kind: "none" }
  | { kind: "type"; field: Field; input: string; submits: string[] }
  | { kind: "handOver"; reason: string };

const handOver = (reason: string): SignInStep => ({ kind: "handOver", reason });

// The next move on the page the browser is on. A secret is typed only into a known input of
// www.<host>; everything else Amazon may ask goes to the user.
export function signInStep(page: Page, host: string): SignInStep {
  const sees = (selector: string): boolean => page.visible.includes(selector);

  if (CAPTCHA.some(sees)) {
    return handOver("Amazon shows a captcha");
  }

  if (!SIGN_IN_PATHS.some((p) => page.path.startsWith(p)) || page.path === PASSKEY_OFFER) {
    return { kind: "none" };
  }

  if (page.host !== siteHost(host)) {
    return handOver(`the sign-in page is on ${page.host}, not on ${host}`);
  }

  if (sees(ERROR_BOX)) {
    return handOver("Amazon refused the sign-in (its error box is showing)");
  }

  if (page.path.startsWith(MFA_PATH) || sees(OTP_INPUT)) {
    if (sees(OTP_INPUT) && AUTHENTICATOR_HINT.test(page.text)) {
      return { kind: "type", field: "totp", input: OTP_INPUT, submits: OTP_SUBMITS };
    }

    return handOver("Amazon asks for a code it sent by SMS or email, not an authenticator code");
  }

  if (page.path.startsWith(APPROVAL_PATH)) {
    return handOver("Amazon asks to approve the sign-in from a notification or email");
  }

  const email = EMAIL_INPUTS.find(sees);
  if (email) {
    return { kind: "type", field: "login", input: email, submits: EMAIL_SUBMITS };
  }

  if (sees(PASSWORD_INPUT)) {
    return { kind: "type", field: "password", input: PASSWORD_INPUT, submits: PASSWORD_SUBMITS };
  }

  return handOver("Amazon shows a sign-in page this script does not know (an approval notice, or a new layout)");
}

// Selecting the input's content makes the typed text replace an address Amazon pre-filled.
export const focusExpression = (selector: string): string => `(() => {
  const e = document.querySelector(${JSON.stringify(selector)});
  e.focus();
  e.select();
  return document.activeElement === e;
})()`;

export const clickExpression = (selectors: string[]): string => `(() => {
  for (const s of ${JSON.stringify(selectors)}) {
    const e = document.querySelector(s);
    if (e) {
      e.click();
      return;
    }
  }
  throw new Error("no submit button: " + ${JSON.stringify(selectors.join(" | "))});
})()`;
