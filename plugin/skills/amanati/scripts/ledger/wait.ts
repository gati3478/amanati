// wait.ts — an order status should wait on whose mail is gone or was not recognised, by the user's
// word: the counterpart of dismiss.ts. A command helper; ledger.ts carries the command.

import { die } from "../core/cli.ts";
import { prose } from "../core/plain.ts";
import type { Profile } from "../core/profile.ts";
import { HOSTNAME, isMailRelay, isSharedByShops } from "../core/shop.ts";
import { rewriteDashboard } from "../dashboard/dashboard-write.ts";
import { orderIdsIn, stillUnfiled } from "../mail/mail-orders.ts";
import { byHand, callIt, isListed } from "../mail/mail-waiting.ts";
import { updateWaiting } from "../mail/waiting-store.ts";
import { readDismissals, readLedger } from "./ledger-store.ts";

// "shop.example #AB1001", its number one the mail search would read as an order's.
function orderOf(target: string): { host: string; id: string } {
  const [host = "", id = "", ...more] = target.split(" #");
  const site = host.toLowerCase();
  return HOSTNAME.test(site) && !more.length && orderIdsIn(`#${id}`)[0] === id
    ? { host: site, id }
    : die(
        `wait takes an order as "shop.com #orderId", its number four characters or more with a digit in it, got ${JSON.stringify(target)}`,
      );
}

// `called`: what the order is, in the user's words, for the dashboard to name it by.
export async function wait(profile: Profile, target: string, called?: string): Promise<void> {
  if (!profile.mailboxes.length) {
    die("status lists waiting orders only with a mailbox set up: `setup.ts add mailbox <address>` adds one");
  }

  const { host, id } = orderOf(target);
  if (isMailRelay(host)) {
    die(`${host} sends mail for many shops: name the order under the shop's own site, as "shop.com #${id}"`);
  }

  if (isSharedByShops(host)) {
    die(`${host} is shared by many shops: name the order under the shop's own host`);
  }

  const name = called === undefined ? undefined : prose(called, Infinity);
  if (name === "") {
    die("--name needs a few words that say what the order is");
  }

  const order = byHand(host, id);
  const open = stillUnfiled(readLedger(profile.ledgerPath), readDismissals(profile.ledgerPath));
  if (!open(order)) {
    die(`${order.order} is filed or dismissed already`);
  }

  let added = false;
  updateWaiting(profile.ledgerPath, (held) => {
    added = !isListed(held.unfiled.filter(open), order);
    const listed = added ? [...held.unfiled, order] : held.unfiled;
    return added || name ? { ...held, unfiled: name ? callIt(listed, order, name) : listed } : null;
  });
  const waits = `status waits on ${order.order} ${added ? "until it is filed or dismissed" : "already"}`;
  console.log(name ? `${waits}, as "${name}"` : waits);
  if (added || name) {
    await rewriteDashboard(profile);
  }
}
