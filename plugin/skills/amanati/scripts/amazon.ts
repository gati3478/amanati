#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// amazon.ts — one Amazon order read out of the browser: what was bought, where it ships, each
// shipment's tracking id, and the printed order summary saved as the invoice PDF. Amazon has no
// order API, so this drives a tab of an already running Chromium (browser.ts) that holds the
// Amazon session (the profile's browser.cdp_url). What the pages mean lives in amazon-pages.ts
// (pure, tested); this file is the I/O around it.
//
//   amazon.ts order <orderId> [--host amazon.com] [--pdf <path>] [--json]
//
// Sign-in: Amazon asks again about every hour, so every page opened is checked for it. Email,
// password and authenticator code come from the profile's password manager (amazon.login, read
// through secrets.ts) and go straight into the page — never printed,
// each typed at most once. Anything else Amazon asks (captcha, a code by SMS or email, an
// approval notice, a refused password) ends the run with exit code 2 and leaves the tab open for
// the user to finish by hand.

import { resolve } from "node:path";
import {
  checkHost,
  checkOrderId,
  DEFAULT_HOST,
  invoiceUrl,
  OrderError,
  orderUrl,
  PAGE_TEXT,
  parseOrder,
  readTrackPage,
  ORDER_LINKS,
  siteOrigin,
  SITES,
  TRACK_LINKS,
  withTracking,
  type Item,
  type Shipment,
  type Totals,
  type TrackPage,
} from "./amazon/amazon-pages.ts";
import { clickExpression, focusExpression, PAGE_PROBE, signInStep, type Page } from "./amazon/amazon-signin.ts";
import { openPage } from "./amazon/amazon-tab.ts";
import { itemLine, orderOrWarning, type SpecOrder } from "./amazon/amazon-order.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { ParcelError } from "./core/errors.ts";
import { BrowserError, openTab, withTab, type Tab } from "./browser/browser.ts";
import { ensureBrowser } from "./browser/browser-launch.ts";
import type { Field } from "./managers/credentials.ts";
import { formatMinor } from "./core/money.ts";
import { loadProfile, type Profile } from "./core/profile.ts";
import { credentialSource, readSecret } from "./managers/secrets.ts";
import { writeOwnerOnly } from "./core/files.ts";

const EXIT_HAND_OVER = 2;

const PDF_EXTENSION = ".pdf";
const PDF_MAGIC = "%PDF";

type OrderRecord = {
  host: string;
  orderId: string;
  orderDate: string;
  shipTo: string[];
  totals: Totals;
  items: Item[];
  shipments: Shipment[];
  invoicePath: string | null;
  order: SpecOrder | null; // the spec's orders entry, before Claude adds categoryId and description; null when the page cannot give one
  unresolved: string[]; // summary rows to place by hand before filing
};

// Amazon asked for something only the user can give; the tab stays open for it.
export class HandOver extends ParcelError {
  constructor(readonly reason: string) {
    super(`Amazon needs the user: ${reason}. The user finishes the sign-in in the tab left open; then run this again.`, EXIT_HAND_OVER);
  }
}

type Secret = (field: Field) => Promise<string>;
type SignInTab = Pick<Tab, "evaluate" | "typeText" | "submit">;

// Walks Amazon's sign-in pages until the browser is off them; true when it signed in. A step that
// comes back a second time means Amazon did not take what was typed: that is never typed again.
export async function signIn(tab: SignInTab, host: string, secret: Secret): Promise<boolean> {
  const typed = new Set<Field>();

  for (;;) {
    const step = signInStep(await tab.evaluate<Page>(PAGE_PROBE), host);
    if (step.kind === "none") {
      return typed.size > 0;
    }

    if (step.kind === "handOver") {
      throw new HandOver(step.reason);
    }

    if (typed.has(step.field)) {
      throw new HandOver(`Amazon asked for the ${step.field} a second time`);
    }

    typed.add(step.field);
    const value = await secret(step.field);
    if (!(await tab.evaluate<boolean>(focusExpression(step.input)))) {
      throw new BrowserError(`could not put the cursor in ${step.input}`);
    }

    await tab.typeText(value);
    await tab.submit(clickExpression(step.submits));
  }
}

