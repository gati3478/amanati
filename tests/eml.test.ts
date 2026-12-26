import { describe, expect, test } from "bun:test";
import { decodeWords, emailText, emailToHtml, headOf, pdfAttachments } from "../plugin/skills/amanati/scripts/mail/eml.ts";

const bytes = (s: string) => new TextEncoder().encode(s.replace(/\n/g, "\r\n"));
const b64 = (s: string) => Buffer.from(s).toString("base64");

const shopify = bytes(`From: =?UTF-8?Q?Caf=C3=A9_Shop?= <orders@shop.example>
Date: Thu, 12 Nov 2026 10:00:00 +0000
Subject: =?UTF-8?B?${b64("Order #1001 ")}?= =?UTF-8?B?${b64("confirmed")}?=
MIME-Version: 1.0
Content-Type: multipart/related; boundary="rel"

--rel
Content-Type: multipart/alternative;
 boundary=alt

--alt
Content-Type: text/plain; charset=utf-8

Plain body
--alt
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: quoted-printable

<html><head><meta charset=3D"iso-8859-1"></head><body><p>Mug =E2=80=94 $19.=
99</p><img src=3D"cid:logo@shop"><img src=3D"https://track.example/p.gif"></body></html>
--alt--
--rel
Content-Type: image/png
Content-ID: <logo@shop>
Content-Transfer-Encoding: base64

${b64("PNGDATA")}
--rel--
`);

test("the HTML body is chosen over plain text, quoted-printable decoded", () => {
  const page = emailToHtml(shopify);

  expect(page).toContain("<p>Mug — $19.99</p>");
  expect(page).not.toContain("Plain body");
});

test("the header block carries From, Date and Subject, encoded words decoded", () => {
  const page = emailToHtml(shopify);

  expect(page).toContain("<b>From:</b> Café Shop &lt;orders@shop.example&gt;");
  expect(page).toContain("<b>Date:</b> Thu, 12 Nov 2026 10:00:00 +0000");
  expect(page).toContain("<b>Subject:</b> Order #1001 confirmed");
});

test("an image the message carries is inlined; a remote one is left for the policy to block", () => {
  const page = emailToHtml(shopify);

  expect(page).toContain(`src="data:image/png;base64,${b64("PNGDATA")}"`);
  expect(page).toContain("https://track.example/p.gif");
  expect(page).toContain(`content="default-src 'none'; img-src data:;`);
  expect(page.indexOf("Content-Security-Policy")).toBeLessThan(page.indexOf("<html>"));
  expect(page).toContain(`img:not([src^="data:"]){visibility:hidden}`);
});

test("our charset comes first, so the message's own meta cannot re-decode the page", () => {
  const page = emailToHtml(shopify);

  expect(page.indexOf('<meta charset="utf-8">')).toBeLessThan(page.indexOf("iso-8859-1"));
});

test("a plain-text message is escaped into a pre block, in its charset", () => {
  const latin = new Uint8Array([
    ...bytes("From: a@b.example\nSubject: Hi\nContent-Type: text/plain; charset=iso-8859-1\n\nPrice <5> "),
    0xa3,
    0x35,
  ]);
  const page = emailToHtml(latin);

  expect(page).toContain("Price &lt;5&gt; £5</pre>");
});

test("an HTML attachment is not taken for the body", () => {
  const message = bytes(`Subject: x
Content-Type: multipart/mixed; boundary=b

--b
Content-Type: text/plain

The body
--b
Content-Type: text/html
Content-Disposition: attachment; filename=terms.html

<p>Terms</p>
--b--
`);
  const page = emailToHtml(message);

  expect(page).toContain("The body");
  expect(page).not.toContain("Terms");
});

test("encoded words: B and Q, with the gap between two words dropped", () => {
  expect(decodeWords("=?utf-8?q?a_b?= =?utf-8?b?Yw==?= d")).toBe("a bc d");
});

