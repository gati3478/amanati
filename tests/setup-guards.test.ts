// What setup must not get wrong whatever it is handed, from its review of 26-12-2026: two commands at
// once, a part added twice, a word or a flag it would have passed over, a list's number read off
// another list, a server that never answers, and a browser or a Bridge that is not the one it was.
// On the stand-ins of tests/setup-world.ts, as tests/setup-named.test.ts.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FORWARDER_TABLES } from "../plugin/skills/amanati/scripts/forwarders/forwarders.ts";
import { append, setKey, table } from "../plugin/skills/amanati/scripts/core/profile-text.ts";
import type { Addon } from "../plugin/skills/amanati/scripts/addon/addon.ts";
import { addonStep } from "../plugin/skills/amanati/scripts/setup/addon-step.ts";
import { draft, save } from "../plugin/skills/amanati/scripts/setup/draft.ts";
import { flagIo } from "../plugin/skills/amanati/scripts/setup/setup-io.ts";
import { quitIt, upgrade } from "../plugin/skills/amanati/scripts/setup/machine.ts";
import { fakeBin, himalayaBin, runScript, SCRIPTS } from "./harness.ts";
import {
  ALL_MAIL,
  BW,
  calls,
  DEAD_CAMEX,
  debuggingPort,
  folders,
  HIMALAYA,
  installable,
  mailItem,
  named,
  OP_OWN,
  opStored,
  PASSWORD_REFUSED,
  put,
  registry,
  stopWorlds,
  stored,
  TOKEN,
  withBrowser,
  world,
  type World,
  written,
} from "./setup-world.ts";

afterEach(stopWorlds);

const SECRETS = '# mine\n[secrets]\nmanager = "proton-pass"\n';
const DECLARE = "\n[declare]\nshipping = false\ngift_cards = false\n";
const AMAZON = '\n[amazon]\nlogin = "Personal/Amazon"\n';
const TOKEN_SECRETS =
  '[secrets]\nmanager = "proton-pass"\ntoken_command = ["security", "find-generic-password", "-s", "parcels", "-a", "proton-pass-token", "-w"]\n';
const ADDRESS = "me@provider.test";
const BOX_IN_PASS =
  '\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/one"\nsearch = ["INBOX"]\n';
const CHANGED = "the profile changed while this ran, and what was left to write no longer fits it: that is not written, run this again";

function seeded(text: string, bins: Record<string, string | null> = {}): World {
  const w = world(bins);
  mkdirSync(dirname(w.profile), { recursive: true });
  writeFileSync(w.profile, text);
  return w;
}

// himalaya on a server that takes the connection and never answers: the real one waits for good
// (3.0.0 at a loopback server, 40 s and still waiting, 26-12-2026).
const SILENT = 'case "$*" in --version) echo "himalaya v3.0.0";; *) exec /bin/sleep 30;; esac';

// A profile with no mailbox yet, and one its password is stored for.
function withMail(text = SECRETS, bins: Record<string, string | null> = {}): World {
  const w = seeded(text, bins);
  put(w, "folders-provider.json", ALL_MAIL);
  stored(w, { vault: "Personal", title: "Mail", urls: ["https://imap.provider.test"], email: ADDRESS, username: "me" });
  return w;
}

// [browser] as setup writes it, on a profile folder of its own.
const own = (w: World, binary: string, port: string): string =>
  `${SECRETS}${AMAZON}\n[browser]\nchromium = "${binary}"\nuser_data_dir = "${join(w.dir, ".local", "share", "amanati", "browser")}"\ncdp_url = "${port}"\n`;
const text = (w: World): string => readFileSync(w.profile, "utf8");
const held = (w: World) => draft(w.env, null, FORWARDER_TABLES);

// A note written into the profile, as a hand or another command would, by the first of the
// stand-in programs `w`'s command calls: after it read the profile, before it writes its part.
const NOTE = "# landed meanwhile";
const LAND = `if [ -f "$AMANATI_PROFILE" ] && [ ! -f "$STATE/landed" ]; then : > "$STATE/landed"; { echo "${NOTE}"; /bin/cat "$AMANATI_PROFILE"; } > "$STATE/with-note"; /bin/cat "$STATE/with-note" > "$AMANATI_PROFILE"; fi`;
function landing(w: World, ...programs: string[]): void {
  for (const program of programs) {
    const path = join(w.dir, program);
    writeFileSync(path, readFileSync(path, "utf8").replace("\n", `\n${LAND}\n`));
  }
}

