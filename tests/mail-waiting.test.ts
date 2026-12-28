// The orders status waits on (mail-waiting.ts): what a whole search adds to the list, what is kept
// once its mail is old or gone, and when two senders' mails are shown as one order.

import { describe, expect, test } from "bun:test";
import type { Dismissal, LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import { markFound, stillUnfiled, type UnfiledOrder } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";
import {
  byHand,
  isListed,
  NUMBERS_ASKED,
  numbersToAsk,
  shownOrders,
  waitingOrders,
} from "../plugin/skills/amanati/scripts/mail/mail-waiting.ts";

const FROM = new Date("2026-11-20T00:00:00Z");
const OLD = "2026-10-01T09:00:00Z";
const RECENT = "2026-12-01T09:00:00Z";
const LATER = "2026-12-10T09:00:00Z";
const SHIPPED = "Order shipped";

const mailed = (order: string, date: string, over: Partial<UnfiledOrder> = {}): UnfiledOrder => ({
  order,
  from: `orders@${order.split(" #")[0]}`,
  fromName: "",
  subject: "Order confirmed",
  date,
  account: "mail",
  ...over,
});

const NOTHING_FILED = new Map<string, LedgerEntry>();
const filedAs = (order: string): Map<string, LedgerEntry> => {
  const line = { key: `${order} /1`, title: "x", qty: 1, paid: 1, declared: 1 };
  return new Map([["boxette:1", { forwarder: "boxette", parcel: 1, lines: [line] } as unknown as LedgerEntry]]);
};
const dismissal = (what: { order: string } | { shop: string }): Dismissal[] => [{ at: "x", event: "not-filed", reason: "r", ...what }];

describe("what a whole search leaves waiting", () => {
  test("an order already waiting stays when the search no longer finds its mail, and a new one joins after it", () => {
    const kept = mailed("shop.example #AB1001", OLD);
    const found = mailed("other.example #AB1002", RECENT);
    expect(waitingOrders([kept], [found], FROM)).toEqual([kept, found]);
  });

  // 19-11-2026: a search back to August had raised three months of old orders.
  test("an order older than the window that was not waiting is not taken up; the window's first moment is inside it", () => {
    const edge = mailed("shop.example #EDGE1", FROM.toISOString());
    const before = mailed("shop.example #EDGE0", new Date(FROM.getTime() - 1).toISOString());
    expect(waitingOrders([], [before, edge], FROM)).toEqual([edge]);
  });

  test("an order whose mail has no readable day is taken up", () => {
    expect(waitingOrders([], [mailed("shop.example #AB1001", "")], FROM)).toHaveLength(1);
  });

  test("an order waiting takes its newest mail, and never an older one a longer search finds", () => {
    const kept = mailed("shop.example #AB1001", RECENT);
    const shipped = mailed("shop.example #AB1001", LATER, { subject: SHIPPED });
    expect(waitingOrders([kept], [shipped], FROM)).toEqual([shipped]);
    expect(waitingOrders([kept], [mailed("shop.example #AB1001", OLD, { subject: "Thank you" })], FROM)).toEqual([kept]);
  });

  test("a mail with no day counts as the newest, as the search lists it", () => {
    const undated = mailed("shop.example #AB1001", "", { subject: SHIPPED });
    expect(waitingOrders([mailed("shop.example #AB1001", RECENT)], [undated], FROM)).toEqual([undated]);
  });
});

// A review, 25-12-2026: the number now finds any later mail of the order, a shop's survey among them.
describe("a mail with no word of an order in its subject, found by the order's number", () => {
  const shipped = mailed("shop.example #AB1001", RECENT, { subject: SHIPPED });
  const survey = mailed("shop.example #AB1001", LATER, { subject: "How did we do?" });

  test("does not take back that the order shipped, found in a later search or in the same one", () => {
    expect(waitingOrders([shipped], [survey], FROM)).toEqual([shipped]);
    const found = [shipped, survey].map((u) => ({ ...u, mailbox: "INBOX", id: u.date, bodyOrders: ["AB1001"] }));
    expect(markFound(found, NOTHING_FILED, []).unfiled).toEqual([shipped]);
  });

  test("is an unshipped order's newest word, and a later mail about the order takes back a wrong one", () => {
    const waiting = mailed("shop.example #AB1001", RECENT);
    const news = { ...survey, subject: "New Fulfillment Date" };
    expect(waitingOrders([waiting], [news], FROM)).toEqual([news]);
    const again = mailed("shop.example #AB1001", LATER, { subject: "Your order is delayed" });
    expect(waitingOrders([shipped], [again], FROM)).toEqual([again]);
  });
});

describe("two senders' mails of one order are one row", () => {
  test("an Amazon order is one whichever of its hosts mailed, under the first", () => {
    const first = mailed("gc.email.amazon.com #111-0000001-0000001", RECENT);
    const second = mailed("amazon.com #111-0000001-0000001", LATER);
    expect(shownOrders([first, second])).toEqual([{ ...first, date: LATER }]);
    expect(shownOrders([second, mailed("amazon.de #111-0000001-0000001", RECENT)])).toHaveLength(1);
  });

  test("of two that both say it shipped, the later mail's day is the row's", () => {
    const first = mailed("shop.example #AB1001", RECENT, { subject: SHIPPED });
    const second = mailed("mail.shop.example #AB1001", LATER, { subject: "Out for delivery" });
    expect(shownOrders([first, second])).toEqual([{ ...first, subject: second.subject, date: LATER }]);
  });

  // A review, 25-12-2026: the shop's own later survey named the order and hid the relay's "shipped".
  test("that says it shipped when either sender does, whichever mailed last", () => {
    const relayed = mailed("squarespace.info #5150", RECENT, { fromName: "Brand Name", subject: SHIPPED });
    const own = mailed("brandname.example #5150", LATER, { subject: "How was your order #5150?" });
    const row = { ...own, subject: SHIPPED, date: RECENT };
    expect([shownOrders([relayed, own]), shownOrders([own, relayed])]).toEqual([[row], [row]]);
  });

  test("a mail's day and words stand over those of the same order added by hand, wherever it is listed", () => {
    const relayed = mailed("squarespace.info #5150", RECENT, { fromName: "Brand Name" });
    const row = { ...byHand("brandname.example", "5150"), subject: relayed.subject, date: RECENT, account: "mail" };
    const added = byHand("brandname.example", "5150");
    expect([shownOrders([relayed, added]), shownOrders([added, relayed])]).toEqual([[row], [row]]);
  });

  test("from two hosts of one shop: the first's name, and what the newest says", () => {
    const first = mailed("shop.example #AB1001", RECENT);
    const second = mailed("mail.shop.example #AB1001", LATER, { subject: SHIPPED });
    expect(shownOrders([first, second])).toEqual([{ ...first, subject: SHIPPED, date: LATER }]);
    expect(shownOrders([second, first])).toEqual([second]);
  });

  test("one through a relay and one from the shop itself: under the shop's own site whichever came first", () => {
    const relayed = mailed("squarespace.info #5150", RECENT, { fromName: "Brand Name" });
    const own = mailed("brandname.example #5150", LATER, { subject: SHIPPED });
    expect(shownOrders([relayed, own])).toEqual([own]);
    expect(shownOrders([own, relayed])).toEqual([own]);
  });

  test("two shops' orders sharing a number stay two, also when one's subject names the other", () => {
    const shop = mailed("shop.example #1001", RECENT);
    expect(shownOrders([shop, mailed("other.example #1001", LATER)])).toHaveLength(2);
    expect(shownOrders([shop, mailed("other.example #1001", LATER, { subject: "Your Shop grinder: order shipped" })])).toHaveLength(2);
    const relayed = mailed("squarespace.info #1001", RECENT, { fromName: "Brand Name" });
    expect(shownOrders([relayed, mailed("other.example #1001", LATER, { fromName: "sent with squarespace" })])).toHaveLength(2);
    const alpha = mailed("s1.sendcloud.com #1001", RECENT, { fromName: "Alpha" });
    const beta = mailed("s2.sendcloud.com #1001", LATER, { fromName: "Beta" });
    expect(shownOrders([alpha, beta])).toHaveLength(2);
    expect(shownOrders([alpha, { ...beta, fromName: "Alpha" }])).toHaveLength(1);
  });

  test("one shop's two orders stay two", () => {
    expect(shownOrders([mailed("shop.example #AB1001", RECENT), mailed("shop.example #AB1002", RECENT)])).toHaveLength(2);
  });
});

// A review, 25-12-2026: merged into one entry where they are kept, the two left the shop's own order
// raised for ever once it was filed, and lost it when the payment's sender was dismissed.
describe("an order a payment service mailed about before its shop", () => {
  const payment = mailed("paypal.example #FG0000001", RECENT, { subject: "Receipt for Your Payment to Fangamer" });
  const own = mailed("fangamer.example #FG0000001", LATER, { subject: SHIPPED });
  const waiting = waitingOrders(waitingOrders([], [payment], FROM), [payment, own], FROM);
  const left = (ledger: Map<string, LedgerEntry>, dismissed: Dismissal[]) => waiting.filter(stillUnfiled(ledger, dismissed));

  test("is raised under the shop's name too, and gone once it is filed or dismissed there", () => {
    expect(shownOrders(waiting).map((u) => u.order)).toContain("fangamer.example #FG0000001");
    expect(left(filedAs("fangamer.example #FG0000001"), [])).toEqual([]);
    expect(left(NOTHING_FILED, dismissal({ order: "fangamer.example #FG0000001" }))).toEqual([]);
  });

  test("still waits when the payment service is dismissed as a sender", () => {
    expect(left(NOTHING_FILED, dismissal({ shop: "paypal.example" }))).toEqual([own]);
  });

  test("an Amazon order still waits when another sender naming it is dismissed", () => {
    const amazon = mailed("amazon.example #111-0000001-0000001", RECENT);
    const expenses = mailed("expenses.example #111-0000001-0000001", LATER);
    const both = [amazon, expenses].map((u) => ({ ...u, mailbox: "INBOX", id: u.date, bodyOrders: ["111-0000001-0000001"] }));
    const kept = waitingOrders([], markFound(both, NOTHING_FILED, []).unfiled, FROM);
    expect(kept.filter(stillUnfiled(NOTHING_FILED, dismissal({ shop: "expenses.example" })))).toEqual([amazon]);
  });
});

describe("the name the user gave an order", () => {
  const named = mailed("shop.example #AB1001", OLD, { name: "Brass lamp" });

  test("stays when a later search brings a newer mail of it", () => {
    const newer = mailed("shop.example #AB1001", LATER, { subject: SHIPPED });
    expect(waitingOrders([named], [newer], FROM)).toEqual([{ ...newer, name: "Brass lamp" }]);
  });

  test("shows on the one row of two senders' mails, whichever of them holds it", () => {
    const other = mailed("mail.shop.example #AB1001", LATER);
    expect(shownOrders([named, other]).map((u) => u.name)).toEqual(["Brass lamp"]);
    expect(shownOrders([other, named]).map((u) => u.name)).toEqual(["Brass lamp"]);
    expect(shownOrders([other]).map((u) => "name" in u)).toEqual([false]);
  });
});

describe("an order added by hand", () => {
  test("waits with no day until a mail names it, however old, and keeps the name it was given", () => {
    const added = byHand("brandname.example", "5150");
    expect(added).toMatchObject({ order: "brandname.example #5150", date: "" });
    const relayed = mailed("squarespace.info #5150", OLD, { fromName: "Brand Name", subject: "Brand Name: Order Confirmed" });
    const waiting = waitingOrders([added], [relayed], FROM);
    expect(shownOrders(waiting)).toEqual([{ ...added, subject: relayed.subject, date: OLD, account: "mail" }]);
    expect(waiting.filter(stillUnfiled(filedAs("brandname.example #5150"), []))).toEqual([]);
  });

  // The way real orders waited on 26-12-2026.
  test("says it shipped once ShipStation's mail for the shop names its number", () => {
    const added = byHand("brandname.example", "35001");
    const notice = mailed("shipstation.com #35001", RECENT, { fromName: "Brand Name", subject: "Your order has been shipped!" });
    expect(shownOrders(waitingOrders([added], [notice], FROM))).toEqual([
      { ...added, subject: notice.subject, date: RECENT, account: "mail" },
    ]);
  });

  test("is open until it is filed or dismissed, as one a mail raised is", () => {
    const added = byHand("shop.example", "AB1001");
    const isOpen = (ledger: Map<string, LedgerEntry>, dismissed: Dismissal[]) => stillUnfiled(ledger, dismissed)(added);
    expect(isOpen(NOTHING_FILED, [])).toBe(true);
    expect(isOpen(filedAs("shop.example #AB1001"), [])).toBe(false);
    expect(isOpen(NOTHING_FILED, dismissal({ order: "shop.example #AB1001" }))).toBe(false);
  });

  test("is listed already when a mail of it is, from any host of the shop", () => {
    const list = [mailed("mail.shop.example #AB1001", RECENT)];
    expect([isListed(list, byHand("shop.example", "AB1001")), isListed(list, byHand("shop.example", "AB1002"))]).toEqual([true, false]);
  });
});

// One junk mail naming 5,000 orders made every later search a query of 90 KB (a review, 25-12-2026).
test("a search asks for a bounded count of numbers: those added by hand apart, then the newest mailed", () => {
  const day = (n: number): string => new Date(Date.parse(OLD) + n * 60_000).toISOString();
  const many = Array.from({ length: NUMBERS_ASKED + 50 }, (_, n) => mailed(`junk.example #N${10_000 + n}`, day(n)));
  const asked = numbersToAsk([...many, byHand("shop.example", "AB1001")]);
  expect(asked.named).toEqual(["AB1001"]);
  expect(asked.told).toHaveLength(NUMBERS_ASKED);
  expect(asked.told.slice(0, 2)).toEqual([`N${10_000 + NUMBERS_ASKED + 49}`, `N${10_000 + NUMBERS_ASKED + 48}`]);

  // An order of several senders takes one place; a mail with no day, or a number too short to search
  // for, takes none from one that has both.
  const twice = many.flatMap((u) => [u, { ...u, order: `mail.${u.order}` }]);
  expect(new Set(numbersToAsk(twice).told).size).toBe(NUMBERS_ASKED);
  const undated = Array.from({ length: NUMBERS_ASKED }, (_, n) => mailed(`junk.example #U${10_000 + n}`, ""));
  const short = Array.from({ length: NUMBERS_ASKED }, (_, n) => mailed(`junk.example #${1000 + n}`, LATER));
  expect(numbersToAsk([...undated, ...short, mailed("shop.example #AB1002", RECENT)]).told[0]).toBe("AB1002");
});

test("of two orders one mail names, the one filed is settled and the other waits", () => {
  const both = ["AB1001", "AB1002"].map((id) => mailed(`shop.example #${id}`, RECENT, { subject: "Orders #AB1001 and #AB1002" }));
  expect(both.filter(stillUnfiled(filedAs("shop.example #AB1001"), []))).toEqual([both[1]!]);
});

// Such a sender's order has no other name to be dismissed by.
test("an order of a sender with no plain hostname is dismissed as status names it", () => {
  const u = mailed("unknown-sender #AB1001", RECENT, { from: "orders@big_shop.example" });
  expect(stillUnfiled(NOTHING_FILED, [])(u)).toBe(true);
  expect(stillUnfiled(NOTHING_FILED, dismissal({ order: "unknown-sender #AB1001" }))(u)).toBe(false);
});
