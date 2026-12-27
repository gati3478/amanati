// What setup works out for a mailbox without asking: the server from the provider's published
// autoconfig, the folders from the marks the server itself gives them, a name for the profile.

import { describe, expect, test } from "bun:test";
import {
  addressParts,
  appPasswordOf,
  autoconfigUrl,
  BRIDGE,
  foldersFrom,
  imapFromAutoconfig,
  isProton,
  oauthOnly,
  mailboxName,
  mxDomains,
  preferredMx,
  serverFrom,
  typedForm,
  type Listed,
} from "../plugin/skills/amanati/scripts/setup/setup-mail.ts";

// The autoconfig format as Thunderbird's database serves it (read 25-11-2026 for two providers).
const config = (imap: string): string => `<clientConfig version="1.1">
  <emailProvider id="provider.test">
    <domain>provider.test</domain>
    <incomingServer type="pop3">
      <hostname>pop.provider.test</hostname>
      <port>995</port>
      <socketType>SSL</socketType>
      <username>%EMAILADDRESS%</username>
    </incomingServer>
    ${imap}
    <outgoingServer type="smtp">
      <hostname>smtp.provider.test</hostname>
      <port>465</port>
      <socketType>SSL</socketType>
      <username>%EMAILADDRESS%</username>
    </outgoingServer>
  </emailProvider>
</clientConfig>`;
const imap = (port: number, socket: string, username: string): string => `<incomingServer type="imap">
      <hostname>imap.provider.test</hostname>
      <port>${port}</port>
      <socketType>${socket}</socketType>
      <username>${username}</username>
      <authentication>password-cleartext</authentication>
    </incomingServer>`;

// How each provider's IMAP block stated its sign-in on 11-12-2026: outlook.com and hotmail.com
// OAuth2 alone (Microsoft ended passwords there on 16-09-2024), gmail.com both.
describe("oauthOnly", () => {
  const signsIn = (...ways: string[]): string =>
    config(
      imap(993, "SSL", "%EMAILADDRESS%").replace(
        /<authentication>.*<\/authentication>/,
        ways.map((w) => `<authentication>${w}</authentication>`).join(""),
      ),
    );

  test("a server that states OAuth2 and nothing else takes no password", () => {
    expect(oauthOnly(signsIn("OAuth2"))).toBe(true);
  });

  test("one that also takes a password, states no way at all, or is no IMAP server, is not ruled out", () => {
    expect(oauthOnly(signsIn("OAuth2", "password-cleartext"))).toBe(false);
    expect(oauthOnly(signsIn())).toBe(false);
    expect(oauthOnly(config(""))).toBe(false);
  });
});

describe("imapFromAutoconfig", () => {
  test("the IMAP server, never the POP or SMTP one, with the login as the provider writes it", () => {
    expect(imapFromAutoconfig(config(imap(993, "SSL", "%EMAILADDRESS%")), "someone@provider.test")).toEqual({
      imap: "imaps://imap.provider.test:993",
      starttls: false,
      user: "someone@provider.test",
    });
    expect(imapFromAutoconfig(config(imap(993, "SSL", "%EMAILLOCALPART%")), "someone@provider.test")?.user).toBe("someone");
  });

  test("STARTTLS is a plain connection upgraded", () => {
    expect(imapFromAutoconfig(config(imap(143, "STARTTLS", "%EMAILADDRESS%")), "someone@provider.test")).toEqual({
      imap: "imap://imap.provider.test:143",
      starttls: true,
      user: "someone@provider.test",
    });
  });

  test("a server that takes the password in the clear, or an answer with no IMAP server, is nothing", () => {
    expect(imapFromAutoconfig(config(imap(143, "plain", "%EMAILADDRESS%")), "someone@provider.test")).toBeNull();
    expect(imapFromAutoconfig(config(""), "someone@provider.test")).toBeNull();
    expect(imapFromAutoconfig("<html>Not Found</html>", "someone@provider.test")).toBeNull();
  });

  test("a host or port that is not one is nothing: the answer goes into a config", () => {
    expect(
      imapFromAutoconfig(config(imap(993, "SSL", "%EMAILADDRESS%")).replace("imap.provider.test", 'x" y'), "someone@provider.test"),
    ).toBeNull();
    expect(
      imapFromAutoconfig(config(imap(993, "SSL", "%EMAILADDRESS%")).replace("<port>993", "<port>abc"), "someone@provider.test"),
    ).toBeNull();
  });
});

