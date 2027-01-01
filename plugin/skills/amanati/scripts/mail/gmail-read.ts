// gmail-read.ts — Gmail as the harness's own Gmail tools answer it: the calls a mail search or an
// invoice needs, and what their answers say. The user connected that Gmail to their harness, so only
// the session can ask it (gmail-ask.ts). The tools' names and answers as seen 01-01-2027. Pure.

import { ParcelError } from "../core/errors.ts";
import { isObject } from "../core/order.ts";
import { checkSince, daysBefore, type Envelope, grouped, isSearchable } from "./mail-search.ts";

export const TOOLS = ["search_threads", "get_thread", "get_message", "download_gmail_attachment"] as const;
export type Tool = (typeof TOOLS)[number];
export type Call = { tool: Tool; input: Record<string, string | number | boolean> };

// A message as a listing gives it.
export type Head = { id: string; date: string; from: string; name: string | null; subject: string };
// A thread of a listing. `whole`: every message it counts is shown, which is at most five.
export type Thread = { id: string; whole: boolean; heads: Head[] };
export type Pdf = { filename: string; mimeType: string };
export type Mail = Head & { text: string; html: string | null; pdfs: Pdf[] };

// The folder a message of such a mailbox is listed under: there is one.
export const GMAIL_FOLDER = "Gmail";
const THREADS_A_PAGE = 50; // the tool's most
const WHOLE = "FULL_CONTENT";

// The form of the ids and page tokens Gmail gives: what has another form goes into no call.
const ID = /^[0-9a-f]{6,32}$/;
const TOKEN = /^[\w-]{1,256}$/;
export const isMessageId = (id: string): boolean => ID.test(id);

// What the tools take when an input is left out: a call that says it is the one that does not.
const DEFAULTS: Record<string, string> = {
  includeTrash: "false",
  messageFormat: "PLAIN_TEXT",
  view: "THREAD_VIEW_MINIMAL",
  pageToken: "",
};
// Not part of which call it is: the file's name finds the attachment.
const BESIDE = "mimeType";

// Two calls that ask the same have one key.
export function keyOf({ tool, input }: { tool: string; input: Record<string, unknown> }): string {
  const said = Object.entries(input)
    .filter(([k, v]) => k !== BESIDE && v !== undefined && v !== null && String(v) !== DEFAULTS[k])
    .map(([k, v]) => [k, String(v)])
    .sort(([a], [b]) => (a! < b! ? -1 : 1));
  return new Bun.CryptoHasher("sha256").update(JSON.stringify([tool, said])).digest("hex");
}

// Gmail starts a day by another zone than the user's, so a search asks from the day before, and
// `isSince` keeps the window by the machine's own calendar.
function search(since: string, terms = ""): Call {
  checkSince(since);
  const query = `after:${daysBefore(since, 1).replaceAll("-", "/")}${terms}`;
  return { tool: "search_threads", input: { query, pageSize: THREADS_A_PAGE, includeTrash: true } };
}
export const isSince = (date: string, since: string): boolean => Date.parse(date) >= Date.parse(`${since}T00:00:00`);

// Gmail finds whole words, so no query holds the subjects' stems ("ship" finds no "shipped"): the
// window is listed whole, as over IMAP.
export const windowCall = (since: string): Call => search(since);

// The mail naming one of these orders, as few searches as the ids need.
export const idCalls = (since: string, ids: string[]): Call[] => {
  const terms = (group: string[]): string => ` (${group.map((id) => `"${id}"`).join(" OR ")})`;
  return grouped(ids.filter(isSearchable), (group) => String(search(since, terms(group)).input.query)).map((group) =>
    search(since, terms(group)),
  );
};

export const nextPage = ({ tool, input }: Call, pageToken: string): Call => ({ tool, input: { ...input, pageToken } });
export const threadCall = (threadId: string): Call => ({ tool: "get_thread", input: { threadId, messageFormat: "MINIMAL" } });
// A message's body alone, for the order ids in it: its plain text, which the harness never cuts short.
export const bodyCall = (messageId: string): Call => ({ tool: "get_message", input: { messageId } });
// A message as it was sent, to print or to take a file from.
export const mailCall = (messageId: string): Call => ({ tool: "get_message", input: { messageId, messageFormat: WHOLE } });
export const isWhole = (call: Call): boolean => call.input.messageFormat === WHOLE;
export const pdfCall = (messageId: string, { filename, mimeType }: Pdf): Call => ({
  tool: "download_gmail_attachment",
  input: { messageId, filename, mimeType },
});
// One message, to see which account answers.
export const TRIAL: Call = { tool: "search_threads", input: { query: "in:anywhere", pageSize: 1 } };
// A search of whole pages is read to its last; the trial is its one thread.
export const isReadWhole = (call: Call): boolean => call.input.pageSize === THREADS_A_PAGE;

const GMAIL_DOMAINS = ["gmail.com", "googlemail.com"];
export const isGmail = (domain: string): boolean => GMAIL_DOMAINS.includes(domain.toLowerCase());

// Gmail reads one address in any case, under either of its domains, with or without dots in the name.
export function sameAddress(a: string, b: string): boolean {
  const one = (address: string): string => {
    const [local = "", domain = ""] = address.trim().toLowerCase().split("@");
    return isGmail(domain) ? `${local.replaceAll(".", "")}@gmail.com` : `${local}@${domain}`;
  };
  return one(a) === one(b);
}

const unread = (): ParcelError => new ParcelError("Gmail answered in a form this version does not read");
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

