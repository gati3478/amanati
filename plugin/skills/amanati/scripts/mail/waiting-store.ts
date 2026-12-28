// waiting-store.ts — the file of the orders status waits on (mail-waiting.ts), and of when mail was
// last searched whole: waiting.json, beside the ledger and not in the cache, since a deleted mail
// cannot be searched again. Its owner alone may read it.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ParcelError } from "../core/errors.ts";
import { underLock, writeOwnerOnly } from "../core/files.ts";
import { isObject } from "../core/order.ts";
import { areUnfiledOrders, readState } from "../core/state.ts";
import { senderHost, type UnfiledOrder } from "./mail-orders.ts";
import { monthStart } from "./mail-search.ts";
import { waitingOrders, type StoredMail } from "./mail-waiting.ts";

const WAITING_FILE = "waiting.json";
const ORDER_NAME = /^\S+ #\S+$/;

const fileBeside = (ledgerPath: string): string => join(dirname(ledgerPath), WAITING_FILE);

const isStoredMail = (v: unknown): v is StoredMail =>
  isObject(v) &&
  (v.at === null || typeof v.at === "string") &&
  areUnfiledOrders(v.unfiled) &&
  v.unfiled.every((u) => ORDER_NAME.test(u.order) && (u.name === undefined || typeof u.name === "string"));

function parsed(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

// What 5.13 or before last stored in the cache, less the orders too old for it to show. It named an
// Amazon order by the host that mailed first and kept the sender that mailed last; here an entry is
// named by its own sender.
function takenOver({ at, unfiled }: { at: string; unfiled: UnfiledOrder[] }): StoredMail {
  const named = unfiled.map((u) => ({ ...u, order: `${senderHost(u.from)} #${u.order.split(" #")[1]}` }));
  return { at, unfiled: waitingOrders([], named, monthStart(new Date(at))) };
}

// Before there is a file, the list the version before kept (takenOver). A file that
// cannot be read stops the caller: written over, its orders would be lost.
export function readWaiting(ledgerPath: string): StoredMail {
  const path = fileBeside(ledgerPath);
  if (!existsSync(path)) {
    const { mail } = readState().state;
    return mail?.at ? takenOver({ at: mail.at, unfiled: mail.unfiled }) : { at: null, unfiled: [] };
  }

  const held = parsed(path);
  if (!isStoredMail(held)) {
    throw new ParcelError(`${path} cannot be read as the orders status waits on: mend it, or delete it to start the list again`);
  }

  return held;
}

// The list as `change` makes it of the one held, with no other run's write between: a search and
// `ledger.ts wait` may run at once. null leaves it as it is.
export function updateWaiting(ledgerPath: string, change: (held: StoredMail) => StoredMail | null): void {
  const path = fileBeside(ledgerPath);
  underLock(path, () => {
    const next = change(readWaiting(ledgerPath));
    if (next) {
      writeOwnerOnly(path, `${JSON.stringify(next, null, 1)}\n`);
    }
  });
}
