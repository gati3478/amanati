// mail-words.ts — what a mail's subject says, by lists of words: that it is about an order, and that
// the order has shipped. Pure.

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

export function subjectMatches(subject: string | null): boolean {
  const lower = (subject ?? "").toLowerCase();
  return SUBJECT_TERMS.some((term) => lower.includes(term));
}

// What a subject says once the parcel has left the shop. Read on an order's newest mail, it tells
// an order to file from one still waiting on its shop (unfiledItem). English and German, and a
// list, as the stems above are; "Shipping soon", "Delivery estimate update"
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
  "order will be with you shortly",
  "versandt",
  "versendet",
  "zugestellt",
  "unterwegs",
];
export const saysShipped = (subject: string): boolean => SHIPPED_TERMS.some((term) => subject.toLowerCase().includes(term));
