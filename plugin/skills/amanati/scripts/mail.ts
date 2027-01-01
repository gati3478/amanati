#!/usr/bin/env -S bun --no-env-file --config=/dev/null
// mail.ts — order and shipping mail across the profile's mailboxes, through the himalaya IMAP
// client, or for a mailbox read through the session's own Gmail tools through those (gmail-find.ts: a
// run stops with the calls it needs, and is run again): read-only, save `archive`, which moves a received order's mail out of an inbox. himalaya's config is generated from the profile on every run
// (profile.ts), and each password is a command it runs against the profile's password manager.
//
//   mail.ts find --since YYYY-MM-DD [--account NAME]   one JSON line per message, oldest first
//                [--from TEXT]                          (--from: one sender's mail, every subject)
//   mail.ts eml <account> <mailbox> <id> <out.eml>     saves one raw message
//   mail.ts pdf <in.eml> <out.pdf>                     prints a saved message to an A4 PDF, the
//                                                      invoice for a shop that mails none
//   mail.ts inbox <account> <query>                    what `archive` could move: the inbox's matches
//                                                      (himalaya 3's query: `body:1234567 or from:@shop.com`;
//                                                      terms side by side are all required)
//   mail.ts archive <account> <id,id,…>                moves them to the mailbox's archive folder

import { chmodSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openTab, printPage, withTab } from "./browser/browser.ts";
import { launchHeadless } from "./browser/browser-launch.ts";
import { die, parseArgs, runMain, type Shape } from "./core/cli.ts";
import { emailToHtml, pdfAttachments } from "./mail/eml.ts";
import { OWNER_FILE, writeOwnerOnly } from "./core/files.ts";
import { run } from "./core/proc.ts";
import { markFound, ordersOf, stillUnfiled, type UnfiledOrder } from "./mail/mail-orders.ts";
import {
  bodyQueries,
  checkSince,
  daysBefore,
  type Envelope,
  listAll,
  monthBack,
  monthStart,
  MAX_PAGES,
  merge,
  ORDER_MAIL_WINDOW_DAYS,
  PAGE_SIZE,
  senderMatches,
  windowQuery,
} from "./mail/mail-search.ts";
import { parseBody, readBodies } from "./mail/mail-bodies.ts";
import { numbersToAsk, waitingOrders } from "./mail/mail-waiting.ts";
import { subjectMatches } from "./mail/mail-words.ts";
import { readWaiting, updateWaiting } from "./mail/waiting-store.ts";
import { ParcelError } from "./core/errors.ts";
import { recentOrderIds, type Dismissal, type LedgerEntry } from "./ledger/ledger-format.ts";
import { readDismissals, readLedger } from "./ledger/ledger-store.ts";
import { writePrivate } from "./core/cache.ts";
import { CONFIG_FILE, MailboxSession, moveMessages, sessionsOn } from "./mail/mail-driver.ts";
import { type ImapMailbox, loadProfile, overImap, type Profile, throughGmail } from "./core/profile.ts";
import { doneInGmail, findInGmail, mailInGmail } from "./mail/gmail-find.ts";
import { Owed, sweepJobs } from "./mail/gmail-ask.ts";
import { GMAIL_FOLDER } from "./mail/gmail-read.ts";
import { himalayaConfig } from "./mail/himalaya-config.ts";
import { headlessBrowser } from "./setup/checks.ts";
import { install } from "./setup/machine.ts";
import { ensureMailboxes, ensureSignedIn, mailboxItem } from "./managers/secrets.ts";

const MESSAGE_ID = /^\d+$/; // an IMAP UID, as himalaya prints it

const USAGE: Record<string, Shape> = {
  find: {
    args: [],
    flags: ["--all"],
    options: { "--since": "YYYY-MM-DD", "--account": "name", "--from": "part of the sender" },
    required: ["--since"],
  },
  invoice: { args: ["account", "mailbox", "id", "dir"], flags: [] },
  eml: { args: ["account", "mailbox", "id", "out.eml"], flags: [] },
  pdf: { args: ["in.eml", "out.pdf"], flags: [] },
  inbox: { args: ["account", "query"], flags: [] },
  archive: { args: ["account", "ids"], flags: [] },
};

// The profile's mailboxes as himalaya's config, owner-only: it names servers and accounts.
function writeConfig(profile: Profile): string {
  return writePrivate(CONFIG_FILE, himalayaConfig(profile));
}

