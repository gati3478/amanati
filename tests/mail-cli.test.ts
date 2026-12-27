// mail.ts end to end against a fake himalaya that answers per folder and records its argv, with
// fixture profiles and fake password-manager CLIs. The real IMAP servers are never reached.

import { describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fakeBin, himalayaBin, passItem, runScript, tempDir } from "./harness.ts";
import { PRINTED, startFakeChromium } from "./fake-chromium.ts";
import { LOCKED_MARK } from "../plugin/skills/amanati/scripts/managers/credentials.ts";
import { READER_VERSION } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";

const FIXTURES = join(import.meta.dir, "fixtures");
const PERMISSIONS = 0o777;
const OWNER_ONLY = 0o600;
const PAGE_SIZE = 500;
const MAX_PAGES = 20;
const QUERY_MAX = 1024;

const envelope = (id: string, subject: string, date: string, from = "orders@shop.test", messageId: string | null = `${id}@shop.test`) => ({
  id,
  messageId,
  subject,
  date,
  from: [{ name: null, email: from }],
});

// `bodyHits`: per folder, what the body search answers; `unpaged`: every page asked for is the first;
// `damaged`: ids whose listing the client cannot read (null: nor say whose it is).
type Reads = {
  raws?: Record<string, string>;
  failing?: string[];
  locked?: string[];
  slow?: boolean;
  bodyHits?: Record<string, unknown[]>;
  unpaged?: boolean;
  damaged?: (string | null)[];
  gone?: string[]; // ids a move does not find in the folder
};

// How long a `slow` fake `message read` takes, so that reads running together overlap.
const READ_SECONDS = 0.4;
const READ_LOG = '"$CALLS-reads"';

// A raw message of `from` saying `body`.
const raw = (from: string, body: string): string => `From: ${from}\r\nSubject: Update\r\nContent-Type: text/plain\r\n\r\n${body}\r\n`;

const UNREADABLE = "Cannot decode ENVELOPE of the FETCH response";

// Answers `envelope search` for the folder after -m, a page of PAGE_SIZE at a time by the number
// after -p (a query naming a body gets the folder's `bodyHits` instead; one past QUERY_MAX
// characters is refused, as himalaya 3 refuses it), and `message read --raw <id>` from `reads`: a
// listed id's message, a refusal for a `failing` one, the password command's lock mark for a
// `locked` one, an empty message for any other. A read
// logs "start <account> <id>" and "end <account> <id>" to $CALLS-reads; every command is logged to $CALLS.
function himalaya(folders: Record<string, unknown[]>, reads: Reads = {}): string {
  const damaged = (reads.damaged ?? []).map((id) => ({ id, code: "message-unreadable", error: UNREADABLE, sources: [] }));
  // As himalaya 3.0.0 lists a damaged one: a row of nulls, or none when even its id was not read.
  const listed = (envs: unknown[]): unknown[] =>
    (envs as { id: string }[]).map((e) =>
      damaged.some((d) => d.id === e.id) ? { ...e, messageId: null, subject: null, date: null, from: [] } : e,
    );
  const answer = (key: string, envs: unknown[]): string =>
    `  ${JSON.stringify(key)}) echo ${JSON.stringify(JSON.stringify({ envelopes: listed(envs), errors: key.includes("|list|") ? damaged : [] }))};;`;
  const pages = (folder: string, kind: string, envs: unknown[]): string[] =>
    Array.from({ length: Math.ceil(envs.length / PAGE_SIZE) }, (_, i) =>
      answer(`${folder}|${kind}|${i + 1}`, envs.slice(i * PAGE_SIZE, (i + 1) * PAGE_SIZE)),
    );
  const cases = [
    ...Object.entries(folders).flatMap(([folder, envs]) => pages(folder, "list", envs)),
    ...Object.entries(reads.bodyHits ?? {}).flatMap(([folder, envs]) => pages(folder, "body", envs)),
  ].join("\n");
  const messages = Object.entries(reads.raws ?? {})
    .map(([id, text]) => `      ${JSON.stringify(id)}) echo '${rawAnswer(text)}'; return;;`)
    .join("\n");
  const failing = (reads.failing ?? []).map((id) => JSON.stringify(id)).join("|") || '"-"';
  const locked = (reads.locked ?? []).map((id) => JSON.stringify(id)).join("|") || '"-"';
  const gone = (reads.gone ?? []).map((id) => JSON.stringify(id)).join("|") || '"-"';

  return himalayaBin(`echo "$*" >> "$CALLS"
m=""; p=""; prev=""; last=""
for a in "$@"; do if [ "$prev" = "-m" ]; then m="$a"; fi; if [ "$prev" = "-p" ]; then p="$a"; fi; prev="$a"; last="$a"; done
${reads.unpaged ? 'p="1"' : ":"}
kind="list"; case "$last" in *'body:"'*) kind="body";; esac
case "$*" in
  *" message move "*)
    moved=0; left=""
    for a in "$@"; do case "$a" in
      ""|*[!0-9]*) ;;
      ${gone}) left="$left\${left:+,}{\\"id\\":\\"$a\\",\\"code\\":\\"message-not-found\\",\\"error\\":\\"Message not found in the mailbox\\",\\"sources\\":[]}";;
      *) moved=$((moved + 1));;
    esac; done
    if [ -n "$json" ]; then printf '{"count":%s,"queued":false,"errors":[%s]}\\n' "$moved" "$left"; else echo "$moved message(s) successfully moved"; fi
    if [ -n "$left" ]; then exit 3; fi
    exit 0;;
  *" message read "*)
    echo "start $account $last" >> ${READ_LOG}
    ${reads.slow ? `/bin/sleep ${READ_SECONDS}` : ":"}
    echo "end $account $last" >> ${READ_LOG}
    case "$last" in
      ${failing}) refuse "read refused" message-refused; return;;
      ${locked}) refuse "Secret command error: ${LOCKED_MARK} HIMALAYA-OWN-TEXT"; return;;
${messages}
    esac
    echo '{"data":""}'; return;;
esac
if [ "\${#last}" -gt ${QUERY_MAX} ]; then refuse "Query refused" limit-exceeded; return; fi
case "$m|$kind|$p" in
${cases}
  *) echo '{"envelopes":[],"errors":[]}';;
esac`);
}

// A message as a session answers `message read --raw`.
const rawAnswer = (text: string): string => JSON.stringify({ data: Buffer.from(text).toString("base64") });

// 1Password's app answering, and the mailbox's item with its login.
const OP = `echo '{"fields":[{"id":"username","value":"someone@example.test"}]}'`;
// Every mailbox's item at once: its email is one fixture mailbox's login, its user name the other's.
const UNLOCKED_PASS = `echo "pass-cli $*" >> "$CALLS"; case "$*" in "item view"*) echo '${passItem({ email: "someone@example.test", username: "someone@proton.test", password: "invented-password" })}';; esac`;

async function run(profile: string, args: string[], bins: Record<string, string>, home?: string, more: Record<string, string> = {}) {
  const dir = home ?? tempDir();
  for (const [name, body] of Object.entries(bins)) {
    fakeBin(dir, name, body);
  }

  const env = {
    ...more,
    PATH: dir,
    HOME: dir,
    AMANATI_PROFILE: isAbsolute(profile) ? profile : join(FIXTURES, profile),
    CALLS: join(dir, "calls"),
  };
  const ran = await runScript("mail.ts", args, env);
  const calls = existsSync(env.CALLS) ? readFileSync(env.CALLS, "utf8").trim().split("\n") : [];
  const readLog = `${env.CALLS}-reads`;
  const reads = existsSync(readLog) ? readFileSync(readLog, "utf8").trim().split("\n") : [];

  return { ...ran, calls, reads, dir };
}

// A search that reaches back over status's whole mail window, as status --all runs it.
const FULL_SINCE = new Date(Date.now() - 31 * 86_400_000).toISOString().slice(0, 10);
// A day within that window, whose mail status takes up.
const RECENT = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
// What the search stored: beside the ledger, which the profile's [ledger] path may move.
const stored = (dir: string, ledgerFolder = join(".local", "share", "amanati")): unknown => {
  const file = [ledgerFolder, "."].map((folder) => join(dir, folder, "waiting.json")).find(existsSync);
  return file && JSON.parse(readFileSync(file, "utf8"));
};

// A month of mail with no order in it: one message whose subject holds no stem, so nothing prints.
// A search where no folder lists anything is not stored (the test below says why).
const QUIET = { INBOX: [envelope("q1", "Weekly newsletter", "2026-11-10 10:00+00:00")] };