describe("two commands at once", () => {
  test("each writes its own part into the profile as it stands then: neither is lost", async () => {
    const w = seeded(SECRETS + DECLARE);
    const [one, two] = [await held(w), await held(w)];
    save(one, (t) => setKey(t, "[declare]", "shipping", true));
    save(two, (t) => append(t, table("[amazon]", { login: "Personal/Amazon" })));
    expect(text(w)).toBe(`${(SECRETS + DECLARE).replace("shipping = false", "shipping = true")}${AMAZON}`);
    expect(two.text).toBe(text(w));
    expect(two.profile!.declare!.shipping).toBe(true);
    expect(existsSync(`${w.profile}.lock`)).toBe(false);
  });

  test("run together, both answers are in the profile", async () => {
    const w = seeded(SECRETS + DECLARE);
    const ran = await Promise.all([named(w, ["set", "declare.shipping", "true"]), named(w, ["set", "declare.gift_cards", "true"])]);
    expect(ran.map((r) => [r.code, r.err])).toEqual([
      [0, ""],
      [0, ""],
    ]);
    expect(written(w).declare).toEqual({ shipping: true, gift_cards: true });
  });

  test("a hand's edit made meanwhile stays", async () => {
    const w = seeded(SECRETS + DECLARE);
    const d = await held(w);
    writeFileSync(w.profile, `# a note\n${SECRETS}${DECLARE}`);
    save(d, (t) => setKey(t, "[declare]", "shipping", true));
    expect(text(w)).toBe(`# a note\n${(SECRETS + DECLARE).replace("shipping = false", "shipping = true")}`);
  });

  // Every command that writes, each with the program it calls to prove its part.
  describe("what landed while a command proved its part is still there after it:", () => {
    const TOKENED = `${TOKEN_SECRETS}token_expires = "${new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10)}"\n`;
    const BOX =
      '\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/Mail"\nsearch = ["INBOX"]\n';
    const inParcels = (w: World): void => {
      for (const [name, value] of [
        ["keychain", TOKEN],
        ["token", TOKEN],
        ["token-vault", "Parcels"],
        ["vaults", "Parcels\n"],
        ["agents", "- [id1]: parcels (expires: 2027-11-25)\n"],
      ] as const) {
        put(w, name, value);
      }
    };
    const cases: [what: string, before: string, argv: string[], program: string, ready?: (w: World) => void][] = [
      ["add forwarder", SECRETS, ["add", "forwarder", "boxette", "--login", "Personal/Boxette"], "pass-cli"],
      ["add mailbox", SECRETS, ["add", "mailbox", ADDRESS], "himalaya"],
      [
        "add amazon",
        `${SECRETS}\n[browser]\nchromium = "/nowhere/chromium"\n`,
        ["add", "amazon", "--login", "Personal/Amazon"],
        "pass-cli",
      ],
      ["set amazon.login", SECRETS + AMAZON, ["set", "amazon.login", "Personal/New"], "pass-cli"],
      [
        "set a mailbox's archive",
        SECRETS + BOX,
        ["set", "mailboxes.one.archive", "y"],
        "himalaya",
        (w) => put(w, "folders-one.json", folders(["INBOX"], ["Kept", "\\Archive"])),
      ],
      ["add secrets, moving a login and making the token", SECRETS + AMAZON, ["add", "secrets", "--token", "y"], "pass-cli"],
      ["add secrets, renewing the token", TOKENED, ["add", "secrets", "--renew", "y", "--vault", "Parcels"], "security", inParcels],
      ["add secrets, finding the token's day", TOKEN_SECRETS, ["add", "secrets", "--vault", "Parcels"], "security", inParcels],
    ];
    for (const [what, before, argv, program, ready] of cases) {
      test(what, async () => {
        const w = withMail(before);
        stored(
          w,
          { vault: "Personal", title: "Mail", urls: ["https://imap.provider.test"], email: ADDRESS, username: "me" },
          { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] },
          { vault: "Personal", title: "Amazon", urls: ["https://www.amazon.com"] },
          { vault: "Personal", title: "New", urls: ["https://www.amazon.com"] },
        );
        ready?.(w);
        landing(w, program);
        const r = await named(w, argv, registry(w, "none"));
        expect([r.err, r.code]).toEqual(["", 0]);
        expect(text(w)).toStartWith(`${NOTE}\n`);
        expect(text(w)).not.toBe(`${NOTE}\n${before}`);
      });
    }

    test("a token near its end whose day a hand wrote its own way: said, and nothing is renewed", async () => {
      const before = TOKENED.replace("token_expires", '"token_expires"');
      const w = seeded(before);
      inParcels(w);
      const r = await named(w, ["add", "secrets", "--renew", "y", "--vault", "Parcels"]);
      expect([r.code, r.err.trim()]).toEqual([1, `setup: secrets.token_expires is written another way in ${w.profile}: edit it there`]);
      expect(text(w)).toBe(before);
      // The day was said before a new token was made: one made whose day is nowhere is offered again.
      expect(calls(w).filter((c) => c.includes("agent renew"))).toEqual([]);
    });

    test("add amazon --browser", async () => {
      const w = seeded(SECRETS);
      const [chrome, brave] = [withBrowser(w, "Google Chrome"), withBrowser(w, "Brave")];
      const chromium = debuggingPort(w);
      await chromium.quit();
      // In front of its port: the command's first question to it lands the note, once.
      let landed = false;
      const port = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (req) => {
          if (!landed) {
            landed = true;
            writeFileSync(w.profile, `${NOTE}\n${text(w)}`);
          }

          return fetch(`${chromium.url}${new URL(req.url).pathname}`, { method: req.method });
        },
      });
      writeFileSync(w.profile, own(w, chrome, `http://127.0.0.1:${port.port}`));
      await named(w, ["add", "amazon", "--browser", brave]);
      await port.stop(true);
      expect(text(w)).toStartWith(`${NOTE}\n`);
      expect(written(w).browser).toMatchObject({ chromium: brave });
    });

    test("an add-on's own part", async () => {
      const w = seeded(SECRETS);
      const d = await held(w);
      const setup = {
        ask: async () => ({ header: "[dashboard]", values: { url: "https://page.test/mine" } }),
        check: async () => {
          writeFileSync(w.profile, `${NOTE}\n${SECRETS}`);
          return null;
        },
        done: async () => true,
      };
      await addonStep(flagIo(new Map()), d, { setup } as unknown as Addon);
      expect(text(w)).toBe(`${NOTE}\n${SECRETS}\n[dashboard]\nurl = "https://page.test/mine"\n`);
    });

    test("a first profile's [secrets], with or without a token: another's stays, and the command stops", async () => {
      for (const token of ["y", "n"]) {
        const w = world();
        mkdirSync(dirname(w.profile), { recursive: true });
        const path = join(w.dir, "pass-cli");
        const begun = '[secrets]\nmanager = "bitwarden"\n';
        put(w, "begun", begun);
        writeFileSync(
          path,
          readFileSync(path, "utf8").replace("\n", '\n[ -f "$AMANATI_PROFILE" ] || /bin/cat "$STATE/begun" > "$AMANATI_PROFILE"\n'),
        );
        const r = await named(w, ["add", "secrets", "--token", token]);
        expect([r.err.trim(), r.code]).toEqual([`setup: ${CHANGED}`, 1]);
        expect(text(w)).toBe(begun);
      }
    });
  });

  test("a write waits for the one under way, and is made once that is over", async () => {
    const w = seeded(SECRETS + DECLARE);
    writeFileSync(`${w.profile}.lock`, "");
    const run = named(w, ["set", "declare.shipping", "true"]);
    await Bun.sleep(700);
    expect(text(w)).toBe(SECRETS + DECLARE);
    writeFileSync(w.profile, `${NOTE}\n${SECRETS}${DECLARE}`);
    rmSync(`${w.profile}.lock`);
    expect((await run).err).toBe("");
    expect(text(w)).toBe(`${NOTE}\n${(SECRETS + DECLARE).replace("shipping = false", "shipping = true")}`);
  });

  test("[secrets] changed meanwhile: what was proven was read through the old ones, so the command stops", async () => {
    const w = seeded(SECRETS + DECLARE);
    const d = await held(w);
    const other = (SECRETS + DECLARE).replace("proton-pass", "bitwarden");
    writeFileSync(w.profile, other);
    expect(() => save(d, (t) => setKey(t, "[declare]", "shipping", true))).toThrow(CHANGED);
    expect(text(w)).toBe(other);
  });

  test("a forwarder's part that another command wrote first stops it in those words, never as a login that is no answer", async () => {
    const w = seeded(SECRETS + DECLARE);
    stored(w, { vault: "Personal", title: "Boxette", urls: ["https://boxette.ge"] });
    const path = join(w.dir, "pass-cli");
    put(w, "theirs", `${SECRETS}${DECLARE}\n[forwarders.boxette]\nname = "Boxette"\nlogin = "Personal/Other"\n`);
    writeFileSync(path, readFileSync(path, "utf8").replace("\n", '\n/bin/cat "$STATE/theirs" > "$AMANATI_PROFILE"\n'));
    const r = await named(
      w,
      [
        ..."add forwarder boxette --login Personal/Boxette --insurance-top-up y --customs-service n".split(" "),
        "--always-on-services",
        "113",
      ],
      registry(w, "none"),
    );
    expect([r.code, r.err.trim()]).toEqual([1, `setup: ${CHANGED}`]);
    expect(r.out).not.toContain("FIX");
    expect(text(w)).toBe(readFileSync(join(w.state, "theirs"), "utf8"));
  });

  test("the same part from both: the second stops and writes nothing, saying to run it again", async () => {
    const w = seeded(SECRETS);
    const amazon = (t: string): string => append(t, table("[amazon]", { login: "Personal/Amazon" }));
    const [one, two] = [await held(w), await held(w)];
    save(one, amazon);
    expect(() => save(two, amazon)).toThrow(CHANGED);
    expect(text(w)).toBe(SECRETS + AMAZON);
    expect(two.text).toBe(SECRETS);
    expect(existsSync(`${w.profile}.lock`)).toBe(false);
  });

  test("a table one takes out while the other edits it: the edit stops, and the table stays out", async () => {
    const box =
      '\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/one"\nsearch = ["INBOX"]\n';
    const w = seeded(SECRETS + box);
    const d = await held(w);
    writeFileSync(w.profile, SECRETS);
    expect(() => save(d, (t) => setKey(t, "[[mailboxes]]", "archive", "Kept", 'name = "one"'))).toThrow(CHANGED);
    expect(text(w)).toBe(SECRETS);
  });

  test("a first profile begun by both: the second stops, since what it proved was read through its own [secrets]", async () => {
    const w = world();
    const d = await held(w);
    d.text = SECRETS; // as ownSession holds it, unwritten
    const begun = '[secrets]\nmanager = "bitwarden"\n';
    mkdirSync(dirname(w.profile), { recursive: true });
    writeFileSync(w.profile, begun);
    expect(() => save(d, (t) => append(t, table("[amazon]", { login: "Personal/Amazon" })))).toThrow(CHANGED);
    expect(text(w)).toBe(begun);

    // `add secrets`, which held nothing: a second [secrets] is none.
    const bare = world();
    const late = await held(bare);
    mkdirSync(dirname(bare.profile), { recursive: true });
    writeFileSync(bare.profile, begun);
    expect(() => save(late, (t) => append(t, table("[secrets]", { manager: "proton-pass" })))).toThrow(CHANGED);
    expect(text(bare)).toBe(begun);
  });

  test("an edit the reader refuses with nothing changed meanwhile is refused in the reader's own words", async () => {
    const w = seeded(SECRETS);
    const d = await held(w);
    expect(() => save(d, (t) => append(t, table("[amazon]", { login: "NoVault" })))).toThrow("amazon.login must be <vault>/<item title>");
    expect(text(w)).toBe(SECRETS);
  });

  test("a command's own write is no change of another's, under Windows' line ends too", async () => {
    for (const ends of ["\n", "\r\n"]) {
      const w = seeded((SECRETS + DECLARE).replaceAll("\n", ends));
      const d = await held(w);
      save(d, (t) => setKey(t, "[declare]", "shipping", true));
      const before = text(w);
      expect(() => save(d, (t) => append(t, table("[amazon]", { login: "NoVault" })))).toThrow("amazon.login must be <vault>/<item title>");
      expect(text(w)).toBe(before);
    }
  });

  test("a hand's edit made meanwhile in a profile with Windows' line ends stays, and so do they", async () => {
    const windows = (t: string): string => t.replaceAll("\n", "\r\n");
    const w = seeded(windows(SECRETS + DECLARE));
    const d = await held(w);
    writeFileSync(w.profile, windows(`${NOTE}\n${SECRETS}${DECLARE}`));
    save(d, (t) => append(setKey(t, "[declare]", "shipping", true), table("[amazon]", { login: "Personal/Amazon" })));
    expect(text(w)).toBe(windows(`${NOTE}\n${(SECRETS + DECLARE).replace("shipping = false", "shipping = true")}${AMAZON}`));
  });
});

