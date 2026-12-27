// amazon-step.ts — Amazon's part: the browser that holds its session, picked or found, and its sign-in.

import { accessSync, constants, existsSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { installed } from "./checks.ts";
import { orList } from "../core/cli.ts";
import { SITES as AMAZON_SITES, DEFAULT_HOST as AMAZON_HOST, ordersUrl } from "../amazon/amazon-pages.ts";
import { NoBrowserError, openTab } from "../browser/browser.ts";
import { type BrowserSettings, browserState, ensureBrowser } from "../browser/browser-launch.ts";
import { dataDir } from "../core/dirs.ts";
import { ParcelError } from "../core/errors.ts";
import { append, setKey, table } from "../core/profile-text.ts";
import type { Secrets } from "../managers/credentials.ts";
import { checkItem, credentialSource } from "../managers/secrets.ts";
import {
  APPLICATIONS,
  APPLICATIONS_ENV,
  BREWED_BROWSER,
  BROWSER_NAMES,
  browserAt,
  browserName,
  type FoundBrowser,
  installPlan,
  quitIt,
} from "./machine.ts";
import type { Io } from "./setup-io.ts";
import { type Draft, parse, readsBack, said, save, tried } from "./draft.ts";
import { installStep } from "./install-step.ts";
import { foundLogin, loginOf } from "./login-step.ts";

// Names the debugging port a new profile's browser is written with, as AUTOCONFIG_ENV does its address.
const CDP_URL_ENV = "AMANATI_CDP_URL";

const AMAZON_WHY = "Optional: lets an order be read from Amazon's own page.";
export const AMAZON_LOGIN = "amazon.login";
// The flag naming Amazon's browser where setup would find one.
export const BROWSER = "browser";
// The folder, in the data directory, of that browser's profile of its own.
const BROWSER_PROFILE = "browser";

// Amazon's browser, as setup may pick it (D14): `fresh`, a new Amazon on a profile that names no
// browser, which gets one of its own; `ours`, a browser setup gave a profile of its own, which
// --browser replaces. Any other profile keeps the browser it names, or Chromium on its default
// profile, as it always has.
export function browserPick(d: Draft): { fresh: boolean; ours: boolean } {
  const p = d.profile!;
  return { fresh: !p.amazon && !("browser" in Bun.TOML.parse(d.text)), ours: p.browser.userDataDir !== undefined };
}

const isProgram = (path: string): boolean => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

// The browser --browser names, which must be a program; else the first found, where the
// Applications folder (macOS) or PATH holds it; else, where Homebrew is, its Google Chrome on the
// install step's yes. `guessed`: found, not named.
async function browserFor(io: Io, d: Draft): Promise<FoundBrowser & { guessed: boolean }> {
  const given = io.given(BROWSER);
  if (given !== undefined) {
    const binary = resolve(given);
    if (!isProgram(binary)) {
      throw new ParcelError(`--browser ${given} is no program: give the binary of a browser you have`);
    }

    return { name: browserName(binary), binary, guessed: false };
  }

  const found = (): FoundBrowser | null =>
    browserAt(process.platform, existsSync, d.env[APPLICATIONS_ENV] ?? APPLICATIONS, d.env.PATH ?? "");
  if (!found() && installPlan([BREWED_BROWSER], process.platform, installed).run) {
    await installStep(io, d, [BREWED_BROWSER], () => found() !== null);
  }

  const browser = found();
  if (!browser) {
    throw new ParcelError(
      `no browser found: install ${orList([...BROWSER_NAMES])}, or give the binary of one you have with --browser <path>, then run this again`,
    );
  }

  return { ...browser, guessed: true };
}

// [browser] for one on a profile of its own: its binary, the profile's folder, and the port's
// address only where the environment replaces it.
const browserTable = (d: Draft, binary: string): string =>
  table("[browser]", { chromium: binary, user_data_dir: join(dataDir(d.env), BROWSER_PROFILE), cdp_url: d.env[CDP_URL_ENV] || null });

const browserSaid = (io: Io, b: FoundBrowser & { guessed: boolean }): void =>
  io.say(`  ok   browser: ${b.name}, on a profile of its own${b.guessed ? " — `--browser <path>` names another" : ""}`);

// That the item `login` names is Amazon's, by its address: Amazon is signed in to by hand, so there
// is no sign-in here to prove it by.
export async function amazonLogin(secrets: Secrets, login: string): Promise<void> {
  await checkItem(credentialSource(secrets, login, { sites: Object.keys(AMAZON_SITES) }), "login", "amazon");
}

// Two browsers never share the profile of its own: while the old one is open on it, the new one's
// start only brings the old one's window forward.
async function refuseOpen(old: BrowserSettings, next: string): Promise<void> {
  const state = await browserState(old);
  if (state === "answers" || state === "no-port") {
    throw new ParcelError(
      `${browserName(old.chromium)} is open on Amanati's own profile, which ${next} would take over: ${quitIt()}, then run this again`,
    );
  }
}

// The browser started, and Amazon's sign-in opened in it, in front and left open for the user: the
// orders page, which Amazon sends to its sign-in. A failure is one line; the profile stays written.
async function openSignIn(io: Io, b: BrowserSettings): Promise<void> {
  const name = browserName(b.chromium);
  try {
    await ensureBrowser(b);
    const tab = await openTab(b.cdpUrl);
    try {
      await tab.navigate(ordersUrl(AMAZON_HOST));
      await tab.front();
    } finally {
      tab.release();
    }
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    // A browser that does not start says what to do itself; a page that does not open is tried again.
    said(io, { state: "fix", name, fact: e instanceof NoBrowserError ? e.message : `${e.message}; run this again` });
    return;
  }

  io.say(`  ok   Amazon: its sign-in is open in ${name} — the user signs in there once`);
}

// Amazon's login; a new one's browser, written with it once the login is settled, in one save.
export async function amazonStep(io: Io, d: Draft): Promise<void> {
  const { fresh, ours } = browserPick(d);
  while (!d.profile!.amazon) {
    const found = await foundLogin(io, d, { what: "Amazon", sites: Object.keys(AMAZON_SITES), purpose: "amazon" });
    const login = await loginOf(io, d, found, ["Amazon", "your Amazon login", AMAZON_WHY]);
    if (!login) {
      break;
    }

    const add = (text: string): string => append(text, table("[amazon]", { login }));
    const proven = await tried(io, async () => {
      const profile = parse(d, add(d.text));
      await amazonLogin(profile.secrets, login);
      return profile;
    });
    if (proven) {
      const browser = fresh ? await browserFor(io, d) : null;
      save(d, (text) => (browser ? append(add(text), browserTable(d, browser.binary)) : add(text)));
      if (browser) {
        browserSaid(io, browser);
      }
    }

    if (found !== null && "login" in found) {
      break;
    }
  }

  if (!d.profile!.amazon || !(fresh || ours)) {
    return;
  }

  if (ours && io.given(BROWSER) !== undefined) {
    const browser = await browserFor(io, d);
    if (browser.binary !== d.profile!.browser.chromium) {
      await refuseOpen(d.profile!.browser, browser.name);
    }

    save(d, (text) => readsBack(d, setKey(text, "[browser]", "chromium", browser.binary), "browser.chromium", browser.binary));
    browserSaid(io, browser);
  }

  await openSignIn(io, d.profile!.browser);
}