// The ledger only widens the search and marks what is filed: one that cannot be read leaves the
// subject terms and marks nothing, with a warning.
function safeLedgerRead(profile: Profile): { ledger: Map<string, LedgerEntry>; dismissed: Dismissal[] } {
  try {
    return { ledger: readLedger(profile.ledgerPath), dismissed: readDismissals(profile.ledgerPath) };
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    console.error(`mail: ${e.message}; searching subjects only`);
    return { ledger: new Map(), dismissed: [] };
  }
}

// The orders status waits on; null, with a warning, for a list that cannot be read: mail is still
// found, and nothing is stored.
function safeWaitingRead(profile: Profile): UnfiledOrder[] | null {
  try {
    return readWaiting(profile.ledgerPath).unfiled;
  } catch (e) {
    if (!(e instanceof ParcelError)) {
      throw e;
    }

    console.error(`mail: ${e.message}`);
    return null;
  }
}

// The outcome of one mailbox's work, as Promise.allSettled gives it; a run that waits on the session stops whole.
function settle<T>(work: () => T): PromiseSettledResult<T> {
  try {
    return { status: "fulfilled", value: work() };
  } catch (reason) {
    if (reason instanceof Owed) {
      throw reason;
    }

    return { status: "rejected", reason };
  }
}

const NO_MAILBOXES = "no mailbox is set up to search: `setup.ts add mailbox <address>` adds one, and an invoice PDF handed over needs none";