describe("add mailbox", () => {
  test("one the profile has is refused by its name there, in any case of its address, and nothing is asked of a server", async () => {
    const w = withMail();
    expect((await named(w, ["add", "mailbox", ADDRESS])).err).toBe("");
    const before = text(w);
    const asked = calls(w).length;
    for (const address of [ADDRESS, "Me@Provider.test"]) {
      const r = await named(w, ["add", "mailbox", address]);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(
        `setup: ${address} is in the profile, as mailbox provider: \`setup.ts set mailboxes.provider.archive y\` has its received mail archived, \`setup.ts remove mailbox provider\` takes it out`,
      );
    }

    expect(calls(w)).toHaveLength(asked);
    expect(text(w)).toBe(before);
  });

  test("proven on a profile of its own: himalaya's password command finds the mailbox there, and nothing of it is left", async () => {
    const trials = (w: World): string[] => readdirSync(join(w.dir, ".cache", "amanati")).filter((f) => f.startsWith("trial-"));
    const w = withMail();
    expect((await named(w, ["add", "mailbox", ADDRESS])).err).toBe("");
    expect(trials(w)).toEqual([]);

    // Refused by the server, it leaves nothing either.
    stored(w, { vault: "Personal", title: "Other", urls: ["https://imap.provider.test"], email: "other@provider.test", username: "other" });
    const before = text(w);
    expect((await named(w, ["add", "mailbox", "other@provider.test"])).err).toContain(PASSWORD_REFUSED);
    expect(trials(w)).toEqual([]);
    expect(text(w)).toBe(before);
  });

  test("two added at once each get their own server's folders", async () => {
    const w = withMail();
    put(w, "folders-gmail.json", folders(["INBOX"], ["[Gmail]/All Mail", "\\All"]));
    stored(
      w,
      { vault: "Personal", title: "Mail", urls: ["https://imap.provider.test"], email: ADDRESS, username: "me" },
      { vault: "Personal", title: "Google", urls: ["https://myaccount.google.com"], email: "me@gmail.com" },
    );
    const ran = await Promise.all([ADDRESS, "me@gmail.com"].map((a) => named(w, ["add", "mailbox", a])));
    expect(ran.map((r) => r.err)).toEqual(["", ""]);
    const found = Object.fromEntries((written(w).mailboxes as { name: string; search: string[] }[]).map((m) => [m.name, m.search]));
    expect(found).toEqual({ provider: ["Everything", "Bin"], gmail: ["[Gmail]/All Mail"] });
  });

  test("one the profile has is told however its server is written there: in capitals, its usual port left out", async () => {
    const w = withMail();
    await named(w, ["add", "mailbox", ADDRESS]);
    writeFileSync(w.profile, text(w).replace("imaps://imap.provider.test:993", "imaps://IMAP.Provider.test"));
    const r = await named(w, ["add", "mailbox", ADDRESS]);
    expect(r.err.trim()).toStartWith(`setup: ${ADDRESS} is in the profile, as mailbox provider: `);
  });

  test("one the profile has is told by a server a hand wrote with no scheme, and by a plain port's usual number", async () => {
    for (const [typed, spelled] of [
      ["mail.filtered.test:993", "mail.filtered.test"],
      ["mail.filtered.test:993", "Mail.Filtered.test:993"],
      ["mail.filtered.test:143 starttls", "imap://mail.filtered.test"],
    ] as const) {
      const box = `\n[[mailboxes]]\nname = "mine"\nimap = "${spelled}"\nuser = "me@filtered.test"\npassword = "Personal/Mail"\nsearch = ["INBOX"]\n`;
      const w = seeded(SECRETS + box);
      const r = await named(w, ["add", "mailbox", "me@filtered.test", "--imap", typed]);
      expect([r.code, r.err]).toEqual([1, expect.stringMatching(/^setup: me@filtered\.test is in the profile, as mailbox mine: /)]);
    }
  });

  test("a hand's address of another mailbox that is none stops nothing", async () => {
    const box = BOX_IN_PASS.replace("imaps://imap.provider.test:993", "no address");
    expect((await named(withMail(SECRETS + box), ["add", "mailbox", ADDRESS])).err).toBe("");
  });

  test("--imap naming the server its domain publishes is taken however it is written", async () => {
    for (const typed of ["IMAP.Provider.test:993", "imap.provider.test", " imaps://imap.provider.test:993"]) {
      expect((await named(withMail(), ["add", "mailbox", ADDRESS, "--imap", typed])).err).toBe("");
    }
  });

  test("is proven through the profile's own token, which its password is read under from then on", async () => {
    const w = withMail(TOKEN_SECRETS);
    for (const [name, value] of [
      ["keychain", TOKEN],
      ["token", TOKEN],
      ["token-vault", "Personal"],
    ] as const) {
      put(w, name, value);
    }

    // himalaya's password command, whose calls are not logged, is refused with no token.
    const cli = join(w.dir, "pass-cli");
    const alone = `[ "$1 $2" = "item view" ] && [ -z "$PROTON_PASS_SESSION_DIR" ] && { echo "invented: read with no token" >&2; exit 1; }`;
    writeFileSync(
      cli,
      readFileSync(cli, "utf8").replace("\n", () => `\n${alone}\n`),
    );

    const r = await named(w, ["add", "mailbox", ADDRESS, "--login", "Personal/Mail"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    const reads = calls(w).filter((c) => c.startsWith("pass-cli item view"));
    expect(reads).not.toEqual([]);
    expect(reads.filter((c) => !c.endsWith("[token]"))).toEqual([]);
  });

  // himalaya's password command reads the trial's profile, in a folder that holds no file of the user's.
  test("is added to a profile whose look is a file of the user's own beside it", async () => {
    const w = withMail(`${SECRETS}\n[dashboard]\nlook = "mine.json"\n`);
    writeFileSync(join(dirname(w.profile), "mine.json"), readFileSync(join(SCRIPTS, "../dashboard/looks/gruvbox-hard.json"), "utf8"));
    const r = await named(w, ["add", "mailbox", ADDRESS]);
    expect([r.err, r.code]).toEqual(["", 0]);
  });

  test("each is proven in a folder of its own, so two at once never read each other's config", async () => {
    const w = withMail();
    await named(w, ["add", "mailbox", ADDRESS]);
    await named(w, ["remove", "mailbox", "provider"]);
    await named(w, ["add", "mailbox", ADDRESS]);
    const configs = calls(w).flatMap((c) => /-c (\S+\/trial-\S+)/.exec(c)?.[1] ?? []);
    expect(new Set(configs).size).toBe(2);
  });

  test("--imap naming another server than a Proton address's Bridge is refused, never dropped", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "mailbox", "me@proton.me", "--imap", "mail.elsewhere.test:993"]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      `setup: proton.me's mail is read at 127.0.0.1:1143, not at --imap "mail.elsewhere.test:993": leave --imap out`,
    ]);
    expect(calls(w)).toEqual([]);
  });

  test("another login at the same server is another mailbox", async () => {
    const w = withMail();
    await named(w, ["add", "mailbox", ADDRESS]);
    put(w, "folders-provider2.json", ALL_MAIL);
    stored(w, { vault: "Personal", title: "Other", urls: ["https://imap.provider.test"], email: "other@provider.test", username: "other" });
    expect((await named(w, ["add", "mailbox", "other@provider.test"])).err).toBe("");
    // The same login at another server, too: the address alone names no mailbox.
    writeFileSync(w.profile, text(w).replaceAll("imap.provider.test", "imap.elsewhere.test"));
    put(w, "folders-provider3.json", ALL_MAIL);
    stored(w, { vault: "Personal", title: "Mail", urls: ["https://imap.provider.test"], email: ADDRESS, username: "me" });
    expect((await named(w, ["add", "mailbox", ADDRESS])).err).toBe("");
    expect((written(w).mailboxes as { name: string }[]).map((m) => m.name)).toEqual(["provider", "provider2", "provider3"]);
  });

  test("a password the server refuses: what it takes is said, the page that makes one where it is known", async () => {
    const refused = (name: string): string => `setup: himalaya -a ${name} --json imap failed: ${PASSWORD_REFUSED}.`;
    const w = seeded(SECRETS);
    stored(w, { vault: "Personal", title: "Google", urls: ["https://myaccount.google.com"], email: "me@gmail.com" });
    const gmail = await named(w, ["add", "mailbox", "me@gmail.com"]);
    expect(gmail.code).toBe(1);
    expect(gmail.err.trim()).toBe(
      `${refused("gmail")} It takes an app password, made at https://myaccount.google.com/apppasswords, not the one you sign in to its site with`,
    );

    stored(w, { vault: "Personal", title: "Mail", urls: ["https://imap.provider.test"], email: ADDRESS, username: "me" });
    const other = await named(w, ["add", "mailbox", ADDRESS]);
    expect(other.err.trim()).toBe(
      `${refused("provider")} Many providers take only an app password here, made in the account's own settings, not the one you sign in to the site with`,
    );

    stored(w, { vault: "Personal", title: "Bridge", urls: ["https://127.0.0.1"], email: "me@proton.me" });
    const bridge = await named(w, ["add", "mailbox", "me@proton.me"]);
    expect(bridge.err.trim()).toBe(
      `${refused("proton")} It takes the password Proton Mail Bridge shows for this mailbox, not your Proton one`,
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("a failure that is not the password's is said as it is, with no word of one", async () => {
    for (const why of [
      "cannot connect to the server",
      "IMAP AUTHENTICATE PLAIN failed: NO [UNAVAILABLE] Temporary authentication failure",
      "IMAP AUTHENTICATE PLAIN failed: NO [inuse] Mailbox is locked",
      "IMAP AUTHENTICATE PLAIN failed: NO [ALERT] Too many simultaneous connections. (Failure)",
    ]) {
      const w = withMail(SECRETS, { himalaya: himalayaBin(`refuse "${why}"`) });
      const r = await named(w, ["add", "mailbox", ADDRESS]);
      expect(r.err.trim()).toBe(`setup: himalaya -a provider --json imap failed: ${why}`);
    }
  });

  test("a server that never answers stops it once the limit is up, and nothing is written", async () => {
    const w = withMail(SECRETS, { himalaya: SILENT });
    w.env.AMANATI_MAIL_LIMIT_MS = "400";
    const from = Date.now();
    const r = await named(w, ["add", "mailbox", ADDRESS]);
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: himalaya -a provider --json imap failed: no answer in 0.4 s: its mail server is silent, or the password manager waits for you",
    );
    expect(text(w)).toBe(SECRETS);
  });

  test("himalaya 2, which reads none of what the scripts write, stops it before a login is looked for, with the command that upgrades it", async () => {
    const old = `case "$*" in --version) echo "himalaya v2.2.1 +imap";; *) echo "himalaya $*" >> "$CALLS"; exit 2;; esac`;
    const stop = `setup: himalaya is 2.2.1, older than 3: in a terminal run \`${upgrade("himalaya")}\`, then run this again`;
    const w = withMail(SECRETS, { himalaya: old });
    const r = await named(w, ["add", "mailbox", ADDRESS]);
    expect([r.code, r.err.trim()]).toEqual([1, stop]);
    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS);

    // `install`, on a profile with a mailbox, does not call it installed.
    const box =
      '\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/one"\nsearch = ["INBOX"]\n';
    const has = await named(seeded(SECRETS + box, { himalaya: old }), ["install"]);
    expect([has.code, has.err.trim(), has.out]).toEqual([1, stop, ""]);
  });

  test("himalaya 2 put there by setup's own install stops it too", async () => {
    const w = withMail(SECRETS, { himalaya: null });
    installable(w, ["himalaya"]);
    put(w, "stand-in-himalaya", '#!/bin/sh\necho "himalaya v2.2.1 +imap"\n');
    const r = await named(w, ["add", "mailbox", ADDRESS, "--install", "y"]);
    expect([r.code, r.err.trim()]).toEqual([1, expect.stringMatching(/^setup: himalaya is 2\.2\.1/)]);
    expect(text(w)).toBe(SECRETS);
  });

  test("--imap that is no server is named, with the form it takes: no port, one past the last, no host", async () => {
    const w = seeded(SECRETS);
    for (const typed of ["mail.elsewhere.test", "mail.elsewhere.test:99999", ":993", ""]) {
      const r = await named(w, ["add", "mailbox", "me@elsewhere.test", "--imap", typed]);
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(`setup: --imap ${JSON.stringify(typed)} is no server as host:port, such as imap.example.com:993`);
    }

    expect(text(w)).toBe(SECRETS);
  });
});

