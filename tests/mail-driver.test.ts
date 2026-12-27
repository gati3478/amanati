// mail-driver.ts's session over a mailbox, against a stand-in himalaya that answers as 3.0.0 did when
// it was measured (himalayaBin): how often it signs in, what is asked again and what is not, and
// what ends it. mail-cli.test.ts holds the commands that use it.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LOCKED_MARK } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { answerLimitMs, himalaya, MailboxSession, PassLocked, sessionsOn } from "../plugin/skills/amanati/scripts/mail/mail-driver.ts";
import { fakeBin, himalayaBin, tempDir } from "./harness.ts";

const CONFIG = "/nowhere/himalaya.toml";
const row = (id: string, subject: string | null = "Order") => ({ id, messageId: `${id}@shop.test`, subject, date: null, from: [] });
const listing = (rows: unknown[], errors: unknown[] = []): string => JSON.stringify({ envelopes: rows, errors });
const rawAnswer = (text: string | Buffer): string => JSON.stringify({ data: Buffer.from(text).toString("base64") });

// What a run waits for one answer, in place of the driver's own limit.
const LIMIT = "AMANATI_MAIL_LIMIT_MS";

let dir = "";
const PATH = process.env.PATH;
beforeEach(() => {
  dir = tempDir();
  process.env.PATH = `${dir}:/bin:/usr/bin`;
});
afterEach(() => {
  process.env.PATH = PATH;
  delete process.env[LIMIT];
});

const calls = (): string[] => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []);
const signIns = (): number => calls().filter((c) => c.startsWith("sign-in")).length;
// A session on a stand-in whose commands `answer` takes, each logged as its words, one in brackets each.
const standIn = (answer: string): void => fakeBin(dir, "himalaya", `CALLS="${join(dir, "calls")}"\n${himalayaBin(answer)}`);
const inSession = async <T>(work: (mailbox: MailboxSession) => Promise<T>): Promise<T> => {
  await using mailbox = new MailboxSession(CONFIG, "mail");
  return await work(mailbox);
};
const session = <T>(answer: string, work: (mailbox: MailboxSession) => Promise<T>): Promise<T> => {
  standIn(`printf '[%s]' "$@" >> "$CALLS"; echo >> "$CALLS"\nfor last in "$@"; do :; done\n${answer}`);
  return inSession(work);
};
const said = (work: Promise<unknown>): Promise<string> => work.then(String, (e: Error) => e.message);
const once = (name: string): string => `[ ! -f "${join(dir, name)}" ] && : > "${join(dir, name)}"`;

