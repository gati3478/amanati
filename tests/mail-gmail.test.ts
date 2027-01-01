// A mailbox read through the session's own Gmail tools, from `mail.ts find` to an invoice: the script
// stops with the calls it needs, a stand-in session makes them word for word (fake-gmail.ts), the
// plugin's own hook keeps the answers, and the script goes on. No mail's text reaches what is printed
// or kept, save the one message saved as an invoice, and that only until it is.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asked, call, type Connection, drive, type FakeMail, jobDir, jobsLeft, SERVER, type Session, session } from "./fake-gmail.ts";
import { GMAIL_MAX_PAGES, keep } from "../plugin/skills/amanati/scripts/mail/gmail-ask.ts";
import { type Call, nextPage } from "../plugin/skills/amanati/scripts/mail/gmail-read.ts";
import { TOLD_READS_A_RUN } from "../plugin/skills/amanati/scripts/mail/mail-bodies.ts";
import { PRINTED, startFakeChromium } from "./fake-chromium.ts";
import { fakeBin, himalayaBin, ledgerFile, passItem, runScript, tempDir } from "./harness.ts";

const ADDRESS = "ana@gmail.com";
const OTHER_SERVER = "mcp__claude_ai_Gmail_0a1b2c3d__";
const DAY_MS = 86_400_000;
const daysAgo = (n: number): string => `${new Date(Date.now() - n * DAY_MS).toISOString().slice(0, 19)}Z`;
// A whole month back, as status wants one.
const SINCE = daysAgo(33).slice(0, 10);
const FIND = ["mail.ts", "find", "--since", SINCE];
const SECRET_TEXT = "PRIVATE-WORDS";

const PROFILE = `[secrets]
manager = "proton-pass"

[declare]
shipping = false
gift_cards = false

[forwarders.boxette]
name = "Boxette"
login = "Test/Boxette"
api = "http://127.0.0.1:1/api/v1/"
from_country_id = 2
delivery_type_id = 1
pickup_office_id = 1
always_on_services = [113]
insurance_top_up = true
customs_service = true
`;
const GMAIL_BOX = `
[[mailboxes]]
name = "gmail"
through = "gmail-tools"
user = "${ADDRESS}"
`;
const IMAP_BOX = `
[[mailboxes]]
name = "mail"
imap = "imaps://imap.example.test:993"
user = "someone@example.test"
password = "Test/Mail"
search = ["INBOX"]
`;

const idOf = (n: number): string => (0x1a2b3c4d5e6f0000n + BigInt(n)).toString(16);
const mail = (n: number, over: Partial<FakeMail> = {}): FakeMail => ({
  id: idOf(n),
  date: daysAgo(3 + n / 100),
  from: "orders@toyshop.example",
  name: "Toy Shop",
  subject: `Your order #TS-${10000 + n} has shipped`,
  text: `${SECRET_TEXT} thank you`,
  ...over,
});
const newsletter = (n: number): FakeMail => mail(n, { from: "news@letters.example", subject: "Ten walks for the weekend" });

let chromium: ReturnType<typeof startFakeChromium> | null = null;
afterEach(() => {
  chromium?.stop();
  chromium = null;
});

type World = Session & { bin: string };
function world(mails: FakeMail[], { profile = GMAIL_BOX, more = [] as Connection[] } = {}): World {
  const dir = tempDir();
  writeFileSync(join(dir, "profile.toml"), PROFILE + profile);
  const s = session({ PATH: dir, HOME: dir, AMANATI_PROFILE: join(dir, "profile.toml"), CALLS: join(dir, "calls") }, [
    { server: SERVER, address: ADDRESS, mails },
    ...more,
  ]);
  return { ...s, bin: dir };
}

const rows = (out: string): { account: string; mailbox: string; id: string; subject: string; orders: string[]; filed: string[] }[] =>
  out
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l));
const waitingIn = (s: Session): { at: string | null; unfiled: { order: string }[] } =>
  JSON.parse(readFileSync(join(s.dir, ".local", "share", "amanati", "waiting.json"), "utf8"));

