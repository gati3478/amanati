// mail-bodies.ts — the order ids a mail's body names, for the mail a subject leaves unexplained:
// read through himalaya, one at a time from each mailbox, remembered per message (mail-ids.ts).

import { ParcelError } from "../core/errors.ts";
import { emailText } from "./eml.ts";
import { PassLocked } from "./mail-driver.ts";
import { cacheKey, type IdCache, readIdCache, writeIdCache } from "./mail-ids.ts";
import { orderIdsIn, orderIdsInBody, senderHost, type Found } from "./mail-orders.ts";
import type { Seen } from "./mail-search.ts";

type Env = Record<string, string | undefined>;

// Half a second each or more: a number that much mail holds could cost minutes.
export const TOLD_READS_A_RUN = 40;

// How a body is fetched and turned into ids: a seam for tests.
export type BodyIo = { read: (m: Found) => Promise<Uint8Array>; parse: (raw: Uint8Array, from: string) => string[] };

export const parseBody = (raw: Uint8Array, from: string): string[] => orderIdsInBody(emailText(raw), senderHost(from));

// The messages of `seen` whose body is still to be read, and those left for a later run; of each one the
// cache holds, its ids. A message whose subject names an order, or that the user sent, is not read. Of
// the messages only a mail's number found (`told`) the newest `toldReads` are read.
export function unreadBodies(
  ownAddresses: string[],
  seen: Seen[],
  cache: IdCache,
  toldReads = TOLD_READS_A_RUN,
): { known: Map<Found, string[]>; toRead: Seen[]; later: Seen[] } {
  const own = new Set(ownAddresses.map((a) => a.trim().toLowerCase()));
  const known = new Map<Found, string[]>();
  const unread: Seen[] = [];
  for (const s of seen) {
    if (orderIdsIn(s.message.subject).length || own.has(s.message.from.trim().toLowerCase())) {
      continue;
    }

    const hit = s.messageId ? cache.get(cacheKey(s.message.account, s.messageId)) : undefined;
    if (hit) {
      known.set(s.message, hit.ids);
    } else {
      unread.push(s);
    }
  }

  // `seen` runs oldest first.
  const told = unread.filter((s) => s.told);
  const later = new Set(told.slice(0, Math.max(0, told.length - toldReads)));
  return { known, toRead: unread.filter((s) => !later.has(s)), later: [...later] };
}

// Fills `bodyOrders` of each message whose subject names no order and whose sender is not the user:
// from the cache by Message-ID, else by reading the body once (a message without a Message-ID is
// read every run). A read or parse that fails leaves the message's orders unknown and is not
// cached, so the next run tries again; the count per "account/mailbox" is returned. A locked
// password manager stops the reads (`locked`): every message left unread is unreadable too. Only
// ids leave a body. `keepFrom`, an ISO day, is the oldest mail the cache keeps; `env` names the
// cache's folder, and `cacheUnwritten` says the cache could not be saved, which costs only the
// next run's reads. A message present in two accounts is read once per account: the cache key
// holds the account. Of the messages only a mail's number found (`told`) the newest TOLD_READS_A_RUN
// are read, and `later` counts the rest, which the next runs read.
export async function readBodies(
  ownAddresses: string[],
  seen: Seen[],
  keepFrom: string,
  io: BodyIo,
  env: Env,
): Promise<{ found: Found[]; unreadable: Map<string, number>; later: number; locked: boolean; cacheUnwritten: boolean }> {
  const cache = readIdCache(env);
  const unreadable = new Map<string, number>();
  const { known: bodies, toRead, later } = unreadBodies(ownAddresses, seen, cache);

  let read = 0;
  let stopped = false;
  let locked = false;
  const skip = (message: Found): void => {
    const where = `${message.account}/${message.mailbox}`;
    unreadable.set(where, (unreadable.get(where) ?? 0) + 1);
  };
  // One mailbox's reads, in turn: its session answers one at a time.
  const readAll = async (mailbox: Seen[]): Promise<void> => {
    for (const { message, messageId } of mailbox) {
      if (stopped) {
        skip(message);
        continue;
      }

      let raw: Uint8Array;
      try {
        raw = await io.read(message);
      } catch (e) {
        if (!(e instanceof ParcelError)) {
          stopped = true;
          throw e;
        }

        if (e instanceof PassLocked) {
          stopped = true;
          locked = true;
        }

        skip(message);
        continue;
      }

      // Any failure here is this message's: a hostile body must not stop the search.
      let ids: string[];
      try {
        ids = io.parse(raw, message.from);
      } catch {
        skip(message);
        continue;
      }

      bodies.set(message, ids);
      read++;

      if (messageId) {
        cache.set(cacheKey(message.account, messageId), { ids, date: message.date });
      }
    }
  };

  await Promise.all(
    Map.groupBy(toRead, (s) => s.message.account)
      .values()
      .map(readAll),
  );

  let cacheUnwritten = false;
  if (read) {
    try {
      writeIdCache(cache, keepFrom, env);
    } catch (e) {
      if (!(e instanceof ParcelError)) {
        throw e;
      }

      cacheUnwritten = true;
    }
  }

  return {
    found: seen.map((s) => ({ ...s.message, bodyOrders: bodies.get(s.message) ?? [] })),
    unreadable,
    later: later.length,
    locked,
    cacheUnwritten,
  };
}
