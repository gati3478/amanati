// mail-bodies.ts: which ids a body names, through a cache, each mailbox read one message at a time
// and a failed read or parse costing only its own message. The read and the parser are injected.

import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ParcelError } from "../plugin/skills/amanati/scripts/core/errors.ts";
import { readBodies, TOLD_READS_A_RUN, type BodyIo } from "../plugin/skills/amanati/scripts/mail/mail-bodies.ts";
import type { Seen } from "../plugin/skills/amanati/scripts/mail/mail-search.ts";
import { PassLocked } from "../plugin/skills/amanati/scripts/mail/mail-driver.ts";
import type { Found } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";
import { tempDir } from "./harness.ts";

describe("readBodies", () => {
  // Seen 26-12-2026: some hundreds of reads in a few minutes, each a password read then, and Proton Pass refused every login for a while.
  test("of the messages only a mail's number found, a run reads the newest few and the next run more; any other is read", async () => {
    const env = fresh();
    const read: string[] = [];
    const logged = io(async (m) => {
      read.push(m.id);
      return text("");
    });
    const told = Array.from({ length: TOLD_READS_A_RUN + 5 }, (_, n) => ({ ...seen(`t${n}`, `<told-${n}@x>`), told: true }));
    const known = Array.from({ length: TOLD_READS_A_RUN + 1 }, (_, n) => seen(`k${n}`, `<known-${n}@x>`));
    const first = await readBodies(own, [...told, ...known], SINCE, logged, env);
    expect(first.later).toBe(5);
    expect(first.found).toHaveLength(told.length + known.length);
    expect(read.toSorted()).toEqual([...told.slice(5), ...known].map((s) => s.message.id).toSorted());

    read.length = 0;
    expect((await readBodies(own, [...told, ...known], SINCE, logged, env)).later).toBe(0);
    expect(read.toSorted()).toEqual(told.slice(0, 5).map((s) => s.message.id));
  });

  const own = ["me@own.test"];
  const SINCE = "2026-11-01";
  const seen = (id: string, mid: string | null, from = "orders@shop.test", subject = "Your parcel shipped"): Seen => ({
    message: { account: "acc", mailbox: "INBOX", id, date: "2026-11-10T10:00:00Z", from, fromName: "", subject, bodyOrders: [] },
    messageId: mid,
  });
  const text = (s: string) => new TextEncoder().encode(s);
  const parse = (raw: Uint8Array): string[] => {
    const body = new TextDecoder().decode(raw);
    if (body === "boom") {
      throw new RangeError("SECRET-PARSE-DETAIL");
    }

    return body ? [body] : [];
  };
  const io = (read: BodyIo["read"]): BodyIo => ({ read, parse });
  // Three messages of one mailbox, then three of another.
  const twoMailboxes = (mid: string): Seen[] =>
    Array.from({ length: 6 }, (_, i) => {
      const s = seen(String(i), `<${mid}-${i}@x>`);
      return i < 3 ? s : { ...s, message: { ...s.message, account: "acc2" } };
    });
  // Each test its own cache folder: no test sees another's cache.
  const fresh = (): { HOME: string } => ({ HOME: tempDir() });

  test("a body the parser throws on is unreadable: the others are filled, nothing is cached, the error is not carried", async () => {
    const reads: string[] = [];
    const bodies: Record<string, string> = { "1": "boom", "2": "A0002" };
    const read = async (m: Found) => {
      reads.push(m.id);
      return text(bodies[m.id]!);
    };
    const env = fresh();
    const first = await readBodies(own, [seen("1", "<parse-1@x>"), seen("2", "<parse-2@x>")], SINCE, io(read), env);
    expect(first.found.map((m) => m.bodyOrders)).toEqual([[], ["A0002"]]);
    expect([...first.unreadable]).toEqual([["acc/INBOX", 1]]);
    expect(JSON.stringify(first)).not.toContain("SECRET-PARSE-DETAIL");

    await readBodies(own, [seen("1", "<parse-1@x>"), seen("2", "<parse-2@x>")], SINCE, io(read), env);
    expect(reads).toEqual(["1", "2", "1"]);
  });

  test("a himalaya read that is not a ParcelError propagates", async () => {
    await expect(
      readBodies(
        own,
        [seen("1", "<bug-1@x>")],
        SINCE,
        io(async () => {
          throw new TypeError("bug");
        }),
        fresh(),
      ),
    ).rejects.toThrow("bug");
  });

  test("a ParcelError read is unreadable, not fatal", async () => {
    const r = await readBodies(
      own,
      [seen("1", "<pe-1@x>")],
      SINCE,
      io(async () => {
        throw new ParcelError("refused");
      }),
      fresh(),
    );
    expect([...r.unreadable]).toEqual([["acc/INBOX", 1]]);
  });

  test("after a failure that propagates, no new read starts", async () => {
    const started: string[] = [];
    const read = async (m: Found) => {
      started.push(m.id);
      if (m.id === "0") {
        throw new TypeError("bug");
      }

      await new Promise((r) => setTimeout(r, 20));
      return text("");
    };
    await expect(readBodies(own, twoMailboxes("stop"), SINCE, io(read), fresh())).rejects.toThrow("bug");
    await new Promise((r) => setTimeout(r, 100));
    expect(started).toEqual(["0", "3"]);
  });

  test("a message in two accounts is read once per account, by design: the cache key holds the account", async () => {
    const reads: string[] = [];
    const read = async (m: Found) => {
      reads.push(`${m.account}/${m.id}`);
      return text("");
    };
    const other = seen("5", "<two-1@x>");
    await readBodies(own, [seen("4", "<two-1@x>"), { ...other, message: { ...other.message, account: "acc2" } }], SINCE, io(read), fresh());
    expect(reads).toEqual(["acc/4", "acc2/5"]);
  });

  // Review 18-11-2026, M6: the cache is where the caller's env says, not process.env's.
  test("the cache is the one the env names: another env reads the body again", async () => {
    const reads: string[] = [];
    const read = async (m: Found) => {
      reads.push(m.id);
      return text("A0001");
    };
    const a = fresh();
    await readBodies(own, [seen("1", "<env-1@x>")], SINCE, io(read), a);
    await readBodies(own, [seen("1", "<env-1@x>")], SINCE, io(read), a);
    expect(reads).toEqual(["1"]);

    const b = await readBodies(own, [seen("1", "<env-1@x>")], SINCE, io(read), fresh());
    expect(reads).toEqual(["1", "1"]);
    expect(b.found[0]!.bodyOrders).toEqual(["A0001"]);
  });

  // Review 18-11-2026, M4: every later read would fail the same way, and say nothing new.
  test("a locked password manager stops the reads: it and every message not yet started are unreadable", async () => {
    const started: string[] = [];
    const read = async (m: Found) => {
      started.push(m.id);
      if (m.id === "0") {
        throw new PassLocked();
      }

      await new Promise((r) => setTimeout(r, 20));
      return text("");
    };
    const r = await readBodies(own, twoMailboxes("lock"), SINCE, io(read), fresh());
    expect(started).toEqual(["0", "3"]);
    expect(r.locked).toBe(true);
    // The read under way in the other mailbox ends, and counts.
    expect(new Map(r.unreadable)).toEqual(
      new Map([
        ["acc/INBOX", 3],
        ["acc2/INBOX", 2],
      ]),
    );
  });

  test("another failed read leaves locked unset", async () => {
    const r = await readBodies(
      own,
      [seen("1", "<nl-1@x>")],
      SINCE,
      io(async () => {
        throw new ParcelError("refused");
      }),
      fresh(),
    );
    expect(r.locked).toBe(false);
  });

  // Review 18-11-2026, M5: every body is already read; losing the cache costs only the next run.
  test("a cache that cannot be written keeps the run's results and says so", async () => {
    const env = fresh();
    mkdirSync(join(env.HOME, ".cache", "amanati", "mail-ids.json", "in-the-way"), { recursive: true });
    const r = await readBodies(
      own,
      [seen("1", "<w-1@x>")],
      SINCE,
      io(async () => text("A0001")),
      env,
    );
    expect(r.found[0]!.bodyOrders).toEqual(["A0001"]);
    expect(r.cacheUnwritten).toBe(true);

    const ok = await readBodies(
      own,
      [seen("1", "<w-1@x>")],
      SINCE,
      io(async () => text("A0001")),
      fresh(),
    );
    expect(ok.cacheUnwritten).toBe(false);
  });
});