const lines = (out: string) =>
  out
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// The mail client asks for a mailbox's password itself, so the item is held against the mailbox's
// login before the client starts: a forwarder's login named as a mailbox's goes to no mail server.
describe("a mailbox's item that is not its login", () => {
  // The Bridge's item says it is someone else's; the other mailbox's item is its own.
  const PASS = `echo "pass-cli $*" >> "$CALLS"; case "$*" in "item view"*Bridge*) echo '${passItem({ email: "shop-login@example.test", password: "invented-password", urls: ["https://boxette.ge"] })}';; "item view"*) echo '${passItem({ email: "someone@example.test", password: "invented-password" })}';; esac`;
  const REFUSED = "Proton Pass Test/Bridge is not the login of someone@proton.test";
  const asked = (calls: string[]) => calls.filter((c) => !c.startsWith("pass-cli"));

  test("every command on that mailbox stops before the client runs", async () => {
    for (const args of [
      ["find", "--since", FULL_SINCE, "--account", "bridge"],
      ["eml", "bridge", "INBOX", "42", "/nowhere/out.eml"],
      ["inbox", "bridge", "from shop.test"],
      ["archive", "bridge", "7,9"],
    ]) {
      const r = await run("profile-proton.toml", args, { "pass-cli": PASS, himalaya: himalaya({}) });
      expect(r.code).toBe(1);
      expect(r.err).toContain(REFUSED);
      expect(asked(r.calls)).toEqual([]);
    }
  });

  test("a search of every mailbox loses only that one: its folders are named as not searched, the rest are read, and nothing is stored", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], {
      "pass-cli": PASS,
      himalaya: himalaya({ INBOX: [envelope("2", "Your order shipped", "2026-11-12 09:00+00:00")] }),
    });
    expect(r.code).toBe(1);
    expect(r.err).toContain(`mail: bridge/All Mail was not searched: ${REFUSED}`);
    expect(r.err).toContain("1 of 3 searches failed (above); the messages printed are from the rest");
    expect(lines(r.out).map((m) => `${m.account}/${m.mailbox}/${m.id}`)).toEqual(["mail/INBOX/2"]);
    expect(asked(r.calls).some((c) => c.includes("-a bridge"))).toBe(false);
    expect(stored(r.dir)).toBeUndefined();
  });

  test("a command on another mailbox reads only that one's item", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--account", "mail"], {
      "pass-cli": PASS,
      himalaya: himalaya({}),
    });
    expect(r.code).toBe(0);
    expect(r.calls.filter((c) => c.startsWith("pass-cli item"))).toEqual([
      'pass-cli item view --vault-name Test --item-title Mail "main" box --output json',
    ]);
  });
});

describe("find", () => {
  test("merges the profile's mailboxes and folders, oldest first", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({
        INBOX: [envelope("2", "Your order shipped", "2026-11-12 09:00+00:00")],
        Trash: [envelope("1", "Order confirmation", "2026-11-11 09:00+00:00")],
        "All Mail": [envelope("3", "Receipt", "2026-11-13 09:00+00:00")],
      }),
    });

    expect(r.err).toBe("");
    expect(lines(r.out).map((m) => `${m.account}/${m.mailbox}/${m.id}`)).toEqual(["mail/Trash/1", "mail/INBOX/2", "bridge/All Mail/3"]);
    expect(r.calls.filter((c) => c.includes("envelope search"))).toHaveLength(3);
  });

  test("--account limits the search to one mailbox", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--account", "bridge"], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({}),
    });
    const searches = r.calls.filter((c) => c.includes("envelope search"));
    expect(searches).toHaveLength(1);
    expect(searches[0]).toContain("-a bridge");
  });

  test("an unknown account is named", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--account", "nope"], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({}),
    });
    expect(r.err).toMatch(/no mailbox "nope" in the profile/);
  });

  test("a 1Password profile never calls pass-cli", async () => {
    const r = await run("profile-1password.toml", ["find", "--since", FULL_SINCE], {
      op: OP,
      himalaya: himalaya({ INBOX: [envelope("1", "Order", "2026-11-11 09:00+00:00")] }),
    });
    expect(r.err).toBe("");
    expect(lines(r.out)).toHaveLength(1);
  });

  test("a locked session that stays locked ends the run once, before any search", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], {
      "pass-cli": `echo "pass-cli $*" >> "$CALLS"; echo "Error: SessionLocked" >&2; exit 1`,
      himalaya: himalaya({}),
    });

    expect(r.code).toBe(1);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toMatch(/Proton Pass is locked/);
    expect(r.calls.some((c) => c.includes("envelope search"))).toBe(false);
  });

  test("a mailbox holding more than a page is read to its end", async () => {
    const many = Array.from({ length: PAGE_SIZE + 1 }, (_, i) => envelope(String(i), "Order #N1234", "2026-11-11 09:00+00:00"));
    const r = await run("profile-1password.toml", ["find", "--since", FULL_SINCE], { op: OP, himalaya: himalaya({ INBOX: many }) });
    expect(r.err).toBe("");
    expect(lines(r.out)).toHaveLength(PAGE_SIZE + 1);
    expect(r.calls.filter((c) => c.includes("-m INBOX")).map((c) => c.match(/-p (\d+)/)?.[1])).toEqual(["1", "2"]);
    expect(stored(r.dir)).toBeDefined();
  });

  test("a mailbox that never pages to its end is cut, named, and the run is not stored", async () => {
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => envelope(String(i), "Order #N1234", "2026-11-11 09:00+00:00"));
    const r = await run("profile-1password.toml", ["find", "--since", FULL_SINCE], {
      op: OP,
      himalaya: himalaya({ INBOX: full }, { unpaged: true }),
    });
    expect(r.calls.filter((c) => c.includes("-m INBOX"))).toHaveLength(MAX_PAGES);
    expect(r.err).toContain(
      `mail: mail/INBOX holds more than ${PAGE_SIZE * MAX_PAGES} messages since ${FULL_SINCE}, so the oldest are missing: search again with a later --since`,
    );
    expect(r.err).toContain("mail: not stored for status: a listing was cut");
    expect(stored(r.dir)).toBeUndefined();
  });

  // Gmail matches whole subject words and other servers substrings: the server is asked for the
  // window alone and the script matches the subjects, so every server behaves alike.
  test("the listing asks for the window alone, and only subjects holding a term are listed", async () => {
    const r = await run("profile-1password.toml", ["find", "--since", FULL_SINCE], {
      op: OP,
      himalaya: himalaya({
        INBOX: [
          envelope("1", "Shipped: a book", "2026-11-11 09:00+00:00"),
          envelope("2", "Weekly newsletter", "2026-11-12 09:00+00:00"),
          envelope("3", "Your item was despatched", "2026-11-13 09:00+00:00"),
        ],
      }),
    });
    expect(r.err).toBe("");
    expect(lines(r.out).map((m) => m.id)).toEqual(["1", "3"]);
    expect(r.calls.filter((c) => c.includes("envelope search")).every((c) => !c.includes("subject"))).toBe(true);
  });

  test("the generated config is the owner's only and names the profile's servers", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    const config = join(r.dir, ".cache", "amanati", "himalaya.toml");
    expect(statSync(config).mode & PERMISSIONS).toBe(OWNER_ONLY);
    expect(statSync(join(r.dir, ".cache", "amanati")).mode & PERMISSIONS).toBe(0o700);
    expect(readFileSync(config, "utf8")).toContain('imap.server = "imap://127.0.0.1:1143"');
    expect(r.calls.filter((c) => c.endsWith(" repl"))).toContain(`-c ${config} -a mail --json repl`);
  });

  test("find searches the body for an order id the ledger holds", async () => {
    const home = tempDir();
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
    );
    const entry = {
      at: "2026-11-10T10:00:00Z",
      forwarder: "boxette",
      parcel: 1,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 100,
      lines: [{ key: "shop.test #ZZ9AB1 /1", title: "x", qty: 1, paid: 100, declared: 100 }],
    };
    writeFileSync(join(home, "ledger.jsonl"), `${JSON.stringify(entry)}\n`);

    const r = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya(QUIET),
    });
    expect(r.err).toBe("");
    const searches = r.calls.filter((c) => c.includes("envelope search"));
    expect(searches).toHaveLength(6);
    expect(searches.filter((c) => c.endsWith(' (body:"ZZ9AB1")'))).toHaveLength(3);
  });

  test("a message the body search finds is listed whatever its subject says, once", async () => {
    const home = tempDir();
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
    );
    const entry = {
      at: "2026-11-10T10:00:00Z",
      forwarder: "boxette",
      parcel: 1,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 100,
      lines: [{ key: "shop.test #ZZ9AB1 /1", title: "x", qty: 1, paid: 100, declared: 100 }],
    };
    writeFileSync(join(home, "ledger.jsonl"), `${JSON.stringify(entry)}\n`);
    const quiet = envelope("7", "A note from us", "2026-11-12 09:00+00:00");
    const loud = envelope("8", "Order update", "2026-11-13 09:00+00:00");

    const r = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE, "--all"], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({ INBOX: [quiet, loud] }, { bodyHits: { INBOX: [quiet, loud] } }),
    });
    expect(lines(r.out).map((m) => m.id)).toEqual(["7", "8"]);
  });

  test("a body search that never pages to its end is cut too", async () => {
    const home = tempDir();
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
    );
    const entry = {
      at: "2026-11-10T10:00:00Z",
      forwarder: "boxette",
      parcel: 1,
      event: "create",
      trackCode: null,
      currency: "USD",
      declared: 100,
      lines: [{ key: "shop.test #ZZ9AB1 /1", title: "x", qty: 1, paid: 100, declared: 100 }],
    };
    writeFileSync(join(home, "ledger.jsonl"), `${JSON.stringify(entry)}\n`);
    const full = Array.from({ length: PAGE_SIZE }, (_, i) => envelope(String(i), "Order #ZZ9AB1", "2026-11-11 09:00+00:00"));

    const r = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya(QUIET, { bodyHits: { INBOX: full }, unpaged: true }),
    });
    expect(r.err).toContain("mail: not stored for status: a listing was cut");
  });

  test("no ledger file adds no body term", async () => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(QUIET) });
    expect(r.err).toBe("");
    expect(r.calls.filter((c) => c.includes("envelope search"))).toHaveLength(3);
    expect(r.calls.some((c) => c.includes("body"))).toBe(false);
  });

  const brokenLedger = (): string => {
    const home = tempDir();
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
    );
    writeFileSync(join(home, "ledger.jsonl"), "{not json\n");
    return join(home, "profile.toml");
  };

  test("an unreadable ledger warns and searches subjects only", async () => {
    const r = await run(brokenLedger(), ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    expect(r.code).toBe(0);
    expect(r.err).toContain("subjects only");
    expect(r.calls.filter((c) => c.includes("envelope search"))).toHaveLength(3);
    expect(r.calls.some((c) => c.includes("body"))).toBe(false);
  });

  test("--since is checked before the ledger is read", async () => {
    const r = await run(brokenLedger(), ["find", "--since", "2026-13-01"], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/--since wants YYYY-MM-DD/);
    expect(r.err).not.toContain("ledger");
  });

  test("a date in another shape is refused", async () => {
    const r = await run("profile-1password.toml", ["find", "--since", "11/01/2026"], { himalaya: himalaya({}) });
    expect(r.err).toMatch(/--since wants YYYY-MM-DD/);
  });
});

