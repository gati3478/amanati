// eml.ts — one email (RFC 5322, MIME) as a self-contained HTML page to print as an invoice: a
// header block (From, Date, Subject) over the message's HTML body, or its plain text, with the
// images it carries inline as data: URIs. The page's Content-Security-Policy lets it load nothing
// and run nothing, so printing it fetches no remote image or tracking pixel.

import { Buffer } from "node:buffer";

import { prose } from "../core/plain.ts";

type Part = { headers: Map<string, string>; body: string };

// Raw bytes as a "binary" string, one char per byte, so MIME offsets and base64 survive.
const toBinary = (bytes: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }

  return s;
};

const fromBinary = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

// Every tag the email names meta is renamed to an element browsers ignore: a refresh, the one way
// left for a page to leave itself once the CSP blocks scripts and frames, then cannot act, however
// its attributes are quoted or encoded, since only the tag name decides. The page's own charset and
// CSP metas are added after. printPage checks the page did not move, too.
const EMAIL_META = /<meta\b/gi;
// An inline image's type goes into a data: URI inside an attribute: only a plain token may.
const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/;
const INERT_META = "<x-meta";
const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";
const HEADER_STYLE =
  "font:12px/1.4 -apple-system,Helvetica,Arial,sans-serif;border-bottom:1px solid #999;padding-bottom:8px;margin-bottom:12px";
const TEXT_STYLE = "white-space:pre-wrap;font:12px/1.4 ui-monospace,Menlo,monospace";
const DEFAULT_CHARSET = "utf-8";
const PDF_TYPE = "application/pdf";
const BINARY_TYPE = "application/octet-stream";
const PDF_MAGIC = "%PDF-";
// A remote image is blocked by the policy; hide its broken-image icon but keep its space.
const BLOCKED_IMAGES = `<style>img:not([src^="data:"]){visibility:hidden}</style>`;

function decodeText(bytes: Uint8Array, charset: string | null): string {
  try {
    return new TextDecoder(charset ?? DEFAULT_CHARSET).decode(bytes);
  } catch {
    return new TextDecoder(DEFAULT_CHARSET).decode(bytes);
  }
}

function quotedPrintable(s: string): Uint8Array {
  return fromBinary(s.replace(/=\r?\n/g, "").replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))));
}

// RFC 2047 encoded words, as in `Subject: =?UTF-8?B?...?=`; the space between two words is dropped.
export function decodeWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=(?:\s+(?==\?))?/g, (_, charset: string, encoding: string, text: string) => {
    const bytes = encoding.toUpperCase() === "B" ? new Uint8Array(Buffer.from(text, "base64")) : quotedPrintable(text.replace(/_/g, " "));

    return decodeText(bytes, charset);
  });
}

function parsePart(raw: string): Part {
  // A part may have no headers: then it opens with the blank line.
  const split = raw.startsWith("\n") ? 0 : raw.indexOf("\n\n");
  const head = split < 0 ? raw : raw.slice(0, split);
  const body = split < 0 ? "" : raw.slice(split === 0 ? 1 : split + 2);
  const headers = new Map<string, string>();

  for (const line of head.replace(/\n[ \t]+/g, " ").split("\n")) {
    const colon = line.indexOf(":");
    const name = line.slice(0, colon).trim().toLowerCase();
    if (colon > 0 && !headers.has(name)) {
      headers.set(name, line.slice(colon + 1).trim());
    }
  }

  return { headers, body };
}

function param(value: string | undefined, name: string): string | null {
  const m = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value ?? "");

  return m ? (m[1] ?? m[2]!) : null;
}

const mediaType = (part: Part): string => (part.headers.get("content-type") ?? "text/plain").split(";")[0]!.trim().toLowerCase();

// Real mail nests a few levels (mixed > related > alternative); a hostile one can nest thousands,
// each level re-splitting the rest of the message. Parts below this depth are ignored.
const MAX_PART_DEPTH = 20;

// The leaf parts, depth first, in the order the message lists them.
function leaves(part: Part, depth = 0): Part[] {
  if (depth > MAX_PART_DEPTH) {
    return [];
  }

  const type = mediaType(part);
  const boundary = param(part.headers.get("content-type"), "boundary");
  if (!type.startsWith("multipart/") || !boundary) {
    return [part];
  }

  const [, ...sections] = `\n${part.body}`.split(`\n--${boundary}`);
  const children = sections.filter((s) => !s.startsWith("--")).map((s) => parsePart(s.slice(s.indexOf("\n") + 1)));

  return children.flatMap((child) => leaves(child, depth + 1));
}

