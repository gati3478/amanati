// mail-orders.ts — which orders an order or shipping mail names, and which of them a parcel already
// holds: what `mail.ts find` marks and folds, and the unfiled orders `status` raises. Pure.

import type { Dismissal, LedgerEntry } from "../ledger/ledger-format.ts";
import { parseKey } from "../core/order.ts";
import { AMAZON_BRAND, HOSTNAME, hasWordRun, isMailRelay, isUnder, MIN_BRAND, relayNames, shopBrand } from "../core/shop.ts";
import { plain } from "../core/plain.ts";
import { saysShipped, subjectMatches } from "./mail-words.ts";

// An order whose mail names it, not in the ledger and not dismissed.
// `from`, `fromName` and `subject` as `mail.ts find` read them, so a later status reads the mail
// the same way. `name`: what the user calls it (`ledger.ts wait … --name`), which no mail says.
export type UnfiledOrder = {
  order: string;
  from: string;
  fromName: string;
  subject: string;
  date: string;
  account: string;
  name?: string;
};

// `from` the address, `fromName` the display name ("MoMA Design Store"), "" when there is none.
// `bodyOrders`: the ids its body names, read only when the subject names none and the sender is not
// the user; [] otherwise.
export type Found = {
  account: string;
  mailbox: string;
  id: string;
  date: string;
  from: string;
  fromName: string;
  subject: string;
  bodyOrders: string[];
};
// `settled`: every order it names is filed or dismissed, so `find` folds it.
export type Marked = Found & { orders: string[]; filed: number[]; settled: boolean };

// Amazon's "111-1234567-1234567", or an id after "#" with a digit in it and four characters or more:
// "#M0000000001", "#MPR-0000001"; not "#12" ("issue #12").
const AMAZON_ORDER = /\b\d{3}-\d{7}-\d{7}\b/g;
export const AMAZON_ID = /^\d{3}-\d{7}-\d{7}$/;
const HASH_ORDER = /#([A-Z0-9][A-Z0-9-]{3,})\b/gi;
const HAS_DIGIT = /\d/;

export function orderIdsIn(subject: string): string[] {
  const ids = [...subject.matchAll(AMAZON_ORDER)].map((m) => m[0]);
  for (const m of subject.matchAll(HASH_ORDER)) {
    if (HAS_DIGIT.test(m[1]!) && !ids.includes(m[1]!)) {
      ids.push(m[1]!);
    }
  }

  return ids;
}

// A body is prose, so an id there must be told from a word. Uppercase letters, digits and hyphens
// only, also after a label: "order #abc12" and "order 11th" name nothing. The label is read in any
// case, the id is not, so each match is taken loosely and judged by the id's own case. An id past
// ORDER_ID_MAX is a run of something else, not a long id to cut short.
export const ORDER_ID_MAX = 40;
// Bump when the reader's output can change for the same mail: mail-ids.ts discards ids cached by
// another version.
export const READER_VERSION = 6;
const BODY_RUN = "[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?";
// Spaces and tabs; a line ends a phrase (eml.ts's emailText ends one at each block of markup).
const GAP = "[ \\t]*";
// A label or a # before the id: "Order Number: M0000000001", "ORDER ID MQ5T0000AA", "Order #35001",
// "Order: #35001", "Order #: 35001", "your order (#35001) was shipped", "Ihre Bestellung #35001".
// One line break may part them, as cells of a table do: after the label ("Order Number" |
// "M0000000001") or the # ("Order #" | "4000000001"); before the # only under a line that is the
// label alone ("Order" | "#35001"), never a sentence ending in "order" ("…your next order" |
// "#WINTER2026").
const LABEL = `order[ \\t]+(?:number|no|id)\\b\\.?${GAP}(?::${GAP})?(?:#${GAP})?(?:\\n${GAP})?`;
const HASH = `(?:order|bestellung)${GAP}(?:[:(]${GAP})?#${GAP}(?::${GAP})?(?:\\n${GAP})?`;
const HASH_BELOW = `(?<![^\\n])${GAP}order${GAP}(?::${GAP})?\\n${GAP}#${GAP}(?::${GAP})?`;
const LABELLED_ORDER = new RegExp(`(?:\\b(?:${LABEL}|${HASH})|${HASH_BELOW})(${BODY_RUN})`, "gi");
// "(order 05001)", "Order: 35001": no label, so the id is on the same line and stricter. "order"
// is no anchor as a word's tail ("pre-order", "reorder", "mail-order") or a verb ("Call to order").
const BARE_ORDER = new RegExp(`(?<!\\bto\\s+)(?<![\\w-])order(?:${GAP}:|[ \\t])${GAP}(${BODY_RUN})`, "gi");
const MIN_LABELLED_ID = 4;
const UPPERCASE_ID = /^[A-Z0-9-]+$/;
// Three groups or more of up to four digits is a date or a phone number, also after a label, as in
// a label whose own cell is empty ("Order ID" | "" | "18-11-2026"). Amazon's are matched on their own.
const DATE_OR_PHONE = /^(?:\d{1,4}-){2,}\d{1,4}$/;
// A bare id is one letter at most, then 5 to 15 digits: "05001", "M0000000001". Real bare ids seen
// are digits or one letter and digits; a longer letter prefix is what coupons and SKUs look like
// ("BF20261", "SKU12345"). A labelled id may have more. Nor is it a UPS or USPS tracking number
// ("1Z…", 20 digits or more), or a date, phone number or ZIP+4: the run takes in their hyphens.
// Uniqlo's is 19 digits, a hyphen and 7 more, bare in all its mail but the first.
const BARE_ID = /^(?:[A-Z]?\d{5,15}|\d{19}-\d{7})$/;
// An id followed by ".00", ",999" or "/11" is a price, a grouped number or a date.
const NUMBER_TAIL = /^[.,/]\d/;
const TAIL_LENGTH = 2;
// A bare id ends the line or a word, punctuation and closing quotes after it allowed: "05001).",
// "05001?", "05001”"; not "15000%", "12345€" or "12999.00". Sticky: tested at the id's end.
const BARE_END = /[.,;:?!)\]"'”’»]*(?:\s|$)/y;