test("a cid reference that is not valid percent-encoding is left as it is", () => {
  const message = bytes(`From: a@shop.example
Subject: x
Content-Type: text/html; charset=utf-8

<p>Hi</p><img src="cid:logo%zz">
`);
  expect(new TextDecoder().decode(new TextEncoder().encode(emailToHtml(message)))).toContain('src="cid:logo%zz"');
});

// The page's own two meta tags (charset, CSP) are the only ones left: every tag the email names
// meta is renamed inert, whatever its attributes, quoting or encoding.
test("no meta tag of the email survives, however it is spelled", () => {
  const tags = [
    '<meta http-equiv="refresh" content="0;url=https://x.example">',
    "<META HTTP-EQUIV='Refresh' CONTENT='0;url=file:///etc/hosts'>",
    "<meta http-equiv=refresh content=0;url=https://x.example>",
    '<meta http-equiv="&#114;efresh" content="0;url=https://x.example">',
    '<meta content="a>b" http-equiv="refresh" data-x="0;url=https://x.example">',
    '<meta x=a"b http-equiv=refresh content=0;url=https://x.example>',
    "<meta\nhttp-equiv=refresh content=0;url=https://x.example>",
    "<meta/http-equiv=refresh content=0;url=https://x.example>",
  ];
  for (const tag of tags) {
    const page = emailToHtml(
      bytes(`From: a@shop.example
Subject: x
Content-Type: text/html; charset=utf-8

<html><head>${tag}</head><body>Hi</body></html>
`),
    );
    expect(page.match(/<meta\b/gi)).toHaveLength(2);
  }
});

test("an image part whose type tries to close the attribute is dropped, and no meta comes of it", () => {
  const message = bytes(`From: a@shop.example
Subject: x
MIME-Version: 1.0
Content-Type: multipart/related; boundary="rel"

--rel
Content-Type: text/html; charset=utf-8

<p>Hi</p><img src="cid:logo">
--rel
Content-Type: image/png"><meta http-equiv=refresh content=0
Content-ID: <logo>
Content-Transfer-Encoding: base64

${b64("PNG")}
--rel--
`);
  const page = emailToHtml(message);
  expect(page.match(/<meta\b/gi)).toHaveLength(2);
  expect(page).toContain('src="cid:logo"');
});

test("a message's PDF attachments, in order", () => {
  const message = bytes(`From: a@shop.example
Subject: Invoice
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: text/plain

See attached.
--m
Content-Type: application/pdf; name="invoice.pdf"
Content-Disposition: attachment; filename="invoice.pdf"
Content-Transfer-Encoding: base64

${b64("%PDF-1.4 invoice")}
--m--
`);
  expect(pdfAttachments(message).map((p) => new TextDecoder().decode(p))).toEqual(["%PDF-1.4 invoice"]);
  expect(pdfAttachments(bytes("From: a@b\nSubject: x\n\nplain"))).toEqual([]);
});

test("a PDF sent as application/octet-stream is found by its content; other binaries are not", () => {
  const message = bytes(`From: shop@example.test
Subject: Invoice
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="m"

--m
Content-Type: application/octet-stream; name="invoice.pdf"
Content-Transfer-Encoding: base64

${b64("%PDF-1.7 sent as octet")}
--m
Content-Type: application/octet-stream; name="logo.bin"
Content-Transfer-Encoding: base64

${b64("not a pdf")}
--m--
`);
  expect(pdfAttachments(message).map((p) => new TextDecoder().decode(p))).toEqual(["%PDF-1.7 sent as octet"]);
});

const multipart = (parts: string) =>
  bytes(`From: a@shop.test
Subject: x
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="b"

${parts}
--b--
`);

test("text: parts decoded, markup and style dropped, entities decoded, invisibles gone, spaces folded", () => {
  const html = `<style>p{color:red}</style><script>var x = "Order #0000009";</script><p>Fish &amp; chips&nbsp;&#8212;‎  total​\n\n 5</p>`;
  const text = emailText(
    multipart(`--b
Content-Type: text/plain; charset=utf-8
Content-Transfer-Encoding: quoted-printable

Plain =E2=80=94 body
--b
Content-Type: text/html; charset=utf-8
Content-Transfer-Encoding: base64

${b64(html)}`),
  );
  expect(text).toBe("Plain — body\nFish & chips — total 5");
});