describe("a session", () => {
  test("signs in once for all it is asked, and starts nothing when asked nothing", async () => {
    await session("echo '{}'", async () => {});
    expect(calls()).toEqual([]);

    const answer = `case "$*" in *" read "*) echo '${rawAnswer("body")}';; *) echo '${listing([row("1")])}';; esac`;
    const got = await session(answer, async (m) => {
      const page = await m.search("INBOX", "date:2026-11-01..", 1);
      await m.check("Trash");
      return [page, new TextDecoder().decode(await m.raw("INBOX", "1")), await m.search("Trash", "date:2026-11-01..", 2)];
    });
    expect(got).toEqual([{ envelopes: [row("1")], unread: 0 }, "body", { envelopes: [row("1")], unread: 0 }]);
    expect(signIns()).toBe(1);
    expect(calls().filter((c) => c.startsWith("-c"))).toEqual([`-c ${CONFIG} -a mail --json repl`]);
  });

  test("answers questions asked together one at a time, each its own", async () => {
    const bodies = await session(`echo "{\\"data\\":\\"$(printf '%s' "body $last" | /usr/bin/base64)\\"}"`, (m) =>
      Promise.all(["1", "2", "3", "4"].map(async (id) => new TextDecoder().decode(await m.raw("INBOX", id)))),
    );
    expect(bodies).toEqual(["body 1", "body 2", "body 3", "body 4"]);
  });

  test("passes a folder's name and a query whole, and refuses a control character before anything is asked", async () => {
    const folders = ["[Gmail]/All Mail", `It's "odd" \\ $HOME \`x\``, "Входящие"];
    await session(`echo '${listing([])}'`, async (m) => {
      for (const folder of folders) {
        await m.search(folder, `date:2026-11-01.. (body:"A1" or body:"B2")`, 1);
      }
    });
    const asked = calls().filter((c) => c.startsWith("[-a]"));
    expect(asked).toEqual(
      folders.map((f) => `[-a][mail][envelope][search][-m][${f}][-s][500][-p][1][date:2026-11-01.. (body:"A1" or body:"B2")]`),
    );

    const refused = await session(`echo '${listing([])}'`, (m) => said(m.search("IN\nBOX", "date:2026-11-01..", 1)));
    expect(refused).toBe(`a folder's name or a search holds a control character: "IN\\nBOX"`);
    for (const control of ["\r", "\t", "\0", "\u0085"]) {
      const folder = `IN${control}BOX`;
      expect(await session(`echo '${listing([])}'`, (m) => said(m.check(folder)))).toContain("holds a control character");
    }
    expect(calls().filter((c) => c.startsWith("[-a]"))).toHaveLength(folders.length);
  });

  test("a long answer, in many pieces, is read whole", async () => {
    const long = Buffer.alloc(3_000_000, "0123456789abcdef");
    const file = join(dir, "long.json");
    await Bun.write(file, `${rawAnswer(long)}\n`);
    const got = await session(`/bin/cat "${file}"`, (m) => m.raw("INBOX", "1"));
    expect(Buffer.from(got).equals(long)).toBe(true);
  });

  test("ended while questions are under way, waits for their answers", async () => {
    const answer = `/bin/sleep 0.2; echo '${rawAnswer("body")}'`;
    const got: string[] = [];
    await session(answer, async (m) => {
      for (const id of ["1", "2"]) {
        void said(m.raw("INBOX", id).then((raw) => new TextDecoder().decode(raw))).then((end) => got.push(end));
      }
    });
    expect(got).toEqual(["body", "body"]);
  });

  test("a folder whose newest message is damaged is there and can be listed", async () => {
    const damaged = { id: "1", code: "message-unreadable", error: "Cannot decode ENVELOPE", sources: [] };
    expect(await session(`echo '${listing([row("1", null)], [damaged])}'`, (m) => said(m.check("INBOX")))).toBe("undefined");
  });

  test("ends its himalaya when the work ends, and when the work fails", async () => {
    const answer = `echo "$$" > "${join(dir, "pid")}"; echo '${listing([])}'`;
    const isAlive = (): boolean => {
      try {
        return process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0);
      } catch {
        return false;
      }
    };
    const during = await session(answer, async (m) => {
      await m.check("INBOX");
      return isAlive();
    });
    expect([during, isAlive()]).toEqual([true, false]);

    const failed = session(answer, async (m) => {
      await m.check("INBOX");
      throw new TypeError("bug");
    });
    expect([await said(failed), isAlive()]).toEqual(["bug", false]);
  });
});