describe("a search", () => {
  test("stops with the calls to make, goes on with their answers, prints the orders and is stored for status", async () => {
    const s = world([mail(1), newsletter(2), mail(3, { subject: "It is on its way", text: `${SECRET_TEXT} Order number: TS-10777` })]);
    const r = await drive(s, FIND);

    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(rows(r.out).map((m) => [m.account, m.mailbox, m.id, m.orders])).toEqual([
      ["gmail", "Gmail", idOf(3), ["TS-10777"]],
      ["gmail", "Gmail", idOf(1), ["TS-10001"]],
    ]);
    expect(
      waitingIn(s)
        .unfiled.map((o) => o.order)
        .sort(),
    ).toEqual(["toyshop.example #TS-10001", "toyshop.example #TS-10777"]);
    expect(s.calls.map((c) => c.tool)).toEqual(["search_threads", "get_message"]);
    expect(s.calls[1]!.input).toEqual({ messageId: idOf(3) });
  });

  test("the first stop names the account, the call, the command to run again, and what to do with no such tools", async () => {
    const s = world([mail(1)]);
    const r = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain(`with the tools whose description names ${ADDRESS} as their account`);
    expect(r.err).toContain(`then run \`mail.ts find --since ${SINCE}\` again`);
    expect(r.err).toContain("With no Gmail tools for ana@gmail.com in this session, make no call");
    expect(r.err).toContain("`setup.ts remove mailbox gmail`");
    expect(r.err).not.toContain("No answer was kept");
    expect(asked(r.err)).toEqual([
      { tool: "search_threads", input: { query: expect.stringMatching(/^after:\d{4}\/\d\d\/\d\d$/), pageSize: 50, includeTrash: true } },
    ]);
  });

  test("no mail's words are shown or kept: of a body only its order ids, and nothing once the search is done", async () => {
    const files = [{ filename: "Invoice.pdf", mimeType: "application/pdf", bytes: "%PDF-" }];
    const s = world([mail(1), mail(2, { subject: "It is on its way", text: `${SECRET_TEXT} Order number: TS-10777`, files })]);
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    const listing = call(s, asked(first.err)[0]!);
    const second = await runScript("mail.ts", FIND.slice(1), s.env);
    const body = call(s, asked(second.err)[0]!);
    expect(listing).toBe(
      `Kept for the amanati script that asked for it, so there is nothing to read here. That was the last call: run \`mail.ts find --since ${SINCE}\` again.`,
    );
    expect(body).toBe(listing);

    const job = jobDir(s);
    const kept = readdirSync(job).map((f) => readFileSync(join(job, f), "utf8"));
    expect(kept.length).toBe(3);
    expect(kept.join("\n")).toContain("TS-10777");
    expect(kept.join("\n")).not.toContain(SECRET_TEXT);
    expect(kept.join("\n")).not.toContain("SNIPPET");

    const last = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(last.code).toBe(0);
    expect(jobsLeft(s)).toBe(false);
  });

  test("asking again does not begin its hour anew", async () => {
    const s = world([mail(1)]);
    await runScript("mail.ts", FIND.slice(1), s.env);
    const file = join(jobDir(s), "asked.json");
    const at = Date.now() - 50 * 60_000;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), at }));
    await runScript("mail.ts", FIND.slice(1), s.env);
    expect(JSON.parse(readFileSync(file, "utf8")).at).toBe(at);
  });

  test.each([
    ["status.ts", []],
    ["mail.ts", ["pdf", "none.txt", "none.pdf"]],
  ] as const)("a search never finished is gone an hour after it began, by the next %s, and not before", async (script, args) => {
    const s = world([mail(1)]);
    await runScript("mail.ts", FIND.slice(1), s.env);
    const file = join(jobDir(s), "asked.json");
    const begun = JSON.parse(readFileSync(file, "utf8"));
    const MINUTE = 60_000;
    writeFileSync(file, JSON.stringify({ ...begun, at: Date.now() - 50 * MINUTE }));
    await runScript(script, [...args], s.env);
    expect(jobsLeft(s)).toBe(true);
    writeFileSync(file, JSON.stringify({ ...begun, at: Date.now() - 61 * MINUTE }));
    await runScript(script, [...args], s.env);
    expect(jobsLeft(s)).toBe(false);
  });

  test("a second search reads no body again", async () => {
    const s = world([mail(3, { subject: "It is on its way", text: "Order number: TS-10777" })]);
    await drive(s, FIND);
    s.calls.length = 0;
    const r = await drive(s, FIND);
    expect(rows(r.out)[0]!.orders).toEqual(["TS-10777"]);
    // The window, and the order the first search found waiting.
    expect(s.calls.map((c) => c.tool)).toEqual(["search_threads", "search_threads"]);
  });

  test("a mailbox of several pages is listed to its last, each call named by the answer before it", async () => {
    const s = world([...Array.from({ length: 120 }, (_, i) => newsletter(i)), mail(500, { date: daysAgo(20) })]);
    const r = await drive(s, FIND);
    expect(r.err).toBe("");
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10500"]]);
    expect(s.calls.filter((c) => c.tool === "search_threads").map((c) => c.input.pageToken ?? null)).toEqual([
      null,
      "10000000000000000050",
      "10000000000000000100",
    ]);
    expect(s.shown[0]).toContain('It goes on. Now call search_threads {"query":');
  });

  test("a mailbox of more pages than a search reads is cut there, which is said, and the search is not stored", async () => {
    const s = world(Array.from({ length: 60 }, (_, i) => newsletter(i)));
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    const [window] = asked(first.err) as [Call];
    // Every page but the last as the session's calls would have left it, each naming the next.
    const dir = jobDir(s);
    const page = (n: number): Call => (n ? nextPage(window, `page${n}`) : window);
    const listing = (n: number): Parameters<typeof keep>[2] => ({
      kind: "listing",
      account: ADDRESS,
      threads: [],
      next: `page${n + 1}`,
      connection: SERVER,
      named: true,
    });
    for (let n = 0; n < GMAIL_MAX_PAGES - 1; n++) {
      keep({ dir }, page(n), listing(n));
    }

    const last = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(asked(last.err)).toEqual([page(GMAIL_MAX_PAGES - 1)]);
    keep({ dir }, page(GMAIL_MAX_PAGES - 1), listing(GMAIL_MAX_PAGES - 1));
    const r = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(asked(r.err)).toEqual([]);
    expect(r.err).toContain(`mail: gmail/Gmail holds more mail since ${SINCE} than one search lists, so the oldest is missing`);
    expect(r.err).toContain("not stored for status: ");
    expect(r.err).toContain("a listing was cut");
  });

  // By two messages, and by the one that is the least a listing can leave out.
  test.each([7, 6])("a thread longer than a listing shows, of %d messages, is asked for whole", async (length) => {
    const thread = idOf(0x900);
    const s = world(
      Array.from({ length }, (_, i) =>
        mail(i, {
          thread,
          date: daysAgo(9 - i),
          subject: i === length - 1 ? "Your order #TS-10900 has shipped" : "Ten walks for the weekend",
        }),
      ),
    );
    const r = await drive(s, FIND);
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10900"]]);
    expect(s.calls.filter((c) => c.tool === "get_thread").map((c) => c.input.threadId)).toEqual([thread]);
  });

  test("the number of an order only a mail gave costs a bounded count of reads over all the search's rounds", async () => {
    const MANY = 43;
    const s = world(Array.from({ length: MANY }, (_, i) => mail(i, { subject: "Hello", text: "TS-10777, as it happens" })));
    const waiting = join(s.dir, ".local", "share", "amanati", "waiting.json");
    mkdirSync(dirname(waiting), { recursive: true });
    const order = {
      order: "toyshop.example #TS-10777",
      from: "orders@toyshop.example",
      fromName: "Toy Shop",
      subject: "Shipped",
      account: "gmail",
    };
    writeFileSync(waiting, JSON.stringify({ at: daysAgo(1), unfiled: [{ ...order, date: daysAgo(5) }] }));
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    asked(first.err).forEach((c) => call(s, c));

    const bodies = asked((await runScript("mail.ts", FIND.slice(1), s.env)).err) as Call[];
    expect(bodies.length).toBe(TOLD_READS_A_RUN);
    const dir = jobDir(s);
    bodies.forEach((c) => keep({ dir }, c, { kind: "orders", ids: [], connection: SERVER, named: true }));
    const r = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(r.err).toBe(
      `mail: ${MANY - TOLD_READS_A_RUN} messages more hold the number of an order waited on: the next search reads them\n`,
    );
  });

  test("a long thread Gmail refuses keeps what its listing showed, and the search is not stored", async () => {
    const thread = idOf(0x900);
    const s = world([
      ...Array.from({ length: 6 }, (_, i) => mail(i, { thread, date: daysAgo(9 - i), gone: true })),
      mail(40, { subject: "Your order #TS-10040 has shipped" }),
    ]);
    const r = await drive(s, FIND);
    expect(rows(r.out).length).toBe(6);
    expect(r.err).toContain("1 message of gmail/Gmail could not be read");
    expect(r.err).toContain("not stored for status: a message could not be read");
  });

  test("the window starts with the user's own day, not with UTC's or Gmail's", async () => {
    const day = Date.parse(`${SINCE}T00:00:00Z`);
    const HOUR = 3_600_000;
    const at = (hours: number): string => new Date(day + hours * HOUR).toISOString();
    // Midnight in Tbilisi is 20:00 of the day before by UTC.
    const s = world([mail(1, { date: at(-3.5) }), mail(2, { date: at(-4.5) })]);
    s.env.TZ = "Asia/Tbilisi";
    const r = await drive(s, FIND);
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10001"]]);
  });

  test("an answer too long for the session, saved to a file, is read from there", async () => {
    const s = world([mail(3, { subject: "It is on its way", text: `Order number: TS-10777\n${"x".repeat(120_000)}` })]);
    const r = await drive(s, FIND);
    expect(r.err).toBe("");
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10777"]]);
  });

  test("a message Gmail refuses is one whose orders are unknown, and the search is not stored", async () => {
    const s = world([mail(1), mail(2, { subject: "It is on its way", gone: true })]);
    const r = await drive(s, FIND);
    expect(r.err).toContain("mail: 1 message of gmail/Gmail could not be read: its orders are unknown");
    expect(r.err).toContain("not stored for status: a message could not be read");
    expect(rows(r.out).map((m) => m.orders)).toContainEqual(["TS-10001"]);
    expect(s.shown.at(-1)).toStartWith(
      "Requested entity was not found.\nAn amanati script asked for this call. It took note of the failure, so do not repeat it. That was the last call: run `mail.ts find",
    );
    expect(jobsLeft(s)).toBe(false);
  });

  test("a month with no mail stores nothing: its silence would say no order waits", async () => {
    const s = world([mail(1, { date: daysAgo(300) })]);
    const r = await drive(s, FIND);
    expect(r.err.trim()).toBe("mail: not stored for status: Gmail listed no message");
    expect(s.calls.map((c) => c.input.query)).toEqual([expect.stringContaining("after:"), "in:anywhere"]);
  });

  test("a mailbox with no mail at all is not searched, since nothing says whose it is", async () => {
    const r = await drive(world([]), FIND);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`gmail/Gmail was not searched: the Gmail that answered holds no mail, so nothing says it is ${ADDRESS}'s`);
  });

  test("two searches made at once in one session each get their answers, the call they share included", async () => {
    const s = world([mail(1), newsletter(2)]);
    const both = [FIND, [...FIND, "--from", "toyshop.example"]].map((f) => f.slice(1));
    const stops = await Promise.all(both.map((args) => runScript("mail.ts", args, s.env)));
    const calls = new Map(stops.flatMap((r) => asked(r.err)).map((c) => [JSON.stringify(c), c]));
    expect(calls.size).toBe(1);
    [...calls.values()].forEach((c) => call(s, c));
    const [all, one] = await Promise.all(both.map((args) => runScript("mail.ts", args, s.env)));
    expect([all, one].map((r) => rows(r!.out).map((m) => m.orders))).toEqual([[["TS-10001"]], [["TS-10001"]]]);
    expect(jobsLeft(s)).toBe(false);
  });

  test("an answer that comes over an hour late is not kept, and its words are still not shown", async () => {
    const s = world([mail(2, { subject: "It is on its way", text: `${SECRET_TEXT} Order number: TS-10777` })]);
    call(s, asked((await runScript("mail.ts", FIND.slice(1), s.env)).err)[0]!);
    const [body] = asked((await runScript("mail.ts", FIND.slice(1), s.env)).err);
    const file = join(jobDir(s), "asked.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), at: Date.now() - 61 * 60_000 }));
    expect(call(s, body!)).toBe(
      `Not kept. It was asked for over an hour ago. Run \`mail.ts find --since ${SINCE}\` again, which asks anew.`,
    );
    expect(rows((await drive(s, FIND)).out).map((m) => m.orders)).toEqual([["TS-10777"]]);
  });

  test("a search is stored as of its first call, however long its answers took", async () => {
    const s = world([mail(1)]);
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    const file = join(jobDir(s), "asked.json");
    const at = Date.now() - 50 * 60_000;
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), at }));
    call(s, asked(first.err)[0]!);
    expect((await runScript("mail.ts", FIND.slice(1), s.env)).err).toBe("");
    expect(waitingIn(s).at).toBe(new Date(at).toISOString());
  });

  test("one sender's mail is its listing alone", async () => {
    const s = world([mail(1), newsletter(2)]);
    const r = await drive(s, [...FIND, "--from", "letters.example"]);
    expect(rows(r.out).map((m) => m.subject)).toEqual(["Ten walks for the weekend"]);
    expect(s.stops.every((stop) => stop.includes(`\`mail.ts find --since ${SINCE} --from letters.example\``))).toBe(true);
  });

  test("the mail of an order on record is found by its number, whatever its subject says", async () => {
    const s = world([mail(4, { date: daysAgo(2), subject: "Good news", text: "Parcel of TS-10042 left us" })]);
    writeFileSync(
      ledgerFile(s.dir),
      `${JSON.stringify({ at: daysAgo(10), forwarder: "boxette", parcel: 5, event: "create", trackCode: null, currency: "USD", declared: 2000, lines: [{ key: "toyshop.example #TS-10042 /1", title: "Toy", qty: 1, paid: 2000, declared: 2000 }] })}\n`,
    );
    const r = await drive(s, [...FIND, "--all"]);
    expect(s.calls.map((c) => c.input.query).filter(Boolean)).toContainEqual(expect.stringContaining('("TS-10042")'));
    expect(rows(r.out).map((m) => m.subject)).toEqual(["Good news"]);
  });
});