function payload(part: Part): Uint8Array {
  const encoding = (part.headers.get("content-transfer-encoding") ?? "").toLowerCase();
  if (encoding === "base64") {
    return new Uint8Array(Buffer.from(part.body.replace(/\s+/g, ""), "base64"));
  }

  return encoding === "quoted-printable" ? quotedPrintable(part.body) : fromBinary(part.body);
}

const isAttachment = (part: Part): boolean => /^\s*attachment/i.test(part.headers.get("content-disposition") ?? "");

const escapeHtml = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// A cid in an HTML attribute may be percent-encoded; one that is not valid encoding stays as is.
function decodedCid(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

// A header's text: raw 8-bit bytes, which the RFC does not allow there, read as UTF-8 where they are.
function headerText(value: string): string {
  try {
    return decodeWords(new TextDecoder(DEFAULT_CHARSET, { fatal: true }).decode(fromBinary(value)));
  } catch {
    return decodeWords(value);
  }
}

// What a listing says of a message, from its own headers.
export function headOf(raw: Uint8Array): {
  messageId: string | null;
  subject: string;
  date: string | null;
  from: { name: string | null; email: string }[];
} {
  const { headers } = parsePart(toBinary(raw).replace(/\r\n/g, "\n"));
  const from = headers.get("from") ?? "";
  // Split before it is decoded, so that an encoded name cannot hold an address of its own.
  const [, name = "", email = from] = /^(.*)<([^<>]*)>[^<>]*$/.exec(from) ?? [];
  const sent = Date.parse(headers.get("date") ?? "");
  return {
    messageId: /<([^<>\s]+)>/.exec(headers.get("message-id") ?? "")?.[1] ?? null,
    subject: headerText(headers.get("subject") ?? ""),
    date: Number.isNaN(sent) ? null : new Date(sent).toISOString().replace(".000", ""),
    from: [
      {
        name:
          headerText(name)
            .trim()
            .replace(/^"(.*)"$/, "$1") || null,
        email: email.trim(),
      },
    ],
  };
}

// The message's PDF parts, attached or inline, in the order it lists them: a shop's invoice file.
// A PDF as declared, or a generic binary whose bytes say PDF (many shops' mailers send that).
export function pdfAttachments(raw: Uint8Array): Uint8Array[] {
  const parts = leaves(parsePart(toBinary(raw).replace(/\r\n/g, "\n")));
  const isPdf = (bytes: Uint8Array): boolean => new TextDecoder().decode(bytes.slice(0, PDF_MAGIC.length)) === PDF_MAGIC;
  return parts.flatMap((p) => {
    const type = mediaType(p);
    if (type !== PDF_TYPE && type !== BINARY_TYPE) {
      return [];
    }

    const bytes = payload(p);
    return type === PDF_TYPE || isPdf(bytes) ? [bytes] : [];
  });
}

export function emailToHtml(raw: Uint8Array): string {
  const message = parsePart(toBinary(raw).replace(/\r\n/g, "\n"));
  const parts = leaves(message);
  const text = (type: string) => parts.find((p) => mediaType(p) === type && !isAttachment(p));
  const html = text("text/html");
  const plain = text("text/plain");

  const images = new Map<string, string>();
  for (const p of parts) {
    const id = p.headers.get("content-id")?.replace(/^<|>$/g, "");
    if (id && IMAGE_TYPE.test(mediaType(p))) {
      images.set(id, `data:${mediaType(p)};base64,${Buffer.from(payload(p)).toString("base64")}`);
    }
  }

  const decode = (p: Part) => decodeText(payload(p), param(p.headers.get("content-type"), "charset"));
  const content = html
    ? decode(html)
        .replace(/cid:([^"'\s)>]+)/gi, (cid, id: string) => images.get(id) ?? images.get(decodedCid(id)) ?? cid)
        .replace(EMAIL_META, INERT_META)
    : `<pre style="${TEXT_STYLE}">${escapeHtml(plain ? decode(plain) : "")}</pre>`;

  const field = (label: string, name: string) => `<b>${label}:</b> ${escapeHtml(decodeWords(message.headers.get(name) ?? ""))}`;
  const header = [field("From", "from"), field("Date", "date"), field("Subject", "subject")].join("<br>");

  return (
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">${BLOCKED_IMAGES}` +
    `<div style="${HEADER_STYLE}">${header}</div>\n${content}`
  );
}

// Tags that sit inside a word run, so "Order <b>#</b><span>4000000001</span>" still reads as one;
// any other tag ("</td><td>", "<br>") ends the line. <wbr> only marks where a word may wrap, and an
// image sits in the line ("Order <img …>M0000000001").
const INLINE_TAGS = new Set([
  "a",
  "b",
  "i",
  "u",
  "em",
  "strong",
  "span",
  "font",
  "small",
  "big",
  "sub",
  "sup",
  "abbr",
  "code",
  "wbr",
  "img",
]);
const OPAQUE_TAGS = new Set(["style", "script"]);
const TAG_NAME = /^<\/?([a-z][a-z0-9]*)/i;
const TAG_NAME_LOOKAHEAD = 16;
const COMMENT_OPEN = "<!--";
const COMMENT_CLOSE = "-->";
// A mail body is attacker-controlled: a part is read only this far (decoded, in characters), so one
// huge part cannot cost time or fill the output. Real order mails are well under it: a marketing
// HTML mail runs to ~100 KB, and the id sits near the top.
const BODY_TEXT_MAX = 512 * 1024;

// HTML as text in one pass: each "<" is looked at once and the scan only moves forward, so unclosed
// markup ("<<<<", "<style ", "<!--") cannot be rescanned. Inline tags vanish, other tags and style
// and script blocks end a line, comments become a space; an unclosed one runs to the end.
function htmlText(html: string): string {
  const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase());
  let out = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      return out + html.slice(at);
    }

    out += html.slice(at, open);
    if (html.startsWith(COMMENT_OPEN, open)) {
      const close = html.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
      if (close < 0) {
        return out;
      }

      out += " ";
      at = close + COMMENT_CLOSE.length;
      continue;
    }

    const name = TAG_NAME.exec(html.slice(open, open + TAG_NAME_LOOKAHEAD))?.[1]?.toLowerCase() ?? "";
    const end = html.indexOf(">", open);
    if (end < 0) {
      return out;
    }

    at = end + 1;
    if (OPAQUE_TAGS.has(name) && html[open + 1] !== "/") {
      const close = lower.indexOf(`</${name}`, at);
      const closeEnd = close < 0 ? -1 : html.indexOf(">", close);
      if (closeEnd < 0) {
        return out;
      }

      out += "\n";
      at = closeEnd + 1;
    } else if (!INLINE_TAGS.has(name)) {
      out += "\n";
    }
  }

  return out;
}
// The invisible ones resolve to nothing, so "4000&zwnj;000001" reads as one id.
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  zwnj: "",
  zwj: "",
  shy: "",
  zerowidthspace: "",
};
const MAX_CODE_POINT = 0x10ffff;
const ENTITY = /&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi;