describe("find reads the body of a message whose subject names no order", () => {
  // The mail's day moves with FULL_SINCE: find keeps cache entries from 90 days before --since, so
  // a fixed day would fall out of the cache once FULL_SINCE passed it by 90 days.
  const DAY = `${FULL_SINCE} 09:00+00:00`;
  const IDLESS = "Your parcel has shipped";
  const bins = (folders: Record<string, unknown[]>, reads: Reads) => ({ "pass-cli": UNLOCKED_PASS, himalaya: himalaya(folders, reads) });
  const readCalls = (calls: string[]): string[] => calls.filter((c) => c.includes(" message read "));

  test("(a) an id-less mail is read once and its body's order printed in orders, with no body field", async () => {
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins(
        { INBOX: [envelope("1", IDLESS, `${RECENT} 09:00+00:00`)] },
        { raws: { "1": raw("orders@shop.test", "Order number: M0000000001") } },
      ),
    );
    expect(r.err).toBe("");
    expect(lines(r.out).map((m) => [m.id, m.orders])).toEqual([["1", ["M0000000001"]]]);
    expect(Object.keys(lines(r.out)[0]).sort()).toEqual([
      "account",
      "date",
      "filed",
      "from",
      "fromName",
      "id",
      "mailbox",
      "orders",
      "subject",
    ]);
    expect(readCalls(r.calls)).toHaveLength(1);
    expect(readCalls(r.calls)[0]).toContain("-m INBOX --raw 1");
    expect(JSON.stringify(stored(r.dir))).toContain("shop.test #M0000000001");
  });

  test("(b) a second run answers from the cache: no message read", async () => {
    const home = tempDir();
    const folders = { INBOX: [envelope("1", IDLESS, DAY), envelope("2", IDLESS, DAY)] };
    const reads = {
      raws: { "1": raw("orders@shop.test", "Order number: M0000000001"), "2": raw("orders@shop.test", "Thanks for shopping") },
    };
    const first = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, reads), home);
    expect(readCalls(first.calls)).toHaveLength(2);

    const second = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, reads), home);
    expect(readCalls(second.calls.slice(first.calls.length))).toEqual([]);
    expect(lines(second.out).map((m) => m.orders)).toEqual([["M0000000001"], []]);
  });

  test("(c) a mail whose subject names an order is never read", async () => {
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins(
        { INBOX: [envelope("1", "Order #M0000000002 shipped", DAY)] },
        { raws: { "1": raw("orders@shop.test", "Order number: M0000000001") } },
      ),
    );
    expect(readCalls(r.calls)).toEqual([]);
    expect(lines(r.out).map((m) => m.orders)).toEqual([["M0000000002"]]);
  });

  test("(d) a mail from one of the profile's own addresses is never read and names nothing", async () => {
    const own = [envelope("1", IDLESS, DAY, " Someone@Example.test "), envelope("2", IDLESS, DAY, "someone@proton.test")];
    const raws = {
      "1": raw("someone@example.test", "Order number: M0000000001"),
      "2": raw("someone@proton.test", "Order number: M0000000002"),
    };
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins({ INBOX: [own[0]], "All Mail": [own[1]] }, { raws }));
    expect(readCalls(r.calls)).toEqual([]);
    expect(lines(r.out).map((m) => m.orders)).toEqual([[], []]);
  });

  test("(e) each mailbox is read one message at a time, the mailboxes side by side", async () => {
    const mails = (from: number) => Array.from({ length: 3 }, (_, i) => envelope(String(from + i), IDLESS, DAY));
    const folders = { INBOX: mails(1), "All Mail": mails(4) };
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, { slow: true }));
    expect(readCalls(r.calls)).toHaveLength(6);

    const peakOf = (log: string[]): number => {
      let running = 0;
      return Math.max(...log.map((line) => (running += line.startsWith("start ") ? 1 : -1)));
    };
    expect(["mail", "bridge"].map((account) => peakOf(r.reads.filter((l) => l.includes(` ${account} `))))).toEqual([1, 1]);
    expect(peakOf(r.reads)).toBe(2);
  });

  // Seen 26-12-2026: a sign-in for each question, some hundreds in a few minutes, and Proton Pass refused every login for ten.
  test("a mailbox is signed in to once a run, whatever is asked of it", async () => {
    const mails = Array.from({ length: 5 }, (_, i) => envelope(String(i + 1), IDLESS, DAY));
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins({ INBOX: mails, Trash: mails, "All Mail": mails }, {}),
    );
    expect(readCalls(r.calls)).toHaveLength(10);
    expect(r.calls.filter((c) => c.startsWith("sign-in")).toSorted()).toEqual(["sign-in bridge", "sign-in mail"]);
  });

  test("(f) a failed read is named once per mailbox, the others print, the run is not stored, and the next run tries again", async () => {
    const home = tempDir();
    const folders = {
      INBOX: [envelope("1", IDLESS, DAY), envelope("2", IDLESS, DAY), envelope("3", IDLESS, DAY)],
      "All Mail": [envelope("4", IDLESS, DAY)],
    };
    const reads = { raws: { "3": raw("orders@shop.test", "Order number: M0000000003") }, failing: ["1", "2", "4"] };
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, reads), home);
    expect(r.code).toBe(0);
    expect(r.err).toContain("mail: 2 messages of mail/INBOX could not be read: their orders are unknown");
    expect(r.err).toContain("mail: 1 message of bridge/All Mail could not be read: its orders are unknown");
    expect(r.err.match(/could not be read: /g)).toHaveLength(2);
    expect(r.err).toContain("mail: not stored for status: a message could not be read");
    expect(stored(r.dir)).toBeUndefined();
    expect(lines(r.out).find((m) => m.id === "3").orders).toEqual(["M0000000003"]);

    const again = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, reads), home);
    expect(readCalls(again.calls.slice(r.calls.length))).toHaveLength(3);
  });

  // Until 26-12-2026 one such mail had its whole folder "not searched", every run, for as long as it was in the window.
  test("a mail whose listing the client cannot read is read itself; one that cannot be costs only itself, and is told", async () => {
    const named = envelope("1", IDLESS, DAY);
    const broken = envelope("2", IDLESS, DAY);
    const message = `From: Shop <orders@shop.test>\r\nSubject: ${IDLESS}\r\nDate: ${new Date(`${FULL_SINCE}T10:00:00Z`).toUTCString()}\r\nMessage-ID: <broken-2@shop.test>\r\n\r\nOrder number: M0000000002`;
    const raws = { "1": raw("orders@shop.test", "Order number: M0000000001"), "2": message };
    const folders = { INBOX: [named, broken] };

    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, { raws, damaged: ["2"] }));
    expect(r.err).toBe("");
    expect(lines(r.out).flatMap((m) => m.orders)).toEqual(["M0000000001", "M0000000002"]);
    expect(stored(r.dir)).toBeDefined();

    const lost = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins(folders, { raws, damaged: ["2", null], failing: ["2"] }),
    );
    expect(lost.code).toBe(0);
    expect(lines(lost.out).flatMap((m) => m.orders)).toEqual(["M0000000001"]);
    expect(lost.err).toContain("mail: 2 messages of mail/INBOX could not be read: their orders are unknown");
    expect(lost.err).toContain("mail: not stored for status: a message could not be read");
    expect(stored(lost.dir)).toBeUndefined();

    // One not listed and one listed whose body does not come are two.
    const both = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, { damaged: ["2"], failing: ["1", "2"] }));
    expect(both.err).toContain("mail: 2 messages of mail/INBOX could not be read: their orders are unknown");

    // All there is, unread: the client read the query, so nothing sends the user to doctor.
    const alone = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins({ INBOX: [broken] }, { damaged: ["2"], failing: ["2"] }),
    );
    expect(alone.err).toContain("mail: not stored for status: a message could not be read\n");
  });

  test("(g) nothing a body says beyond its ids reaches stdout, stderr, the stored orders or the cache", async () => {
    const marker = "SECRET-MARKER-ZEBRA";
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins({ INBOX: [envelope("1", IDLESS, DAY)] }, { raws: { "1": raw("orders@shop.test", `Order number: M0000000001 ${marker}`) } }),
    );
    expect(r.out).toContain("M0000000001");
    expect(r.out + r.err).not.toContain(marker);

    const under = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? under(join(dir, e.name)) : [join(dir, e.name)]));
    const files = under(r.dir).filter((f) => !["himalaya", "pass-cli"].includes(f.slice(r.dir.length + 1)));
    expect(files.some((f) => f.endsWith("mail-ids.json"))).toBe(true);
    expect(files.some((f) => f.endsWith("waiting.json"))).toBe(true);
    for (const f of files) {
      expect(readFileSync(f, "utf8")).not.toContain(marker);
    }
  });

  // Review 18-11-2026, M4.
  test("(i) a password manager that locks mid-run stops the reads, says so once in our words, and the run is not stored", async () => {
    const folders = { INBOX: [envelope("1", IDLESS, DAY), envelope("2", IDLESS, DAY), envelope("3", IDLESS, DAY)] };
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, { locked: ["1", "2", "3"] }));
    expect(r.code).toBe(0);
    expect(r.err.match(/mail: the password manager locked during the body reads: unlock it and run again\n/g)).toHaveLength(1);
    expect(r.err).toContain("mail: 3 messages of mail/INBOX could not be read: their orders are unknown");
    expect(r.err).toContain("mail: not stored for status: a message could not be read");
    expect(r.err).not.toContain("HIMALAYA-OWN-TEXT");
    expect(stored(r.dir)).toBeUndefined();
  });

  test("(j) a failed read that is not a lock says nothing of the password manager", async () => {
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins({ INBOX: [envelope("1", IDLESS, DAY)] }, { failing: ["1"] }),
    );
    expect(r.err).not.toContain("password manager");
  });

  // Review 18-11-2026, M5.
  test("(k) an id cache that cannot be written warns once and keeps the run's results", async () => {
    const home = tempDir();
    mkdirSync(join(home, ".cache", "amanati", "mail-ids.json", "in-the-way"), { recursive: true });
    const r = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins(
        { INBOX: [envelope("1", IDLESS, `${RECENT} 09:00+00:00`)] },
        { raws: { "1": raw("orders@shop.test", "Order number: M0000000001") } },
      ),
      home,
    );
    expect(r.code).toBe(0);
    expect(r.err).toBe("mail: the id cache could not be written: bodies will be read again next time\n");
    expect(lines(r.out).map((m) => m.orders)).toEqual([["M0000000001"]]);
    expect(JSON.stringify(stored(r.dir))).toContain("shop.test #M0000000001");
  });

  // Review 18-11-2026, M8: the cache keeps the order-mail window before --since, not just --since on.
  test("(l) a cache entry dated inside the 90 days before --since survives a run and is used", async () => {
    const home = tempDir();
    const before = new Date(Date.parse(FULL_SINCE) - 30 * 86_400_000).toISOString().slice(0, 10);
    const old = `${before} 09:00+00:00`;
    const file = join(home, ".cache", "amanati", "mail-ids.json");
    mkdirSync(join(home, ".cache", "amanati"), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ version: 1, reader: READER_VERSION, entries: { "mail\nold@shop.test": { ids: ["M0000000007"], date: old } } }),
    );
    const folders = { INBOX: [envelope("old", IDLESS, old), envelope("new", IDLESS, DAY)] };
    const first = await run(
      "profile-proton.toml",
      ["find", "--since", FULL_SINCE],
      bins(folders, { raws: { new: raw("orders@shop.test", "Order number: M0000000008") } }),
      home,
    );
    expect(readCalls(first.calls).map((c) => c.split(" ").at(-1))).toEqual(["new"]);
    expect(lines(first.out).map((m) => m.orders)).toEqual([["M0000000007"], ["M0000000008"]]);
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).entries).sort()).toEqual(["mail\nnew@shop.test", "mail\nold@shop.test"]);

    const second = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, {}), home);
    expect(readCalls(second.calls.slice(first.calls.length))).toEqual([]);
    expect(lines(second.out).map((m) => m.orders)).toEqual([["M0000000007"], ["M0000000008"]]);
  });

  test("(h) a message without a message-id is read on every run", async () => {
    const home = tempDir();
    const folders = { INBOX: [envelope("1", IDLESS, DAY, "orders@shop.test", null)] };
    const first = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, {}), home);
    const second = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], bins(folders, {}), home);
    expect(readCalls(first.calls)).toHaveLength(1);
    expect(readCalls(second.calls.slice(first.calls.length))).toHaveLength(1);
  });
});