describe("whose Gmail answers", () => {
  const other = { server: OTHER_SERVER, address: "bea@gmail.com", mails: [mail(9, { subject: "Your order #BEA-7777 has shipped" })] };

  test("another account's answer is not kept, and the words in its place lead to the right tools", async () => {
    const s = world([mail(1)], { more: [other] });
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    const shown = call(s, asked(first.err)[0]!, OTHER_SERVER);
    expect(shown).toStartWith(
      `Not kept. These Gmail tools are another account's. Make the same call with the ones whose description names ${ADDRESS} as their account.`,
    );
    expect(shown).not.toContain("BEA-7777");
    const again = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(asked(again.err)).toEqual(asked(first.err));

    const r = await drive(s, FIND);
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10001"]]);
  });

  test("a mailbox given another address under the same name takes nothing of the first one's search", async () => {
    const s = world([mail(1)], { more: [other] });
    const first = await runScript("mail.ts", FIND.slice(1), s.env);
    call(s, asked(first.err)[0]!);
    const profile = s.env.AMANATI_PROFILE!;
    writeFileSync(profile, readFileSync(profile, "utf8").replace(ADDRESS, other.address));
    const r = await drive(s, FIND, () => OTHER_SERVER);
    expect(r.code).toBe(0);
    expect(rows(r.out).map((m) => m.orders)).toEqual([["BEA-7777"]]);
  });

  // Two listings are asked for, the window and an order's own; the wrong tools answer the second with nothing.
  test.each(["before", "after"])("an empty answer of another account's, %s the right one is known, does not stand", async (when) => {
    const s = world([mail(1), mail(4, { subject: "Good news", text: "Parcel of TS-10042 left us" })], {
      more: [{ ...other, mails: [] }],
    });
    writeFileSync(
      ledgerFile(s.dir),
      `${JSON.stringify({ at: daysAgo(10), forwarder: "boxette", parcel: 5, event: "create", trackCode: null, currency: "USD", declared: 2000, lines: [{ key: "toyshop.example #TS-10042 /1", title: "Toy", qty: 1, paid: 2000, declared: 2000 }] })}\n`,
    );
    const first = await runScript("mail.ts", [...FIND.slice(1), "--all"], s.env);
    const [window, byId] = asked(first.err);
    const steps = [() => call(s, window!), () => call(s, byId!, OTHER_SERVER)];
    (when === "after" ? steps : steps.reverse()).forEach((step) => step());
    const r = await drive(s, [...FIND, "--all"]);
    expect(rows(r.out).map((m) => m.subject)).toContain("Good news");
  });
});