async function find(profile: Profile, since: string, only: string | null, all: boolean, sender: string | null): Promise<void> {
  // Before the ledger is read, so a mistyped day says only that; the queries check their own for any caller.
  checkSince(since);
  if (sender?.trim() === "") {
    die("--from takes part of a sender's address or name");
  }

  const { ledger, dismissed } = safeLedgerRead(profile);
  const open = stillUnfiled(ledger, dismissed);
  const waited = safeWaitingRead(profile);
  const window = windowQuery(since);
  // One sender's mail is its listing alone: the body search would add other senders'.
  const { named, told } = numbersToAsk((waited ?? []).filter(open));
  const known = new Set([...recentOrderIds(ledger, since, ORDER_MAIL_WINDOW_DAYS), ...named]);
  const queries = (ids: string[]): string[] => (sender === null ? bodyQueries(since, ids) : []);
  const bodies = queries([...known]);
  const toldBodies = queries(told.filter((id) => !known.has(id)));
  const mailboxes = only ? profile.mailboxes.filter((m) => m.name === only) : profile.mailboxes;
  if (!mailboxes.length) {
    die(only ? `no mailbox "${only}" in the profile` : NO_MAILBOXES);
  }

  const viaImap = mailboxes.filter(overImap);
  const viaGmail = mailboxes.filter(throughGmail);
  const own = profile.mailboxes.map((m) => m.user);
  const keepFrom = daysBefore(since, ORDER_MAIL_WINDOW_DAYS);
  const isWanted = (e: Envelope): boolean => (sender === null ? subjectMatches(e.subject) : senderMatches(e, sender));

  // Before any server is asked: while the session has calls to make, this run only names them.
  const [knownIds, toldIds] = sender === null ? [[...known], told.filter((id) => !known.has(id))] : [[], []];
  const inGmail = viaGmail.map((box) =>
    settle(() => findInGmail(box, { since, known: knownIds, told: toldIds, wanted: isWanted, own, keepFrom })),
  );

  const searches = [
    ...viaImap.flatMap((m) => m.search.map((mailbox) => ({ account: m.name, mailbox }))),
    ...viaGmail.map((m) => ({ account: m.name, mailbox: GMAIL_FOLDER })),
  ];

  // Each mailbox's session reads its password: one check that the manager answers, before them, and
  // each mailbox's item held against its login, which its own searches wait on.
  if (viaImap.length) {
    await ensureSignedIn(profile.secrets);
  }

  const held = new Map(viaImap.map((m) => [m.name, mailboxItem(profile.secrets, m)]));
  await using sessions = sessionsOn(
    writeConfig(profile),
    viaImap.map((m) => m.name),
  );

  // Each search stands alone: a mailbox that fails (Bridge not running, an item that is not its
  // login) costs only its own messages.
  let cut = false;
  const fromServers = await Promise.allSettled(
    searches.slice(0, searches.length - viaGmail.length).map(async ({ account, mailbox }) => {
      await held.get(account);
      const session = sessions.of(account);
      const listed = await listAll((page) => session.search(mailbox, window, page));
      const hits = async (asked: string[]): Promise<Awaited<ReturnType<typeof listAll>>[]> => {
        const lists: Awaited<ReturnType<typeof listAll>>[] = [];
        for (const query of asked) {
          lists.push(await listAll((page) => session.search(mailbox, query, page)));
        }

        return lists;
      };
      const byKnown = await hits(bodies);
      const byTold = await hits(toldBodies);

      if ([listed, ...byKnown, ...byTold].some((l) => l.cut)) {
        console.error(
          `mail: ${account}/${mailbox} holds more than ${PAGE_SIZE * MAX_PAGES} messages since ${since}, so the oldest are missing: search again with a later --since`,
        );
        cut = true;
      }

      return {
        account,
        mailbox,
        listed: listed.envelopes.length + listed.unread,
        // The window's own: a body search finds none it does not hold.
        unread: listed.unread,
        envelopes: [...listed.envelopes.filter(isWanted), ...byKnown.flatMap((l) => l.envelopes)],
        byTold: byTold.flatMap((l) => l.envelopes),
      };
    }),
  );
  const settled = [
    ...fromServers,
    ...inGmail.map((s, i) =>
      s.status === "rejected" ? s : { ...s, value: { ...s.value, account: viaGmail[i]!.name, mailbox: GMAIL_FOLDER } },
    ),
  ];
  const leftInGmail = inGmail.flatMap((s) => (s.status === "fulfilled" ? [s.value.later] : [])).reduce((a, b) => a + b, 0);
  for (const [i, box] of viaGmail.entries()) {
    const s = inGmail[i]!;
    if (s.status === "fulfilled" && s.value.cut) {
      console.error(
        `mail: ${box.name}/${GMAIL_FOLDER} holds more mail since ${since} than one search lists, so the oldest is missing: search again with a later --since`,
      );
      cut = true;
    }
  }

  const batches = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  const seen = merge([...batches, ...batches.map((b) => ({ ...b, envelopes: b.byTold, told: true }))]);
  const read = await readBodies(
    own,
    seen,
    keepFrom,
    {
      // A body of Gmail's that was read is in the cache by now: one that is not there could not be.
      read: (m) =>
        viaGmail.some((box) => box.name === m.account)
          ? Promise.reject(new ParcelError("Gmail did not give this message"))
          : sessions.of(m.account).raw(m.mailbox, m.id),
      parse: parseBody,
    },
    process.env,
  );
  // `read.found` is in the order of `seen`.
  const found = read.found.filter((f, n) => !seen[n]!.told || ordersOf(f).some((id) => told.includes(id)));
  const { messages, unfiled } = markFound(found, ledger, dismissed);
  const folded = all ? [] : messages.filter((m) => m.settled);
  for (const m of messages.filter((m) => !folded.includes(m))) {
    console.log(
      JSON.stringify({
        account: m.account,
        mailbox: m.mailbox,
        id: m.id,
        date: m.date,
        from: m.from,
        fromName: m.fromName,
        subject: m.subject,
        orders: m.orders,
        filed: m.filed,
      }),
    );
  }

  if (folded.length) {
    const one = folded.length === 1;
    // The run's own command, so a run started by another (status --all) names one that lists them.
    const again = [
      "mail.ts find --since",
      since,
      ...(only ? ["--account", only] : []),
      ...(sender === null ? [] : ["--from", sender]),
      "--all",
    ];
    console.error(
      `mail: ${folded.length} message${one ? " is" : "s are"} settled (filed, dismissed, or from a dismissed sender) and folded: \`${again.join(" ")}\` lists ${one ? "it" : "them"}`,
    );
  }

  if (read.locked) {
    console.error("mail: the password manager locked during the body reads: unlock it and run again");
  }

  const unreadable = new Map(read.unreadable);
  for (const { account, mailbox, unread } of batches.filter((b) => b.unread)) {
    const where = `${account}/${mailbox}`;
    unreadable.set(where, (unreadable.get(where) ?? 0) + unread);
  }

  for (const [where, count] of unreadable) {
    console.error(
      `mail: ${count} message${count === 1 ? " of" : "s of"} ${where} could not be read: ${count === 1 ? "its orders are" : "their orders are"} unknown`,
    );
  }

  const later = read.later + leftInGmail;
  if (later) {
    const one = later === 1;
    console.error(
      `mail: ${later} message${one ? "" : "s"} more hold${one ? "s" : ""} the number of an order waited on: the next search reads ${one ? "it" : "them"}`,
    );
  }

  if (read.cacheUnwritten) {
    console.error("mail: the id cache could not be written: bodies will be read again next time");
  }

  // status reads the stored unfiled orders as the whole picture, so only a whole search is stored.
  const failed = settled.flatMap((s, i) => (s.status === "rejected" ? [{ search: searches[i]!, reason: s.reason }] : []));
  // No folder listing one message in a month is a query himalaya read as something else, as its
  // 2-to-3 change did on 27-11-2026: stored, it would say no order waits.
  const silent = batches.length > 0 && batches.every((b) => b.listed === 0);
  const partial = [
    only && "one account searched",
    sender !== null && "one sender searched",
    silent && (viaImap.length ? "no folder listed a message: check that himalaya reads the query (doctor.ts)" : "Gmail listed no message"),
    since > monthBack(new Date()) && "--since is less than a month back",
    cut && "a listing was cut",
    failed.length && "a search failed",
    unreadable.size && "a message could not be read",
    waited === null && "the orders waited on could not be read",
  ].filter(Boolean);
  if (partial.length) {
    console.error(`mail: not stored for status: ${partial.join(", ")}`);
  } else {
    // Gmail's part is of the moment its first call was asked for, over how many runs it took.
    const at = new Date(Math.min(Date.now(), ...inGmail.flatMap((s) => (s.status === "fulfilled" ? [s.value.asOf] : []))));
    updateWaiting(profile.ledgerPath, (held) => ({
      at: at.toISOString(),
      unfiled: waitingOrders(held.unfiled.filter(open), unfiled, monthStart(at)),
    }));
  }

  viaGmail.forEach(doneInGmail);

  for (const { search, reason } of failed) {
    if (!(reason instanceof ParcelError)) {
      throw reason;
    }

    console.error(`mail: ${search.account}/${search.mailbox} was not searched: ${reason.message}`);
  }

  if (failed.length) {
    die(`${failed.length} of ${searches.length} searches failed (above); the messages printed are from the rest`);
  }
}