describe("pdf", () => {
  test("a missing .eml is one line naming it, before any browser starts", async () => {
    const r = await run("profile-1password.toml", ["pdf", "/nowhere/order.eml", "/nowhere/order.pdf"], {});
    expect(r.code).toBe(1);
    expect(r.err.trim().split("\n")).toHaveLength(1);
    expect(r.err).toContain("mail: no message at /nowhere/order.eml");
  });
});

test("himalaya printing something other than JSON is named in one line", async () => {
  const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: "echo oops" });
  expect(r.code).toBe(1);
  expect(r.err).toContain("himalaya did not answer as asked for bridge: no JSON");
  expect(r.err).not.toContain("oops");
  expect(r.err).not.toContain("    at ");
});

test("a mailbox that fails costs only itself: the others print, the failure is named, exit 1", async () => {
  const failing = himalayaBin(`case "$*" in
  *"-a bridge"*) refuse "Bridge is not running";;
  *) echo '{"envelopes":[{"id":"1","messageId":null,"date":"2026-11-10 10:00+00:00","from":[{"name":null,"email":"orders@shop.example"}],"subject":"Your order"}]}';;
esac`);
  const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: failing });
  expect(r.code).toBe(1);
  expect(stored(r.dir)).toBeUndefined();
  expect(r.out.trim().split("\n").length).toBeGreaterThan(0);
  expect(r.out).toContain("orders@shop.example");
  expect(r.err).toContain("bridge/");
  expect(r.err).toContain("Bridge is not running");
});

test("find keeps its time and the unfiled orders for status", async () => {
  const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(QUIET) });
  expect(stored(r.dir)).toEqual({ at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), unfiled: [] });
});

// 27-11-2026: himalaya 3 read the search's `after D` as words to find; every folder listed nothing,
// exit 0, and the empty result was stored, so status said no order waited.
test("a whole search where no folder lists a message is not stored: the query was not read as meant", async () => {
  const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
  expect(r.code).toBe(0);
  expect(stored(r.dir)).toBeUndefined();
  expect(r.err).toContain("mail: not stored for status: no folder listed a message: check that himalaya reads the query (doctor.ts)");
});