// The ids a mail body names, in the order it names them. An Amazon id counts from any sender; an
// Amazon sender's mail yields only those, as its other numbers are not orders of a shop.
export function orderIdsInBody(text: string, senderHost: string): string[] {
  // `end`: where the id ends in the text.
  const named = (re: RegExp, isId: (id: string, end: number) => boolean): { at: number; id: string }[] =>
    [...text.matchAll(re)]
      .filter((m) => m[1]!.length <= ORDER_ID_MAX && isId(m[1]!, m.index + m[0].length))
      .map((m) => ({ at: m.index, id: m[1]! }));
  const bareEnd = (end: number): boolean => {
    BARE_END.lastIndex = end;
    return BARE_END.test(text);
  };
  const found = [
    ...[...text.matchAll(AMAZON_ORDER)].map((m) => ({ at: m.index, id: m[0] })),
    ...named(
      LABELLED_ORDER,
      (id, end) =>
        id.length >= MIN_LABELLED_ID &&
        HAS_DIGIT.test(id) &&
        UPPERCASE_ID.test(id) &&
        !DATE_OR_PHONE.test(id) &&
        !NUMBER_TAIL.test(text.slice(end, end + TAIL_LENGTH)),
    ),
    ...named(BARE_ORDER, (id, end) => BARE_ID.test(id) && bareEnd(end)),
  ];

  const ids = found.sort((a, b) => a.at - b.at).map((f) => f.id);
  const wanted = shopBrand(senderHost) === AMAZON_BRAND ? ids.filter((id) => AMAZON_ID.test(id)) : ids;

  return [...new Set(wanted)];
}

// What a mail says is data that reaches Claude's reading of status: a sender becomes a plain
// hostname or "unknown-sender", and a subject loses quotes, backticks and control characters and
// is capped, so neither can pass for a command or an instruction.
export const SUBJECT_MAX = 300;

export const senderHost = (from: string): string => {
  const host = from.split("@")[1]?.trim().toLowerCase() ?? "";
  return HOSTNAME.test(host) ? host : "unknown-sender";
};

const plainSubject = (subject: string): string => plain(subject, SUBJECT_MAX);

// Shops reuse short ids ("#1001"), so an id is an order of a shop only when the mail names that
// shop: its brand as whole words of the sender's address or name, or of the subject, alone or run
// together ("Brand Name" names brandname.com; "Pineapple Store" does not name apple.com). A brand
// too short to tell from a word ("hm") counts only as the sender's own. Amazon's ids are unique.
// Through a relay, the display name may also be the brand's start: "ZEB" names zebtec.com.
const NOT_WORD = /[^\p{L}\p{N}]/gu;

function namesShop(f: Found, host: string, id: string): boolean {
  if (AMAZON_ID.test(id)) {
    return true;
  }

  const brand = shopBrand(host).toLowerCase().replace(NOT_WORD, "");
  if (brand.length < MIN_BRAND) {
    return shopBrand(senderHost(f.from)) === brand;
  }

  const relayed = isMailRelay(senderHost(f.from)) && relayNames(f.fromName, host);
  return relayed || hasWordRun(`${f.from} ${f.fromName} ${f.subject}`, brand);
}