// One message as an email file, and its PDFs; from Gmail, which gives a file a call, the first of them alone.
async function message(
  profile: Profile,
  account: string,
  mailbox: string,
  id: string,
  withPdf: boolean,
): Promise<{ raw: Uint8Array; pdf: Uint8Array | null; pdfs: number; names: string[] }> {
  const box = profile.mailboxes.find((m) => m.name === account);
  if (box && throughGmail(box)) {
    const mail = mailInGmail(box, id, withPdf);
    return { ...mail, pdfs: mail.names.length };
  }

  await ensureMailboxes(profile.secrets, box ? [box] : []);
  await using mail = new MailboxSession(writeConfig(profile), account);
  const raw = await mail.raw(mailbox, id);
  const attached = withPdf ? pdfAttachments(raw) : [];
  return { raw, pdf: attached[0] ?? null, pdfs: attached.length, names: [] };
}

async function eml(profile: Profile, account: string, mailbox: string, id: string, path: string): Promise<void> {
  const { raw } = await message(profile, account, mailbox, id, false);
  writeOwnerOnly(path, raw);
  console.log(`${path} ${raw.length} bytes`);
}

// One message's invoice in one step: its PDF attachment, else the message printed, as
// <dir>/<account>-<id>.pdf, and the text pdftotext reads from it beside it, for the spec.
async function invoice(profile: Profile, account: string, mailbox: string, id: string, dir: string): Promise<void> {
  if (!Bun.which("pdftotext")) {
    die(`pdftotext is not installed (${install("pdftotext")})`);
  }

  const { raw, pdf: attached, pdfs, names } = await message(profile, account, mailbox, id, true);
  const base = join(dir, `${account}-${id}`.replace(/[^\w.-]/g, "_"));
  if (attached) {
    writeOwnerOnly(`${base}.pdf`, attached);
  } else {
    writeOwnerOnly(`${base}.eml`, raw);
    await pdf(profile, `${base}.eml`, `${base}.pdf`, true);
  }

  const text = await run(["pdftotext", "-layout", `${base}.pdf`, `${base}.txt`]);
  if (text.code !== 0) {
    die(`pdftotext could not read ${base}.pdf: ${text.err.trim()}`);
  }

  chmodSync(`${base}.txt`, OWNER_FILE);
  if (!readFileSync(`${base}.txt`, "utf8").trim()) {
    console.error("mail: the PDF holds no text, as a scan does: read the PDF itself");
  }

  const named = names.length ? `: ${names.join(", ")}` : "";
  console.log(`${base}.pdf${pdfs > 1 ? ` (the first of ${pdfs} PDFs attached${named})` : ""}`);
  console.log(`${base}.txt`);
}