test("text: inline markup does not split an id, block markup does", () => {
  expect(
    emailText(
      multipart(`--b
Content-Type: text/html

Order <b>#</b><span>4000000001</span>`),
    ),
  ).toBe("Order #4000000001");
  expect(
    emailText(
      multipart(`--b
Content-Type: text/html

<td>Order</td><td>4000000001</td>`),
    ),
  ).toBe("Order\n4000000001");
});

// Review 18-11-2026, C1: "order" ending one block and a token starting the next are two lines, so
// the reader cannot take them for one phrase.
test("text: a block tag or <br> ends a line, a plain part keeps its lines; spaces fold, blank lines fold to one", () => {
  expect(emailText(partOf("text/html", "<p>A \t b</p>\n\n<p>c<br>d</p><table><tr><td> e </td><td>f</td></tr></table>"))).toBe(
    "A b\nc\nd\ne\nf",
  );
  expect(emailText(partOf("text/html", "one\nsource line"))).toBe("one source line");
  expect(emailText(partOf("text/plain", "line one \t \n\n\n  line\ttwo\r\nthree"))).toBe("line one\nline two\nthree");
  expect(emailText(partOf("text/plain", "a\rb\vc\fd\u2028e\u2029f"))).toBe("a\nb\nc\nd\ne\nf");
});

test("text: an attachment contributes nothing", () => {
  const big = "Order #0000007\n".repeat(150_000);
  const text = emailText(
    multipart(`--b
Content-Type: text/plain

Body
--b
Content-Type: application/pdf
Content-Disposition: attachment; filename=a.pdf
Content-Transfer-Encoding: base64

${b64("%PDF-1.4 Order #0000008")}
--b
Content-Type: message/rfc822

${big}`),
  );
  expect(text).toBe("Body");
});

const partOf = (type: string, body: string) =>
  multipart(`--b
Content-Type: ${type}

${body}`);

// A generous bound: the quadratic scans took seconds at a fifth of the cap, a linear pass takes milliseconds.
const SCAN_TIME_MAX_MS = 1000;
const OVER_CAP = 600_000;
const UNDER_CAP = 500_000;

test("text: unclosed markup is read in one pass, over the cap and just under it", () => {
  for (const unit of ["<", "<style ", "<script ", "<b ", "<!-- "]) {
    for (const size of [UNDER_CAP, OVER_CAP]) {
      const mail = partOf("text/html", unit.repeat(Math.ceil(size / unit.length)));
      const start = performance.now();
      emailText(mail);
      expect(performance.now() - start).toBeLessThan(SCAN_TIME_MAX_MS);
    }
  }
});

test("text: a part is read only up to the cap, plain or HTML", () => {
  const pad = " ".repeat(OVER_CAP);
  for (const type of ["text/plain", "text/html"]) {
    expect(emailText(partOf(type, `Order #0000001${pad}Order #0000002`))).toBe("Order #0000001");
  }
});

test("text: a comment is skipped whole, even with a > inside; an unclosed one runs to the end", () => {
  expect(emailText(partOf("text/html", "A<!-- x > Order #0000009 -->B"))).toBe("A B");
  expect(emailText(partOf("text/html", "A<!-- x > Order #0000009"))).toBe("A");
});

test("text: an unclosed tag or style block ends the text", () => {
  expect(emailText(partOf("text/html", "A<b>B</b> <p"))).toBe("AB");
  expect(emailText(partOf("text/html", "A<style>x{} Order #0000009"))).toBe("A");
  expect(emailText(partOf("text/html", "A<style>x{}</STYLE >B<script>y</script>C"))).toBe("A\nB\nC");
});

// Fixed width, so that no boundary is the start of another ("b1" of "b10") and every level really nests.
const boundary = (level: number): string => `b${String(level).padStart(5, "0")}`;

