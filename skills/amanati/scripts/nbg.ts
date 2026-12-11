// nbg.ts — the National Bank of Georgia's official rates for today, from its public JSON: what
// customs converts a declared value at, for a forwarder whose own site states no rate.

import { DAY_MS } from "./calendar.ts";
import { ParcelError } from "./errors.ts";
import { CURRENCIES, type Currency } from "./money.ts";

const NBG_RATES = "https://nbg.gov.ge/gw/api/ct/monetarypolicy/currencies/en/json/";
const REQUEST_TIMEOUT_MS = 30_000;
const REDIRECTS = [301, 302, 303, 307, 308];
const MAX_REDIRECTS = 3;

// The day's rate is published the evening before and stands over a weekend or a holiday: an
// answer dated within a week of today is current, one further off is an old or a wrong one.
const CURRENT_WITHIN_MS = 7 * DAY_MS;

// [{date, currencies: [{code, quantity, rate}]}]: `rate` GEL buy `quantity` units.
export function parseNbgRates(body: unknown, wanted: readonly Currency[], now: number): Partial<Record<Currency, number>> {
  const day = Array.isArray(body) ? (body[0] as { date?: unknown } | undefined) : undefined;
  const dated = typeof day?.date === "string" ? Date.parse(day.date) : NaN;
  if (!(Math.abs(dated - now) <= CURRENT_WITHIN_MS)) {
    throw new ParcelError(
      `NBG's rates are dated ${String(day?.date)}, not this week: its answer changed, and this version of Amanati cannot read it (${NBG_RATES})`,
    );
  }

  const listed: unknown = (day as { currencies?: unknown }).currencies;
  const rates: Partial<Record<Currency, number>> = {};
  for (const c of Array.isArray(listed) ? (listed as { code?: unknown; quantity?: unknown; rate?: unknown }[]) : []) {
    const per = typeof c.rate === "number" && typeof c.quantity === "number" ? c.rate / c.quantity : NaN;
    if (wanted.includes(c.code as Currency) && Number.isFinite(per) && per > 0) {
      rates[c.code as Currency] = per;
    }
  }

  const missing = wanted.filter((c) => rates[c] === undefined);
  if (missing.length) {
    throw new ParcelError(
      `NBG's rates lack ${missing.join(", ")}: its answer changed, and this version of Amanati cannot read it (${NBG_RATES})`,
    );
  }

  return rates;
}

// AMANATI_NBG_URL stands in for NBG's address in the sealed tests, as AMANATI_PROFILE does for the profile.
export async function nbgRates(
  url = process.env.AMANATI_NBG_URL ?? NBG_RATES,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Partial<Record<Currency, number>>> {
  // NBG's front now and then answers a 307 to the same address with a cookie that lives five
  // seconds (seen 26-11-2026). fetch's own redirects drop the cookie and go round until they give
  // up, so each redirect is followed here, with the cookies it set when it stays on its site.
  const ask = async (): Promise<Response> => {
    let at = url;
    let cookie = "";
    for (let hop = 0; ; hop++) {
      const res = await fetch(at, {
        headers: { Accept: "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const to = res.headers.get("location");
      if (!REDIRECTS.includes(res.status) || !to) {
        return res;
      }

      if (hop === MAX_REDIRECTS) {
        throw new ParcelError(
          "NBG's rates: its site keeps redirecting to itself (a visitor check that comes and goes); run it again in a minute",
        );
      }

      const next = new URL(to, at);
      cookie =
        next.origin === new URL(at).origin
          ? res.headers
              .getSetCookie()
              .map((c) => c.split(";")[0])
              .join("; ")
          : "";
      at = next.href;
    }
  };
  const read = async (): Promise<unknown> => {
    let res: Response;
    try {
      res = await ask();
    } catch (e) {
      if (e instanceof ParcelError) {
        throw e;
      }

      throw new ParcelError(`cannot read NBG's rates: ${(e as Error).message}`);
    }

    if (!res.ok) {
      throw new ParcelError(`NBG's rates: HTTP ${res.status}`);
    }

    return res.json().catch(() => null);
  };
  const listed = (body: unknown): boolean => Array.isArray(body) && body.length > 0;

  // NBG now and then answers a 200 that is not its rates, and is itself again at once: one more try.
  let body = await read();
  if (!listed(body)) {
    body = await read();
  }

  if (!listed(body)) {
    throw new ParcelError("NBG's rates could not be read: twice its answer was not its list of rates; run it again");
  }

  return parseNbgRates(body, CURRENCIES, Date.now());
}