test("find folds settled messages (filed, or from a dismissed sender), unless --all, and keeps the unfiled ones for status", async () => {
  const home = tempDir();
  writeFileSync(
    join(home, "profile.toml"),
    `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
  );
  const filed = {
    at: "2026-11-10T10:00:00Z",
    forwarder: "boxette",
    parcel: 7,
    event: "create",
    trackCode: null,
    currency: "USD",
    declared: 100,
    lines: [{ key: "shop.test #ZZ9AB1 /1", title: "x", qty: 1, paid: 100, declared: 100 }],
  };
  const sender = { at: "2026-11-10T10:00:00Z", event: "not-filed", shop: "receipts.digital.test", reason: "digital" };
  writeFileSync(join(home, "ledger.jsonl"), `${JSON.stringify(filed)}\n${JSON.stringify(sender)}\n`);
  const folders = {
    INBOX: [
      envelope("1", "Order #ZZ9AB1 shipped", `${RECENT} 09:00+00:00`),
      envelope("2", "Order #NEW123 confirmed", `${RECENT} 10:00+00:00`),
    ],
  };
  const r = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya(folders),
  });
  expect(lines(r.out).map((m) => [m.id, m.orders, m.filed])).toEqual([["2", ["NEW123"], []]]);
  expect(r.err).toContain(
    `mail: 1 message is settled (filed, dismissed, or from a dismissed sender) and folded: \`mail.ts find --since ${FULL_SINCE} --all\` lists it`,
  );

  const receipt = { INBOX: [...folders.INBOX, envelope("3", "Your receipt", `${RECENT} 11:00+00:00`, "no-reply@receipts.digital.test")] };
  const both = await run(
    join(home, "profile.toml"),
    ["find", "--since", FULL_SINCE],
    { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(receipt) },
    tempDir(),
  );
  expect(lines(both.out).map((m) => m.id)).toEqual(["2"]);
  expect(both.err).toContain(
    `mail: 2 messages are settled (filed, dismissed, or from a dismissed sender) and folded: \`mail.ts find --since ${FULL_SINCE} --all\` lists them`,
  );
  // The command that lists them is the run's own, its mailbox and sender kept.
  const one = await run(
    join(home, "profile.toml"),
    ["find", "--since", FULL_SINCE, "--account", "mail", "--from", "receipts.digital.test"],
    { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(receipt) },
    tempDir(),
  );
  expect(one.err).toContain(`folded: \`mail.ts find --since ${FULL_SINCE} --account mail --from receipts.digital.test --all\` lists it`);
  const { unfiled } = JSON.parse(readFileSync(join(home, "waiting.json"), "utf8"));
  expect(unfiled.map((u: { order: string }) => u.order)).toEqual(["shop.test #NEW123"]);
  const all = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE, "--all"], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya(folders),
  });
  expect(lines(all.out)).toHaveLength(2);
});

test("invoice saves the message's PDF attachment and its text beside it, in one step", async () => {
  const attached = `From: a@shop.test\r\nSubject: Invoice\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=m\r\n\r\n--m\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=i.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from("%PDF-1.4 invoice").toString("base64")}\r\n--m--\r\n`;
  const out = tempDir();
  const r = await run("profile-proton.toml", ["invoice", "mail", "INBOX", "42", out], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya({}, { raws: { "42": attached } }),
    pdftotext: `printf 'INVOICE TEXT' > "$3"`,
  });
  expect(r.err).toBe("");
  expect(readFileSync(join(out, "mail-42.pdf"), "utf8")).toBe("%PDF-1.4 invoice");
  expect(readFileSync(join(out, "mail-42.txt"), "utf8")).toBe("INVOICE TEXT");
  expect(r.out).toContain(join(out, "mail-42.pdf"));
  for (const f of ["mail-42.pdf", "mail-42.txt"]) {
    expect(statSync(join(out, f)).mode & PERMISSIONS).toBe(OWNER_ONLY);
  }
});

test("eml saves the raw message readable by its owner only", async () => {
  const out = join(tempDir(), "m.eml");
  const r = await run("profile-proton.toml", ["eml", "mail", "INBOX", "42", out], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya({}, { raws: { "42": "From: a@shop.test\r\n\r\nbody" } }),
  });
  expect(r.code).toBe(0);
  expect(readFileSync(out, "utf8")).toBe("From: a@shop.test\r\n\r\nbody");
  expect(statSync(out).mode & PERMISSIONS).toBe(OWNER_ONLY);
});

test("a partial search is printed but not stored: status keeps the last whole picture, with its age", async () => {
  const short = await run("profile-proton.toml", ["find", "--since", new Date().toISOString().slice(0, 10)], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya(QUIET),
  });
  expect(short.code).toBe(0);
  expect(stored(short.dir)).toBeUndefined();
  expect(short.err).toContain("mail: not stored for status: --since is less than a month back");

  const one = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--account", "bridge"], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya({}),
  });
  expect(stored(one.dir)).toBeUndefined();
  expect(one.err).toContain("mail: not stored for status: one account searched");

  const many = Array.from({ length: PAGE_SIZE }, (_, i) => envelope(String(i), "Order #N1234", "2026-11-11 09:00+00:00"));
  const full = await run("profile-proton.toml", ["find", "--since", FULL_SINCE], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya({ INBOX: many }, { unpaged: true }),
  });
  expect(stored(full.dir)).toBeUndefined();
  expect(full.err).toContain("mail: not stored for status: a listing was cut");
});

// The script's clock stopped at `now`, in the time zone `zone`.
const clockAt = (now: string, zone: string): Record<string, string> => ({
  BUN_OPTIONS: `--preload ${join(import.meta.dir, "fake-clock.ts")}`,
  FAKE_NOW: now,
  TZ: zone,
});

test("--since a month ago is whole by the machine's own day, however long last month was", async () => {
  // 1:30 AM on 18 Dec in Tbilisi is still 17 Dec in UTC; 15 Feb is 28 days before 15 Mar.
  const cases = [
    { now: "2026-12-17T21:30:00Z", monthAgo: "2026-11-18", dayAfter: "2026-11-19" },
    { now: "2027-03-15T10:00:00Z", monthAgo: "2027-02-15", dayAfter: "2027-02-16" },
  ];
  for (const { now, monthAgo, dayAfter } of cases) {
    const bins = { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(QUIET) };
    const whole = await run("profile-proton.toml", ["find", "--since", monthAgo], bins, undefined, clockAt(now, "Asia/Tbilisi"));
    expect(whole.code).toBe(0);
    expect(whole.err).not.toContain("not stored for status");
    expect(stored(whole.dir)).toMatchObject({ at: new Date(now).toISOString() });

    const short = await run("profile-proton.toml", ["find", "--since", dayAfter], bins, undefined, clockAt(now, "Asia/Tbilisi"));
    expect(stored(short.dir)).toBeUndefined();
    expect(short.err).toContain("mail: not stored for status: --since is less than a month back");
  }
});

