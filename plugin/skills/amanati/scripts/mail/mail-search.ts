// mail-search.ts — what the mail search asks for and how its listings become one list: the subject
// stems, the two queries, a listing read to its end, and one message per Message-ID. Pure: mail.ts
// does the reading.

import { DAY_MS, ISO_DAY_LENGTH, isIsoDay } from "../core/calendar.ts";
import { ParcelError } from "../core/errors.ts";
import { SUBJECT_MAX, senderHost, type Found } from "./mail-orders.ts";
import { HOSTNAME, isMailRelay, relayNames } from "../core/shop.ts";
import { plain, prose } from "../core/plain.ts";

// A message with its Message-ID, trimmed, null when it has none: the id is the cache key and is
// never printed or stored in state.
export type Seen = { message: Found; messageId: string | null };

const NAME_MAX = 120;
const ADDRESS_MAX = 254; // RFC 5321's longest address

// Stems an order or shipping mail's subject holds, matched here as substrings in any case
// ("ship" finds "Shipped: …" and "shipment"). No server is asked to match a subject: Gmail's IMAP
// search matches whole words and others substrings (seen 20-11-2026), so one query gave different
// mail per server. MoMA's second shipping notice (17-11-2026) was subjected "Good Design Is On Its Way",
// Moonrise Crystals' (27-11-2026) "Your Crystals Are In The Mail!". German too, since Camex ships
// from Germany: Banzaï Editions' carrier (08-12-2026) wrote "Ihre Bestellung #… wurde versandt".
export const SUBJECT_TERMS = [
  "order",
  "ship",
  "dispatch",
  "despatch",
  "deliver",
  "tracking",
  "receipt",
  "invoice",
  "purchase",
  "on its way",
  "on the way",
  "on their way",
  "in the mail",
  "bestell",
  "versand",
  "versendet",
  "sendung",
  "lieferung",
  "rechnung",
  "zugestellt",
];
// Shipping mail follows an order within weeks; older ledger entries add no body term, which keeps
// the IMAP command short as the ledger grows.
export const ORDER_MAIL_WINDOW_DAYS = 90;