// The account a listed thing belongs to, from the link Gmail gives to it.
function accountOf(listed: Record<string, unknown>): string | null {
  const link = URL.parse(text(listed.viewUrl));
  return link?.searchParams.get("authuser")?.replaceAll(" ", "+") || null;
}

function headOf(m: Record<string, unknown>): Head {
  const [id, date] = [text(m.id), text(m.date)];
  if (!ID.test(id) || Number.isNaN(Date.parse(date))) {
    throw unread();
  }

  const from = text(m.sender);
  const name = objects(m.addressDisplayNames).find((a) => text(a.emailAddress).toLowerCase() === from.toLowerCase());
  return { id, date, from, name: text(name?.displayName) || null, subject: text(m.subject) };
}

// A page of search_threads: `{}` is one that found nothing, and names no account.
export function listingIn(json: Record<string, unknown>): { account: string | null; threads: Thread[]; next: string | null } {
  const next = json.nextPageToken === undefined || json.nextPageToken === "" ? null : text(json.nextPageToken);
  if ((json.threads !== undefined && !Array.isArray(json.threads)) || (next !== null && !TOKEN.test(next))) {
    throw unread();
  }

  const threads = objects(json.threads).map((t): Thread => {
    const heads = objects(t.messages).map(headOf);
    if (!ID.test(text(t.id))) {
      throw unread();
    }

    return { id: text(t.id), whole: Number(t.messageCount ?? heads.length) <= heads.length, heads };
  });
  const account = objects(json.threads)
    .flatMap((t) => [t, ...objects(t.messages)])
    .map(accountOf)
    .find((a) => a !== null);
  return { account: account ?? null, threads, next };
}

// A thread's messages by get_thread. A draft among them is in its count and never shown.
export function threadIn(json: Record<string, unknown>): { account: string | null; heads: Head[] } {
  const messages = objects(json.messages);
  if (!messages.length) {
    throw unread();
  }

  return { account: messages.map(accountOf).find((a) => a !== null) ?? null, heads: messages.map(headOf) };
}

const PDF_TYPE = "application/pdf";
// What many shops' mailers call any file.
const BINARY_TYPE = "application/octet-stream";

// One message by get_message, `html` only where it was asked for whole.
export function mailIn(json: Record<string, unknown>): { account: string | null; mail: Mail } {
  const pdfs = objects(json.attachments)
    .map((a) => ({ filename: text(a.filename), mimeType: text(a.mimeType).toLowerCase() }))
    .filter((a) => a.filename && (a.mimeType === PDF_TYPE || (a.mimeType === BINARY_TYPE && /\.pdf$/i.test(a.filename))));
  return { account: accountOf(json), mail: { ...headOf(json), text: text(json.plaintextBody), html: text(json.htmlBody) || null, pdfs } };
}

// The harness's own folder for what a tool gave it: a path in its words is taken only from there.
const KEPT_BY_HARNESS = String.raw`(\/[^\n]*\/tool-results\/[^\/\n]+\.\w+)`;
const TOO_LONG = new RegExp(String.raw`^Error: result \([\d,.]+ characters\) exceeds[^\n]* saved to ${KEPT_BY_HARNESS}\.?(?:\n|$)`);
const DOWNLOADED = new RegExp(String.raw`^\[[^\]\n]*\] [^\n]*\) saved to ${KEPT_BY_HARNESS}\s*$`);

// Where the harness put an answer too long to show, which it then gives in place of the answer.
export const longAnswerAt = (answer: string): string | null => TOO_LONG.exec(answer)?.[1] ?? null;

// Where the harness put a downloaded file. The words around the path hold the attachment's own name,
// which its sender chose, so only the line the harness itself writes is read.
export const downloadedTo = (answer: string): string | null =>
  answer
    .split("\n")
    .map((line) => DOWNLOADED.exec(line)?.[1])
    .find((path) => path !== undefined) ?? null;

// A head as the mail search takes one. Gmail's own id stands for the Message-ID, which the tools do
// not give: it names one message of the account for good.
export const envelopeOf = ({ id, date, from, name, subject }: Head): Envelope => ({
  id,
  messageId: id,
  subject,
  date,
  from: [{ name, email: from }],
});

// RFC 2047: a header's text as one encoded word, so that what a sender wrote in it starts no header.
const word = (s: string): string => `=?UTF-8?B?${Buffer.from(s).toString("base64")}?=`;
const ADDRESS = /^[^\s<>"]+@[^\s<>"]+$/;
const BOUNDARY_BYTES = 16;

// The message as an email file, for what reads one: its headers, its text, and its HTML where it has
// any. The pictures it carried are not in it, since the tools give none.
export function emlOf(mail: Mail): Uint8Array {
  const boundary = Buffer.from(crypto.getRandomValues(new Uint8Array(BOUNDARY_BYTES))).toString("hex");
  const part = (type: string, body: string): string[] => [
    `--${boundary}`,
    `Content-Type: ${type}; charset=utf-8`,
    "Content-Transfer-Encoding: 8bit",
    "",
    body,
  ];
  const from = ADDRESS.test(mail.from) ? `<${mail.from}>` : "";
  const lines = [
    `From: ${mail.name ? `${word(mail.name)} ` : ""}${from}`,
    `Subject: ${word(mail.subject)}`,
    `Date: ${new Date(mail.date).toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    ...part("text/plain", mail.text),
    ...(mail.html === null ? [] : part("text/html", mail.html)),
    `--${boundary}--`,
    "",
  ];
  return new TextEncoder().encode(lines.join("\r\n"));
}
