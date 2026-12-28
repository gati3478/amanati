// mail-waiting.ts — the orders status waits on: each one a whole mail search raised, or the user
// named, kept until it is filed or dismissed, though its mail grow old or be deleted. An order that
// two senders mailed about is two entries, each read against the ledger as its own mail names it
// (stillUnfiled), and one where it is shown. Pure; the file that holds them is waiting-store.ts's.

import { isMailRelay, relayNames, siteOf } from "../core/shop.ts";
import { AMAZON_ID, lastWord, type UnfiledOrder } from "./mail-orders.ts";
import { isSearchable } from "./mail-search.ts";
import { saysShipped } from "./mail-words.ts";

// `at`: when mail was last searched whole; null when it never was, and orders were added by hand.
export type StoredMail = { at: string | null; unfiled: UnfiledOrder[] };

const partsOf = (u: UnfiledOrder): [string, string] => u.order.split(" #") as [string, string];

// The numbers one search asks for: `named`, of the orders the user added by hand (no mail, so no
// account), and `told`, which a mail alone gave, newest first. A told one may be any word of mail's
// own HTML ("#1A1A1A", "#BASE64"), so what it finds counts only where it names the order. Bounded:
// one junk mail can name thousands, and each query costs a search of every folder.
export const NUMBERS_ASKED = 100;
export function numbersToAsk(waiting: UnfiledOrder[]): { named: string[]; told: string[] } {
  const day = (u: UnfiledOrder): number => Date.parse(u.date) || 0;
  const numbers = (orders: UnfiledOrder[]): string[] =>
    [...new Set(orders.toSorted((a, b) => day(b) - day(a)).map((u) => partsOf(u)[1]))].filter(isSearchable).slice(0, NUMBERS_ASKED);
  const { named = [], told = [] } = Object.groupBy(waiting, (u) => (u.account === "" ? "named" : "told"));
  return { named: numbers(named), told: numbers(told) };
}

// Whether two entries are one order to the user: one number, from one shop's site (a relay's, under
// one display name), or one of them through a relay whose display name names the other's shop. Told
// by the senders alone: a subject may name another shop ("Your payment to Brand Name"). An Amazon
// number is one order anywhere.
function sameOrder(a: UnfiledOrder, b: UnfiledOrder): boolean {
  const [hostA, id] = partsOf(a);
  const [hostB, other] = partsOf(b);
  const relays = (u: UnfiledOrder, from: string, shop: string): boolean => isMailRelay(from) && relayNames(u.fromName, shop);
  const oneSite = siteOf(hostA) === siteOf(hostB) && (!isMailRelay(hostA) || a.fromName === b.fromName);
  return id === other && (AMAZON_ID.test(id) || oneSite || relays(a, hostA, hostB) || relays(b, hostB, hostA));
}

export const isListed = (list: UnfiledOrder[], u: UnfiledOrder): boolean => list.some((x) => sameOrder(x, u));

const withName = (u: UnfiledOrder, name: string | undefined): UnfiledOrder => (name === undefined ? u : { ...u, name });

// The list with an order called what the user calls it, on every entry that is that order.
export const callIt = (list: UnfiledOrder[], order: UnfiledOrder, name: string): UnfiledOrder[] =>
  list.map((u) => (sameOrder(u, order) ? withName(u, name) : u));

// The orders waiting after a whole search: those that waited before it (`kept`, the open ones),
// each saying what its mails last said, then those it found mailed since `from`. An older one it
// found is left out, unless it is one waited on: a search reaching far back finds orders long settled.
export function waitingOrders(kept: UnfiledOrder[], found: UnfiledOrder[], from: Date): UnfiledOrder[] {
  const waiting = new Map(kept.map((u) => [u.order, u]));
  for (const u of found) {
    const before = waiting.get(u.order);
    if (before) {
      waiting.set(u.order, withName(lastWord(before, u), before.name));
    } else if (!(Date.parse(u.date) < from.getTime()) || isListed(kept, u)) {
      waiting.set(u.order, u);
    }
  }

  return [...waiting.values()];
}

// Each order once, for showing: under the first entry's name, or the shop's own where that one came
// through a relay, saying what its mails last said, or that it shipped where either sender said so:
// a "shipped" too many costs a look, one too few a parcel left unfiled.
export function shownOrders(waiting: UnfiledOrder[]): UnfiledOrder[] {
  const shown: UnfiledOrder[] = [];
  for (const u of waiting) {
    const n = shown.findIndex((x) => sameOrder(x, u));
    if (n < 0) {
      shown.push(u);
      continue;
    }

    const first = shown[n]!;
    const { order, from, fromName } = isMailRelay(partsOf(first)[0]) ? u : first;
    const shipped = [first, u].filter((x) => saysShipped(x.subject));
    const said = { ...(shipped.length === 1 ? shipped[0]! : lastWord(first, u)), order, from, fromName };
    shown[n] = withName(said, first.name ?? u.name);
  }

  return shown;
}

// An order the user names, whose mail is gone or was not recognised: no day until a mail names it.
export const byHand = (host: string, id: string): UnfiledOrder => ({
  order: `${host} #${id}`,
  from: `@${host}`,
  fromName: "",
  subject: "added by hand",
  date: "",
  account: "",
});