function decodedEntity(whole: string, dec?: string, hex?: string, name?: string): string {
  const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
  if (code === null) {
    return NAMED_ENTITIES[name!.toLowerCase()] ?? whole;
  }

  return code <= MAX_CODE_POINT ? String.fromCodePoint(code) : whole;
}

// In HTML source a line break is a space; only markup ends a line there.
const SOURCE_BREAKS = /[\r\n]+/g;
// In a plain part each of these ends a line: CRLF, a lone CR, a vertical tab, a form feed, and
// Unicode's line and paragraph separators.
const PLAIN_BREAKS = /\r\n|[\r\v\f\u2028\u2029]/g;
// plain.ts drops every invisible character but this one, which joins an emoji; inside an id it splits.
const ZERO_WIDTH_JOINER = /\u200d/g;

// What the message says, as lines of prose to look for order ids in: its text parts decoded, tags
// and entities resolved, invisible characters dropped, each line's spaces folded (plain.ts's rule),
// blank lines dropped. A block tag ends a line and a plain part keeps its own, so text from two
// blocks never reads as one phrase. Attached and non-text parts (a PDF, a forwarded message) are not
// read. The order reader reads this: a change to the output bumps READER_VERSION in mail-orders.ts.
export function emailText(raw: Uint8Array): string {
  const parts = leaves(parsePart(toBinary(raw).replace(/\r\n/g, "\n")));
  const texts = parts
    .filter((p) => mediaType(p).startsWith("text/") && !isAttachment(p))
    .map((p) => {
      const body = decodeText(payload(p), param(p.headers.get("content-type"), "charset")).slice(0, BODY_TEXT_MAX);

      return mediaType(p) === "text/html"
        ? htmlText(body.replace(SOURCE_BREAKS, " ")).replace(ENTITY, decodedEntity)
        : body.replace(PLAIN_BREAKS, "\n");
    });

  return texts
    .join("\n")
    .replace(ZERO_WIDTH_JOINER, "")
    .split("\n")
    .map((line) => prose(line, Infinity))
    .filter(Boolean)
    .join("\n");
}
