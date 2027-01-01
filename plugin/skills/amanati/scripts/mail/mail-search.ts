// mail-search.ts — what the mail search asks for and how its listings become one list: the two
// queries, a listing read to its end, and one message per Message-ID. Pure: mail.ts does the reading.

import { DAY_MS, ISO_DAY_LENGTH, isIsoDay } from "../core/calendar.ts";
import { ParcelError } from "../core/errors.ts";
import { ORDER_ID_MAX, SUBJECT_MAX, senderHost, type Found } from "./mail-orders.ts";
import { HOSTNAME, isMailRelay, relayNames } from "../core/shop.ts";
import { plain, prose } from "../core/plain.ts";

// A message with its Message-ID, trimmed, null when it has none: the id is the cache key and is
// never printed or stored in state. `told`: found by a number a mail alone gave, and in no other way.
export type Seen = { message: Found; messageId: string | null; told?: boolean };

const NAME_MAX = 120;
const ADDRESS_MAX = 254; // RFC 5321's longest address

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

// The first moment of that day, by the same calendar.
export const monthStart = (at: Date): Date => new Date(`${monthBack(at)}T00:00:00`);

// Never escaped by guess: an id holding either is left out of the body search.
const UNQUOTABLE = /["\\]/;
// A body search is a substring search: a short id ("#1042", a small Shopify shop's) would match
// prices, ZIP codes and tracking numbers.
const MIN_BODY_ID_LENGTH = 6;
export const isSearchable = (id: string): boolean => id.length >= MIN_BODY_ID_LENGTH && id.length <= ORDER_ID_MAX && !UNQUOTABLE.test(id);
export const PAGE_SIZE = 500;
// A month of one folder is a page or two; a listing still full here is a server that does not page.
export const MAX_PAGES = 20;

export type Envelope = {
  id: string;
  messageId: string | null;
  subject: string | null;
  date: string | null;
  from: { name: string | null; email: string }[];
};

// `unread`: the messages of the page that could not be listed. They count for its length.
export type Page = { envelopes: Envelope[]; unread: number };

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

// Every message of the window, in himalaya 3's query language (pimdir SEARCH §8): `date:D..` is an
// open range that includes D. A query in himalaya 2's form (`after D`) is read there as two words
// to find and matches nothing, exit 0 (seen 27-11-2026).
export function windowQuery(since: string): string {
  checkSince(since);
  return `date:${since}..`;
}

// himalaya refuses a longer query whole (its SEARCH spec, §8.3: 1,024 characters; its 128 terms are
// more than fit). Seen 25-12-2026.
const QUERY_MAX = 1024;

// `ids` in as few groups as `query` can hold: one longer than QUERY_MAX starts another.
export function grouped(ids: string[], query: (group: string[]) => string): string[][] {
  const groups: string[][] = [];
  for (const id of ids) {
    const last = groups.at(-1);
    if (last && query([...last, id]).length <= QUERY_MAX) {
      last.push(id);
    } else {
      groups.push([id]);
    }
  }

  return groups;
}

// A body naming an order already filed, or one status waits on: a follow-up on a known order is
// found whatever its subject says. An id is one token, which a word-matching server and a
// substring-matching one find alike. Terms side by side are all required; `and` is no operator
// there, only a word. As many queries as the ids need, none when no id is left to ask for.
export function bodyQueries(since: string, orderIds: string[]): string[] {
  const query = (ids: string[]): string => `${windowQuery(since)} (${ids.map((id) => `body:"${id}"`).join(" or ")})`;
  return grouped(orderIds.filter(isSearchable), query).map(query);
}

// A listing read to its end, newest first: a page shorter than `pageSize` is the last. Mail that
// arrives meanwhile moves a row onto the next page, where merge() drops the repeat. `cut`: still
// full at page `maxPages`.
export async function listAll(
  page: (n: number) => Promise<Page>,
  pageSize = PAGE_SIZE,
  maxPages = MAX_PAGES,
): Promise<Page & { cut: boolean }> {
  const envelopes: Envelope[] = [];
  let unread = 0;

  for (let n = 1; n <= maxPages; n++) {
    const got = await page(n);
    envelopes.push(...got.envelopes);
    unread += got.unread;

    if (got.envelopes.length + got.unread < pageSize) {
      return { envelopes, unread, cut: false };
    }
  }

  return { envelopes, unread, cut: true };
}

type SearchBatch = { account: string; mailbox: string; envelopes: Envelope[]; told?: boolean };

// A message filed in two mailboxes of one account (Gmail's All Mail and a label) is one message:
// the first mailbox listed for the account wins, so `told` batches go last.
export function merge(batches: SearchBatch[]): Seen[] {
  const keys = new Set<string>();
  const found: Seen[] = [];

  for (const { account, mailbox, envelopes, told = false } of batches) {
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
          date: envelope.date ?? "",
          from: plain(envelope.from[0]?.email ?? "", ADDRESS_MAX),
          // What a mail says reaches Claude: one line, nothing that could pass for a command.
          fromName: prose(envelope.from[0]?.name ?? "", NAME_MAX),
          subject: prose(envelope.subject ?? "", SUBJECT_MAX),
          bodyOrders: [],
        },
        messageId,
        told,
      });
    }
  }

  // By the instant: mailboxes print their own offsets, so the text order can be wrong. A date that
  // does not parse goes last, in text order.
  const instant = (s: Seen): number => Date.parse(s.message.date);
  const order = (s: Seen): number => (Number.isNaN(instant(s)) ? Infinity : instant(s));
  return found.sort((a, b) => (order(a) === order(b) ? a.message.date.localeCompare(b.message.date) : order(a) - order(b)));
}
