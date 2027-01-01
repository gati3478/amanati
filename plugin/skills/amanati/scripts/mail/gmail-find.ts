// gmail-find.ts — a mail search, and one message, of a mailbox read through the session's own Gmail
// tools: which calls they need, round by round, and what the kept answers come to. It gives what the
// IMAP side gives (mail-driver.ts), so mail.ts reads on with one list and one message.

import { readFileSync } from "node:fs";
import { ParcelError } from "../core/errors.ts";
import {
  answerOf,
  ask,
  begunAt,
  chainOf,
  commandLine,
  connectionsOf,
  dropJob,
  dropNamed,
  holdsNothing,
  inClaudeCode,
  isPassable,
  type Job,
  jobFor,
  keptOf,
  Owed,
} from "./gmail-ask.ts";
import {
  bodyCall,
  type Call,
  emlOf,
  envelopeOf,
  GMAIL_FOLDER,
  type Head,
  idCalls,
  isMessageId,
  isSince,
  mailCall,
  pdfCall,
  threadCall,
  TRIAL,
  windowCall,
} from "./gmail-read.ts";
import { TOLD_READS_A_RUN, unreadBodies } from "./mail-bodies.ts";
import { cacheKey, readIdCache, writeIdCache } from "./mail-ids.ts";
import { type Envelope, merge } from "./mail-search.ts";

// A mailbox of the profile, as far as a search of it needs one.
type GmailBox = { name: string; user: string };

const COMMAND = "mail.ts";
const PDF_MAGIC = "%PDF-";
const FIND = "find";
const MAIL = "mail";
const DIGEST_LENGTH = 12;

// The command this run is, as the session runs it again; each has jobs of its own, so that two
// searches made at once do not take each other's place.
const thisCommand = (): string => commandLine([COMMAND, ...process.argv.slice(2)]);
const nameOf = (kind: string, box: GmailBox): string =>
  `${kind}-${box.name}-${new Bun.CryptoHasher("sha256").update(thisCommand()).digest("hex").slice(0, DIGEST_LENGTH)}`;

function jobOf(box: GmailBox, kind: string, withPdf: boolean): Job {
  const { name, user } = box;
  if (!inClaudeCode()) {
    throw new ParcelError(
      `mailbox ${name} is read through the Gmail connected to the user's Claude account, which only a Claude Code session can ask: run this in one`,
    );
  }

  return jobFor(nameOf(kind, box), {
    user,
    command: thisCommand(),
    without: `With no Gmail tools for ${user} in this session, make no call: the user connects that Gmail in their Claude account's settings, under Connectors, and starts a new session; or \`setup.ts remove mailbox ${name}\`, then \`setup.ts add mailbox ${user} --gmail n\`, reads it over IMAP instead.`,
    withPdf,
  });
}

export type GmailWants = {
  since: string;
  known: string[]; // orders whose every mail is wanted
  told: string[]; // numbers only a mail gave
  wanted: (e: Envelope) => boolean; // of the window, by subject or sender
  own: string[]; // the user's own addresses
  keepFrom: string;
};

// `unread`: threads whose later messages could not be listed. `asOf`: when the first call was asked for.
export type GmailFound = {
  asOf: number;
  listed: number;
  unread: number;
  cut: boolean;
  envelopes: Envelope[];
  byTold: Envelope[];
  later: number;
};

// Each message a listing shows, and of a thread longer than it shows, those its own answer adds.
function headsOf(job: Job, calls: readonly Call[], since: string): Head[] {
  const threads = calls.flatMap((c) => chainOf(job, c)).flatMap((c) => answerOf(job, c, "listing").threads);
  const heads = threads.flatMap((t) => {
    const kept = t.whole ? null : keptOf(job, threadCall(t.id));
    return kept?.kind === "thread" ? kept.heads : t.heads;
  });
  return heads.filter((h) => isSince(h.date, since));
}

const isCut = (job: Job, call: Call): boolean => answerOf(job, chainOf(job, call).at(-1)!, "listing").next !== null;