// Found 25-12-2026: status lost every order whose newest mail was over a month old, or deleted.
describe("the orders status waits on outlive their mail", () => {
  const FIRST = "2026-11-20T10:00:00Z";
  const LATER = "2027-01-25T10:00:00Z";
  const order = envelope("1", "Order #NEW123 confirmed", "2026-11-13 09:00+00:00");
  const news = envelope("9", "Weekly news", "2027-01-20 09:00+00:00", "news@other.test");
  const NAMED = { order: "shop.test #NEW123", from: "orders@shop.test", subject: "Order #NEW123 confirmed" };

  // A home of its own, whose ledger sits in a folder of its own: the list is kept beside it.
  function world() {
    const home = tempDir();
    const records = join(home, "records");
    mkdirSync(records);
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "records/ledger.jsonl"\n`,
    );
    const waiting = join(records, "waiting.json");
    const find = (
      now: string,
      folders: Record<string, unknown[]>,
      reads: Reads = {},
      args: string[] = [],
      bins: Record<string, string> = {},
    ) =>
      run(
        join(home, "profile.toml"),
        ["find", "--since", now === FIRST ? "2026-10-20" : "2026-12-25", ...args],
        { "pass-cli": UNLOCKED_PASS, himalaya: himalaya(folders, reads), ...bins },
        home,
        clockAt(now, "UTC"),
      );
    return {
      home,
      waiting,
      find,
      ledger: (line: object) => appendFileSync(join(records, "ledger.jsonl"), `${JSON.stringify(line)}\n`),
      listed: (): { order: string; subject: string }[] => JSON.parse(readFileSync(waiting, "utf8")).unfiled,
    };
  }

  test("an order once found stays for status when its mail is old and deleted, in a file beside the ledger only its owner reads", async () => {
    const w = world();
    expect((await w.find(FIRST, { INBOX: [order] })).err).toBe("");
    expect(w.listed()).toEqual([expect.objectContaining(NAMED)]);
    expect(statSync(w.waiting).mode & 0o777).toBe(0o600);

    // The cache cleaned away and the mail gone: the list alone holds the order.
    rmSync(join(w.home, ".cache"), { recursive: true });
    const r = await w.find(LATER, { INBOX: [news] });
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(w.listed()).toEqual([expect.objectContaining(NAMED)]);
    expect(JSON.parse(readFileSync(w.waiting, "utf8")).at).toBe(new Date(LATER).toISOString());
  });

  test("a later mail that names a waiting order is found by its number, whatever its subject says", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const update = envelope("2", "New Fulfillment Date", "2027-01-19 09:00+00:00");
    const r = await w.find(
      LATER,
      { INBOX: [news] },
      { bodyHits: { INBOX: [update] }, raws: { "2": raw("orders@shop.test", "Order number: NEW123") } },
    );
    expect(r.calls.filter((c) => c.includes('body:"NEW123"')).length).toBeGreaterThan(0);
    expect(w.listed()).toEqual([expect.objectContaining({ order: NAMED.order, subject: "New Fulfillment Date" })]);
  });

  // Two security reviews, 25-12-2026: a stranger's "Order #000000" matched the HTML of 98 of a month's 815 messages.
  test("what the number of an order known by its mail alone brings is listed only when it names that order", async () => {
    const junk = envelope("5", "Order #1A1A1A confirmed", "2026-11-13 09:00+00:00", "x@junk.test");
    const letter = envelope("6", "Season's greetings", "2027-01-21 09:00+00:00", "friend@other.test");
    const other = envelope("7", "Thank you", "2027-01-21 10:00+00:00", "till@third.test");
    const update = envelope("2", "New Fulfillment Date", "2027-01-19 09:00+00:00");
    const hits = {
      bodyHits: { INBOX: [letter, other, update] },
      raws: {
        "2": raw("orders@shop.test", "Order number: NEW123"),
        "6": raw("friend@other.test", "color: 1A1A1A"),
        "7": raw("till@third.test", "Order number: ELSE99"),
      },
    };
    const w = world();
    await w.find(FIRST, { INBOX: [order, junk] });
    const r = await w.find(LATER, { INBOX: [news] }, hits);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(lines(r.out).map((m) => m.subject)).toEqual(["New Fulfillment Date"]);
    expect(w.listed().map((o) => o.order)).toEqual([NAMED.order, "junk.test #1A1A1A"]);

    // One the user added by hand is theirs: all its number finds is listed, once.
    const byHand = { order: "shop.test #NEW123", from: "@shop.test", fromName: "", subject: "added by hand", date: "", account: "" };
    const mine = world();
    writeFileSync(mine.waiting, JSON.stringify({ at: FIRST, unfiled: [byHand] }));
    const all = await mine.find(LATER, { INBOX: [news] }, hits);
    expect(lines(all.out).map((m) => m.subject)).toEqual(["New Fulfillment Date", "Season's greetings", "Thank you"]);
  });

  test("a number that much mail holds costs a bounded count of reads, and the rest are said", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const many = Array.from({ length: 43 }, (_, n) => envelope(`m${n}`, "Hello", `2027-01-20 09:${10 + n}+00:00`));
    const r = await w.find(LATER, { INBOX: [news] }, { bodyHits: { INBOX: many } });
    expect(r.reads.filter((l) => l.startsWith("start"))).toHaveLength(40);
    expect(r.err).toBe("mail: 3 messages more hold the number of an order waited on: the next search reads them\n");
    expect(w.listed()).toEqual([expect.objectContaining(NAMED)]);
  });

  test("a search by a mail's number that never pages to its end is cut too, and its run not stored", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const before = readFileSync(w.waiting, "utf8");
    const page = Array.from({ length: PAGE_SIZE }, (_, n) => envelope(`p${n}`, "Hello", "2027-01-20 09:00+00:00"));
    const r = await w.find(LATER, { INBOX: [news] }, { bodyHits: { INBOX: page }, unpaged: true });
    expect(r.err).toContain(`INBOX holds more than ${PAGE_SIZE * MAX_PAGES} messages`);
    expect(r.err).toContain("mail: not stored for status: a listing was cut");
    expect(readFileSync(w.waiting, "utf8")).toBe(before);
  });

  test("a number the ledger holds too, from another shop, is asked for once", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const line = { key: "else.test #NEW123 /1", title: "x", qty: 1, paid: 100, declared: 100 };
    const at = "2027-01-10T10:00:00Z";
    w.ledger({ at, forwarder: "boxette", parcel: 7, event: "create", trackCode: null, currency: "USD", declared: 100, lines: [line] });
    rmSync(join(w.home, "calls"));
    const r = await w.find(LATER, { INBOX: [news] });
    expect(r.calls.filter((c) => c.includes(" -m INBOX ") && c.includes('body:"NEW123"'))).toHaveLength(1);
  });

  test("a message its subject lists stays listed though a mail's number finds it too", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const shipping = envelope("8", "Your parcel is on its way: delivery today", "2027-01-20 11:00+00:00", "info@carrier.test");
    const r = await w.find(LATER, { INBOX: [news, shipping] }, { bodyHits: { INBOX: [shipping] } });
    expect(lines(r.out).map((m) => m.subject)).toEqual([shipping.subject]);
  });

  test("an order filed or dismissed since leaves the list, and its number the search", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order, envelope("3", "Order #OTHER77 confirmed", "2026-11-14 09:00+00:00")] });
    const line = { key: "shop.test #NEW123 /1", title: "x", qty: 1, paid: 100, declared: 100 };
    const at = "2026-01-10T10:00:00Z"; // too old for the ledger's own ids to be searched
    w.ledger({ at, forwarder: "boxette", parcel: 7, event: "create", trackCode: null, currency: "USD", declared: 100, lines: [line] });
    w.ledger({ at, event: "not-filed", order: "shop.test #OTHER77", reason: "a gift" });
    const r = await w.find(LATER, { INBOX: [news] });
    expect(w.listed()).toEqual([]);
    expect(r.calls.filter((c) => c.includes('body:"'))).toEqual([]);
  });

  test("a search that is not whole leaves the list as it was", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const before = readFileSync(w.waiting, "utf8");
    const more = envelope("4", "Order #MORE55 confirmed", "2027-01-20 09:00+00:00");
    await w.find(LATER, { INBOX: [more] }, {}, ["--account", "mail"]);
    expect(readFileSync(w.waiting, "utf8")).toBe(before);
  });

  test("an order added by hand while the search runs is kept", async () => {
    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    const added = { order: "late.test #HAND42", from: "@late.test", fromName: "", subject: "added by hand", date: "", account: "" };
    writeFileSync(join(w.home, "added.json"), JSON.stringify({ at: null, unfiled: [...w.listed(), added] }));
    const himalayaAdding = `/bin/cp "$HOME/added.json" "${w.waiting}"\n${himalaya({ INBOX: [news] })}`;
    await w.find(LATER, {}, {}, [], { himalaya: himalayaAdding });
    expect(w.listed().map((o) => o.order)).toEqual([NAMED.order, added.order]);
  });

  test("a list that cannot be read is said and never written over, and mail is still found", async () => {
    const entry = { from: "x@shop.test", fromName: "", subject: "s", date: "", account: "" };
    const noNumber = JSON.stringify({ at: FIRST, unfiled: [{ ...entry, order: "shop.test NEW123" }] });
    const noSender = JSON.stringify({ at: FIRST, unfiled: [{ order: "shop.test #NEW123" }] });
    for (const broken of ["{", noSender, '{"at":null,"unfiled":[{"order":1}]}', '{"at":1,"unfiled":[]}', "[]", noNumber]) {
      const w = world();
      writeFileSync(w.waiting, broken);
      const r = await w.find(FIRST, { INBOX: [order] });
      expect([r.code, lines(r.out).map((m) => m.orders)]).toEqual([0, [["NEW123"]]]);
      expect(r.err).toContain(`mail: ${w.waiting} cannot be read as the orders status waits on`);
      expect(r.err).toContain("mail: not stored for status: the orders waited on could not be read");
      expect(readFileSync(w.waiting, "utf8")).toBe(broken);
    }

    const w = world();
    await w.find(FIRST, { INBOX: [order] });
    chmodSync(w.waiting, 0o000);
    expect((await w.find(LATER, { INBOX: [news] })).err).toContain("cannot be read as the orders status waits on");
  });

  // Seen 25-12-2026: 49 ledgered orders took 958 of a query's 1,024 characters, and with those
  // waited on every folder refused it.
  test("more orders than one query holds are asked for in several, and every folder is searched", async () => {
    const w = world();
    const ids = Array.from({ length: 90 }, (_, n) => `M${String(n).padStart(10, "0")}`);
    const unfiled = ids.map((id) => ({ ...NAMED, order: `shop.test #${id}`, fromName: "", date: "2026-11-13", account: "mail" }));
    writeFileSync(w.waiting, JSON.stringify({ at: FIRST, unfiled }));
    // The inbox's commands in a log of their own: mailboxes are searched side by side, and long lines of one log mix.
    const inbox = 'case "$*" in *" -m INBOX "*) echo "$*" >> "$CALLS-inbox";; esac';
    const client = himalaya({ INBOX: [news] }).replace("answer() {\n", (start) => `${start}${inbox}\n`);
    const r = await w.find(LATER, {}, {}, [], { himalaya: client });
    expect([r.code, r.err]).toEqual([0, ""]);
    const asked = [...readFileSync(join(w.home, "calls-inbox"), "utf8").matchAll(/body:"([^"]+)"/g)].map((m) => m[1]!);
    expect(asked).toEqual(ids);
  });

  // A review, 25-12-2026: stored as it came, it made a list that no later run could read.
  test("a mail with no date is stored so that the next search reads the list", async () => {
    const w = world();
    const undated = { ...envelope("2", "Order #NEW456 shipped", ""), date: null };
    await w.find(FIRST, { INBOX: [order, undated] });
    expect((await w.find(LATER, { INBOX: [news] })).err).toBe("");
    expect(w.listed().map((o) => o.order)).toEqual([NAMED.order, "shop.test #NEW456"]);
  });

  // 5.13 and before kept the orders in the cache, and showed those of the month before the search.
  test("what the version before stored is taken over by the first search, less the orders it did not show", async () => {
    const w = world();
    const was = (id: string, date: string) => ({ ...NAMED, order: `shop.test #${id}`, fromName: "", date, account: "mail" });
    const state = { mail: { at: FIRST, unfiled: [was("OLD123", "2026-08-13 09:00+00:00"), was("NEW123", "2026-11-13 09:00+00:00")] } };
    mkdirSync(join(w.home, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(w.home, ".cache", "amanati", "state.json"), JSON.stringify(state));
    await w.find(LATER, { INBOX: [news] });
    expect(w.listed().map((o) => o.order)).toEqual([NAMED.order]);
  });

  // It kept an Amazon order under the host that mailed first, with the sender that mailed last.
  test("an Amazon order it stored from two hosts is taken over under the one that mailed last", async () => {
    const w = world();
    const id = "111-0000001-0000001";
    const from = "ship@amazon.test";
    const amazon = {
      order: `gc.email.amazon.test #${id}`,
      from,
      fromName: "",
      subject: `Shipped: #${id}`,
      date: "2026-11-13",
      account: "mail",
    };
    mkdirSync(join(w.home, ".cache", "amanati"), { recursive: true });
    writeFileSync(join(w.home, ".cache", "amanati", "state.json"), JSON.stringify({ mail: { at: FIRST, unfiled: [amazon] } }));
    await w.find(LATER, { INBOX: [news] });
    expect(w.listed()).toEqual([{ ...amazon, order: `amazon.test #${id}` }]);
  });
});

