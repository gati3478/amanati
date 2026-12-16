// dismiss.ts — an order, a parcel of any forwarder, or a sender that status should stop raising:
// one ledger line with its reason. A command helper; ledger.ts carries the command.

import { die, orList } from "../core/cli.ts";
import { rewriteDashboard } from "../dashboard/dashboard-write.ts";
import { parseKey } from "../core/order.ts";
import { AMAZON_BRAND, HOSTNAME, isMailRelay, isSharedByShops, isUnder, shopBrand, shopHost } from "../core/shop.ts";
import type { Dismissal } from "./ledger-format.ts";
import { appendDismissal, readDismissals, readLedger } from "./ledger-store.ts";
import { senderHost } from "../mail/mail-orders.ts";
import { now } from "../forwarders/filing.ts";
import type { Profile } from "../core/profile.ts";

// An order's key without its line: "amazon.com #111-1".
const ORDER_REF = /^[^\s#/*?]+ #[^\s#/*?]+$/;
const PARCEL_REF = /^(?:([a-z0-9-]+):)?(\d+)$/;

// An order ("shop #orderId"), a parcel (its id) or a sender (its host, for a shop whose mail is
// never a shipment; its subdomains go with it) status should stop raising: shipped elsewhere,
// filed before the ledger with nothing to add, digital. Appended only with --yes.
export async function dismiss(profile: Profile, target: string, reason: string, yes: boolean): Promise<void> {
  if (!reason.trim()) {
    die("dismiss needs a --reason that says why: another forwarder's warehouse, an address abroad, filed before the ledger…");
  }

  const sender = target.toLowerCase();
  // A parcel as the ledger keys it, "camex:2000000"; a bare id only where the profile has one forwarder.
  const parcel = PARCEL_REF.exec(target);
  const ids = profile.forwarders.map((f) => f.id);
  if (parcel?.[1] && !ids.includes(parcel[1])) {
    die(`the profile has no forwarder ${parcel[1]}: it has ${ids.join(", ")}`);
  }

  if (parcel && !parcel[1] && ids.length !== 1) {
    die(`parcel ${parcel[2]} names no forwarder: dismiss it as ${orList(ids.map((id) => `${id}:${parcel[2]}`))}`);
  }

  const d: Dismissal = parcel
    ? { at: now(), event: "not-filed", forwarder: parcel[1] ?? ids[0]!, parcel: Number(parcel[2]), reason: reason.trim() }
    : ORDER_REF.test(target)
      ? { at: now(), event: "not-filed", order: target, reason: reason.trim() }
      : HOSTNAME.test(sender)
        ? { at: now(), event: "not-filed", shop: sender, reason: reason.trim() }
        : die(`dismiss takes a parcel id, an order as "shop #orderId" or a sender host, got ${JSON.stringify(target)}`);

  if ("shop" in d) {
    if (isMailRelay(d.shop)) {
      die(`${d.shop} sends mail for many shops: dismiss its orders one by one`);
    }

    // A dismissed host silences its subdomains too, so one that many shops sit under silences them all.
    if (isSharedByShops(d.shop)) {
      die(`${d.shop} is shared by many shops: dismiss the shop's own host`);
    }

    if (shopBrand(d.shop) === AMAZON_BRAND) {
      die(`${d.shop} mails real orders: dismiss an order, not the sender`);
    }

    const earlier = readDismissals(profile.ledgerPath).flatMap((x) => ("shop" in x && isUnder(d.shop, x.shop) ? [x] : []))[0];
    if (earlier) {
      console.log(`${d.shop} is already dismissed${earlier.shop === d.shop ? "" : `, under ${earlier.shop}`}: ${earlier.reason}`);
      return;
    }

    if (profile.mailboxes.some((m) => isUnder(senderHost(m.user), d.shop))) {
      die(`${d.shop} is the user's own mailbox, not a shop`);
    }

    // The same brand's orders in the ledger mean this host may mail real ones too.
    const brand = shopBrand(d.shop);
    const filed = new Set(
      [...readLedger(profile.ledgerPath).values()].flatMap((e) =>
        e.lines.flatMap((l) => {
          const k = parseKey(l.key);
          return k && shopBrand(k.host) === brand ? [k.order] : [];
        }),
      ),
    );
    if (filed.size) {
      console.log(
        `the ledger files ${filed.size} order${filed.size === 1 ? "" : "s"} of ${brand}: mail from ${d.shop} will no longer raise new ones`,
      );
    }
  }

  const [host, id] = target.split(" #");
  if ("order" in d && isMailRelay(shopHost(host))) {
    die(`${host} sends mail for many shops: dismiss the order under the shop's own site, as "shop.com #${id}"`);
  }

  console.log(JSON.stringify(d));
  if (!yes) {
    console.log("not appended: run again with --yes");
    return;
  }

  appendDismissal(profile.ledgerPath, d);
  console.log(`appended to ${profile.ledgerPath}`);
  await rewriteDashboard(profile);
}