// What only an empty answer gave is no sign of whose it is: beside a mailbox over IMAP, which lists
// mail, the search would pass for whole.
test("another account's empty month is not taken for the user's own", async () => {
  const bea = { server: OTHER_SERVER, address: "bea@gmail.com", mails: [mail(9, { date: daysAgo(300) })] };
  const s = world([mail(1)], { profile: GMAIL_BOX + IMAP_BOX, more: [bea] });
  fakeBin(
    s.bin,
    "pass-cli",
    `case "$*" in "item view"*) echo '${passItem({ email: "someone@example.test", password: "invented-password" })}';; esac`,
  );
  const listed = { id: "7", messageId: "7@x", subject: "Hello", date: daysAgo(2), from: [{ name: null, email: "a@b.example" }] };
  fakeBin(s.bin, "himalaya", himalayaBin(`echo '${JSON.stringify({ envelopes: [listed], errors: [] })}'`));
  // The wrong tools until they are refused.
  const r = await drive(s, FIND, () => (s.shown.some((line) => line.startsWith("Not kept.")) ? SERVER : OTHER_SERVER));
  expect(s.calls.map((c) => c.server)).toContain(OTHER_SERVER);
  // The window is asked anew once the right tools have answered, which is no silence.
  expect(asked(s.stops.at(-1)!).map((c) => c.input.query)).toEqual([expect.stringContaining("after:")]);
  expect(s.stops.at(-1)).not.toContain("No answer was kept");
  expect(r.err).toBe("");
  expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10001"]]);
  expect(waitingIn(s).unfiled.map((o) => o.order)).toEqual(["toyshop.example #TS-10001"]);
});