// What two mails of one order say together: the newer, unless it holds no word of an order or its
// shipping (a survey, found by the order's number) and the older said it shipped. Of a mail with no
// day and another, `b` is the newer: a search lists such a mail last. An order added by hand (no
// account) has no mail, so it is the older of any two.
export function lastWord(a: UnfiledOrder, b: UnfiledOrder): UnfiledOrder {
  const [older, newer] = b.account === "" || Date.parse(b.date) < Date.parse(a.date) ? [b, a] : [a, b];
  return saysShipped(older.subject) && !subjectMatches(newer.subject) ? older : newer;
}

// The orders a message names: its subject's, else its body's.
export function ordersOf(f: Found): string[] {
  const inSubject = orderIdsIn(f.subject);
  return inSubject.length ? inSubject : f.bodyOrders;
}

// An order mail names a few orders; one naming thousands is junk, and each would wait until dismissed.
const UNFILED_PER_MAIL = 20;

// Each message with its orders and the parcels filed for them; and the orders no parcel holds and
// no dismissal (of the order or its sender) silences, once for each host that mailed about it.
export function markFound(
  found: Found[],
  ledger: Map<string, LedgerEntry>,
  dismissed: Dismissal[],
): { messages: Marked[]; unfiled: UnfiledOrder[] } {
  const filedAs = new Map<string, { host: string; parcel: number }[]>();
  for (const e of ledger.values()) {
    for (const l of e.lines) {
      const k = parseKey(l.key);
      if (k) {
        filedAs.set(k.orderId, [...(filedAs.get(k.orderId) ?? []), { host: k.host, parcel: e.parcel }]);
      }
    }
  }

  const silences = dismissed.flatMap((d) => {
    const [host, id] = "order" in d ? d.order.split(" #") : [];
    return host && id ? [{ host, id }] : [];
  });
  // A dismissed sender is its host and every subdomain: status names a sender by its site.
  const silencedHosts = dismissed.flatMap((d) => ("shop" in d ? [d.shop] : []));
  const fromSilenced = (host: string): boolean => silencedHosts.some((s) => isUnder(host, s));
  const parcelsFor = (f: Found, id: string): number[] =>
    (filedAs.get(id) ?? []).filter((x) => namesShop(f, x.host, id)).map((x) => x.parcel);
  const isSilenced = (f: Found, id: string): boolean =>
    silences.some((s) => s.id === id && (s.host === senderHost(f.from) || namesShop(f, s.host, id)));

  const hosts = found.map((f) => senderHost(f.from));
  const messages = found.map((f, i): Marked => {
    const orders = ordersOf(f);
    const settled = fromSilenced(hosts[i]!) || (orders.length > 0 && orders.every((o) => parcelsFor(f, o).length > 0 || isSilenced(f, o)));
    return { ...f, orders, filed: [...new Set(orders.flatMap((o) => parcelsFor(f, o)))], settled };
  });

  const unfiled = new Map<string, UnfiledOrder>();
  for (const [i, m] of messages.entries()) {
    const host = hosts[i]!;
    if (fromSilenced(host)) {
      continue;
    }

    for (const o of m.orders.filter((x) => !parcelsFor(m, x).length && !isSilenced(m, x)).slice(0, UNFILED_PER_MAIL)) {
      const order = `${host} #${o}`;
      const before = unfiled.get(order);
      const said = { order, from: m.from, fromName: m.fromName, subject: plainSubject(m.subject), date: m.date, account: m.account };
      unfiled.set(order, before ? lastWord(before, said) : said);
    }
  }

  return { messages, unfiled: [...unfiled.values()] };
}

const orderId = (u: UnfiledOrder): string => u.order.split(" #")[1]!;

// A stored unfiled order, read again later as `find` read it.
const mailOf = (u: UnfiledOrder): Found => ({
  account: u.account,
  mailbox: "",
  id: "",
  date: u.date,
  from: u.from,
  fromName: u.fromName,
  subject: `${u.subject} #${orderId(u)}`,
  bodyOrders: [],
});

// Still unfiled, unless the ledger now holds it for the shop the mail named, or a dismissal now names it.
export const stillUnfiled =
  (ledger: Map<string, LedgerEntry>, dismissed: Dismissal[]) =>
  (u: UnfiledOrder): boolean =>
    markFound([mailOf(u)], ledger, dismissed).unfiled.some((x) => x.order === u.order);

// Whether a stored order is the one at `host` under `id`, by the rule that says it is filed there:
// a shop's mail may come from another of its sites (uniqlo.eu for uniqlo.com).
export const isOrderAt = (u: UnfiledOrder, host: string, id: string): boolean => orderId(u) === id && namesShop(mailOf(u), host, id);