// Opens a page of the signed-in site and returns its text, signing in on the way if asked.
// How long a hand-over waits for the user, and how often it looks.
export type SignInWait = { waitMs: number; pollMs: number; sleep: (ms: number) => Promise<void> };
const MS_PER_MIN = 60_000;
const SIGN_IN_WAIT: SignInWait = { waitMs: 5 * MS_PER_MIN, pollMs: 3_000, sleep: (ms) => Bun.sleep(ms) };

// Amazon asked for something only the user can give: the tab comes forward and the run waits for
// the user to get past Amazon's sign-in, then goes on; when the wait runs out the hand-over stands.
export async function waitForSignIn(
  tab: Pick<Tab, "evaluate" | "front">,
  host: string,
  handOver: HandOver,
  w: SignInWait = SIGN_IN_WAIT,
): Promise<void> {
  await tab.front();
  console.error(
    `amazon: ${handOver.reason}; finish it in the Chromium window brought forward (waiting up to ${w.waitMs / MS_PER_MIN} min)`,
  );
  for (let waited = 0; waited < w.waitMs; waited += w.pollMs) {
    await w.sleep(w.pollMs);
    if (signInStep(await tab.evaluate<Page>(PAGE_PROBE), host).kind === "none") {
      return;
    }
  }

  throw handOver;
}

// signIn, waiting for the user when Amazon hands over; true when anything was typed or waited for.
async function signInOrWait(tab: Tab, host: string, secret: Secret): Promise<boolean> {
  try {
    return await signIn(tab, host, secret);
  } catch (e) {
    if (!(e instanceof HandOver)) {
      throw e;
    }

    await waitForSignIn(tab, host, e);
    return true;
  }
}

async function read(tab: Tab, url: string, host: string, secret: Secret): Promise<string> {
  await openPage(tab, url, host);
  if (await signInOrWait(tab, host, secret)) {
    await backOn(tab, url, host);
  }

  return tab.evaluate<string>(PAGE_TEXT);
}

// A sign-in may land elsewhere: the page asked for is opened again. Whatever Amazon asks on the
// way back is the user's to answer, never typed a second time, and waited for like any hand-over.
export async function backOn(
  tab: Pick<Tab, "evaluate" | "front" | "navigate">,
  url: string,
  host: string,
  w: SignInWait = SIGN_IN_WAIT,
): Promise<void> {
  const asked = new URL(url).pathname;
  if ((await tab.evaluate<string>("location.pathname")) === asked) {
    return;
  }

  await tab.navigate(url);
  const step = signInStep(await tab.evaluate<Page>(PAGE_PROBE), host);
  if (step.kind === "none") {
    return;
  }

  await waitForSignIn(
    tab,
    host,
    new HandOver(step.kind === "handOver" ? step.reason : "Amazon asked to sign in again right after a sign-in"),
    w,
  );
  if ((await tab.evaluate<string>("location.pathname")) !== asked) {
    await tab.navigate(url);
  }
}

async function trackPages(tab: Tab, host: string, secret: Secret): Promise<TrackPage[]> {
  const links = [...new Set(await tab.evaluate<string[]>(TRACK_LINKS))];
  const foreign = links.find((l) => !l.startsWith(`${siteOrigin(host)}/`));
  if (foreign) {
    throw new OrderError(`order page: a "Track package" link leaves ${host}: ${foreign}`);
  }

  const pages: TrackPage[] = [];
  for (const link of links) {
    const text = await read(tab, link, host, secret);
    pages.push(readTrackPage(text, await tab.evaluate<string[]>(ORDER_LINKS)));
  }

  return pages;
}

async function saveInvoice(tab: Tab, host: string, orderId: string, path: string, secret: Secret): Promise<string> {
  const text = await read(tab, invoiceUrl(host, orderId), host, secret);
  if (!text.includes(orderId)) {
    throw new OrderError(`the printable summary does not show order ${orderId}; nothing saved`);
  }

  const pdf = await tab.printToPdf();
  if (new TextDecoder().decode(pdf.slice(0, PDF_MAGIC.length)) !== PDF_MAGIC) {
    throw new BrowserError("the browser's print-out is not a PDF; nothing saved");
  }

  writeOwnerOnly(path, pdf);
  return resolve(path);
}