test("one Gmail connected twice: a search made through the one and its bodies through the other end in the orders", async () => {
  const mails = [mail(3, { subject: "It is on its way", text: "Order number: TS-10777" })];
  const s = world(mails, { more: [{ server: OTHER_SERVER, address: ADDRESS, mails }] });
  const r = await drive(s, FIND, (c) => (c.tool === "search_threads" ? SERVER : OTHER_SERVER));
  expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10777"]]);
});

// Both ask the same window, and the first one's request is still there while the second is asked.
test("two Gmail mailboxes searched in one run: each answer goes to the mailbox it is of, an empty or failed one too", async () => {
  const second = GMAIL_BOX.replace('"gmail"', '"second"').replace(ADDRESS, "bea@gmail.com");
  const toBea = (stops: string[]) => () => (stops.at(-1)!.includes("bea@gmail.com's Gmail") ? OTHER_SERVER : SERVER);
  const bea = (mails: FakeMail[]): Connection => ({ server: OTHER_SERVER, address: "bea@gmail.com", mails });
  const vague = { subject: "It is on its way", text: "Order number: BEA-7777" };

  const s = world([mail(1)], { profile: GMAIL_BOX + second, more: [bea([mail(9, vague)])] });
  const r = await drive(s, FIND, toBea(s.stops));
  expect(r.err).toBe("");
  expect(rows(r.out).map((m) => [m.account, ...m.orders])).toEqual([
    ["second", "BEA-7777"],
    ["gmail", "TS-10001"],
  ]);

  const empty = world([mail(1)], { profile: GMAIL_BOX + second, more: [bea([mail(9, { date: daysAgo(300) })])] });
  const none = await drive(empty, FIND, toBea(empty.stops));
  expect(none.err).toBe("");
  expect(rows(none.out).map((m) => m.account)).toEqual(["gmail"]);

  const gone = world([mail(1)], { profile: GMAIL_BOX + second, more: [bea([mail(9, { ...vague, gone: true })])] });
  expect((await drive(gone, FIND, toBea(gone.stops))).err).toContain("1 message of second/Gmail could not be read");
});