test("--from lists one sender's mail in every folder searched, whatever its subject, and is never stored", async () => {
  const fromName = (e: ReturnType<typeof envelope>, name: string) => ({ ...e, from: [{ name, email: e.from[0]!.email }] });
  const folders = {
    INBOX: [
      envelope("1", "Weekly news", "2026-11-12 10:00+00:00", "news@other.test"),
      envelope("2", "Thanks for your support!", "2026-11-13 10:00+00:00", "hello@fangamer.test"),
    ],
    Trash: [fromName(envelope("3", "A little something", "2026-11-14 10:00+00:00", "team@relay.test"), "Fangamer")],
    "All Mail": [envelope("4", "Order #N1234 shipped", "2026-11-15 10:00+00:00", "orders@shop.test")],
  };
  // A ledgered order another sender's mail names: the body search would list it, so --from asks none.
  const home = tempDir();
  writeFileSync(
    join(home, "profile.toml"),
    `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[ledger]\npath = "ledger.jsonl"\n`,
  );
  const line = { key: "shop.test #ZZ9AB1 /1", title: "x", qty: 1, paid: 100, declared: 100 };
  const entry = { at: `${FULL_SINCE}T10:00:00Z`, forwarder: "boxette", parcel: 1, event: "create", trackCode: null, currency: "USD" };
  writeFileSync(join(home, "ledger.jsonl"), `${JSON.stringify({ ...entry, declared: 100, lines: [line] })}\n`);
  const naming = envelope("5", "A note from us", "2026-11-16 10:00+00:00", "billing@shop.test");
  const r = await run(join(home, "profile.toml"), ["find", "--since", FULL_SINCE, "--from", "FANGAMER"], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya(folders, { bodyHits: { "All Mail": [naming] } }),
  });
  expect(r.code).toBe(0);
  expect(
    r.out
      .trim()
      .split("\n")
      .map((line) => [JSON.parse(line).mailbox, JSON.parse(line).id]),
  ).toEqual([
    ["INBOX", "2"],
    ["Trash", "3"],
  ]);
  expect(r.calls.filter((c) => c.includes('body:"'))).toEqual([]);
  expect(stored(r.dir)).toBeUndefined();
  expect(r.err).toContain("mail: not stored for status: one sender searched");

  const blank = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--from", " "], { "pass-cli": UNLOCKED_PASS });
  expect(blank.code).not.toBe(0);
  expect(blank.err).toContain("--from takes part of a sender's address or name");
});

test("--from a shop's host finds its mail sent through a store platform's relay, by the display name", async () => {
  const fromName = (e: ReturnType<typeof envelope>, name: string) => ({ ...e, from: [{ name, email: e.from[0]!.email }] });
  const folders = {
    INBOX: [
      fromName(envelope("1", "Order #1836 confirmed", "2026-11-12 10:00+00:00", "store+1001@t.shopifyemail.com"), "Gadget Hub"),
      fromName(envelope("2", "Order #77 confirmed", "2026-11-13 10:00+00:00", "store+1002@t.shopifyemail.com"), "Other Shop"),
      fromName(envelope("3", "Order #5 confirmed", "2026-11-14 10:00+00:00", "store+1003@t.shopifyemail.com"), "ZEB"),
      envelope("4", "News from us", "2026-11-15 10:00+00:00", "hello@gadgethub.test"),
      // Not a relay: a display name alone names no host.
      fromName(envelope("5", "Gadget Hub deals", "2026-11-16 10:00+00:00", "deals@aggregator.test"), "Gadget Hub"),
    ],
  };
  const ids = async (from: string) => {
    const r = await run("profile-proton.toml", ["find", "--since", FULL_SINCE, "--from", from], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya(folders),
    });
    expect(r.code).toBe(0);
    return r.out
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line).id);
  };

  expect(await ids("gadgethub.test")).toEqual(["1", "4"]);
  // Through a relay the name may be the brand's start, as the order matcher reads it: "ZEB" names zebtec.test.
  expect(await ids("ZebTec.test")).toEqual(["3"]);
  // Not a host: part of the address or the name, as before; a relay's brand-start match is a host's alone.
  expect(await ids("gadget hub")).toEqual(["1", "5"]);
  expect(await ids("zebtec")).toEqual([]);
});

const RECEIPT = "From: a@shop.test\r\nSubject: Your receipt\r\nContent-Type: text/html\r\n\r\n<p>Total $20</p>";

// pdftotext reads a scan without a word: exit 0, and a text file of one form feed (26.12.0, seen 27-12-2026).
test("invoice says when the PDF holds no text", async () => {
  const scan = `From: a@shop.test\r\nSubject: Invoice\r\nMIME-Version: 1.0\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=i.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from("%PDF-1.4 scan").toString("base64")}\r\n`;
  const out = tempDir();
  const r = await run("profile-proton.toml", ["invoice", "mail", "INBOX", "42", out], {
    "pass-cli": UNLOCKED_PASS,
    himalaya: himalaya({}, { raws: { "42": scan } }),
    pdftotext: `printf '\\f' > "$3"`,
  });
  expect(r.code).toBe(0);
  expect(r.err.trim()).toBe("mail: the PDF holds no text, as a scan does: read the PDF itself");
  expect(r.out.trim().split("\n")).toEqual([join(out, "mail-42.pdf"), join(out, "mail-42.txt")]);
});