describe("serverFrom", () => {
  test("a server typed by hand: host and port, TLS unless it says starttls", () => {
    expect(serverFrom("mail.example.test:993", "a@example.test")).toEqual({
      imap: "imaps://mail.example.test:993",
      starttls: false,
      user: "a@example.test",
    });
    expect(serverFrom("mail.example.test:143 starttls", "a@example.test")).toEqual({
      imap: "imap://mail.example.test:143",
      starttls: true,
      user: "a@example.test",
    });
    expect(serverFrom("mail.example.test", "a@example.test")).toBeNull();
    expect(serverFrom("", "a@example.test")).toBeNull();
  });

  test("a server's typed form, which serverFrom reads back as the same server", () => {
    const servers = [
      { imap: "imaps://imap.gmail.com:993", starttls: false },
      { imap: "imap://mail.example.test:143", starttls: true },
      BRIDGE,
    ];
    expect(servers.map(typedForm)).toEqual(["imap.gmail.com:993", "mail.example.test:143 starttls", "127.0.0.1:1143 starttls"]);
    for (const s of servers) {
      expect(serverFrom(typedForm(s), "a@example.test")).toEqual({ ...s, user: "a@example.test" });
    }
  });
});

// A domain that publishes no settings is asked about through its MX, as Thunderbird's own wizard
// does (FetchConfig.sys.mjs, read 22-12-2026): the host its mail goes to, then that host's domains.
describe("preferredMx", () => {
  test("the host of lowest preference, its trailing dot dropped, in lower case", () => {
    expect(
      preferredMx([
        { priority: 20, exchange: "Alt.Provider.Test." },
        { priority: 10, exchange: "MX.Provider.Test." },
        { priority: 30, exchange: "backup.provider.test" },
      ]),
    ).toBe("mx.provider.test");
  });

  test("a null MX (RFC 7505: no host, the domain takes no mail) names nothing, and is passed over beside a host", () => {
    expect(preferredMx([{ priority: 0, exchange: "" }])).toBeNull();
    expect(
      preferredMx([
        { priority: 0, exchange: "" },
        { priority: 10, exchange: "mx.provider.test" },
      ]),
    ).toBe("mx.provider.test");
    expect(preferredMx([])).toBeNull();
  });
});

describe("mxDomains", () => {
  test("the MX host's domains, nearest first, down to two labels: its own first label is the machine's", () => {
    expect(mxDomains("aspmx.l.google.com", "own.test")).toEqual(["l.google.com", "google.com"]);
    expect(mxDomains("smtp.google.com", "own.test")).toEqual(["google.com"]);
    expect(mxDomains("m365-test.mail.protection.outlook.com", "own.test")).toEqual([
      "mail.protection.outlook.com",
      "protection.outlook.com",
      "outlook.com",
    ]);
  });

  test("a host of two labels is its own domain; one of a single label has none", () => {
    expect(mxDomains("provider.test", "own.test")).toEqual(["provider.test"]);
    expect(mxDomains("localhost", "own.test")).toEqual([]);
  });

  test("an MX under the address's own domain names nothing new: the domain hosts its own mail", () => {
    expect(mxDomains("mx.mail.own.test", "own.test")).toEqual([]);
    expect(mxDomains("own.test", "own.test")).toEqual([]);
    expect(mxDomains("mx.notown.test", "own.test")).toEqual(["notown.test"]);
  });
});

// The pages each provider's own help named on 15-12-2026; AOL's could not be read, so it has none.
describe("appPasswordOf", () => {
  test("a provider the table holds: its app-password page, and the sites its login is found at, the page's host first", () => {
    expect(
      ["imap.gmail.com", "imap.mail.me.com", "imap.mail.yahoo.com", "imap.fastmail.com"].map((host) =>
        appPasswordOf({ imap: `imaps://${host}:993` }),
      ),
    ).toEqual([
      { takes: { page: "https://myaccount.google.com/apppasswords", bridge: false }, sites: ["myaccount.google.com", "imap.gmail.com"] },
      { takes: { page: "https://account.apple.com", bridge: false }, sites: ["account.apple.com", "imap.mail.me.com"] },
      { takes: { page: "https://login.yahoo.com/account/security", bridge: false }, sites: ["login.yahoo.com", "imap.mail.yahoo.com"] },
      { takes: { page: "https://app.fastmail.com/settings/security", bridge: false }, sites: ["app.fastmail.com", "imap.fastmail.com"] },
    ]);
  });

  test("any other provider: no page, and its IMAP host alone, in lower case", () => {
    expect(appPasswordOf({ imap: "imaps://IMAP.Provider.Test:993" })).toEqual({
      takes: { page: null, bridge: false },
      sites: ["imap.provider.test"],
    });
    expect(appPasswordOf({ imap: "imaps://imap.aol.com:993" })).toEqual({ takes: { page: null, bridge: false }, sites: ["imap.aol.com"] });
  });

  test("the Bridge: its own password, at its loopback host", () => {
    expect(appPasswordOf(BRIDGE)).toEqual({ takes: { page: null, bridge: true }, sites: ["127.0.0.1"] });
  });
});