// Throws `Owed` while the session has calls to make: the listings first, then the long threads and the
// bodies they lead to. The ids each body names go to the cache the IMAP side keeps (mail-ids.ts), so a
// mail is asked for once.
export function findInGmail(box: GmailBox, want: GmailWants): GmailFound {
  const job = jobOf(box, FIND, false);
  const window = windowCall(want.since);
  const known = idCalls(want.since, want.known);
  const told = idCalls(want.since, want.told);
  const listings = [window, ...known, ...told];
  ask(job, listings);

  const long = listings
    .flatMap((c) => chainOf(job, c))
    .flatMap((c) => answerOf(job, c, "listing").threads)
    .filter((t) => !t.whole)
    .map((t) => threadCall(t.id));
  const inWindow = headsOf(job, [window], want.since);
  // A listing that found nothing names no account: any one mail of the mailbox says whose it is.
  if (!connectionsOf(job).size) {
    ask(job, [...listings, TRIAL]);
    if (!connectionsOf(job).size) {
      throw holdsNothing(box.user);
    }
  }

  const envelopes = [...inWindow.map(envelopeOf).filter(want.wanted), ...headsOf(job, known, want.since).map(envelopeOf)];
  const byTold = headsOf(job, told, want.since).map(envelopeOf);

  const batch = { account: box.name, mailbox: GMAIL_FOLDER };
  const seen = merge([
    { ...batch, envelopes },
    { ...batch, envelopes: byTold, told: true },
  ]);
  const cache = readIdCache();
  const answered = seen.filter((s) => keptOf(job, bodyCall(s.message.id)) !== null);
  for (const { message } of answered) {
    const kept = keptOf(job, bodyCall(message.id));
    if (kept?.kind === "orders") {
      cache.set(cacheKey(box.name, message.id), { ids: kept.ids, date: message.date });
    }
  }

  if (answered.length) {
    writeIdCache(cache, want.keepFrom);
  }

  // What this search read of the told ones already, over its rounds, counts for its share of them.
  const toldRead = answered.filter((s) => s.told && keptOf(job, bodyCall(s.message.id))?.kind === "orders").length;
  const { toRead, later } = unreadBodies(want.own, seen, cache, TOLD_READS_A_RUN - toldRead);
  const bodies = toRead.map((s) => bodyCall(s.message.id));
  ask(job, [...listings, ...long, ...bodies]);

  const left = new Set(later.map((s) => s.message.id));
  return {
    asOf: begunAt(job) ?? Date.now(),
    listed: inWindow.length,
    unread: long.filter((c) => keptOf(job, c)?.kind === "failed").length,
    cut: listings.some((c) => isCut(job, c)),
    envelopes,
    byTold: byTold.filter((e) => !left.has(e.id)),
    later: left.size,
  };
}

// A search of `box` is over: what was kept for it goes.
export const doneInGmail = (box: GmailBox): void => dropNamed(nameOf(FIND, box));

// One message: as an email file, and with `withPdf` the first PDF it carries, and the names of all, as they can be shown.
export function mailInGmail(box: GmailBox, id: string, withPdf: boolean): { raw: Uint8Array; pdf: Uint8Array | null; names: string[] } {
  if (!isMessageId(id)) {
    throw new ParcelError(`${id} is no message of mailbox ${box.name}: \`mail.ts find\` prints each one's id`);
  }

  const job = jobOf(box, MAIL, withPdf);
  try {
    const mail = mailOf(job, id, withPdf);
    dropJob(job);
    return mail;
  } catch (e) {
    if (e instanceof Owed) {
      throw e;
    }

    // One that failed is asked for anew by the next run. Another account's Gmail has no such message.
    const isOwn = connectionsOf(job).size > 0;
    dropJob(job);
    throw e instanceof ParcelError && !isOwn
      ? new ParcelError(`${e.message.replace(/\.$/, "")}. If the tools called were not ${box.user}'s, run this again and call those`)
      : e;
  }
}

function mailOf(job: Job, id: string, withPdf: boolean): ReturnType<typeof mailInGmail> {
  const call = mailCall(id);
  ask(job, [call]);

  const { mail } = answerOf(job, call, "mail");
  const [first] = withPdf ? mail.pdfs : [];
  const raw = emlOf(mail);
  if (!first) {
    return { raw, pdf: null, names: [] };
  }

  if (!isPassable(first.filename)) {
    throw new ParcelError(
      `the PDF of message ${id} has a name that no call can carry: call download_gmail_attachment {"messageId": "${id}"} yourself, then again with the number its list gives the PDF, and file from where it is saved`,
    );
  }

  const { path } = answerOf(job, pdfCall(id, first), "file");
  const pdf = new Uint8Array(readFileSync(path));
  if (new TextDecoder().decode(pdf.slice(0, PDF_MAGIC.length)) !== PDF_MAGIC) {
    throw new ParcelError(`what Gmail gave as the PDF of message ${id} is none: save it from Gmail itself and file from that`);
  }

  return { raw, pdf, names: mail.pdfs.map((p) => (isPassable(p.filename) ? `"${p.filename}"` : "one whose name no call can carry")) };
}
