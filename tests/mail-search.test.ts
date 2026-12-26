import { expect, test } from "bun:test";
import { recentOrderIds, type LedgerEntry } from "../plugin/skills/amanati/scripts/ledger/ledger-format.ts";
import type { Found } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";
import {
  bodyQueries,
  listAll,
  merge as mergeSeen,
  monthBack,
  windowQuery,
  type Envelope,
  type Page,
} from "../plugin/skills/amanati/scripts/mail/mail-search.ts";
import { SUBJECT_TERMS, subjectMatches } from "../plugin/skills/amanati/scripts/mail/mail-words.ts";

type Batch = Parameters<typeof mergeSeen>[0];
const merge = (batches: Batch): Found[] => mergeSeen(batches).map((s) => s.message);

const envelope = (id: string, messageId: string | null, date: string, subject = "Your order"): Envelope => ({
  id,
  messageId,
  subject,
  date,
  from: [{ name: "Shop", email: "orders@shop.example" }],
});

// himalaya 3's `date:D..` includes D (seen 27-11-2026: `date:2026-11-25..2026-11-25` listed the
// 25th's mail); himalaya 2's `after D` was exclusive and is read by 3 as two words.
test("--since includes its own day, in himalaya 3's query language", () => {
  expect(windowQuery("2026-11-16")).toBe("date:2026-11-16..");
  expect(windowQuery("2026-01-01")).toBe("date:2026-01-01..");
});

// Gmail's IMAP search matches whole subject words: "ship" did not find "Shipped: …" (seen
// 20-11-2026), and a list of word forms still skipped any form it lacked. The server is asked for
// the window alone, and the subjects are matched here.
test("the server is never asked to match a subject", () => {
  expect(windowQuery("2026-11-01")).not.toContain("subject");
  expect(bodyQueries("2026-11-01", ["M0000000001"]).join()).not.toContain("subject");
});

test("a subject matches when it holds a term anywhere, in any case", () => {
  const matching = [
    "Shipped: your parcel",
    "ORDERED: a book",
    "Your pre-order is confirmed",
    "Preorder update",
    "Your item was despatched",
    "We dispatched it",
    "Out for delivery",
    "Delivered: a book",
    "Shipment 2 of 2",
    "Tracking number",
    "Your receipt",
    "Invoice 12",
    "Thanks for your purchase",
    "You purchased a game",
  ];
  matching.forEach((subject) => expect([subject, subjectMatches(subject)]).toEqual([subject, true]));

  ["Hello", "Weekly newsletter", "", null].forEach((subject) => expect([subject, subjectMatches(subject)]).toEqual([subject, false]));
});

test("the terms are stems: no term holds another", () => {
  SUBJECT_TERMS.forEach((term) => expect(SUBJECT_TERMS.filter((other) => other.includes(term))).toEqual([term]));
});

// MoMA's second shipping notice for #M0000000001 (17-11-2026) was subjected "Good Design Is On Its Way".
test("a phrase is a term", () => {
  expect(subjectMatches("Good Design Is On Its Way")).toBe(true);
  expect(subjectMatches("Your parcel is on the way")).toBe(true);
  expect(subjectMatches("They are on their way")).toBe(true);
  expect(subjectMatches("Your Crystals Are In The Mail!")).toBe(true);
  expect(subjectMatches("Its way of working")).toBe(false);
  expect(subjectMatches("Mailbag: news from the studio")).toBe(false);
});

test("known order ids are matched in the body, within the window", () => {
  expect(bodyQueries("2026-11-01", ["M0000000001", "ZZ9AB1"])).toEqual(['date:2026-11-01.. (body:"M0000000001" or body:"ZZ9AB1")']);
});

// A body search is a substring search: "1042" would match prices, ZIP codes and tracking numbers.
test("an id shorter than 6 characters is left out", () => {
  expect(bodyQueries("2026-11-01", ["1042", "A1"])).toEqual([]);
  expect(bodyQueries("2026-11-01", ["400001"])[0]).toContain('body:"400001"');
});