describe("the Bridge's certificate", () => {
  const PEM = "-----BEGIN CERTIFICATE-----\naW52ZW50ZWQ=\n-----END CERTIFICATE-----\n";
  const OTHER = PEM.replace("aW52ZW50ZWQ=", "b3RoZXI=");
  const proton = (w: World): void => {
    put(w, "folders-proton.json", folders(["INBOX"]));
    put(w, "folders-pm.json", folders(["INBOX"]));
    stored(
      w,
      { vault: "Personal", title: "Bridge", urls: ["https://127.0.0.1"], email: "me@proton.me" },
      { vault: "Personal", title: "Second", urls: ["https://127.0.0.1"], email: "me@pm.me" },
    );
  };
  const certOf = (w: World): string => join(dirname(w.profile), "bridge-cert.pem");

  test("one left beside the profile that no mailbox uses is read off the Bridge anew", async () => {
    const w = seeded(SECRETS);
    proton(w);
    writeFileSync(certOf(w), OTHER);
    expect((await named(w, ["add", "mailbox", "me@proton.me"])).err).toBe("");
    expect(readFileSync(certOf(w), "utf8")).toBe(PEM);
  });

  test("a mailbox the profile has is said to be there with the Bridge not running, or showing another", async () => {
    const w = seeded(SECRETS);
    proton(w);
    await named(w, ["add", "mailbox", "me@proton.me"]);
    fakeBin(w.dir, "openssl", "exit 1");
    const r = await named(w, ["add", "mailbox", "me@proton.me"]);
    expect(r.err.trim()).toStartWith("setup: me@proton.me is in the profile, as mailbox proton: ");
  });

  test("one a mailbox was added with, its file gone, is read off the Bridge again", async () => {
    const w = seeded(SECRETS);
    proton(w);
    await named(w, ["add", "mailbox", "me@proton.me"]);
    rmSync(certOf(w));
    expect((await named(w, ["add", "mailbox", "me@pm.me"])).err).toBe("");
    expect(readFileSync(certOf(w), "utf8")).toBe(PEM);
  });

  test("one a mailbox was added with is kept: the Bridge showing it, however the file is laid out, takes a second mailbox", async () => {
    const w = seeded(SECRETS);
    proton(w);
    await named(w, ["add", "mailbox", "me@proton.me"]);
    const kept = PEM.replaceAll("\n", "\r\n");
    writeFileSync(certOf(w), kept);
    expect((await named(w, ["add", "mailbox", "me@pm.me"])).err).toBe("");
    expect(readFileSync(certOf(w), "utf8")).toBe(kept);
    const [first, second] = written(w).mailboxes as { cert: string }[];
    expect(second!.cert).toBe(first!.cert);
  });

  test("another than the one a mailbox was added with stops before a password goes anywhere, saying what a Bridge installed again needs", async () => {
    const w = seeded(SECRETS);
    proton(w);
    await named(w, ["add", "mailbox", "me@proton.me"]);
    writeFileSync(certOf(w), OTHER);
    const before = [text(w), calls(w).filter((c) => c.startsWith("himalaya")).length];
    const r = await named(w, ["add", "mailbox", "me@pm.me"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: Proton Mail Bridge shows another certificate than the one mailbox proton was added with. If you installed the Bridge again, `setup.ts remove mailbox proton`, then add it again",
    );
    expect(readFileSync(certOf(w), "utf8")).toBe(OTHER);
    expect([text(w), calls(w).filter((c) => c.startsWith("himalaya")).length]).toEqual(before);

    // Taken out, the way is clear.
    await named(w, ["remove", "mailbox", "proton"]);
    expect((await named(w, ["add", "mailbox", "me@pm.me"])).err).toBe("");
    expect(readFileSync(certOf(w), "utf8")).toBe(PEM);
  });

  test("none stored for a Proton address: the stop asks for the Bridge's own password, and leaves no certificate behind", async () => {
    const w = seeded(SECRETS);
    stored(w, { vault: "Personal", title: "Elsewhere", urls: ["https://elsewhere.test"] });
    const r = await named(w, ["add", "mailbox", "me@proton.me"]);
    expect(r.err.trim()).toBe(
      "setup: Proton Pass holds no password for me@proton.me: store the password Proton Mail Bridge shows for this mailbox, not your Proton one, there with the address https://127.0.0.1 and the user name me@proton.me, then run this again",
    );
    expect(existsSync(certOf(w))).toBe(false);
  });

  test("a Bridge that takes the connection and says nothing is one that did not answer", async () => {
    const w = seeded(SECRETS, { openssl: 'case "$1" in s_client) exec /bin/sleep 30;; esac' });
    w.env.AMANATI_MAIL_LIMIT_MS = "400";
    const from = Date.now();
    const r = await named(w, ["add", "mailbox", "me@proton.me"]);
    expect(Date.now() - from).toBeLessThan(15_000);
    expect(r.err.trim()).toEndWith("no Bridge answered on 127.0.0.1:1143: start it, then run this again");
  });
});

describe("under a token, a login's title that the vault lacks", () => {
  test("is answered with the vault's titles, by name alone: a number is one off the logins found, never off this list", async () => {
    const w = seeded(TOKEN_SECRETS);
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    const r = await named(w, ["add", "amazon", "--login", "Amazn"]);
    expect(r.err.trim()).toBe(
      [
        'setup: --login "Amazn" is no answer to:',
        "",
        "--login",
        '  Amazon: which item in "Parcels" holds your Amazon login?',
        "    Optional: lets an order be read from Amazon's own page.",
        "      Amazon",
        "      Boxette",
        "      Mail",
        "    Its title.",
      ].join("\n"),
    );
  });

  test("is refused when two of the vault's logins carry it: either could be meant", async () => {
    const w = seeded(TOKEN_SECRETS);
    put(w, "keychain", TOKEN);
    put(w, "token", TOKEN);
    put(w, "token-vault", "Parcels");
    put(
      w,
      "titles",
      JSON.stringify({ items: ["Amazon", "Boxette", "Amazon"].map((title, i) => ({ id: `${i}`, share_id: "share", title })) }),
    );
    for (const login of ["Amazon", "Parcels/Amazon"]) {
      const r = await named(w, ["add", "amazon", "--login", login]);
      expect([r.code, r.err.trim()]).toEqual([
        1,
        'setup: "Parcels/Amazon" names more than one item: give all but the one meant another title in Proton Pass, then run this again',
      ]);
    }

    expect(text(w)).toBe(TOKEN_SECRETS);
  });
});

// A reference names its login by title, so one two items share names neither: the manager would take
// one unsaid, and at one site the wrong person's.
describe("a title two items of a vault share", () => {
  const at = (title: string, vault = "Personal", site = "boxette.ge") => ({ vault, title, urls: [`https://${site}`] });
  const BOTH = [at("Boxette"), at("Boxette")];
  const stop = (ref: string, manager = "Proton Pass"): string =>
    `setup: "${ref}" names more than one item: give all but the one meant another title in ${manager}, then run this again`;
  const OWN_OP = '[secrets]\nmanager = "1password"\naccount = "my"\n';

  test("stops a forwarder whose one login found carries it, and the pick that takes it, never the pick of another", async () => {
    const add = ["add", "forwarder", "boxette"];
    const one = seeded(SECRETS);
    stored(one, ...BOTH);
    const r = await named(one, add, registry(one, "none"));
    expect([r.out, r.err.trim(), r.code]).toEqual(["", stop("Personal/Boxette"), 1]);
    expect(text(one)).toBe(SECRETS);

    const two = seeded(SECRETS);
    stored(two, ...BOTH, at("Boxette", "Work"));
    // The other of the two, given a title of its own, is a line of the list too: its numbers move.
    expect((await named(two, [...add, "--login", "1"], registry(two, "none"))).err.trim()).toBe(
      `${stop("Personal/Boxette")} with --login "Personal/Boxette", since a number may name another by then`,
    );
    expect(text(two)).toBe(SECRETS);
    const other = await named(two, [...add, "--login", "2"], registry(two, "none"));
    expect([other.err, other.code]).toEqual(["", 0]);
    expect(other.lines[0]).toBe("  ok   Boxette (boxette.ge): login Work/Boxette, as picked");
    expect(text(two)).toContain('login = "Work/Boxette"');
  });

  test("is not one login of a vault whose name is listed twice", async () => {
    const w = seeded(SECRETS);
    stored(w, at("Boxette"));
    put(w, "vaults", "Personal\nPersonal\n");
    const r = await named(w, ["add", "forwarder", "boxette"], registry(w, "none"));
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(r.lines).toContain("  ok   Boxette: login Personal/Boxette, found by its address");
  });

  test("given to `set` for a forwarder is refused before either is signed in with", async () => {
    for (const [ref, had, bins, keep, manager, secrets] of [
      ["Personal/Boxette", "Personal/Had", {}, stored, "Proton Pass", SECRETS],
      ["op://Personal/Boxette", "op://Personal/Had", { op: OP_OWN }, opStored, "1Password", OWN_OP],
    ] as const) {
      const before = `${secrets}${DECLARE}\n[forwarders.boxette]\nname = "Boxette"\nlogin = "${had}"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = true\ncustoms_service = true\n`;
      const w = seeded(before, bins);
      keep(w, ...BOTH);
      const r = await named(w, ["set", "forwarders.boxette.login", ref], registry(w, "none"));
      expect([r.out, r.err.trim(), r.code]).toEqual(["", stop(ref, manager), 1]);
      expect(w.boxette.requests).toEqual([]);
      expect(calls(w).filter((c) => /item (view|get)/.test(c))).toEqual([]);
      expect(text(w)).toBe(before);
    }
  });

  test("stops one typed under --login or given to `set`, in any case, before it is written", async () => {
    const shop = [at("Shop", "Personal", "www.amazon.com"), at("shop", "Personal", "www.amazon.com")];
    for (const [ref, bins, keep, manager, secrets] of [
      ["Personal/Shop", {}, stored, "Proton Pass", SECRETS],
      ["op://Personal/Shop", { op: OP_OWN }, opStored, "1Password", OWN_OP],
    ] as const) {
      const before = `${secrets}\n[browser]\nchromium = "/nowhere/chromium"\n`;
      const w = seeded(before, bins);
      keep(w, ...shop);
      const added = await named(w, ["add", "amazon", "--login", ref]);
      expect([added.err.trim(), added.code]).toEqual([stop(ref, manager), 1]);
      expect(text(w)).toBe(before);
    }

    const w = seeded(SECRETS + AMAZON);
    stored(w, ...shop);
    const set = await named(w, ["set", "amazon.login", "Personal/Shop"]);
    expect([set.err.trim(), set.code]).toEqual([stop("Personal/Shop"), 1]);
    expect(text(w)).toBe(SECRETS + AMAZON);
  });
});

// A login is moved in 1Password first and named in the profile after: one the profile could not then
// name would be found by neither.
describe("logins moved for a token", () => {
  const LOGINS = [
    { vault: "Personal", title: "Amazon", urls: ["https://www.amazon.com"] },
    { vault: "Personal", title: "one", urls: [], username: "me" },
  ];
  const OP = '[secrets]\nmanager = "1password"\naccount = "my"\n';
  const HELD = `${OP}\n[amazon]\nlogin = "op://Personal/Amazon"\n\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "op://Personal/one"\nsearch = ["INBOX"]\n`;
  const ADD = ["add", "secrets", "--token", "y"];
  const inOp = (before: string): World => {
    const w = seeded(before, { op: OP_OWN });
    opStored(w, ...LOGINS);
    return w;
  };
  const moves = (w: World): string[] => calls(w).filter((c) => /item move|vault create/.test(c));
  const MOVED = LOGINS.length + 1; // the vault made, then each login

  // Something done to the profile while the first login is moved: after the move began, before it is said.
  const meanwhile = (w: World, program: string, what: string): void => {
    const path = join(w.dir, program);
    const once = `if [ "$1 $2" = "item move" ] && [ ! -f "$STATE/once" ]; then : > "$STATE/once"; ${what}; fi`;
    writeFileSync(path, readFileSync(path, "utf8").replace("\n", `\n${once}\n`));
  };
  const moved = (before: string): string => before.replaceAll("op://Personal", "op://Amanati");

  test("each is named where it went whatever a hand did to the profile meanwhile, and the hand's edit stays", async () => {
    const HALF = "half = ";
    for (const [what, after] of [
      [`printf '${HALF}' >> "$AMANATI_PROFILE"`, moved(HELD) + HALF],
      [
        `/usr/bin/sed 's/"my"/"other"/' "$AMANATI_PROFILE" > "$STATE/new"; /bin/cat "$STATE/new" > "$AMANATI_PROFILE"`,
        moved(HELD).replace('"my"', '"other"'),
      ],
    ] as const) {
      const w = inOp(HELD);
      put(w, "keychain", TOKEN);
      put(w, "op-token-vaults", "Amanati");
      meanwhile(w, "op", what);
      const r = await named(w, [...ADD, "--expires", "2027-03-01"]);
      expect([r.code, r.err.trim()]).toEqual([1, `setup: ${CHANGED}`]);
      expect(moves(w)).toHaveLength(MOVED);
      expect(text(w)).toBe(after);
    }
  });

  const nowIn = (ref: string, why: string): string =>
    `setup: ${ref} is in "Amanati" now: name it "${moved(ref)}" in the profile, then run this again. ${why}`;

  test("one the profile could not be told of is said with its new name, and with that written the next run goes on", async () => {
    const w = inOp(HELD);
    meanwhile(w, "op", ': > "$AMANATI_PROFILE.lock"');
    const r = await named(w, ADD);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      nowIn("op://Personal/Amazon", `profile.toml is being written by another run; if none is running, delete ${w.profile}.lock`),
    ]);
    expect(r.out).not.toContain("moved to");
    expect(text(w)).toBe(HELD);
    rmSync(`${w.profile}.lock`);
    writeFileSync(w.profile, HELD.replace("op://Personal/Amazon", "op://Amanati/Amazon"));
    const again = await named(w, ADD);
    expect(again.err).toContain("the Keychain holds no token");
    expect(moves(w).filter((c) => c.includes("item move Amazon"))).toHaveLength(1);
    expect(text(w)).toBe(moved(HELD));
  }, 20_000);

  test("one the profile no longer names on a line of its own is said the same way, and no profile is made of nothing", async () => {
    const why = "It is on no line of the profile that setup can edit";
    const gone = inOp(HELD);
    meanwhile(gone, "op", '/bin/rm "$AMANATI_PROFILE"');
    expect((await named(gone, ADD)).err.trim()).toBe(nowIn("op://Personal/Amazon", why));
    expect(existsSync(gone.profile)).toBe(false);

    const quoted = inOp(HELD);
    meanwhile(
      quoted,
      "op",
      `/usr/bin/sed 's/^login/"login"/' "$AMANATI_PROFILE" > "$STATE/new"; /bin/cat "$STATE/new" > "$AMANATI_PROFILE"`,
    );
    const r = await named(quoted, ADD);
    expect(r.err.trim()).toBe(nowIn("op://Personal/Amazon", why));
    expect(r.out).not.toContain("moved to");
    expect(moves(quoted)).toHaveLength(2);
  });

  // A harness's time limit, or a closed terminal, while the manager waits for a fingerprint. The same
  // is seen where the user gave the login another title and the new vault holds someone else's: which
  // of the two it is only the user knows, so nothing is taken for moved.
  test("one that is not where the profile says, and has a namesake in the new vault, is the user's to name: nothing moves", async () => {
    const elsewhere = (ref: string, item: string, title: string, there: string): string =>
      `setup: "${ref}" is not in its vault under that title, and "Amanati" holds ${item} titled "${title}". If that is the login you mean, name it "${there}" in the profile, else name the right one there; then run this again`;
    const op = inOp(HELD.replace("op://Personal/Amazon", "op://Personal/amazon"));
    opStored(op, { vault: "Amanati", title: "Amazon", urls: [] });
    rmSync(join(op.state, "op", "Personal", "0~Amazon"), { recursive: true });
    const before = text(op);
    const r = await named(op, ADD);
    expect([r.code, r.err.trim()]).toEqual([1, elsewhere("op://Personal/amazon", "an item", "Amazon", "op://Amanati/Amazon")]);
    expect(moves(op)).toEqual([]);
    expect(text(op)).toBe(before);

    // Beside a mailbox that names the namesake already.
    const both = `${SECRETS}${AMAZON}${BOX_IN_PASS.replace("Personal/one", "Amanati/Amazon")}`;
    const pass = seeded(both);
    stored(pass, { vault: "Personal", title: "Amazon (mine)", urls: [] }, { vault: "Amanati", title: "Amazon", urls: [] });
    const second = await named(pass, ADD);
    expect([second.code, second.err.trim()]).toEqual([1, elsewhere("Personal/Amazon", "a login", "Amazon", "Amanati/Amazon")]);
    expect(moves(pass)).toEqual([]);
    expect(text(pass)).toBe(both);

    // Once it is named where it is, the run goes on.
    stored(pass, { ...LOGINS[0]!, vault: "Amanati" }, LOGINS[1]!);
    writeFileSync(pass.profile, `${SECRETS}${AMAZON.replace("Personal", "Amanati")}${BOX_IN_PASS}`);
    const third = await named(pass, ADD);
    expect([third.err, third.code]).toEqual(["", 0]);
    expect(moves(pass)).toEqual(["pass-cli item move --from-vault-name Personal --item-title one --to-vault-name Amanati []"]);
  });

  test("one the profile names by its item's id, which a move changes, stops it before anything moves, its vault in any case", async () => {
    for (const ref of ["op://Personal/Personal-0", "op://personal/Personal-0"]) {
      const byId = HELD.replace("op://Personal/Amazon", ref);
      const w = inOp(byId);
      const r = await named(w, ADD);
      expect([r.code, r.err.trim()]).toEqual([
        1,
        `setup: "${ref}" names its login by an id, which a move changes: name it by its title there, then run this again`,
      ]);
      expect(moves(w)).toEqual([]);
      expect(text(w)).toBe(byId);
    }
  });

  test("a vault named by its id is one whose logins nothing here can tell: it stops it before anything moves", async () => {
    for (const ref of ["op://vault-Personal/Amazon", "op://vault-Personal/Personal-0"]) {
      const byId = HELD.replace("op://Personal/Amazon", ref);
      const w = inOp(byId);
      opStored(w, { vault: "Amanati", title: "Amazon", urls: [] });
      const r = await named(w, ADD);
      expect([r.code, r.err.trim()]).toEqual([
        1,
        `setup: 1Password lists no vault named "vault-Personal", where the profile has "${ref}": write that vault's name in the profile, then run this again`,
      ]);
      expect(moves(w)).toEqual([]);
      expect(text(w)).toBe(byId);
    }
  });

  test("a vault in another case than 1Password's own is the same vault: its logins move, and a namesake is seen", async () => {
    const other = HELD.replace("op://Personal/Amazon", "op://personal/Amazon");
    const w = inOp(other);
    await named(w, ADD);
    expect(moves(w)).toHaveLength(MOVED);
    expect(text(w)).toBe(moved(HELD));

    const clash = inOp(other);
    opStored(clash, { vault: "Amanati", title: "amazon", urls: [] });
    const r = await named(clash, ADD);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      'setup: the vault "Amanati" already holds an item titled "amazon": rename one in 1Password, then run this again',
    ]);
    expect(moves(clash)).toEqual([]);

    // Named so in the profile, one that sits in the new vault is there already.
    const there = seeded(HELD.replaceAll("op://Personal", "op://amanati"), { op: OP_OWN });
    opStored(there, ...LOGINS.map((l) => ({ ...l, vault: "Amanati" })));
    put(there, "keychain", TOKEN);
    put(there, "op-token-vaults", "Amanati");
    expect((await named(there, [...ADD, "--expires", "2027-03-01"])).err).toBe("");
    expect(moves(there)).toEqual([]);

    // Given so to --vault: no second vault is made, and the token that reads it is taken.
    const given = inOp(HELD);
    opStored(given, { vault: "Amanati", title: "Other", urls: [] });
    put(given, "keychain", TOKEN);
    put(given, "op-token-vaults", "Amanati");
    const taken = await named(given, [...ADD, "--vault", "amanati", "--expires", "2027-03-01"]);
    expect([taken.err, taken.code]).toEqual(["", 0]);
    expect(moves(given)).toHaveLength(LOGINS.length);
    expect(written(given).secrets).toMatchObject({ token_expires: "2027-03-01" });
  });

  test("a profile that names no login yet takes a token whatever vault it reads: there is none to be in it", async () => {
    const w = seeded(OP, { op: OP_OWN });
    put(w, "keychain", TOKEN);
    const r = await named(w, [...ADD, "--expires", "2027-03-01"]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(written(w).secrets).toMatchObject({ token_expires: "2027-03-01" });
  });

  test("a token that does not read their vault is refused: every login would be read through it", async () => {
    const w = inOp(HELD);
    put(w, "keychain", TOKEN);
    const r = await named(w, [...ADD, "--expires", "2027-03-01"]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      'setup: the service account\'s token in the Keychain does not read the vault "Amanati", where the profile\'s logins are: in 1Password make one that does, paste `printf \'add-generic-password -U -s amanati -a 1password-token -w "%s"\\n\' "$(pbpaste)" | security -i` in a terminal without running it, copy the new token, press Return there, then run this again',
    ]);
    expect(written(w).secrets).toEqual({ manager: "1password", account: "my" });
  });

  test("the comment that ends a login's line stays", async () => {
    const w = inOp(HELD.replace('"op://Personal/Amazon"', '"op://Personal/Amazon" # the shared one'));
    await named(w, ADD);
    expect(text(w)).toBe(moved(HELD).replace('"op://Amanati/Amazon"', '"op://Amanati/Amazon" # the shared one'));
  });

  test("one the profile names in a way no line's edit reaches stops it before anything moves", async () => {
    for (const before of [
      HELD.replace('[amazon]\nlogin = "op://Personal/Amazon"', '[amazon]\n"login" = "op://Personal/Amazon"'),
      `amazon = { login = "op://Personal/Amazon" }\n${HELD.replace('\n[amazon]\nlogin = "op://Personal/Amazon"\n', "")}`,
    ]) {
      const w = inOp(before);
      const r = await named(w, ADD);
      expect([r.code, r.err.trim()]).toEqual([1, `setup: "op://Personal/Amazon" is written another way in ${w.profile}: edit it there`]);
      expect(moves(w)).toEqual([]);
      expect(text(w)).toBe(before);
    }
  });

  test("[secrets] on one line, which the token's own line could not be put in, stops it before anything moves", async () => {
    const before = HELD.replace(OP, 'secrets = { manager = "1password", account = "my" }\n');
    const w = inOp(before);
    const r = await named(w, ADD);
    expect([r.code, r.err.trim()]).toEqual([1, "setup: [secrets] is written another way in the profile: edit it there"]);
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(before);
  });

  test("a profile that cannot be written stops it before anything moves", async () => {
    const w = inOp(HELD);
    writeFileSync(`${w.profile}.lock`, "");
    const r = await named(w, ADD);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      `setup: profile.toml is being written by another run; if none is running, delete ${w.profile}.lock`,
    ]);
    expect(moves(w)).toEqual([]);
    expect(text(w)).toBe(HELD);
  }, 20_000);

  test("under Windows' line ends, on every line or on some, each is named where it went", async () => {
    const w = inOp(HELD.replaceAll("\n", "\r\n"));
    await named(w, ADD);
    expect(moves(w)).toHaveLength(MOVED);
    expect(text(w)).toBe(moved(HELD).replaceAll("\n", "\r\n"));

    const mixed = HELD.replaceAll('"\n', '"\r\n');
    const both = inOp(mixed);
    await named(both, ADD);
    expect(text(both)).toBe(moved(mixed));
  });

  test("a login another command added meanwhile, in a vault the token does not read, stops the token's own write", async () => {
    const w = inOp(HELD);
    await named(w, ADD);
    put(w, "keychain", TOKEN);
    put(w, "op-token-vaults", "Amanati");
    const late = `${text(w)}\n[forwarders.boxette]\nname = "Boxette"\nlogin = "op://Personal/Boxette"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = true\ncustoms_service = true\n${DECLARE}`;
    put(w, "late", late);
    const path = join(w.dir, "security");
    writeFileSync(path, readFileSync(path, "utf8").replace("\n", '\n/bin/cat "$STATE/late" > "$AMANATI_PROFILE"\n'));
    const r = await named(w, [...ADD, "--expires", "2027-03-01"], registry(w, "none"));
    expect([r.code, r.err.trim()]).toEqual([1, `setup: ${CHANGED}`]);
    expect(text(w)).toBe(late);
  });
});