test("of two Gmail mailboxes, the one whose tools fail keeps its own failure, and the other is searched", async () => {
  const second = GMAIL_BOX.replace('"gmail"', '"second"').replace(ADDRESS, "bea@gmail.com");
  const bea: Connection = { server: OTHER_SERVER, address: "bea@gmail.com", mails: [mail(9, { date: daysAgo(300) })] };
  const s = world([mail(1)], { profile: GMAIL_BOX + second, more: [bea] });
  s.gmails[0]!.down = true;
  const r = await drive(s, FIND, () => (s.stops.at(-1)!.includes("bea@gmail.com's Gmail") ? OTHER_SERVER : SERVER));
  expect(r.err).toContain("gmail/Gmail was not searched: Gmail answered: The service is unavailable.");
  expect(r.err).not.toContain("second/Gmail was not searched");
});

test("tools of a third account are sent back with the address still waited on", async () => {
  const second = GMAIL_BOX.replace('"gmail"', '"second"').replace(ADDRESS, "bea@gmail.com");
  const third: Connection = { server: "mcp__claude_ai_Gmail_9f8e7d6c__", address: "cid@gmail.com", mails: [mail(9)] };
  const s = world([mail(1)], { profile: GMAIL_BOX + second, more: [third] });
  const window = asked((await runScript("mail.ts", FIND.slice(1), s.env)).err)[0]!;
  expect(call(s, window, third.server)).toContain(`description names ${ADDRESS} as their account`);
  call(s, window);
  expect(asked((await runScript("mail.ts", FIND.slice(1), s.env)).err)).toEqual([window]);
  expect(call(s, window, third.server)).toContain("description names bea@gmail.com as their account");
});