async function order(profile: Profile, host: string, orderId: string, pdfPath: string | undefined): Promise<OrderRecord> {
  if (!profile.amazon) {
    throw new OrderError("Amazon is not set up: `setup.ts add amazon`");
  }

  const source = credentialSource(profile.secrets, profile.amazon.login, { sites: Object.keys(SITES) });
  const secret: Secret = (field) => readSecret(source, field, "amazon");
  await ensureBrowser(profile.browser);
  const tab = await openTab(profile.browser.cdpUrl);
  // After a hand-over the tab is where the user finishes the sign-in.
  return withTab(
    tab,
    async () => {
      const parsed = parseOrder(await read(tab, orderUrl(host, orderId), host, secret), host);
      if (parsed.orderId !== orderId) {
        throw new OrderError(`asked for order ${orderId}, but the page shows ${parsed.orderId}`);
      }

      const shipments = withTracking(orderId, parsed.shipments, await trackPages(tab, host, secret));
      const invoicePath = pdfPath ? await saveInvoice(tab, host, orderId, pdfPath, secret) : null;

      const { order: built, unresolved, warning } = orderOrWarning(host, parsed);
      if (warning) {
        console.error(`amazon: no order built, file it by hand from the invoice: ${warning}`);
      }

      return {
        host,
        orderId,
        orderDate: parsed.orderDate,
        shipTo: parsed.shipTo,
        totals: parsed.totals,
        items: parsed.items,
        shipments,
        invoicePath,
        order: built,
        unresolved,
      };
    },
    (e) => e instanceof HandOver,
  );
}

function printSummary(o: OrderRecord): void {
  const t = o.totals;
  console.log(`order ${o.orderId} on ${o.host}, placed ${o.orderDate}`);
  console.log(`ship to: ${o.shipTo.join("; ")}`);
  console.log(
    `items ${formatMinor(t.items)}  shipping ${formatMinor(t.shipping)}  free shipping −${formatMinor(t.shippingDiscount)}  tax ${formatMinor(t.tax)}  total ${formatMinor(t.grandTotal)}`,
  );
  t.other.forEach((x) => console.log(`  ${x.label} ${formatMinor(x.cents)}`));

  o.shipments.forEach((s, i) => {
    console.log(`shipment ${i + 1}: ${s.status} — tracking ${s.trackingId ?? "none yet"}`);
    if (s.sharedWith.length) {
      console.log(`  one box with order(s) ${s.sharedWith.join(", ")}: file them as one parcel`);
    }
    for (const item of o.items.filter((x) => x.shipmentIndex === i)) {
      console.log(itemLine(item));
    }
  });

  console.log(`invoice: ${o.invoicePath ?? "not saved (--pdf <path>)"}`);
  if (o.unresolved.length) {
    console.log(`unresolved summary rows, to place in the spec by hand: ${o.unresolved.join("; ")}`);
  }
}

const USAGE: Record<string, Shape> = {
  order: { args: ["orderId"], flags: ["--json"], options: { "--host": "amazon.com", "--pdf": "out.pdf" } },
};

async function main(): Promise<void> {
  const { pos, flags, opts } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);

  const host = checkHost(opts.get("--host") ?? DEFAULT_HOST);
  const orderId = checkOrderId(pos[0]!);
  const pdfPath = opts.get("--pdf");
  if (pdfPath !== undefined && !pdfPath.toLowerCase().endsWith(PDF_EXTENSION)) {
    die(`--pdf must name a ${PDF_EXTENSION} file, got ${pdfPath}`);
  }

  const record = await order(await loadProfile(process.env), host, orderId, pdfPath);
  if (flags.has("--json")) {
    console.log(JSON.stringify(record, null, 1));
    return;
  }

  printSummary(record);
}

if (import.meta.main) {
  await runMain("amazon", main);
}