describe("a question a session gets no answer to", () => {
  const DROPPED = "IMAP server closed the connection";

  test("is asked again when the server closed a connection it had been answering on", async () => {
    const answer = `if [ "$last" = 2 ] && ${once("dropped")}; then refuse "${DROPPED}"; return; fi; echo '${rawAnswer("body")}'`;
    const got = await session(answer, async (m) => {
      await m.raw("INBOX", "1");
      return new TextDecoder().decode(await m.raw("INBOX", "2"));
    });
    expect(got).toBe("body");
    expect(signIns()).toBe(2);
  });

  test("is not asked again when the command itself was refused", async () => {
    const answer = `if [ "$last" = 9 ]; then refuse "Message 9 not found" message-not-found; return; fi; echo '${rawAnswer("body")}'`;
    const got = await session(answer, async (m) => {
      await m.raw("INBOX", "1");
      return [await said(m.raw("INBOX", "9")), new TextDecoder().decode(await m.raw("INBOX", "1"))];
    });
    expect(got).toEqual(["Message 9 not found", "body"]);
    const numbers = calls()
      .filter((c) => c.startsWith("[-a]"))
      .map((c) => c.slice(c.lastIndexOf("[")));
    expect(numbers).toEqual(["[1]", "[9]", "[1]"]);
  });

  test("after another that failed is asked once: it signed in anew, so no connection was lost under it", async () => {
    const answer = `case "$last" in 8) refuse "not found" message-not-found; return;; 9) refuse "${DROPPED}"; return;; esac; echo '${rawAnswer("body")}'`;
    await session(answer, async (m) => {
      await m.raw("INBOX", "1");
      expect([await said(m.raw("INBOX", "8")), await said(m.raw("INBOX", "9"))]).toEqual(["not found", DROPPED]);
    });
    expect(calls().filter((c) => c.endsWith("[9]"))).toHaveLength(1);
  });

  // A server's own NO to a message has no code, as a lost connection and a failed sign-in have none
  // (himalaya 3.0.0), so before the next question the inbox is listed: the server's no was to one.
  const PROBE = "[-a][mail][envelope][list][-m][INBOX][-s][1]";
  const asked = () => calls().filter((c) => c.startsWith("[-a]"));
  const reads = (m: MailboxSession, ids: string[]) =>
    ids.reduce<Promise<string[]>>(
      async (ends, id) => [...(await ends), await said(m.raw("INBOX", id).then(() => "read"))],
      Promise.resolve([]),
    );

  test("costs only itself and one sign-in, however many in a row, while the server answers", async () => {
    const answer = `case "$last" in 30|40|50|60) refuse "NO internal failure"; return;; esac; echo '${rawAnswer("body")}'`;
    const got = await session(answer, (m) => reads(m, ["10", "20", "30", "40", "50", "60", "70"]));
    expect(got).toEqual(["read", "read", ...Array(4).fill("NO internal failure"), "read"]);
    expect(asked().filter((c) => c === PROBE)).toHaveLength(4);
    // The first, one for the first refused mail's second asking, one for each listing of the inbox.
    expect(signIns()).toBe(6);
  });

  test("from a server that is gone ends the session: nothing is asked after it, and why is said", async () => {
    const down = join(dir, "down");
    const answer = `if [ "$last" = 20 ]; then : > "${down}"; fi; if [ -f "${down}" ]; then refuse "connect refused"; return; fi; echo '${rawAnswer("body")}'`;
    const got = await session(answer, (m) => reads(m, ["10", "20", "30", "40"]));
    expect(got).toEqual(["read", ...Array(3).fill("connect refused")]);
    expect(asked().map((c) => (c === PROBE ? "the inbox" : c.slice(c.lastIndexOf("["))))).toEqual(["[10]", "[20]", "[20]", "the inbox"]);
  });

  test("at a sign-in that fails reads the password once for one question, twice for any number", async () => {
    const answer = `refuse "authentication failed"`;
    expect(await session(answer, (m) => said(m.check("A")))).toBe("authentication failed");
    expect(signIns()).toBe(1);

    const got = await session(answer, (m) => Promise.all(["A", "B", "C", "D"].map((f) => said(m.check(f)))));
    expect(got).toEqual(Array(4).fill("authentication failed"));
    expect(signIns()).toBe(1 + 2);
  });

  test("a server that refuses to list the inbox just then is there", async () => {
    const answer = `case "$last" in 10) refuse "NO internal failure"; return;; 1) refuse "SELECT failed: NO" mailbox-not-found; return;; esac; echo '${rawAnswer("body")}'`;
    expect(await session(answer, (m) => reads(m, ["10", "20"]))).toEqual(["NO internal failure", "read"]);
  });

  test("because the password manager locked: said in our words, and nothing is asked after it", async () => {
    const answer = `refuse "Secret command error: ${LOCKED_MARK}, run x yourself"`;
    const ends = await session(answer, (m) =>
      Promise.all(["INBOX", "Trash"].map((f) => m.check(f).then(String, (e: unknown) => e instanceof PassLocked))),
    );
    expect(ends).toEqual([true, true]);
    expect(signIns()).toBe(1);
  });

  test("because himalaya says no more and stays open: its last words are waited for no longer than an answer", async () => {
    process.env[LIMIT] = "300";
    fakeBin(dir, "himalaya", "exec 1>&-; exec /bin/sleep 20");
    const from = Date.now();
    expect(await inSession((m) => said(m.check("INBOX")))).toBe("himalaya stopped");
    expect(Date.now() - from).toBeLessThan(5000);
  });

  test("because himalaya ended, or printed no JSON: named, and nothing is asked after it", async () => {
    fakeBin(dir, "himalaya", `echo "error: unrecognized subcommand 'repl'" >&2; echo "Usage: himalaya" >&2; exit 2`);
    const both = (m: MailboxSession) => Promise.all([said(m.check("INBOX")), said(m.check("Trash"))]);
    const ended = "himalaya stopped: error: unrecognized subcommand 'repl'";
    expect(await inSession(both)).toEqual([ended, ended]);

    const noJson = "himalaya did not answer as asked for mail: no JSON";
    expect(await session("echo PRIVATE", both)).toEqual([noJson, noJson]);
    expect(await session("echo null", both)).toEqual([noJson, noJson]);
    expect(calls().filter((c) => c.startsWith("[-a]"))).toHaveLength(2);
  });

  // Out of step, a body would be read as another message's.
  test("because the answer was another question's: never quoted, and nothing is asked after it", async () => {
    const ends = await session(`echo '${rawAnswer("PRIVATE")}'`, async (m) => [
      await said(m.search("INBOX", "date:2026-11-01..", 1)),
      await said(m.raw("INBOX", "1")),
    ]);
    expect(ends).toEqual(Array(2).fill("himalaya did not answer as asked for mail: no listing"));
    const swapped = await session(`echo '${listing([row("1", "PRIVATE")])}'`, (m) => said(m.raw("INBOX", "1")));
    expect(swapped).toBe("himalaya did not answer as asked for mail: no message");
  });

  test("because himalaya went on saying more: it is ended all the same", async () => {
    fakeBin(dir, "himalaya", `echo oops; /usr/bin/head -c 3000000 /dev/zero | /usr/bin/tr '\\0' a; echo; /bin/sleep 30`);
    const began = performance.now();
    await inSession((m) => said(m.check("INBOX")));
    expect(performance.now() - began).toBeLessThan(5000);
  });

  test("says all himalaya gave as the cause, in one line", async () => {
    const refusal = JSON.stringify({
      code: "refused",
      error: "SELECT failed",
      sources: ["NO", "try later\nFor more, try --help"],
    }).replaceAll("\\", "\\\\");
    expect(await session(`echo '${refusal}'`, (m) => said(m.check("INBOX")))).toBe("SELECT failed: NO: try later");
  });

  // The real one waits for good on a server that takes the connection and says nothing.
  test("because no answer came within the limit: said once, nothing is asked after it, and its himalaya is ended", async () => {
    const began = performance.now();
    process.env[LIMIT] = "300";
    const silent = "no answer in 0.3 s: its mail server is silent, or the password manager waits for you";
    const ends = await session("/bin/sleep 30", (m) =>
      Promise.all([said(m.check("INBOX")), said(m.raw("INBOX", "1")), said(m.check("Trash"))]),
    );
    expect(ends).toEqual([silent, silent, silent]);
    expect(calls().filter((c) => c.startsWith("[-a]"))).toHaveLength(1);
    expect(performance.now() - began).toBeLessThan(5000);
  });

  test("because no answer came: its himalaya is ended there and then, not when the session is", async () => {
    process.env[LIMIT] = "300";
    const gone = await session(`echo $$ > "${join(dir, "pid")}"; exec /bin/sleep 30`, async (m) => {
      await said(m.check("INBOX"));
      await Bun.sleep(200);
      try {
        return process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0) && "still running";
      } catch {
        return "ended";
      }
    });
    expect(gone).toBe("ended");
  });

  test("the limit is a minute", () => {
    expect(answerLimitMs()).toBe(60_000);
  });

  test("the limit is each answer's own: many that keep under it take as long as they need", async () => {
    process.env[LIMIT] = "1500";
    await session(`/bin/sleep 0.4; echo '${listing([])}'`, async (m) => {
      for (let i = 0; i < 5; i++) {
        await m.check("INBOX");
      }
    });
    expect(calls().filter((c) => c.startsWith("[-a]"))).toHaveLength(5);
  });

  test("with himalaya not installed: the command that installs it", async () => {
    expect(await inSession((m) => said(m.check("INBOX")))).toStartWith("himalaya is not installed (");
  });
});