describe("an address", () => {
  test("its two parts, the domain in lower case; anything else is no address", () => {
    expect(addressParts("Some.One@Provider.Test")).toEqual({ local: "Some.One", domain: "provider.test" });
    expect(addressParts("no-at-sign")).toBeNull();
    expect(addressParts("two@signs.test@signs.test")).toBeNull();
    expect(addressParts("someone@nodot")).toBeNull();
  });

  test("the autoconfig is asked by domain: nothing of the address is in its address", () => {
    expect(autoconfigUrl("provider.test")).toBe("https://autoconfig.thunderbird.net/v1.1/provider.test");
  });

  test("a Proton address is read through the local Bridge", () => {
    expect(["proton.me", "protonmail.com", "pm.me"].map(isProton)).toEqual([true, true, true]);
    expect(isProton("provider.test")).toBe(false);
    expect(BRIDGE).toEqual({ imap: "imap://127.0.0.1:1143", starttls: true });
  });
});

describe("mailboxName", () => {
  test("the provider's own word, numbered from the second mailbox there", () => {
    expect(mailboxName("gmail.com", [])).toBe("gmail");
    expect(mailboxName("gmail.com", ["gmail"])).toBe("gmail2");
    expect(mailboxName("gmail.com", ["gmail", "gmail2"])).toBe("gmail3");
    expect(mailboxName("proton.me", ["gmail"])).toBe("proton");
    expect(mailboxName("mail.co.uk", [])).toBe("mail");
    expect(mailboxName("Über-Post.example", [])).toBe("ber-post");
  });
});

describe("foldersFrom", () => {
  const f = (name: string, ...attributes: string[]): Listed => ({ name, attributes });

  test("a server with an all-mail folder: that and its trash are searched, and its archive is all mail when it marks no other", () => {
    const gmail = [
      f("Inbox", "\\HasNoChildren"),
      f("Orders"),
      f("[Gmail]", "\\Noselect"),
      f("[Gmail]/All Mail", "\\All", "\\HasNoChildren"),
      f("[Gmail]/Trash", "\\HasNoChildren", "\\Trash"),
      f("[Gmail]/Spam", "\\Junk"),
    ];
    expect(foldersFrom(gmail)).toEqual({ search: ["[Gmail]/All Mail", "[Gmail]/Trash"], archive: "[Gmail]/All Mail" });
  });

  test("an all-mail folder beside a marked archive: the archive is the archive", () => {
    const bridge = [f("Archive", "\\Archive"), f("Inbox"), f("Trash", "\\Trash"), f("All Mail", "\\All"), f("Spam", "\\Junk")];
    expect(foldersFrom(bridge)).toEqual({ search: ["All Mail", "Trash"], archive: "Archive" });
  });

  test("no all-mail folder: the inbox, the archive by its name, and the trash", () => {
    const icloud = [f("Archive"), f("Junk"), f("Inbox", "\\Noinferiors"), f("Deleted Messages", "\\Trash"), f("Sent Messages", "\\Sent")];
    expect(foldersFrom(icloud)).toEqual({ search: ["Inbox", "Archive", "Deleted Messages"], archive: "Archive" });
  });

  test("a bare server: its inbox alone, and nothing to archive to", () => {
    expect(foldersFrom([f("INBOX"), f("Sent", "\\Sent")])).toEqual({ search: ["INBOX"], archive: null });
    expect(foldersFrom([])).toEqual({ search: ["INBOX"], archive: null });
  });

  test("a folder that cannot be selected is never one of them", () => {
    expect(foldersFrom([f("INBOX"), f("Archive", "\\Noselect"), f("Archive/2026")])).toEqual({ search: ["INBOX"], archive: null });
  });
});