// How far back status --all searches mail, and only a search this long is stored for status: to
// the same day of the month before, by the machine's own calendar, as the skill writes `--since <a
// month ago>` (28 days back in March), cut to that month's end (31 Mar → 28 Feb).
export function monthBack(at: Date): string {
  const lastDay = new Date(at.getFullYear(), at.getMonth(), 0).getDate();
  const back = new Date(at.getFullYear(), at.getMonth() - 1, Math.min(at.getDate(), lastDay));
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${back.getFullYear()}-${two(back.getMonth() + 1)}-${two(back.getDate())}`;
}

// What a subject says once the parcel has left the shop. Read on an order's newest mail, it tells
// an order to file from one still waiting on its shop (unfiledItem). English and German, and a
// list, as the search's stems are (mail-search.ts); "Shipping soon", "Delivery estimate update"
// (both seen 26-11-2026) and "versandbereit" (08-12-2026) say it has not.
export const SHIPPED_TERMS = [
  "shipped",
  "dispatched",
  "despatched",
  "delivered",
  "out for delivery",
  "shipment",
  "tracking",
  "shipping confirmation",
  "on its way",
  "on the way",
  "on their way",
  "in the mail",
  "versandt",
  "versendet",
  "zugestellt",
  "unterwegs",
];
export const saysShipped = (subject: string): boolean => SHIPPED_TERMS.some((term) => subject.toLowerCase().includes(term));

// Never escaped by guess: an id holding either is left out of the body search.
const UNQUOTABLE = /["\\]/;
// A body search is a substring search: a short id ("#1042", a small Shopify shop's) would match
// prices, ZIP codes and tracking numbers.
const MIN_BODY_ID_LENGTH = 6;
export const PAGE_SIZE = 500;
// A month of one folder is a page or two; a listing still full here is a server that does not page.
export const MAX_PAGES = 20;

export type Envelope = {
  id: string;
  messageId: string | null;
  subject: string | null;
  date: string;
  from: { name: string | null; email: string }[];
};

export function checkSince(since: string): void {
  if (!isIsoDay(since)) {
    throw new ParcelError(`--since wants YYYY-MM-DD, got "${since}"`);
  }
}

export function daysBefore(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, ISO_DAY_LENGTH);
}

// A shop `find`'s stems miss is searched by its sender: part of the address or the name, in any
// case. A shop's host also finds its mail through a relay, by the name the order matcher reads.
export function senderMatches(envelope: Envelope, part: string): boolean {
  const sender = envelope.from[0];
  const wanted = part.trim().toLowerCase();
  if (sender === undefined) {
    return false;
  }

  const relayed = HOSTNAME.test(wanted) && isMailRelay(senderHost(sender.email)) && relayNames(sender.name ?? "", wanted);
  return relayed || [sender.email, sender.name ?? ""].some((field) => field.toLowerCase().includes(wanted));
}

export function subjectMatches(subject: string | null): boolean {
  const lower = (subject ?? "").toLowerCase();
  return SUBJECT_TERMS.some((term) => lower.includes(term));
}

// Every message of the window, in himalaya 3's query language (pimdir SEARCH §8): `date:D..` is an
// open range that includes D. A query in himalaya 2's form (`after D`) is read there as two words
// to find and matches nothing, exit 0 (seen 27-11-2026).
export function windowQuery(since: string): string {
  checkSince(since);
  return `date:${since}..`;
}

// A body naming an order already filed: a follow-up on a known order is found whatever its subject
// says. An id is one token, which a word-matching server and a substring-matching one find alike.
// Terms side by side are all required; `and` is no operator there, only a word. null when no id
// is left to ask for.
export function bodyQuery(since: string, orderIds: string[]): string | null {
  const bodies = orderIds.filter((id) => id.length >= MIN_BODY_ID_LENGTH && !UNQUOTABLE.test(id)).map((id) => `body:"${id}"`);
  return bodies.length ? `${windowQuery(since)} (${bodies.join(" or ")})` : null;
}

// A listing read to its end, newest first: a page shorter than `pageSize` is the last. Mail that
// arrives meanwhile moves a row onto the next page, where merge() drops the repeat. `cut`: still
// full at page `maxPages`.
export async function listAll(
  page: (n: number) => Promise<Envelope[]>,
  pageSize = PAGE_SIZE,
  maxPages = MAX_PAGES,
): Promise<{ envelopes: Envelope[]; cut: boolean }> {
  const envelopes: Envelope[] = [];

  for (let n = 1; n <= maxPages; n++) {
    const got = await page(n);
    envelopes.push(...got);

    if (got.length < pageSize) {
      return { envelopes, cut: false };
    }
  }

  return { envelopes, cut: true };
}

type SearchBatch = { account: string; mailbox: string; envelopes: Envelope[] };

// A message filed in two mailboxes of one account (Gmail's All Mail and a label) is one message:
// the first mailbox listed for the account wins.
export function merge(batches: SearchBatch[]): Seen[] {
  const keys = new Set<string>();
  const found: Seen[] = [];

  for (const { account, mailbox, envelopes } of batches) {
    for (const envelope of envelopes) {
      const messageId = envelope.messageId?.trim() || null;
      const key = `${account}\n${messageId ?? `${mailbox}\n${envelope.id}`}`;

      if (keys.has(key)) {
        continue;
      }

      keys.add(key);
      found.push({
        message: {
          account,
          mailbox,
          id: envelope.id,
          date: envelope.date,
          from: plain(envelope.from[0]?.email ?? "", ADDRESS_MAX),
          // What a mail says reaches Claude: one line, nothing that could pass for a command.
          fromName: prose(envelope.from[0]?.name ?? "", NAME_MAX),
          subject: prose(envelope.subject ?? "", SUBJECT_MAX),
          bodyOrders: [],
        },
        messageId,
      });
    }
  }

  // By the instant: mailboxes print their own offsets, so the text order can be wrong. A date that
  // does not parse goes last, in text order.
  const instant = (s: Seen): number => Date.parse(s.message.date);
  const order = (s: Seen): number => (Number.isNaN(instant(s)) ? Infinity : instant(s));
  return found.sort((a, b) => (order(a) === order(b) ? a.message.date.localeCompare(b.message.date) : order(a) - order(b)));
}