describe("where no answer can come", () => {
  test("a stop after some of its calls were made does not say that none was", async () => {
    const vague = (n: number) => mail(n, { subject: "It is on its way", text: `Order number: TS-1077${n}` });
    const s = world([vague(1), vague(2)]);
    call(s, asked((await runScript("mail.ts", FIND.slice(1), s.env)).err)[0]!);
    const bodies = asked((await runScript("mail.ts", FIND.slice(1), s.env)).err);
    expect(bodies.length).toBe(2);
    call(s, bodies[0]!);
    const left = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(asked(left.err)).toEqual([bodies[1]!]);
    expect(left.err).not.toContain("No answer was kept");
    expect((await runScript("mail.ts", FIND.slice(1), s.env)).err).toContain("No answer was kept since this was last asked");
  });

  test("with no hook running, the next stop says so", async () => {
    const s = world([mail(1)]);
    await runScript("mail.ts", FIND.slice(1), s.env);
    const r = await runScript("mail.ts", FIND.slice(1), s.env);
    expect(r.err).toContain(
      "No answer was kept since this was last asked: no call was made, or not as it is written above, or with another account's tools.",
    );
    expect(r.err).toContain(`Only if these very calls, made with ${ADDRESS}'s tools, showed their whole answers`);
    expect(r.err).toContain("after an install or an update the user starts a new one");
  });

  // The hook finds the scripts' cache as they do: the XDG rules ignore a relative folder.
  test("a cache folder set to a relative path is ignored by the scripts and the hook alike", async () => {
    const s = world([mail(1)]);
    s.env.XDG_CACHE_HOME = "cache";
    // It is bun's own cache folder too: off, or bun writes it into the working folder.
    s.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = "0";
    const r = await drive(s, FIND);
    expect(rows(r.out).map((m) => m.orders)).toEqual([["TS-10001"]]);
  });

  test("outside Claude Code the mailbox is refused in a line, and the others are searched", async () => {
    const s = world([mail(1)], { profile: GMAIL_BOX + IMAP_BOX });
    fakeBin(
      s.bin,
      "pass-cli",
      `case "$*" in "item view"*) echo '${passItem({ email: "someone@example.test", password: "invented-password" })}';; esac`,
    );
    fakeBin(
      s.bin,
      "himalaya",
      himalayaBin(
        `echo '${JSON.stringify({ envelopes: [{ id: "7", messageId: "7@x", subject: "Your order #MB-20001 has shipped", date: daysAgo(2), from: [{ name: null, email: "a@b.example" }] }], errors: [] })}'`,
      ),
    );
    const r = await runScript("mail.ts", FIND.slice(1), { ...s.env, CLAUDECODE: "" });
    expect(rows(r.out).map((m) => m.orders)).toEqual([["MB-20001"]]);
    expect(r.err).toContain(
      "mail: gmail/Gmail was not searched: mailbox gmail is read through the Gmail connected to the user's Claude account",
    );
    expect(r.err).toContain("not stored for status: a search failed");
  });
});

test("a mailbox of each kind is searched in one run, no server asked before the session's calls are made", async () => {
  const s = world([mail(1)], { profile: GMAIL_BOX + IMAP_BOX });
  fakeBin(
    s.bin,
    "pass-cli",
    `echo "pass-cli" >> "$CALLS"; case "$*" in "item view"*) echo '${passItem({ email: "someone@example.test", password: "invented-password" })}';; esac`,
  );
  fakeBin(
    s.bin,
    "himalaya",
    himalayaBin(
      `echo '${JSON.stringify({ envelopes: [{ id: "7", messageId: "7@x", subject: "Your order #MB-20001 has shipped", date: daysAgo(2), from: [{ name: null, email: "a@b.example" }] }], errors: [] })}'`,
    ),
  );
  await runScript("mail.ts", FIND.slice(1), s.env);
  expect(existsSync(join(s.dir, "calls"))).toBe(false);
  const r = await drive(s, FIND);
  expect(r.err).toBe("");
  expect(
    rows(r.out)
      .flatMap((m) => m.orders)
      .sort(),
  ).toEqual(["MB-20001", "TS-10001"]);
});