test("invoice prints a message with no PDF attached, and reads the print's text", async () => {
  const chromium = startFakeChromium();
  try {
    const home = tempDir();
    const bin = join(home, "chromium");
    writeFileSync(
      bin,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\nprintf '${new URL(chromium.url).port}\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"\nexec /bin/sleep 30\n`,
    );
    chmodSync(bin, 0o755);
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[browser]\nchromium = "${bin}"\n`,
    );
    const out = tempDir();
    const r = await run(join(home, "profile.toml"), ["invoice", "mail", "INBOX", "43", out], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({}, { raws: { "43": RECEIPT } }),
      pdftotext: `printf 'PRINTED TEXT' > "$3"`,
    });
    expect(r.err).toBe("");
    expect(readFileSync(join(out, "mail-43.pdf"), "utf8")).toBe(PRINTED);
    expect(readFileSync(join(out, "mail-43.txt"), "utf8")).toBe("PRINTED TEXT");
  } finally {
    chromium.stop();
  }
});

test("invoice prints with the first browser found where the profile's is not there", async () => {
  const chromium = startFakeChromium();
  try {
    const home = tempDir();
    const bin =
      process.platform === "darwin"
        ? join(home, "Applications", "Google Chrome.app", "Contents", "MacOS", "Google Chrome")
        : join(home, "google-chrome-stable");
    mkdirSync(join(bin, ".."), { recursive: true });
    writeFileSync(
      bin,
      `#!/bin/sh\nfor a in "$@"; do case "$a" in --user-data-dir=*) d="\${a#--user-data-dir=}";; esac; done\nprintf '${new URL(chromium.url).port}\\n/devtools/browser/x\\n' > "$d/DevToolsActivePort"\nexec /bin/sleep 30\n`,
    );
    chmodSync(bin, 0o755);
    writeFileSync(
      join(home, "profile.toml"),
      `${readFileSync(join(FIXTURES, "profile-proton.toml"), "utf8")}\n[browser]\nchromium = "/nonexistent/chromium"\n`,
    );
    const out = tempDir();
    const r = await run(
      join(home, "profile.toml"),
      ["invoice", "mail", "INBOX", "43", out],
      {
        "pass-cli": UNLOCKED_PASS,
        himalaya: himalaya({}, { raws: { "43": RECEIPT } }),
        pdftotext: `printf 'PRINTED TEXT' > "$3"`,
      },
      home,
      { AMANATI_APPLICATIONS: join(home, "Applications") },
    );
    expect(r.err).toBe("");
    expect(readFileSync(join(out, "mail-43.pdf"), "utf8")).toBe(PRINTED);
  } finally {
    chromium.stop();
  }
});

describe("inbox and archive", () => {
  test("inbox lists what the inbox's search matches", async () => {
    const r = await run("profile-proton.toml", ["inbox", "bridge", "from shop.test"], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya({ INBOX: [envelope("7", "Your order", "2026-11-12 09:00+00:00")] }),
    });

    expect(r.err).toBe("");
    expect(lines(r.out)).toEqual([{ id: "7", date: "2026-11-12 09:00+00:00", from: "orders@shop.test", subject: "Your order" }]);
    expect(r.calls.find((c) => c.includes("envelope search"))).toContain("-m INBOX");
  });

  test("inbox tells how many it could not list", async () => {
    const r = await run("profile-proton.toml", ["inbox", "bridge", "from shop.test"], {
      "pass-cli": UNLOCKED_PASS,
      himalaya: himalaya(
        { INBOX: [envelope("7", "Your order", "2026-11-12 09:00+00:00"), envelope("8", "Your order", "2026-11-12 09:00+00:00")] },
        { damaged: ["8"], failing: ["8"] },
      ),
    });
    expect(lines(r.out).map((m) => m.id)).toEqual(["7"]);
    expect(r.err.trim()).toBe("mail: 1 more could not be read, so it is not listed");
  });

  // A connection lost after the move leaves the ids naming no message: the same move sent again would fail, or move others.
  test("a move whose answer was lost is never sent again", async () => {
    const lost = himalayaBin(`echo "$*" >> "$CALLS"; refuse "IMAP server closed the connection"`);
    const r = await run("profile-proton.toml", ["archive", "bridge", "7,9"], { "pass-cli": UNLOCKED_PASS, himalaya: lost });
    expect(r.code).toBe(1);
    expect(r.err).toContain("IMAP server closed the connection");
    expect(r.calls.filter((c) => c.includes("message move"))).toHaveLength(1);
    expect(r.calls.filter((c) => c.endsWith(" repl"))).toEqual([]);
  });

  test("archive moves the ids from the inbox to the mailbox's archive folder", async () => {
    const r = await run("profile-proton.toml", ["archive", "bridge", "7,9"], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    expect(r.err).toBe("");
    expect(r.out.trim()).toBe("2 moved from bridge/INBOX to Archive");
    expect(r.calls.filter((c) => c.includes("message move"))).toEqual([
      `-c ${join(r.dir, ".cache", "amanati", "himalaya.toml")} -a bridge message move --json -f INBOX -t Archive 7 9`,
    ]);
  });

  // himalaya 3.0.0 moves the ones still there and exits 3 (seen 27-12-2026).
  test("a message no longer in the inbox leaves the others to move, and is named", async () => {
    const bins = { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}, { gone: ["9", "11"] }) };
    const some = await run("profile-proton.toml", ["archive", "bridge", "7,9,11"], bins);
    expect(some.out.trim()).toBe("1 moved from bridge/INBOX to Archive");
    expect(some.err.trim()).toBe("mail: 9, 11 not moved: no longer in bridge/INBOX");
    expect(some.code).toBe(1);

    const none = await run("profile-proton.toml", ["archive", "bridge", "9"], bins);
    expect(none.out).toBe("");
    expect(none.err.trim()).toBe("mail: 9 not moved: no longer in bridge/INBOX");
    expect(none.code).toBe(1);
  });

  test("an id given twice is one message", async () => {
    const r = await run("profile-proton.toml", ["archive", "bridge", "7,9,7"], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    expect([r.out.trim(), r.err, r.code]).toEqual(["2 moved from bridge/INBOX to Archive", "", 0]);
    expect(r.calls.find((c) => c.includes("message move"))).toEndWith(" -t Archive 7 9");
  });

  test("a message left for another reason is said with it, and an answer that does not account for every message is never read as moved", async () => {
    const answering = (said: string, code: number) =>
      run("profile-proton.toml", ["archive", "bridge", "7,9"], {
        "pass-cli": UNLOCKED_PASS,
        himalaya: himalayaBin(`echo '${said}'; exit ${code}`),
      });
    const left = [
      { id: "7", code: null, error: "Cannot move message 7", sources: ["NO over quota"] },
      { id: "9", code: "message-not-found", error: "Message not found", sources: [] },
    ];
    const some = await answering(JSON.stringify({ count: 0, queued: false, errors: left }), 3);
    expect([some.out, some.err.trim(), some.code]).toEqual([
      "",
      "mail: 9 not moved: no longer in bridge/INBOX; 7 not moved: Cannot move message 7: NO over quota",
      1,
    ]);

    const unclear = [
      "2 message(s) successfully moved",
      { errors: [] },
      { count: 0, errors: [] },
      { count: 1, errors: [] },
      { count: 2, queued: true, errors: [] },
      { count: 1, errors: [{ id: null, code: null, error: "Cannot move a message", sources: [] }] },
    ].map((a) => (typeof a === "string" ? a : JSON.stringify(a)));
    for (const said of unclear) {
      const unread = await answering(said, 0);
      expect([unread.out, unread.err.trim(), unread.code]).toEqual([
        "",
        `mail: himalaya did not say what it moved (${said}): look in bridge/INBOX before moving again`,
        1,
      ]);
    }
  });

  test("a mailbox with no archive folder is never touched", async () => {
    for (const args of [
      ["archive", "mail", "7"],
      ["inbox", "mail", "from shop.test"],
    ]) {
      const r = await run("profile-proton.toml", args, { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
      expect(r.err).toMatch(/mailbox "mail" has no archive folder/);
      expect(r.calls.filter((c) => !c.startsWith("pass-cli"))).toEqual([]);
    }
  });

  test("an id that is not a message id is refused before anything moves", async () => {
    const r = await run("profile-proton.toml", ["archive", "bridge", "7,x"], { "pass-cli": UNLOCKED_PASS, himalaya: himalaya({}) });
    expect(r.err).toMatch(/comma-separated; got 7,x/);
    expect(r.calls.filter((c) => c.includes("message move"))).toEqual([]);
  });
});
