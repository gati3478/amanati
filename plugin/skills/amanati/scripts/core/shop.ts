// shop.ts — which shop an order or a mail is from: any of its hosts reduced to its site, its name as
// a forwarder's free text gives it, and the hosts that mail for many shops. Pure.

// "https://www.Amazon.com/gp/x" and "amazon.com/" are one store: amazon.com.
export function shopHost(raw: string | null | undefined): string {
  const s = (raw ?? "").trim().toLowerCase();
  if (!s) {
    return "";
  }

  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`).hostname.replace(/^www\./, "");
  } catch {
    return s.replace(/\/+$/, "");
  }
}

// Hosts that send mail for many shops: an order under one names no shop, so a key or a dismissal
// under it would stand for all of them.
const MAIL_RELAYS = ["shopifyemail.com", "squarespace.info", "getpurpledot.com", "sendcloud.com", "shipstation.com"];

// A plain lowercase hostname with at least one dot: what a sender or a dismissed shop is held as.
export const HOSTNAME = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;

// Whether `host` is `site` or a subdomain of it: mail.shop.com is under shop.com, pineshop.com is not.
export const isUnder = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

export const isMailRelay = (host: string): boolean => MAIL_RELAYS.some((r) => isUnder(host, r));

// Whether some run of the text's whole words, joined, is `run`: "Bear Threads Drop" holds
// "bearthreads", "Brand Name" names brandname.com; "Pink Hoodie" does not hold "ink".
const WORD = /[\p{L}\p{N}]+/gu;

// Lowercase with accents dropped: a shop named "Banzaï" keeps its site at banzai-editions.com.
export const folded = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function hasWordRun(text: string, run: string): boolean {
  const words = folded(text).match(WORD) ?? [];
  return words.some((_, start) => {
    let joined = "";
    for (const w of words.slice(start)) {
      joined += w;
      if (joined.length >= run.length) {
        return joined === run;
      }
    }

    return false;
  });
}

// A brand shorter than this is too short to tell from a word ("hm").
export const MIN_BRAND = 3;

// The display name's leading words, joined, one more word at a time: "ZEB Store" → "zeb", "zebstore".
// A lone filler word is no run: "The Ordinary" does not start thebookshop.com.
const FILLER = new Set(["the", "shop", "store", "official"]);

function leadingRuns(name: string): string[] {
  const words = folded(name).match(WORD) ?? [];
  return words.map((_, n) => words.slice(0, n + 1).join("")).filter((run, n) => n > 0 || !FILLER.has(run));
}

// Whether a relayed mail's display name names the shop at `host`: its brand as whole words, alone
// or run together, or the brand's start ("ZEB" names zebtec.com).
export function relayNames(fromName: string, host: string): boolean {
  const brand = shopBrand(host)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
  return (
    brand.length >= MIN_BRAND &&
    (leadingRuns(fromName).some((r) => r.length >= MIN_BRAND && brand.startsWith(r)) || hasWordRun(fromName, brand))
  );
}

// Platforms whose subdomain is the shop: small-press.myshopify.com is "small-press".
const STORE_PLATFORMS = ["myshopify.com"];

// Second-level labels under a country code ("amazon.co.uk"): the shop's name sits one label higher.
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "gov"]);

// A host many shops sit under, which names none of them: a store platform, or a bare suffix ("co.uk").
export function isSharedByShops(host: string): boolean {
  const labels = host.split(".");
  return STORE_PLATFORMS.includes(host) || (labels.length === 2 && SECOND_LEVEL.has(labels[0]!));
}

// Amazon's brand, whichever of its hosts: its ids are unique across its stores and senders.
export const AMAZON_BRAND = "amazon";

// The shop's name as a forwarder's free text may give it: "amazon" for amazon.com, www.amazon.co.uk
// and "Amazon"; "moma" for store.moma.org. Text with spaces stays as it is: it is not guessed at.
export function shopBrand(raw: string | null | undefined): string {
  const host = shopHost(raw);
  const store = STORE_PLATFORMS.find((p) => host.endsWith(`.${p}`));
  if (store) {
    return host
      .slice(0, -store.length - 1)
      .split(".")
      .pop()!;
  }

  const labels = host.split(".");
  if (labels.length === 1) {
    return labels[0]!;
  }

  const named = labels.slice(0, -1);
  if (named.length > 1 && SECOND_LEVEL.has(named[named.length - 1]!)) {
    named.pop();
  }

  return named[named.length - 1]!;
}

// A shop's own site from any of its hosts: "etsy.com" for account.etsy.com, "shop.co.uk" for
// orders.shop.co.uk, "small-press.myshopify.com" for mail.small-press.myshopify.com (a store
// platform names no shop). A mail's sender host names the shop this way; a spec's `shop` is not reduced.
export function siteOf(host: string): string {
  const labels = host.split(".");
  const store = STORE_PLATFORMS.find((p) => host.endsWith(`.${p}`));
  if (store) {
    return labels.slice(-store.split(".").length - 1).join(".");
  }

  const keep = labels.length > 2 && SECOND_LEVEL.has(labels[labels.length - 2]!) ? 3 : 2;
  return labels.slice(-keep).join(".");
}