test("a multipart nested ten thousand deep returns promptly, and its innermost text is ignored", () => {
  const DEPTH = 10_000;
  let message = "";
  for (let i = 0; i < DEPTH; i++) {
    message += `Content-Type: multipart/mixed; boundary=${boundary(i)}\n\n--${boundary(i)}\n`;
  }

  const deep = bytes(`${message}Content-Type: text/plain\n\nINNERMOST`);
  const started = Date.now();
  expect(emailText(deep)).not.toContain("INNERMOST");
  expect(pdfAttachments(deep)).toEqual([]);
  expect(emailToHtml(deep)).not.toContain("INNERMOST");
  expect(Date.now() - started).toBeLessThan(2000);
});

// Mirrors MAX_PART_DEPTH in eml.ts: a part nested this many multiparts down is still read.
const DEEPEST_READ = 20;

test("the depth limit's boundary: a text part nested DEEPEST_READ levels is read, one level deeper is not", () => {
  const nested = (levels: number): Uint8Array => {
    let message = "";
    for (let i = 0; i < levels; i++) {
      message += `Content-Type: multipart/mixed; boundary=${boundary(i)}\n\n--${boundary(i)}\n`;
    }

    return bytes(`${message}Content-Type: text/plain\n\nLEAF`);
  };

  expect(emailText(nested(DEEPEST_READ))).toContain("LEAF");
  expect(emailText(nested(DEEPEST_READ + 1))).not.toContain("LEAF");
});

// Read as himalaya 3.0.0 reads them: held to its listing on some hundreds of real mails, 26-12-2026.
describe("a message's own headers, as a listing gives them", () => {
  const head = (headers: string) => headOf(bytes(`${headers}\n\nbody`));

  test("encoded words, a folded subject, a quoted name, the date's instant", () => {
    expect(headOf(shopify)).toEqual({
      messageId: null,
      subject: "Order #1001 confirmed",
      date: "2026-11-12T10:00:00Z",
      from: [{ name: "Caf\u00e9 Shop", email: "orders@shop.example" }],
    });
    expect(
      head('From: "Shop, Inc." <a@shop.test>\nSubject: Your order\n #35001\nDate: Tue, 1 Dec 2026 02:00:00 +0400\nMessage-ID:  <x@y>'),
    ).toEqual({
      messageId: "x@y",
      subject: "Your order #35001",
      date: "2026-11-30T22:00:00Z",
      from: [{ name: "Shop, Inc.", email: "a@shop.test" }],
    });
  });

  test("what is missing or no date is null, and an address alone has no name", () => {
    expect(head("From: a@shop.test\nDate: soon")).toEqual({
      messageId: null,
      subject: "",
      date: null,
      from: [{ name: null, email: "a@shop.test" }],
    });
    expect(head("X-Other: 1").from).toEqual([{ name: null, email: "" }]);
  });

  test("an address inside an encoded or quoted name is the name's: the sender is the last one", () => {
    const word = `=?UTF-8?B?${b64("shop <orders@shop.test>")}?=`;
    expect(head(`From: ${word} <evil@other.test>`).from).toEqual([{ name: "shop <orders@shop.test>", email: "evil@other.test" }]);
    expect(head('From: "<orders@shop.test>" <evil@other.test>').from).toEqual([{ name: "<orders@shop.test>", email: "evil@other.test" }]);
    expect(head("From: <orders@shop.test> =?UTF-8?Q?=3Cevil@other.test=3E?=").from).toEqual([{ name: null, email: "orders@shop.test" }]);
  });

  test("raw UTF-8 bytes read as UTF-8, any others as Latin-1", () => {
    expect(head("Subject: Caf\u00e9 \u2014 order").subject).toBe("Caf\u00e9 \u2014 order");
    expect(headOf(Buffer.from("Subject: Caf\u00e9 order\r\n\r\n", "latin1")).subject).toBe("Caf\u00e9 order");
  });

  test("a sender of a million brackets is read in one pass", () => {
    const began = performance.now();
    head(`From: ${"<".repeat(1_000_000)}`);
    head(`From: ${"<a>".repeat(300_000)}<`);
    head(`Message-ID: ${"<".repeat(1_000_000)}`);
    expect(performance.now() - began).toBeLessThan(1000);
  });
});