describe("a token the user makes by hand", () => {
  const DAY = "2027-03-01";
  const opToken = (day: string): string =>
    `[secrets]\nmanager = "1password"\ntoken_command = ["security", "find-generic-password", "-s", "amanati", "-a", "1password-token", "-w"]\n${day}`;

  test("made anew, its day is recorded over the old one", async () => {
    const w = seeded(opToken('token_expires = "2026-12-28" # the first\n'), { op: OP_OWN });
    put(w, "keychain", TOKEN);
    const r = await named(w, ["add", "secrets", "--expires", DAY]);
    expect([r.err, r.code]).toEqual(["", 0]);
    expect(text(w)).toBe(opToken(`token_expires = "${DAY}" # the first\n`));
  });

  test("Bitwarden's session has no day: none is asked for", async () => {
    const session = opToken("").replace("1password", "bitwarden").replace("1password-token", "bitwarden-token");
    const w = seeded(session, { bw: BW });
    put(w, "keychain", TOKEN);
    const r = await named(w, ["add", "secrets"]);
    expect([r.err, r.code, text(w)]).toEqual(["", 0, session]);
    expect((await named(w, ["add", "secrets", "--expires", DAY])).err.trim()).toBe("setup: add secrets takes no flag, not --expires");
  });
});

describe("Amazon's login", () => {
  const NEW = { vault: "Personal", title: "New", urls: ["https://www.amazon.co.uk"] };
  const OFF = { vault: "Personal", title: "Shop", urls: ["https://shop.test"] };

  test("is changed by `set amazon.login`, once its item says it is Amazon's", async () => {
    const w = seeded(SECRETS + AMAZON);
    stored(w, NEW, OFF);
    const r = await named(w, ["set", "amazon.login", "Personal/New"]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.lines).toEqual([
      `amazon.login = "Personal/New" written to ${w.profile}`,
      "  --   Amazon: a browser signed in to it stays signed in as before — the user signs out there once",
    ]);
    expect(text(w)).toBe((SECRETS + AMAZON).replace("Personal/Amazon", "Personal/New"));

    const off = await named(w, ["set", "amazon.login", "Personal/Shop"]);
    expect(off.code).toBe(1);
    expect(off.err.trim()).toStartWith("setup: Proton Pass Personal/Shop is not the login for amazon.com, ");
    expect(written(w).amazon).toEqual({ login: "Personal/New" });
  });

  test("is no key of a profile with no Amazon", async () => {
    const r = await named(seeded(SECRETS), ["set", "amazon.login", "Personal/New"]);
    expect(r.err.trim()).toStartWith("setup: set writes an answer setup asked for, or an add-on's key for a forwarder, not amazon.login: ");
  });

  test("given to `add amazon` where Amazon is in the profile is refused with the command that changes it, never dropped", async () => {
    const w = seeded(SECRETS + AMAZON);
    const r = await named(w, ["add", "amazon", "--login", "Personal/New"]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe("setup: Amazon is in the profile: `setup.ts set amazon.login <login>` changes its login");
    expect(text(w)).toBe(SECRETS + AMAZON);
  });

  test("given to a new Amazon, an item of another site's is said and no answer: nothing is written", async () => {
    const w = seeded(SECRETS);
    stored(w, NEW, OFF);
    const r = await named(w, ["add", "amazon", "--login", "Personal/Shop"]);
    expect(r.code).toBe(1);
    expect(r.lines[0]).toStartWith("  FIX  Proton Pass Personal/Shop is not the login for amazon.com, ");
    expect(r.err.trim()).toStartWith('setup: --login "Personal/Shop" is no answer to:');
    expect(text(w)).toBe(SECRETS);
  });
});

test("a password manager that is locked stops an add in its own words, never as a login that is no answer", async () => {
  for (const argv of [
    ["add", "amazon", "--login", "Personal/Amazon"],
    ["add", "forwarder", "boxette", "--login", "Personal/Boxette"],
  ]) {
    const w = seeded(`${SECRETS}${DECLARE}\n[browser]\nchromium = "/nowhere/chromium"\n`);
    put(w, "locked", "");
    const r = await named(w, argv, registry(w, "none"));
    expect([r.code, r.out]).toEqual([1, ""]);
    expect(r.err.trim()).toMatch(/^setup: Proton Pass is locked: run `pass-cli session unlock` in a terminal/);
  }
});

describe("Amazon's browser, replaced", () => {
  test("while the old one is open on the profile the new one would take over: quit it first, and nothing is written", async () => {
    const w = seeded(SECRETS);
    const [chrome, brave] = [withBrowser(w, "Google Chrome"), withBrowser(w, "Brave")];
    const port = debuggingPort(w);
    const before = own(w, chrome, port.url);
    writeFileSync(w.profile, before);
    const r = await named(w, ["add", "amazon", "--browser", brave]);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      `setup: Google Chrome is open on Amanati's own profile, which Brave would take over: ${quitIt()}, then run this again`,
    );
    expect(r.out).toBe("");
    expect(text(w)).toBe(before);

    await port.quit();
    const after = await named(w, ["add", "amazon", "--browser", brave]);
    expect(after.lines[0]).toBe("  ok   browser: Brave, on a profile of its own");
    expect(written(w).browser).toMatchObject({ chromium: brave });
  });

  test("open without its port, it is open all the same", async () => {
    const w = seeded(SECRETS);
    const [chrome, brave] = [withBrowser(w, "Google Chrome"), withBrowser(w, "Brave")];
    debuggingPort(w);
    const before = own(w, chrome, "http://127.0.0.1:1");
    writeFileSync(w.profile, before);
    expect((await named(w, ["add", "amazon", "--browser", brave])).err).toContain("is open on Amanati's own profile");
    expect(text(w)).toBe(before);
  });

  test("named by a hand in a way setup does not edit: said, and left as it is", async () => {
    const w = seeded(SECRETS);
    const [chrome, brave] = [withBrowser(w, "Google Chrome"), withBrowser(w, "Brave")];
    const port = debuggingPort(w);
    await port.quit();
    const before = own(w, chrome, port.url).replace("chromium =", '"chromium" =');
    writeFileSync(w.profile, before);
    const r = await named(w, ["add", "amazon", "--browser", brave]);
    expect([r.code, r.err.trim()]).toEqual([1, `setup: browser.chromium is written another way in ${w.profile}: edit it there`]);
    expect(text(w)).toBe(before);
  });

  test("by itself it is no change: the open one's sign-in is opened again", async () => {
    const w = seeded(SECRETS);
    const chrome = withBrowser(w, "Google Chrome");
    const port = debuggingPort(w);
    writeFileSync(w.profile, own(w, chrome, port.url));
    const r = await named(w, ["add", "amazon", "--browser", chrome]);
    expect([r.code, r.err]).toEqual([0, ""]);
    expect(r.lines.at(-1)).toBe("Nothing to change.");
  });
});