// Himalaya 3.0.0 lists such a message as a row of nulls beside an error, and exits 3: until
// 26-12-2026 that was the whole folder "not searched" for as long as the message was in the window.
describe("a message whose listing himalaya cannot read", () => {
  const damaged = (id: string | null) => ({ id, code: "message-unreadable", error: "Cannot decode ENVELOPE", sources: [] });
  const nulls = (id: string) => ({ ...row(id, null), messageId: null });

  test("is listed from its own headers, in its place among the others", async () => {
    const own = Buffer.concat([
      Buffer.from("From: Caf\u00e9 Shop <orders@shop.test>\r\nSubject: Caf\u00e9 order #35001 ", "latin1"),
      Buffer.from("shipped\r\nDate: Tue, 01 Dec 2026 10:00:00 +0400\r\nMessage-ID: <m2@shop.test>\r\n\r\nbody"),
    ]);
    const answer = `case "$*" in *" read "*) echo '${rawAnswer(own)}';; *) echo '${listing([row("1"), nulls("2"), row("3")], [damaged("2")])}';; esac`;
    const page = await session(answer, (m) => m.search("INBOX", "date:2026-11-01..", 1));
    expect(page).toEqual({
      envelopes: [
        row("1"),
        {
          id: "2",
          messageId: "m2@shop.test",
          subject: "Caf\u00e9 order #35001 shipped",
          date: "2026-12-01T06:00:00Z",
          from: [{ name: "Caf\u00e9 Shop", email: "orders@shop.test" }],
        },
        row("3"),
      ],
      unread: 0,
    });
  });

  test("is counted when it cannot be read, or not even its id is known; a lock still ends the search", async () => {
    const page = listing([row("1"), nulls("2")], [damaged("2"), damaged("2"), damaged(null)]);
    const answer = (refusal: string) => `case "$*" in *" read "*) refuse ${refusal};; *) echo '${page}';; esac`;
    const got = await session(answer(`"too complex" message-too-complex`), (m) => m.search("INBOX", "date:2026-11-01..", 1));
    expect(got).toEqual({ envelopes: [row("1")], unread: 2 });
    const locked = await session(answer(`"${LOCKED_MARK}"`), (m) => said(m.search("INBOX", "date:2026-11-01..", 1)));
    expect(locked).toBe(new PassLocked().message);
  });

  // himalaya signs in again after such a listing: where the manager locked meanwhile, each ask is a dialog of 1Password's.
  test("and a password manager locked right after it is asked once", async () => {
    const page = listing([row("1"), nulls("2")], [damaged("2")]);
    await session(`case "$*" in *" read "*) refuse "${LOCKED_MARK}";; *) echo '${page}';; esac`, (m) =>
      said(m.search("INBOX", "date:2026-11-01..", 1)),
    );
    expect(signIns()).toBe(2);
  });

  test("whose raw message comes empty is counted, not listed as a mail that names nothing", async () => {
    const page = listing([row("1"), nulls("2")], [damaged("2")]);
    const answer = `case "$*" in *" read "*) echo '{"data":""}';; *) echo '${page}';; esac`;
    const got = await session(answer, (m) => m.search("INBOX", "date:2026-11-01..", 1));
    expect(got).toEqual({ envelopes: [row("1")], unread: 1 });
  });

  test("when the server goes while they are read: the search fails, and is not a listing with some missing", async () => {
    const ids = ["1", "2", "3", "4"];
    const answer = `case "$*" in *" search "*) echo '${listing(ids.map(nulls), ids.map(damaged))}';; *) refuse "connect refused";; esac`;
    expect(await session(answer, (m) => said(m.search("INBOX", "date:2026-11-01..", 1)))).toBe("connect refused");
  });

  test("of many on one page, twenty are read and the rest counted: junk cannot make a search cost minutes", async () => {
    const ids = Array.from({ length: 25 }, (_, n) => String(n + 1));
    const answer = `case "$*" in *" read "*) echo '${rawAnswer("Subject: Order\r\n\r\n")}';; *) echo '${listing(ids.map(nulls), ids.map(damaged))}';; esac`;
    const page = await session(answer, (m) => m.search("INBOX", "date:2026-11-01..", 1));
    expect([page.envelopes.map((e) => e.id), page.unread]).toEqual([ids.slice(0, 20), 5]);
    expect(calls().filter((c) => c.includes("[read]"))).toHaveLength(20);
  });
});

