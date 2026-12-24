#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// etsy.ts — one Etsy order read out of its purchase page in the scripts' browser (the profile's
// [browser], where the user signed in to Etsy): what was bought, at what price, its status, the
// carrier and track code once it ships, and the page printed as the invoice PDF. Etsy's purchase
// mail names no item, so this is how an order's items are known before its shipped mail. What the
// page means lives in etsy/etsy-page.ts (pure, tested); this file is the I/O around it.
//
//   etsy.ts order <orderId> [--pdf <path>] [--json]
//
// Sign-in is the user's: Etsy's login is in no password manager here, and it asks for a code by
// email. A page that is no purchase page (signed out, or Etsy's check) brings the tab forward and
// waits for the user; when the wait runs out the run ends with exit code 2, the tab left open. A
// cancelled order, which Etsy redirects to its cancelled orders, is refused at once, before or
// after that wait.

import { resolve } from "node:path";
import { BrowserError, openTab, printPage, withTab, type Tab } from "./browser/browser.ts";
import { ensureBrowser } from "./browser/browser-launch.ts";
import { fullDay } from "./core/calendar.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { ParcelError } from "./core/errors.ts";
import { writeOwnerOnly } from "./core/files.ts";
import { formatMinor } from "./core/money.ts";
import type { SpecOrder } from "./core/order.ts";
import { loadProfile, type Profile } from "./core/profile.ts";
import { ETSY_SHOP, orderOrWarning } from "./etsy/etsy-order.ts";
import {
  type Blocks,
  checkOrderId,
  EXTRACT,
  isCanceled,
  isPurchasePage,
  type Item,
  type PurchasePage,
  parsePage,
  purchaseUrl,
  READY,
  type Totals,
} from "./etsy/etsy-page.ts";

const EXIT_HAND_OVER = 2;

const PDF_EXTENSION = ".pdf";
const PDF_MAGIC = "%PDF";

const MS_PER_MIN = 60_000;
const WAIT_MS = 5 * MS_PER_MIN;

const NO_PAGE = "Etsy shows no purchase page (not signed in, or a check of its own)";

// The user did not get the purchase page showing in time; the tab stays open for it.
export class HandOver extends ParcelError {
  constructor() {
    super(`${NO_PAGE}. The user signs in, or answers the check, in the tab left open; then run this again.`, EXIT_HAND_OVER);
  }
}

// Etsy shows the order cancelled: there is nothing to read, and nothing for the user to do in the tab.
export class Canceled extends ParcelError {
  constructor(orderId: string) {
    super(
      `Etsy order ${orderId} was cancelled: Etsy opens its cancelled orders in place of the purchase page, so there is nothing to read or file`,
    );
  }
}

type OrderRecord = Omit<PurchasePage, "items" | "totals"> & {
  shop: string;
  items: Item[];
  totals: Totals;
  invoicePath: string | null;
  order: SpecOrder | null; // the spec's orders entry, before Claude adds categoryId and description; null when the page cannot give one
  unresolved: string[]; // summary rows to place by hand before filing
};

// The order's purchase page's blocks; a page that is none brings the tab forward and waits for the
// user, and a cancelled order is refused.
export async function readBlocks(
  tab: Pick<Tab, "navigate" | "evaluate" | "front" | "waitFor">,
  orderId: string,
  waitMs = WAIT_MS,
): Promise<Blocks> {
  await tab.navigate(purchaseUrl(orderId));
  const first = await tab.evaluate<Blocks>(EXTRACT);
  if (isPurchasePage(first)) {
    return first;
  }

  if (isCanceled(first)) {
    throw new Canceled(orderId);
  }

  await tab.front();
  console.error(
    `etsy: ${NO_PAGE}; sign in, or answer the check, in the Chromium window brought forward, then open the order there if Etsy does not (waiting up to ${waitMs / MS_PER_MIN} min)`,
  );
  try {
    await tab.waitFor<boolean>(READY, waitMs, "Etsy's purchase page");
  } catch (e) {
    throw e instanceof BrowserError ? new HandOver() : e;
  }

  const shown = await tab.evaluate<Blocks>(EXTRACT);
  if (isCanceled(shown)) {
    throw new Canceled(orderId);
  }

  return shown;
}

async function saveInvoice(tab: Tab, url: string, path: string): Promise<string> {
  const pdf = await printPage(tab, url);
  if (new TextDecoder().decode(pdf.slice(0, PDF_MAGIC.length)) !== PDF_MAGIC) {
    throw new BrowserError("the browser's print-out is not a PDF; nothing saved");
  }

  writeOwnerOnly(path, pdf);
  return resolve(path);
}

async function order(profile: Profile, orderId: string, pdfPath: string | undefined): Promise<OrderRecord> {
  await ensureBrowser(profile.browser);
  const tab = await openTab(profile.browser.cdpUrl);
  const url = purchaseUrl(orderId);
  return withTab(
    tab,
    async () => {
      const page = parsePage(await readBlocks(tab, orderId), orderId);
      const invoicePath = pdfPath ? await saveInvoice(tab, url, pdfPath) : null;
      const { order: built, unresolved, warning } = orderOrWarning(page);
      if (warning) {
        console.error(`etsy: no order built, write it by hand: ${warning}`);
      }

      return { shop: ETSY_SHOP, ...page, invoicePath, order: built, unresolved };
    },
    (e) => e instanceof HandOver,
  );
}

const PRICE_WIDTH = 9;

function printSummary(o: OrderRecord): void {
  const t = o.totals;
  console.log(`order ${o.orderId} on ${o.shop}, placed ${fullDay(o.orderDate)}`);
  console.log(`status: ${[o.state, o.note].filter(Boolean).join(" — ") || "not shown"}`);
  console.log(
    `tracking: ${o.trackCode ? `${o.carrier ?? "carrier not named"} ${o.trackCode}` : o.carrier ? `none (${o.carrier})` : "none yet"}`,
  );
  console.log(`ship to: ${o.shipTo?.join("; ") ?? "not shown"}`);
  console.log(
    `items ${formatMinor(t.items)}  shipping ${formatMinor(t.shipping)}  tax ${formatMinor(t.tax)}  total ${formatMinor(t.total)}`,
  );
  t.other.forEach((x) => console.log(`  ${x.label} ${formatMinor(x.cents)}`));
  for (const i of o.items) {
    const options = i.options.length ? ` (${i.options.join("; ")})` : "";
    console.log(`  ${formatMinor(i.priceCents).padStart(PRICE_WIDTH)}  ${i.title}${i.qty > 1 ? ` ×${i.qty}` : ""}${options}`);
  }

  console.log(`invoice: ${o.invoicePath ?? "not saved (--pdf <path>)"}`);
  if (o.unresolved.length) {
    console.log(`unresolved summary rows, to place in the spec by hand: ${o.unresolved.join("; ")}`);
  }
}

const USAGE: Record<string, Shape> = {
  order: { args: ["orderId"], flags: ["--json"], options: { "--pdf": "out.pdf" } },
};

async function main(): Promise<void> {
  const { pos, flags, opts } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);

  const orderId = checkOrderId(pos[0]!);
  const pdfPath = opts.get("--pdf");
  if (pdfPath !== undefined && !pdfPath.toLowerCase().endsWith(PDF_EXTENSION)) {
    die(`--pdf must name a ${PDF_EXTENSION} file, got ${pdfPath}`);
  }

  const record = await order(await loadProfile(process.env), orderId, pdfPath);
  if (flags.has("--json")) {
    console.log(JSON.stringify(record, null, 1));
    return;
  }

  printSummary(record);
}

if (import.meta.main) {
  await runMain("etsy", main);
}