describe("what a command has no use for", () => {
  test("a word after the part it adds is refused, never passed over: a second part, or a value that wanted quotes", async () => {
    const w = seeded(SECRETS + DECLARE);
    const boxette = ["add", "forwarder", "boxette", "--login", "Personal/Boxette"];
    for (const [argv, said] of [
      [["add", "forwarder", "boxette", "camex"], 'add forwarder boxette takes nothing after it, not "camex"'],
      [[...boxette, "--always-on-services", "2", "113"], 'add forwarder boxette takes nothing after it, not "113"'],
      [["add", "mailbox", ADDRESS, "other@provider.test"], `add mailbox ${ADDRESS} takes nothing after it, not "other@provider.test"`],
      [["add", "amazon", "Personal/Amazon"], 'add amazon takes nothing after it, not "Personal/Amazon"'],
      [["add", "secrets", "bitwarden"], 'add secrets takes nothing after it, not "bitwarden"'],
    ] as const) {
      const r = await named(w, [...argv], registry(w, "none"));
      expect(r.code).toBe(1);
      expect(r.err.trim()).toBe(`setup: ${said}: one part a command, and a value with spaces in quotes`);
    }

    expect(calls(w)).toEqual([]);
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  test("a flag of show, set or remove is refused, and one given twice", async () => {
    const w = seeded(SECRETS + DECLARE);
    for (const argv of [["show"], ["set", "declare.shipping", "true"], ["remove", "mailbox", "one"]]) {
      const r = await named(w, [...argv, "--login", "a/b"]);
      expect([r.code, r.err.trim()]).toEqual([1, `setup: ${argv.join(" ")} takes no flag, not --login`]);
    }

    const twice = await named(w, ["add", "mailbox", ADDRESS, "--archive", "n", "--archive", "y"]);
    expect(twice.err.trim()).toBe("setup: --archive is given twice");
    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  test("--vault, which only `add` reads, is refused by the rest", async () => {
    const w = seeded(SECRETS + DECLARE);
    for (const argv of [["show"], ["set", "declare.shipping", "true"], ["remove", "mailbox", "one"]]) {
      const r = await named(w, [...argv, "--vault", "Parcels"]);
      expect(r.code).toBe(1);
      expect(r.err).toContain("--vault");
    }

    expect(text(w)).toBe(SECRETS + DECLARE);
  });

  test("--vault where no token reads one is refused: the user's own session, and a token whose vaults setup does not pick among", async () => {
    const own = withMail();
    const r = await named(own, ["add", "mailbox", ADDRESS, "--vault", "Elsewhere"]);
    expect([r.code, r.err.trim()]).toEqual([
      1,
      "setup: add mailbox me@provider.test takes --gmail, --install, --login, --imap, --archive, not --vault",
    ]);
    expect(text(own)).toBe(SECRETS);

    const op = seeded('[secrets]\nmanager = "1password"\ntoken_command = ["/bin/cat", "/nowhere"]\n', { op: OP_OWN });
    const token = await named(op, ["add", "amazon", "--vault", "Parcels"]);
    expect([token.code, token.err.trim()]).toEqual([1, expect.stringMatching(/^setup: add amazon takes .*, not --vault$/)]);
  });

  test("`add secrets` takes no answer the profile has: another manager, a token beside the one it reads", async () => {
    const w = seeded(SECRETS);
    const r = await named(w, ["add", "secrets", "--manager", "bitwarden", "--token", "n"]);
    expect([r.code, r.err.trim()]).toEqual([1, "setup: add secrets takes --token, --renew, --expires, not --manager"]);

    const DAY = 'token_expires = "2027-11-25"\n';
    const known = await named(seeded(TOKEN_SECRETS + DAY), ["add", "secrets", "--token", "n", "--expires", "2026-12-31"]);
    expect([known.code, known.err.trim()]).toEqual([1, "setup: add secrets takes --renew, not --token, --expires"]);
    const unknown = await named(seeded(TOKEN_SECRETS), ["add", "secrets", "--token", "n"]);
    expect(unknown.err.trim()).toBe("setup: add secrets takes --renew, --expires, not --token");
  });

  test("a pick-up office that is not the account's own is refused, never passed over", async () => {
    const w = seeded(SECRETS);
    const add = ["add", "forwarder", "boxette", "--login", "Personal/Boxette", "--shipping", "n", "--gift-cards", "n"];
    const r = await named(w, [...add, "--pickup-office-id", "77"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(
      "setup: pick-up office is the account's own, 1 Office One, not 77: leave --pickup-office-id out; `setup.ts set forwarders.<id>.pickup_office_id 77` changes it after",
    );
    expect(text(w)).toBe(SECRETS);
    expect((await named(w, [...add, "--pickup-office-id", "1"], registry(w, "none"))).err).toBe("");
  });

  test("an empty --vault names none", async () => {
    const w = seeded(SECRETS + AMAZON);
    const r = await named(w, ["add", "secrets", "--token", "y", "--vault", " "]);
    expect([r.code, r.err.trim()]).toEqual([1, "setup: --vault takes a vault's name"]);
    expect(calls(w)).toEqual([]);
  });

  test("--help says how it is run, and nothing is wrong", async () => {
    for (const argv of [["--help"], ["add", "forwarder", "--help"]]) {
      const r = await named(seeded(SECRETS), argv);
      expect([r.code, r.err]).toEqual([0, ""]);
      expect(r.out).toStartWith("usage: setup.ts show | install | add ");
    }
  });
});

describe("set", () => {
  const BOXETTE = (api: string): string =>
    `\n[forwarders.boxette]\nname = "Boxette"\nlogin = "Personal/Boxette"\nfrom_country_id = 2\ndelivery_type_id = 1\npickup_office_id = 1\nalways_on_services = [113]\ninsurance_top_up = true\ncustoms_service = true\napi = "${api}"\n`;

  test("a service Boxette does not offer is refused with its list: written, every filing would refuse it", async () => {
    const w = seeded(SECRETS);
    const before = SECRETS + DECLARE + BOXETTE(w.boxetteUrl);
    writeFileSync(w.profile, before);
    const key = "forwarders.boxette.always_on_services";
    const r = await named(w, ["set", key, "[113, 999]"], registry(w, "none"));
    expect(r.code).toBe(1);
    expect(r.err.trim()).toMatch(new RegExp(`^setup: ${key} takes any of: .*\\b113 .*; not 999$`));
    expect(text(w)).toBe(before);

    expect((await named(w, ["set", key, "[]"], registry(w, "none"))).err).toBe("");
    expect(text(w)).toBe(before.replace("[113]", "[]"));
  });

  test("a mailbox whose table a hand wrote its own way is found by its name all the same", async () => {
    const w = seeded(
      `${SECRETS}\n[[mailboxes]] # work\nname='one' # mine\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/one"\nsearch = ["INBOX"]\n`,
    );
    put(w, "folders-one.json", folders(["INBOX"], ["Kept", "\\Archive"]));
    put(w, "item", mailItem("me"));
    const before = text(w);
    expect((await named(w, ["set", "mailboxes.one.archive", "y"])).err).toBe("");
    expect(text(w)).toBe(`${before}archive = "Kept"\n`);
    expect((await named(w, ["remove", "mailbox", "one"])).err).toBe("");
    expect(text(w).trimEnd()).toBe(SECRETS.trimEnd());
  });

  // Each a value a line's edit would miss, double or leave broken: said, and left as it is.
  const anotherWay: [what: string, before: string, key: string, value: string, said?: string][] = [
    ["a table on one line", `declare = { shipping = false, gift_cards = false }\n${SECRETS}`, "declare.shipping", "true"],
    ["a key in quotes", `${SECRETS}${DECLARE.replace("shipping", '"shipping"')}`, "declare.shipping", "true"],
    ["spaces in a header", `${SECRETS}${DECLARE.replace("[declare]", "[ declare ]")}`, "declare.shipping", "true"],
    [
      "a mailbox's archive in quotes",
      `${SECRETS}\n[[mailboxes]]\nname = "one"\nimap = "imaps://imap.provider.test:993"\nuser = "me"\npassword = "Personal/one"\nsearch = ["INBOX"]\n"archive" = "Kept"\n`,
      "mailboxes.one.archive",
      "n",
    ],
    ["a declined page in quotes", `${SECRETS}\n[dashboard]\n"artifact" = false\n`, "dashboard.artifact", "true"],
    [
      "a page's address in quotes, which a no takes out",
      `${SECRETS}\n[dashboard]\n"url" = "https://page.test/mine"\n`,
      "dashboard.artifact",
      "false",
      "dashboard.url",
    ],
  ];
  for (const [what, before, key, value, saidOf = key] of anotherWay) {
    test(`${what} is left to the hand that wrote it: nothing is written, and it is never said to be done`, async () => {
      const w = seeded(before);
      const r = await named(w, ["set", key, value]);
      expect([r.code, r.out, r.err.trim()]).toEqual([1, "", `setup: ${saidOf} is written another way in ${w.profile}: edit it there`]);
      expect(text(w)).toBe(before);
    });
  }

  test("a list over several lines is left to the hand that wrote it", async () => {
    const w = seeded(SECRETS);
    const before = (SECRETS + DECLARE + BOXETTE(w.boxetteUrl)).replace("[113]", "[\n  113,\n]");
    writeFileSync(w.profile, before);
    const key = "forwarders.boxette.always_on_services";
    const r = await named(w, ["set", key, "[]"], registry(w, "none"));
    expect([r.code, r.err.trim()]).toEqual([1, `setup: ${key} is written another way in ${w.profile}: edit it there`]);
    expect(text(w)).toBe(before);
  });

  test("a profile with Windows' line ends keeps them, and a comment above the next table with it", async () => {
    const box = (name: string): string =>
      `\n# ${name}'s\n[[mailboxes]]\nname = "${name}"\nimap = "imaps://imap.provider.test:993"\nuser = "${name}"\npassword = "Personal/${name}"\nsearch = ["INBOX"]\n`;
    const windows = (t: string): string => t.replaceAll("\n", "\r\n");
    const before = SECRETS + DECLARE + box("one") + box("two");
    const w = seeded(windows(before));
    expect((await named(w, ["set", "declare.shipping", "true"])).err).toBe("");
    const set = before.replace("shipping = false", "shipping = true");
    expect(text(w)).toBe(windows(set));
    expect((await named(w, ["remove", "mailbox", "one"])).err).toBe("");
    expect(text(w)).toBe(windows(set.replace(box("one").replace("\n# one's\n", ""), "")));
  });

  test("a comment that ends the line stays, and so do the line ends of a profile that mixes them", async () => {
    const mixed = `# mine\r\n${SECRETS}\n[declare]\nshipping = false # asked the accountant\ngift_cards = false\n`;
    const w = seeded(mixed);
    expect((await named(w, ["set", "declare.shipping", "true"])).err).toBe("");
    expect(text(w)).toBe(mixed.replace("shipping = false", "shipping = true"));
  });

  test("forwarders written on one line take no table more: said before a login is looked for", async () => {
    const inline = `forwarders = { boxette = { name = "Boxette", login = "Personal/Boxette", from_country_id = 2, delivery_type_id = 1, pickup_office_id = 1, always_on_services = [113], insurance_top_up = true, customs_service = true } }\n${SECRETS}${DECLARE}`;
    const w = seeded(inline);
    const r = await named(w, ["add", "forwarder", "camex"], `{ ...${registry(w, "none")}, ...${DEAD_CAMEX} }`);
    expect([r.code, r.err.trim()]).toEqual([1, `setup: forwarders is written another way in ${w.profile}: edit it there`]);
    expect(calls(w)).toEqual([]);
  });

  test("a mailbox written where no line of its own can be found is a stop in a line, never a stack", async () => {
    const ONE = 'name = "one"';
    const inline = `mailboxes = [{ name = "one", imap = "imaps://imap.provider.test:993", user = "me", password = "Personal/one", search = ["INBOX"] }]\n${SECRETS}`;
    const w = seeded(inline);
    const r = await named(w, ["set", "mailboxes.one.archive", "n"]);
    expect([r.code, r.err.trim()]).toEqual([1, `setup: [[mailboxes]] with ${ONE} is written another way in the profile: edit it there`]);
    const added = await named(w, ["add", "mailbox", ADDRESS]);
    expect([added.code, added.err.trim()]).toEqual([1, `setup: mailboxes is written another way in ${w.profile}: edit it there`]);
    expect(text(w)).toBe(inline);
    expect(calls(w)).toEqual([]);
  });
});

test("doctor names a mailbox whose server never answers, and goes on to its end", async () => {
  const w = withMail();
  await named(w, ["add", "mailbox", ADDRESS]);
  fakeBin(w.dir, "himalaya", SILENT);
  w.env.AMANATI_MAIL_LIMIT_MS = "400";
  const from = Date.now();
  const r = await runScript("doctor.ts", [], w.env);
  expect(Date.now() - from).toBeLessThan(15_000);
  expect(r.out).toContain(
    '  FIX  provider: folder "Everything": no answer in 0.4 s: its mail server is silent, or the password manager waits for you\n',
  );
  expect(r.out).toContain("to fix.");
});

test("the stand-in himalaya does as the real one: its config's password command first, and a refusal under --json on standard output", async () => {
  const w = world({ himalaya: HIMALAYA });
  const config = join(w.dir, "himalaya.toml");
  const listing = (command: string): [number, string, unknown] => {
    writeFileSync(config, `[accounts.x]\nimap.sasl.plain.password.command = ["/bin/sh", "-c", "${command}"]\n`);
    const ran = Bun.spawnSync([join(w.dir, "himalaya"), "-c", config, "-a", "x", "--json", "imap", "list", "--all"], { env: w.env });
    return [ran.exitCode, ran.stderr.toString(), JSON.parse(ran.stdout.toString()).error];
  };
  expect(listing("echo a-word")).toEqual([1, "", PASSWORD_REFUSED]);
  expect(listing("echo no such mailbox >&2; exit 1")).toEqual([1, "", "Secret command error: no such mailbox"]);
});