test("each mailbox named has a session of its own, and one that fails leaves the others answering", async () => {
  standIn(`case "$account" in b) refuse "refused" no-such-folder;; *) echo '${listing([])}';; esac`);
  await using sessions = sessionsOn(CONFIG, ["a", "b"]);
  const ends = await Promise.all(["a", "b"].map((name) => said(sessions.of(name).check("INBOX"))));
  expect(ends).toEqual(["undefined", "refused"]);
  expect(
    calls()
      .filter((c) => c.startsWith("sign-in"))
      .toSorted(),
  ).toEqual(["sign-in a", "sign-in b"]);
});

describe("one call of its own", () => {
  const list = ["-a", "mail", "--json", "imap", "list", "--all"];

  test("refused, says himalaya's reason in words, never the JSON it comes in", async () => {
    standIn(`refuse "IMAP AUTHENTICATE PLAIN failed: NO Invalid credentials (Failure)"`);
    expect(await said(himalaya(CONFIG, list))).toBe(
      "himalaya -a mail --json imap failed: IMAP AUTHENTICATE PLAIN failed: NO Invalid credentials (Failure)",
    );
    expect(await said(himalaya(CONFIG, ["-a", "mail", "message", "move"]))).toBe(
      "himalaya -a mail message move failed: Error: IMAP AUTHENTICATE PLAIN failed: NO Invalid credentials (Failure)",
    );
    // What else it says on standard error does not hide it.
    standIn(`echo "a warning" >&2; refuse "${LOCKED_MARK}"`);
    await expect(himalaya(CONFIG, list)).rejects.toBeInstanceOf(PassLocked);
  });

  test("with no answer within the limit is ended and said", async () => {
    process.env[LIMIT] = "300";
    const began = performance.now();
    fakeBin(dir, "himalaya", `echo $$ > "${join(dir, "pid")}"; exec /bin/sleep 30`);
    expect(await said(himalaya(CONFIG, list))).toBe(
      "himalaya -a mail --json imap failed: no answer in 0.3 s: its mail server is silent, or the password manager waits for you",
    );
    expect(performance.now() - began).toBeLessThan(5000);
    await Bun.sleep(100);
    expect(() => process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0)).toThrow();
  });
});