test("an id with a quote or backslash is left out", () => {
  expect(bodyQueries("2026-11-01", ['order"1', "order\\1"])).toEqual([]);
});

test("no id, no body search", () => {
  expect(bodyQueries("2026-11-01", [])).toEqual([]);
});

// himalaya 3 refuses a query past 1,024 characters whole (its SEARCH spec, §8.3).
test("ids fill a query to the limit himalaya sets, and the rest go in the next", () => {
  const id = (n: number, length: number): string => `N${String(n).padStart(length - 1, "0")}`;
  for (const length of [6, 11, 19, 40]) {
    const ids = Array.from({ length: 100 }, (_, n) => id(n, length));
    const queries = bodyQueries("2026-11-01", ids);
    const room = ` or body:"${ids[0]}"`.length;
    expect(queries.every((q) => q.length <= 1024)).toBe(true);
    expect(queries.slice(0, -1).every((q) => q.length + room > 1024)).toBe(true);
    expect(queries.flatMap((q) => [...q.matchAll(/body:"([^"]+)"/g)].map((m) => m[1]!))).toEqual(ids);
  }

  // Fifty-six ids of seven characters make a query of 1,024 exactly; one character more is one too many.
  const seven = Array.from({ length: 56 }, (_, n) => id(n, 7));
  expect(bodyQueries("2026-11-01", seven).map((q) => q.length)).toEqual([1024]);
  expect(bodyQueries("2026-11-01", [...seven.slice(1), id(0, 8)])).toHaveLength(2);

  expect(bodyQueries("2026-11-01", ["N".repeat(41)])).toEqual([]);
});

const page = (from: number, count: number): Envelope[] =>
  Array.from({ length: count }, (_, i) => envelope(String(from + i), `<m${from + i}>`, "2026-11-02T10:00:00Z"));

const whole = (envelopes: Envelope[]): Page => ({ envelopes, unread: 0 });

test("a listing is read page after page until a page comes back short", async () => {
  const asked: number[] = [];
  const pages = [page(0, 3), page(3, 3), page(6, 1)];
  const all = await listAll(
    async (n) => {
      asked.push(n);
      return whole(pages[n - 1] ?? []);
    },
    3,
    10,
  );

  expect(asked).toEqual([1, 2, 3]);
  expect(all.envelopes.map((e) => e.id)).toEqual(["0", "1", "2", "3", "4", "5", "6"]);
  expect(all.cut).toBe(false);
});

test("a listing that ends exactly on a page is whole: the empty page after it says so", async () => {
  const pages = [page(0, 3), page(3, 3)];
  const all = await listAll(async (n) => whole(pages[n - 1] ?? []), 3, 10);

  expect(all.envelopes).toHaveLength(6);
  expect(all.cut).toBe(false);
});

// A server or client that ignores the page number would answer page 1 for ever.
test("a listing still full at its last allowed page is cut, and says so", async () => {
  const asked: number[] = [];
  const all = await listAll(
    async (n) => {
      asked.push(n);
      return whole(page(0, 3));
    },
    3,
    4,
  );

  expect(asked).toEqual([1, 2, 3, 4]);
  expect(all.cut).toBe(true);
});

test("a message that could not be listed counts for its page's length, and in all", async () => {
  const pages: Page[] = [{ envelopes: page(0, 2), unread: 1 }, { envelopes: page(3, 2), unread: 1 }, whole(page(6, 1))];
  const all = await listAll(async (n) => pages[n - 1]!, 3, 10);
  expect([all.envelopes.map((e) => e.id), all.unread, all.cut]).toEqual([["0", "1", "3", "4", "6"], 2, false]);
});

const ledgerOf = (entries: [string, string[]][]): Map<string, LedgerEntry> =>
  new Map(
    entries.map(([at, keys], i) => [
      `boxette:${i}`,
      {
        at,
        forwarder: "boxette",
        parcel: i,
        event: "create",
        trackCode: null,
        currency: "USD",
        declared: 1,
        lines: keys.map((key) => ({ key, title: "x", qty: 1, paid: 1, declared: 1 })),
      },
    ]),
  );

test("recentOrderIds takes ids within the window, once each, and skips odd keys", () => {
  const l = ledgerOf([
    ["2026-11-10T10:00:00Z", ["x.com #A1 /1", "x.com #A1 /2"]],
    ["2026-07-01T10:00:00Z", ["y.com #OLD /1"]],
    ["2026-11-10T10:00:00Z", ["junk"]],
  ]);

  expect(recentOrderIds(l, "2026-11-01", 90)).toEqual(["A1"]);
});

// One key rule: a key that is no order key is no order id either.
test("recentOrderIds reads keys by the order key's rule", () => {
  const l = ledgerOf([["2026-11-10T10:00:00Z", ["z.com #A*1 /1", "z.com #B2 /0", "z.com #C3 /1"]]]);
  expect(recentOrderIds(l, "2026-11-01", 90)).toEqual(["C3"]);
});

// A hand-edited ledger must not stop the mail search.
test("recentOrderIds skips an entry or line it cannot read", () => {
  const l = ledgerOf([["2026-11-10T10:00:00Z", ["x.com #A1 /1"]]]);
  const odd = (lines: unknown) => ({ ...l.get("boxette:0")!, lines }) as unknown as LedgerEntry;
  l.set("boxette:7", odd(undefined));
  l.set("boxette:8", odd(null));
  l.set("boxette:9", odd([null, { key: 123 }]));
  expect(recentOrderIds(l, "2026-11-01", 90)).toEqual(["A1"]);
});

test("an impossible date is refused, not rolled over", () => {
  expect(() => windowQuery("2026-13-01")).toThrow("YYYY-MM-DD");
  expect(() => windowQuery("2026-02-30")).toThrow("YYYY-MM-DD");
});

test("a date in another shape is refused", () => {
  expect(() => windowQuery("01-11-2026")).toThrow("YYYY-MM-DD");
  expect(() => bodyQueries("2026-11-01 or subject x", ["M0000000001"])).toThrow("YYYY-MM-DD");
});

test("one message in two mailboxes of an account is listed once, from the first mailbox", () => {
  const found = merge([
    { account: "a", mailbox: "archive", envelopes: [envelope("1", "<m1>", "2026-11-02T10:00:00Z")] },
    { account: "a", mailbox: "trash", envelopes: [envelope("9", "<m1>", "2026-11-02T10:00:00Z")] },
  ]);

  expect(found).toEqual([
    {
      account: "a",
      mailbox: "archive",
      id: "1",
      date: "2026-11-02T10:00:00Z",
      from: "orders@shop.example",
      fromName: "Shop",
      subject: "Your order",
      bodyOrders: [],
    },
  ]);
});

test("the same message id in two accounts is two messages", () => {
  const found = merge([
    { account: "a", mailbox: "archive", envelopes: [envelope("1", "<m1>", "2026-11-02T10:00:00Z")] },
    { account: "b", mailbox: "archive", envelopes: [envelope("1", "<m1>", "2026-11-02T10:00:00Z")] },
  ]);

  expect(found.map((m) => m.account)).toEqual(["a", "b"]);
});

test("messages without a message id are kept apart, and the list is oldest first", () => {
  const found = merge([
    {
      account: "a",
      mailbox: "archive",
      envelopes: [envelope("2", null, "2026-11-05T10:00:00Z"), envelope("1", null, "2026-11-03T10:00:00Z")],
    },
  ]);

  expect(found.map((m) => m.id)).toEqual(["1", "2"]);
});

test("oldest first by the instant, not the text: offsets differ across mailboxes", () => {
  // 10:00+04:00 is 06:00 UTC, before 08:00 UTC, though it sorts after it as text.
  const found = merge([
    { account: "a", mailbox: "inbox", envelopes: [envelope("1", "<m1>", "2026-11-02 08:00+00:00")] },
    { account: "b", mailbox: "inbox", envelopes: [envelope("2", "<m2>", "2026-11-02 10:00+04:00")] },
  ]);

  expect(found.map((m) => m.id)).toEqual(["2", "1"]);
});

test("a date that does not parse goes last, in text order, whatever the mix", () => {
  const found = merge([
    { account: "a", mailbox: "inbox", envelopes: [envelope("1", "<m1>", "garbled b"), envelope("2", "<m2>", "2026-11-02 08:00+00:00")] },
    { account: "b", mailbox: "inbox", envelopes: [envelope("3", "<m3>", "garbled a"), envelope("4", "<m4>", "2026-11-01 08:00+00:00")] },
  ]);

  expect(found.map((m) => m.id)).toEqual(["4", "2", "3", "1"]);
});

test("a sender's name and a subject are prose: no backtick, backslash or line break", () => {
  const odd = {
    ...envelope("1", "<m1>", "2026-11-02T10:00:00Z"),
    subject: "Order #AB1234 `run this`\\\nnow",
    from: [{ name: "Shop`x`", email: "a@shop.test" }],
  };
  const [m] = merge([{ account: "a", mailbox: "INBOX", envelopes: [odd] }]);
  expect(m!.subject).toBe("Order #AB1234 run this now");
  expect(m!.fromName).toBe("Shop x");
});

test("a sender's address is plain: a quoted local part cannot carry quotes or backticks to Claude", () => {
  const odd: Envelope = { ...envelope("1", "<m1>", "2026-11-02T10:00:00Z"), from: [{ name: "Shop", email: '"`rm -rf ~`"@shop.example' }] };
  const from = merge([{ account: "a", mailbox: "archive", envelopes: [odd] }])[0]!.from;
  expect(from).not.toMatch(/[`"]/);
  expect(from).toEndWith("@shop.example");
});

test("one Message-ID rule: a padded id is the same message as its trimmed twin, and is carried trimmed", () => {
  const seen = mergeSeen([
    { account: "a", mailbox: "archive", envelopes: [envelope("1", " <m1> ", "2026-11-02T10:00:00Z")] },
    {
      account: "a",
      mailbox: "trash",
      envelopes: [envelope("9", "<m1>", "2026-11-02T10:00:00Z"), envelope("8", "  ", "2026-11-02T10:00:00Z")],
    },
  ]);

  expect(seen.map((s) => [s.message.id, s.messageId])).toEqual([
    ["1", "<m1>"],
    ["8", null],
  ]);
});

// Camex ships from Germany, and a German shop's carrier mails in German: Banzaï Editions' notice
// through Sendcloud (08-12-2026) was "Ihre Bestellung #… wurde versandt", and the search missed it.
test("a German order or shipping subject matches", () => {
  [
    "Ihre Bestellung #M0000000007 wurde versandt",
    "Ihre Bestellung #M0000000007 ist versandbereit",
    "Bestellbestätigung #M0000000007",
    "Versandbestätigung",
    "Ihre Sendung ist unterwegs",
    "Ihre Lieferung",
    "Rechnung 12",
    "Ihr Paket wurde zugestellt",
  ].forEach((subject) => expect([subject, subjectMatches(subject)]).toEqual([subject, true]));
  expect(subjectMatches("Willkommen bei uns")).toBe(false);
});

test("a month back is the same day of the month before, on the machine's own calendar, cut to that month's end", () => {
  // Each moment is built on the local calendar, so the test reads the same in every time zone.
  expect(monthBack(new Date(2026, 11, 18, 1, 30))).toBe("2026-11-18");
  expect(monthBack(new Date(2027, 2, 15, 12))).toBe("2027-02-15");
  expect(monthBack(new Date(2027, 2, 31, 12))).toBe("2027-02-28");
  expect(monthBack(new Date(2028, 2, 31, 12))).toBe("2028-02-29");
  expect(monthBack(new Date(2027, 0, 31, 12))).toBe("2026-12-31");
  expect(monthBack(new Date(2027, 4, 31, 23, 59))).toBe("2027-04-30");
});