describe("one message", () => {
  const PDF = "%PDF-1.4 invoice";
  const withFiles = (files: NonNullable<FakeMail["files"]>): FakeMail => mail(5, { html: "<p>Total $20</p>", files });
  const pdftotext = (s: World): void => fakeBin(s.bin, "pdftotext", `printf 'PDF TEXT' > "$3"`);

  test("invoice saves the first PDF it carries, and its text, and keeps nothing of the message", async () => {
    const s = world([
      withFiles([
        { filename: "logo.png", mimeType: "image/png", bytes: "PNG" },
        { filename: "Invoice 1042.pdf", mimeType: "application/pdf", bytes: PDF },
        { filename: "terms`\n\u202Ex.pdf", mimeType: "application/pdf", bytes: "%PDF-1.4 terms" },
      ]),
    ]);
    pdftotext(s);
    const out = tempDir();
    const r = await drive(s, ["mail.ts", "invoice", "gmail", "Gmail", idOf(5), out]);
    const base = join(out, `gmail-${idOf(5)}`);
    expect(r.err).toBe("");
    expect(r.out.trim().split("\n")).toEqual([
      `${base}.pdf (the first of 2 PDFs attached: "Invoice 1042.pdf", one whose name no call can carry)`,
      `${base}.txt`,
    ]);
    expect(readFileSync(`${base}.pdf`, "utf8")).toBe(PDF);
    expect(s.calls.map((c) => c.tool)).toEqual(["get_message", "download_gmail_attachment"]);
    expect(jobsLeft(s)).toBe(false);
  });

  test("invoice prints a message that carries no PDF", async () => {
    chromium = startFakeChromium();
    const s = world([mail(5, { html: "<p>Total $20</p>" })], { profile: `${GMAIL_BOX}\n[browser]\nchromium = "CHROMIUM"\n` });
    const bin = join(s.dir, "chromium");
    writeFileSync(
      bin,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\nprintf '${new URL(chromium.url).port}\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"\nexec /bin/sleep 30\n`,
    );
    chmodSync(bin, 0o755);
    const profile = join(s.dir, "profile.toml");
    writeFileSync(profile, readFileSync(profile, "utf8").replace("CHROMIUM", bin));
    pdftotext(s);
    const out = tempDir();
    const r = await drive(s, ["mail.ts", "invoice", "gmail", "Gmail", idOf(5), out]);
    expect(r.err).toBe("");
    expect(readFileSync(join(out, `gmail-${idOf(5)}.pdf`), "utf8")).toBe(PRINTED);
  });

  test("a folder with a space in its name comes back in the command as one word", async () => {
    const s = world([withFiles([{ filename: "i.pdf", mimeType: "application/pdf", bytes: PDF }])]);
    pdftotext(s);
    const out = join(tempDir(), "it's my invoices");
    const r = await drive(s, ["mail.ts", "invoice", "gmail", "Gmail", idOf(5), out]);
    expect(r.code).toBe(0);
    expect(readFileSync(join(out, `gmail-${idOf(5)}.pdf`), "utf8")).toBe(PDF);
  });

  test("what came as the PDF and is none, or has a name no call can carry, is left to the user", async () => {
    for (const [file, why] of [
      [{ filename: "i.pdf", mimeType: "application/pdf", bytes: "<html>sign in" }, "is none: save it from Gmail itself"],
      [
        { filename: "a`b`.pdf", mimeType: "application/pdf", bytes: PDF },
        `has a name that no call can carry: call download_gmail_attachment {"messageId": "${idOf(5)}"} yourself, then again with the number`,
      ],
    ] as const) {
      const s = world([withFiles([file])]);
      pdftotext(s);
      const r = await drive(s, ["mail.ts", "invoice", "gmail", "Gmail", idOf(5), tempDir()]);
      expect(r.code).toBe(1);
      expect(r.err).toContain(why);
      expect(r.err).not.toContain("a`b`");
      expect(jobsLeft(s)).toBe(false);
    }
  });

  test("its PDF is taken from the Gmail that gave the message alone", async () => {
    const files = [{ filename: "i.pdf", mimeType: "application/pdf", bytes: PDF }];
    const s = world([withFiles(files)], { more: [{ server: OTHER_SERVER, address: "bea@gmail.com", mails: [withFiles(files)] }] });
    pdftotext(s);
    const args = ["invoice", "gmail", "Gmail", idOf(5), tempDir()];
    call(s, asked((await runScript("mail.ts", args, s.env)).err)[0]!);
    const pdf = asked((await runScript("mail.ts", args, s.env)).err)[0]!;
    expect(pdf.tool).toBe("download_gmail_attachment");
    expect(call(s, pdf, OTHER_SERVER)).toStartWith("Not kept. These Gmail tools are another account's.");
    expect((await drive(s, ["mail.ts", ...args])).code).toBe(0);
  });

  test("eml saves the message, and asks for no file", async () => {
    const s = world([withFiles([{ filename: "i.pdf", mimeType: "application/pdf", bytes: PDF }])]);
    const path = join(tempDir(), "m.eml");
    const r = await drive(s, ["mail.ts", "eml", "gmail", "Gmail", idOf(5), path]);
    expect(r.code).toBe(0);
    expect(readFileSync(path, "utf8")).toContain("<p>Total $20</p>");
    expect(s.calls.map((c) => c.tool)).toEqual(["get_message"]);
  });

  test("a message Gmail does not have, or an id of another kind, is an error and no loop", async () => {
    const s = world([]);
    pdftotext(s);
    const gone = await drive(s, ["mail.ts", "invoice", "gmail", "Gmail", idOf(5), tempDir()]);
    expect(gone.code).toBe(1);
    expect(gone.err.trim()).toBe(
      `mail: Gmail answered: Requested entity was not found. If the tools called were not ${ADDRESS}'s, run this again and call those`,
    );
    expect(jobsLeft(s)).toBe(false);
    const odd = await runScript("mail.ts", ["invoice", "gmail", "Gmail", "42", tempDir()], s.env);
    expect(odd.err.trim()).toBe("mail: 42 is no message of mailbox gmail: `mail.ts find` prints each one's id");
  });
});

test("its mail is never moved: inbox and archive refuse it", async () => {
  const s = world([mail(1)]);
  for (const args of [
    ["inbox", "gmail", "from toyshop.example"],
    ["archive", "gmail", idOf(1)],
  ]) {
    const r = await runScript("mail.ts", args, s.env);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("read through the session's own Gmail tools: its mail is never moved");
  }
});