// Archiving is the user's opt-in, per mailbox: only one the profile gives an `archive` folder.
function archivable(profile: Profile, account: string): ImapMailbox & { archive: string } {
  const mailbox = profile.mailboxes.find((m) => m.name === account);
  if (!mailbox) {
    die(`no mailbox "${account}" in the profile`);
  }

  if (throughGmail(mailbox)) {
    die(`mailbox "${account}" is read through the session's own Gmail tools: its mail is never moved, and the user archives it in Gmail`);
  }

  if (mailbox.archive === null) {
    die(
      `mailbox "${account}" has no archive folder in the profile: its mail is never moved (\`setup.ts set mailboxes.${account}.archive y\` turns that on)`,
    );
  }

  return { ...mailbox, archive: mailbox.archive };
}

async function inbox(profile: Profile, account: string, query: string): Promise<void> {
  const mailbox = archivable(profile, account);
  await ensureMailboxes(profile.secrets, [mailbox]);
  await using mail = new MailboxSession(writeConfig(profile), account);
  const { envelopes, unread } = await mail.search(mailbox.inbox, query, 1);
  for (const e of envelopes) {
    console.log(JSON.stringify({ id: e.id, date: e.date, from: e.from[0]?.email ?? null, subject: e.subject }));
  }

  if (unread) {
    console.error(`mail: ${unread} more could not be read, so ${unread === 1 ? "it is" : "they are"} not listed`);
  }
}

async function archive(profile: Profile, account: string, ids: string): Promise<void> {
  const mailbox = archivable(profile, account);
  const list = ids.split(",");
  if (list.some((id) => !MESSAGE_ID.test(id))) {
    die(`archive takes the inbox's message ids as inbox prints them, comma-separated; got ${ids}`);
  }

  await ensureMailboxes(profile.secrets, [mailbox]);
  const { count, left } = await moveMessages(writeConfig(profile), account, mailbox.inbox, mailbox.archive, list);
  const inbox = `${account}/${mailbox.inbox}`;
  if (count) {
    console.log(`${count} moved from ${inbox} to ${mailbox.archive}`);
  }

  if (left.length) {
    const gone = left.filter((m) => m.gone).map((m) => m.id);
    const others = left.filter((m) => !m.gone).map((m) => `${m.id} not moved: ${m.why}`);
    die([...(gone.length ? [`${gone.join(", ")} not moved: no longer in ${inbox}`] : []), ...others].join("; "));
  }
}

async function pdf(profile: Profile, emlPath: string, pdfPath: string, quiet = false): Promise<void> {
  const eml = Bun.file(emlPath);
  if (!(await eml.exists())) {
    die(`no message at ${emlPath}`);
  }

  const page = emailToHtml(await eml.bytes());
  const browser = await launchHeadless(headlessBrowser(profile) ?? profile.browser.chromium);
  let dir: string | null = null;

  try {
    dir = await mkdtemp(join(tmpdir(), "parcel-eml-"));
    const htmlPath = join(dir, "message.html");
    await Bun.write(htmlPath, page);

    const tab = await openTab(browser.base);
    const printed = await withTab(tab, () => printPage(tab, pathToFileURL(htmlPath).href));

    writeOwnerOnly(pdfPath, printed);
    if (!quiet) {
      console.log(`${pdfPath} ${printed.length} bytes`);
    }
  } finally {
    await browser.stop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
}

async function main(): Promise<void> {
  const { cmd, pos, flags, opts } = parseArgs(USAGE, process.argv.slice(2), import.meta.path);
  const profile = await loadProfile(process.env);
  sweepJobs();

  if (cmd === "find") {
    await find(profile, opts.get("--since")!, opts.get("--account") ?? null, flags.has("--all"), opts.get("--from") ?? null);
  } else if (cmd === "eml") {
    await eml(profile, pos[0]!, pos[1]!, pos[2]!, pos[3]!);
  } else if (cmd === "invoice") {
    await invoice(profile, pos[0]!, pos[1]!, pos[2]!, pos[3]!);
  } else if (cmd === "inbox") {
    await inbox(profile, pos[0]!, pos[1]!);
  } else if (cmd === "archive") {
    await archive(profile, pos[0]!, pos[1]!);
  } else {
    await pdf(profile, pos[0]!, pos[1]!);
  }
}

if (import.meta.main) {
  await runMain("mail", main);
}
