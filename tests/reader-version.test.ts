// The order reader's output for a fixed set of messages, pinned per READER_VERSION. mail-ids.ts
// caches what the reader returned and discards a cache of another version, so a change to what it
// returns must bump the version: add the new version's digest here and leave the old one.

import { expect, test } from "bun:test";
import { parseBody } from "../plugin/skills/amanati/scripts/mail/mail-bodies.ts";
import { READER_VERSION } from "../plugin/skills/amanati/scripts/mail/mail-orders.ts";

const PINNED: Record<number, string> = { 5: "f1f7f010568a70cc", 6: "d9a5d8c4c4a83f5f" };

const SHOP = "orders@shop.example";
const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
const mail = (type: string, body: string, headers = ""): Uint8Array =>
  bytes(`From: ${SHOP}\nSubject: Hi\nContent-Type: ${type}\n${headers}\n${body}`);
const utf8 = (s: string): string => String.fromCharCode(...new TextEncoder().encode(s));
const html = (body: string): Uint8Array => mail("text/html; charset=utf-8", utf8(`<html><body>${body}</body></html>`));
const plain = (body: string): Uint8Array => mail("text/plain; charset=utf-8", utf8(body));

// Each message is one way an id is named, or one thing near "order" that is no id.
const CORPUS: [from: string, raw: Uint8Array][] = [
  [SHOP, plain("Thanks.\nOrder Number: M0000000001\nOrder #35001 and (order 05001).")],
  [SHOP, plain("ORDER ID\nMQ5T0000AA\nOrder #: 35002\nOrder: #35003\nOrder No. 35004")],
  [SHOP, plain("Order\n#35005\nSee you on your next order\n#WINTER2026")],
  [SHOP, plain("order #abc12, order 11th, call to order 05002, pre-order 05003, reorder 05004, mail-order 05005")],
  [
    SHOP,
    plain(
      "Order ID\n\n18-11-2026\norder 12999.00\norder 15000%\norder BF20261\norder SKU12345\norder 1Z999AA10000000000\norder 00000000000000012",
    ),
  ],
  [SHOP, plain(`Order #123\nOrder #1234\nOrder #${"A1".repeat(20)}\nOrder #${"A1".repeat(20)}B`)],
  [SHOP, plain("Your Amazon order 000-0000000-0000001 and our order 05006”, then order 05007?")],
  ["ship-confirm@amazon.com", plain("Order # 000-0000000-0000002\norder 05008\nOrder Number: M0000000002")],
  [SHOP, plain("Order Number M0000000003\rOrder #MPR‍-0000001\fOrder #35006\norder\u202805015\norder\f05016")],
  [SHOP, html("<table><tr><td>Order Number</td><td>M0000000004</td></tr><tr><th>Order</th></tr><tr><td>#35007</td></tr></table>")],
  [
    SHOP,
    html(
      "<p>Order <b>#</b><span>MPR-0000002</span></p><div>Order&nbsp;#&#51;5008 &amp; order&#x20;05009</div><style>order 05010</style><!-- order 05011 -->",
    ),
  ],
  [
    SHOP,
    html(
      "<p>Order\n#35009</p><p>order</p><p>05012</p><script>order 05013</script><a href='x'>Order #</a>35010<p>order <span>05017</span></p><p>order\n05018</p>",
    ),
  ],
  [
    SHOP,
    mail("text/plain; charset=utf-8", "Order =23 M00000=\n00005\nOrder =2335011=20\n", "Content-Transfer-Encoding: quoted-printable\n"),
  ],
  [SHOP, mail("text/html; charset=utf-8", btoa("<div>Order Number</div><div>M0000000006</div>"), "Content-Transfer-Encoding: base64\n")],
  [SHOP, mail("text/plain; charset=iso-8859-1", "Caf\xe9 order 05014\nOrder #35012")],
  [
    SHOP,
    plain(
      "your order (#35018) was shipped\nYour order 0000000000000000001-0000001 has been delivered.\nIhre Bestellung #35019\nVorbestellung #35022",
    ),
  ],
  [
    SHOP,
    mail(
      "multipart/mixed; boundary=b",
      [
        "--b\nContent-Type: multipart/alternative; boundary=a\n\n--a\nContent-Type: text/plain\n\nOrder #35013\n--a\nContent-Type: text/html\n\n<p>Order #35014</p>\n--a--",
        '--b\nContent-Type: text/plain\nContent-Disposition: attachment; filename="note.txt"\n\nOrder #35015',
        "--b\nContent-Type: application/pdf\n\nOrder #35016",
        "--b\nContent-Type: message/rfc822\n\nContent-Type: text/plain\n\nOrder #35017\n--b--",
      ].join("\n"),
    ),
  ],
];

test("what the reader returns for the corpus is what its version pinned", () => {
  const read = CORPUS.map(([from, raw]) => parseBody(raw, from));
  expect(read.flat().length).toBeGreaterThan(CORPUS.length);
  const digest = new Bun.CryptoHasher("sha256").update(JSON.stringify(read)).digest("hex").slice(0, 16);
  expect(
    `v${READER_VERSION} ${PINNED[READER_VERSION]}`,
    "the reader's output changed: bump READER_VERSION and pin its digest beside the old one",
  ).toBe(`v${READER_VERSION} ${digest}`);
});
